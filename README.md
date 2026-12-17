# 🍊 Peel

A small code editor for CIS 352 (Spring 2027) at Syracuse, by Kristopher
Micinski and Claude Code. It looks like VS Code and does the things the
course needs: Racket, Python, Rust and Puffin (and whatever comes next), with their
language servers behind Monaco's own warnings and completion; Emacs keys
with paredit for Racket; projects that start as one empty file; GitHub
sync, as a repository or a gist; zip submission; live sessions with one
driver at a time; and Claude Code beside the code, switched on or off, with
a record of how it was used.

Peel has two homes, and they are the same page.

**On your own computer**, everything:

```
cargo run -- demo            # the demo workspace, in your browser
cargo install --path .       # then: peel [DIR | GIT-URL]
```

`peel DIR` serves the editor for one directory on `127.0.0.1:7352` and
opens it. `peel https://github.com/you/repo.git` clones the repository
here first. `peel --help` for the rest.

**As a web page**, with nothing installed and no server anywhere: `web/` is
the whole site, and any static host serves it. This repository is one, as
it stands: GitHub Pages, set to deploy from the `main` branch, serves
<https://kmicinski.com/peel/> (`index.html` at the top sends a visitor on to
`web/`, and `.nojekyll` has the files served untouched). Files stay in the student's browser, Python
runs in the page, and sync goes straight from the browser to GitHub. See
[In the browser](#in-the-browser) for what that edition can and cannot do.

## How it works

One Rust binary (`src/`, about 1,000 lines) serves a page of plain
JavaScript modules (`web/`, no build step) around Monaco and xterm.js. The
server is deliberately dumb: files, terminals, language servers, a zip, a
journal, and who is in the session. `web/api.js` is the seam: the page
talks to the server through it, or, with no server, to `web/browser.js`,
which does the same work inside the page. Three ideas carry the design.

**Every button is a command.** Run, Test, REPL, Claude and Sync each run a
shell command in a terminal tab, shown as it runs. Students see the real
commands, and the editor needs no code per button.

**A language is one table entry.** `web/languages.js` holds everything the
editor knows about a language: its files, what a new one starts as, its
run/test/REPL commands for a lone file and for a project, its language
server, and whether it is edited structurally. Adding a language is adding
an object. A project can override any of it with a `peel.json` in its
directory:

```json
{ "run": "python3 play.py twinkle --roll", "test": "python3 -m pytest -x" }
```

**One wheel.** At any moment one driver changes files: you, a guest in a
live session, or Claude. Everyone else's editor is read-only and follows
the driver's. With one writer there is nothing to merge, and who drove is
the record of who wrote what.

## Projects

A project starts as one file: **New Racket**, **New Python**, **New Rust**
or **New Puffin** on an empty page gives you `main.rkt`, `main.py`,
`main.rs` or `main.puf`, as near
empty as will run, with the cursor in it. Run works at once. Add files when
you need them, and directories after that; nothing has to be declared.

The project's name in the header is a menu: **New project…**, **Open from
GitHub…** (a public gist or repository, by address or `owner/name`), and
your other projects. You are in one project at a time: the explorer lists
its files and no others, the tabs are its files, and Run, Sync and Submit
act on it. A new project is therefore a blank slate, one file in an empty
explorer, whatever else is beside it.

On your computer a project is a directory of the workspace (the address
says which: `?project=NAME`), and the menu's **all of …** steps back out to
see every directory at once. A directory with a `Cargo.toml`,
`pyproject.toml`, `conftest.py` or `peel.json` is run and tested as a whole
wherever you are. In the browser each project is a workspace of its own.

## Editing

Files save as you type and reload when they change on disk, so there is no
unsaved state, and what Claude or `git pull` changes appears as it happens.

**Warnings, completion, hover, go to definition, find references, rename,
format, and the outline** are Monaco's own, fed by each language's real
server over the Language Server Protocol: `racket-langserver`,
`pyright-langserver`, `rust-analyzer`, and Puffin's `puffin-lsp` (with
`puffin`, from the `bin` of a puffin-lang checkout, on your PATH). Peel runs the server and carries its
messages (`src/lsp.rs`, `web/lsp.js`); it draws nothing itself. The status
bar shows `Racket ✓` when the server is checking the file, and says how to
install it when it is missing:

```
raco pkg install racket-langserver
pip install pyright
rustup component add rust-analyzer
```

| Key | |
|---|---|
| `⌘P` | open a file |
| `⌘↵` / `⇧⌘↵` | run / test the file shown |
| `⌘J` | show or hide the terminals |
| `Ctrl-\` | a `λ`; after a TeX name, its character |
| `F1` | every editor command |

**Emacs keys** (on by default on a Mac; the switch is in the status bar):
`C-f C-b C-n C-p C-a C-e M-f M-b`, `C-Space` to set the mark, `C-k C-w M-w
M-d` kill into a ring, `C-y` yanks and `M-y` cycles, `C-/` undoes,
`C-x C-s` saves.

**Paredit** in Racket files: brackets and quotes stay balanced as you type,
`C-k` kills to the end of the enclosing list, Enter and Tab indent.
`C-M-f/b/u/d` move by expression; `Ctrl-→`/`Ctrl-←` slurp and barf; `M-s`
splices, `M-r` raises, `M-(` wraps; `Alt-↑` grows the selection. The engine
(`web/sexp.js`) is Puffin Studio's with Racket's tokens (`#\(`, `#|…|#`,
`#;`, braces); `node tests/sexp.test.mjs` checks it.

**Symbols**, as DrRacket has them: `Ctrl-\` (the Control key on a Mac too,
not `⌘`) types a `λ`, and straight after a backslash name it puts the
character TeX means by it there instead: `\alpha` becomes `α`,
`\rightarrow` `→`, `\forall` `∀`, in any language. A name need only be
begun far enough to be the only one (`\lam`), and a whole name is taken
though longer ones begin so (`\in` is `∈`, for all of `\int`); begun
less far it grows as far as the names agree (`\righ` to `\right`) or
stays as it is. After anything else, a name it does not know among
them, the key types its `λ`. The names (`web/tex.js`) are DrRacket's own table, and
`\cross` for `×` beside its `\times`. It is typing: someone who may not
type there may not do this either.

## Sync and submit

**⇅ Sync** offers two ways.

- **With git** (on your computer): commit everything, pull with rebase and
  push, using your own git and whatever credentials it has. The first time,
  it asks for the repository's URL (and runs `git init` if needed). It
  works with any repository on any host.
- **Through GitHub's API** (anywhere; the only way in the browser): the
  project is kept in step with a repository, or with a gist when it is a
  flat handful of files. The first time, it asks for a GitHub token and
  where to put the project, and makes a private repository or a gist if it
  is new. After that it goes both ways: what changed here goes up, what
  changed there comes down, and a file changed on both sides is kept as
  yours with GitHub's beside it as `name.from-github`. A gist cannot hold
  directories or empty files.

A project on GitHub opens in the web edition by link:
`https://YOUR-SITE/?gist=ID` or `https://YOUR-SITE/?repo=OWNER/NAME`. That
is how to hand out a snippet or a starter: publish it, and post the link.

**Submit .zip** downloads the project you are in, without build output, and
with the AI usage journal.

## Live sessions

**Go live** opens the session to others and gives you a link. Whoever
follows it sees your editor and terminals as you work: the file you are in,
each edit, each command's output, and exactly where you are in it. Your
cursor and what you have selected are drawn in their editor in orange, and
so is your **mouse**: an arrow on the very character it is over, with the
word under it marked. Point at an expression and that is what they see
pointed at, brought into view if it was off their screen. It goes away
when you type or move the mouse off the text.

- A guest can **Ask to drive**; you **Give** them the wheel and **Take** it
  back. While they drive, their edits land in your files and you follow,
  with their cursor and mouse drawn in your editor the same way.
- **Whoever drives can run.** The guest with the wheel has **Run**, **Test**
  and **REPL**, and types in the terminal they started; everyone sees the
  output. It runs on the host's machine, so it is one guest at a time, the
  one you chose, and what they started is stopped when the wheel leaves
  them. Nobody else runs anything there, and no guest gets a shell, the
  Claude button, or your terminals. Mind what that is, though: a program
  a guest runs can do whatever a program of yours can there.
- **Everyone else runs in their own browser.** A guest who is not
  driving still has Run, Test and REPL: the program runs in their page,
  on their machine, in a terminal only they see (`My Run`). It is what
  the browser edition runs (Python, Racket, Puffin), on the files as
  their page has them.
- Guests never see dotfiles or what is inside dot-directories (`.git`,
  `.env`, `.solutions/`, the journal).

The link is plain HTTP to your machine's address on the local network, so
guests must be able to reach it: the same network, or a tunnel you put in
front. macOS asks once whether `peel` may accept incoming connections;
say yes. Go live tries its own link, and says so when a firewall is
refusing it. The session lasts until **Stop sharing**, or until `peel`
stops: the link then lets nobody in, and everyone watching is out. Go live
again opens the same link.

### Peels: a fork for each problem

Once live, **⑂ Peel 1** peels a problem off for everyone to write at
once (a *fork*). The session's problems are numbered as they come: Peel
1, Peel 2, as many as the class needs. It comes in two sizes, by what
you have selected when you click it.

- **A part** (**⑂ Peel 1: selection**): select an expression, or the body
  of a function, a placeholder like `'todo`. Everyone watching gets the
  file with that selection marked and selected, and only it is theirs to
  write: a key that would reach outside it does nothing. Their proposal
  is what they put there, a line or a few.
- **The whole file** (**⑂ Peel 1**, with nothing selected): each person
  gets the file as a copy of their own, free to change anywhere.

You are told which it will be, and asked **what to tell them**: a line
that stands above everyone's code (`⑂ Peel 2  Write odd_squares with a
comprehension`), or nothing. The copies start from the file as it stood.
**End Peel 1** ends it: everyone is back on the file, following you.

**Nothing is done until it is submitted.** What a student writes is
theirs alone, and the server keeps it only so they find it again. Their
**Submit** makes it their proposal: then you see it, it is counted (`⑂
Peel 2 · 17 of 23 submitted`), and their attendance has an answer. They
can go on, and **Submit again**; until they do you have what they last
submitted. Beside the count you see how many are still writing.

**Students run their own.** Run, Test and REPL work for everyone
watching, in a fork on their own copy: the program runs in *their*
browser (Python, Racket and Puffin, as in the browser edition), in a
terminal only they see (`My Run`), and never on the computer `peel` is
on. Racket is large the first time (about 35 MB to fetch, kept by the
browser after) and does not start in a private window.

**A program in a link.** A link to Peel can carry a program after its
`#`: `peel=` and then the program in base64, which is all it needs.

```
URL/#peel=cHJpbnQoImhlbGxvIikK
```

Opened by the host, that is `print("hello")` in a project of its own of
one file, and students follow you into it and see the code alone. It is
Python unless it starts with `#lang` (Racket) or the link says
`&language=rust`. The link may say more, the way a query does:

```
URL/#peel=…&from=scripting-languages&name=peel3&prompt=Make%20safe_div%20return%20None&lines=2-3
```

`from` and `name` say where it is kept, here
`peels/scripting-languages/peel3/main.py` (with no name, one is made from
the program). A name like `peel3` makes it Peel 3 whatever came before
it. `prompt` and `lines` are for a problem: ⑂ Peel offers that prompt and
selects those lines (from 1, both included) as the part the class
writes; you can change either. Nothing else is written beside the
program: no file describes the problem.

Peeled off a second time, a program is as you left it, unless you say to
start it again from the link. A Peel that is already open takes the next
link without loading again when the page that opened it sends it
(`window.open(URL/#peel=…, "peel")`), which is how a deck of slides and
one Peel window run a class: the slides app's `cis400` theme puts a 🍊
button on every code block, and `E` peels off the slide on screen, or
whatever text is selected on it. What collects under `peels/` is the
record of what was looked at; the class is never shown it as a list.

**Point at the code to read the class.** Where proposals differ from your
file the editor marks the lines, with a count beside them (`⑂ 12
proposals`); the selected part carries its own (`⑂ 23 proposals, 6
different`). Rest the pointer there and a list opens under it: the
versions the class would put at that spot, the same answer from ten
people shown once as `×10`, the commonest first, with who wrote each. It
fills in as they submit. In a whole-file fork a proposal is compared
with your file line by line, so each run of lines somebody changed is
its own spot, and pointing at a line shows only what people would do to
it.

- Click a version to put it in the file, where you can run it; undo takes
  it back, and the next is a click away.
- **★** marks a version for a bonus, for everyone who wrote it.
- `Alt-P` opens the list at the cursor for the keyboard: `↑` `↓` choose,
  `Enter` puts it in the file, `b` marks it, `Esc` closes.
- The **Proposals** tab lists them one by one instead, each whole.

- A proposal goes to the host and to nobody else. Guests do not see each
  other's.
- Proposals are kept in memory, by guest, until the peel ends or `peel`
  stops. Nothing a guest writes reaches the disk unless you put it there.
- You keep the wheel through a fork, and can go on editing the file:
  nobody's copy moves under them.

### On a server

For a class beyond your own network, run `peel` on a machine they can
reach, behind a proxy that speaks HTTPS:

```
PEEL_TOKEN=… peel /srv/class --no-open --public https://peel.example.edu
```

- `--public URL` says where people reach it. The link to join is then
  `URL/?join=CODE`, eight characters, to read off a screen; no second port
  is opened. The proxy must pass the `Host` header on unchanged, and
  WebSocket upgrades under `/api/`.
- **The link is the same every class**, so you hand it out once. What
  changes is whether it lets anyone in: **Begin class** opens it and
  **End class** shuts it. Before and after, the link shows "Class is not
  in session", on a page that opens by itself when class begins. Ending
  class signs every student out: their pages go back to that door, and
  they see nothing more of the project or the terminals. (The code is
  kept in `.peel/join`. Write your own there, eight or more letters and
  digits, or delete it for a new one; either takes a restart.)
- Guests are **anonymous** to each other: "guest 7", by the order they
  came. No name is asked for or kept, and there are no accounts. Each
  gives a **four-digit ID** at the door instead, and is let in only then:
  digits you can match to a student and nobody else can. Only you see it,
  beside what they propose. Their browser offers it again next class, and
  **ID 1234** in their header corrects a typo.
- **The class list** is `.peel/roster`: an ID at the start of each line,
  and after it anything you like (`4821 Ada`). With a list, only those IDs
  come in, and Begin class says how many there are. With no list, or no
  ID in it, any four digits are taken, as a sign-in sheet takes a name:
  that is the way to try it out. The list is read each time someone signs
  in, so a change needs no restart. Nobody but the host reads it, or any
  dotfile.
- **Attendance** is kept by those IDs in `.peel/attendance.jsonl`: when
  class began and ended, who came in, the forks you held (each with its
  number), who answered each (they submitted a proposal in it), and the
  bonuses you marked, with the
  proposal that earned one. **Attendance .csv** in the Proposals tab
  (`GET /api/attendance`) sums it up, a row for each ID on each day:
  `date,id,forks,answered,bonus`. Nothing else a guest writes is kept:
  proposals live in memory until the peel ends, or the end of class. One class
  admits 2,000 guests.
- **Giving a student the wheel lets them run code on the server**, as
  above. That is as much trust as running a student's proposal yourself:
  the program can read what `peel` can (the class's files, `.peel`
  included) and use what it can reach. Run `peel` where that is little.
- The host's link is `URL/?token=…`, printed at startup. Whoever has it has
  your terminals on that machine: keep it as a password, set `PEEL_TOKEN`
  so it outlives a restart, and run `peel` in a container (`Dockerfile`)
  or as a user with nothing else to reach.
- `--bind ADDRESS` listens somewhere other than `127.0.0.1` (a container
  needs `0.0.0.0`).

## Claude, and the record of AI use

**✳ Claude** starts Claude Code in a terminal, signed in with your own
account (its `/login`). Peel adds hooks to that session, and through them
Claude is part of the editor:

- **Claude sees what you see.** Each prompt arrives with the file you have
  open, the text you have selected, and the last command you ran with its
  exit code. Select an expression and ask "what does this do?": it needs
  no pasting. **Ask Claude about this** in the editor's menu (`⇧⌘I`) takes
  you to it. Your selection reaches Claude while it drives, too.
- **Claude can highlight.** It is told how to send your editor, and the
  editor of everyone watching, to a file with a range of lines marked
  (`peel show FILE:FIRST-LAST`). The mark goes when you move.
- **Claude is a passenger until you hand it the wheel.** It can read,
  explain and run commands, but while you hold the wheel a change it makes
  to a file is not made: it comes to you as a proposal, to review where it
  would land ([below](#reviewing-what-claude-proposes)). **Let Claude
  drive** hands it over, and its changes then land as it makes them;
  **Take the wheel** takes it back. While Claude drives, your editor
  follows its edits.
- **AI can be switched off.** The **AI** switch in the status bar writes
  `"ai": false` to the project's `peel.json`, so it travels with the
  project: hand out an assignment with it off. Off, the Claude buttons go,
  and Claude Code started from Peel refuses every prompt.
- **Everything is journaled** in `.peel/ai-usage.jsonl`: each change of
  driver, each prompt (and the lines selected as it was asked), Claude's
  answer, each file it changed (with line counts), each change it
  proposed (with its reason, what you asked about it, and whether you
  accepted it), each command it ran,
  the lines it highlighted, and each time AI was switched on or off. Text pasted in from outside the editor is recorded by size,
  not content, since that is the only trace AI used elsewhere leaves.

**AI usage** shows the journal, and nothing is recorded that is not shown
there. It is also the history of the work with Claude, and takes no room
until it is opened: each conversation is headed, with what was asked,
what Claude answered (click a long answer for all of it), and what it ran
and changed. A line that names lines of code goes to them, marked.
**Resume** takes a conversation up again in the Claude terminal (`claude
--resume`), on the computer that had it. It travels with Submit and with git. It is a record, not a lock: a
student who wants to defeat it can, by running Claude outside Peel or
editing `peel.json`, and both leave a visible hole in the record. Its job
is to make honest use easy to show.

### Reviewing what Claude proposes

Ask Claude for a change while you hold the wheel, and nothing lands in
the file. The change appears in the editor, where it would go, in
**pieces**: each run of lines it would change is one. The lines a piece
would take out are tinted red, the lines it would bring in are shown
under them in green, and over them is **Claude's reason for those
lines**: what they do, and why this way. Claude is asked for one small
change per idea, and for a reason for each, and cannot finish its turn
without giving it.

Each piece has three buttons.

- **Accept** puts those lines in the file. It is your own edit: undo
  takes it back, and the people watching see it as they see your typing.
  You must hold the wheel.
- **Reject** leaves the file as it is.
- **Ask…** is an excursion: a question about that piece, before it goes
  in. "Why this and not a loop?" "What does this line do?" Claude answers
  beside the piece, you can ask again, and nothing is put in the file. It
  is answered by a copy of the conversation that proposed the change
  (`claude -p --resume … --fork-session`, in the **Ask Claude** terminal),
  so that conversation is not interrupted and does not hear of it. Click
  an answer to fold it away.

A bar over the editor says how many pieces are waiting, here and in other
files, with **‹ ›** to step through them (`F7`, `Shift-F7`), **Accept all
here** and **Reject all**. A file Claude would make is offered first: say
yes and it is made, empty, with its lines to review like any others. If
you change the lines a piece would replace, it says it no longer fits and
can only be rejected; ask Claude again. Edit anywhere else and the pieces
keep their places.

With your next prompt Claude is told what you accepted and what you
rejected. Every step is in the journal, so **AI usage** shows what was
proposed, why, what you asked, and what went in; and the review is that
journal replayed, so reloading the page, or opening the project again,
finds the pieces still waiting.

Only the host reviews: guests see what you accept, as your edit.

## In the browser

Opened as a web page, Peel has no server at all. This is for students who
have installed nothing, and for a course that may not hold their work: the
host serves the same static files to everyone and never sees a student's
code.

| | |
|---|---|
| Files | In the browser's own storage (IndexedDB), per project. They stay until the browser's data for the site is cleared: **sync, or submit a zip, to keep work**. |
| Python | Runs in the page: Pyodide (CPython as WebAssembly), fetched from its CDN once. Run, Test (pytest, installed on first use) and the REPL work. `input()` does not. |
| Rust | One file, compiled and run by the Rust project's public playground (`play.rust-lang.org`): the code is sent there, and the terminal says so. |
| Puffin | Runs in the page, whole: Puffin's own compiler, compiled to bytecode, on a WebAssembly build of its VM (`web/vendor/puffin`, under 3 MB, served with Peel). Run and the REPL work, with the file's definitions loaded. `(read)` reads nothing. |
| Racket | Runs in the page: Racket CS itself (9.2), built for WebAssembly with `rackunit` and `raco test` (`web/vendor/racket`, served with Peel). Run, Test and the REPL work, with `read-line` from the terminal and files that require each other. It is 87 MB, fetched the first time something is run (about 30 MB where the host compresses) and kept by the browser; after that a run starts in about a second, a test in five. No language server, no packages beyond those, no `racket/gui` or `racket/draw`. |
| Terminal | A prompt for the programs there are (`python3`, `racket`, `raco`, `puffin`, `playground`), not a shell. |
| First visit | The page loads twice, once to install a service worker (`web/isolate.js`). (It also hands on Pyodide from its CDN marked as embeddable, which Safari insists on.) Racket shares memory between its threads, which a browser allows only to a page served with two headers that a host of plain files cannot send; the worker adds them. It touches nothing but this site's own responses. |
| GitHub | Sync through the API, with a token the student makes and pastes. GitHub offers a page no sign-in without a server; the token stays in the browser and goes only to `api.github.com`. Public gists and repositories open with no account. |
| Private windows | Racket does not start in one: it needs the browser's storage. Python, Puffin and Rust do. |
| Not there | Claude and the wheel, live sessions, language servers. |

## Safety

The editor can run commands, so the server is careful about who asks. It
listens on `127.0.0.1`. Every request needs a cookie, set by the link
printed at startup (which carries a token made fresh each run), and must
come from the editor's own page. A live session adds a second listener on
the network and a second kind of cookie, a guest's, which `guard` in
`src/server.rs` holds to looking, and to editing while driving.

## Layout

```
src/main.rs      the command line: open or clone a project, serve it
src/server.rs    the HTTP API, and who may use it
src/pty.rs       terminals, shared by the session
src/lsp.rs       language servers, carried to the page
src/live.rs      the session: people, the driver, the link to join, a fork's proposals
src/attendance.rs  who was here, what they answered, what earned a bonus; the CSV
src/journal.rs   the journal, and Claude Code's hook
src/review.rs    Claude's changes kept as proposals: their reasons, and questions about them
web/api.js       the seam: the server's API, or browser.js
web/browser.js   Peel with no server: files, terminals, programs in the page
web/programs/    what runs in a page: python.js (Pyodide), racket.js, puffin.js
web/isolate.js   the service worker that lets Racket share memory in a page
web/github.js    sync with a repository or a gist, through GitHub's API
web/languages.js the language table
web/lsp.js       language servers, as Monaco's markers and providers
web/main.js      the page, wired up        web/editor.js  Monaco, tabs, following
web/dock.js      terminal tabs             web/files.js   the explorer
web/live.js      the session, in the page  web/usage.js   the AI usage panel
web/solutions.js a fork's proposals, gathered and counted where the host points
web/review.js    Claude's proposals in the editor: accept, reject, or ask first
web/emacs.js, paredit.js, sexp.js          Emacs keys and structured editing
web/tex.js       DrRacket's TeX names for symbols, and the key that types them
web/zip.js       a zip, written in the page
web/vendor/      Monaco and xterm.js (web/vendor.sh fetches them), Puffin's
                 browser engine (from a puffin-lang checkout), and Racket
                 for WebAssembly (from tools/racket-wasm.sh)
tools/           racket-wasm.sh: builds the Racket in web/vendor/racket from source
tests/           node tests/sexp.test.mjs, node tests/github.test.mjs
demo/            a workspace with one small project per language
```

A debug build reads `web/` from disk, so edit and reload; a release build
carries it inside the binary.

## Not yet

- The browser edition on a real iPhone. It runs on GitHub Pages in Chrome
  and in Safari's engine on a Mac, laid out for a phone; Racket's memory on
  a phone itself is untried.
- Sync with a real token, by anyone but the tests (`tests/github.test.mjs`
  plays GitHub's part).
- Claude in the browser edition: Claude Code needs a computer to run on.
- A way to end a live session without stopping `peel`.
- Guests watching a review. Only the host's page draws Claude's
  proposals; the class sees the terminals, and each piece as it is
  accepted.
- Accepting part of a piece, and keys for Accept and Reject. A change to
  a notebook, or to a file outside the project, is refused as before and
  is no proposal.
- IDs the server can check. A guest types any four digits: a list of the
  class's IDs to hold them to would catch a typo and a borrowed number.
- Guests running their own proposal in a fork: the page could, with the
  browser edition's Python and Racket, but does not yet.
- The `Dockerfile` has been written and not yet built.
- Sign-in to GitHub without a pasted token: it needs a small server to
  exchange the code, which the static edition is there to avoid.
- Windows: written to work there (ConPTY, `cmd /C`), never run there. A
  lone Rust file's Run command assumes a Unix shell.
