//! Live sessions: everyone looking at this project, and who is driving.
//!
//! One wheel. The driver is a person (0, the host, or a guest) or Claude,
//! and only the driver changes files: everyone else's editor is read-only
//! and follows the driver's. With one writer there is nothing to merge.
//!
//! The host opens the session (POST /api/share: a second listener on every
//! interface, and a link to join by). A guest who follows the link gets a
//! cookie of their own, and may then look, and edit while driving. Only
//! the host runs commands, and guests never see dotfiles (server.rs guard).
//!
//! Every page holds /api/live open. It hears, as JSON:
//!   {"you": id, "view": …}          once: who it is, and where the driver is
//!   {"session": {people, driver, asking, link, terminals}}   on every change
//!   {"from": id, "view": …}, {"from": id, "edit": …}   the driver's, relayed
//!   {"journal": event}              each new line of the journal (journal.rs)
//! and says:
//!   {"name": …}   {"view": …}   {"edit": …}   {"ask": true}
//!   {"drive": 0 | id | "claude"}    the host, to anyone; a guest, to give it back

use crate::server::{App, failed};
use crate::{journal, pty};
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::Response;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::hash::{BuildHasher, Hasher};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

/// Who a request comes from: 0 is the host, the rest are guests.
#[derive(Clone, Copy, PartialEq)]
pub struct Me(pub u64);

pub struct Live {
    /// What every page hears.
    pub events: broadcast::Sender<String>,
    inner: Mutex<Inner>,
}

struct Inner {
    /// Cookie to person. The host's is the token of the link peel prints.
    secrets: HashMap<String, u64>,
    /// The token of the link to join by, while the session is shared.
    join: Option<String>,
    link: Option<String>,
    /// Who is connected: their name, and how many pages they have open.
    here: BTreeMap<u64, (String, usize)>,
    /// A person's id, or "claude".
    driver: Value,
    /// What Claude Code's hook reads (journal.rs): { driver, view, ran }, the
    /// driver by name and the command that last finished with its exit code.
    session: Value,
    asking: Option<u64>,
    /// Where the driver last was, for whoever joins.
    view: Value,
    terminals: Vec<Arc<pty::Terminal>>,
}

/// 128 bits nobody else can guess, from the standard library's hash seeds.
pub fn secret() -> String {
    (0..2).map(|_| format!("{:016x}", std::hash::RandomState::new().build_hasher().finish())).collect()
}

/// This machine's address on the network: the one its default route uses.
/// (Connecting a UDP socket picks the route and sends nothing.)
fn address() -> String {
    let local = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|socket| socket.connect("192.0.2.1:9").and_then(|()| socket.local_addr()));
    local.map_or("127.0.0.1".to_owned(), |local| local.ip().to_string())
}

impl Live {
    pub fn new(host: &str) -> Live {
        let inner = Inner {
            secrets: HashMap::from([(host.to_owned(), 0)]),
            join: None,
            link: None,
            here: BTreeMap::new(),
            driver: json!(0),
            session: json!({}),
            asking: None,
            view: Value::Null,
            terminals: Vec::new(),
        };
        Live { events: broadcast::channel(256).0, inner: Mutex::new(inner) }
    }

    /// Whose cookie `secret` is.
    pub fn who(&self, secret: &str) -> Option<Me> {
        self.inner.lock().unwrap().secrets.get(secret).map(|id| Me(*id))
    }

    /// A new guest's cookie, for the right join token.
    pub fn admit(&self, token: &str) -> Option<String> {
        let mut inner = self.inner.lock().unwrap();
        let secret = (inner.join.as_deref() == Some(token)).then(secret)?;
        let id = inner.secrets.len() as u64;
        inner.secrets.insert(secret.clone(), id);
        Some(secret)
    }

    pub fn drives(&self, me: Me) -> bool {
        self.inner.lock().unwrap().driver == json!(me.0)
    }

    /// Whether `me` is the one the others watch: the driver, or the host
    /// while Claude drives, whose screen is what Claude is told about.
    fn leads(&self, me: Me) -> bool {
        let driver = &self.inner.lock().unwrap().driver;
        *driver == json!(me.0) || (me.0 == 0 && *driver == "claude")
    }

    pub fn terminals<T>(&self, change: impl FnOnce(&mut Vec<Arc<pty::Terminal>>) -> T) -> T {
        change(&mut self.inner.lock().unwrap().terminals)
    }

    /// Tell every page how the session stands.
    pub fn announce(&self) {
        let inner = self.inner.lock().unwrap();
        let session = json!({
            "people": inner.here.iter().map(|(id, (name, _))| json!([id, name])).collect::<Vec<_>>(),
            "driver": inner.driver,
            "asking": inner.asking,
            "link": inner.link,
            "terminals": inner.terminals.iter().map(|terminal| terminal.describe()).collect::<Vec<_>>(),
        });
        let _ = self.events.send(json!({ "session": session }).to_string());
    }

    /// Note `key` of the session for Claude Code's hook, in the session file.
    pub fn note(&self, app: &App, key: &str, value: Value) {
        let mut inner = self.inner.lock().unwrap();
        inner.session[key] = value;
        let _ = std::fs::write(&app.session_file, inner.session.to_string());
    }

    /// Hand the wheel over.
    pub fn drive(&self, app: &App, driver: Value, journaled: bool) {
        let name = {
            let mut inner = self.inner.lock().unwrap();
            inner.driver = driver.clone();
            inner.asking = None;
            let person = driver.as_u64().and_then(|id| inner.here.get(&id)).map(|(name, _)| name.clone());
            person.unwrap_or_else(|| if driver == "claude" { journal::CLAUDE.to_owned() } else { "host".to_owned() })
        };
        self.note(app, "driver", json!(name));
        if journaled {
            let _ = journal::append(&app.root, json!({ "kind": "drive", "who": name }));
        }
        self.announce();
    }

    /// What a page said.
    fn hear(&self, app: &App, me: Me, text: &str) {
        let Ok(mut said) = serde_json::from_str::<Value>(text) else { return };
        let host = me.0 == 0;
        if let Some(name) = said["name"].as_str() {
            let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
            if let Some(person) = self.inner.lock().unwrap().here.get_mut(&me.0) {
                person.0 = name;
            }
            self.announce();
        } else if said["ask"] == true {
            self.inner.lock().unwrap().asking = Some(me.0);
            self.announce();
        } else if !said["drive"].is_null() {
            // the host gives the wheel to anyone; a guest only gives it back
            if host || (self.drives(me) && said["drive"] == 0) {
                self.drive(app, said["drive"].take(), true);
            }
        } else if !said["edit"].is_null() {
            // one writer: an edit goes on only from the driver
            if self.drives(me) {
                said["from"] = json!(me.0);
                let _ = self.events.send(said.to_string());
            }
        } else if !said["view"].is_null() && self.leads(me) {
            self.inner.lock().unwrap().view = said["view"].clone();
            self.note(app, "view", said["view"].clone());
            said["from"] = json!(me.0);
            let _ = self.events.send(said.to_string());
        }
    }
}

pub async fn connect(State(app): State<Arc<App>>, Extension(me): Extension<Me>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.on_upgrade(async move |mut socket| {
        let mut events = app.live.events.subscribe();
        let view = {
            let mut inner = app.live.inner.lock().unwrap();
            let name = if me.0 == 0 { app.host.clone() } else { format!("guest {}", me.0) };
            inner.here.entry(me.0).or_insert((name, 0)).1 += 1;
            inner.view.clone()
        };
        if socket.send(Message::Text(json!({ "you": me.0, "view": view }).to_string().into())).await.is_err() {
            return;
        }
        app.live.announce();
        loop {
            tokio::select! {
                event = events.recv() => match event {
                    Ok(event) => if socket.send(Message::Text(event.into())).await.is_err() { break },
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(_) => break,
                },
                message = socket.recv() => match message {
                    Some(Ok(Message::Text(text))) => app.live.hear(&app, me, &text),
                    Some(Ok(_)) => {}
                    _ => break,
                },
            }
        }
        // gone; and a guest who leaves while driving leaves the wheel to the host
        let left_driving = {
            let mut inner = app.live.inner.lock().unwrap();
            let pages = inner.here.get_mut(&me.0).map_or(0, |person| { person.1 -= 1; person.1 });
            if pages == 0 {
                inner.here.remove(&me.0);
            }
            pages == 0 && me.0 != 0 && inner.driver == json!(me.0)
        };
        if left_driving { app.live.drive(&app, json!(0), true) } else { app.live.announce() }
    })
}

/// Open the session to others, and answer the link they join by.
pub async fn share(State(app): State<Arc<App>>) -> Result<String, (StatusCode, String)> {
    let shared = app.live.inner.lock().unwrap().link.clone();
    let link = match shared {
        Some(link) => link,
        None => {
            let listener = tokio::net::TcpListener::bind(("0.0.0.0", 0)).await.map_err(failed)?;
            let join = secret();
            let link = format!("http://{}:{}/?join={join}", address(), listener.local_addr().map_err(failed)?.port());
            {
                let mut inner = app.live.inner.lock().unwrap();
                inner.join = Some(join);
                inner.link = Some(link.clone());
            }
            let router = crate::server::router(app.clone());
            tokio::spawn(async move { axum::serve(listener, router).await });
            app.live.announce();
            link
        }
    };
    let port: u16 = link.rsplit(':').next().and_then(|rest| rest.split('/').next()).and_then(|port| port.parse().ok()).unwrap_or(0);
    // A firewall that blocks peel lets the connection open and then drops it,
    // so the link looks fine and nobody can use it: try it from here, and say.
    let reached = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut socket = tokio::net::TcpStream::connect((address(), port)).await.ok()?;
        socket.write_all(b"GET / HTTP/1.0\r\n\r\n").await.ok()?;
        socket.read(&mut [0; 1]).await.ok().filter(|read| *read > 0)
    });
    if reached.await.ok().flatten().is_none() {
        return Ok(format!("{link}\nThis computer's firewall is refusing connections to peel, so the link will not open yet. On a Mac: System Settings › Network › Firewall › Options, set peel to \"Allow incoming connections\". On this computer itself, http://localhost:{port}/?join=… works meanwhile."));
    }
    Ok(link)
}

/// Every new line of the journal goes to every page, as it is written.
pub async fn tail(app: Arc<App>) {
    let path = app.root.join(journal::FILE);
    let size = || std::fs::metadata(&path).map_or(0, |meta| meta.len() as usize);
    let mut seen = size();
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let now = size();
        if now > seen {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            for line in text.get(seen..).unwrap_or_default().lines() {
                let _ = app.live.events.send(format!("{{\"journal\":{line}}}"));
            }
        }
        seen = now;
    }
}
