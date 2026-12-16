//! The journal: who drove, and what Claude was asked and did. One JSON
//! object per line in ROOT/.peel/ai-usage.jsonl, appended to and never
//! rewritten.
//!
//!   {"kind":"drive","who":…,"t":…}                          the wheel changed hands (live.rs)
//!   {"kind":"prompt","text":…,"session":…,"t":…}            a prompt to Claude Code; with
//!                                    "file","line","to" when lines were selected as it was asked
//!   {"kind":"reply","text":…,…}                             what Claude answered, when it stopped
//!   {"kind":"edit","tool":…,"file":…,"added":n,"removed":n,…}  a file Claude changed
//!   {"kind":"bash","command":…,…}                           a command Claude ran
//!   {"kind":"paste","file":…,"lines":n,"chars":n,"t":…}     text pasted in from outside
//!   {"kind":"show","file":…,"line":n,"to":n,"t":…}          Claude highlighted lines (`peel show`)
//!   {"kind":"ai","on":bool,"t":…}                           AI assistance switched on or off
//!   "propose", "why", "accept", "reject", "ask", "answer"   a change of Claude's held for review (review.rs)
//!
//! The Claude lines come from Claude Code's hooks (`peel hook ROOT SESSION`,
//! which the Claude button installs). The same hook is what ties Claude to
//! the editor. It tells Claude what the person is looking at with each
//! prompt, with the text they have selected, and how to highlight code. Unless Claude holds the wheel it
//! refuses Claude's changes to files, keeping each as a proposal for the
//! person to review (review.rs); and it refuses everything while the
//! project's peel.json says "ai": false. The file SESSION (kept by live.rs, outside
//! the project) says who drives, what is on screen and what last ran.

use crate::review;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const FILE: &str = ".peel/ai-usage.jsonl";
/// Claude's name as a driver.
pub const CLAUDE: &str = "Claude";

/// The local time, as every record is stamped.
pub fn now() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

/// Append `event`, stamped with the local time.
pub fn append(root: &Path, event: Value) -> std::io::Result<()> {
    record(root, FILE, event)
}

/// Append `event`, stamped, to the record `file` of the project (this one, or attendance.rs's).
pub fn record(root: &Path, file: &str, mut event: Value) -> std::io::Result<()> {
    event["t"] = json!(now());
    let path = root.join(file);
    std::fs::create_dir_all(path.parent().unwrap())?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(format!("{event}\n").as_bytes())
}

/// The settings that make Claude Code report to `peel hook ROOT SESSION`.
pub fn claude_settings(root: &Path, session: &Path) -> Value {
    let hook = json!([{ "type": "command", "command": format!("{} {}", command(root, "hook"), quoted(session)), "timeout": 10 }]);
    // what Peel itself asks Claude to run needs no asking of the person
    let allowed: Vec<String> = ["show", "why"].iter().map(|verb| format!("Bash({}:*)", command(root, verb))).collect();
    json!({ "permissions": { "allow": allowed }, "hooks": {
        "SessionStart": [{ "hooks": hook }],
        "UserPromptSubmit": [{ "hooks": hook }],
        "PreToolUse": [{ "matcher": "Edit|Write|NotebookEdit", "hooks": hook }],
        "PostToolUse": [{ "matcher": "Edit|Write|NotebookEdit|Bash", "hooks": hook }],
        "Stop": [{ "hooks": hook }],
    } })
}

fn exe() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| "peel".into())
}

/// `peel VERB ROOT`, as a shell runs it: what the hook is, and what Claude is told to run.
pub fn command(root: &Path, verb: &str) -> String {
    format!("{} {verb} {}", quoted(&exe()), quoted(root))
}

/// A path as a shell word. Forward slashes: the hook's shell (bash, also on Windows) eats backslashes.
fn quoted(path: &Path) -> String {
    format!("\"{}\"", path.display().to_string().replace('\\', "/"))
}

/// The project switches AI assistance off with "ai": false in its peel.json.
fn ai_off(root: &Path) -> bool {
    let config = std::fs::read_to_string(root.join("peel.json")).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    config.is_some_and(|config| config["ai"] == false)
}

/// More selected than this is named by its lines only: Claude can read the file.
const SELECTED: usize = 4000;

/// The selection on screen, as Monaco's four numbers: line, column, line,
/// column, from 1. One that ends before a line's first character ends with
/// the line above.
fn selection(session: &Value) -> [usize; 4] {
    let [line, column, to, end] = [0, 1, 2, 3].map(|i| session["view"]["selection"][i].as_u64().unwrap_or(1).max(1) as usize);
    if end == 1 && to > line { [line, column, to - 1, usize::MAX] } else { [line, column, to, end] }
}

/// What `text` has between those four.
fn selected(text: &str, [line, column, to, end]: [usize; 4]) -> String {
    let lines: Vec<&str> = text.lines().skip(line - 1).take(to + 1 - line).collect();
    let part = |(i, text): (usize, &&str)| {
        let from = if i == 0 { column - 1 } else { 0 };
        let until = if i + 1 == lines.len() { end - 1 } else { usize::MAX };
        text.chars().skip(from).take(until.saturating_sub(from)).collect::<String>()
    };
    lines.iter().enumerate().map(part).collect::<Vec<_>>().join("\n")
}

/// What Claude is told with each prompt: what the person has on screen, with what they selected, and what last ran.
fn context(root: &Path, session: &Value) -> String {
    let mut lines = Vec::new();
    if let Some(file) = session["view"]["file"].as_str() {
        let [line, column, to, end] = selection(session);
        let text = std::fs::read_to_string(root.join(file)).map(|text| selected(&text, [line, column, to, end])).unwrap_or_default();
        let place = match (line == to, column == end) {
            (true, true) => format!("the cursor on line {line}"),
            (true, false) => format!("this selected on line {line}"),
            (false, _) => format!("lines {line}-{to} selected"),
        };
        lines.push(if text.is_empty() || text.len() > SELECTED {
            format!("Peel: the person has {file} open, with {place}.")
        } else {
            format!("Peel: the person has {file} open, with {place}:\n```\n{text}\n```")
        });
    }
    // a question about a proposal is a run of Claude too, and is not for this conversation to hear of
    if let Some(command) = session["ran"]["command"].as_str().filter(|command| !command.contains("PEEL_ABOUT=")) {
        lines.push(format!("Peel: the last thing they ran was `{command}`, which exited {}.", session["ran"]["code"]));
    }
    lines.join("\n")
}

/// `peel hook ROOT SESSION`: Claude Code's hook. It journals the event on
/// stdin and refuses (exit 2, the reason on stderr) what the header says it
/// refuses. What it prints, Claude reads: on purpose at the start of a
/// session and with each prompt, and never otherwise. It never fails.
/// A change it refuses because Claude is not driving is kept as a proposal
/// (review.rs), and the refusal tells Claude so.
pub fn hook(root: &Path, session: &Path) {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let Ok(hook) = serde_json::from_str::<Value>(&input) else { return };
    let session: Value = std::fs::read_to_string(session).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let refuse = |reason: &str| -> ! {
        eprintln!("Peel: {reason}");
        std::process::exit(2)
    };
    // this run answers a question about a piece of a proposal, and does nothing else (review.rs)
    let asked = review::asked(root);
    let tool = &hook["tool_input"];
    let first = |keys: &[&str]| keys.iter().find_map(|key| tool[*key].as_str()).unwrap_or("");
    let lines = |text: &str| text.lines().count();
    let mut event = match (hook["hook_event_name"].as_str(), hook["tool_name"].as_str()) {
        (Some("SessionStart"), _) => {
            println!(
                "You are running inside Peel, the editor of this course, in a terminal beside the person's code. Each prompt comes with what they have on screen. What they have selected is what they are asking about. They hold the wheel: until they press \"Let Claude drive\" in Peel, a change you make with Edit or Write is not made. Peel shows it in their editor as a proposal instead, which they accept or reject piece by piece and can ask you about first. So when a change is wanted, propose it with Edit: one small Edit for each idea, each against the file as it is on disk, since nothing you propose is in the file until they accept it. After each, Peel asks you to say why (`{} ID \"…\"`): that reason is shown beside those very lines, so make it about them. To highlight code for them, run `{} FILE:LINE` or `FILE:FIRST-LAST`, with FILE relative to the project; their editor goes there and marks those lines.",
                command(root, "why"),
                command(root, "show")
            );
            return;
        }
        (Some("PreToolUse" | "UserPromptSubmit"), _) if ai_off(root) => refuse("AI assistance is switched off for this project (the AI switch in Peel's status bar; \"ai\" in peel.json)."),
        (Some("PreToolUse"), _) => {
            if asked.is_some() {
                refuse("this is a side question about a change you proposed: answer it in words, and change nothing.");
            }
            if session["driver"].as_str().is_some_and(|driver| driver != CLAUDE) {
                let kept = review::propose(root, &hook);
                refuse(kept.as_deref().unwrap_or("Claude is not driving, so it cannot change that. Explain or suggest instead; to make the change yourself, ask the person to press \"Let Claude drive\" in Peel, then try again."));
            }
            return;
        }
        (Some("UserPromptSubmit"), _) => {
            if let Some((ask, said)) = &asked {
                println!("{}", review::excursion(ask, said));
                return; // the question is in the journal already, as the page wrote it
            }
            println!("{}", context(root, &session));
            if let Some(news) = review::news(root, &hook["session_id"]) {
                println!("{news}");
            }
            let [line, column, to, end] = selection(&session);
            let mut event = json!({ "kind": "prompt", "text": hook["prompt"] });
            if session["view"]["file"].is_string() && (line, column) != (to, end) {
                event["file"] = session["view"]["file"].clone();
                event["line"] = json!(line);
                event["to"] = json!(to);
            }
            event
        }
        (Some("Stop"), _) => {
            // a proposal is read with its reason beside it: Claude does not stop without giving one (but is asked once, not for ever)
            let unexplained = review::unexplained(root, &hook["session_id"]);
            if !unexplained.is_empty() && hook["stop_hook_active"] != true {
                refuse(&format!("the person is reading proposal {} with no reason beside it. For each, say why those lines in particular, in a sentence or two: run `{} ID \"…\"`.", unexplained.join(" and "), command(root, "why")));
            }
            match (hook["last_assistant_message"].as_str().filter(|text| !text.trim().is_empty()), &asked) {
                // an answer belongs to its piece, not to a conversation of its own
                (Some(text), Some((ask, _))) => {
                    let _ = append(root, json!({ "kind": "answer", "id": ask["id"], "piece": ask["piece"], "text": text }));
                    return;
                }
                (Some(text), None) => json!({ "kind": "reply", "text": text }),
                _ => return,
            }
        }
        (Some("PostToolUse"), Some("Bash")) => json!({ "kind": "bash", "command": tool["command"] }),
        (Some("PostToolUse"), Some(name)) => {
            let file = Path::new(first(&["file_path", "notebook_path"]));
            json!({
                "kind": "edit",
                "tool": name,
                "file": file.strip_prefix(root).unwrap_or(file).to_string_lossy().replace('\\', "/"),
                "added": lines(first(&["new_string", "content", "new_source"])),
                "removed": lines(first(&["old_string"])),
            })
        }
        _ => return,
    };
    event["session"] = hook["session_id"].clone();
    let _ = append(root, event);
}

/// `peel show ROOT FILE[:LINE[-LINE]]`: highlight those lines in every page
/// of the session. A journal line does it: live.rs sends each new line to
/// the pages.
pub fn show(root: &Path, place: &str) -> std::io::Result<()> {
    let lines = |text: &str| {
        let (line, to) = text.split_once('-').unwrap_or((text, text));
        Some((line.parse::<u64>().ok()?, to.parse::<u64>().ok()?))
    };
    let (file, (line, to)) = place.rsplit_once(':').and_then(|(file, text)| Some((file, lines(text)?))).unwrap_or((place, (1, 1)));
    append(root, json!({ "kind": "show", "file": file.replace('\\', "/"), "line": line, "to": to.max(line) }))
}
