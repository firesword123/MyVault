use crate::core::{read_utf8_file, write_utf8_file, DRAFTS_FOLDER, INBOX_FOLDER, TRASH_FOLDER};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(super) const NOTE_FORMAT_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum NoteBlock {
    RichText { id: String, html: String },
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct NoteDocument {
    pub(super) format_version: u32,
    pub(super) id: String,
    pub(super) title: String,
    pub(super) blocks: Vec<NoteBlock>,
    pub(super) created_at: u64,
    pub(super) updated_at: u64,
    pub(super) original_folder_path: Option<String>,
    pub(super) deleted_at: Option<u64>,
}

pub(super) fn sanitize_title(raw: &str) -> String {
    raw.trim().replace(['\r', '\n'], " ")
}

pub(super) fn validate_note_id(id: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');

    if valid {
        Ok(())
    } else {
        Err("invalid note id".to_string())
    }
}

pub(super) fn normalize_folder_path(folder: &str) -> Result<String, String> {
    let trimmed = folder.trim().trim_matches('/').replace('\\', "/");
    if trimmed.is_empty() {
        return Ok(INBOX_FOLDER.to_string());
    }

    let candidate = Path::new(&trimmed);
    let valid = trimmed
        .split('/')
        .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
        && !candidate.is_absolute()
        && candidate
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)));

    if valid {
        Ok(trimmed)
    } else {
        Err("invalid folder path".to_string())
    }
}

pub(super) fn normalize_top_level_folder(folder: &str) -> Result<String, String> {
    let normalized = normalize_folder_path(folder)?;
    if normalized.contains('/') {
        return Err("invalid folder path".to_string());
    }
    Ok(normalized)
}

pub(super) fn is_system_folder(folder: &str) -> bool {
    matches!(folder, DRAFTS_FOLDER | TRASH_FOLDER)
}

pub(super) fn is_inside_system_folder(folder: &str) -> bool {
    [DRAFTS_FOLDER, TRASH_FOLDER]
        .iter()
        .any(|system| folder == *system || folder.starts_with(&format!("{system}/")))
}

pub(super) fn is_draft_folder(folder: &str) -> bool {
    folder == DRAFTS_FOLDER
}

pub(super) fn is_trash_folder(folder: &str) -> bool {
    folder == TRASH_FOLDER
}

pub(super) fn can_delete_note_permanently(folder: &str) -> bool {
    is_trash_folder(folder)
}

pub(super) fn can_discard_note(folder: &str, document: &NoteDocument) -> bool {
    is_draft_folder(folder) || extract_plain_text(rich_text_html(document)).trim().is_empty()
}

pub(super) fn rich_text_block(note_id: &str, html: String) -> NoteBlock {
    NoteBlock::RichText {
        id: format!("block-{note_id}"),
        html,
    }
}

pub(super) fn rich_text_html(document: &NoteDocument) -> &str {
    match &document.blocks[0] {
        NoteBlock::RichText { html, .. } => html,
    }
}

pub(super) fn validate_note_document(document: &NoteDocument, file_id: &str) -> Result<(), String> {
    if document.format_version != NOTE_FORMAT_VERSION {
        return Err(format!(
            "unsupported note format version {}; expected {NOTE_FORMAT_VERSION}",
            document.format_version
        ));
    }
    if document.id != file_id {
        return Err("note id does not match its file name".to_string());
    }
    if document.blocks.len() != 1 {
        return Err("note must contain exactly one rich-text block".to_string());
    }
    let NoteBlock::RichText { id, .. } = &document.blocks[0];
    validate_note_id(id).map_err(|_| "invalid note block id".to_string())
}

pub(super) fn serialize_note(document: &NoteDocument) -> Result<String, String> {
    serde_json::to_string_pretty(document)
        .map_err(|error| format!("failed to serialize note: {error}"))
}

pub(super) fn write_note_document(path: &Path, document: &NoteDocument) -> Result<(), String> {
    let raw = serialize_note(document)?;
    write_utf8_file(path, &raw)
}

pub(super) fn load_note_document(path: &Path) -> Result<NoteDocument, String> {
    let raw = read_utf8_file(path).map_err(|error| format!("failed to read note: {error}"))?;
    let id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| "failed to resolve note file id".to_string())?
        .to_string();
    let document: NoteDocument = serde_json::from_str(&raw)
        .map_err(|error| format!("failed to parse note JSON: {error}"))?;
    validate_note_document(&document, &id)?;
    Ok(document)
}

const BLOCK_TAGS: &[&str] = &[
    "p", "div", "br", "li", "ul", "ol", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6",
    "hr", "tr", "td", "th",
];

/// Strips tags, keeps block boundaries as line breaks and decodes the entities
/// the editor produces.
pub(super) fn extract_plain_text(content: &str) -> String {
    let mut output = String::with_capacity(content.len());
    let mut tag: Option<String> = None;

    for ch in content.chars() {
        match (&mut tag, ch) {
            (None, '<') => tag = Some(String::new()),
            (Some(raw), '>') => {
                let name: String = raw
                    .trim_start_matches('/')
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric())
                    .collect::<String>()
                    .to_ascii_lowercase();
                if BLOCK_TAGS.contains(&name.as_str()) {
                    output.push('\n');
                }
                tag = None;
            }
            (Some(raw), _) => raw.push(ch),
            (None, _) => output.push(ch),
        }
    }

    output
        .replace("&nbsp;", " ")
        .replace('\u{a0}', " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// Whole-note text used by the notes search, whitespace collapsed.
pub(super) fn search_text_from_content(content: &str) -> String {
    extract_plain_text(content)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
