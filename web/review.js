// Claude's changes, reviewed where they would land (the host's page only).
// While Claude is a passenger an Edit or a Write of its is not made: the
// hook keeps it as a proposal, a line of the journal (src/review.rs), and
// this draws it in the editor, in pieces. A piece is one run of lines the
// proposal changes: the lines that would go are tinted, the lines that
// would come in are shown under them, and over them is Claude's reason
// for those lines, with what the person can do:
//
//   Accept   puts the piece in the file, as the host's own edit (`replace`
//            in editor.js): undo takes it back, and there is still one writer
//   Reject   leaves the file as it is
//   Ask…     an excursion: a question about that piece, answered beside it
//            before anything goes in. It runs as a command like every
//            button (`claude -p`, on a copy of the conversation that
//            proposed the change, so that one is not interrupted), and the
//            hook hands it the piece and the question (PEEL_ABOUT)
//
// Each is a line of the journal too, so AI usage shows what was proposed,
// why, what was asked, and what went in. The review is those lines
// replayed: a page that reloads finds it as it was.
//
//   startReview()     once, after the editor, in the host's page
//   hear(event)       a line of the journal, as it is written
//   F7, Shift-F7      go to the next piece, or the one before

import { api } from "./api.js";
import { terminal } from "./dock.js";
import { ask, h } from "./dom.js";
import { editor, monaco, replace, show, shown } from "./editor.js";
import { live } from "./live.js";
import { code, differences } from "./solutions.js";

const JOURNAL = ".peel/ai-usage.jsonl";
const ASKING = "Ask Claude"; // the terminal a question runs in: one at a time
// A proposal's name and its conversation's go into a command, and the
// journal may have come from anywhere: nothing else is taken for either.
const ID = /^[0-9a-f]{1,16}$/;
const SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// id -> { id, file, line, old: [lines], above, below, session, why, pieces, model }.
// `above` and `below` are the few lines either side of `old`, and `model`
// is the editor's copy of the file its pieces are anchored in. A
// piece is { of: its proposal, n, start, end, added: [lines], thread:
// [{ q, a }], state, anchor, side, lost }: lines start..end of `old` (from
// 0, end not included) become `added`. `state` is "accept" or "reject"
// once the person has answered. `anchor` is a decoration that keeps its
// place as the file is edited round it: on the lines to go, or for a
// piece that only adds on the line it adds `side` ("below" or "above")
// of. `lost` says its lines were not found in the file.
const proposals = new Map();
let started = false;
let waiting = null; // the question Claude is answering: an entry of a piece's thread
let zones = []; // the view zones drawn, which belong to the editor and not to a file

const lines = (text) => text.split(/\r?\n/);
const same = (a, b) => a.trimEnd() === b.trimEnd();
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const pending = () => [...proposals.values()].flatMap((proposal) => proposal.pieces.filter((piece) => !piece.state));
const range = (piece) => (piece.of.model === editor.getModel() && piece.anchor ? piece.of.model.getDecorationRange(piece.anchor) : null);
// The line a piece is at: in the file as it is shown, or where it was proposed.
const lineOf = (piece) => range(piece)?.startLineNumber ?? piece.of.line + piece.start;
const button = (label, onclick, className = "", title = "") => h("button", { className, title, onclick }, label);

// ---- The journal, replayed -------------------------------------------------

function done(piece, state) {
  if (piece.state) return;
  piece.state = state;
  if (piece.anchor && !piece.of.model.isDisposed()) piece.of.model.deltaDecorations([piece.anchor], []);
  if (piece.of.pieces.every((other) => other.state)) proposals.delete(piece.of.id);
}

// What this page does is heard again as its journal line comes round, and
// every step here is one that doing twice leaves as it was.
export function hear(event, replayed = false) {
  if (!started) return;
  const proposal = proposals.get(event.id);
  const piece = proposal?.pieces[event.piece];
  const last = piece?.thread.at(-1);
  const act = {
    propose() {
      if (proposal || !ID.test(event.id) || ![event.file, event.old, event.new].every((text) => typeof text === "string")) return;
      const made = { id: event.id, file: event.file, line: Number(event.line) || 1, old: lines(event.old), above: [event.above ?? []].flat().map(String), below: [event.below ?? []].flat().map(String), session: event.session };
      made.pieces = differences(made.old, lines(event.new)).map((run, n) => ({ of: made, n, start: run.start, end: run.end, added: run.lines, thread: [] }));
      if (!made.pieces.length) return;
      proposals.set(made.id, made);
      // the first thing proposed takes the person to it; with a review under way they are left where they are
      if (!replayed && pending().length === made.pieces.length) go(made.pieces[0]);
    },
    why: () => proposal && (proposal.why = event.text),
    accept: () => piece && done(piece, "accept"),
    reject: () => piece && done(piece, "reject"),
    ask: () => piece && !(last?.q === event.text && last.a === undefined) && piece.thread.push({ q: event.text }),
    answer() {
      if (!last || last.a !== undefined) return;
      last.a = event.text;
      if (waiting === last) waiting = null;
    },
  }[event.kind];
  if (!act) return;
  act();
  if (!replayed) draw();
}

// ---- Where a proposal is in the file ---------------------------------------

// Anchor each piece not yet answered where it belongs in `model`. The
// proposal's lines are taken as they would read now, with what has been
// accepted of it; a piece's place is where its own lines are, with the
// most of the three lines either side of them as the proposal has them,
// and of such places the nearest to where it was proposed. So a piece is
// found again after other changes have gone in round it, and one whose
// lines are nowhere is `lost`.
function place(proposal, model) {
  proposal.model = model;
  const now = [...proposal.old];
  for (const piece of [...proposal.pieces].reverse()) if (piece.state === "accept") now.splice(piece.start, piece.end - piece.start, ...piece.added);
  now.unshift(...proposal.above);
  now.push(...proposal.below);
  const text = model.getLinesContent();
  const alike = (i, at) => now[i] !== undefined && text[at] !== undefined && same(now[i], text[at]);
  let grown = 0; // by the pieces accepted above
  for (const piece of proposal.pieces) {
    const gone = piece.end - piece.start;
    if (piece.state === "accept") grown += piece.added.length - gone;
    if (piece.state) continue;
    piece.anchor = null;
    const from = proposal.above.length + piece.start + grown; // where its lines are in `now`
    const round = (at) => {
      for (let i = 0; i < gone; i++) if (!alike(from + i, at + i)) return -1;
      let agree = 0;
      for (let k = 1; k <= 3 && alike(from - k, at - k); k++) agree++;
      for (let k = 0; k < 3 && alike(from + gone + k, at + gone + k); k++) agree++;
      return agree;
    };
    const far = (at) => Math.abs(at - (proposal.line - 1 + piece.start + grown));
    // with no line of its own or beside it to go by it could be anywhere, unless the proposal is of the whole file
    let [found, best] = [-1, gone === now.length ? -1 : 0];
    for (let at = 0; at + gone <= text.length; at++) {
      const agree = round(at);
      if (agree > best || (agree === best && found >= 0 && far(at) < far(found))) [found, best] = [at, agree];
    }
    piece.lost = found < 0;
    if (piece.lost) continue;
    const first = found + 1; // its first line, from 1; of a piece that only adds, the line it adds before
    piece.side = gone ? "over" : first > 1 ? "below" : "above";
    const [top, bottom] = gone ? [first, first + gone - 1] : piece.side === "below" ? [first - 1, first - 1] : [1, 1];
    [piece.anchor] = model.deltaDecorations([], [{ range: new monaco.Range(top, 1, bottom, model.getLineMaxColumn(bottom)), options: {
      isWholeLine: true, className: gone ? "review-gone" : null, linesDecorationsClassName: gone ? "review-gone-margin" : null,
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    } }]);
  }
}

// Whether the lines a piece would replace still read as they did when Claude proposed it.
function intact(piece) {
  const { startLineNumber: first, endLineNumber: last } = range(piece);
  const old = piece.of.old.slice(piece.start, piece.end);
  return piece.side !== "over" || (last - first + 1 === old.length && old.every((line, i) => same(piece.of.model.getLineContent(first + i), line)));
}

// A piece as an edit: the range it replaces, the text to put there, and the line its lines then start on.
function edit(piece) {
  const model = piece.of.model;
  const { startLineNumber: first, endLineNumber: last } = range(piece);
  const [end, text] = [model.getLineMaxColumn(last), piece.added.join("\n")];
  if (piece.side === "below") return [new monaco.Range(last, end, last, end), `\n${text}`, last + 1];
  if (piece.side === "above") return [new monaco.Range(1, 1, 1, 1), `${text}\n`, 1];
  if (text || piece.added.length) return [new monaco.Range(first, 1, last, end), text, first];
  // lines only taken out go with a line break: the one after them, or at the end of the file the one before
  if (last < model.getLineCount()) return [new monaco.Range(first, 1, last + 1, 1), "", first];
  return [first > 1 ? new monaco.Range(first - 1, model.getLineMaxColumn(first - 1), last, end) : new monaco.Range(1, 1, last, end), "", first];
}

// ---- What the person does ---------------------------------------------------

function settle(piece, kind, line = lineOf(piece)) {
  const [added, removed] = [piece.added.length, piece.end - piece.start];
  done(piece, kind);
  api.journal({ kind, id: piece.of.id, piece: piece.n, file: piece.of.file, line, to: kind === "accept" ? line + Math.max(added, 1) - 1 : undefined, added, removed });
  draw();
}

// Answers whether it went in.
async function accept(piece) {
  if (!live.driving()) return void ask({ placeholder: "Take the wheel to accept this", note: "Only the driver changes the file. Take the wheel, then accept." });
  if (!range(piece) || !intact(piece)) return void draw(); // the file changed under the button
  const [where, text, line] = edit(piece);
  await replace(piece.of.file, text, where);
  settle(piece, "accept", line);
  return true;
}

async function rejectAll() {
  const [all, sure] = [pending(), "Reject them all"];
  if (all.length === 1 || await ask({ placeholder: `Reject all ${all.length} of Claude's changes?`, items: [sure, "Not yet"] }) === sure) all.forEach((piece) => settle(piece, "reject"));
}

// An excursion: a question about one piece, before it goes in. The answer
// comes back as a line of the journal (`hear`).
async function question(piece) {
  const { id, session, old } = piece.of;
  const text = await ask({ placeholder: "Ask Claude about these lines, before they go in", note: "Claude answers here beside them, and nothing is put in the file. The question and the answer are kept under AI usage." });
  if (!text) return;
  const entry = { q: text };
  piece.thread.push(waiting = entry);
  draw();
  const [line, gone] = [lineOf(piece), old.slice(piece.start, piece.end)];
  const diff = [...gone.map((line) => `-${line}`), ...piece.added.map((line) => `+${line}`)].join("\n");
  await api.journal({ kind: "ask", id, piece: piece.n, file: piece.of.file, line, to: line + Math.max(gone.length, 1) - 1, diff, text });
  const { claudeSettings } = await api.state();
  // on a copy of the conversation that proposed it, which knows why; or where that is gone, afresh: the hook says all that is needed
  const run = (resumed) => `env PEEL_ABOUT=${id}.${piece.n} claude -p "Answer the question Peel gives you here."${resumed} --settings "${claudeSettings}"`;
  await terminal(ASKING, SESSION.test(session) ? `${run(` --resume ${session} --fork-session`)} || ${run("")}` : run(""), { focus: false, hint: "https://claude.com/claude-code" })?.catch(() => {});
  // if it ends without an answer, the terminal says why
  let ended = 0;
  const watch = setInterval(() => {
    if (waiting === entry && (live.session.terminals.some(({ name, running }) => name === ASKING && running) || ++ended < 3)) return;
    clearInterval(watch);
    if (waiting === entry) waiting = null;
    draw();
  }, 700);
}

// Show a piece: its file, with the cursor on it. A file Claude would make
// is not there to show: with `asked`, the person is asked whether to make
// it, empty, so that its lines can be reviewed like any others.
async function go(piece, asked = false) {
  const { file, why } = piece.of;
  if (!await show(file).then(() => true, () => false)) {
    const [make, reject] = [`Make ${file}, empty, to review its lines`, "Reject it"];
    const answer = asked && await ask({ placeholder: `Claude proposes a new file: ${file}`, items: [make, reject], note: why ?? "" });
    if (answer === reject) for (const other of [...piece.of.pieces]) settle(other, "reject");
    if (answer !== make) return;
    await api.write(file, "");
    await show(file);
  }
  draw();
  const line = lineOf(piece);
  editor.setPosition({ lineNumber: line, column: 1 });
  editor.revealLineInCenterIfOutsideViewport(line);
}

// The next piece from the cursor, or the one before, through every file and round.
function step(direction) {
  const key = (piece) => [piece.of.file, lineOf(piece)];
  const before = ([a, line], [b, other]) => (a === b ? line < other : a < b);
  const all = pending().filter((piece) => !piece.lost).sort((a, b) => (before(key(a), key(b)) ? -1 : 1));
  const here = [shown() ?? "", editor.getPosition()?.lineNumber ?? 0];
  const next = direction > 0 ? all.find((piece) => before(here, key(piece))) ?? all[0] : all.findLast((piece) => before(key(piece), here)) ?? all.at(-1);
  if (next) go(next, true);
}

// ---- Drawing ---------------------------------------------------------------

const bar = h("div", { className: "review-bar", hidden: true });
const ruler = h("div", { className: "review-ruler" }); // where a zone's height is found, before the editor has it

// A zone under line `after`, as tall as what it holds, which wraps at the editor's width.
function zone(after, ...children) {
  const domNode = h("div", { className: "review" }, ...children);
  ruler.style.width = `${editor.getLayoutInfo().contentWidth}px`;
  ruler.append(domNode);
  return { afterLineNumber: after, heightInPx: domNode.offsetHeight, domNode };
}

// A piece's zones: over its lines Claude's reason, the buttons, and what
// has been asked and answered; under them the lines that would come in.
function drawPiece(piece) {
  const { startLineNumber: first, endLineNumber: last } = range(piece);
  const { why, model } = piece.of;
  const fits = intact(piece);
  const head = h("div", { className: "head" },
    h("span", { className: "who" }, "✳ Claude"),
    h("span", { className: `why${fits && why ? "" : " none"}` }, !fits ? "These lines have changed since Claude proposed this: it no longer fits." : why ?? "Claude has not said why yet."),
    fits && button("Accept", () => accept(piece), "accept", "Put these lines in the file. Undo takes them back."),
    button("Reject", () => settle(piece, "reject"), "", "Leave the file as it is"),
    // one question at a time: they share a terminal
    Object.assign(button(waiting ? "Asking…" : "Ask…", () => question(piece), "assistant ai", "Ask Claude about these lines before you decide: an excursion. Nothing is put in the file."), { disabled: Boolean(waiting) }));
  const talk = piece.thread.flatMap((entry) => [
    h("div", { className: "q" }, entry.q),
    // a click folds an answer away to its first lines, and brings it back
    h("div", { className: `a${entry.a === undefined ? " none" : ""}${entry.folded ? " folded" : ""}`, title: "Click to fold this, or to see all of it", onclick: () => { entry.folded = !entry.folded; draw(); } },
      entry.a ?? (waiting === entry ? "Claude is thinking…" : `No answer came: the ${ASKING} terminal says why.`)),
  ]);
  const coming = piece.added.length ? code(piece.added.join("\n"), model.getLanguageId()) : null;
  if (coming) {
    const { fontFamily, fontSize, lineHeight } = editor.getOption(monaco.editor.EditorOption.fontInfo);
    coming.style.font = `${fontSize}px/${lineHeight}px ${fontFamily}`;
  }
  if (piece.side === "below") return [zone(last, head, talk, coming)];
  if (piece.side === "above") return [zone(0, head, talk, coming)];
  return [zone(first - 1, head, talk), coming && zone(last, coming)].filter(Boolean);
}

function drawBar() {
  const all = pending();
  const here = all.filter((piece) => range(piece));
  const lost = all.filter((piece) => piece.lost).length;
  const elsewhere = all.length - here.length - lost;
  bar.hidden = !all.length;
  bar.replaceChildren(...[
    h("b", {}, `✳ Claude proposes ${count(all.length, "change")}`),
    h("span", {}, [elsewhere && `${elsewhere} in ${here.length ? "other files" : "another file"}`, lost && `${lost} no longer ${lost === 1 ? "fits" : "fit"} the file`].filter(Boolean).join(" · ")),
    h("span", { className: "spacer" }),
    button("‹", () => step(-1), "quiet", "The piece before (Shift-F7)"),
    button("›", () => step(1), "quiet", "The next piece (F7)"),
    // from the last line up, so that no piece moves under the next
    here.some(intact) && button("Accept all here", async () => { for (const piece of here.filter(intact).sort((a, b) => lineOf(b) - lineOf(a))) if (!await accept(piece)) break; }, "", "Put every piece shown in this file into it"),
    button("Reject all", rejectAll, "", "Leave every file as it is: Claude can propose again"),
  ].filter(Boolean));
}

function draw() {
  const model = editor.getModel();
  for (const proposal of proposals.values()) if (model && proposal.file === shown() && proposal.model !== model) place(proposal, model);
  const here = pending().filter((piece) => range(piece)).sort((a, b) => lineOf(a) - lineOf(b));
  const drawn = here.flatMap(drawPiece);
  editor.changeViewZones((view) => {
    for (const id of zones) view.removeZone(id);
    zones = drawn.map((made) => view.addZone(made));
  });
  drawBar();
}

export async function startReview() {
  started = true;
  document.body.append(ruler);
  document.getElementById("editor-wrap").before(bar);
  let settled = null;
  const later = () => { clearTimeout(settled); settled = setTimeout(draw, 150); };
  let width = 0;
  editor.onDidChangeModel(draw);
  editor.onDidChangeModelContent(() => proposals.size && later()); // a piece may have moved, or no longer fit
  editor.onDidLayoutChange(({ contentWidth }) => { if (proposals.size && contentWidth !== width) later(); width = contentWidth; }); // the reasons wrap anew
  editor.addAction({ id: "peel.review.next", label: "Claude's proposal: the next piece", keybindings: [monaco.KeyCode.F7], run: () => step(1) });
  editor.addAction({ id: "peel.review.previous", label: "Claude's proposal: the piece before", keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F7], run: () => step(-1) });
  const journal = await api.read(JOURNAL).catch(() => "");
  for (const line of journal.split("\n").filter(Boolean)) try { hear(JSON.parse(line), true); } catch { /* a line cut short */ }
  draw();
}
