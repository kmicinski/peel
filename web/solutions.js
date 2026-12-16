// What the class has proposed, where the host is looking (the host's page
// only). In a fork every guest writes a copy of the file, or fills its
// hole, and the server keeps what each has submitted (src/live.rs). Here
// those become variants: a place in the host's file, and something a
// number of guests would put there. The same answer from ten people is
// one variant, counted ten.
//
//   a hole     every proposal is a variant of the hole
//   a file     a proposal is compared with the file line by line, and each
//              run of lines it changes is a variant of those lines
//
// The editor shows where the variants are and how many; pointing at such
// a place lists them, the commonest first, as they are typed. A click
// puts one in the file (undo takes it back); ★ marks it for a bonus, for
// everyone who wrote it (src/attendance.rs).
//
//   startSolutions(onChange)   once, after the editor; onChange() when the proposals do
//   forked()            the session's fork changed
//   take(guest)         put that guest's whole proposal in the file
//   answers()           [[guest, who, text, bonus]] as last fetched
//   peek()              list the variants at the cursor, for the keyboard:
//                       ↑ ↓ choose, Enter puts in the file, b marks, Esc closes
//   differences(a, b)   the runs of lines in which b differs from a; code(text, language)
//                       source as elements, coloured: review.js draws Claude's proposals with both

import { api } from "./api.js";
import { h } from "./dom.js";
import { editor, monaco, replace, shown } from "./editor.js";
import { live } from "./live.js";

let all = []; // [[guest, who, text, bonus]]
let revision = "";
let hole = null; // the host's hole, a decoration that moves as the host edits round it
let marks = null; // where the variants are, in the editor
let variants = []; // [{ range, text, guests, who, bonus, key }], the commonest first
let open = null; // the place listed: { line, column, chosen: a variant's key, pinned }
let closing = null;
let listed = []; // the variants in the list, as drawn
let changed = () => {};

const box = h("div", { className: "solutions", hidden: true, tabIndex: -1 });
const fork = () => (live.host() && live.session.fork) || null;
const here = () => fork()?.file === shown();
const tidy = (text) => text.split("\n").map((line) => line.trimEnd()).join("\n").trim();

export const answers = () => all;

// The runs of lines in which `b` differs from `a`: [{ start, end, lines }],
// meaning a's lines start..end (from 0, end not included) become `lines`.
// What the two share at either end is set aside first, so the table is
// only as large as what was rewritten.
export function differences(a, b) {
  const same = (i, j) => a[i].trimEnd() === b[j].trimEnd();
  let start = 0;
  while (start < a.length && start < b.length && same(start, start)) start++;
  let [enda, endb] = [a.length, b.length];
  while (enda > start && endb > start && same(enda - 1, endb - 1)) { enda--; endb--; }
  const [n, m] = [enda - start, endb - start];
  if (!n && !m) return [];
  if (!n || !m || n * m > 400_000) return [{ start, end: enda, lines: b.slice(start, endb) }];
  const wide = m + 1;
  const longest = new Uint16Array((n + 1) * wide); // of the common subsequence of a[start+i..] and b[start+j..]
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      longest[i * wide + j] = same(start + i, start + j) ? longest[(i + 1) * wide + j + 1] + 1 : Math.max(longest[(i + 1) * wide + j], longest[i * wide + j + 1]);
    }
  }
  const runs = [];
  let run = null;
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && same(start + i, start + j)) { run = null; i++; j++; continue; }
    if (!run) runs.push(run = { start: start + i, end: start + i, lines: [] });
    if (j < m && (i === n || longest[i * wide + j + 1] >= longest[(i + 1) * wide + j])) run.lines.push(b[start + j++]);
    else run.end = start + ++i;
  }
  return runs;
}

// A run of lines as a place in the model and the text to put there.
function edit(model, { start, end, lines }) {
  const last = model.getLineCount();
  if (end < last) return { range: new monaco.Range(start + 1, 1, end + 1, 1), text: lines.map((line) => `${line}\n`).join("") };
  // to the end of the file: from the end of the line before, so no line break is left over
  const from = start ? [start, model.getLineMaxColumn(start)] : [1, 1];
  return { range: new monaco.Range(...from, last, model.getLineMaxColumn(last)), text: (start && lines.length ? "\n" : "") + lines.join("\n") };
}

const holeRange = () => hole?.getRange(0) ?? null;

// The variants, from the proposals as last fetched and the file as it stands.
function compute() {
  const model = editor.getModel();
  const found = new Map();
  const add = (range, text, [guest, who, , bonus], lines) => {
    const key = `${range.startLineNumber}:${range.endLineNumber}:${tidy(text)}`;
    const variant = found.get(key) ?? { key, range, text, lines, guests: [], who: [], bonus: true };
    variant.guests.push(guest);
    variant.who.push(who);
    variant.bonus &&= bonus;
    found.set(key, variant);
  };
  if (here() && model) {
    const at = holeRange();
    const lines = model.getLinesContent();
    for (const answer of all) {
      if (at) add(at, answer[2], answer);
      else for (const run of differences(lines, answer[2].split("\n"))) add(edit(model, run).range, run.lines.join("\n"), answer, run);
    }
  }
  variants = [...found.values()].sort((a, b) => b.guests.length - a.guests.length);
  mark();
  if (open) draw();
}

// The lines a variant is listed at: its own, or for lines put in between two, the one they go before.
const span = ({ range, lines }) => (holeRange() || !lines
  ? [range.startLineNumber, range.endLineNumber]
  : [Math.min(lines.start + 1, editor.getModel().getLineCount()), Math.max(lines.start + 1, Math.min(lines.end, editor.getModel().getLineCount()))]);
const at = (line) => variants.filter((variant) => { const [first, last] = span(variant); return first <= line && line <= last; });

// In the editor: the hole, or each line the class would change, and beside it how many would.
function mark() {
  if (!marks) return;
  const count = (people) => `${people} ${people === 1 ? "proposal" : "proposals"}`;
  const badge = (content) => ({ content: `  ⑂ ${content}`, inlineClassName: "solutions-count" });
  const range = holeRange();
  if (range) {
    const different = variants.length > 1 ? `, ${variants.length} different` : "";
    return marks.set(all.length ? [{ range: new monaco.Range(range.endLineNumber, range.endColumn, range.endLineNumber, range.endColumn), options: { after: badge(count(all.length) + different), showIfCollapsed: true } }] : []);
  }
  const wanting = new Map(); // line -> the guests who would change it
  for (const variant of variants) {
    const [first, last] = span(variant);
    for (let line = first; line <= last; line++) wanting.set(line, new Set([...(wanting.get(line) ?? []), ...variant.guests]));
  }
  // a run of such lines says once, where it begins, how many guests would change something in it
  const runs = new Map(); // the line a run begins at -> its guests
  let begun = null;
  for (const line of [...wanting.keys()].sort((a, b) => a - b)) {
    if (!wanting.has(line - 1)) runs.set(begun = line, new Set());
    for (const guest of wanting.get(line)) runs.get(begun).add(guest);
  }
  marks.set([...wanting.keys()].map((line) => ({
    range: new monaco.Range(line, 1, line, editor.getModel().getLineMaxColumn(line)),
    options: { isWholeLine: true, className: "differs", linesDecorationsClassName: "differs-margin", showIfCollapsed: true, after: runs.has(line) ? badge(count(runs.get(line).size)) : undefined },
  })));
}

// ---- The list ------------------------------------------------------------

// Source as Monaco colours it, built as elements: a proposal is a stranger's text, and never markup.
export function code(text, language) {
  const lines = text.split("\n");
  const tokens = monaco.editor.tokenize(text, language);
  return h("pre", {}, lines.flatMap((line, row) => [
    ...(tokens[row] ?? []).map(({ offset, type }, i, found) => h("span", { className: `token-${type.split(".")[0]}` }, line.slice(offset, found[i + 1]?.offset))),
    row < lines.length - 1 && "\n",
  ]));
}

function draw() {
  const model = editor.getModel();
  listed = here() && model ? at(open.line) : [];
  if (!listed.length && !open.pinned) return shut();
  if (!listed.some((variant) => variant.key === open.chosen)) open.chosen = listed[0]?.key;
  const watching = live.session.people.length - 1;
  const scrolled = box.querySelector(".list")?.scrollTop ?? 0;
  const row = (variant) => h("div", { className: `variant${variant.key === open.chosen ? " chosen" : ""}`, onmouseenter: () => choose(variant.key) },
    h("div", { className: "by" },
      h("span", { className: "count" }, `×${variant.guests.length}`),
      h("span", { className: "who", title: variant.who.join(", ") }, variant.who.join(" ")),
      h("button", { className: `quiet star${variant.bonus ? " on" : ""}`, title: "A bonus for everyone who wrote this", onclick: (event) => { event.stopPropagation(); bonus(variant); } }, variant.bonus ? "★" : "☆")),
    h("div", { className: "text", title: "Put this in the file", onclick: () => put(variant) },
      variant.text ? code(variant.text, model.getLanguageId()) : h("pre", { className: "none" }, "(takes these lines out)")));
  box.replaceChildren(
    h("div", { className: "head" },
      h("b", {}, `${all.length} of ${watching} have submitted`),
      listed.length ? ` · ${listed.length} ${listed.length === 1 ? "version" : "versions"} here` : " · nothing here yet",
      h("span", { className: "spacer" }),
      h("span", { className: "keys" }, open.pinned ? "↑↓ Enter  b ★  Esc" : "click: put in the file")),
    h("div", { className: "list" }, listed.map(row)));
  box.hidden = false;
  box.querySelector(".list").scrollTop = scrolled;
  // under the lines these versions are of, so they stay in view; or above them where there is no room
  const [first, last] = [Math.min(open.line, ...listed.map((variant) => span(variant)[0])), Math.max(open.line, ...listed.map((variant) => span(variant)[1]))];
  const [above, below] = [editor.getScrolledVisiblePosition({ lineNumber: first, column: open.column }), editor.getScrolledVisiblePosition({ lineNumber: last, column: open.column })];
  const frame = editor.getDomNode().getBoundingClientRect();
  if (!above || !below) return;
  const top = frame.top + below.top + below.height + 2;
  box.style.left = `${Math.max(8, Math.min(frame.left + below.left, innerWidth - box.offsetWidth - 12))}px`;
  box.style.top = `${top + box.offsetHeight > innerHeight - 8 ? Math.max(8, frame.top + above.top - box.offsetHeight - 2) : top}px`;
}

function choose(key) {
  if (open.chosen === key) return;
  open.chosen = key;
  for (const [i, element] of [...box.querySelectorAll(".variant")].entries()) element.classList.toggle("chosen", listed[i].key === key);
}

function shut() {
  const pinned = open?.pinned;
  open = null;
  box.hidden = true;
  if (pinned) editor.focus();
}

function put(variant) {
  const range = holeRange() ?? edit(editor.getModel(), variant.lines).range;
  const text = holeRange() ? variant.text : edit(editor.getModel(), variant.lines).text;
  shut();
  replace(fork().file, text, range);
}

export function take(guest) {
  const text = all.find(([who]) => who === guest)?.[2];
  if (text !== undefined && fork()) replace(fork().file, text, holeRange() ?? undefined);
}

async function bonus(variant) {
  const on = !variant.bonus;
  await Promise.all(variant.guests.map((guest) => api.bonus(guest, on)));
  fetch();
}

export function peek() {
  const position = editor.getPosition();
  if (!fork() || !position) return;
  open = { line: position.lineNumber, column: position.column, pinned: true };
  draw();
  box.focus();
}

box.onkeydown = (event) => {
  const chosen = listed.findIndex((variant) => variant.key === open?.chosen);
  const act = {
    ArrowDown: () => choose(listed[Math.min(chosen + 1, listed.length - 1)]?.key),
    ArrowUp: () => choose(listed[Math.max(chosen - 1, 0)]?.key),
    Enter: () => listed[chosen] && put(listed[chosen]),
    b: () => listed[chosen] && bonus(listed[chosen]),
    Escape: shut,
  }[event.key];
  if (!act) return;
  event.preventDefault();
  act();
  box.querySelector(".chosen")?.scrollIntoView({ block: "nearest" });
};
box.onmouseenter = () => clearTimeout(closing);
box.onmouseleave = () => { if (open && !open.pinned) closing = setTimeout(shut, 250); };

// ---- Keeping up ----------------------------------------------------------

async function fetch() {
  if (!fork()) return;
  const fetched = await api.proposals(revision).catch(() => null);
  if (!fetched?.proposals) return;
  ({ revision, proposals: all } = fetched);
  compute();
  changed();
}

let forkedAt = null;
export function forked() {
  const now = fork();
  if ((now?.started ?? null) === forkedAt) return;
  forkedAt = now?.started ?? null;
  [all, revision, variants] = [[], "", []];
  hole?.clear();
  hole = null;
  if (now?.hole && here()) {
    hole = editor.createDecorationsCollection([{ range: new monaco.Range(...now.hole), options: { className: "hole", showIfCollapsed: true, stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges } }]);
  }
  marks?.clear();
  if (open) shut();
  fetch();
}

export function startSolutions(onChange) {
  changed = onChange;
  document.body.append(box);
  marks = editor.createDecorationsCollection();
  setInterval(fetch, 700);
  let settle = null;
  editor.onDidChangeModelContent(() => { clearTimeout(settle); settle = setTimeout(compute, 150); });
  editor.onDidChangeModel(compute);
  editor.onMouseMove(({ target }) => {
    if (!fork() || open?.pinned) return;
    const position = target.position;
    if (position && at(position.lineNumber).length && (!holeRange() || holeRange().containsPosition(position))) {
      clearTimeout(closing);
      if (open?.line !== position.lineNumber) { open = { line: position.lineNumber, column: position.column, chosen: open?.chosen }; draw(); }
    } else if (open) {
      clearTimeout(closing);
      closing = setTimeout(shut, 250);
    }
  });
  editor.onMouseLeave(() => { if (open && !open.pinned) { clearTimeout(closing); closing = setTimeout(shut, 250); } });
  editor.addAction({ id: "peel.proposals", label: "Proposals here", keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyP], precondition: undefined, run: peek });
}
