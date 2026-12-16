//! The journal: who drove, and what Claude was asked and did. One JSON
//! object per line in ROOT/.peel/ai-usage.jsonl, appended to and never
//! rewritten.
//!
//!   {"kind":"drive","who":…,"t":…}                          the wheel changed hands (live.rs)
//!   {"kind":"prompt","text":…,"session":…,"t":…}            a prompt to Claude Code
//!   {"kind":"edit","tool":…,"file":…,"added":n,"removed":n,…}  a file Claude changed
//!   {"kind":"bash","command":…,…}                           a command Claude ran
//!   {"kind":"paste","file":…,"lines":n,"chars":n,"t":…}     text pasted in from outside
//!   {"kind":"show","file":…,"line":n,"t":…}                 Claude pointed at a place (`peel show`)
//!   {"kind":"ai","on":bool,"t":…}                           AI assistance switched on or off
//!
//! The Claude lines come from Claude Code's hooks (`peel hook ROOT SESSION`,
//! which the Claude button installs). The same hook is what ties Claude to
//! the editor. It tells Claude what the person is looking at with each
//! prompt, and how to point at code. It refuses Claude's changes to files
//! unless Claude holds the wheel, and everything while the project's
//! peel.json says "ai": false. The file SESSION (kept by live.rs, outside
//! the project) says who drives, what is on screen and what last ran.

use serde_json::{Value, json};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const FILE: &str = ".peel/ai-usage.jsonl";
/// Claude's name as a driver.
pub const CLAUDE: &str = "Claude";

/// Append `event`, stamped with the local time.
pub fn append(root: &Path, mut event: Value) -> std::io::Result<()> {
    event["t"] = json!(chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false));
    let path = root.join(FILE);
    std::fs::create_dir_all(path.parent().unwrap())?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(format!("{event}\n").as_bytes())
}

/// The settings that make Claude Code report to `peel hook ROOT SESSION`.
pub fn claude_settings(root: &Path, session: &Path) -> Value {
    let hook = json!([{ "type": "command", "command": format!("{} hook {} {}", quoted(&exe()), quoted(root), quoted(session)), "timeout": 10 }]);
    json!({ "hooks": {
        "SessionStart": [{ "hooks": hook }],
        "UserPromptSubmit": [{ "hooks": hook }],
        "PreToolUse": [{ "matcher": "Edit|Write|NotebookEdit", "hooks": hook }],
        "PostToolUse": [{ "matcher": "Edit|Write|NotebookEdit|Bash", "hooks": hook }],
    } })
}

fn exe() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| "peel".into())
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

/// What Claude is told with each prompt: what the person has on screen, and what last ran.
fn context(session: &Value) -> String {
    let mut lines = Vec::new();
    if let Some(file) = session["view"]["file"].as_str() {
        let line = |i: usize| session["view"]["selection"][i].as_u64().unwrap_or(1);
        let place = if (line(0), line(1)) == (line(2), line(3)) { format!("the cursor on line {}", line(0)) } else { format!("lines {}-{} selected", line(0), line(2)) };
        lines.push(format!("Peel: the person has {file} open, with {place}."));
    }
    if let Some(command) = session["ran"]["command"].as_str() {
        lines.push(format!("Peel: the last thing they ran was `{command}`, which exited {}.", session["ran"]["code"]));
    }
    lines.join("\n")
}

/// `peel hook ROOT SESSION`: Claude Code's hook. It journals the event on
/// stdin and refuses (exit 2, the reason on stderr) what the header says it
/// refuses. What it prints, Claude reads: on purpose at the start of a
/// session and with each prompt, and never otherwise. It never fails.
pub fn hook(root: &Path, session: &Path) {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let Ok(hook) = serde_json::from_str::<Value>(&input) else { return };
    let session: Value = std::fs::read_to_string(session).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let refuse = |reason: &str| -> ! {
        eprintln!("Peel: {reason}");
        std::process::exit(2)
    };
    let tool = &hook["tool_input"];
    let first = |keys: &[&str]| keys.iter().find_map(|key| tool[*key].as_str()).unwrap_or("");
    let lines = |text: &str| text.lines().count();
    let mut event = match (hook["hook_event_name"].as_str(), hook["tool_name"].as_str()) {
        (Some("SessionStart"), _) => {
            println!(
                "You are running inside Peel, the editor of this course, in a terminal beside the person's code. Each prompt comes with what they have on screen. They hold the wheel: you cannot change files until they press \"Let Claude drive\" in Peel, so until then explain and suggest. To show them a place in the code, run `{} show {} FILE:LINE` with FILE relative to the project; their editor goes there.",
                quoted(&exe()),
                quoted(root)
            );
            return;
        }
        (Some("PreToolUse" | "UserPromptSubmit"), _) if ai_off(root) => refuse("AI assistance is switched off for this project (the AI switch in Peel's status bar; \"ai\" in peel.json)."),
        (Some("PreToolUse"), _) => {
            if session["driver"].as_str().is_some_and(|driver| driver != CLAUDE) {
                refuse("Claude is not driving, so it cannot change files. Explain or suggest instead; to make the change yourself, ask the person to press \"Let Claude drive\" in Peel, then try again.");
            }
            return;
        }
        (Some("UserPromptSubmit"), _) => {
            println!("{}", context(&session));
            json!({ "kind": "prompt", "text": hook["prompt"] })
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

/// `peel show ROOT FILE[:LINE]`: point every page of the session at a place.
/// A journal line does it: live.rs sends each new line to the pages.
pub fn show(root: &Path, place: &str) -> std::io::Result<()> {
    let (file, line) = place.rsplit_once(':').and_then(|(file, line)| Some((file, line.parse::<u64>().ok()?))).unwrap_or((place, 1));
    append(root, json!({ "kind": "show", "file": file.replace('\\', "/"), "line": line }))
}
