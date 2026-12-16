// The dock under the editor: tabs, each a terminal or a panel. Every button
// that runs something runs it here, as a command you can read.
//
// The terminals are the session's (src/pty.rs): the server runs them, and
// everyone in the session sees the same ones. The host types in them; a
// guest who is driving, in the one they started. A terminal described as
// `here` is this page's alone, and runs in it (shell.js).
//
//   terminal(name, command, { directory, hint, keep, focus, work })
//       run `command` (your shell when empty) in `directory` as the terminal
//       `name`, replacing one of that name; with `keep`, one still running
//       is shown as it is. `hint` is where to get the program, said if it
//       is missing. With `work`, files, it runs in this page among them.
//   terminals(list)      the terminals changed: attach and detach
//   panel(name, element, onShow)   the tab `name` showing `element`
//   toggleDock()

import { api } from "./api.js";
import { css, h } from "./dom.js";
import { live } from "./live.js";
import { settings } from "./settings.js";

const tabs = new Map(); // name -> { element, show(), fit(), close(), id?, mine? }; a terminal has its id, and whether this person started it
let current = null;
let session = []; // the terminals as the server last described them
let wanted = null; // the terminal just asked for, shown and focused when it comes

const dock = document.getElementById("dock");
const body = document.getElementById("dock-body");

function select(name, focus = true) {
  current = tabs.has(name) ? name : [...tabs.keys()].at(-1) ?? null;
  for (const [other, tab] of tabs) tab.element.hidden = other !== current;
  document.getElementById("dock-tabs").replaceChildren(...[...[...tabs.keys()].map((tab) =>
    h("button", { className: `tab${tab === current ? " active" : ""}`, onclick: () => select(tab) },
      tab,
      (live.host() || !tabs.get(tab).id || tabs.get(tab).mine) && h("span", { className: "x", title: "Close", onclick: (event) => { event.stopPropagation(); close(tab); } }, "×"))),
  h("span", { className: "spacer" }),
  live.host() && h("button", { className: "quiet", title: "A new terminal", onclick: () => terminal(`Terminal ${session.length + 1}`) }, "＋")].filter(Boolean));
  tabs.get(current)?.show(focus);
}

function remove(name) {
  tabs.get(name)?.close();
  tabs.get(name)?.element.remove();
  tabs.delete(name);
  select(current, false);
}

// Closing a terminal ends it for everyone: the tab goes when the server says so.
const close = (name) => (tabs.get(name).id ? api.terminal("DELETE", { name }) : remove(name));

function add(name, tab, focus) {
  if (tabs.has(name)) remove(name);
  tabs.set(name, tab);
  body.append(tab.element);
  select(name, focus);
}

export function toggleDock() {
  dock.hidden = !dock.hidden;
  if (!dock.hidden) select(current);
}

export function panel(name, element, onShow = () => {}) {
  add(name, { element, show: onShow, fit() {}, resize() {}, close() {} }, true);
}

// Solarized's sixteen, on the page's own background.
const colors = () => ({
  background: css("page"), foreground: css("text"), cursor: css("strong"), cursorAccent: css("page"),
  selectionBackground: css("hover"),
  black: "#073642", red: css("red"), green: css("green"), yellow: css("yellow"),
  blue: css("blue"), magenta: css("magenta"), cyan: css("cyan"), white: "#eee8d5",
  brightBlack: "#586e75", brightRed: css("orange"), brightGreen: css("green"), brightYellow: css("yellow"),
  brightBlue: css("blue"), brightMagenta: css("violet"), brightCyan: css("cyan"), brightWhite: "#fdf6e3",
});

export function terminal(name, command = "", { directory = "", hint = "", keep = false, focus = true, work } = {}) {
  dock.hidden = false;
  wanted = focus ? name : null;
  if (keep && session.some((running) => running.name === name && running.running)) return select(name, focus);
  return api.terminal("POST", { name, cmd: command, cwd: directory, hint }, work);
}

// A tab on the terminal `name`. The host's page sets the size of the
// session's; everyone else's takes that size, so a full-screen program
// looks the same. One that is this page's own is the size of its tab.
function attach({ name, id, owner, here }) {
  const sizes = () => live.host() || here;
  const element = h("div", { className: "terminal" });
  const term = new Terminal({ fontFamily: css("mono"), fontSize: 12, cursorBlink: true, theme: colors() });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const socket = api.socket("pty", { name });
  socket.binaryType = "arraybuffer";
  const open = () => socket.readyState === WebSocket.OPEN;
  const size = () => live.host() && open() && socket.send(new Uint16Array([term.cols, term.rows]));
  socket.onopen = size;
  socket.onmessage = ({ data }) => term.write(new Uint8Array(data));
  term.onData((keys) => open() && socket.send(keys));
  term.onResize(size);
  const retheme = () => { term.options.theme = colors(); };
  settings.dark.listeners.add(retheme);
  add(name, {
    id,
    mine: here || owner === live.me,
    element,
    fit: () => sizes() && term.element && fit.fit(),
    resize: ({ cols, rows }) => !sizes() && term.resize(cols, rows),
    show(focus) {
      if (!term.element) term.open(element);
      this.fit();
      if (focus) term.focus();
    },
    close() {
      settings.dark.listeners.delete(retheme);
      socket.close();
      term.dispose();
    },
  }, wanted === name);
}

export function terminals(list) {
  session = list;
  for (const [name, tab] of tabs) if (tab.id && !list.some((described) => described.id === tab.id)) remove(name);
  for (const described of list) {
    if (!tabs.has(described.name)) attach(described);
    tabs.get(described.name).resize(described);
  }
}

new ResizeObserver(() => tabs.get(current)?.fit()).observe(body);
