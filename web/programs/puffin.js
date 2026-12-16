// puffin, in the browser: a worker that browser.js runs as a program.
// It is Puffin's own toolchain (web/vendor/puffin): puffincc, the compiler,
// itself compiled to bytecode, compiles the program on a WebAssembly build
// of Puffin's VM, and the VM runs what it made. It takes what the real one
// takes, and one thing more:
//   puffin -i FILE    run FILE        puffin    a session
//   puffin --with FILE    a session, after FILE's definitions
// The files beside FILE are there for (require "…") when it is run, not in
// a session. (read) reads nothing here: a page cannot wait on the keyboard.

import { run, Session } from "../vendor/puffin/engine/vm-engine.js";

let typed = null; // takes the line being waited for
const line = () => new Promise((resolve) => {
  typed = resolve;
  postMessage({ read: true });
});
const out = (text) => postMessage({ out: text });

onmessage = async ({ data }) => {
  if ("line" in data) return typed(data.line);
  const { argv, cwd, files } = data;
  const file = argv.slice(1).find((word) => !word.startsWith("-"));
  // the files as the compiler finds them: from the directory it is run in
  const here = Object.fromEntries(Object.entries(files)
    .filter(([path]) => !cwd || path.startsWith(`${cwd}/`))
    .map(([path, text]) => [cwd ? path.slice(cwd.length + 1) : path, text]));
  if (file && !argv.includes("--with")) {
    const { ok, error } = await run("", { files: here, entry: file, stdin: "", onOutput: out });
    if (!ok && error) out(`${error}\n`);
    return postMessage({ exit: ok ? 0 : 1 });
  }
  const session = new Session({ stdin: "", onOutput: out });
  const evaluate = async (code) => {
    const { ok, results, error } = await session.eval(code);
    out(results.map((result) => `${result}\n`).join("") + (ok ? "" : `${error}\n`));
  };
  if (file) await evaluate(here[file] ?? "");
  for (;;) {
    out("puffin> ");
    const code = await line();
    if (code.trim() === ",quit") return postMessage({ exit: 0 });
    await evaluate(code);
  }
};
