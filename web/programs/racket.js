// racket and raco, in the browser: Racket itself (Racket CS), compiled to
// WebAssembly with rackunit and raco test, in web/vendor/racket. It is
// built by tools/racket-wasm.sh from the racket-wasm project, whose worker
// (shell-worker.js there) starts it; this is the page's side of that.
//
//   racket(argv, io), raco(argv, io) -> the exit code     as browser.js runs a program
//
// raco finds its commands in a table that Racket's installer writes, and
// this build has none for the commands that come in packages (test, make).
// So `raco test FILE` asks for the command's module itself, as raco would.
//
// Racket runs on threads of its own and blocks when it reads, as a native
// program does. What it prints and what is typed to it cross in two rings
// of the memory it shares with the page: for each, the index read up to,
// the index written up to, and the bytes, one to a 32-bit cell. That
// sharing is what needs the page isolated (isolate.js).

const HEAD = 0, TAIL = 1, DATA = 2;
const HOME = "/project"; // where the project's files are put, in Racket's own file system
const encoder = new TextEncoder();

export const racket = (argv, io) => start([], argv.slice(1), io);
export const raco = (argv, io) => start(["-l-", `compiler/commands/${argv[1]}`], argv.slice(2), io);

// Racket, given `before` ahead of the command's `own` arguments.
const start = (before, own, io) => new Promise((resolve) => {
  if (!crossOriginIsolated) {
    io.out("Racket needs this page loaded once more before it can start: reload it (not a forced reload, which undoes that).\n");
    return resolve(1);
  }
  const worker = new Worker(new URL("../vendor/racket/shell-worker.js", import.meta.url));
  const decoder = new TextDecoder();
  let memory = null; // Racket's, as 32-bit cells, once it is up
  let rings = null;
  let read = 0;
  let timer = 0;

  const drain = () => {
    const written = Atomics.load(memory, rings.outBase + TAIL);
    if (written === read) return;
    const bytes = new Uint8Array(written - read);
    for (let i = 0; read !== written; read++, i++) bytes[i] = memory[rings.outBase + DATA + (read % rings.outCap)];
    Atomics.store(memory, rings.outBase + HEAD, read);
    io.out(decoder.decode(bytes, { stream: true }));
  };
  // each line typed, to the ring Racket reads, which wakes it
  const type = async () => {
    for (;;) {
      const bytes = encoder.encode(`${await io.line()}\n`);
      if (!timer) return;
      let written = Atomics.load(memory, rings.inBase + TAIL);
      for (const byte of bytes) memory[rings.inBase + DATA + (written++ % rings.inCap)] = byte;
      Atomics.store(memory, rings.inBase + TAIL, written);
      Atomics.notify(memory, rings.inBase + TAIL);
    }
  };
  const end = (code) => {
    if (memory) drain();
    clearInterval(timer);
    timer = 0;
    worker.terminate();
    resolve(code);
  };
  io.stop = () => end(130);

  let fetching = false;
  worker.onmessage = ({ data }) => {
    if (data.type === "status" && !memory && /\d+\/\d+/.test(data.text) && !fetching) {
      fetching = true;
      io.out("\x1b[2mfetching Racket: large the first time, kept by the browser after\x1b[0m\n");
    } else if (data.type === "ready") {
      memory = new Int32Array(data.heap);
      rings = data;
      read = Atomics.load(memory, rings.outBase + HEAD);
      timer = setInterval(drain, 16);
      type();
    } else if (data.type === "exit") end(data.code);
    else if (data.type === "abort") {
      io.out(`Racket stopped: ${data.reason}\n`);
      end(1);
    }
  };
  // one of Racket's own threads failing says nothing of use, and in practice is storage refused
  worker.onerror = (event) => {
    const message = String(event.message ?? "");
    io.out(/^$|\[object|UnknownError|SecurityError/.test(message)
      ? "Racket could not start. It keeps files in the browser's storage, which a private window does not give it: try an ordinary one.\n"
      : `Racket stopped: ${message}\n`);
    end(1);
  };

  // Racket has no flag for the directory to run in, so the first thing it
  // evaluates goes there, and has what is printed sent as it is printed:
  // Racket keeps it back until the end when it is not writing to a terminal.
  // A file named with no flag is `-u file`, as racket has it. There is no
  // OpenSSL here, and raco test would log that on every run: not shown.
  const there = `(begin (current-directory "${HOME}/${io.cwd}") (file-stream-buffer-mode (current-output-port) 'none))`;
  const session = [...before, ...own].some((flag) => flag === "-i" || flag === "-e");
  worker.postMessage({
    type: "init",
    argv: ["-W", "error none@openssl", ...(session ? [] : ["-l", "racket/base"]), "-e", there, ...before, ...(before.length || own[0]?.startsWith("-") ? [] : ["-u"]), ...own],
    files: Object.fromEntries(io.work.list().filter((path) => !path.startsWith(".peel/")).map((path) => [`${HOME}/${path}`, io.work.read(path)])),
  });
});
