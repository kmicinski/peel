// Peel with no server: what src/server.rs, pty.rs and live.rs do, done in
// the page, for when Peel is opened as a plain web page. Nothing leaves the
// browser unless the person sends it (GitHub in github.js; Rust in shell.js).
//
// Files are kept in the browser's IndexedDB, one record per file. Each
// project is a workspace of its own, and the page shows the one named in
// its address (?project=NAME). The session is one person, who drives.
//
// Its terminals run in the page (shell.js), on the few programs that can,
// among the project's files.

import { shell } from "./shell.js";
import { zip } from "./zip.js";

const JOURNAL = ".peel/ai-usage.jsonl";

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

let page = null; // what stands in for the live session's WebSocket

const tell = (message) => page?.onmessage?.({ data: JSON.stringify(message) });
const announce = () => tell({ session: { people: [[0, "you"]], driver: 0, asking: null, link: null, terminals: terminals.list() } });
const terminals = shell(announce); // shell.js: the only kind there is here

// ---- The API (api.js) ---------------------------------------------------

const address = (name) => `${location.pathname}?project=${encodeURIComponent(name)}`;

export const browser = {
  local: false,
  socket(route, { name } = {}) {
    if (route !== "live") return terminals.socket(name);
    page = { readyState: WebSocket.OPEN, send() {}, close() {} };
    queueMicrotask(() => { tell({ you: 0 }); announce(); });
    return page;
  },
  terminal: async (method, params) => (method === "POST" ? terminals.start(params, work) : terminals.stop(params.name)),
  own: () => [], // every terminal here is the session's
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
