import { paredit, parse, tokens } from "../web/sexp.js";
// node tests/sexp.test.mjs: the paredit operations on Racket text.
// `|` marks the cursor
const at = (s) => ({ text: s.replace("|", ""), selection: { start: s.indexOf("|"), end: s.indexOf("|") } });
const show = (r) => r === null ? null : r.text.slice(0, r.selection.start) + "|" + r.text.slice(r.selection.end);
const check = (name, op, before, after, ...args) => {
  const { text, selection } = at(before);
  const got = show(paredit[op](text, selection, ...args));
  console.log(got === after ? "ok  " : "FAIL", name, got === after ? "" : `\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(after)}`);
  if (got !== after) process.exitCode = 1;
};
check("kill to end of list", "kill", "(define (f x) |(+ x 1) (g x))", "(define (f x) |)");
check("kill keeps later lines", "kill", "(let ([x 1])\n  |(foo x)\n  (bar x))", "(let ([x 1])\n  |\n  (bar x))");
check("kill takes a whole expression that spans lines", "kill", "(a |(b\n c) d)\n(e)", "(a | d)\n(e)");
check("open paren pairs", "insertOpen", "(foo |)", "(foo (|))", "(");
check("brace pairs", "insertOpen", "(foo |)", "(foo {|})", "{");
check("close moves out", "insertClose", "(foo (bar| ))", "(foo (bar)|)");
check("char literal is no bracket", "insertClose", "(list #\\( |)", "(list #\\()|");
check("block comment hides brackets", "kill", "(a |b #| ) |# c)", "(a |)");
check("backspace refuses closer", "deleteBackward", "(foo)|", "(foo|)");
check("backspace empty list", "deleteBackward", "(|)", "|");
check("slurp", "slurpForward", "(a|) b", "(a| b)");
check("barf", "barfForward", "(a| b)", "(a|) b");
check("newline indents body", "newline", "(define (f x)|(+ x 1))", "(define (f x)\n  |(+ x 1))");
check("newline aligns arguments", "newline", "(foo bar |baz)", "(foo bar\n     |baz)");
check("cond clause", "newline", "(cond|[a b])", "(cond\n  |[a b])");
check("string quote", "insertQuote", "(f |)", "(f \"|\")");
console.log(tokens("#;(a) #\\) #| x #| y |# |# '(1 . 2) #:kw").map((t) => t.kind).join(" "));
console.log("faults", parse("(a [b {c}])").faults, parse("(a [b)").faults);
