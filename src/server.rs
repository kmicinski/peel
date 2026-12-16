//! The HTTP side: the editor's own files (web/, built into the binary), and
//! a small API over the project directory.
//!
//!   GET    /api/state              the file tree with modification times, and git's status
//!   GET    /api/file?path=P        a file's bytes
//!   PUT    /api/file?path=P        write it (making its directories); answers its new mtime
//!   DELETE /api/file?path=P        remove a file or a directory
//!   POST   /api/rename?from=A&to=B
//!   POST   /api/journal            append an event to the AI usage journal
//!   GET    /api/zip?path=DIR       DIR as a zip, with the journal: a submission
//!   /api/pty                       the terminals (pty.rs)
//!   /api/live, POST /api/share     the live session (live.rs)
//!   GET    /api/proposals          what guests have proposed in a fork: the host's to read
//!   GET    /api/fork               the fork a guest is in: what they write a copy of
//!   POST   /api/bonus?guest=N&on=B  the host marks guest N's proposal for a bonus, or unmarks it
//!   GET    /api/attendance         who was here, what they answered and earned, as CSV (attendance.rs)
//!
//! Every request must carry a cookie that says who it is from, and come
//! from the editor's own page: the API can run commands. The link printed
//! at startup sets the host's cookie; a live session's link, a guest's. The
//! guard below is all a guest may do.

use crate::live::{self, Live, Me};
use crate::{journal, lsp, pty};
use axum::body::Bytes;
use axum::extract::{Extension, Query, Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, COOKIE, HOST, LOCATION, ORIGIN, SET_COOKIE};
use axum::http::{Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

pub struct App {
    /// The project directory: everything the API touches is inside it.
    pub root: PathBuf,
    pub port: u16,
    /// The host's cookie, and the token of the link printed at startup.
    pub token: String,
    /// The host's name in a live session.
    pub host: String,
    /// The address the public reaches this at, when peel is served for them
    /// (`--public`): guests are then anonymous, and join through this door.
    pub public: Option<String>,
    pub live: Live,
    /// The settings file the Claude button passes to `claude --settings`.
    pub claude_settings: PathBuf,
    /// Who drives, what is on screen and what last ran, for Claude Code's hook (journal.rs).
    pub session_file: PathBuf,
}

pub type Params = HashMap<String, String>;
type Failure = (StatusCode, String);
pub type Outcome<T> = Result<T, Failure>;

pub fn failed(error: impl std::fmt::Display) -> Failure {
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}

// The page, in the binary. Not the languages built to run in a page
// (Racket's is 87 MB): here the real ones run, in a terminal.
#[derive(rust_embed::RustEmbed)]
#[folder = "web/"]
#[exclude = "vendor/racket/*"]
#[exclude = "vendor/puffin/*"]
struct Web;

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/state", get(state))
        .route("/api/file", get(read).put(write).delete(remove))
        .route("/api/rename", post(rename))
        .route("/api/journal", post(record))
        .route("/api/zip", get(zip))
        .route("/api/pty", get(pty::attach).post(pty::start).delete(pty::stop))
        .route("/api/lsp", get(lsp::connect))
        .route("/api/live", get(live::connect))
        .route("/api/share", post(live::share))
        .route("/api/proposals", get(live::proposals))
        .route("/api/fork", get(live::fork))
        .route("/api/bonus", post(live::bonus))
        .route("/api/attendance", get(attendance))
        .fallback(asset)
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

/// Dotfiles, and what is inside dot-directories: a guest sees none of it.
fn hidden(path: &str) -> bool {
    path.split('/').any(|part| part.starts_with('.'))
}

/// What a guest may do: look at the project, and change files while driving.
fn guest_may(app: &App, me: Me, request: &Request) -> bool {
    let params = Query::<Params>::try_from_uri(request.uri()).map(|Query(params)| params).unwrap_or_default();
    let visible = !params.values().any(|value| hidden(value));
    match (request.method(), request.uri().path()) {
        (&Method::GET, "/api/state" | "/api/live" | "/api/pty" | "/api/fork") => true,
        (&Method::GET, "/api/file") => visible,
        (_, "/api/file" | "/api/rename") => visible && app.live.drives(me),
        (&Method::GET, path) => !path.starts_with("/api/"),
        _ => false,
    }
}

async fn guard(State(app): State<Arc<App>>, mut request: Request, next: Next) -> Response {
    let cookie = format!("peel{}", app.port);
    // a link carries a token: trade it for a cookie, the host's or a new guest's
    let secret = match request.uri().query().and_then(|query| query.split_once('=')) {
        Some(("token", token)) if token == app.token => Some(app.token.clone()),
        Some(("join", token)) => app.live.admit(token),
        _ => None,
    };
    if let Some(secret) = secret {
        let secure = if app.public.as_ref().is_some_and(|public| public.starts_with("https:")) { "; Secure" } else { "" };
        let set = format!("{cookie}={secret}; HttpOnly; SameSite=Strict; Path=/{secure}");
        return (StatusCode::SEE_OTHER, [(SET_COOKIE, set), (LOCATION, request.uri().path().to_owned())]).into_response();
    }
    let me = {
        let header = |name| request.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or("");
        let ours = header(ORIGIN).is_empty() || header(ORIGIN).ends_with(&format!("://{}", header(HOST)));
        let secret = header(COOKIE).split("; ").find_map(|pair| pair.strip_prefix(&cookie)?.strip_prefix('='));
        secret.filter(|_| ours).and_then(|secret| app.live.who(secret))
    };
    match me {
        Some(me) if me.0 == 0 || guest_may(&app, me, &request) => {
            request.extensions_mut().insert(me);
            next.run(request).await
        }
        Some(_) => (StatusCode::FORBIDDEN, "Only the host can do that.").into_response(),
        None => (StatusCode::FORBIDDEN, "Open the link peel printed when it started, or the link you were given to join.").into_response(),
    }
}

async fn asset(uri: Uri) -> Response {
    let path = match uri.path().trim_start_matches('/') {
        "" => "index.html",
        path => path,
    };
    match Web::get(path) {
        // no-cache: a newer peel must not be shown through an older page the browser kept
        Some(file) => ([(CONTENT_TYPE, mime_guess::from_path(path).first_or_octet_stream().to_string()), (CACHE_CONTROL, "no-cache".to_owned())], file.data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The file that the parameter `key` names, which must lie inside the root.
pub fn resolve(app: &App, params: &Params, key: &str) -> Outcome<PathBuf> {
    let path = Path::new(params.get(key).map_or("", String::as_str));
    if path.components().all(|part| matches!(part, Component::Normal(_))) {
        Ok(app.root.join(path))
    } else {
        Err((StatusCode::BAD_REQUEST, format!("{} is outside the project", path.display())))
    }
}

/// Names the tree and submissions leave out: version control and build output.
const IGNORED: [&str; 10] =
    [".git", ".peel", ".DS_Store", ".venv", ".pytest_cache", "__pycache__", "compiled", "node_modules", "target", ".claude"];
const LIMIT: usize = 5000;

fn modified(path: &Path) -> u64 {
    let time = std::fs::metadata(path).and_then(|meta| meta.modified()).ok();
    time.and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |since| since.as_millis() as u64)
}

/// Everything under `dir`, as paths relative to `root` with `/` between
/// the parts: a file with its modification time in ms, a directory with a
/// trailing `/` and 0.
fn walk(root: &Path, dir: &Path, found: &mut Vec<(String, u64)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
    entries.sort_by_key(|path| (!path.is_dir(), path.clone())); // directories first
    for path in entries {
        if found.len() >= LIMIT || IGNORED.iter().any(|name| path.file_name().is_some_and(|file| file == *name)) {
            continue;
        }
        let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        if path.is_dir() {
            found.push((relative + "/", 0));
            walk(root, &path, found);
        } else {
            found.push((relative, modified(&path)));
        }
    }
}

/// git's answer in the project, or null where there is none.
fn git(root: &Path, args: &[&str]) -> Value {
    match std::process::Command::new("git").args(args).current_dir(root).output() {
        Ok(output) if output.status.success() => json!(String::from_utf8_lossy(&output.stdout)),
        _ => Value::Null,
    }
}

async fn state(State(app): State<Arc<App>>, Extension(me): Extension<Me>) -> Json<Value> {
    let mut files = Vec::new();
    walk(&app.root, &app.root, &mut files);
    let name = app.root.file_name().unwrap_or_default().to_string_lossy();
    if me.0 != 0 {
        files.retain(|(path, _)| !hidden(path));
        return Json(json!({ "name": name, "files": files }));
    }
    Json(json!({
        "name": name,
        "files": files,
        "git": git(&app.root, &["status", "--porcelain=v2", "--branch"]),
        "remote": git(&app.root, &["remote", "get-url", "origin"]),
        "root": app.root,
        "claudeSettings": app.claude_settings,
    }))
}

async fn read(State(app): State<Arc<App>>, Query(params): Query<Params>) -> Outcome<Vec<u8>> {
    std::fs::read(resolve(&app, &params, "path")?).map_err(|error| (StatusCode::NOT_FOUND, error.to_string()))
}

async fn write(State(app): State<Arc<App>>, Query(params): Query<Params>, body: Bytes) -> Outcome<String> {
    let path = resolve(&app, &params, "path")?;
    path.parent().map_or(Ok(()), std::fs::create_dir_all).map_err(failed)?;
    std::fs::write(&path, body).map_err(failed)?;
    Ok(modified(&path).to_string())
}

async fn remove(State(app): State<Arc<App>>, Query(params): Query<Params>) -> Outcome<()> {
    let path = resolve(&app, &params, "path")?;
    if path == app.root {
        return Err((StatusCode::BAD_REQUEST, "that is the whole project".to_owned()));
    }
    if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) }.map_err(failed)
}

async fn rename(State(app): State<Arc<App>>, Query(params): Query<Params>) -> Outcome<()> {
    let (from, to) = (resolve(&app, &params, "from")?, resolve(&app, &params, "to")?);
    if to.exists() {
        return Err((StatusCode::CONFLICT, format!("{} already exists", to.display())));
    }
    to.parent().map_or(Ok(()), std::fs::create_dir_all).map_err(failed)?;
    std::fs::rename(from, to).map_err(failed)
}

async fn record(State(app): State<Arc<App>>, Json(event): Json<Value>) -> Outcome<()> {
    journal::append(&app.root, event).map_err(failed)
}

async fn attendance(State(app): State<Arc<App>>) -> Response {
    let disposition = format!("attachment; filename=\"attendance-{}.csv\"", chrono::Local::now().format("%Y%m%d"));
    ([(CONTENT_TYPE, "text/csv; charset=utf-8".to_owned()), (CONTENT_DISPOSITION, disposition)], crate::attendance::csv(&app.root)).into_response()
}

async fn zip(State(app): State<Arc<App>>, Query(params): Query<Params>) -> Outcome<Response> {
    let dir = resolve(&app, &params, "path")?;
    let mut files = Vec::new();
    walk(&dir, &dir, &mut files);
    let mut entries: Vec<(String, PathBuf)> =
        files.into_iter().filter(|(name, _)| !name.ends_with('/')).map(|(name, _)| (name.clone(), dir.join(name))).collect();
    let journal = app.root.join(journal::FILE);
    if journal.is_file() {
        entries.push((journal::FILE.to_owned(), journal));
    }
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, path) in entries {
        zip.start_file(name, zip::write::SimpleFileOptions::default()).map_err(failed)?;
        zip.write_all(&std::fs::read(path).map_err(failed)?).map_err(failed)?;
    }
    let bytes = zip.finish().map_err(failed)?.into_inner();
    let name = dir.file_name().unwrap_or_default().to_string_lossy().replace('"', "");
    let disposition = format!("attachment; filename=\"{name}-{}.zip\"", chrono::Local::now().format("%Y%m%d-%H%M"));
    Ok(([(CONTENT_TYPE, "application/zip".to_owned()), (CONTENT_DISPOSITION, disposition)], bytes).into_response())
}
