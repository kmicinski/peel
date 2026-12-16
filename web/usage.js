// The AI usage panel: the journal (src/journal.rs), as the student and the
// grader both see it. Nothing is recorded that is not shown here.

import { api } from "./api.js";
import { h } from "./dom.js";

const JOURNAL = ".peel/ai-usage.jsonl";

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const when = (time) => new Date(time).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Fill `element` from the journal. open(path) shows a file.
export async function renderUsage(element, open) {
  const text = await api.read(JOURNAL).catch(() => "");
  const events = text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const of = (kind) => events.filter((event) => event.kind === kind);
  const edited = new Set(of("edit").map((event) => event.file));
  const drives = of("drive").filter((event) => event.who === "Claude").length;
  const what = {
    drive: (event) => `🛞 ${event.who} took the wheel`,
    prompt: (event) => event.text,
    bash: (event) => `$ ${event.command}`,
    edit: (event) => [`${event.tool.toLowerCase()} ${event.file} `,
      h("span", { className: "added" }, `+${event.added}`), " ", h("span", { className: "removed" }, `−${event.removed}`)],
    paste: (event) => `pasted ${count(event.lines, "line")} from outside the editor into ${event.file}`,
    show: (event) => `Claude pointed at ${event.file}:${event.line}`,
    ai: (event) => `AI assistance switched ${event.on ? "on" : "off"}`,
  };
  element.replaceChildren(
    h("div", { className: "summary" }, events.length
      ? `Claude drove ${count(drives, "time")} · ${count(of("prompt").length, "prompt")} · ${count(of("edit").length, "AI edit")} to ${count(edited.size, "file")} · ${count(of("bash").length, "AI command")} · ${count(of("paste").length, "outside paste")}`
      : "No AI use recorded in this project."),
    h("div", { className: "note" }, `Kept in ${JOURNAL} and included in Submit, and in Sync by git. It records who held the wheel, when AI assistance was switched on or off, and for Claude Code started with the Claude button, each prompt, command and change. Claude can change files only while it drives. Large pastes from outside the editor are recorded by size only.`),
    ...events.map((event) => h("div", { className: `event ${event.kind}${event.who === "Claude" ? " claude" : ""}` },
      h("span", { className: "when" }, when(event.t)),
      h("span", { className: "what", onclick: () => event.kind === "edit" && open(event.file) }, what[event.kind]?.(event) ?? JSON.stringify(event)))));
  element.scrollTop = element.scrollHeight;
}
