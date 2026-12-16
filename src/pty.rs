//! Terminals: commands on pseudo-terminals, owned by the server and shared
//! by the session, so everyone watching sees what runs, and a page that
//! reloads finds its terminals as they were.
//!
//!   POST   /api/pty?name=N&cmd=C&cwd=D&hint=H   run C (the user's shell when
//!          empty) in D as the terminal N, replacing one of that name. H is
//!          where to get the program, said if the shell cannot find it.
//!   DELETE /api/pty?name=N    end it
//!   GET    /api/pty?name=N    a WebSocket on it: the output so far, then as
//!          it comes. From the host, text is keystrokes and 4 bytes are the
//!          size (u16 cols, u16 rows); what a guest sends is dropped.
//!
//! The terminals are the host's. A guest has them only while driving, the
//! one guest the host gave the wheel: they may run a command (Run, Test,
//! REPL: never a bare shell), type in the terminal they started, and end
//! it. When the wheel leaves them what they started is stopped
//! (live.rs `drive`), so it is one guest's program at a time and no
//! longer than the host lets it be. It is no fence round what that
//! program does: the command is the page's to send, so whoever drives can
//! run whatever a program can.

use crate::live::Me;
use crate::server::{App, Outcome, Params, failed, hidden, resolve};
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Extension, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

/// How much output a terminal keeps for whoever attaches later.
const HISTORY: usize = 400_000;
static NEXT: AtomicU64 = AtomicU64::new(1);

pub struct Terminal {
    name: String,
    /// Tells a terminal from the one it replaced.
    id: u64,
    /// Who started it: the host (0), or the guest who was driving.
    owner: u64,
    output: broadcast::Sender<Vec<u8>>,
    state: Mutex<Pty>,
}

struct Pty {
    history: Vec<u8>,
    size: (u16, u16),
    running: bool,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

const fn size((cols, rows): (u16, u16)) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}

impl Terminal {
    pub fn describe(&self) -> Value {
        let state = self.state.lock().unwrap();
        json!({ "name": self.name, "id": self.id, "owner": self.owner, "running": state.running, "cols": state.size.0, "rows": state.size.1 })
    }

    pub fn owner(&self) -> u64 {
        self.owner
    }

    fn running(&self) -> bool {
        self.state.lock().unwrap().running
    }

    /// Output: kept, and sent to whoever is attached.
    fn emit(&self, bytes: &[u8]) {
        let mut state = self.state.lock().unwrap();
        state.history.extend_from_slice(bytes);
        if state.history.len() > HISTORY {
            let cut = state.history.len() - HISTORY / 2;
            state.history.drain(..cut);
        }
        let _ = self.output.send(bytes.to_vec());
    }

    /// Stop what runs in it. Not once it has exited: its number may be another's by then.
    pub fn kill(&self) {
        let mut state = self.state.lock().unwrap();
        if state.running {
            let _ = state.killer.kill();
        }
    }
}

/// COMMAND as the platform's shell runs it, or the shell itself.
fn shell(command: &str) -> CommandBuilder {
    let (program, flag) = if cfg!(windows) {
        ("cmd.exe".to_owned(), "/C")
    } else {
        (std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_owned()), "-c")
    };
    let mut builder = CommandBuilder::new(program);
    if !command.is_empty() {
        builder.args([flag, command]);
    }
    builder.env("TERM", "xterm-256color");
    builder
}

/// Take the terminals called `name` out of the session, ended.
fn end(app: &App, name: &str) {
    app.live.terminals(|all| all.retain(|terminal| terminal.name != name || { terminal.kill(); false }));
}

pub async fn start(State(app): State<Arc<App>>, Extension(me): Extension<Me>, Query(params): Query<Params>) -> Outcome<()> {
    let param = |key| params.get(key).cloned().unwrap_or_default();
    let (name, command, hint) = (param("name"), param("cmd"), param("hint"));
    // a guest, who is driving (server.rs guard): a command, where guests can see, in no terminal that someone else is using
    if me.0 != 0 {
        let refuse = |why: &str| Err((StatusCode::FORBIDDEN, why.to_owned()));
        if command.is_empty() || hidden(&param("cwd")) {
            return refuse("Only the host opens a shell.");
        }
        if app.live.terminals(|all| all.iter().any(|terminal| terminal.name == name && terminal.owner != me.0 && terminal.running())) {
            return refuse(&format!("The terminal {name} is in use: the host can close it."));
        }
    }
    let pair = native_pty_system().openpty(size((80, 24))).map_err(failed)?;
    let mut builder = shell(&command);
    builder.cwd(resolve(&app, &params, "cwd")?);
    let mut child = pair.slave.spawn_command(builder).map_err(failed)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(failed)?;
    let state = Pty {
        history: if command.is_empty() { Vec::new() } else { format!("\x1b[2m$ {command}\x1b[0m\r\n").into_bytes() },
        size: (80, 24),
        running: true,
        writer: pair.master.take_writer().map_err(failed)?,
        killer: child.clone_killer(),
        master: pair.master,
    };
    let terminal = Arc::new(Terminal { name: name.clone(), id: NEXT.fetch_add(1, Ordering::Relaxed), owner: me.0, output: broadcast::channel(256).0, state: Mutex::new(state) });
    end(&app, &name);
    app.live.terminals(|all| all.push(terminal.clone()));
    app.live.announce(&app);
    // the pty is blocking: a thread reads it out, then reports the exit
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(n @ 1..) = reader.read(&mut buffer) {
            terminal.emit(&buffer[..n]);
        }
        let code = child.wait().map_or(1, |status| status.exit_code());
        let missing = if code == 127 && !hint.is_empty() { format!(" Is it installed? {hint}") } else { String::new() };
        terminal.emit(format!("\r\n\x1b[2m[exit {code}]{missing}\x1b[0m\r\n").as_bytes());
        terminal.state.lock().unwrap().running = false;
        if !command.is_empty() {
            app.live.note(&app, "ran", serde_json::json!({ "command": command, "code": code }));
        }
        app.live.announce(&app);
    });
    Ok(())
}

pub async fn stop(State(app): State<Arc<App>>, Extension(me): Extension<Me>, Query(params): Query<Params>) {
    let name = params.get("name").map_or("", String::as_str);
    // a guest ends only what they started
    if me.0 == 0 || app.live.terminals(|all| all.iter().any(|terminal| terminal.name == name && terminal.owner == me.0)) {
        end(&app, name);
    }
    app.live.announce(&app);
}

pub async fn attach(State(app): State<Arc<App>>, Extension(me): Extension<Me>, Query(params): Query<Params>, upgrade: WebSocketUpgrade) -> Response {
    let name = params.get("name").map_or("", String::as_str);
    let Some(terminal) = app.live.terminals(|all| all.iter().find(|terminal| terminal.name == name).cloned()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let host = me.0 == 0;
    upgrade.on_upgrade(async move |mut socket| {
        // under one lock, so no output is missed or sent twice
        let (history, mut output) = {
            let state = terminal.state.lock().unwrap();
            (state.history.clone(), terminal.output.subscribe())
        };
        // a guest watches only while the session is open (live.rs `close`)
        let mut over = app.live.over.subscribe();
        if !app.live.admitted(me) {
            return;
        }
        if socket.send(Message::Binary(history.into())).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                bytes = output.recv() => match bytes {
                    Ok(bytes) => if socket.send(Message::Binary(bytes.into())).await.is_err() { break },
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(_) => break,
                },
                message = socket.recv() => match message {
                    // keystrokes: the host's, or those of the guest who started it, while they still drive
                    Some(Ok(Message::Text(keys))) if host || (terminal.owner == me.0 && app.live.drives(me)) => { let _ = terminal.state.lock().unwrap().writer.write_all(keys.as_bytes()); }
                    Some(Ok(Message::Binary(wide))) if host && wide.len() == 4 => {
                        let wide = (u16::from_le_bytes([wide[0], wide[1]]), u16::from_le_bytes([wide[2], wide[3]]));
                        {
                            let mut state = terminal.state.lock().unwrap();
                            state.size = wide;
                            let _ = state.master.resize(size(wide));
                        }
                        app.live.announce(&app);
                    }
                    Some(Ok(_)) => {}
                    _ => break,
                },
                _ = over.changed(), if !host => break,
            }
        }
    })
}
