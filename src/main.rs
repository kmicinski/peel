//! `peel [DIR | GIT-URL] [--port N] [--no-open] [--bind ADDRESS] [--public URL]`:
//! serve the editor for one project directory on 127.0.0.1 and print the
//! link to open.
//! `peel hook ROOT DRIVER` is the Claude Code hook that journals AI
//! usage and keeps Claude from changing files unless it is driving.
//! `peel show ROOT PLACE` and `peel why ROOT ID TEXT` are Claude's to run:
//! they highlight lines, and give its reason for a change it proposed.

mod attendance;
mod journal;
mod live;
mod lsp;
mod pty;
mod review;
mod server;

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::Arc;

const USAGE: &str = "usage: peel [DIR | GIT-URL] [--port N] [--no-open] [--bind ADDRESS] [--public URL]

Edit, run and test the project in DIR (default: the current directory; made
if it is not there) in the browser. Given a git URL, clone it here first.
The editor listens on 127.0.0.1:N (default 7352) and opens in your browser.

  --port N     listen on port N
  --no-open    print the link without opening a browser
  --bind ADDRESS   listen there instead of 127.0.0.1 (0.0.0.0 in a container)
  --public URL     peel is on a server, reached at URL through a proxy that
               speaks HTTPS, and holds a class: its link is URL/?join=CODE,
               the same every time, and lets people in from Begin class to
               End class, each by a four-digit ID (one in DIR/.peel/roster
               when that lists any). They are anonymous to each other.
               PEEL_TOKEN in the environment is the host's token, so the
               host's link outlives a restart.

In the editor, Go live gives a link others on your network can watch by, and
ask to drive, until you stop sharing. Let Claude drive hands Claude Code the
wheel.

peel hook ROOT DRIVER is a Claude Code hook: it records the prompt or
change on its standard input in ROOT/.peel/ai-usage.jsonl, and refuses a
change to a file unless Claude is driving, keeping it for you to review in
the editor. The editor's Claude button sets it up; you do not run it
yourself.";

struct Options {
    target: String,
    port: u16,
    open: bool,
    bind: String,
    public: Option<String>,
}

fn options(args: &[String]) -> Result<Options, String> {
    let mut options = Options { target: ".".to_owned(), port: 7352, open: true, bind: "127.0.0.1".to_owned(), public: None };
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => options.port = args.next().and_then(|port| port.parse().ok()).ok_or("--port needs a number")?,
            "--no-open" => options.open = false,
            "--bind" => options.bind = args.next().ok_or("--bind needs an address")?.clone(),
            "--public" => options.public = Some(args.next().ok_or("--public needs the address people reach this at")?.trim_end_matches('/').to_owned()),
            flag if flag.starts_with('-') => return Err(USAGE.to_owned()),
            target => options.target = target.to_owned(),
        }
    }
    Ok(options)
}

/// The directory `target` names: itself, or the clone of a git URL.
fn project(target: &str) -> Result<PathBuf, String> {
    let is_url = target.contains("://") || target.starts_with("git@");
    let name = target.trim_end_matches('/').trim_end_matches(".git").rsplit(['/', ':']).next().unwrap_or(target);
    let directory = PathBuf::from(if is_url { name } else { target });
    if is_url && !directory.exists() {
        let cloned = Command::new("git").args(["clone", target, name]).status().map_err(|error| format!("git: {error}"))?;
        if !cloned.success() {
            return Err(format!("could not clone {target}"));
        }
    }
    std::fs::create_dir_all(&directory).and_then(|()| directory.canonicalize()).map_err(|error| format!("{}: {error}", directory.display()))
}

fn open(url: &str) {
    let opener = if cfg!(target_os = "macos") { "open" } else if cfg!(windows) { "explorer" } else { "xdg-open" };
    let _ = Command::new(opener).arg(url).spawn();
}

#[tokio::main]
async fn serve(options: Options) -> Result<(), String> {
    let root = project(&options.target)?;
    // the port asked for, or any free one when it is taken
    let listener = match tokio::net::TcpListener::bind((options.bind.as_str(), options.port)).await {
        Ok(listener) => listener,
        Err(_) => tokio::net::TcpListener::bind((options.bind.as_str(), 0)).await.map_err(|error| format!("cannot listen: {error}"))?,
    };
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let claude_settings = std::env::temp_dir().join(format!("peel-{port}-claude.json"));
    let session_file = std::env::temp_dir().join(format!("peel-{port}-session.json"));
    std::fs::write(&claude_settings, journal::claude_settings(&root, &session_file).to_string()).map_err(|error| error.to_string())?;
    let token = std::env::var("PEEL_TOKEN").ok().filter(|token| token.len() >= 16).unwrap_or_else(live::secret);
    let host = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "host".to_owned());
    let live = live::Live::new(&token, &root, options.public.as_deref());
    let app = Arc::new(server::App { root, port, public: options.public, live, token, host, claude_settings, session_file });
    app.live.drive(&app, serde_json::json!(0), false);
    tokio::spawn(live::tail(app.clone()));
    let url = format!("{}/?token={}", app.public.clone().unwrap_or(format!("http://127.0.0.1:{port}")), app.token);
    println!("Peel: {}\n  {url}", app.root.display());
    if options.open && app.public.is_none() {
        open(&url);
    }
    let served = axum::serve(listener, server::router(app.clone())).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; }).await;
    let _ = std::fs::remove_file(&app.claude_settings).and(std::fs::remove_file(&app.session_file));
    served.map_err(|error| error.to_string())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let outcome = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["hook", root, session] => return { journal::hook(Path::new(root), Path::new(session)); ExitCode::SUCCESS },
        ["show", root, place] => journal::show(Path::new(root), place).map(|()| println!("Peel is showing {place}.")).map_err(|error| error.to_string()),
        ["why", root, id, ref text @ ..] => review::why(Path::new(root), id, &text.join(" ")).map(|()| println!("Peel shows that beside proposal {id}, for the person to accept, reject or ask about.")),
        ["-h" | "--help", ..] => return { println!("{USAGE}"); ExitCode::SUCCESS },
        _ => options(&args).and_then(serve),
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("peel: {message}");
            ExitCode::FAILURE
        }
    }
}
