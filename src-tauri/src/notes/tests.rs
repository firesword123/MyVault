use super::document::{
    can_delete_note_permanently, can_discard_note, is_inside_system_folder, is_system_folder,
    load_note_document, normalize_folder_path, normalize_top_level_folder, rich_text_block,
    search_text_from_content, serialize_note, validate_note_document, write_note_document,
    NoteDocument, NOTE_FORMAT_VERSION,
};
use crate::core::{read_utf8_file, write_utf8_file, DRAFTS_FOLDER, INBOX_FOLDER, TRASH_FOLDER};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

fn temp_dir_path(label: &str) -> PathBuf {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::from_secs(0))
        .as_nanos();
    std::env::temp_dir().join(format!("myvault-{label}-{unique}"))
}

#[test]
fn inbox_is_a_user_managed_compatibility_folder() {
    assert!(!is_system_folder(INBOX_FOLDER));
    assert!(!is_inside_system_folder(INBOX_FOLDER));
    assert!(is_system_folder(DRAFTS_FOLDER));
    assert!(is_system_folder(TRASH_FOLDER));
}

#[test]
fn utf8_file_roundtrip_is_explicit() {
    let dir = temp_dir_path("utf8");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("note.json");

    write_utf8_file(&path, "你好\nhello").unwrap();
    let content = read_utf8_file(&path).unwrap();

    assert_eq!(content, "你好\nhello");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn json_roundtrip_keeps_blocks_and_trash_metadata() {
    let document = NoteDocument {
        format_version: NOTE_FORMAT_VERSION,
        id: "note-1".to_string(),
        title: "Roundtrip".to_string(),
        blocks: vec![rich_text_block("note-1", "<p>body</p>".to_string())],
        created_at: 10,
        updated_at: 20,
        original_folder_path: Some("projects/demo".to_string()),
        deleted_at: Some(30),
    };

    let raw = serialize_note(&document).unwrap();
    let parsed: NoteDocument = serde_json::from_str(&raw).unwrap();
    validate_note_document(&parsed, "note-1").unwrap();

    assert_eq!(parsed.title, document.title);
    assert_eq!(parsed.blocks, document.blocks);
    assert_eq!(parsed.original_folder_path, document.original_folder_path);
    assert_eq!(parsed.deleted_at, document.deleted_at);
}

#[test]
fn plain_text_keeps_blocks_and_decodes_entities() {
    let html = "<h1>Title</h1><p>a&nbsp;<strong>b</strong> &amp; c</p><div>next<br>line</div>";
    assert_eq!(search_text_from_content(html), "Title a b & c next line");
    assert_eq!(search_text_from_content("<p><br></p>"), "");
    assert_eq!(
        search_text_from_content("<table><tr><th>角色</th><th>特性</th></tr><tr><td>工程师</td><td><code>engineer</code></td></tr></table>"),
        "角色 特性 工程师 engineer"
    );
}

#[test]
fn top_level_folder_rejects_nesting() {
    assert_eq!(normalize_top_level_folder("读书").unwrap(), "读书");
    assert_eq!(normalize_top_level_folder("/Projects/").unwrap(), "Projects");
    assert!(normalize_top_level_folder("work/weekly").is_err());
    assert!(normalize_top_level_folder("work\\weekly").is_err());
}

#[test]
fn normalize_folder_path_rejects_invalid_segments() {
    assert_eq!(
        normalize_folder_path("projects/demo").unwrap(),
        "projects/demo"
    );
    assert!(normalize_folder_path("../escape").is_err());
    assert!(normalize_folder_path("a//b").is_err());
    assert!(normalize_folder_path("./drafts").is_err());
}

#[test]
fn permanent_delete_requires_trash_folder() {
    assert!(can_delete_note_permanently(TRASH_FOLDER));
    assert!(!can_delete_note_permanently(INBOX_FOLDER));
    assert!(!can_delete_note_permanently(DRAFTS_FOLDER));
    assert!(!can_delete_note_permanently("projects/demo"));
}

#[test]
fn discard_requires_empty_body_outside_legacy_drafts() {
    let doc = |html: &str| NoteDocument {
        format_version: NOTE_FORMAT_VERSION,
        id: "note-1".to_string(),
        title: "t".to_string(),
        blocks: vec![rich_text_block("note-1", html.to_string())],
        created_at: 0,
        updated_at: 0,
        original_folder_path: None,
        deleted_at: None,
    };
    assert!(can_discard_note(INBOX_FOLDER, &doc("")));
    assert!(can_discard_note("projects/demo", &doc("<p><br></p>")));
    assert!(!can_discard_note("projects/demo", &doc("<p>hello</p>")));
    assert!(can_discard_note(DRAFTS_FOLDER, &doc("<p>hello</p>")));
}

#[test]
fn file_system_smoke_flow_trash_restore_move_and_delete_empty_folder_tree() {
    let dir = temp_dir_path("flow");
    let notes_root = dir.join("notes");
    let inbox = notes_root.join(INBOX_FOLDER);
    let trash = notes_root.join(TRASH_FOLDER);
    let project = notes_root.join("projects").join("alpha");
    let empty_branch = notes_root.join("archive").join("2026");

    fs::create_dir_all(&inbox).unwrap();
    fs::create_dir_all(&trash).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&empty_branch).unwrap();

    let original = inbox.join("note-1.json");
    let mut document = NoteDocument {
        format_version: NOTE_FORMAT_VERSION,
        id: "note-1".to_string(),
        title: "Smoke".to_string(),
        blocks: vec![rich_text_block("note-1", "body".to_string())],
        created_at: 1,
        updated_at: 2,
        original_folder_path: None,
        deleted_at: None,
    };

    write_note_document(&original, &document).unwrap();
    assert!(original.exists());

    document.original_folder_path = Some(INBOX_FOLDER.to_string());
    document.deleted_at = Some(3);
    let trashed = trash.join("note-1.json");
    write_note_document(&trashed, &document).unwrap();
    fs::remove_file(&original).unwrap();
    assert!(trashed.exists());
    assert!(!original.exists());

    let mut restored = load_note_document(&trashed).unwrap();
    restored.original_folder_path = None;
    restored.deleted_at = None;
    let moved = project.join("note-1.json");
    write_note_document(&moved, &restored).unwrap();
    fs::remove_file(&trashed).unwrap();

    assert!(moved.exists());
    assert!(!trashed.exists());
    let loaded = load_note_document(&moved).unwrap();
    assert_eq!(loaded.title, "Smoke");
    assert_eq!(loaded.original_folder_path, None);
    assert_eq!(loaded.deleted_at, None);

    fs::remove_dir_all(notes_root.join("archive")).unwrap();
    assert!(!notes_root.join("archive").exists());

    fs::remove_dir_all(dir).unwrap();
}
