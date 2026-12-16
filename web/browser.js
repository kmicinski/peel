// Peel with no server: what src/server.rs, pty.rs and live.rs do, done in
// the page, for when Peel is opened as a plain web page. Nothing leaves the
// browser unless the person sends it (GitHub in github.js; Rust below).
//
// Files are kept in the browser's IndexedDB, one record per file. Each
// project is a workspace of its own, and the page shows the one named in
// its address (?project=NAME). The session is one person, who drives.
//
// A terminal runs a command as the server's does, but the only programs
// are the ones that can run in a page: PROGRAMS, below. With no command it
// is a prompt for them. What a program gets:
//   program(argv, { cwd, out(text), line(), work, stop }) -> its exit code
// line() is the next line typed; work is the project's files; a program
// sets stop to what ends it early.

import { raco, racket } from "./programs/racket.js";
import { zip } from "./zip.js";

const JOURNAL = ".peel/ai-usage.jsonl";
const encoder = new TextEncoder();

// Racket needs the page isolated (isolate.js). The worker that does it
// takes hold on the page's next load, so the first visit loads twice.
if (crossOriginIsolated) sessionStorage.removeItem("peel.isolating");
else if (navigator.serviceWorker && !sessionStorage.getItem("peel.isolating")) {
  sessionStorage.setItem("peel.isolating", "1"); // tried once: a browser that will not isolate must not reload for ever
  const taken = await navigator.serviceWorker.register(new URL("isolate.js", import.meta.url)).then(() => navigator.serviceWorker.ready, () => null);
  if (taken) {
    location.reload();
    await new Promise(() => {}); // nothing more of this load
  }
}

// ---- Files --------------------------------------------------------------

const database = await new Promise((resolve, reject) => {
  const opening = indexedDB.open("peel", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("files");
  opening.onsuccess = () => resolve(opening.result);
  opening.onerror = () => reject(opening.error);
});

// One request of the store: stored("readwrite", (store) => store.put(value, key))
const stored = (mode, act) => new Promise((resolve, reject) => {
  const request = act(database.transaction("files", mode).objectStore("files"));
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

// Every file of every project, "project/path" -> { text, time }: source is small.
const [keys, values] = await Promise.all([stored("readonly", (store) => store.getAllKeys()), stored("readonly", (store) => store.getAll())]);
const files = new Map(keys.map((key, i) => [key, values[i]]));

// Another tab of Peel changed a file: take it up, as a change on disk.
const tabs = new BroadcastChannel("peel");
tabs.onmessage = async ({ data: key }) => {
  const value = await stored("readonly", (store) => store.get(key));
  if (value) files.set(key, value);
  else files.delete(key);
};

let clock = 0;
async function put(key, text) {
  clock = Math.max(Date.now(), clock + 1); // no two writes at one time
  const value = { text, time: clock };
  files.set(key, value);
  await stored("readwrite", (store) => store.put(value, key));
  tabs.postMessage(key);
  return value.time;
}

async function drop(key) {
  files.delete(key);
  await stored("readwrite", (store) => store.delete(key));
  tabs.postMessage(key);
}

const projects = () => [...new Set([...files.keys()].map((key) => key.split("/")[0]))].sort();
const asked = new URLSearchParams(location.search).get("project") ?? localStorage.getItem("peel.project");
const project = projects().includes(asked) ? asked : "";
if (project) localStorage.setItem("peel.project", project);

// The project's files, by their paths in it.
const work = {
  list: () => [...files.keys()].filter((key) => key.startsWith(`${project}/`)).map((key) => key.slice(project.length + 1)),
  read: (path) => files.get(`${project}/${path}`)?.text,
  write: (path, text) => put(`${project}/${path}`, text),
  remove: (path) => drop(`${project}/${path}`),
};
const kept = (path) => !path.startsWith(".peel/"); // Peel's own records are not the project's files
const under = (directory) => work.list().filter((path) => path.startsWith(directory && `${directory.replace(/\/$/, "")}/`) || path === directory);

// ---- The session and its terminals --------------------------------------

const terminals = new Map(); // name -> { name, id, running, history, sockets, keys(typed), kill() }
let ids = 0;
let page = null; // what stands in for the live session's WebSocket

const tell = (message) => page?.onmessage?.({ data: JSON.stringify(message) });
const announce = () => tell({ session: {
  people: [[0, "you"]], driver: 0, asking: null, link: null,
  terminals: [...terminals.values()].map(({ name, id, running }) => ({ name, id, running, cols: 80, rows: 24 })),
} });

// A command line as words: quotes group, and a backslash keeps the next character.
const words = (line) => [...line.matchAll(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g)].map(([word]) =>
  word.replace(/\\(.)|"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, kept, double, single) => kept ?? single ?? double.replace(/\\(.)/g, "$1")));

// A program in a worker of its own (web/programs/): it is sent { argv,
// cwd, files } and each line typed, and says { out }, { read } for a line,
// { write: { path: text } } for files it made, and { exit } at the end.
const worker = (script) => (argv, io) => new Promise((resolve) => {
  const program = new Worker(new URL(script, import.meta.url), { type: "module" });
  io.stop = () => program.terminate();
  program.onmessage = async ({ data }) => {
    if ("out" in data) io.out(data.out);
    else if ("read" in data) program.postMessage({ line: await io.line() });
    else if ("write" in data) for (const [path, text] of Object.entries(data.write)) io.work.write(path, text);
    else resolve(data.exit);
  };
  program.onerror = (event) => { io.out(`${event.message ?? "this program could not be loaded: reload the page and try again"}\n`); resolve(1); };
  program.postMessage({ argv, cwd: io.cwd, files: Object.fromEntries(io.work.list().filter(kept).map((path) => [path, io.work.read(path)])) });
});

// No Rust compiler fits in a page: the Rust project's public playground
// compiles and runs one file, and says so each time.
async function playground(argv, io) {
  const file = argv.at(-1);
  io.out("\x1b[2mcompiled and run by play.rust-lang.org, the Rust project's public playground\x1b[0m\n");
  const response = await fetch("https://play.rust-lang.org/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "stable", mode: "debug", edition: "2024", crateType: "bin", tests: argv.includes("--test"), backtrace: false, code: io.work.read(io.cwd ? `${io.cwd}/${file}` : file) ?? "" }),
  });
  const { success, stdout = "", stderr = "", error = "" } = await response.json();
  io.out(stderr + stdout + error);
  return success ? 0 : 1;
}

const PROGRAMS = {
  python3: worker("programs/python.js"), python: worker("programs/python.js"), puffin: worker("programs/puffin.js"),
  racket, raco, playground,
};

function stop(name) {
  terminals.get(name)?.kill();
  terminals.delete(name);
  announce();
}

function start({ name, cmd = "", cwd = "" }) {
  stop(name);
  const terminal = { name, id: ++ids, running: true, history: [], sockets: new Set(), kill() {} };
  const out = (text) => {
    const bytes = encoder.encode(text.replace(/\r?\n/g, "\r\n"));
    terminal.history.push(bytes);
    for (const socket of terminal.sockets) socket.onmessage?.({ data: bytes });
  };
  // What is typed is echoed, and handed over a line at a time.
  let [typed, lines, waiting] = ["", [], null];
  terminal.keys = (keys) => {
    for (const key of keys.replace(/\x1b(?:\[[0-9;]*[A-Za-z~]|.)/g, "")) {
      if (key === "\r") {
        out("\n");
        if (waiting) waiting(typed);
        else lines.push(typed);
        [typed, waiting] = ["", null];
      } else if (key === "\x7f") {
        if (typed) out("\b \b");
        typed = typed.slice(0, -1);
      } else if (key === "\x03") terminal.kill();
      else if (key >= " ") {
        typed += key;
        out(key);
      }
    }
  };
  const line = () => new Promise((resolve) => (lines.length ? resolve(lines.shift()) : (waiting = resolve)));
  const run = (command) => new Promise((resolve) => {
    const argv = words(command);
    const io = { cwd, out, line, work, stop: null };
    terminal.kill = () => { io.stop?.(); resolve(130); };
    if (PROGRAMS[argv[0]]) PROGRAMS[argv[0]](argv, io).then(resolve, (error) => { out(`${error.message ?? error}\n`); resolve(1); });
    else {
      out(`${argv[0]} does not run in the browser: here there is ${Object.keys(PROGRAMS).join(", ")}. For the rest, run Peel on your own computer.\n`);
      resolve(127);
    }
  });
  (async () => {
    if (cmd) {
      out(`\x1b[2m$ ${cmd}\x1b[0m\n`);
      out(`\n\x1b[2m[exit ${await run(cmd)}]\x1b[0m\n`);
    } else {
      for (;;) {
        out("$ ");
        const command = (await line()).trim();
        if (command) await run(command);
      }
    }
    terminal.running = false;
    announce();
  })();
  terminals.set(name, terminal);
  announce();
}

// What the page holds where the server would give a WebSocket.
const socket = (send, close = () => {}) => ({ readyState: WebSocket.OPEN, send, close });

// ---- The API (api.js) ---------------------------------------------------

const address = (name) => `${location.pathname}?project=${encodeURIComponent(name)}`;

export const browser = {
  local: false,
  socket(route, { name } = {}) {
    if (route === "live") {
      page = socket(() => {});
      queueMicrotask(() => { tell({ you: 0 }); announce(); });
      return page;
    }
    const terminal = terminals.get(name);
    const made = socket((keys) => typeof keys === "string" && terminal?.keys(keys), () => terminal?.sockets.delete(made));
    queueMicrotask(() => {
      for (const bytes of terminal?.history ?? []) made.onmessage?.({ data: bytes });
      terminal?.sockets.add(made);
    });
    return made;
  },
  terminal: async (method, params) => (method === "POST" ? start(params) : stop(params.name)),
  async state() {
    // directories before files, and each before what is in it
    const order = (path) => path.split("/").map((part, i, parts) => (i < parts.length - 1 ? `\0${part}` : part)).join("/");
    const listed = new Map();
    for (const path of work.list().filter(kept).sort((a, b) => (order(a) < order(b) ? -1 : 1))) {
      const parts = path.split("/");
      for (let depth = 1; depth < parts.length; depth++) listed.set(`${parts.slice(0, depth).join("/")}/`, 0);
      listed.set(path, files.get(`${project}/${path}`).time);
    }
    return { name: project, files: [...listed], git: null, remote: null };
  },
  async read(path) {
    const text = work.read(path);
    if (text === undefined) throw new Error(`no ${path}`);
    return text;
  },
  write: (path, text) => work.write(path, text),
  remove: (path) => Promise.all(under(path).map(work.remove)),
  async rename(from, to) {
    const base = from.replace(/\/$/, "");
    if (under(to).length) throw new Error(`${to} already exists`);
    for (const path of under(base)) {
      await work.write(to + path.slice(base.length), work.read(path));
      await work.remove(path);
    }
  },
  async journal(event) {
    event = { ...event, t: new Date().toISOString() };
    await work.write(JOURNAL, `${work.read(JOURNAL) ?? ""}${JSON.stringify(event)}\n`);
    tell({ journal: event });
  },
  async zip(path) {
    const inside = under(path).filter(kept).map((file) => [file.slice(path ? path.replace(/\/$/, "").length + 1 : 0), work.read(file)]);
    const journal = work.read(JOURNAL);
    return URL.createObjectURL(zip(journal === undefined ? inside : [...inside, [JOURNAL, journal]]));
  },

  // Only here: the projects kept in this browser.
  projects,
  // Go to the project `name`, made first of `starter` ({ path: text }) if it is new.
  async open(name, starter = {}) {
    await Promise.all(Object.entries(starter).map(([path, text]) => put(`${name}/${path}`, text)));
    location.assign(address(name));
  },
  async forget(name) {
    await Promise.all([...files.keys()].filter((key) => key.startsWith(`${name}/`)).map(drop));
    localStorage.removeItem("peel.project");
    location.assign(location.pathname);
  },
};
