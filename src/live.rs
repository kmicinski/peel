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
//! A fork lets everyone write at once without breaking that. The host
//! forks a file, or a hole in it (a selection: an expression, the body of
//! a function): each guest's editor comes free on a copy of their own,
//! all of it or only the hole, which goes nowhere but here, as their
//! proposal (the copy, or what they put in the hole). Proposals are kept
//! in memory, by guest number, and only the host may read them
//! (GET /api/proposals). The file itself still has one writer: the host,
//! who may put a proposal into it. Ending the fork forgets them all.
//!
//! Served for the public (`peel --public URL`), guests are anonymous:
//! "guest 7" to each other, with no name asked or kept, and the link to
//! join is short enough to read off a screen. Each gives a four-digit ID,
//! which the host alone sees, beside their proposal: it is what
//! attendance and bonuses are kept by (attendance.rs).
//!
//! Every page holds /api/live open. It hears, as JSON:
//!   {"you": id, "view": …}          once: who it is, and where the driver is
//!   {"session": {people, driver, asking, link, terminals, fork, anonymous}}   on every change;
//!                                   fork is {file, hole, started, proposals: how many} or null,
//!                                   hole the selection forked as Monaco's four numbers, or null
//!   {"from": id, "view": …}, {"from": id, "edit": …}   the driver's, relayed
//!   {"journal": event}              each new line of the journal (journal.rs)
//! and says:
//!   {"name": …}   {"view": …}   {"edit": …}   {"ask": true}
//!   {"drive": 0 | id | "claude"}    the host, to anyone; a guest, to give it back
//!   {"fork": path | null, "hole": …, "base": text}   the host: fork that file as it
//!                                   stands (base), all of it or the hole; or end the fork
//!   {"propose": text}               a guest, during a fork: their copy, whole, or their hole's text
//!   {"id": "1234"}                  a guest: their four-digit ID

use crate::server::{App, failed};
use crate::{attendance, journal, pty};
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Extension, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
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
    /// The fork, and each guest's proposal in it.
    fork: Option<Fork>,
    proposals: BTreeMap<u64, String>,
    /// The guests whose proposal the host has marked for a bonus.
    bonuses: BTreeSet<u64>,
    /// Counts every change to the proposals, so the host's page fetches them only when there is one.
    revision: u64,
    /// Each guest's four-digit ID, and how often they have changed it.
    ids: HashMap<u64, (String, u8)>,
    /// Where the driver last was, for whoever joins.
    view: Value,
    terminals: Vec<Arc<pty::Terminal>>,
}

struct Fork {
    file: String,
    /// The selection forked, as the page gave it, or null for the whole file.
    hole: Value,
    /// The file as it stood: what every guest's copy starts from.
    base: String,
    /// When it began, which is its name in the attendance record.
    started: String,
}

/// The most a proposal may be: a file of source, not a place to keep things.
const PROPOSAL: usize = 100_000;
/// The most a forked file may be.
const BASE: usize = 1_000_000;
/// The most guests one run admits: each may hold a proposal in memory.
const GUESTS: usize = 2000;
/// How often a guest may correct their ID: a typo, not a way to fill the record.
const CORRECTIONS: u8 = 3;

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
            fork: None,
            proposals: BTreeMap::new(),
            bonuses: BTreeSet::new(),
            revision: 0,
            ids: HashMap::new(),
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
        let secret = (inner.join.as_deref() == Some(token) && inner.secrets.len() <= GUESTS).then(secret)?;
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
    pub fn announce(&self, app: &App) {
        let inner = self.inner.lock().unwrap();
        let session = json!({
            "people": inner.here.iter().map(|(id, (name, _))| json!([id, name])).collect::<Vec<_>>(),
            "driver": inner.driver,
            "asking": inner.asking,
            "link": inner.link,
            "fork": inner.fork.as_ref().map(|fork| json!({ "file": fork.file, "hole": fork.hole, "started": fork.started, "proposals": inner.proposals.len() })),
            "anonymous": app.public.is_some(),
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
        self.announce(app);
    }

    /// What a page said.
    fn hear(&self, app: &App, me: Me, text: &str) {
        let Ok(mut said) = serde_json::from_str::<Value>(text) else { return };
        let host = me.0 == 0;
        if said.get("fork").is_some() {
            let base = said["base"].as_str().unwrap_or_default();
            if host && base.len() <= BASE {
                let fork = said["fork"].as_str().map(|file| Fork { file: file.to_owned(), hole: said["hole"].clone(), base: base.to_owned(), started: journal::now() });
                if let Some(fork) = &fork {
                    attendance::note(&app.root, json!({ "kind": "fork", "fork": fork.started, "file": fork.file }));
                }
                {
                    let mut inner = self.inner.lock().unwrap();
                    inner.fork = fork;
                    inner.proposals.clear();
                    inner.bonuses.clear();
                    inner.revision += 1;
                }
                self.drive(app, json!(0), false); // the file itself stays the host's, who may put a proposal into it
            }
        } else if let Some(text) = said["propose"].as_str() {
            // the first from a guest in this fork is their answer to it: (who, the fork, its file)
            let answer = {
                let mut inner = self.inner.lock().unwrap();
                let who = inner.ids.get(&me.0).map(|(id, _)| id.clone());
                // for the public, a proposal is somebody's: it waits for an ID
                let taken = !host && text.len() <= PROPOSAL && (who.is_some() || app.public.is_none());
                let fork = inner.fork.as_ref().filter(|_| taken).map(|fork| (fork.started.clone(), fork.file.clone()));
                fork.and_then(|(started, file)| {
                    inner.revision += 1;
                    inner.proposals.insert(me.0, text.to_owned()).is_none().then_some((who, started, file))
                })
            };
            if let Some((who, started, file)) = answer {
                if let Some(id) = who {
                    attendance::note(&app.root, json!({ "kind": "answer", "id": id, "fork": started, "file": file }));
                }
                self.announce(app);
            }
        } else if let Some(id) = said["id"].as_str().filter(|id| !host && id.len() == 4 && id.bytes().all(|digit| digit.is_ascii_digit())) {
            let new = {
                let mut inner = self.inner.lock().unwrap();
                let (was, corrections) = inner.ids.get(&me.0).cloned().unwrap_or_default();
                let new = was != id && corrections <= CORRECTIONS;
                if new {
                    inner.ids.insert(me.0, (id.to_owned(), corrections + 1));
                    inner.revision += 1;
                }
                new
            };
            if new {
                attendance::note(&app.root, json!({ "kind": "here", "id": id }));
            }
        } else if let Some(name) = said["name"].as_str().filter(|_| host || app.public.is_none()) {
            let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
            if let Some(person) = self.inner.lock().unwrap().here.get_mut(&me.0) {
                person.0 = name;
            }
            self.announce(app);
        } else if said["ask"] == true {
            self.inner.lock().unwrap().asking = Some(me.0);
            self.announce(app);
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
            json!({ "you": me.0, "view": inner.view })
        };
        if socket.send(Message::Text(view.to_string().into())).await.is_err() {
            return;
        }
        app.live.announce(&app);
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
        if left_driving { app.live.drive(&app, json!(0), true) } else { app.live.announce(&app) }
    })
}

/// Open the session to others, and answer the link they join by.
pub async fn share(State(app): State<Arc<App>>) -> Result<String, (StatusCode, String)> {
    let shared = app.live.inner.lock().unwrap().link.clone();
    let link = match shared {
        Some(link) => link,
        None => {
            // served for the public already: the same door, and a link short enough to read off a screen
            let (join, link, listener) = match &app.public {
                Some(public) => {
                    let join = secret()[..8].to_owned();
                    (join.clone(), format!("{public}/?join={join}"), None)
                }
                None => {
                    let listener = tokio::net::TcpListener::bind(("0.0.0.0", 0)).await.map_err(failed)?;
                    let join = secret();
                    (join.clone(), format!("http://{}:{}/?join={join}", address(), listener.local_addr().map_err(failed)?.port()), Some(listener))
                }
            };
            {
                let mut inner = app.live.inner.lock().unwrap();
                inner.join = Some(join);
                inner.link = Some(link.clone());
            }
            if let Some(listener) = listener {
                let router = crate::server::router(app.clone());
                tokio::spawn(async move { axum::serve(listener, router).await });
            }
            app.live.announce(&app);
            link
        }
    };
    if app.public.is_some() {
        return Ok(link);
    }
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

impl Inner {
    /// Who a guest is to the host: their ID, else their name.
    fn who(&self, guest: u64) -> String {
        let name = || self.here.get(&guest).map_or(format!("guest {guest}"), |(name, _)| name.clone());
        self.ids.get(&guest).map_or_else(name, |(id, _)| id.clone())
    }
}

/// What has been proposed in the fork, for the host:
/// {revision, proposals: [[guest, who, text, bonus]]}. With ?since=R, the
/// revision the page last saw, the proposals are left out when nothing changed.
pub async fn proposals(State(app): State<Arc<App>>, Query(params): Query<HashMap<String, String>>) -> Json<Value> {
    let inner = app.live.inner.lock().unwrap();
    if params.get("since").and_then(|since| since.parse().ok()) == Some(inner.revision) {
        return Json(json!({ "revision": inner.revision }));
    }
    let all: Vec<_> = inner.proposals.iter().map(|(guest, text)| json!([guest, inner.who(*guest), text, inner.bonuses.contains(guest)])).collect();
    Json(json!({ "revision": inner.revision, "proposals": all }))
}

/// The fork, for a guest coming into it: the file, the hole, the text
/// their copy starts from, and what they had proposed. Null when there is none.
pub async fn fork(State(app): State<Arc<App>>, Extension(me): Extension<Me>) -> Json<Value> {
    let inner = app.live.inner.lock().unwrap();
    Json(inner.fork.as_ref().map_or(Value::Null, |fork| {
        json!({ "file": fork.file, "hole": fork.hole, "base": fork.base, "started": fork.started, "proposal": inner.proposals.get(&me.0) })
    }))
}

/// The host marks a guest's proposal for a bonus (?guest=N&on=true), or
/// takes the mark back. The proposal as it stood is kept with the mark.
pub async fn bonus(State(app): State<Arc<App>>, Query(params): Query<HashMap<String, String>>) -> StatusCode {
    let Some(guest) = params.get("guest").and_then(|guest| guest.parse::<u64>().ok()) else { return StatusCode::BAD_REQUEST };
    let on = params.get("on").is_some_and(|on| on == "true");
    let event = {
        let mut inner = app.live.inner.lock().unwrap();
        let (Some(fork), Some(text)) = (inner.fork.as_ref(), inner.proposals.get(&guest)) else { return StatusCode::NOT_FOUND };
        let event = json!({ "kind": "bonus", "id": inner.who(guest), "fork": fork.started, "file": fork.file, "on": on, "text": text });
        let changed = if on { inner.bonuses.insert(guest) } else { inner.bonuses.remove(&guest) };
        inner.revision += 1;
        changed.then_some(event)
    };
    if let Some(event) = event {
        attendance::note(&app.root, event);
    }
    StatusCode::NO_CONTENT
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
