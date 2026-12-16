//! Attendance: who came to class, what they answered, and what earned a
//! bonus. One JSON object per line in ROOT/.peel/attendance.jsonl, appended
//! to and never rewritten, like the journal. It is the host's: a guest
//! reads no dotfile (server.rs guard), and Submit leaves `.peel` out of
//! all but the journal.
//!
//!   {"kind":"class","on":bool,"t":…}                          the host opened the session, or closed it: class began, or ended
//!   {"kind":"fork","fork":F,"file":…,"peel":N,"t":…}          the host forked: a question was asked, the session's Nth
//!   {"kind":"here","id":I,"t":…}                              a guest came in with their four-digit ID, or corrected it
//!   {"kind":"answer","id":I,"fork":F,"file":…,"t":…}          they submitted a proposal in the fork F, the first time
//!   {"kind":"bonus","id":I,"fork":F,"file":…,"on":bool,"text":…,"t":…}   the host marked it, or unmarked it
//!
//! F is the time the fork began, which tells one fork from the next. An ID
//! is what a guest typed at the door: four digits the instructor can match
//! to a student and nobody else can. It is taken on trust, as a sign-in
//! sheet is. The only words of a guest's kept here are a proposal the host
//! chose to mark.
//!
//! The class list, when there is one, is ROOT/.peel/roster: an ID at the
//! start of each line, and after it whatever the instructor likes. Then
//! only those IDs come in. With no list, or none in it, any four digits do.

use crate::journal;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub const FILE: &str = ".peel/attendance.jsonl";
pub const ROSTER: &str = ".peel/roster";

fn is_id(word: &str) -> bool {
    word.len() == 4 && word.bytes().all(|digit| digit.is_ascii_digit())
}

/// The IDs on the class list: none when there is no list.
pub fn roster(root: &Path) -> BTreeSet<String> {
    let list = std::fs::read_to_string(root.join(ROSTER)).unwrap_or_default();
    list.lines().filter_map(|line| line.split_whitespace().next()).filter(|word| is_id(word)).map(str::to_owned).collect()
}

/// Whether `id` may come in: four digits, and on the class list when
/// there is one. Else what to tell whoever gave it.
pub fn enrolled(root: &Path, id: &str) -> Result<(), &'static str> {
    if !is_id(id) {
        return Err("An ID is four digits.");
    }
    let roster = roster(root);
    if roster.is_empty() || roster.contains(id) { Ok(()) } else { Err("That ID is not on the class list.") }
}

pub fn note(root: &Path, event: Value) {
    let _ = journal::record(root, FILE, event);
}

/// The record summed up, a row for each ID on each day it was here:
/// how many forks there were that day, how many it answered, and how many
/// of its answers hold a bonus.
pub fn csv(root: &Path) -> String {
    let text = std::fs::read_to_string(root.join(FILE)).unwrap_or_default();
    let mut forks: BTreeMap<String, BTreeSet<String>> = BTreeMap::new(); // day -> the forks held
    let mut rows: BTreeMap<(String, String), (BTreeSet<String>, BTreeMap<String, bool>)> = BTreeMap::new(); // (day, id) -> forks answered, fork -> bonus
    for event in text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()) {
        let word = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
        let day: String = word("t").chars().take(10).collect();
        let row = (day.clone(), word("id"));
        match event["kind"].as_str() {
            Some("fork") => { forks.entry(day).or_default().insert(word("fork")); }
            Some("here") => { rows.entry(row).or_default(); }
            Some("answer") => { rows.entry(row).or_default().0.insert(word("fork")); }
            Some("bonus") => { rows.entry(row).or_default().1.insert(word("fork"), event["on"] == true); }
            _ => {}
        }
    }
    let mut csv = "date,id,forks,answered,bonus\n".to_owned();
    for ((day, id), (answered, bonus)) in rows {
        let held = forks.get(&day).map_or(0, BTreeSet::len);
        // an ID is digits, or in a session with names a name: quoted, its quotes
        // doubled, and kept from reading as a formula where a spreadsheet opens it
        let id = if id.starts_with(['=', '+', '-', '@']) { format!("'{id}") } else { id };
        csv += &format!("{day},\"{}\",{held},{},{}\n", id.replace('"', "\"\""), answered.len(), bonus.values().filter(|on| **on).count());
    }
    csv
}
