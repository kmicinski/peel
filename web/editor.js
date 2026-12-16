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
// changes hands. In a fork a guest writes a copy of the forked file that
// is theirs alone: propose(path, text) frees it, what they type goes to
// the host as their proposal and never to the disk, and rejoin() gives
// the copy up for the file. replace(path, text) is the host putting a
// proposal into the file, as one edit that undo takes back.
//   editor, monaco      Monaco's, for the status bar and commands

import { api } from "./api.js";
import { css, h } from "./dom.js";
import { bindEmacs } from "./emacs.js";
import { LANGUAGES } from "./languages.js";
import { live } from "./live.js";
import { bindServers, saved } from "./lsp.js";
import { bindParedit, difference } from "./paredit.js";
import { settings } from "./settings.js";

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

export function writable() {
  editor.updateOptions({ readOnly: !(live.driving() || (active && live.proposing() === active)) || Boolean(files.get(active)?.binary) });
}

// Where the one the others watch is: the file, and the selection as Monaco's four numbers.
const view = () => live.leading() && live.send({ view: { file: active, selection: active && Object.values(editor.getSelection()).slice(0, 4) } });

export async function follow({ file, selection }) {
  if (!file) return;
  if (file !== active) await show(file).catch(() => {}); // a guest cannot open every file
  if (file !== active || !selection) return;
  const range = new monaco.Selection(...selection);
  editor.setSelection(range);
  editor.revealRangeInCenterIfOutsideViewport(range);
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
  editor.onDidChangeCursorSelection((event) => {
    view();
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
      file.proposed = true;
      clearTimeout(file.timer);
      file.timer = setTimeout(() => live.send({ propose: model.getValue() }), 400);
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

// A fork of `path` began: this guest's copy of it, as they left it if they had one.
export async function propose(path, text) {
  const file = await show(path).then(() => files.get(path), () => null); // a guest cannot open every file
  if (!file || text === null || text === file.model.getValue()) return;
  file.proposed = file.loading = true;
  file.model.setValue(text);
  file.loading = false;
}

// The fork ended: the copies go, and the next reload brings the file back.
export function rejoin() {
  for (const file of files.values()) {
    if (!file.proposed) continue;
    clearTimeout(file.timer);
    file.proposed = false;
    file.mtime = -1;
  }
  writable();
}

export async function replace(path, text) {
  await show(path);
  editor.pushUndoStop();
  editor.executeEdits("peel", [{ range: editor.getModel().getFullModelRange(), text }]);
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
