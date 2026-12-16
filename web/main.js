// Peel: the explorer, the editor, the dock and the buttons, wired up.
//
// Every button is a command: Run, Test, REPL, Claude and Sync each run
// in a terminal tab that shows the command, and languages.js says which.

import { api } from "./api.js";
import { panel, terminal, terminals, toggleDock } from "./dock.js";
import { ask, h, menu } from "./dom.js";
import { apply, changedLine, close, editor, flush, follow, highlight, monaco, opened, pointed, propose, rejoin, reload, show, shown, startEditor, writable } from "./editor.js";
import { gitInfo, renderFiles } from "./files.js";
import { fetched, forget, sync as syncGitHub } from "./github.js";
import { commandsFor, LANGUAGES } from "./languages.js";
import { connect, live } from "./live.js";
import { serve } from "./lsp.js";
import { structured } from "./paredit.js";
import { hear, startReview } from "./review.js";
import { settings } from "./settings.js";
import { answers, forked, startSolutions, take } from "./solutions.js";
import { renderUsage } from "./usage.js";

const $ = (id) => document.getElementById(id);

let state = { name: "", files: [], git: null, remote: null }; // the server's, as last polled
let online = true;
let commands = {}; // languages.js commandsFor, of the file shown
let drawn = ""; // what the explorer last drew
let config = {}; // the top peel.json, and when it was read
let configured = null;
let serving = null; // lsp.js serve, of the file shown

// The address says where the page is: ?project=DIRECTORY, a project opened
// in the workspace; and ?gist=ID or ?repo=OWNER/NAME, one to fetch.
const linked = new URLSearchParams(location.search);
// The project the page is in (enter): a directory of the workspace, whose
// files are the ones listed and open; "" is the whole workspace. In a
// browser every project is a workspace of its own already.
let scope = "";

const END = 1e9; // as a line to show: the last, where a new file is typed into
const paths = () => state.files.map(([path]) => path).filter((path) => !path.endsWith("/"));
const under = (directory) => (path) => !directory || (path.startsWith(`${directory}/`) && path !== `${directory}/`);
const within = (path) => under(scope)(path);
const project = () => commands.directory ?? scope; // the directory of the file shown's project, else of the one the page is in
const directoryName = () => project().split("/").pop() || state.name;
const ai = () => api.local && config.ai !== false;

// ---- Drawing ------------------------------------------------------------

function drawFiles() {
  const key = JSON.stringify([state.files.map(([path]) => path), state.git, shown(), scope]);
  if (key === drawn) return;
  drawn = key;
  renderFiles($("tree"), state.files.filter(([path]) => within(path)),
    { skip: scope ? scope.split("/").length : 0, changes: gitInfo(state.git).changes, active: shown(), open: show, menu: fileMenu });
}

function drawStatus() {
  const git = gitInfo(state.git);
  const position = editor.getPosition();
  const flip = (name, setting, title) =>
    h("span", { className: `switch${setting.on ? " on" : ""}`, title, onclick: () => setting.set(!setting.on) }, name);
  const language = commands.language;
  const server = { ready: [" ✓", `${commands.server} is checking this file`], starting: [" …", `starting ${commands.server}`],
    gone: [" · no language server", `No warnings or completion here: ${commands.server} is not running. Click for how to get it.`] }[serving] ?? ["", ""];
  const install = () => serving === "gone" && ask({ value: language.serverInstall, note: `Run this in a terminal to install ${language.name}'s language server, then reload. It gives warnings as you type, completion, and go to definition.` });
  $("status").replaceChildren(...[
    !online && h("span", { className: "bad" }, "disconnected: is peel still running?"),
    git.branch && h("span", { className: "branch", title: state.remote ?? "no GitHub repository yet: Sync sets one" },
      `⎇ ${git.branch}${git.ahead ? ` ↑${git.ahead}` : ""}${git.behind ? ` ↓${git.behind}` : ""}`),
    git.branch && h("span", {}, git.changes.size ? `${git.changes.size} changed` : "no changes"),
    h("span", { className: "spacer" }),
    shown() && position && h("span", {}, `Ln ${position.lineNumber}, Col ${position.column}`),
    shown() && h("span", { title: server[1], onclick: install }, (language?.name ?? editor.getModel()?.getLanguageId()) + server[0]),
    api.local && live.host() && flip("AI", { on: ai(), set: switchAI }, "AI assistance in this project: Claude, and Claude driving. Off, Claude Code started here answers nothing."),
    flip("Emacs", settings.emacs, "Emacs keys: C-a C-e C-k C-y M-w C-Space …"),
    flip(structured(editor.getModel()) ? "Paredit ✓" : "Paredit", settings.paredit, "Structured editing of Racket: brackets stay balanced; C-k kills to the end of the list"),
    flip("Dark", settings.dark, "Solarized dark"),
  ].filter(Boolean));
  document.body.classList.toggle("no-ai", !ai());
}

// The wheel: who is driving, and what this person can do about it.
function drawWheel() {
  const { driver, asking, open, people, fork, anonymous } = live.session;
  const button = (label, onclick, className = "") => h("button", { className, onclick }, label);
  const give = (who) => () => live.send({ drive: who });
  const host = live.host();
  $("wheel").replaceChildren(...(api.local ? [
    h("span", { className: `driver${driver === "claude" ? " claude" : ""}`, title: live.proposing() ? "The class has forked: what you write here is your own, and goes to the host as your proposal. Nobody else sees it, and it is not kept." : "" },
      live.proposing() ? (fork.hole ? "⑂ Fill in the marked hole: your proposal" : "⑂ Your own copy: propose a solution") : `🛞 ${live.driving() ? "You are" : `${live.name(driver)} is`} driving`),
    host && ai() && driver !== "claude" && button("Let Claude drive", () => { claude(); give("claude")(); }, "assistant"),
    host && driver !== 0 && button("Take the wheel", give(0)),
    host && asking !== null && asking !== driver && button(`Give ${live.name(asking)} the wheel`, give(asking)),
    // the session is open from one button to the other: served for the public, that is class
    host && button(open ? `● ${anonymous ? "In class" : "Live"} · ${people.length - 1} watching` : anonymous ? "Begin class" : "Go live", share, open ? "live" : ""),
    host && open && !fork && shown() && Object.assign(button(selecting ? "⑂ Fork selection" : "⑂ Fork", startFork),
      { title: "Everyone watching writes their own version: of what you have selected (a hole to fill: an expression, a function's body), or with nothing selected, of the whole file. Point at the code to see what they write." }),
    host && fork && button(`⑂ ${fork.proposals} of ${people.length - 1} proposed`, proposals, "live"),
    host && fork && button("Join", () => live.send({ fork: null })),
    host && open && Object.assign(button(anonymous ? "End class" : "Stop sharing", end),
      { title: "The link stops letting anyone in, and everyone watching is sent home. A fork's proposals are forgotten." }),
    !host && live.id && Object.assign(button(`ID ${live.id}`, identify), { title: "Not your ID? Correct it." }),
    !host && !live.proposing() && (live.driving() ? button("Give it back", give(0)) : button(asking === live.me ? "Asked to drive…" : "Ask to drive", () => live.send({ ask: true }))),
  ] : []).filter(Boolean));
}

// Who runs things: the host, and the guest who is driving, for as long as they are (src/pty.rs).
const runs = () => live.host() || live.driving();

function drawActions() {
  const button = (label, kind, title, className = "") => commands[kind] && runs()
    && h("button", { className, title: `${commands[kind]}  (${title})`, onclick: () => run(label, kind) }, label);
  $("actions").replaceChildren(...[
    button("Run ▸", "run", "⌘↵", "run"), button("Test", "test", "⇧⌘↵"), button("REPL", "repl", "a session with this file loaded"),
  ].filter(Boolean));
  $("project").textContent = `${directoryName() || "no project"} ▾`;
  $("submit").title = `Download ${directoryName()} as a zip to turn in, with the AI usage record`;
}

// ---- Commands -----------------------------------------------------------

async function run(label, kind) {
  if (!commands[kind] || !runs()) return;
  await flush();
  // Run and Test leave you typing: their output is only to read
  const started = terminal(label.replace(" ▸", ""), commands[kind], { directory: commands.directory, hint: commands.language?.install, focus: kind === "repl" });
  started?.catch((error) => ask({ placeholder: `${label.replace(" ▸", "")} did not start`, note: error.message }));
}

// Claude Code in a terminal, with the hooks that journal it, tell it what
// is on screen, and keep it from changing files unless it drives (src/journal.rs).
// With `session`, an earlier conversation of this project is taken up again.
const claude = (session) => ai() && terminal("Claude", `claude${typeof session === "string" ? ` --resume ${session}` : ""} --settings "${state.claudeSettings}"`,
  { keep: typeof session !== "string", hint: "https://claude.com/claude-code" });

// AI assistance on or off, for everyone who has the project: it is a line of the top peel.json.
async function switchAI(on) {
  config = { ...config, ai: on };
  if (on) delete config.ai;
  await api.write("peel.json", `${JSON.stringify(config, null, 2)}\n`);
  await api.journal({ kind: "ai", on });
  if (!on) api.terminal("DELETE", { name: "Claude" });
  if (!on && live.session.driver === "claude") live.send({ drive: 0 });
  await poll();
  drawWheel();
}

// Fork the file shown: the selection as a hole to fill, or with nothing selected all of it.
let selecting = false; // whether the host has text selected, which is what ⑂ Fork would fork
function startFork() {
  const selection = editor.getSelection();
  const hole = selection.isEmpty() ? null : [selection.startLineNumber, selection.startColumn, selection.endLineNumber, selection.endColumn];
  live.send({ fork: shown(), hole, base: editor.getModel().getValue() });
}

// A guest's four-digit ID is given at the door, before they are let in
// (src/server.rs `door`): it is who they are to the host, and to nobody
// else (src/attendance.rs). Here they correct it: a typo, and the server
// says when the new one will not do.
async function identify() {
  let note = "The four digits your instructor knows you by. Only your instructor sees it, beside what you propose: it is how attendance is kept.";
  for (;;) {
    const id = await ask({ placeholder: "Your four-digit ID", value: live.id, note });
    if (id === null) return;
    try {
      await api.identify(id);
      live.id = id;
      localStorage.setItem("peel.id", id);
      return drawWheel();
    } catch (error) {
      note = error.message;
    }
  }
}

// Open the session to others, and show the link they join by. Served for the public, this begins class.
async function share() {
  const [link, note] = (await api.share()).split("\n");
  navigator.clipboard?.writeText(link).catch(() => {});
  ask({ value: link, note: note ?? "Copied. Anyone who can reach this address watches with this link, and can ask to drive, until you stop sharing." });
}

// Close it: nobody comes in by the link, and everyone watching is sent home. This ends class.
async function end() {
  const sure = live.session.anonymous ? "End class: everyone watching is sent home" : "Stop sharing: everyone watching is sent home";
  if (await ask({ placeholder: "Sure?", items: [sure, "Not yet"] }) === sure) api.unshare();
}

// Go to what a journal line is about: its lines marked, when it names them.
const point = (event) => paths().includes(event.file) && (event.line ? highlight(event.file, event.line, event.to) : show(event.file, changedLine(event.file)));

// What Claude Code did, as it is journaled. A change while it drives is
// shown, and so are the lines it highlights (`peel show`).
async function onJournal(event) {
  drawUsage();
  hear(event);
  if (event.kind !== "show" && (event.kind !== "edit" || live.session.driver !== "claude")) return;
  await poll();
  point(event);
}

// Commit everything, then pull and push: to the repository asked for, the
// first time.
async function syncGit() {
  await flush();
  const steps = [];
  if (!state.git) {
    if (!paths().includes(".gitignore")) await api.write(".gitignore", "target/\ncompiled/\n__pycache__/\n.pytest_cache/\n.venv/\nnode_modules/\n.DS_Store\n");
    steps.push("git init");
  }
  if (!state.remote) {
    const url = await ask({ placeholder: "The GitHub repository to sync with, e.g. https://github.com/you/cis352.git (make an empty private one at github.com/new)" });
    if (!url) return;
    steps.push(`git remote add origin "${url}"`);
  }
  steps.push("git add -A", '(git diff --cached --quiet || git commit -m "Peel sync")');
  steps.push(gitInfo(state.git).upstream ? "git pull --rebase && git push" : "git push -u origin HEAD");
  terminal("Sync", steps.join(" && "), { hint: "https://git-scm.com/downloads" });
}

// The project of the file shown, for github.js: its files, by their paths in it.
function work() {
  const directory = project();
  const inside = (path) => (directory ? `${directory}/${path}` : path);
  return {
    id: api.local ? `${state.root}/${directory}` : state.name,
    name: directoryName(),
    list: async () => paths().filter((path) => path.startsWith(inside(""))).map((path) => path.slice(inside("").length)),
    read: (path) => api.read(inside(path)),
    write: (path, text) => api.write(inside(path), text),
    remove: (path) => api.remove(inside(path)),
  };
}

// What github.js says, in a tab of the dock.
function log() {
  const element = h("pre", { className: "log" });
  panel("GitHub", element);
  return { ask, say: (text) => element.append(text) };
}

// Keep the project in step with a repository or a gist, through GitHub's
// API: the way there is in a browser, and the way to a gist anywhere.
async function syncAPI() {
  const io = log();
  await flush();
  await poll();
  try {
    const link = await syncGitHub(work(), io);
    if (link && !api.local) io.say(`anyone can open it in Peel with ${location.origin}${location.pathname}?${link}\n`);
  } catch (error) {
    io.say(`${error.message}\n`);
  }
  poll();
}

const sync = (event) => menu(event, [
  api.local && ["Sync with git: commit, pull, push", syncGit],
  [api.local ? "Sync as a gist or a repository, through GitHub's API" : "Sync with GitHub", syncAPI],
  ["Forget where this syncs on GitHub", () => forget(work())],
].filter(Boolean));

async function submit() {
  await flush();
  h("a", { href: await api.zip(project()), download: `${directoryName()}.zip` }).click();
}

let usagePanel = null;
const drawUsage = () => usagePanel?.isConnected && renderUsage(usagePanel, point, ai() && live.host() && claude);
function usage() {
  usagePanel = h("div", { className: "usage" });
  panel("AI usage", usagePanel, drawUsage);
}

// A fork's proposals, for the host, one by one (solutions.js shows them in
// the editor, gathered): each guest's copy of the forked file, or what
// they put in its hole, as it stands. Choosing one puts it in the file.
let proposalsPanel = null;
function drawProposals() {
  if (!proposalsPanel?.isConnected || !live.host()) return;
  const { fork } = live.session;
  const all = fork ? answers() : [];
  const row = ([guest, who, text, bonus]) => h("div", { className: "event proposal" },
    h("span", { className: "when" }, who,
      h("button", { className: `quiet star${bonus ? " on" : ""}`, title: "A bonus for this proposal", onclick: () => api.bonus(guest, !bonus) }, bonus ? " ★" : " ☆")),
    h("span", { className: "what", title: "Put this in the file", onclick: () => take(guest) }, text.trim()));
  proposalsPanel.replaceChildren(
    h("div", { className: "summary" }, fork ? `${fork.file}, ${fork.hole ? "a hole forked" : "forked"}: ${all.length} of ${live.session.people.length - 1} have proposed` : "No fork"),
    h("div", { className: "note" }, fork
      ? "Everyone watching is writing their own. Point at the code to see what they would put there, gathered and counted, or choose one here to put it in the file, for all to see once you Join; undo takes it back. ★ marks a proposal for a bonus. Only you see these, and Join forgets them. "
      : "⑂ Fork frees everyone watching to write their own version of what you have selected, or of the whole file, and lists them here. ",
      h("a", { href: api.attendance, download: "" }, "Attendance .csv"), ": who was here each day, how many forks they answered, and their bonuses."),
    ...all.map(row));
}
function proposals() {
  proposalsPanel = h("div", { className: "usage" });
  panel("Proposals", proposalsPanel, drawProposals);
}

const quickOpen = async () => {
  const path = await ask({ placeholder: "Open a file", items: paths().filter(within) });
  if (path) show(path);
};

async function newFile(directory = scope && `${scope}/`) {
  const path = await ask({ placeholder: "The new file's path", value: directory });
  if (!path || paths().includes(path)) return path && show(path);
  await api.write(path, "");
  await poll();
  show(path);
}

// ---- Projects -----------------------------------------------------------

// Go into the project at `directory`, "" for the whole workspace: its
// files are the ones listed, and the ones open. What is shown is the file
// asked for, else its README, else its only file.
async function enter(directory, asked) {
  const inside = paths().filter(under(directory));
  const readme = inside.find((path) => path === `${directory && `${directory}/`}README.md`);
  const first = inside.includes(asked) ? asked : readme ?? (inside.length === 1 ? inside[0] : undefined);
  if (first) await show(first, inside.length === 1 && first !== asked ? END : undefined);
  // the file shown is closed last: closing it shows another on its way out
  const outside = opened().filter((path) => !inside.includes(path));
  for (const path of [...outside.filter((path) => path !== shown()), ...outside.filter((path) => path === shown())]) await close(path);
  scope = directory;
  onChange();
}

// A project named `name` holding `files` ({ path: text }), opened. In the
// browser it is a workspace of its own. On a computer it is a directory
// of this one; or, where there is nothing yet, this directory.
async function create(name, files) {
  name = name.trim().replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "") || "project";
  if (!api.local) return api.open(name, api.projects().includes(name) ? {} : files);
  const directory = paths().length ? `${name}/` : "";
  if (!paths().some((path) => path.startsWith(directory))) {
    for (const [path, text] of Object.entries(files)) await api.write(directory + path, text);
    await poll();
  }
  await enter(directory.slice(0, -1));
}

// A new project is one file of a language, as near empty as will run.
async function newProject(language) {
  const pick = language?.name ?? await ask({ placeholder: "A new project, in…", items: LANGUAGES.map(({ name }) => name) });
  language = LANGUAGES.find(({ name }) => name === pick);
  if (!language) return;
  const taken = new Set(api.local ? state.files.map(([path]) => path.replace(/\/$/, "")) : api.projects());
  const free = [language.id, ...Array.from({ length: 99 }, (_, n) => `${language.id}-${n + 2}`)].find((name) => !taken.has(name));
  const name = taken.size ? await ask({ placeholder: "Its name", value: free }) : free;
  if (name) create(name, { [`main.${language.extensions[0]}`]: language.starter });
}

// A public gist or repository, as a project here.
async function openFrom(what) {
  what ??= await ask({ placeholder: "A gist or repository on GitHub: its address, or owner/name" });
  if (!what) return;
  const io = log();
  io.say(`fetching ${what}\n`);
  try {
    const { name, files } = await fetched(what);
    await create(name, files);
  } catch (error) {
    io.say(`${error.message}\n`);
  }
}

async function projectMenu() {
  const actions = { "＋ New project…": () => newProject(), "Open from GitHub…": () => openFrom() };
  if (!api.local && state.name) {
    actions[`Delete ${state.name} from this browser…`] = async () => (await ask({ placeholder: `Type yes to delete ${state.name}: what is not synced is lost` })) === "yes" && api.forget(state.name);
  }
  // the others: in a browser, the workspaces kept there; on a computer, the directories of this one, and all of it
  const all = `all of ${state.name}`;
  const others = api.local
    ? [...state.files.filter(([path]) => /^[^./][^/]*\/$/.test(path)).map(([path]) => path.slice(0, -1)).filter((name) => name !== scope), ...(scope ? [all] : [])]
    : api.projects().filter((name) => name !== state.name);
  const picked = await ask({ placeholder: "Projects", items: [...others, ...Object.keys(actions)] });
  if (picked in actions) actions[picked]();
  else if (picked) api.local ? enter(picked === all ? "" : picked) : api.open(picked);
}

function fileMenu(path, event) {
  if (!live.host()) return;
  const directory = path.endsWith("/");
  menu(event, [
    ["New file here…", () => newFile(directory ? path : path.slice(0, path.lastIndexOf("/") + 1))],
    ["Rename…", async () => {
      const to = await ask({ placeholder: "Its new path", value: path.replace(/\/$/, "") });
      if (!to) return;
      await flush();
      await api.rename(path, to);
      const moved = paths().filter((file) => file === path || (directory && file.startsWith(path)));
      for (const file of moved) if (file === shown()) show(to + file.slice(path.replace(/\/$/, "").length));
      for (const file of moved) close(file);
      poll();
    }],
    ["Delete", async () => {
      if (await ask({ placeholder: `Type yes to delete ${path}` }) !== "yes") return;
      for (const file of paths().filter((file) => file.startsWith(path))) await close(file);
      await api.remove(path);
      poll();
    }],
  ]);
}

// ---- The loop -----------------------------------------------------------

// Ask the server how things stand, and take up what changed on disk.
async function poll() {
  try {
    state = await api.state();
    online = true;
    await flush();
    const times = new Map(state.files);
    await reload(times);
    if (times.get("peel.json") !== configured) {
      configured = times.get("peel.json");
      config = configured ? await api.read("peel.json").then(JSON.parse).catch(() => ({})) : {};
      drawWheel();
    }
  } catch (error) {
    online = false;
    // a guest the server no longer knows: the session closed while this page was asleep, or peel restarted
    if (error.status === 403 && live.me) live.on.over();
  }
  drawFiles();
  drawStatus();
  drawProposals();
}

// The file shown changed, or the tabs did.
async function onChange() {
  const path = shown();
  if (path && !within(path)) scope = ""; // led out of the project: by the driver, Claude, or a definition
  commands = path ? await commandsFor(path, new Set(paths()), scope) : {};
  // its language's server checks it, where there is one to run
  serving = commands.server && live.host()
    ? serve({ command: commands.server, directory: commands.directory, root: state.root, language: commands.language.id }, () => shown() === path && onChange())
    : null;
  const search = api.local ? (scope && `?project=${encodeURIComponent(scope)}`) : location.search;
  history.replaceState(null, "", `${location.pathname}${search}#${path ?? ""}`);
  document.title = path ? `${path.split("/").pop()} · Peel` : "Peel";
  drawActions();
  drawFiles();
  drawStatus();
}

// A divider dragged resizes `target` along `axis`; `sign` is which way grows it.
function divider(element, target, axis, sign) {
  const [at, side] = axis === "x" ? ["clientX", "width"] : ["clientY", "height"];
  element.onpointerdown = (down) => {
    element.setPointerCapture(down.pointerId);
    const size = target.getBoundingClientRect()[side];
    element.onpointermove = (move) => { target.style[side] = `${Math.max(80, size + sign * (move[at] - down[at]))}px`; };
    element.onpointerup = () => { element.onpointermove = null; };
  };
}

document.documentElement.classList.toggle("dark", settings.dark.on);
settings.dark.listeners.add((on) => document.documentElement.classList.toggle("dark", on));
for (const setting of Object.values(settings)) setting.listeners.add(() => drawStatus());

await startEditor(onChange);
startSolutions(() => drawProposals());
editor.onDidChangeCursorPosition(drawStatus);
// ⑂ Fork says what it would fork: the selection, when there is one
editor.onDidChangeCursorSelection(({ selection }) => {
  if (selecting === selection.isEmpty() && live.host()) { selecting = !selecting; drawWheel(); }
});
// in the editor's own menu: Claude is told what is selected with each prompt, so asking is going to it
if (api.local) {
  editor.addAction({ id: "peel.claude", label: "Ask Claude about this", contextMenuGroupId: "navigation", keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyI], run: claude });
}
divider($("files-divider"), $("files"), "x", 1);
divider($("dock-divider"), $("dock"), "y", -1);

$("claude").onclick = claude;
$("usage").onclick = usage;
$("sync").onclick = sync;
$("submit").onclick = submit;
$("new-file").onclick = () => newFile();
$("project").onclick = projectMenu;
$("starters").replaceChildren(
  ...LANGUAGES.map((language) => h("button", { onclick: () => newProject(language) }, `New ${language.name}`)),
  h("button", { className: "quiet", onclick: () => openFrom() }, "Open from GitHub…"));

// ⌘ on a Mac, Ctrl elsewhere
addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  const command = {
    p: quickOpen,
    s: flush,
    j: toggleDock,
    Enter: () => (event.shiftKey ? run("Test", "test") : run("Run", "run")),
  }[event.key];
  if (!command || (event.ctrlKey && settings.emacs.on && event.key !== "Enter")) return; // C-p, C-s and C-j are Emacs's
  event.preventDefault();
  event.stopPropagation();
  command();
}, true);

let copying = null; // the fork this guest has a copy of their own in: when it began
live.on.session = async () => {
  terminals(live.session.terminals);
  forked();
  const now = (live.proposing() && live.session.fork.started) || null;
  if (now !== copying) {
    copying = now;
    rejoin();
    const fork = now && await api.fork().catch(() => null);
    if (fork) await propose(fork.file, fork);
    else poll();
  }
  writable();
  drawWheel();
  drawActions();
  drawProposals();
};
live.on.view = follow;
live.on.edit = apply;
live.on.point = pointed;
live.on.journal = onJournal;
// the door again, which says the session is closed, and opens when the next one does
live.on.over = () => location.replace(live.session.link ?? "/");

await poll();
setInterval(poll, 2000);
await connect();
if (api.local && live.host()) startReview(); // Claude's changes while it is a passenger, reviewed in the editor
if (live.host() && state.name && !live.session.terminals.length) terminal("Terminal", "", { focus: false });
const asked = api.local ? linked.get("project") ?? "" : "";
await enter(state.files.some(([path]) => path === `${asked}/`) ? asked : "", decodeURIComponent(location.hash.slice(1)));

// a link to a gist or a repository opens it
if (linked.has("gist") || linked.has("repo")) openFrom(linked.has("gist") ? `gist:${linked.get("gist")}` : linked.get("repo"));

// a guest says who they are, once: by name among people who know each other; for the public they gave an ID at the door
if (!live.host() && !live.session.anonymous && !localStorage.getItem("peel.name")) {
  const name = await ask({ placeholder: "Your name, as the others will see it" });
  if (name) localStorage.setItem("peel.name", name);
  if (name) live.send({ name });
}
