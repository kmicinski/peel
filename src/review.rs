//! Claude's changes, held for review. While Claude is a passenger an Edit
//! or a Write is not made: the hook (journal.rs) keeps it here as a
//! proposal, a line of the journal, which the host's page draws in the
//! editor (web/review.js). There the person accepts or rejects it piece by
//! piece, each piece with Claude's reason beside it, and may first ask
//! about a piece: an excursion, answered by a copy of the conversation
//! that proposed it, which changes nothing.
//!
//!   {"kind":"propose","id":…,"file":…,"line":n,"old":…,"new":…,"above":[…],"below":[…],"session":…}
//!        from line n the file reads `old` and would read `new`: the lines the change
//!        touches and no more (but the one above, when it only adds or only takes out). `above` and `below`
//!        are the three lines either side, which the page finds the place again by
//!   {"kind":"why","id":…,"text":…}           Claude's reason for those lines (`peel why ROOT ID TEXT`)
//!   {"kind":"accept" | "reject","id":…,"piece":n,"file":…,"line":…,…}   the person's answer to
//!        one piece, the nth run of lines the proposal changes (the page writes these two)
//!   {"kind":"ask","id":…,"piece":n,"file":…,"line":…,"to":…,"diff":…,"text":…}   their question about a piece
//!   {"kind":"answer","id":…,"piece":n,"text":…}   Claude's answer to it
//!
//! A question is answered by `claude -p` started by the page with
//! PEEL_ABOUT=ID.PIECE in its environment: the hook then gives Claude the
//! piece, its reason and the question in place of what is on screen,
//! journals what it says as the answer, and refuses every change.

use crate::journal;
use serde_json::{Value, json};
use std::hash::{BuildHasher, Hasher};
use std::path::Path;

/// Every line of the journal.
fn events(root: &Path) -> Vec<Value> {
    let text = std::fs::read_to_string(root.join(journal::FILE)).unwrap_or_default();
    text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
}

/// Where `after` differs from `before`, as a proposal says it: the line it
/// starts on, from 1, what the lines from there read in each, and the
/// three lines either side. What the two share at either end is left out,
/// but for the line above where lines are only added or only taken out:
/// both texts then have a line, and "" is one empty line and never none.
fn changed(before: &str, after: &str) -> Value {
    let (a, b): (Vec<&str>, Vec<&str>) = (before.split('\n').collect(), after.split('\n').collect());
    let mut head = a.iter().zip(&b).take_while(|(a, b)| a == b).count();
    let mut tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    if head + tail == a.len() {
        // Lines added after a line that reads as their last does could as
        // well start a line higher. They are shown starting after a blank
        // line where they can be: a new definition from its first line, not
        // from its second with the next one's first line at its end.
        let apart = |head: usize| head == 0 || b[head - 1].trim().is_empty() || b[head].trim().is_empty();
        let mut up = 0;
        while up < head && !apart(head - up) && b[head - up - 1] == b[b.len() - tail - up - 1] {
            up += 1;
        }
        if apart(head - up) {
            (head, tail) = (head - up, tail + up);
        }
    }
    if head + tail == a.len().min(b.len()) {
        if head > 0 { head -= 1 } else { tail = tail.saturating_sub(1) }
    }
    let end = a.len() - tail;
    json!({ "line": head + 1, "old": a[head..end].join("\n"), "new": b[head..b.len() - tail].join("\n"), "above": a[head.saturating_sub(3)..head], "below": a[end..a.len().min(end + 3)] })
}

/// The change a tool call of Claude's would make to a file of the project,
/// kept as a proposal instead of made. Answers what Claude is told of it;
/// None where the call is no such change.
pub fn propose(root: &Path, hook: &Value) -> Option<String> {
    let tool = &hook["tool_input"];
    let path = Path::new(tool["file_path"].as_str()?);
    let file = path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    let before = std::fs::read_to_string(path).unwrap_or_default();
    let after = match (tool["content"].as_str(), tool["old_string"].as_str(), tool["new_string"].as_str()) {
        (Some(content), ..) => content.to_owned(),
        (_, Some(old), Some(_)) if !before.contains(old) => {
            return Some(format!("the text to replace is not in {file} as it is on disk. A change you proposed is not in the file until the person accepts it."));
        }
        (_, Some(old), Some(new)) if tool["replace_all"] == true => before.replace(old, new),
        (_, Some(old), Some(new)) => before.replacen(old, new, 1),
        _ => return None,
    };
    if after == before {
        return Some(format!("that would change nothing in {file}."));
    }
    let mut event = changed(&before, &after);
    // a name short enough for Claude to say back, from the standard library's hash seeds
    let id = format!("{:05x}", std::collections::hash_map::RandomState::new().build_hasher().finish() & 0xf_ffff);
    (event["kind"], event["id"], event["file"], event["session"]) = (json!("propose"), json!(id), json!(file), hook["session_id"].clone());
    journal::append(root, event).ok()?;
    Some(format!(
        "this change is not made: it is shown to the person in their editor as proposal {id}, to accept or reject piece by piece, and to ask you about. Now tell them why, for these lines in particular (what they do, and why this way and not another), in a sentence or two they will read beside the lines: run `{} {id} \"…\"`. Do not try the change again. The file stays as it is until they accept, so make any further change against the file as it is on disk, one small Edit for each idea.",
        journal::command(root, "why")
    ))
}

/// `peel why ROOT ID TEXT`: Claude's reason for the lines of proposal ID.
pub fn why(root: &Path, id: &str, text: &str) -> Result<(), String> {
    if !events(root).iter().any(|event| event["kind"] == "propose" && event["id"] == id) {
        return Err(format!("there is no proposal {id}"));
    }
    journal::append(root, json!({ "kind": "why", "id": id, "text": text })).map_err(|error| error.to_string())
}

/// The proposals of the conversation `session` that Claude has given no reason for.
pub fn unexplained(root: &Path, session: &Value) -> Vec<String> {
    let all = events(root);
    let explained = |id: &Value| all.iter().any(|event| event["kind"] == "why" && event["id"] == *id);
    let mine = all.iter().filter(|event| event["kind"] == "propose" && event["session"] == *session && !explained(&event["id"]));
    mine.filter_map(|event| event["id"].as_str().map(str::to_owned)).collect()
}

/// What the person has done with this conversation's proposals since it
/// was last prompted, for Claude to be told with the next prompt.
pub fn news(root: &Path, session: &Value) -> Option<String> {
    let all = events(root);
    let mine = |id: &Value| all.iter().any(|event| event["kind"] == "propose" && event["session"] == *session && event["id"] == *id);
    let since = all.iter().rposition(|event| event["kind"] == "prompt" && event["session"] == *session).map_or(0, |last| last + 1);
    let answered = all[since..].iter().filter(|event| (event["kind"] == "accept" || event["kind"] == "reject") && mine(&event["id"]));
    let said: Vec<String> = answered.map(|event| format!("{}ed your proposal {} at {}:{}", event["kind"].as_str().unwrap_or_default(), event["id"].as_str().unwrap_or_default(), event["file"].as_str().unwrap_or_default(), event["line"])).collect();
    (!said.is_empty()).then(|| format!("Peel: since your last turn the person {}. What they accepted is in the file now, and what they rejected is not.", said.join(", ")))
}

/// The question this run of Claude Code was started to answer: the last
/// asked of the piece PEEL_ABOUT names, with everything asked and answered
/// of that piece before it.
pub fn asked(root: &Path) -> Option<(Value, Vec<Value>)> {
    let about = std::env::var("PEEL_ABOUT").ok()?;
    let (id, piece) = about.split_once('.')?;
    let mut said: Vec<Value> = events(root).into_iter().filter(|event| event["id"] == id && (event["kind"] == "why" || event["piece"].to_string() == piece)).collect();
    let last = said.iter().rposition(|event| event["kind"] == "ask")?;
    said.truncate(last + 1);
    Some((said.pop()?, said))
}

/// What Claude is told in place of what is on screen, to answer `ask`: the
/// piece, its own reason for it, and what has been said of it so far.
pub fn excursion(ask: &Value, said: &[Value]) -> String {
    let text = |event: &Value| event["text"].as_str().unwrap_or_default().to_owned();
    let mut lines = vec![format!(
        "Peel: the person is reviewing a change you proposed to {} and has not put it in the file. Before they decide, they ask about this piece of it, at line {} (the lines marked - would go, those marked + would come in):\n```\n{}\n```",
        ask["file"].as_str().unwrap_or("a file"),
        ask["line"],
        ask["diff"].as_str().unwrap_or_default()
    )];
    for event in said {
        lines.push(match event["kind"].as_str() {
            Some("why") => format!("Your reason for the change was: {}", text(event)),
            Some("ask") => format!("They asked: {}", text(event)),
            Some("answer") => format!("You answered: {}", text(event)),
            _ => continue,
        });
    }
    lines.push(format!("They ask: {}", text(ask)));
    lines.push("Answer that in a few plain sentences about these lines in particular. They read it beside the code, as text: no headings, no lists. This is a side conversation: change nothing and propose nothing here.".to_owned());
    lines.join("\n")
}
