// DrRacket's key for symbols, in the editor: Control-\ types a λ, and
// straight after a backslash name it puts the character TeX means by it
// there instead: \alpha becomes α, \rightarrow →, \forall ∀. As in DrRacket
// (TeX-compress in framework's keymap) a name need only be begun: the one
// name that starts so is taken, a whole name before a longer one (\in is
// ∈, though \int is a name), and where several start so the name grows as
// far as they agree (\righ to \right) or stays. After anything else, a
// backslash alone or a name the table has not, it is a λ.
//
//   bindTex(monaco, editor)
//   tex(before)   [cut, text] for the line as far as the cursor: how many
//                 characters to take from before it, and what to type
//   TEX           name -> character

import { MAC } from "./settings.js";

// tex-shortcut-table of Racket 9.2's mrlib/tex-table, as it stands there.
export const TEX = {
  Downarrow: "⇓", nwarrow: "↖", downarrow: "↓", Rightarrow: "⇒", rightarrow: "→",
  rightharpoonup: "⇀", leftharpoonup: "↼", rightharpoondown: "⇁", leftharpoondown: "↽",
  rightleftharpoons: "⇌", mapsto: "↦", searrow: "↘", swarrow: "↙", leftarrow: "←", uparrow: "↑",
  Leftarrow: "⇐", longrightarrow: "⟶", Uparrow: "⇑", Leftrightarrow: "⇔", updownarrow: "↕",
  leftrightarrow: "↔", nearrow: "↗", Updownarrow: "⇕", leadsto: "↝", aleph: "א", prime: "′",
  emptyset: "∅", nabla: "∇", diamondsuit: "♦", spadesuit: "♠", clubsuit: "♣", heartsuit: "♥",
  sharp: "♯", flat: "♭", natural: "♮", surd: "√", neg: "¬", triangle: "△", forall: "∀", all: "∀",
  exists: "∃", infty: "∞", circ: "∘", partial: "∂", alpha: "α", theta: "θ", tau: "τ", beta: "β",
  vartheta: "ϑ", pi: "π", upsilon: "υ", gamma: "γ", varpi: "ϖ", phi: "ϕ", delta: "δ", kappa: "κ",
  rho: "ρ", varphi: "φ", epsilon: "ϵ", lambda: "λ", varrho: "ϱ", chi: "χ", varepsilon: "ε",
  mu: "μ", sigma: "σ", psi: "ψ", zeta: "ζ", nu: "ν", varsigma: "ς", omega: "ω", eta: "η", xi: "ξ",
  iota: "ι", Gamma: "Γ", Lambda: "Λ", Sigma: "Σ", Psi: "Ψ", Delta: "Δ", Xi: "Ξ", Upsilon: "Υ",
  Omega: "Ω", Theta: "Θ", Pi: "Π", Phi: "Φ", pm: "±", cap: "∩", diamond: "◇", lozenge: "◊",
  square: "□", oplus: "⊕", mp: "∓", cup: "∪", bigtriangleup: "△", ominus: "⊖", times: "×",
  uplus: "⊎", bigtriangledown: "▽", otimes: "⊗", div: "÷", sqcap: "⊓", triangleright: "▹",
  oslash: "⊘", ast: "∗", sqcup: "⊔", vee: "∨", wedge: "∧", lor: "∨", land: "∧", lnot: "¬",
  triangleleft: "◃", angle: "∠", odot: "⊙", star: "★", dagger: "†", bullet: "•", ddagger: "‡",
  wr: "≀", amalg: "⨿", leq: "≤", geq: "≥", equiv: "≡", models: "⊨", prec: "≺", succ: "≻",
  precdot: "⋖", succdot: "⋗", sim: "∼", perp: "⊥", bot: "⊥", top: "⊤", preceq: "≼", succeq: "≽",
  simeq: "≃", ll: "≪", gg: "≫", guillemetleft: "«", guillemetright: "»", asymp: "≍", parallel: "∥",
  subset: "⊂", supset: "⊃", approx: "≈", bowtie: "⋈", subseteq: "⊆", supseteq: "⊇", nsubseteq: "⊈",
  subsetneq: "⊊", cong: "≅", sqsubsetb: "⊏", sqsupsetb: "⊐", neq: "≠", smile: "⌣", sqsubseteq: "⊑",
  sqsupseteq: "⊒", doteq: "≐", frown: "⌢", in: "∈", ni: "∋", notin: "∉", propto: "∝", vdash: "⊢",
  dashv: "⊣", cdot: "·", sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭",
  oint: "∮", oiint: "∯", oiiint: "∰", sqrt: "√", skull: "☠", smiley: "☺", blacksmiley: "☻",
  frownie: "☹", Re: "ℜ", Im: "ℑ", S: "§", l: "ł", newpage: "\f", vdots: "⋮", ddots: "⋱",
  cdots: "⋯", hdots: "⋯", ldots: "…", langle: "⟨", rangle: "⟩", amp: "&", invamp: "⅋",
  multimap: "⊸", rightlollipop: "⊸", leftmultimap: "⟜", multimapinv: "⟜", leftlollipop: "⟜",
  ba: "𝕒", bA: "𝔸", bb: "𝕓", bB: "𝔹", bc: "𝕔", bC: "ℂ", bd: "𝕕", bD: "𝔻", be: "𝕖", bE: "𝔼",
  bf: "𝕗", bF: "𝔽", bg: "𝕘", bG: "𝔾", bh: "𝕙", bH: "ℍ", bi: "𝕚", bI: "𝕀", bj: "𝕛", bJ: "𝕁",
  bk: "𝕜", bK: "𝕂", bl: "𝕝", bL: "𝕃", bm: "𝕞", bM: "𝕄", bn: "𝕟", bN: "ℕ", bo: "𝕠", bO: "𝕆",
  bp: "𝕡", bP: "ℙ", bq: "𝕢", bQ: "ℚ", br: "𝕣", bR: "ℝ", bs: "𝕤", bS: "𝕊", bt: "𝕥", bT: "𝕋",
  bu: "𝕦", bU: "𝕌", bv: "𝕧", bV: "𝕍", bw: "𝕨", bW: "𝕎", bx: "𝕩", bX: "𝕏", by: "𝕪", bY: "𝕐",
  bz: "𝕫", bZ: "ℤ", b0: "𝟘", b1: "𝟙", b2: "𝟚", b3: "𝟛", b4: "𝟜", b5: "𝟝", b6: "𝟞", b7: "𝟟",
  b8: "𝟠", b9: "𝟡",
  cross: "×", // not DrRacket's, which has \times only
};

export function tex(before) {
  const [, begun] = before.match(/\\(\w+)$/) ?? [];
  const names = begun ? Object.keys(TEX).filter((name) => name.startsWith(begun)) : [];
  if (!names.length) return [0, "λ"];
  if (names.includes(begun) || names.length === 1) return [begun.length + 1, TEX[names.includes(begun) ? begun : names[0]]];
  let agreed = begun.length;
  while (names.every((name) => name[agreed] === names[0][agreed])) agreed++;
  return [0, names[0].slice(begun.length, agreed)];
}

// The key types, as a key does: so it is refused wherever typing is, with
// the editor's own word for why, and undo brings the name back.
export function bindTex(monaco, editor) {
  editor.addAction({
    id: "peel.tex",
    label: "Type λ, or the character of the TeX name here (\\alpha: α)",
    keybindings: [(MAC ? monaco.KeyMod.WinCtrl : monaco.KeyMod.CtrlCmd) | monaco.KeyCode.Backslash],
    run() {
      const { lineNumber, column } = editor.getPosition();
      // a name is looked for at one bare cursor only: a selection, or several cursors, get the λ
      const bare = editor.getSelections().length === 1 && editor.getSelection().isEmpty();
      const [cut, text] = bare ? tex(editor.getModel().getLineContent(lineNumber).slice(0, column - 1)) : [0, "λ"];
      if (!text) return;
      editor.pushUndoStop();
      editor.trigger("keyboard", cut ? "replacePreviousChar" : "type", { text, replaceCharCnt: cut });
    },
  });
}
