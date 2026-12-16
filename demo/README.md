# Peel demo workspace

Three small projects, one per language. Open a file and press **Run ▸**
(⌘↵) or **Test** (⇧⌘↵); the command runs in a terminal tab below.

| Directory | Language | Try |
|---|---|---|
| `racket/` | Racket | `fact.rkt`: paredit is on. `C-k` kills to the end of the list, `C-y` yanks it back. **REPL** enters the module. |
| `python/` | Python | `shapes.py`, and its tests in `tests/`. `peel.json` sets what Run does. |
| `rust/` | Rust | `src/main.rs`: `cargo run`, `cargo test`. |

## A tour

1. **A new project.** Click `demo ▾` in the header, then **New project…**,
   and pick a language. You get a blank slate: one near-empty file, alone
   in the explorer, with the cursor in it; ⌘↵ runs it. The same menu goes
   to the other projects here, and **all of demo** comes back to this page.
2. **The language's own warnings.** In `racket/fact.rkt`, type a name that
   does not exist: it is underlined as you type. Hover over `zero?` for its
   documentation, F12 on a use of `fact` goes to its definition, F2 renames
   it. The status bar says `Racket ✓` while its server is checking, and how
   to install one that is missing.
3. **Claude, beside the code.** **✳ Claude** starts Claude Code. Select
   an expression and ask "what does this do?": it is given what you
   selected. Ask it to show you where something is defined, and your
   editor goes there with the lines marked. Ask it to change a file and it
   is refused until you press **Let Claude drive**.
4. **The history.** **AI usage** is the record of all of that, opened when
   you want it: each conversation with what was asked, about which lines,
   and what Claude answered and changed. Click a line that names code to
   see it marked; **Resume** takes a conversation up again.
5. **AI off.** The **AI** switch in the status bar turns all of that off
   for the project, and says so in `peel.json` and under **AI usage**.
6. **Live.** **Go live** gives a link. Open it in another window (use
   `localhost` in place of the address if the firewall objects) to watch,
   and to ask to drive.
7. **GitHub.** **⇅ Sync** keeps the project with a repository, by git or
   through GitHub's API, or publishes a flat one as a gist.
8. **Submit .zip** downloads the project you are in, with the record of AI
   use, ready to turn in.

The same page with no server is the browser edition: serve `../web` with
any static server and open it (`python3 -m http.server -d web 7353`).
