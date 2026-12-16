//! Live sessions: everyone looking at this project, and who is driving.
//!
//! One wheel. The driver is a person (0, the host, or a guest) or Claude,
//! and only the driver changes files: everyone else's editor is read-only
//! and follows the driver's. With one writer there is nothing to merge.
//!
//! The host opens the session (POST /api/share: a second listener on every
//! interface, and a link to join by) and closes it (DELETE /api/share). A
//! guest who follows the link while it is open gets a cookie of their own,
//! and may then look, and edit while driving. Closing takes every guest's
//! cookie back and ends their connections: the link is a door that is
//! open from one to the other and at no other time. The host runs
//! commands, and so may the guest who is driving, until the wheel leaves
//! them (pty.rs). Guests never see dotfiles (server.rs guard).
//!
//! A fork lets everyone write at once without breaking that. The host
//! forks a file, or a hole in it (a selection: an expression, the body of
//! a function): each guest's editor comes free on a copy of their own,
//! all of it or only the hole, which goes nowhere but here, as their
//! proposal (the copy, or what they put in the hole). The host may say
//! with the fork what is to be done (its prompt). What a guest has so far
//! is kept so that they find it again, and is nobody else's to see: it is
//! their proposal once they submit it, and only then does the host see it
//! or count it (GET /api/proposals), as often as they like to submit
//! again. All of it is in memory, by guest number. The file itself still
//! has one writer: the host, who may put a proposal into it. Ending the
//! fork forgets them all. The forks of one session are numbered as they
//! come, which is what they are called: Peel 1, Peel 2, the problems
//! peeled off. A problem made ready beforehand brings its own number.
//!
//! Served for the public (`peel --public URL`), the session is a class:
//! the host begins it and ends it, and the link is the same every time
//! (`code`), to hand out once. Guests are anonymous: "guest 7" to each
//! other, with no name asked or kept. Each gives a four-digit ID at the
//! door, one the class list has when there is a list (attendance.rs), and
//! is let in only then. The host alone sees it, beside their proposal: it
//! is what attendance and bonuses are kept by.
//!
//! Every page holds /api/live open. It hears, as JSON:
//!   {"you": id, "id": …, "view": …} once: who it is, a guest's four-digit ID, and where the driver is
//!   {"session": {people, driver, asking, link, open, terminals, fork, peels, anonymous}}   on every change;
//!                                   peels is the highest number a fork has had since the session opened;
//!                                   fork is {file, hole, prompt, peel, started, proposals, writing} or null:
//!                                   hole the selection forked as Monaco's four numbers, or null;
//!                                   proposals how many have submitted, writing how many have
//!                                   something they have not
//!   {"from": id, "view": …}, {"from": id, "edit": …}   the driver's, relayed
//!   {"from": id, "point": …}        where the mouse of the one the others watch is in the text, relayed
//!   {"journal": event}              each new line of the journal (journal.rs)
//!   {"over": true}                  a guest, last: the host closed the session
//! and says:
//!   {"name": …}   {"view": …}   {"edit": …}   {"point": …}   {"ask": true}
//!   {"drive": 0 | id | "claude"}    the host, to anyone; a guest, to give it back
//!   {"fork": path | null, "hole": …, "base": text, "prompt": text, "peel": n}   the host: fork
//!                                   that file as it stands (base), all of it or the hole, saying
//!                                   what to do with it, as problem n (the next, when not given);
//!                                   or end the fork
//!   {"propose": text}               a guest, during a fork: their copy, whole, or their hole's
//!                                   text, as far as they have got
//!   {"submit": text}                the same, done: their proposal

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
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, watch};

/// Who a request comes from: 0 is the host, the rest are guests.
#[derive(Clone, Copy, PartialEq)]
pub struct Me(pub u64);

pub struct Live {
    /// What every page hears.
    pub events: broadcast::Sender<String>,
    /// Counts the times the session has closed: when it moves, a guest's
    /// connections end (`connect`, pty.rs `attach`).
    pub over: watch::Sender<u64>,
    inner: Mutex<Inner>,
}

/// Why someone with a link is not let in (`Live::admit`).
pub enum Refused {
    /// Not the link's token.
    Stranger,
    /// The session is not open: class is not in session.
    Closed,
    /// Who are you? With what was wrong with the ID given, if one was.
    Ask(&'static str),
}

struct Inner {
    /// Cookie to person. The host's is the token of the link peel prints.
    secrets: HashMap<String, u64>,
    /// The token of the link to join by, and the link: made when the session
    /// first opens, or for the public at the start, the same every run.
    join: Option<String>,
    link: Option<String>,
    /// Whether the link lets anyone in: for the public, whether class is in session.
    open: bool,
    /// The number the next guest gets: never one a guest has had.
    next: u64,
    /// Who is connected: their name, and how many pages they have open.
    here: BTreeMap<u64, (String, usize)>,
    /// A person's id, or "claude".
    driver: Value,
    /// What Claude Code's hook reads (journal.rs): { driver, view, ran }, the
    /// driver by name and the command that last finished with its exit code.
    session: Value,
    asking: Option<u64>,
    /// The fork, what each guest has written in it so far, and what each has submitted.
    fork: Option<Fork>,
    drafts: BTreeMap<u64, String>,
    proposals: BTreeMap<u64, String>,
    /// The guests whose proposal the host has marked for a bonus.
    bonuses: BTreeSet<u64>,
    /// Counts every change to the proposals, so the host's page fetches them only when there is one.
    revision: u64,
    /// The highest number a fork has had since the session opened.
    peels: u64,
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
    /// What the host asks for, shown to every guest; empty when nothing was said.
    prompt: String,
    /// Its number among the session's forks.
    peel: u64,
    /// When it began, which is its name in the attendance record.
    started: String,
}

/// The most a proposal may be: a file of source, not a place to keep things.
const PROPOSAL: usize = 100_000;
/// The most a fork's prompt may be: a sentence or two.
const PROMPT: usize = 600;
/// The most a forked file may be.
const BASE: usize = 1_000_000;
/// The most guests one run admits: each may hold a proposal in memory.
const GUESTS: usize = 2000;
/// How often a guest may correct their ID: a typo, not a way to fill the record.
const CORRECTIONS: u8 = 3;
/// Where the code of the public's link is kept, in the project.
const CODE: &str = ".peel/join";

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

/// The code in the public's link: the same every run, so that the link
/// can be handed out once and the door (open, shut) is what changes. It is
/// kept in ROOT/.peel/join, where the host may write one of their own
/// (eight or more letters and digits); delete the file for a new one.
fn code(root: &Path) -> String {
    let file = root.join(CODE);
    let kept = std::fs::read_to_string(&file).ok().map(|code| code.trim().to_owned());
    kept.filter(|code| code.len() >= 8 && code.bytes().all(|byte| byte.is_ascii_alphanumeric())).unwrap_or_else(|| {
        let code = secret()[..8].to_owned();
        let _ = std::fs::create_dir_all(root.join(".peel")).and_then(|()| std::fs::write(&file, &code));
        code
    })
}

impl Live {
    /// `public` is the address the public reaches this at, when it is served for them.
    pub fn new(host: &str, root: &Path, public: Option<&str>) -> Live {
        let join = public.map(|_| code(root));
        let inner = Inner {
            secrets: HashMap::from([(host.to_owned(), 0)]),
            link: public.zip(join.as_ref()).map(|(public, join)| format!("{public}/?join={join}")),
            join,
            open: false,
            next: 1,
            here: BTreeMap::new(),
            driver: json!(0),
            session: json!({}),
            asking: None,
            fork: None,
            drafts: BTreeMap::new(),
            proposals: BTreeMap::new(),
            bonuses: BTreeSet::new(),
            revision: 0,
            peels: 0,
            ids: HashMap::new(),
            view: Value::Null,
            terminals: Vec::new(),
        };
        Live { events: broadcast::channel(256).0, over: watch::channel(0).0, inner: Mutex::new(inner) }
    }

    /// Whose cookie `secret` is.
    pub fn who(&self, secret: &str) -> Option<Me> {
        self.inner.lock().unwrap().secrets.get(secret).map(|id| Me(*id))
    }

    /// Whether `me` may still be here: the host, or a guest the session has not closed on.
    pub fn admitted(&self, me: Me) -> bool {
        me.0 == 0 || self.inner.lock().unwrap().secrets.values().any(|id| *id == me.0)
    }

    /// Someone at the door with the link's `token`: a new guest's cookie, or
    /// why not. The door is open while the session is. For the public they
    /// say who they are first: `id`, four digits the class list has.
    pub fn admit(&self, app: &App, token: &str, id: Option<&str>) -> Result<String, Refused> {
        let mut inner = self.inner.lock().unwrap();
        if inner.join.as_deref() != Some(token) {
            return Err(Refused::Stranger);
        }
        if !inner.open {
            return Err(Refused::Closed);
        }
        if app.public.is_some() {
            attendance::enrolled(&app.root, id.ok_or(Refused::Ask(""))?).map_err(Refused::Ask)?;
        }
        if inner.secrets.len() > GUESTS {
            return Err(Refused::Ask("The class is full."));
        }
        let (secret, guest) = (secret(), inner.next);
        inner.next += 1;
        inner.secrets.insert(secret.clone(), guest);
        if let Some(id) = id.filter(|_| app.public.is_some()) {
            inner.ids.insert(guest, (id.to_owned(), 0));
            inner.revision += 1;
            attendance::note(&app.root, json!({ "kind": "here", "id": id }));
        }
        Ok(secret)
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
            "open": inner.open,
            "fork": inner.fork.as_ref().map(|fork| json!({
                "file": fork.file, "hole": fork.hole, "prompt": fork.prompt, "peel": fork.peel, "started": fork.started,
                "proposals": inner.proposals.len(), "writing": inner.drafts.keys().filter(|guest| inner.writing(**guest)).count(),
            })),
            "peels": inner.peels,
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

    /// Hand the wheel over. What a guest was running stops when it is no longer theirs.
    pub fn drive(&self, app: &App, driver: Value, journaled: bool) {
        let name = {
            let mut inner = self.inner.lock().unwrap();
            inner.driver = driver.clone();
            inner.asking = None;
            for terminal in inner.terminals.iter().filter(|terminal| terminal.owner() != 0 && driver != json!(terminal.owner())) {
                terminal.kill();
            }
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
                let prompt: String = said["prompt"].as_str().unwrap_or_default().trim().chars().filter(|c| !c.is_control()).take(PROMPT).collect();
                let mut inner = self.inner.lock().unwrap();
                // its number: the one it brings, else the one after the last
                let peel = said["peel"].as_u64().filter(|peel| (1..1000).contains(peel)).unwrap_or(inner.peels + 1);
                let fork = said["fork"].as_str().map(|file| Fork { file: file.to_owned(), hole: said["hole"].clone(), base: base.to_owned(), prompt, peel, started: journal::now() });
                if let Some(fork) = &fork {
                    inner.peels = inner.peels.max(peel);
                    attendance::note(&app.root, json!({ "kind": "fork", "fork": fork.started, "file": fork.file, "peel": peel }));
                }
                inner.fork = fork;
                inner.drafts.clear();
                inner.proposals.clear();
                inner.bonuses.clear();
                inner.revision += 1;
                drop(inner);
                self.drive(app, json!(0), false); // the file itself stays the host's, who may put a proposal into it
            }
        } else if let Some((text, done)) = said["submit"].as_str().map(|text| (text, true)).or(said["propose"].as_str().map(|text| (text, false))) {
            // what a guest has so far, or with `done` their proposal. The first
            // they submit in this fork is their answer to it: (who, the fork, its file)
            let (answer, changed) = {
                let mut inner = self.inner.lock().unwrap();
                let who = inner.ids.get(&me.0).map(|(id, _)| id.clone());
                // for the public, a proposal is somebody's: it waits for an ID
                let taken = !host && text.len() <= PROPOSAL && (who.is_some() || app.public.is_none());
                let Some((started, file)) = inner.fork.as_ref().filter(|_| taken).map(|fork| (fork.started.clone(), fork.file.clone())) else { return };
                let before = (inner.drafts.contains_key(&me.0), inner.writing(me.0));
                inner.drafts.insert(me.0, text.to_owned());
                let first = done && inner.proposals.insert(me.0, text.to_owned()).is_none();
                if done {
                    inner.revision += 1;
                }
                // everyone is told when the counts move, not at every key
                (first.then_some((who, started, file)), done || before != (true, inner.writing(me.0)))
            };
            if let Some((Some(id), started, file)) = answer {
                attendance::note(&app.root, json!({ "kind": "answer", "id": id, "fork": started, "file": file }));
            }
            if changed {
                self.announce(app);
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
        } else if !said["point"].is_null() && self.leads(me) {
            // where their mouse is: passed on and not kept, there is one for every move
            said["from"] = json!(me.0);
            let _ = self.events.send(said.to_string());
        }
    }
}

pub async fn connect(State(app): State<Arc<App>>, Extension(me): Extension<Me>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.on_upgrade(async move |mut socket| {
        let mut events = app.live.events.subscribe();
        let mut over = app.live.over.subscribe();
        // after subscribing, so a session that closes from here on is heard of
        if !app.live.admitted(me) {
            return;
        }
        let view = {
            let mut inner = app.live.inner.lock().unwrap();
            let name = if me.0 == 0 { app.host.clone() } else { format!("guest {}", me.0) };
            inner.here.entry(me.0).or_insert((name, 0)).1 += 1;
            json!({ "you": me.0, "id": inner.ids.get(&me.0).map(|(id, _)| id), "view": inner.view })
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
                // the session closed: a guest is told, and hears no more
                _ = over.changed(), if me.0 != 0 => {
                    let _ = socket.send(Message::Text(json!({ "over": true }).to_string().into())).await;
                    break;
                }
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

/// Open the session to others, and answer the link they join by, with
/// under it anything the host should know. For the public this begins class.
pub async fn share(State(app): State<Arc<App>>) -> Result<String, (StatusCode, String)> {
    let made = app.live.inner.lock().unwrap().link.clone();
    let link = match made {
        Some(link) => link,
        None => {
            // on the host's own computer: a second listener, on every interface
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
            link
        }
    };
    let opened = !std::mem::replace(&mut app.live.inner.lock().unwrap().open, true);
    if opened {
        app.live.inner.lock().unwrap().peels = 0; // a new session's problems are counted from one
        attendance::note(&app.root, json!({ "kind": "class", "on": true }));
        app.live.announce(&app);
    }
    if app.public.is_some() {
        let list = match attendance::roster(&app.root).len() {
            0 => format!("Any four digits are taken: there is no class list yet ({}, an ID at the start of each line).", attendance::ROSTER),
            listed => format!("It must be one of the {listed} on the class list ({}).", attendance::ROSTER),
        };
        return Ok(format!("{link}\nClass is in session. This link is the same every class, and lets people in only until you end class. Each gives a four-digit ID first. {list}"));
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

/// Close the session: the link lets nobody in, and every guest is sent
/// home, their cookie no good and their proposals forgotten. For the
/// public this ends class.
pub async fn close(State(app): State<Arc<App>>) {
    let driving = {
        let mut inner = app.live.inner.lock().unwrap();
        if !std::mem::replace(&mut inner.open, false) {
            return;
        }
        inner.secrets.retain(|_, id| *id == 0);
        inner.here.retain(|id, _| *id == 0);
        inner.ids.clear();
        inner.fork = None;
        inner.drafts.clear();
        inner.proposals.clear();
        inner.bonuses.clear();
        inner.asking = None;
        inner.revision += 1;
        inner.driver.as_u64().is_some_and(|driver| driver != 0)
    };
    app.live.over.send_modify(|closed| *closed += 1);
    attendance::note(&app.root, json!({ "kind": "class", "on": false }));
    // a guest who was driving leaves the wheel to the host
    if driving { app.live.drive(&app, json!(0), true) } else { app.live.announce(&app) }
}

/// A guest corrects the ID they gave at the door (POST /api/id?id=1234): a typo.
pub async fn identify(State(app): State<Arc<App>>, Extension(me): Extension<Me>, Query(params): Query<HashMap<String, String>>) -> Result<(), (StatusCode, String)> {
    let refuse = |why: &str| (StatusCode::FORBIDDEN, why.to_owned());
    let id = params.get("id").map_or("", String::as_str);
    attendance::enrolled(&app.root, id).map_err(refuse)?;
    {
        let mut inner = app.live.inner.lock().unwrap();
        let (was, corrections) = inner.ids.get_mut(&me.0).ok_or(refuse("An ID is given at the door."))?;
        if *was == id {
            return Ok(());
        }
        if *corrections >= CORRECTIONS {
            return Err(refuse("That is one correction too many: ask your instructor."));
        }
        (*was, *corrections) = (id.to_owned(), *corrections + 1);
        inner.revision += 1;
    }
    attendance::note(&app.root, json!({ "kind": "here", "id": id }));
    Ok(())
}

impl Inner {
    /// Whether what a guest has written in the fork is something they have not submitted.
    fn writing(&self, guest: u64) -> bool {
        self.drafts.get(&guest).is_some_and(|draft| self.proposals.get(&guest) != Some(draft))
    }

    /// Who a guest is to the host: their ID, else their name.
    fn who(&self, guest: u64) -> String {
        let name = || self.here.get(&guest).map_or(format!("guest {guest}"), |(name, _)| name.clone());
        self.ids.get(&guest).map_or_else(name, |(id, _)| id.clone())
    }
}

/// What has been submitted in the fork, for the host:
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

/// The fork, for a guest coming into it: the file, the hole, what is asked,
/// the text their copy starts from, what they had written (proposal) and
/// what they had submitted. Null when there is none.
pub async fn fork(State(app): State<Arc<App>>, Extension(me): Extension<Me>) -> Json<Value> {
    let inner = app.live.inner.lock().unwrap();
    Json(inner.fork.as_ref().map_or(Value::Null, |fork| {
        json!({ "file": fork.file, "hole": fork.hole, "base": fork.base, "prompt": fork.prompt, "started": fork.started,
            "proposal": inner.drafts.get(&me.0), "submitted": inner.proposals.get(&me.0) })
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
