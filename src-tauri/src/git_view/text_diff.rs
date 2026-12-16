use std::{
    ops::Range,
    time::{Duration, Instant},
};

use serde::Serialize;
use similar::{ChangeTag, DiffTag, TextDiff};

use super::{file::FileContent, query, Result};

#[derive(Serialize)]
#[serde(untagged)]
pub enum TextComparison {
    Changes { blocks: Vec<Block>, groups: usize },
    Error { error: &'static str },
}

#[derive(Serialize)]
pub struct Block {
    group: Option<usize>,
    rows: Vec<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ranges: Option<Ranges>,
}

#[derive(Serialize)]
struct Row {
    left: Option<Line>,
    right: Option<Line>,
}

#[derive(Serialize)]
struct Line {
    number: usize,
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    fragments: Vec<Fragment>,
}

#[derive(Serialize)]
struct Fragment {
    text: String,
    changed: bool,
}

#[derive(Serialize)]
struct Ranges {
    left: LineRange,
    right: LineRange,
}

#[derive(Serialize)]
struct LineRange {
    start: usize,
    length: usize,
}

impl From<Range<usize>> for LineRange {
    fn from(range: Range<usize>) -> Self {
        Self {
            start: range.start,
            length: range.len(),
        }
    }
}

fn line(lines: &[&str], index: usize) -> Line {
    Line {
        number: index + 1,
        text: lines[index]
            .strip_suffix('\n')
            .unwrap_or(lines[index])
            .to_owned(),
        fragments: Vec::new(),
    }
}

fn trim_whitespace(value: &str) -> &str {
    // Match the whitespace mode used by the shared comparison.
    value.trim_matches(|ch: char| ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{85}'))
}

fn highlight_pair(left: &mut Line, right: &mut Line, deadline: Instant) {
    let now = Instant::now();
    if now >= deadline || left.text.len().max(right.text.len()) > 8192 {
        left.fragments.push(Fragment {
            text: left.text.clone(),
            changed: true,
        });
        right.fragments.push(Fragment {
            text: right.text.clone(),
            changed: true,
        });
        return;
    }
    let diff = TextDiff::configure()
        .deadline(deadline.min(now + Duration::from_millis(12)))
        .diff_chars(left.text.as_str(), right.text.as_str());
    for part in diff.iter_all_changes() {
        let changed = part.tag() != ChangeTag::Equal;
        for fragments in [
            (part.tag() != ChangeTag::Insert).then_some(&mut left.fragments),
            (part.tag() != ChangeTag::Delete).then_some(&mut right.fragments),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(last) = fragments.last_mut().filter(|last| last.changed == changed) {
                last.text.push_str(part.value());
            } else {
                fragments.push(Fragment {
                    text: part.value().to_owned(),
                    changed,
                });
            }
        }
    }
}

fn compare(left: &str, right: &str, whitespace: bool) -> TextComparison {
    if left
        .encode_utf16()
        .count()
        .max(right.encode_utf16().count())
        > 2 * 1024 * 1024
    {
        return TextComparison::Error {
            error: "Choose files under 2 MiB.",
        };
    }
    let left = left.replace("\r\n", "\n").replace('\r', "\n");
    let right = right.replace("\r\n", "\n").replace('\r', "\n");
    let old = left.split_inclusive('\n').collect::<Vec<_>>();
    let new = right.split_inclusive('\n').collect::<Vec<_>>();
    if old.len() + usize::from(left.ends_with('\n')) > 20_000
        || new.len() + usize::from(right.ends_with('\n')) > 20_000
    {
        return TextComparison::Error {
            error: "Choose files shorter than 20,000 lines.",
        };
    }
    let old_trimmed;
    let new_trimmed;
    let (old_tokens, new_tokens) = if whitespace {
        (&old, &new)
    } else {
        old_trimmed = old.iter().map(|line| trim_whitespace(line)).collect();
        new_trimmed = new.iter().map(|line| trim_whitespace(line)).collect();
        (&old_trimmed, &new_trimmed)
    };
    let deadline = Instant::now() + Duration::from_millis(1500);
    let diff = TextDiff::configure()
        .deadline(deadline)
        .diff_slices(old_tokens, new_tokens);
    let edit_count: usize = diff
        .ops()
        .iter()
        .filter(|op| op.tag() != DiffTag::Equal)
        .map(|op| op.old_range().len() + op.new_range().len())
        .sum();
    if Instant::now() >= deadline || edit_count > 10_000 {
        return TextComparison::Error {
            error: "These files contain too many differences to compare.",
        };
    }

    let deadline = Instant::now() + Duration::from_millis(300);
    let mut groups = 0;
    let mut blocks = Vec::new();
    for ops in diff
        .ops()
        .chunk_by(|left, right| left.tag() != DiffTag::Equal && right.tag() != DiffTag::Equal)
    {
        let first = &ops[0];
        let last = &ops[ops.len() - 1];
        let left = first.old_range().start..last.old_range().end;
        let right = first.new_range().start..last.new_range().end;
        let group = (first.tag() != DiffTag::Equal).then(|| {
            groups += 1;
            groups
        });
        let count = left.len().max(right.len());
        let mut rows = Vec::with_capacity(count);
        for index in 0..count {
            let mut row = Row {
                left: (index < left.len()).then(|| line(&old, left.start + index)),
                right: (index < right.len()).then(|| line(&new, right.start + index)),
            };
            if let (Some(_), Some(left), Some(right)) = (group, &mut row.left, &mut row.right) {
                highlight_pair(left, right, deadline);
            }
            rows.push(row);
        }
        blocks.push(Block {
            group,
            rows,
            ranges: group.map(|_| Ranges {
                left: left.into(),
                right: right.into(),
            }),
        });
    }
    TextComparison::Changes { blocks, groups }
}

pub(super) fn compare_versions(left: &FileContent, right: &FileContent) -> Option<TextComparison> {
    fn text(content: &FileContent) -> Option<&str> {
        match content {
            FileContent::Available { text } => Some(text),
            FileContent::Missing => Some(""),
            FileContent::Binary | FileContent::Oversized => None,
        }
    }
    let (left, right) = (text(left)?, text(right)?);
    // The comparison worker pages large inputs without sending the full row tree over IPC.
    if [left, right].iter().any(|s| {
        s.len() > super::PATCH_LIMIT as usize || s.lines().nth(super::PATCH_LINES).is_some()
    }) {
        return None;
    }
    Some(compare(left, right, false))
}

#[tauri::command]
pub async fn git_compare_text(
    left: String,
    right: String,
    whitespace: bool,
) -> Result<TextComparison> {
    query(move || Ok(compare(&left, &right, whitespace))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_both_line_ranges_and_original_whitespace() {
        let TextComparison::Changes { blocks, groups } = compare(
            "same\r\n  value\r\nbefore\r\n",
            "same\nvalue\nafter\nadded\n",
            false,
        ) else {
            panic!("The versions should be comparable")
        };
        assert_eq!(groups, 1);
        assert_eq!(blocks[0].rows[1].left.as_ref().unwrap().text, "  value");
        assert_eq!(blocks[0].rows[1].right.as_ref().unwrap().text, "value");
        let change = &blocks[1];
        let ranges = change.ranges.as_ref().unwrap();
        assert_eq!((ranges.left.start, ranges.left.length), (2, 1));
        assert_eq!((ranges.right.start, ranges.right.length), (2, 2));
        assert_eq!(change.rows[0].left.as_ref().unwrap().number, 3);
        assert!(change.rows[1].left.is_none());
    }

    #[test]
    fn compares_whitespace_and_trailing_newlines_when_requested() {
        let TextComparison::Changes { blocks, groups } = compare("  a\n", "a", true) else {
            panic!("The versions should be comparable")
        };
        assert_eq!(groups, 1);
        assert_eq!(
            blocks[0].rows[0].left.as_ref().unwrap().fragments[0].text,
            "  "
        );
        assert!(matches!(
            compare("  a\n", "a", false),
            TextComparison::Changes { groups: 0, .. }
        ));
    }
}
