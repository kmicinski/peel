// Structured editing: sexp.js's paredit operations bound to keys in the
// Monaco editor, for the languages marked `sexp` in languages.js. From
// Puffin Studio's paredit.js.
//
//   bindParedit(monaco, editor)
//   structured(model)   whether `model` is edited structurally: balanced
//                       typing and the paredit keys
//   BINDINGS            [operation, chords, what it does]

import { paredit } from "./sexp.js";
import { LANGUAGES } from "./languages.js";
import { MAC, settings } from "./settings.js";

export const BINDINGS = [
  ["slurpForward", ["Ctrl-Shift-0", "Ctrl-Right"], "slurp: take the next expression into this list"],
  ["barfForward", ["Ctrl-Shift-]", "Ctrl-Left"], "barf: push this list's last expression out"],
  ["slurpBackward", ["Ctrl-Shift-9", "Ctrl-Alt-Left"], "slurp the previous expression in"],
  ["barfBackward", ["Ctrl-Shift-[", "Ctrl-Alt-Right"], "barf the first expression out"],
  ["splice", ["Alt-S"], "splice: remove this list's brackets"],
  ["raise", ["Alt-R"], "raise: replace this list with the expression here"],
  ["wrap", ["Alt-Shift-9"], "wrap the expression or selection in ( )"],
  ["wrapSquare", ["Alt-["], "wrap the expression or selection in [ ]"],
  ["split", ["Alt-Shift-S"], "split this list or string in two here"],
  ["join", ["Alt-Shift-J"], "join the lists or strings either side"],
  ["kill", ["Ctrl-K"], "delete to the end of this list"],
  ["expandSelection", ["Alt-Up"], "select the enclosing expression"],
  ["contractSelection", ["Alt-Down"], "select back down"],
  ["forwardSexp", ["Ctrl-Alt-F"], "forward over an expression"],
  ["backwardSexp", ["Ctrl-Alt-B"], "backward over an expression"],
  ["upList", ["Ctrl-Alt-U"], "out to this list's opener"],
  ["forwardUpList", ["Ctrl-Alt-N"], "out past this list's closer"],
  ["downList", ["Ctrl-Alt-D"], "into the next list"],
];

const COMMANDS = {
  ...paredit,
  wrapSquare: (text, selection) => paredit.wrap(text, selection, "["),
};

// Typing: key -> (text, selection) -> result or null.
const TYPING = {
  "(": (t, s) => paredit.insertOpen(t, s, "("),
  "[": (t, s) => paredit.insertOpen(t, s, "["),
  "{": (t, s) => paredit.insertOpen(t, s, "{"),
  ")": paredit.insertClose,
  "]": paredit.insertClose,
  "}": paredit.insertClose,
  "\"": paredit.insertQuote,
  ";": paredit.insertSemicolon,
  Backspace: paredit.deleteBackward,
  Delete: paredit.deleteForward,
  Enter: paredit.newline,
};

export const structured = (model) =>
  settings.paredit.on && LANGUAGES.some((language) => language.sexp && language.id === model?.getLanguageId());

// A chord as a Monaco keybinding.
function keybinding(monaco, text) {
  const { KeyMod, KeyCode } = monaco;
  const parts = text.split("-");
  const key = parts.pop();
  const modifiers = { Ctrl: MAC ? KeyMod.WinCtrl : KeyMod.CtrlCmd, Alt: KeyMod.Alt, Shift: KeyMod.Shift };
  const code = /^\d$/.test(key) ? KeyCode[`Digit${key}`]
    : /^[A-Z]$/.test(key) ? KeyCode[`Key${key}`]
      : { "[": KeyCode.BracketLeft, "]": KeyCode.BracketRight }[key] ?? KeyCode[`${key}Arrow`];
  return parts.reduce((binding, part) => binding | modifiers[part], code);
}

// The one replacement turning `before` into `after`: { start, end, insert }.
export function difference(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < before.length - start && tail < after.length - start
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { start, end: before.length - tail, insert: after.slice(start, after.length - tail) };
}

const same = (a, b) => a.start === b.start && a.end === b.end;

export function bindParedit(monaco, editor) {
  const model = () => editor.getModel();
  const offset = (position) => model().getOffsetAt(position);
  const position = (at) => model().getPositionAt(at);
  const current = () => {
    const s = editor.getSelection();
    return { text: model().getValue(), selection: { start: offset(s.getStartPosition()), end: offset(s.getEndPosition()) } };
  };
  const apply = (before, result) => {
    if (result.text !== before) {
      const { start, end, insert } = difference(before, result.text);
      editor.pushUndoStop();
      editor.executeEdits("paredit", [{ range: monaco.Range.fromPositions(position(start), position(end)), text: insert }]);
      editor.pushUndoStop();
    }
    editor.setSelection(monaco.Selection.fromPositions(position(result.selection.start), position(result.selection.end)));
    editor.revealPosition(position(result.selection.end));
  };
  const run = (operation) => {
    const { text, selection } = current();
    const result = operation(text, selection);
    if (result) apply(text, result);
    return result;
  };

  // the paredit chords exist only where the text is structured
  const on = editor.createContextKey("peelStructured", false);
  const update = () => on.set(structured(model()));
  settings.paredit.listeners.add(update);
  editor.onDidChangeModel(update);
  editor.onDidChangeModelLanguage(update);
  update();

  // Growing the selection keeps a history, so shrinking retraces it.
  const grown = [];
  for (const [name, chords, about] of BINDINGS) {
    editor.addAction({
      id: `peel.${name}`,
      label: `Structure: ${about}`,
      keybindings: chords.map((text) => keybinding(monaco, text)),
      precondition: "peelStructured",
      run() {
        const { text, selection } = current();
        if (name === "contractSelection" && grown.length && same(grown.at(-1).after, selection)) {
          apply(text, { text, selection: grown.pop().before });
          return;
        }
        const result = COMMANDS[name](text, selection);
        if (name === "expandSelection") grown.push({ before: selection, after: result.selection });
        else if (name !== "contractSelection") grown.length = 0;
        apply(text, result);
      },
    });
  }

  // Balanced typing; Enter indents the new line and Tab re-indents this one.
  // While the completion list is up, Enter and Tab take an item (Monaco's).
  const completing = () => {
    const widget = editor.getDomNode()?.querySelector(".suggest-widget");
    return Boolean(widget) && getComputedStyle(widget).display !== "none";
  };
  editor.onKeyDown((event) => {
    const { key } = event.browserEvent;
    const typing = key === "Tab" ? paredit.indentLine : TYPING[key];
    if (!typing || !structured(model()) || event.ctrlKey || event.metaKey || event.altKey
      || event.browserEvent.isComposing || editor.getSelections().length > 1) return;
    if ((key === "Enter" || key === "Tab") && (event.shiftKey || completing())) return;
    if (!run(typing)) return;
    event.preventDefault();
    event.stopPropagation();
  });
}
