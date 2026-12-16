// The AI usage panel: the journal (src/journal.rs), as the student and the
// grader both see it. Nothing is recorded that is not shown here. It reads
// as the history of the work with Claude: each conversation, what was
// asked and about which lines, what Claude answered, ran and changed, and
// each change it proposed as a passenger (src/review.rs): why, what was
// asked about it, and whether it went into the file.

import { api } from "./api.js";
import { h } from "./dom.js";

const JOURNAL = ".peel/ai-usage.jsonl";

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const when = (time) => new Date(time).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const place = (event) => `${event.file}:${event.line}${event.to > event.line ? `–${event.to}` : ""}`;
// A conversation's name, as Claude Code gives it. The journal may have come
// from anywhere, and this goes into a command: nothing else is taken for one.
const SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Fill `element` from the journal. open(event) goes to the file, and the
// lines, an event names. resume(session), when given, takes a conversation
// with Claude up again.
export async function renderUsage(element, open, resume) {
  const text = await api.read(JOURNAL).catch(() => "");
  const events = text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const of = (kind) => events.filter((event) => event.kind === kind);
  const edited = new Set(of("edit").map((event) => event.file));
  const drives = of("drive").filter((event) => event.who === "Claude").length;
  const what = {
    drive: (event) => `🛞 ${event.who} took the wheel`,
    prompt: (event) => [event.text, event.file && h("span", { className: "about" }, ` · with ${place(event)} selected`)],
    reply: (event) => event.text,
    bash: (event) => `$ ${event.command}`,
    edit: (event) => [`${event.tool.toLowerCase()} ${event.file} `,
      h("span", { className: "added" }, `+${event.added}`), " ", h("span", { className: "removed" }, `−${event.removed}`)],
    paste: (event) => `pasted ${count(event.lines, "line")} from outside the editor into ${event.file}`,
    show: (event) => `Claude highlighted ${place(event)}`,
    ai: (event) => `AI assistance switched ${event.on ? "on" : "off"}`,
    propose: (event) => `Claude proposed a change at ${place(event)}`,
    why: (event) => `because: ${event.text}`,
    accept: (event) => [`accepted Claude's lines at ${place(event)} `, h("span", { className: "added" }, `+${event.added}`), " ", h("span", { className: "removed" }, `−${event.removed}`)],
    reject: (event) => `rejected Claude's change at ${place(event)}`,
    ask: (event) => [event.text, h("span", { className: "about" }, ` · asked of Claude's change at ${place(event)}`)],
    answer: (event) => event.text,
  };
  element.replaceChildren(
    h("div", { className: "summary" }, events.length
      ? `Claude drove ${count(drives, "time")} · ${count(of("prompt").length, "prompt")} · ${count(of("edit").length, "AI edit")} to ${count(edited.size, "file")} · ${count(of("accept").length, "proposed change")} accepted of ${of("propose").length} · ${count(of("bash").length, "AI command")} · ${count(of("paste").length, "outside paste")}`
      : "No AI use recorded in this project."),
    h("div", { className: "note" }, `Kept in ${JOURNAL} and included in Submit, and in Sync by git. It records who held the wheel, when AI assistance was switched on or off, and for Claude Code started with the Claude button, each prompt (and the lines selected as it was asked), Claude's answer, and each command and change. Claude changes files only while it drives: otherwise each change is a proposal, recorded with its reason, what was asked about it, and whether it was accepted. Large pastes from outside the editor are recorded by size only.`),
    ...events.flatMap((event, i) => [
      // where a conversation with Claude begins, or is come back to
      event.session && event.session !== events.slice(0, i).findLast((earlier) => earlier.session)?.session
        && h("div", { className: "event session" }, h("span", { className: "when" }), h("span", { className: "what" }, "✳ A conversation with Claude ",
          resume && SESSION.test(event.session) && h("button", { className: "quiet", title: "Take this conversation up again, in the Claude terminal", onclick: () => resume(event.session) }, "Resume"))),
      h("div", { className: `event ${event.kind}${event.who === "Claude" ? " claude" : ""}${event.file ? " place" : ""}` },
        h("span", { className: "when" }, when(event.t)),
        // a long answer shows its first lines until it is clicked
        h("span", { className: "what", onclick: ({ currentTarget }) => (event.file ? open(event) : currentTarget.classList.toggle("whole")) }, what[event.kind]?.(event) ?? JSON.stringify(event))),
    ].filter(Boolean)));
  element.scrollTop = element.scrollHeight;
}
