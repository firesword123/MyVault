mod document;
#[cfg(test)]
mod tests;

use self::document::{
    can_delete_note_permanently, can_discard_note, is_draft_folder, is_inside_system_folder,
    is_system_folder, is_trash_folder, load_note_document, normalize_folder_path,
    normalize_top_level_folder, rich_text_block, rich_text_html, sanitize_title,
    search_text_from_content, validate_note_document, validate_note_id, write_note_document,
    NoteBlock, NoteDocument, NOTE_FORMAT_VERSION,
};
use crate::core::{
    data_root_dir, drafts_dir, ensure_vault_layout, load_settings, logical_notes_folder, notes_dir,
    notes_folder_dir, now_ts, save_settings_file, trash_dir, AppSettings, DRAFTS_FOLDER,
    INBOX_FOLDER, TRASH_FOLDER,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;

const DEFAULT_NOTE_BODY: &str = "<h1>Welcome to MyVault</h1><p>Start writing here.</p>";
static NOTE_ID_SEED: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BootstrapPayload {
    vault_path: String,
    notes: Vec<NoteSummary>,
    folders: Vec<String>,
    unreadable_notes: Vec<String>,
    settings: AppSettings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspacePayload {
    notes: Vec<NoteSummary>,
    folders: Vec<String>,
    unreadable_notes: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteSummary {
    id: String,
    title: String,
    relative_path: String,
    folder_path: String,
    is_draft: bool,
    is_trashed: bool,
    updated_at: u64,
    search_text: String,
    original_folder_path: Option<String>,
    deleted_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteDetail {
    id: String,
    title: String,
    blocks: Vec<NoteBlock>,
    created_at: u64,
    updated_at: u64,
    relative_path: String,
    folder_path: String,
    is_draft: bool,
    is_trashed: bool,
    original_folder_path: Option<String>,
    deleted_at: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateNoteInput {
    title: Option<String>,
    folder_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveNoteInput {
    id: String,
    title: String,
    blocks: Vec<NoteBlock>,
    mode: String,
    target_folder: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateFolderInput {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenameFolderInput {
    from_path: String,
    to_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteFolderInput {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveNoteInput {
    id: String,
    folder_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotesStateInput {
    selected_note_id: Option<String>,
    current_folder: Option<String>,
    folder_order: Option<Vec<String>>,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn note_file_path_in_folder(app: &AppHandle, folder: &str, id: &str) -> Result<PathBuf, String> {
    validate_note_id(id)?;
    let normalized = normalize_folder_path(folder)?;
    Ok(notes_folder_dir(app, &normalized)?.join(format!("{id}.json")))
}

fn folder_path_from_note_path(app: &AppHandle, path: &Path) -> Result<String, String> {
    let notes_root = notes_dir(app)?;
    let parent = path
        .parent()
        .ok_or_else(|| "failed to resolve note parent directory".to_string())?;
    let relative = parent
        .strip_prefix(&notes_root)
        .map_err(|error| format!("failed to resolve folder path: {error}"))?;

    let folder = logical_notes_folder(relative);
    if folder.is_empty() {
        Ok(INBOX_FOLDER.to_string())
    } else {
        Ok(folder)
    }
}

/// Notes no longer have a drafts stage: new notes are created in the current
/// folder. Notes left in the legacy `_Drafts` directory move to the inbox once.
fn migrate_legacy_drafts(app: &AppHandle) -> Result<(), String> {
    let drafts = drafts_dir(app)?;
    if !drafts.is_dir() {
        return Ok(());
    }
    let inbox = notes_folder_dir(app, INBOX_FOLDER)?;
    fs::create_dir_all(&inbox).map_err(|error| format!("failed to create inbox: {error}"))?;
    for entry in fs::read_dir(&drafts).map_err(|error| format!("failed to read drafts: {error}"))? {
        let path = entry
            .map_err(|error| format!("failed to read draft entry: {error}"))?
            .path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        let target = inbox.join(name);
        if !target.exists() {
            fs::rename(&path, &target)
                .map_err(|error| format!("failed to migrate draft: {error}"))?;
        }
    }
    // Only an empty legacy directory is removed; anything unexpected stays visible.
    let _ = fs::remove_dir(&drafts);
    Ok(())
}

fn find_note_path_by_id(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    validate_note_id(id)?;
    let root = notes_dir(app)?;
    let mut stack = vec![root];

    while let Some(current) = stack.pop() {
        for entry in
            fs::read_dir(&current).map_err(|error| format!("failed to scan notes: {error}"))?
        {
            let entry = entry.map_err(|error| format!("failed to scan note entry: {error}"))?;
            let path = entry.path();

            if path.is_dir() {
                stack.push(path);
                continue;
            }

            if path.is_file()
                && path.extension().and_then(|extension| extension.to_str()) == Some("json")
                && path.file_stem().and_then(|stem| stem.to_str()) == Some(id)
            {
                return Ok(path);
            }
        }
    }

    Err("note not found".to_string())
}

fn note_id_exists(app: &AppHandle, id: &str) -> bool {
    find_note_path_by_id(app, id).is_ok()
}

fn next_note_id(app: &AppHandle) -> String {
    loop {
        let candidate_seed = now_millis().max(NOTE_ID_SEED.fetch_add(1, Ordering::Relaxed) + 1);
        let candidate = format!("note-{candidate_seed}");

        if !note_id_exists(app, &candidate) {
            NOTE_ID_SEED.store(candidate_seed, Ordering::Relaxed);
            return candidate;
        }
    }
}

fn relative_note_path(app: &AppHandle, path: &Path) -> Result<String, String> {
    Ok(path
        .strip_prefix(data_root_dir(app)?)
        .map_err(|error| format!("failed to resolve note relative path: {error}"))?
        .to_string_lossy()
        .replace('\\', "/"))
}

fn note_to_summary(
    app: &AppHandle,
    path: &Path,
    document: &NoteDocument,
) -> Result<NoteSummary, String> {
    let folder_path = folder_path_from_note_path(app, path)?;
    let relative_path = relative_note_path(app, path)?;
    Ok(NoteSummary {
        id: document.id.clone(),
        title: document.title.clone(),
        relative_path,
        folder_path: folder_path.clone(),
        is_draft: is_draft_folder(&folder_path),
        is_trashed: is_trash_folder(&folder_path),
        updated_at: document.updated_at,
        search_text: search_text_from_content(rich_text_html(document)),
        original_folder_path: document.original_folder_path.clone(),
        deleted_at: document.deleted_at,
    })
}

fn note_to_detail(
    app: &AppHandle,
    path: &Path,
    document: NoteDocument,
) -> Result<NoteDetail, String> {
    let folder_path = folder_path_from_note_path(app, path)?;
    let relative_path = relative_note_path(app, path)?;
    Ok(NoteDetail {
        id: document.id.clone(),
        title: document.title.clone(),
        blocks: document.blocks.clone(),
        created_at: document.created_at,
        updated_at: document.updated_at,
        relative_path,
        folder_path: folder_path.clone(),
        is_draft: is_draft_folder(&folder_path),
        is_trashed: is_trash_folder(&folder_path),
        original_folder_path: document.original_folder_path,
        deleted_at: document.deleted_at,
    })
}

fn collect_notes(app: &AppHandle) -> Result<Vec<NoteSummary>, String> {
    Ok(scan_notes(app)?.0)
}

fn collect_notes_or_seed(app: &AppHandle) -> Result<Vec<NoteSummary>, String> {
    let notes = collect_notes(app)?;
    if notes.is_empty() {
        seed_default_note(app)?;
        return collect_notes(app);
    }
    Ok(notes)
}

/// Lists notes, skipping files that cannot be read or parsed. Notes are plain
/// files users may edit or sync externally, so one bad file must not hide the
/// rest; the skipped paths (relative to the notes root) are reported instead.
fn scan_notes(app: &AppHandle) -> Result<(Vec<NoteSummary>, Vec<String>), String> {
    let notes = notes_dir(app)?;
    let mut directories = vec![notes.clone()];
    let mut items = Vec::new();
    let mut unreadable = Vec::new();

    while let Some(current_dir) = directories.pop() {
        let entries = fs::read_dir(&current_dir)
            .map_err(|error| format!("failed to read notes dir: {error}"))?;

        for entry in entries {
            let entry = entry.map_err(|error| format!("failed to read note entry: {error}"))?;
            let path = entry.path();

            if path.is_dir() {
                directories.push(path);
                continue;
            }

            if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }

            match load_note_document(&path) {
                Ok(document) => items.push(note_to_summary(app, &path, &document)?),
                Err(_) => unreadable.push(
                    path.strip_prefix(&notes)
                        .unwrap_or(&path)
                        .to_string_lossy()
                        .replace('\\', "/"),
                ),
            }
        }
    }

    items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    unreadable.sort();
    Ok((items, unreadable))
}

/// Notes use one level of folders. Deeper directories created outside MyVault
/// are not listed; their notes are shown under the top-level folder.
fn collect_folders(app: &AppHandle) -> Result<Vec<String>, String> {
    let root = notes_dir(app)?;
    let mut folders = Vec::new();

    for entry in
        fs::read_dir(&root).map_err(|error| format!("failed to read folders dir: {error}"))?
    {
        let entry = entry.map_err(|error| format!("failed to read folder entry: {error}"))?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let relative = path
            .strip_prefix(&root)
            .map_err(|error| format!("failed to resolve folder relative path: {error}"))?;

        let folder = logical_notes_folder(relative);
        if folder == TRASH_FOLDER || (!folder.is_empty() && !is_inside_system_folder(&folder)) {
            folders.push(folder);
        }
    }

    folders.sort_by(|left, right| {
        let rank = |value: &str| match value {
            DRAFTS_FOLDER => 0,
            INBOX_FOLDER => 1,
            TRASH_FOLDER => 3,
            _ => 2,
        };

        rank(left).cmp(&rank(right)).then_with(|| left.cmp(right))
    });
    folders.dedup();
    Ok(folders)
}

fn workspace_payload(app: &AppHandle) -> Result<WorkspacePayload, String> {
    let (notes, unreadable_notes) = scan_notes(app)?;
    Ok(WorkspacePayload {
        notes,
        folders: collect_folders(app)?,
        unreadable_notes,
    })
}

fn folder_contains_notes(app: &AppHandle, folder: &str) -> Result<bool, String> {
    let normalized = normalize_folder_path(folder)?;
    let target_dir = notes_folder_dir(app, &normalized)?;
    if !target_dir.exists() {
        return Ok(false);
    }

    let mut directories = vec![target_dir];
    while let Some(current_dir) = directories.pop() {
        let entries = fs::read_dir(&current_dir)
            .map_err(|error| format!("failed to scan folder: {error}"))?;

        for entry in entries {
            let entry = entry.map_err(|error| format!("failed to read folder entry: {error}"))?;
            let path = entry.path();

            if path.is_dir() {
                directories.push(path);
            } else if path.extension().and_then(|ext| ext.to_str()) == Some("json") {
                return Ok(true);
            }
        }
    }

    Ok(false)
}

fn seed_default_note(app: &AppHandle) -> Result<(), String> {
    // A vault holding only unreadable notes is not empty; do not seed over it.
    let (notes, unreadable) = scan_notes(app)?;
    if !notes.is_empty() || !unreadable.is_empty() {
        return Ok(());
    }
    if !notes_folder_dir(app, INBOX_FOLDER)?.is_dir() {
        return Ok(());
    }

    let ts = now_ts();
    let id = next_note_id(app);
    let note = NoteDocument {
        format_version: NOTE_FORMAT_VERSION,
        id: id.clone(),
        title: "Welcome".to_string(),
        blocks: vec![rich_text_block(&id, DEFAULT_NOTE_BODY.to_string())],
        created_at: ts,
        updated_at: ts,
        original_folder_path: None,
        deleted_at: None,
    };

    let path = note_file_path_in_folder(app, INBOX_FOLDER, &note.id)?;
    write_note_document(&path, &note).map_err(|error| format!("failed to seed note: {error}"))
}

#[tauri::command]
pub(crate) fn bootstrap_app(app: AppHandle) -> Result<BootstrapPayload, String> {
    ensure_vault_layout(&app)?;
    migrate_legacy_drafts(&app)?;
    seed_default_note(&app)?;

    let (notes, unreadable_notes) = scan_notes(&app)?;
    Ok(BootstrapPayload {
        vault_path: data_root_dir(&app)?.display().to_string(),
        notes,
        folders: collect_folders(&app)?,
        unreadable_notes,
        settings: load_settings(&app)?,
    })
}

#[tauri::command]
pub(crate) fn update_notes_state(
    app: AppHandle,
    input: NotesStateInput,
) -> Result<AppSettings, String> {
    ensure_vault_layout(&app)?;
    let mut settings = load_settings(&app)?;
    let state = &mut settings.notes_state;
    if let Some(value) = input.selected_note_id {
        state.selected_note_id = value;
    }
    if let Some(value) = input.current_folder {
        state.current_folder = value;
    }
    if let Some(value) = input.folder_order {
        state.folder_order = value;
    }
    save_settings_file(&app, &settings)
}

#[tauri::command]
pub(crate) fn list_notes(app: AppHandle) -> Result<Vec<NoteSummary>, String> {
    ensure_vault_layout(&app)?;
    collect_notes(&app)
}

#[tauri::command]
pub(crate) fn list_workspace(app: AppHandle) -> Result<WorkspacePayload, String> {
    ensure_vault_layout(&app)?;
    workspace_payload(&app)
}

#[tauri::command]
pub(crate) fn load_note(app: AppHandle, id: String) -> Result<NoteDetail, String> {
    let path = find_note_path_by_id(&app, &id)?;
    let document = load_note_document(&path)?;
    note_to_detail(&app, &path, document)
}

#[tauri::command]
pub(crate) fn create_note(app: AppHandle, input: CreateNoteInput) -> Result<NoteDetail, String> {
    ensure_vault_layout(&app)?;

    let ts = now_ts();
    let title = sanitize_title(input.title.as_deref().unwrap_or_default());
    let id = next_note_id(&app);
    let document = NoteDocument {
        format_version: NOTE_FORMAT_VERSION,
        id: id.clone(),
        title,
        blocks: vec![rich_text_block(&id, String::new())],
        created_at: ts,
        updated_at: ts,
        original_folder_path: None,
        deleted_at: None,
    };

    let folder = normalize_folder_path(input.folder_path.as_deref().unwrap_or(INBOX_FOLDER))?;
    if is_inside_system_folder(&folder) {
        return Err("target folder is not allowed".to_string());
    }
    if !notes_folder_dir(&app, &folder)?.is_dir() {
        return Err("target folder not found".to_string());
    }
    let path = note_file_path_in_folder(&app, &folder, &document.id)?;
    write_note_document(&path, &document)
        .map_err(|error| format!("failed to create note: {error}"))?;

    note_to_detail(&app, &path, document)
}

#[tauri::command]
pub(crate) fn create_folder(
    app: AppHandle,
    input: CreateFolderInput,
) -> Result<Vec<String>, String> {
    ensure_vault_layout(&app)?;
    let normalized = normalize_top_level_folder(&input.path)?;
    if is_inside_system_folder(&normalized) {
        return Err("cannot create inside system folder".to_string());
    }
    let path = notes_folder_dir(&app, &normalized)?;
    fs::create_dir_all(path).map_err(|error| format!("failed to create folder: {error}"))?;
    collect_folders(&app)
}

#[tauri::command]
pub(crate) fn rename_folder(
    app: AppHandle,
    input: RenameFolderInput,
) -> Result<Vec<String>, String> {
    ensure_vault_layout(&app)?;
    let from_path = normalize_folder_path(&input.from_path)?;
    let to_path = normalize_top_level_folder(&input.to_path)?;

    if is_system_folder(&from_path) || is_system_folder(&to_path) {
        return Err("system folders cannot be renamed".to_string());
    }
    if is_inside_system_folder(&to_path) {
        return Err("cannot create inside system folder".to_string());
    }

    let source = notes_folder_dir(&app, &from_path)?;
    let target = notes_folder_dir(&app, &to_path)?;

    if !source.exists() {
        return Err("folder not found".to_string());
    }
    if target.exists() {
        return Err("target folder already exists".to_string());
    }

    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to prepare target folder: {error}"))?;
    }

    fs::rename(source, target).map_err(|error| format!("failed to rename folder: {error}"))?;
    collect_folders(&app)
}

#[tauri::command]
pub(crate) fn delete_folder(
    app: AppHandle,
    input: DeleteFolderInput,
) -> Result<Vec<String>, String> {
    ensure_vault_layout(&app)?;
    let normalized = normalize_folder_path(&input.path)?;

    if is_system_folder(&normalized) {
        return Err("system folders cannot be deleted".to_string());
    }
    if folder_contains_notes(&app, &normalized)? {
        return Err("only empty folders can be deleted".to_string());
    }

    let target = notes_folder_dir(&app, &normalized)?;
    if !target.exists() {
        return Err("folder not found".to_string());
    }

    fs::remove_dir_all(target).map_err(|error| format!("failed to delete folder: {error}"))?;
    collect_folders(&app)
}

#[tauri::command]
pub(crate) fn save_note(app: AppHandle, input: SaveNoteInput) -> Result<NoteDetail, String> {
    let current_path = find_note_path_by_id(&app, &input.id)?;
    let mut document = load_note_document(&current_path)?;
    let current_folder = folder_path_from_note_path(&app, &current_path)?;

    document.title = sanitize_title(&input.title);
    document.blocks = input.blocks;
    validate_note_document(&document, &input.id)?;
    document.updated_at = now_ts();

    let next_folder = if input.mode == "commit" && is_draft_folder(&current_folder) {
        let target_folder = input
            .target_folder
            .as_deref()
            .ok_or_else(|| "target folder not found".to_string())?;
        let target_folder = normalize_folder_path(target_folder)?;
        if matches!(target_folder.as_str(), DRAFTS_FOLDER | TRASH_FOLDER) {
            return Err("target folder is not allowed".to_string());
        }
        if !notes_folder_dir(&app, &target_folder)?.is_dir() {
            return Err("target folder not found".to_string());
        }
        target_folder
    } else {
        current_folder
    };

    if is_trash_folder(&next_folder) {
        document.deleted_at = Some(document.deleted_at.unwrap_or_else(now_ts));
    } else {
        document.original_folder_path = None;
        document.deleted_at = None;
    }

    let next_path = note_file_path_in_folder(&app, &next_folder, &document.id)?;
    if let Some(parent) = next_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create note folder: {error}"))?;
    }

    write_note_document(&next_path, &document)
        .map_err(|error| format!("failed to save note: {error}"))?;

    if next_path != current_path && current_path.exists() {
        fs::remove_file(current_path)
            .map_err(|error| format!("failed to clean old note path: {error}"))?;
    }

    note_to_detail(&app, &next_path, document)
}

#[tauri::command]
pub(crate) fn trash_note(app: AppHandle, id: String) -> Result<Vec<NoteSummary>, String> {
    let path = find_note_path_by_id(&app, &id)?;
    let mut document = load_note_document(&path)?;
    let current_folder = folder_path_from_note_path(&app, &path)?;

    if is_trash_folder(&current_folder) {
        return collect_notes(&app);
    }

    document.original_folder_path = Some(current_folder);
    document.deleted_at = Some(now_ts());

    let target = note_file_path_in_folder(&app, TRASH_FOLDER, &id)?;
    write_note_document(&target, &document)
        .map_err(|error| format!("failed to move note to trash: {error}"))?;
    if target != path && path.exists() {
        fs::remove_file(path)
            .map_err(|error| format!("failed to remove original note: {error}"))?;
    }

    collect_notes(&app)
}

#[tauri::command]
pub(crate) fn restore_note(app: AppHandle, id: String) -> Result<NoteDetail, String> {
    let path = find_note_path_by_id(&app, &id)?;
    let mut document = load_note_document(&path)?;
    let current_folder = folder_path_from_note_path(&app, &path)?;

    if !is_trash_folder(&current_folder) {
        return note_to_detail(&app, &path, document);
    }

    let requested_folder = document.original_folder_path.clone();
    let target_folder = requested_folder
        .as_deref()
        .and_then(|folder| normalize_folder_path(folder).ok())
        .filter(|folder| !is_trash_folder(folder))
        .filter(|folder| notes_folder_dir(&app, folder).is_ok_and(|path| path.is_dir()))
        .or_else(|| {
            collect_folders(&app).ok()?.into_iter().find(|folder| {
                !matches!(folder.as_str(), DRAFTS_FOLDER | TRASH_FOLDER)
                    && notes_folder_dir(&app, folder).is_ok_and(|path| path.is_dir())
            })
        })
        .ok_or_else(|| "target folder not found".to_string())?;

    if let Some(parent) = note_file_path_in_folder(&app, &target_folder, &id)?.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to prepare restore folder: {error}"))?;
    }

    let target = note_file_path_in_folder(&app, &target_folder, &id)?;

    document.original_folder_path = None;
    document.deleted_at = None;

    write_note_document(&target, &document)
        .map_err(|error| format!("failed to restore note: {error}"))?;
    if target != path && path.exists() {
        fs::remove_file(path).map_err(|error| format!("failed to remove trashed note: {error}"))?;
    }

    note_to_detail(&app, &target, document)
}

#[tauri::command]
pub(crate) fn delete_note(app: AppHandle, id: String) -> Result<Vec<NoteSummary>, String> {
    let path = find_note_path_by_id(&app, &id)?;
    let current_folder = folder_path_from_note_path(&app, &path)?;

    if !can_delete_note_permanently(&current_folder) {
        return Err("note must be in trash before permanent deletion".to_string());
    }

    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("failed to delete note: {error}"))?;
    }

    collect_notes_or_seed(&app)
}

#[tauri::command]
pub(crate) fn discard_empty_note(app: AppHandle, id: String) -> Result<Vec<NoteSummary>, String> {
    let path = find_note_path_by_id(&app, &id)?;
    let current_folder = folder_path_from_note_path(&app, &path)?;
    let document = load_note_document(&path)?;

    if !can_discard_note(&current_folder, &document) {
        return Err("only empty notes can be discarded".to_string());
    }

    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("failed to discard note: {error}"))?;
    }

    collect_notes_or_seed(&app)
}

#[tauri::command]
pub(crate) fn move_note(app: AppHandle, input: MoveNoteInput) -> Result<NoteDetail, String> {
    ensure_vault_layout(&app)?;

    let target_folder = normalize_folder_path(&input.folder_path)?;
    if matches!(target_folder.as_str(), DRAFTS_FOLDER | TRASH_FOLDER) {
        return Err("target folder is not allowed".to_string());
    }

    let target_dir = notes_folder_dir(&app, &target_folder)?;
    if !target_dir.exists() {
        return Err("target folder not found".to_string());
    }

    let current_path = find_note_path_by_id(&app, &input.id)?;
    let mut document = load_note_document(&current_path)?;
    let current_folder = folder_path_from_note_path(&app, &current_path)?;

    if current_folder == target_folder {
        return note_to_detail(&app, &current_path, document);
    }

    document.original_folder_path = None;
    document.deleted_at = None;

    let target_path = note_file_path_in_folder(&app, &target_folder, &input.id)?;
    write_note_document(&target_path, &document)
        .map_err(|error| format!("failed to move note: {error}"))?;
    if target_path != current_path && current_path.exists() {
        fs::remove_file(current_path)
            .map_err(|error| format!("failed to remove previous note path: {error}"))?;
    }

    note_to_detail(&app, &target_path, document)
}

#[tauri::command]
pub(crate) fn empty_trash(app: AppHandle) -> Result<Vec<NoteSummary>, String> {
    let trash = trash_dir(&app)?;
    match fs::remove_dir_all(&trash) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(format!("failed to empty trash: {error}")),
    }

    fs::create_dir_all(&trash).map_err(|error| format!("failed to recreate trash: {error}"))?;
    collect_notes_or_seed(&app)
}
