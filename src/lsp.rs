//! Language servers: GET /api/lsp?cmd=C&cwd=D runs C, a language server
//! speaking LSP on its standard input and output, in the project directory
//! D, and carries its messages over a WebSocket: one JSON-RPC message per
//! text frame. The Content-Length framing stays on this side. The server
//! lives as long as the socket (web/lsp.js is the other end).

use crate::server::{App, Outcome, Params, failed, resolve};
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::Response;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

/// The next message's body: headers up to a blank line, then Content-Length bytes.
async fn message(output: &mut (impl AsyncBufReadExt + Unpin)) -> Option<String> {
    let mut length = 0;
    loop {
        let mut header = String::new();
        if output.read_line(&mut header).await.ok()? == 0 {
            return None;
        }
        match header.trim().split_once(": ") {
            Some((name, value)) if name.eq_ignore_ascii_case("content-length") => length = value.parse().ok()?,
            Some(_) => {}
            None => break,
        }
    }
    let mut body = vec![0; length];
    output.read_exact(&mut body).await.ok()?;
    String::from_utf8(body).ok()
}

pub async fn connect(State(app): State<Arc<App>>, Query(params): Query<Params>, upgrade: WebSocketUpgrade) -> Outcome<Response> {
    let command = params.get("cmd").map_or("", String::as_str);
    let mut shell = if cfg!(windows) {
        let mut shell = tokio::process::Command::new("cmd.exe");
        shell.args(["/C", command]);
        shell
    } else {
        // exec: the server takes the shell's place, so killing one kills the other
        let mut shell = tokio::process::Command::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_owned()));
        shell.args(["-c", &format!("exec {command}")]);
        shell
    };
    shell.current_dir(resolve(&app, &params, "cwd")?).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let mut server = shell.spawn().map_err(failed)?;
    let (mut input, output) = (server.stdin.take().unwrap(), server.stdout.take().unwrap());
    // its own task, so a message half read is never dropped by the select below
    let (said, mut says) = tokio::sync::mpsc::channel(64);
    tokio::spawn(async move {
        let mut output = BufReader::new(output);
        while let Some(body) = message(&mut output).await {
            if said.send(body).await.is_err() {
                break;
            }
        }
    });
    Ok(upgrade.on_upgrade(async move |mut socket| {
        let _server = server; // dropped, and so killed, when the socket goes
        loop {
            tokio::select! {
                body = says.recv() => match body {
                    Some(body) => if socket.send(Message::Text(body.into())).await.is_err() { break },
                    None => break,
                },
                heard = socket.recv() => match heard {
                    Some(Ok(Message::Text(body))) => {
                        let framed = format!("Content-Length: {}\r\n\r\n{}", body.len(), body.as_str());
                        if input.write_all(framed.as_bytes()).await.is_err() { break }
                    }
                    Some(Ok(_)) => {}
                    _ => break,
                },
            }
        }
    }))
}
