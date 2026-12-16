// Terminals that run in the page: what src/pty.rs does on a computer, for
// where there is none to run on, or none that is this person's to use.
// That is Peel opened as a plain web page (browser.js), and in a live
// session a guest who is not driving (api.js): what they run is their own,
// on their own machine.
//
// A terminal runs a command as the server's does, but the only programs
// are the ones that can run in a page: PROGRAMS, below. With no command it
// is a prompt for them. What a program gets:
//   program(argv, { cwd, out(text), line(), work, stop }) -> its exit code
// line() is the next line typed; work is the files it runs among,
// { list(), read(path), write(path, text) }; a program sets stop to what
// ends it early.
//
//   shell(changed) -> the page's terminals, changed() whenever they do:
//     list()       [{ name, id, running, cols, rows, here: true }], as the server describes its own
//     has(name)
//     start({ name, cmd, cwd }, work)    run cmd (a prompt when empty) as the terminal `name`
//     stop(name)
//     socket(name)     what stands in for the WebSocket to it (dock.js attach)

import { raco, racket } from "./programs/racket.js";

const encoder = new TextEncoder();
const kept = (path) => !path.startsWith(".peel/"); // Peel's own records are not the project's files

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

export function shell(changed) {
  const terminals = new Map(); // name -> { name, id, running, history, sockets, keys(typed), kill() }
  let ids = 0;

  function stop(name) {
    terminals.get(name)?.kill();
    terminals.delete(name);
    changed();
  }

  function start({ name, cmd = "", cwd = "" }, work) {
    stop(name);
    const terminal = { name, id: `here-${++ids}`, running: true, history: [], sockets: new Set(), kill() {} };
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
      changed();
    })();
    terminals.set(name, terminal);
    changed();
  }

  return {
    list: () => [...terminals.values()].map(({ name, id, running }) => ({ name, id, running, cols: 80, rows: 24, here: true })),
    has: (name) => terminals.has(name),
    start,
    stop,
    socket(name) {
      const terminal = terminals.get(name);
      const made = { readyState: WebSocket.OPEN, send: (keys) => typeof keys === "string" && terminal?.keys(keys), close: () => terminal?.sockets.delete(made) };
      queueMicrotask(() => {
        for (const bytes of terminal?.history ?? []) made.onmessage?.({ data: bytes });
        terminal?.sockets.add(made);
      });
      return made;
    },
  };
}
