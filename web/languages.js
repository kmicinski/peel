// The languages Peel knows how to run: one entry each. Everything a
// language needs from the editor is in its entry, so adding one is adding
// an object here.
//
//   id, name      Monaco's language id (its own grammar unless `grammar` is given), and the name shown
//   extensions    the files that are this language; a new one is main.<the first>
//   starter       what a new file holds: as near nothing as will run
//   run, test, repl   commands for one file, run by the shell in its
//                 project's directory; {file} is the file being edited,
//                 relative to that directory
//   project       { markers, run, test, … }: a directory holding one of the
//                 markers is a project of this language, and these
//                 commands take the place of the ones above in it
//   browser       the same, where it is run in the page and not by a
//                 shell (shell.js has the few programs there are)
//   server        its language server, speaking LSP on stdin and stdout
//                 (lsp.js), and serverInstall, how to get it
//   install       where to get the language, shown when a command is not found
//   sexp          edited structurally, with paredit (paredit.js)
//   grammar, configuration   a Monarch grammar and Monaco language
//                 configuration, for a language Monaco does not ship
//
// A project is the nearest directory above a file holding a marker or a
// peel.json, else the directory the page is in (main.js enter), which is
// the top unless a project was opened. peel.json overrides the commands
// and the server:
//   { "run": "python3 play.py twinkle --roll", "test": "python3 -m pytest -x" }
// and, at the top, switches AI assistance off: { "ai": false }. It also
// makes its directory a problem ready to fork in a live session:
//   { "prompt": "Write area, so that the tests pass.", "hole": [4, 6] }
// what the class is told, and the lines that are theirs to write (from 1,
// both included; with none, the whole file). A directory named …peel3 is
// problem 3 of its class.

import { api } from "./api.js";

const SYMBOL = /[^\s()[\]{}"';`,]+/;

const RACKET = {
  defaultToken: "identifier",
  brackets: [
    { open: "(", close: ")", token: "delimiter.parenthesis" },
    { open: "[", close: "]", token: "delimiter.square" },
    { open: "{", close: "}", token: "delimiter.curly" },
  ],
  keywords: [
    "lambda", "λ", "let", "let*", "letrec", "if", "cond", "else", "case", "when", "unless", "begin", "match", "match*",
    "quote", "quasiquote", "unquote", "set!", "and", "or", "require", "provide", "struct", "module", "module+", "module*",
    "for", "for*", "do", "parameterize", "error", "raise",
  ],
  tokenizer: {
    root: [
      [/#lang.*$/, "annotation"],
      [/;.*$/, "comment"],
      [/#\|/, "comment", "@block"],
      [/#;/, "comment"],
      [/#\\(?:[a-zA-Z]+|.)/, "constant"],
      [/"/, "string", "@string"],
      [/#(?:true|false|t|f)(?![^\s()[\]{}"';`,])/, "constant"],
      [/#:[^\s()[\]{}"';`,]+/, "annotation"],
      [/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\/\d+)?(?:e[+-]?\d+)?(?![^\s()[\]{}"';`,])/, "number"],
      [/['`]|,@?/, "operator"],
      [/[()[\]{}]/, "@brackets"],
      [/(?:define|for\*?\/|let-|match-|with-|syntax-)[^\s()[\]{}"';`,]*/, "keyword"],
      [SYMBOL, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
    ],
    block: [[/#\|/, "comment", "@push"], [/\|#/, "comment", "@pop"], [/[^|#]+|./, "comment"]],
    string: [[/[^\\"]+/, "string"], [/\\./, "string.escape"], [/"/, "string", "@pop"]],
  },
};

const LISP = {
  comments: { lineComment: ";", blockComment: ["#|", "|#"] },
  brackets: [["(", ")"], ["[", "]"], ["{", "}"]],
  wordPattern: SYMBOL,
  // pairs are paredit's to keep, and nobody's when paredit is off
  autoClosingPairs: [],
};

// a lone Rust file is compiled to a scratch program, and that is run
const rustc = (flags) => `rustc ${flags}"{file}" -o "\${TMPDIR:-/tmp}/peel-rust" && "\${TMPDIR:-/tmp}/peel-rust"`;

export const LANGUAGES = [
  {
    id: "racket",
    name: "Racket",
    extensions: ["rkt", "rktl", "scm", "ss"],
    starter: "#lang racket\n\n",
    run: 'racket "{file}"',
    test: 'raco test "{file}"',
    repl: 'racket -i -e "(enter! \\"{file}\\")"',
    server: "racket -l racket-langserver",
    serverInstall: "raco pkg install racket-langserver",
    install: "https://download.racket-lang.org",
    sexp: true,
    grammar: RACKET,
    configuration: LISP,
  },
  {
    id: "python",
    name: "Python",
    extensions: ["py"],
    starter: "",
    run: 'python3 "{file}"',
    test: 'python3 -m pytest "{file}"',
    repl: 'python3 -i "{file}"',
    project: { markers: ["pyproject.toml", "conftest.py"], test: "python3 -m pytest" },
    server: "pyright-langserver --stdio",
    serverInstall: "pip install pyright",
    install: "https://www.python.org/downloads",
  },
  {
    id: "rust",
    name: "Rust",
    extensions: ["rs"],
    starter: "fn main() {\n}\n",
    run: rustc(""),
    test: rustc("--test "),
    project: { markers: ["Cargo.toml"], run: "cargo run", test: "cargo test" },
    browser: { run: 'playground "{file}"', test: 'playground --test "{file}"' },
    server: "rust-analyzer",
    serverInstall: "rustup component add rust-analyzer",
    install: "https://rustup.rs",
  },
  {
    // Puffin runs whole in a page: its compiler and VM are in web/vendor/puffin
    id: "puffin",
    name: "Puffin",
    extensions: ["puf"],
    starter: "",
    run: 'puffin -i "{file}"',
    repl: "puffin",
    browser: { repl: 'puffin --with "{file}"' },
    server: "puffin-lsp",
    serverInstall: "export PATH=\"$PATH:/path/to/puffin-lang/bin\"",
    sexp: true,
    grammar: RACKET,
    configuration: LISP,
  },
];

export const languageOf = (path) => LANGUAGES.find((language) => language.extensions.includes(path.split(".").pop())) ?? null;

const parent = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

// What the buttons do for the file at `path`, among `files` (a Set of all
// the project's paths): { directory, language, run, test, repl, server, here },
// the commands with {file} filled in, and absent where there is none.
// `here` is { run, test, repl } for running in the page (shell.js).
// With them, what the project's peel.json says of it as a problem to
// fork: { prompt, hole }.
// `within` is the directory the page is in, "" for the whole workspace.
export async function commandsFor(path, files, within = "") {
  const language = languageOf(path);
  const markers = ["peel.json", ...(language?.project?.markers ?? [])];
  const inside = (directory, name) => (directory ? `${directory}/${name}` : name);
  const marked = (directory, names) => names.some((marker) => files.has(inside(directory, marker)));
  let directory = parent(path);
  while (directory && directory !== within && !marked(directory, markers)) directory = parent(directory);
  const config = files.has(inside(directory, "peel.json"))
    ? await api.read(inside(directory, "peel.json")).then(JSON.parse).catch(() => ({}))
    : {};
  const known = { ...language, ...(marked(directory, language?.project?.markers ?? []) && language.project) };
  const file = directory ? path.slice(directory.length + 1) : path;
  const commands = (from) => Object.fromEntries(["run", "test", "repl", "server"].map((kind) => [kind, (config[kind] ?? from[kind])?.replaceAll("{file}", file)]));
  const here = { ...commands({ ...known, ...language?.browser }), server: undefined };
  return { directory, language, ...(api.local ? commands(known) : here), here, prompt: config.prompt, hole: config.hole };
}
