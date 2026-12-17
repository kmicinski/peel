// The Monaco editor and the files open in it, one tab each.
//
// A file is saved as its edits settle (there is no unsaved state to
// manage), and reloaded when it changes on disk under the editor: that is
// how Claude Code's edits, a formatter's, or git's appear.
//
//   await startEditor(onChange)   onChange() after the tabs or the file shown change
//   show(path, line?)   open or switch to a file      close(path)
//   highlight(path, line, to)   show those lines marked, until the person moves
//   flush()             write what is not yet saved   reload(mtimes)
//   shown()             the path of the file shown, or null
//   opened()            the paths of the files open
//
// In a live session (live.js) only the driver's editor can be typed in.
// The driver's moves and edits go out as they happen, and everyone else's
// editor follows: follow(view), apply(edit), and writable() when the wheel
// changes hands. Where the driver is is drawn there too, since a
// follower's own cursor shows only while their editor has the keyboard:
// the driver's cursor and selection, and pointed(point), where the
// driver's mouse is in the text, which is what they point with. In a fork a guest writes a copy of the forked file that
// is theirs alone: propose(path, fork) frees it, all of it or only the
// fork's hole, what they type is kept by the server for them and never
// reaches the disk, and rejoin() gives the copy up for the file. It is
// their proposal, for the host to see, when they say so: submitProposal().
// replace(path, text, range?) is the host putting a proposal into the
// file, as one edit that undo takes back.
//   proposed(path)      send what this guest has written again, as it stands
//   answer()            { text, submitted } of the fork this guest is in: what they
//                       have, and what they last submitted (null: nothing yet); else null
//   held(path)          the text of a file as this page has it, if it has it
//   editor, monaco      Monaco's, for the status bar and commands

import { api } from "./api.js";
import { css, h } from "./dom.js";
import { bindEmacs } from "./emacs.js";
import { LANGUAGES } from "./languages.js";
import { live } from "./live.js";
import { bindServers, saved } from "./lsp.js";
import { bindParedit, difference } from "./paredit.js";
import { settings } from "./settings.js";
import { bindTex } from "./tex.js";

export let monaco;
export let editor;

const files = new Map(); // path -> { model, mtime, view, timer, unsaved, binary, tab }, in tab order; a file only looked into has no tab
let mtimes = new Map(); // every file's modification time, as last polled
let active = null;
let changed = () => {};

export const shown = () => active;
export const opened = () => [...files.keys()];

// The line the disk last changed `path` at under the editor, if it did.
export const changedLine = (path) => files.get(path)?.changed;

// In a fork with a hole, a guest's copy is theirs only inside the hole.
const HOLE_ONLY = { value: "Only the marked hole is yours to write." };

export function writable() {
  const file = files.get(active);
  if (live.leading() || live.proposing()) for (const draw of Object.values(theirs)) draw([]); // nobody's moves to show here
  const mine = active && live.proposing() === active && (!file?.hole || inHole(file, editor.getSelection()));
  editor.updateOptions({ readOnly: !(live.driving() || mine) || Boolean(file?.binary), readOnlyMessage: file?.hole ? HOLE_ONLY : undefined });
}

// A guest's hole is kept as offsets into their copy: { start, end, before,
// after, text }, the copy being before + text + after. Nothing outside it
// may change, so only `end` and `text` ever move.
const holeRange = (file) => monaco.Range.fromPositions(file.model.getPositionAt(file.hole.start), file.model.getPositionAt(file.hole.end));
const inHole = (file, range) => holeRange(file).containsRange(range);
const markHole = (file) => file.marks.set([{ range: holeRange(file), options: { className: "hole", showIfCollapsed: true, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } }]);

// A guest typed in their copy: inside the hole it is their answer; outside
// it (a key that reaches past the hole's edge) the copy is put back.
function fill(file, changes) {
  const { hole } = file;
  if (changes.every(({ rangeOffset, rangeLength }) => rangeOffset >= hole.start && rangeOffset + rangeLength <= hole.end)) {
    hole.end += changes.reduce((grown, { rangeLength, text }) => grown + text.length - rangeLength, 0);
    hole.text = file.model.getValue().slice(hole.start, hole.end);
    markHole(file);
    return true;
  }
  setTimeout(() => {
    file.loading = true;
    file.model.setValue(hole.before + hole.text + hole.after);
    file.loading = false;
    markHole(file);
    if (file.model === editor.getModel()) editor.setPosition(file.model.getPositionAt(hole.end));
  });
  return false;
}

const proposal = (file) => (file.hole ? file.hole.text : file.model.getValue());
export const proposed = (path) => files.get(path)?.proposed && live.send({ propose: proposal(files.get(path)) });
const forked = () => [files.get(live.proposing())].find((file) => file?.proposed);
export const answer = () => forked() && { text: proposal(forked()), submitted: forked().submitted ?? null };
// Done: what this guest has, as it stands, is their proposal. Nothing is until they say so.
export function submitProposal() {
  const file = forked();
  if (!file) return;
  clearTimeout(file.timer);
  file.submitted = proposal(file);
  live.send({ submit: file.submitted });
}
export const held = (path) => (files.get(path)?.binary === false ? files.get(path).model.getValue() : undefined);

// Where the one the others watch is: the file, the selection as Monaco's
// four numbers, and the end of it their cursor is at.
function view() {
  const selection = active && editor.getSelection();
  if (live.leading()) live.send({ view: { file: active, selection: selection && Object.values(selection).slice(0, 4), cursor: selection && [selection.positionLineNumber, selection.positionColumn] } });
}

// Decorations that are in one model at a time: draw(list) puts them in the
// file shown and takes the last ones out of wherever they were.
function marks() {
  let model = null;
  let ids = [];
  return (decorations) => {
    const now = editor.getModel();
    if (model !== now && model && !model.isDisposed()) model.deltaDecorations(ids, []);
    if (model !== now) ids = [];
    model = now;
    if (now) ids = now.deltaDecorations(ids, decorations.filter(Boolean));
  };
}
// The one the others watch, as a follower's editor shows them (.their-… in style.css).
const theirs = { cursor: marks(), pointer: marks() };
const spot = (position) => ({ range: monaco.Range.fromPositions(position), options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } });

export async function follow({ file, selection, cursor }) {
  if (!file) return;
  if (file !== active) await show(file).catch(() => {}); // a guest cannot open every file
  if (file !== active || !selection) return;
  const range = new monaco.Range(...selection);
  const at = editor.getModel().validatePosition({ lineNumber: (cursor ?? selection.slice(2))[0], column: (cursor ?? selection.slice(2))[1] });
  editor.setSelection(monaco.Selection.fromRange(range, at.equals(range.getStartPosition()) ? monaco.SelectionDirection.RTL : monaco.SelectionDirection.LTR));
  editor.revealRangeInCenterIfOutsideViewport(range);
  const caret = spot(at);
  caret.options.beforeContentClassName = "their-cursor";
  theirs.cursor([!range.isEmpty() && { range, options: { className: "their-selection" } }, caret]);
}

// Where their mouse is in the text, `at` as [line, column], or null when it
// is nowhere in it: an arrow there, and the word under it marked. It is
// what they point with, so it is brought into view.
export async function pointed({ file, at }) {
  if (file && at && file !== active) await show(file).catch(() => {});
  if (file !== active || !at) return theirs.pointer([]);
  const model = editor.getModel();
  const position = model.validatePosition({ lineNumber: at[0], column: at[1] });
  const word = model.getWordAtPosition(position);
  const arrow = spot(position);
  arrow.options.beforeContentClassName = "their-pointer";
  theirs.pointer([word && { range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn), options: { className: "their-word" } }, arrow]);
  editor.revealPositionInCenterIfOutsideViewport(position);
}

// The driver's edit, as Monaco reported it there: offsets into the text before it.
export function apply({ file: path, changes }) {
  const file = files.get(path);
  if (!file) return;
  const at = (offset) => file.model.getPositionAt(offset);
  file.loading = true;
  file.model.applyEdits(changes.map(({ offset, length, text }) => ({ range: monaco.Range.fromPositions(at(offset), at(offset + length)), text })));
  file.loading = false;
  file.live = Date.now();
}

function theme() {
  const hex = (name) => css(name).slice(1);
  monaco.editor.defineTheme("peel", {
    base: settings.dark.on ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "", foreground: hex("text") },
      { token: "comment", foreground: hex("muted"), fontStyle: "italic" },
      { token: "string", foreground: hex("cyan") },
      { token: "string.escape", foreground: hex("orange") },
      { token: "number", foreground: hex("magenta") },
      { token: "constant", foreground: hex("magenta") },
      { token: "keyword", foreground: hex("green"), fontStyle: "bold" },
      { token: "type", foreground: hex("yellow") },
      { token: "annotation", foreground: hex("orange") },
      { token: "attribute", foreground: hex("orange") },
      { token: "operator", foreground: hex("orange") },
      { token: "tag", foreground: hex("blue") },
      { token: "identifier", foreground: hex("text") },
      { token: "delimiter", foreground: hex("text") },
    ],
    colors: {
      "editor.background": css("page"),
      "editor.foreground": css("text"),
      "editor.lineHighlightBackground": `${css("chrome")}80`,
      "editor.selectionBackground": css("hover"),
      "editorCursor.foreground": css("strong"),
      "editorLineNumber.foreground": css("muted"),
      "editorLineNumber.activeForeground": css("strong"),
      "editorBracketMatch.background": css("chrome"),
      "editorBracketMatch.border": css("yellow"),
      "editorBracketHighlight.foreground1": css("blue"),
      "editorBracketHighlight.foreground2": css("magenta"),
      "editorBracketHighlight.foreground3": css("cyan"),
      "editorBracketHighlight.foreground4": css("violet"),
      "editorWidget.background": css("chrome"),
      "editorWidget.border": css("border"),
    },
  });
  monaco.editor.setTheme("peel");
}

export async function startEditor(onChange) {
  changed = () => { tabs(); onChange(); };
  monaco = await new Promise((resolve) => {
    require.config({ paths: { vs: new URL("vendor/monaco/vs", location.href).href } });
    require(["vs/editor/editor.main"], () => resolve(window.monaco));
  });
  for (const { id, extensions, grammar, configuration } of LANGUAGES.filter((language) => language.grammar)) {
    monaco.languages.register({ id, extensions: extensions.map((extension) => `.${extension}`) });
    monaco.languages.setMonarchTokensProvider(id, grammar);
    monaco.languages.setLanguageConfiguration(id, configuration);
  }
  theme();
  settings.dark.listeners.add(theme);
  const element = document.getElementById("editor");
  editor = monaco.editor.create(element, {
    model: null,
    automaticLayout: true,
    fontFamily: css("mono"),
    fontSize: 13,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    padding: { top: 6 },
    bracketPairColorization: { enabled: true },
    renderLineHighlight: "line",
  });
  // a language's server (lsp.js) looks into files, and Monaco goes to the places it finds
  bindServers(monaco, load);
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, place) {
      show(resource.path.slice(1), place?.startLineNumber ?? place?.lineNumber, place?.startColumn ?? place?.column);
      return true;
    },
  });
  bindParedit(monaco, editor);
  bindEmacs(monaco, editor, { onSave: flush });
  bindTex(monaco, editor);
  // The mouse of the one the others watch is what they point with: where it
  // is in the text goes out, and goes again as the text scrolls under it.
  // Typing puts it away, as a computer does its pointer.
  let mouse = null; // the last mouse event over the text
  let aimed = "null";
  const { CONTENT_TEXT, CONTENT_EMPTY } = monaco.editor.MouseTargetType;
  const aim = (target) => {
    const at = target?.position && [CONTENT_TEXT, CONTENT_EMPTY].includes(target.type) ? [target.position.lineNumber, target.position.column] : null;
    if (!live.leading() || String(at) === aimed) return;
    aimed = String(at);
    live.send({ point: { file: active, at } });
  };
  editor.onMouseMove(({ event, target }) => { mouse = event.browserEvent; aim(target); });
  editor.onMouseLeave(() => { mouse = null; aim(null); });
  editor.onDidScrollChange(() => mouse && aim(editor.getTargetAtClientPoint(mouse.clientX, mouse.clientY)));
  editor.onKeyDown(() => { mouse = null; aim(null); });
  editor.onDidChangeCursorSelection((event) => {
    view();
    if (files.get(active)?.hole) writable(); // theirs to type in only while the cursor is in the hole
    if (event.source !== "api") marked?.clear(); // the person moved on
  });

  // Text pasted in from outside the editor is journaled, by size only
  // (src/journal.rs); what was copied in here is not.
  let copied = null;
  const copy = () => { copied = editor.getModel()?.getValueInRange(editor.getSelection()); };
  element.addEventListener("copy", copy, true);
  element.addEventListener("cut", copy, true);
  editor.onDidPaste(({ range }) => {
    const text = editor.getModel().getValueInRange(range);
    const lines = text.split("\n").length;
    if (live.host() && text !== copied && (lines >= 3 || text.length >= 200)) api.journal({ kind: "paste", file: active, lines, chars: text.length });
  });
}

function tabs() {
  document.getElementById("welcome").hidden = active !== null;
  document.getElementById("tabs").replaceChildren(...[...files].filter(([, file]) => file.tab).map(([path]) =>
    h("button", { className: `tab${path === active ? " active" : ""}`, title: path, onclick: () => show(path), onauxclick: () => close(path) },
      path.split("/").pop(),
      h("span", { className: "x", title: "Close", onclick: (event) => { event.stopPropagation(); close(path); } }, "×"))));
}

// The file at `path`, read and given a model if it has none yet.
async function load(path) {
  if (files.has(path)) return files.get(path);
  const text = await api.read(path);
  if (files.has(path)) return files.get(path); // asked for twice at once
  const binary = text.includes("\0");
  const model = monaco.editor.createModel(binary ? "(a binary file)" : text, undefined, monaco.Uri.file(`/${path}`));
  const file = { model, binary, mtime: mtimes.get(path) };
  model.onDidChangeContent(({ changes }) => {
    if (file.loading || binary) return;
    if (live.proposing() === path) {
      if (file.hole && !fill(file, changes)) return;
      file.proposed = true;
      clearTimeout(file.timer);
      file.timer = setTimeout(() => proposed(path), 400);
      return;
    }
    live.send({ edit: { file: path, changes: changes.map(({ rangeOffset, rangeLength, text }) => ({ offset: rangeOffset, length: rangeLength, text })) } });
    file.unsaved = true;
    clearTimeout(file.timer);
    file.timer = setTimeout(() => save(path), 400);
  });
  files.set(path, file);
  return file;
}

export async function show(path, line, column = 1) {
  const file = await load(path);
  file.tab = true;
  if (active && files.has(active)) files.get(active).view = editor.saveViewState();
  active = path;
  editor.setModel(file.model);
  writable();
  if (file.view) editor.restoreViewState(file.view);
  if (line) {
    editor.setPosition({ lineNumber: line, column });
    editor.revealLineInCenter(line);
  }
  if (document.getElementById("palette").hidden) editor.focus(); // not out of a question being answered
  view();
  changed();
}

// A fork of `path` began (src/live.rs GET /api/fork): this guest's copy of
// it, from the file as it stood when the host forked, with what they had
// written, and submitted, if they are coming back. With a hole, only the hole is theirs,
// and it is selected: the first key they type replaces what the host left there.
export async function propose(path, { base, hole, proposal: had, submitted }) {
  const file = await show(path).then(() => files.get(path), () => null); // a guest cannot open every file
  if (!file) return;
  file.proposed = file.loading = true;
  file.submitted = submitted ?? null;
  file.model.setValue(hole || had == null ? base : had);
  file.marks?.clear();
  file.hole = null;
  if (hole) {
    const range = file.model.validateRange(new monaco.Range(...hole));
    const [start, end] = [file.model.getOffsetAt(range.getStartPosition()), file.model.getOffsetAt(range.getEndPosition())];
    file.hole = { start, end, before: base.slice(0, start), after: base.slice(end), text: base.slice(start, end) };
    if (had != null) {
      file.model.setValue(file.hole.before + had + file.hole.after);
      Object.assign(file.hole, { end: start + had.length, text: had });
    }
    file.marks = editor.createDecorationsCollection();
    markHole(file);
    editor.setSelection(holeRange(file));
    editor.revealRangeInCenterIfOutsideViewport(holeRange(file));
  }
  file.loading = false;
  writable();
}

// The fork ended: the copies go, and the next reload brings the file back.
export function rejoin() {
  for (const file of files.values()) {
    if (!file.proposed) continue;
    clearTimeout(file.timer);
    file.marks?.clear();
    file.hole = null;
    file.proposed = false;
    file.submitted = null;
    file.mtime = -1;
  }
  writable();
}

// The host puts `text` in the file, in place of `range` or of all of it:
// one edit, which undo takes back.
export async function replace(path, text, range) {
  await show(path);
  editor.pushUndoStop();
  editor.executeEdits("peel", [{ range: range ?? editor.getModel().getFullModelRange(), text }]);
  editor.pushUndoStop();
}

// Lines pointed out (by Claude, or from the AI usage panel), marked as
// Monaco marks them: a decoration, which goes when the person moves.
let marked = null;
export async function highlight(path, line, to = line) {
  await show(path, line);
  marked?.clear();
  marked = editor.createDecorationsCollection([{ range: new monaco.Range(line, 1, to, 1), options: { isWholeLine: true, className: "pointed", overviewRuler: { color: css("yellow"), position: monaco.editor.OverviewRulerLane.Full } } }]);
  editor.revealLinesInCenterIfOutsideViewport(line, to);
}

async function save(path) {
  const file = files.get(path);
  if (!file?.unsaved) return;
  clearTimeout(file.timer);
  file.unsaved = false;
  try {
    file.mtime = await api.write(path, file.model.getValue());
    saved(file.model);
  } catch {
    file.unsaved = true; // the server is away: the next flush tries again
  }
}

export const flush = () => Promise.all([...files.keys()].map(save));

export async function close(path) {
  const file = files.get(path);
  if (!file) return;
  await save(path);
  files.delete(path);
  file.model.dispose();
  if (active !== path) return changed();
  active = null;
  const next = [...files].filter(([, file]) => file.tab).at(-1)?.[0];
  if (next) return show(next);
  editor.setModel(null);
  changed();
}

// The disk as just polled, a Map from path to modification time: take up
// what changed under the open files, and close the ones that are gone.
export async function reload(polled) {
  mtimes = polled;
  for (const [path, file] of files) {
    const mtime = polled.get(path);
    // not under the driver's hands: their edits arrive before the disk has them
    if (file.proposed || file.unsaved || mtime === file.mtime || Date.now() - (file.live ?? 0) < 1500) continue;
    if (mtime === undefined) {
      if (file.mtime !== undefined) close(path);
      continue;
    }
    file.mtime = mtime;
    const [before, after] = [file.model.getValue(), await api.read(path)];
    if (file.binary || before === after) continue;
    // the smallest edit, so the cursor stays put and undo takes it back
    const { start, end, insert } = difference(before, after);
    const range = monaco.Range.fromPositions(file.model.getPositionAt(start), file.model.getPositionAt(end));
    file.changed = range.startLineNumber;
    file.loading = true;
    file.model.pushEditOperations([], [{ range, text: insert }], () => null);
    file.loading = false;
  }
}
