# Peel: maintenance notes

Read `README.md` first for what it does and how the parts fit. Keep both
files true as the code changes.

## The standard

The code is meant to stay very small. Before adding anything, look for the
existing mechanism that already does it:

- A button that runs something is a command string given to `terminal()`
  (`web/dock.js`). Do not add a server endpoint for it.
- A language is an entry in `web/languages.js`. Nothing else in the editor
  may name a language.
- Anything the page asks of the outside goes through `api` (`web/api.js`).
  It has two implementations with one shape: the server (`src/`), and
  `web/browser.js` for the static edition. A new capability is added to
  both, or guarded by `api.local` where only one can have it. Nothing
  else may ask which edition it is in. What runs in a page is
  `web/shell.js`, which both use: every terminal of the static edition,
  and in a live session the terminals a guest starts while not driving.
- What an IDE shows about code (warnings, completion, hover, definitions,
  rename, formatting) comes from the language's own server through
  `web/lsp.js`, into Monaco's markers and providers. Do not draw or
  compute any of it here.
- Anything asked of the user goes through `ask()` (`web/dom.js`). Never use
  `alert`, `confirm` or `prompt`.
- Colours come from the variables in `web/style.css`; Monaco's and xterm's
  themes read them through `css()`.
- No build step, no framework, no bundler: `web/` is served as it is.

Every file opens with a comment saying what it is and what it exports.
Comments say why, in plain sentences.

## Invariants

- **One writer.** Only the driver's editor is writable (`writable()` in
  `web/editor.js`), and the server relays an `edit` only from the driver
  (`Live::hear`). Nothing merges concurrent edits, so nothing may let two
  pages write at once. A `view` is relayed from the driver, or from the
  host while Claude drives: that is the screen Claude is told about.
- **A fork does not break that.** In a fork (`Live::hear`, `fork` and
  `propose`) each guest types in a copy that exists only in their page and
  in the server's memory. It is never saved, never relayed, and
  `/api/proposals` is the host's alone. What a guest has so far
  (`drafts`) is kept only to give back to that guest; it is a proposal,
  seen and counted and noted in attendance, only once they submit it
  (`submit`). Nothing may show the host a draft, or count one as done. A proposal reaches the file only
  as the host's own edit (`replace` in `web/editor.js`). While a guest is
  in a fork their page ignores the driver's `view` and `edit` and leaves
  the forked file out of `reload`; `rejoin` hands it back to the disk.
- **A hole is the guest's page's to keep.** In a fork of a selection a
  guest's copy is `before + text + after` (`fill` in `web/editor.js`), and
  only `text` may change: an edit that reaches outside is undone by
  setting the copy back. The proposal is `text`. The host's hole is a
  decoration in the host's editor, which moves as the host edits round it.
- **`web/solutions.js` only reads.** It turns proposals into variants and
  draws them; the one thing it changes is the file, through `replace`, by
  the host's click. A proposal is a stranger's text: it is drawn as text
  nodes (`code`), never as markup.
- **A guest is in only while the session is open.** `Live::admit` is the
  one way a guest's cookie is made, and it refuses while the session is
  closed. `live::close` takes every guest's cookie back and moves
  `Live::over`, which ends their connections: anything new that a guest
  holds open (a WebSocket, a stream) must watch `over` as `live::connect`
  and `pty::attach` do, and check `admitted` after subscribing. Served
  for the public that is class time: Begin class and End class.
- **For the public, nobody is let in without an ID.** The door (`door` in
  `src/server.rs`) is the only page served without a cookie, and it
  stands alone: no asset of the editor goes to someone not yet in. The
  cookie is made once `attendance::enrolled` takes the ID: four digits,
  and on the class list (`.peel/roster`) when that lists any. No list of
  IDs is ever in the code.
- **Served for the public (`--public`), guests have no names.** The server
  refuses a guest's `name`, and the page does not ask. A guest is known to
  the host by a four-digit ID and to other guests not at all: the ID is
  never in what every page hears (`announce`), only in `/api/proposals`
  and in what the guest's own page is told (`you`).
  What is stored of a guest is in `src/attendance.rs`, and its header is
  the whole list: their ID, that they answered a fork, and a proposal the
  host marked for a bonus. Nothing else a guest writes may reach the disk
  except by the host's hand, and what does is bounded per guest
  (`CORRECTIONS`, one `answer` a fork) and per class (`GUESTS`).
- **The disk is the truth.** Files save 400 ms after an edit and reload when
  their modification time changes (`reload`). A follower's copy is brought
  up to date by the driver's relayed edits for speed and by `reload` for
  correctness; `reload` leaves a file alone for 1.5 s after a relayed edit,
  because the edit arrives before the disk has it.
- **`guard` in `src/server.rs` is all a guest may do.** A new route is
  host-only until it is added there. Guests never read a path with a
  component starting with `.`; `state` filters the tree the same way.
- **Terminals are the host's, and the driver's while they drive.** A guest
  starts a command only while driving (`guard`), never a bare shell, and
  types only in the terminal they started (`pty::attach`); `Live::drive`
  stops what a guest started when the wheel is no longer theirs. That
  bounds who runs and for how long, not what: the command is the page's
  to send, so a guest who drives can run anything. Nothing else may let a
  guest run on the server: not a guest in a fork, not one who is only
  watching.
- **Any other guest runs in their own page.** Their Run is
  `api.terminal` given `work` (the files as their page has them, their
  copy of a forked file among them), which starts it in `web/shell.js`
  and asks nothing of the server. Such a terminal is described with
  `here: true`, is in nobody else's dock, and writes nowhere but that
  page's memory.
- **The forks of a session are numbered** (`peels` in `src/live.rs`), from
  one each time the session opens, and that number is the fork's name
  everywhere: Peel 3. The page sends the number of a problem made ready
  (a directory named `…peel3`), and the server gives the next to any
  other.
- **What a follower is shown of the leader is drawn, never taken as
  theirs.** The leader's cursor, selection and mouse (`follow` and
  `pointed` in `web/editor.js`) are decorations in the follower's editor,
  kept in one model at a time (`marks`) and cleared when the page leads or
  forks. A `point` is relayed like a `view`, from the one the others watch
  only, and is not kept: there is one for every move of the mouse.
- **Requests are authenticated by cookie and checked against Origin.** The
  cookie name carries the port; cookies ignore ports, so two instances would
  otherwise clash.
- **The journal is append-only**, one JSON object per line. `live::tail`
  sends each new line to every page, which is how the pages learn what
  Claude did. Change a line's shape in `journal.rs` and `web/usage.js`
  together; a proposal's lines in `src/review.rs`, `web/review.js` and
  `web/usage.js` together.
- **What `peel hook` prints, Claude reads.** It prints on purpose at the
  start of a session (how Peel works, how to propose and to highlight) and
  with each prompt (what is on screen, and what became of its proposals;
  in an excursion, the piece and the question instead), and nothing
  otherwise. It exits 0 except to refuse (exit 2): an edit while Claude is
  not driving, which it keeps as a proposal; a stop while a proposal of
  that conversation has no reason (once: `stop_hook_active`); any edit in
  an excursion; and everything while the project's `peel.json` says
  `"ai": false`.
- **A proposal of Claude's reaches the file only by the host's hand.** The
  hook writes it to the journal and nowhere else. `web/review.js` reads
  the journal and draws; what it changes is the file, through `replace`,
  by the host's click and only while the host drives (and a file Claude
  would make, which it makes empty when the host says to). So one writer
  still holds. Proposals are drawn in the host's page only. A proposal is
  text from outside: it is drawn as text nodes, and the two names taken
  from it into a command (`ID`, `SESSION`) are checked first, since a
  journal travels with its project.
- **The review is the journal replayed.** `hear` in `web/review.js` takes
  each line as it is written and every line again when the page loads, and
  the page hears its own lines come round: each step must leave things as
  they were when taken twice. A piece is placed by its own lines and the
  lines round them (`place`), then kept in place by a decoration.
- **The static edition has no server, and must not grow one.** `web/` is
  served as files. Student work stays in the browser and goes only where
  the student sends it: GitHub with their own token, and the Rust
  playground, which the terminal names each time. Anything new that would
  send code or identity anywhere needs the same plain notice.
- **Sync through the API never merges inside a file** and never loses one:
  `merge` in `web/github.js` decides by hashes against the last sync, and a
  clash keeps both. `node tests/github.test.mjs` checks it against a GitHub
  kept in the test.
- **The page is in one project at a time** (`enter` in `web/main.js`): the
  explorer and the tabs hold that project's files only. Paths stay
  relative to the workspace everywhere, in the page and on the wire; only
  the explorer draws them from the project down. A file shown from outside
  it (by the driver, Claude, or a definition) steps back out to the whole
  workspace.
- **Nothing machine-specific goes in the project.** Claude's settings and
  the session file (who drives, what is on screen, what last ran) live in
  the temp directory. `peel.json` is the project's own, and travels.
- **A link may carry a program** (`peelOff` in `web/main.js`): the
  program itself in base64 after `#peel=`, and nothing in JSON. Only the
  host's page takes one. It writes one file, `main.EXT`, in
  `peels/FROM/NAME`, both names cut down to letters, digits and `-`; it
  runs nothing, and asks before it writes over a file that was changed
  here. What the link says of a problem (its prompt, its lines) is kept
  by the page for ⑂ Peel and in no file: a `peel.json` holds a project's
  commands and its AI switch, and never a problem. A project under `peels/` has no `?project=` in
  its address, so that the address is the page's own plus a `#`: that is
  what lets the page that opened Peel send the next one without a load
  (`hashchange`). Guests are not shown `peels/` in the workspace's list.
- **The page is cross-origin isolated** in both editions, because Racket's
  threads share memory: the static edition's by the service worker
  `web/isolate.js`, the served one's by the headers `asset` sends
  (`src/server.rs`). The host's own page, served, is the exception: it
  runs nothing in itself, and is sent no `Cross-Origin-Opener-Policy`,
  which would cut it off from the slides that opened it. Under it the page may fetch from another site only
  where that site allows it (CORS), so a new outside address must be
  tried under isolation. The worker must stay able to do nothing else;
  served, it is registered as `isolate.js?cdn` and leaves the page's own
  site alone.
- **A language built to run in a page lives in `web/vendor/`**, and is in
  the binary with the rest of the page (Racket's is 87 MB), for the
  guests who run their own. `asset` answers with an `ETag`, so a browser
  fetches each file once. `web/vendor/racket` is rebuilt only by
  `tools/racket-wasm.sh`, which pins every source it fetches.
- **xterm.js loads before Monaco's loader** (`index.html`): once `define`
  exists, a UMD script registers as a module and makes no global.
- **A key that writes, types.** `Ctrl-\` (`web/tex.js`) puts its `λ` or
  its character in through Monaco's own typing (`type`,
  `replacePreviousChar`), never by an edit of its own making, so the one
  writer, a fork's hole and a file that cannot be written refuse it as
  they refuse a letter. Its table is DrRacket's (`mrlib/tex-table`,
  copied whole) and one name more, `\cross`.
- `web/sexp.js` operations are pure `(text, selection) -> { text, selection }`
  and never add an unbalanced bracket; `node tests/sexp.test.mjs` checks them.

## Checking a change

`cargo build`, then `cargo run -- demo` and try it in the browser: there is
no substitute for seeing the page. For the static edition, serve `web/` with
anything (`python3 -m http.server -d web 7353`) and open it on `localhost`. For a live-session change, open the
join link in a second window (use `localhost` for one and `127.0.0.1` for
the other, so their cookies stay apart). For Claude's proposals without
Claude, give the hook what Claude Code would, with the page open:
`echo '{"hook_event_name":"PreToolUse","tool_name":"Edit","session_id":"s","tool_input":{"file_path":"/ABSOLUTE/demo/python/shapes.py","old_string":"pi * radius**2","new_string":"pi * radius * radius"}}' | peel hook /ABSOLUTE/demo SESSION-FILE`
(the session file is `peel-PORT-session.json` in the temp directory), then
`peel why /ABSOLUTE/demo ID "…"` with the ID it answers. For the class's door, run
`PEEL_TOKEN=… cargo run -- demo --no-open --public http://127.0.0.1:7352`
and open the link Begin class gives in a private window.
