mod files;
mod migration;
#[cfg(test)]
mod tests;
mod types;

use self::files::{
    asmr_file_kind, asmr_work_dir, extract_rj_id_from_path, file_kind_rank,
    find_default_asmr_folder, find_first_image_file, frontend_absolute_path, hydrate_work,
    indexed_work_files_dir, is_subtitle_extension, is_supported_image_file, normalize_rj_id,
    relative_data_path, relative_data_path_at, rollback_staged_transfer, scan_asmr_import_source,
    should_hide_work_file, stage_import_source, stored_path, stored_path_at, subtitle_for_audio,
    validate_import_source, validate_relative_path, AsmrImportMode, StagedTransfer,
};
use self::migration::{
    is_legacy_cover_name, migrate_legacy_cover_storage, run_0_1_10_path_repair,
    write_0_1_10_repair_report, write_cover_storage_migration_report,
};
pub(crate) use self::types::*;

use crate::core::{
    asmr_dir, asmr_index_path, atomic_write_utf8_file, data_root_dir, ensure_asmr_layout, now_ts,
    read_utf8_file,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

// WebView commands run off the UI thread. Keep index read/modify/write ordered.
static COMMAND_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn default_asmr_index() -> AsmrIndex {
    AsmrIndex {
        version: crate::storage::DATA_SCHEMA_VERSION,
        works: Vec::new(),
        dictionaries: AsmrDictionaries::default(),
    }
}

fn discover_moved_asmr_works_at(
    data_root: &Path,
) -> Result<BTreeMap<String, (PathBuf, AsmrWork)>, String> {
    let root = data_root.join("DL_ASMR");
    let mut discovered = BTreeMap::new();
    let mut pending = vec![root];
    while let Some(directory) = pending.pop() {
        let mut entries = fs::read_dir(&directory)
            .map_err(|error| format!("failed to scan DL_ASMR for moved works: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to scan DL_ASMR for moved works: {error}"))?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            let file_type = entry
                .file_type()
                .map_err(|error| format!("failed to inspect DL_ASMR item: {error}"))?;
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            let metadata_path = path.join("_Work.json");
            if metadata_path.is_file() {
                let Ok(raw) = read_utf8_file(&metadata_path) else {
                    continue;
                };
                let Ok(mut work) = serde_json::from_str::<AsmrWork>(&raw) else {
                    continue;
                };
                let Ok(rj_id) = normalize_rj_id(&work.rj_id) else {
                    continue;
                };
                work.rj_id = rj_id.clone();
                discovered.entry(rj_id).or_insert((path, work));
            } else {
                pending.push(path);
            }
        }
    }
    Ok(discovered)
}

fn reconcile_work_directory(
    data_root: &Path,
    work: &mut AsmrWork,
    directory: &Path,
) -> Result<(), String> {
    let relative = relative_data_path_at(data_root, directory)?;
    work.work_dir = relative.clone();
    work.files_dir = relative;

    let cover_is_valid = work
        .cover_path
        .as_deref()
        .and_then(|path| stored_path_at(data_root, path).ok())
        .map(|path| path.is_file() && is_supported_image_file(&path))
        .unwrap_or(false);
    if !cover_is_valid {
        work.cover_path = find_first_image_file(directory)?
            .map(|path| relative_data_path_at(data_root, &path))
            .transpose()?;
    }
    work.thumbnail_path = None;
    work.last_opened_folder = work
        .last_opened_folder
        .as_deref()
        .and_then(|path| validate_relative_path(path).ok())
        .filter(|path| directory.join(path).is_dir());
    let last_audio = work
        .last_played_audio_path
        .as_deref()
        .and_then(|path| validate_relative_path(path).ok())
        .filter(|path| directory.join(path).is_file());
    if last_audio.is_none() {
        work.last_position_ms = 0;
    }
    work.last_played_audio_path = last_audio;
    Ok(())
}

fn reconcile_asmr_index_at(data_root: &Path, index: &mut AsmrIndex) -> Result<(), String> {
    let mut discovered = discover_moved_asmr_works_at(data_root)?;
    let mut retained = Vec::with_capacity(index.works.len());
    for mut work in index.works.drain(..) {
        let current = stored_path_at(data_root, &work.work_dir)?;
        let directory = if current.is_dir() {
            discovered.remove(&work.rj_id);
            Some(current)
        } else {
            discovered.remove(&work.rj_id).map(|(path, _)| path)
        };
        let Some(directory) = directory else {
            continue;
        };
        reconcile_work_directory(data_root, &mut work, &directory)?;
        retained.push(work);
    }
    for (_, (directory, mut work)) in discovered {
        reconcile_work_directory(data_root, &mut work, &directory)?;
        retained.push(work);
    }
    index.works = retained;
    normalize_asmr_index(index);
    Ok(())
}

fn reconcile_asmr_index(app: &AppHandle, index: &mut AsmrIndex) -> Result<(), String> {
    reconcile_asmr_index_at(&data_root_dir(app)?, index)
}

/// Parses the stored index without touching the library. Mutating commands use
/// this; the full disk reconcile runs only from `bootstrap_asmr`.
fn read_asmr_index(app: &AppHandle) -> Result<AsmrIndex, String> {
    let path = asmr_index_path(app)?;
    if !path.exists() {
        return Ok(default_asmr_index());
    }

    let raw =
        read_utf8_file(&path).map_err(|error| format!("failed to read asmr index: {error}"))?;
    let mut index: AsmrIndex = match serde_json::from_str(&raw) {
        Ok(index) => index,
        Err(error) => {
            let backup_path = path.with_extension("json.bak");
            let backup_raw = read_utf8_file(&backup_path).map_err(|backup_error| {
                format!(
                    "failed to parse asmr index: {error}; failed to read backup: {backup_error}"
                )
            })?;
            serde_json::from_str(&backup_raw).map_err(|backup_error| {
                format!(
                    "failed to parse asmr index: {error}; failed to parse backup: {backup_error}"
                )
            })?
        }
    };
    normalize_asmr_index(&mut index);
    Ok(index)
}

/// Startup / refresh path: repairs, reconciles with disk and rewrites all metadata.
fn load_reconciled_asmr_index(app: &AppHandle) -> Result<AsmrIndex, String> {
    let mut index = read_asmr_index(app)?;
    let repair = run_0_1_10_path_repair(app, &mut index)?;
    reconcile_asmr_index(app, &mut index)?;
    let cover_migration = migrate_legacy_cover_storage(app, &mut index)?;
    save_asmr_index(app, &index, WorkWrites::All)?;
    if let Some(report) = cover_migration {
        write_cover_storage_migration_report(app, &report)?;
    }
    if let Some(repair) = repair {
        write_0_1_10_repair_report(app, &repair.repaired_paths, &repair.archived_root_metadata)?;
    }
    Ok(index)
}

/// Which per-work `_Work.json` files a save rewrites besides the index itself.
#[derive(Clone, Copy)]
enum WorkWrites<'a> {
    All,
    Only(&'a str),
}

fn save_asmr_index(app: &AppHandle, index: &AsmrIndex, writes: WorkWrites) -> Result<(), String> {
    let mut normalized = index.clone();
    normalize_asmr_index(&mut normalized);
    let raw = serde_json::to_string_pretty(&normalized)
        .map_err(|error| format!("failed to serialize asmr index: {error}"))?;
    atomic_write_utf8_file(&asmr_index_path(app)?, &raw)
        .map_err(|error| format!("failed to save DL_ASMR index: {error}"))?;
    for work in normalized.works.iter().filter(|work| match writes {
        WorkWrites::All => true,
        WorkWrites::Only(rj_id) => work.rj_id == rj_id,
    }) {
        let work_dir = stored_path(app, &work.work_dir)?;
        fs::create_dir_all(&work_dir)
            .map_err(|error| format!("failed to create DL_ASMR work directory: {error}"))?;
        let work_raw = serde_json::to_string_pretty(work)
            .map_err(|error| format!("failed to serialize DL_ASMR work: {error}"))?;
        atomic_write_utf8_file(&work_dir.join("_Work.json"), &work_raw)
            .map_err(|error| format!("failed to save DL_ASMR work metadata: {error}"))?;
    }
    Ok(())
}

fn normalize_asmr_index(index: &mut AsmrIndex) {
    index.version = crate::storage::DATA_SCHEMA_VERSION;
    index
        .works
        .sort_by(|left, right| left.rj_id.cmp(&right.rj_id));
    index
        .works
        .dedup_by(|left, right| left.rj_id == right.rj_id);

    let mut tags = BTreeSet::new();
    let mut voice_actors = BTreeSet::new();
    let mut circles = BTreeSet::new();

    for tag in &index.dictionaries.tags {
        add_dictionary_value(&mut tags, tag);
    }
    for voice_actor in &index.dictionaries.voice_actors {
        add_dictionary_value(&mut voice_actors, voice_actor);
    }
    for circle in &index.dictionaries.circles {
        add_dictionary_value(&mut circles, circle);
    }

    for work in &mut index.works {
        work.rj_id = normalize_rj_id(&work.rj_id).unwrap_or_else(|_| work.rj_id.trim().to_string());
        work.title = work.title.trim().to_string();
        work.circle = work.circle.trim().to_string();
        work.status = normalize_asmr_status(&work.status);
        work.tags = normalized_string_list(&work.tags);
        work.voice_actors = normalized_string_list(&work.voice_actors);
        work.rating = work.rating.filter(|rating| *rating <= 5);

        if !work.circle.is_empty() {
            add_dictionary_value(&mut circles, &work.circle);
        }
        for tag in &work.tags {
            add_dictionary_value(&mut tags, tag);
        }
        for voice_actor in &work.voice_actors {
            add_dictionary_value(&mut voice_actors, voice_actor);
        }
    }

    index.dictionaries.tags = tags.into_iter().collect();
    index.dictionaries.voice_actors = voice_actors.into_iter().collect();
    index.dictionaries.circles = circles.into_iter().collect();
}

fn add_dictionary_value(values: &mut BTreeSet<String>, value: &str) {
    let trimmed = value.trim();
    if !trimmed.is_empty() {
        values.insert(trimmed.to_string());
    }
}

fn normalized_string_list(values: &[String]) -> Vec<String> {
    values
        .iter()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn dictionary_values_mut<'a>(
    dictionaries: &'a mut AsmrDictionaries,
    kind: &str,
) -> Result<&'a mut Vec<String>, String> {
    match kind {
        "circle" | "circles" => Ok(&mut dictionaries.circles),
        "tag" | "tags" => Ok(&mut dictionaries.tags),
        "voiceActor" | "voiceActors" | "voice" | "voices" => Ok(&mut dictionaries.voice_actors),
        _ => Err("invalid asmr dictionary kind".to_string()),
    }
}

fn rename_asmr_work_dictionary_value(
    work: &mut AsmrWork,
    kind: &str,
    old_value: &str,
    value: &str,
) {
    match kind {
        "circle" | "circles" => {
            if work.circle == old_value {
                work.circle = value.to_string();
            }
        }
        "tag" | "tags" => {
            for tag in &mut work.tags {
                if tag == old_value {
                    *tag = value.to_string();
                }
            }
            work.tags = normalized_string_list(&work.tags);
        }
        "voiceActor" | "voiceActors" | "voice" | "voices" => {
            for voice_actor in &mut work.voice_actors {
                if voice_actor == old_value {
                    *voice_actor = value.to_string();
                }
            }
            work.voice_actors = normalized_string_list(&work.voice_actors);
        }
        _ => {}
    }
}

fn delete_asmr_work_dictionary_value(work: &mut AsmrWork, kind: &str, value: &str) {
    match kind {
        "circle" | "circles" => {
            if work.circle == value {
                work.circle.clear();
            }
        }
        "tag" | "tags" => work.tags.retain(|tag| tag != value),
        "voiceActor" | "voiceActors" | "voice" | "voices" => {
            work.voice_actors.retain(|voice_actor| voice_actor != value)
        }
        _ => {}
    }
}

fn normalize_asmr_status(value: &str) -> String {
    match value.trim() {
        "listening" | "finished" | "archived" => value.trim().to_string(),
        _ => "new".to_string(),
    }
}

fn asmr_payload_from_index(
    app: &AppHandle,
    index: AsmrIndex,
) -> Result<AsmrBootstrapPayload, String> {
    Ok(AsmrBootstrapPayload {
        works: index
            .works
            .iter()
            .map(|work| hydrate_work(app, work))
            .collect::<Result<Vec<_>, _>>()?,
        dictionaries: index.dictionaries,
        library_path: frontend_absolute_path(&asmr_dir(app)?),
    })
}

#[tauri::command(async)]
pub(crate) fn bootstrap_asmr(app: AppHandle) -> Result<AsmrBootstrapPayload, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let index = load_reconciled_asmr_index(&app)?;
    asmr_payload_from_index(&app, index)
}

#[tauri::command(async)]
pub(crate) fn preview_asmr_import(
    app: AppHandle,
    input: PreviewAsmrImportInput,
) -> Result<AsmrImportPreview, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let source = PathBuf::from(input.source_path);
    if !source.is_dir() {
        return Err("source path must be a directory".to_string());
    }

    let rj_id = match input.rj_id {
        Some(value) if !value.trim().is_empty() => normalize_rj_id(&value)?,
        _ => extract_rj_id_from_path(&source).ok_or_else(|| "RJ id is required".to_string())?,
    };
    let index = read_asmr_index(&app)?;
    let stats = scan_asmr_import_source(&source)?;

    Ok(AsmrImportPreview {
        source_path: source.display().to_string(),
        rj_id: rj_id.clone(),
        already_exists: index.works.iter().any(|work| work.rj_id == rj_id),
        file_count: stats.file_count,
        folder_count: stats.folder_count,
        total_size: stats.total_size,
        audio_count: stats.audio_count,
        subtitle_count: stats.subtitle_count,
        image_count: stats.image_count,
        other_count: stats.other_count,
        associated_subtitle_count: stats.associated_subtitle_count,
        default_folder: find_default_asmr_folder(&source)?,
    })
}

#[tauri::command(async)]
pub(crate) fn import_asmr_work(
    app: AppHandle,
    input: ImportAsmrWorkInput,
) -> Result<ImportAsmrWorkResult, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let source = PathBuf::from(input.source_path);
    if !source.is_dir() {
        return Err("source path must be a directory".to_string());
    }
    let data_root = data_root_dir(&app)?;
    validate_import_source(&data_root, &source)?;
    let mode = AsmrImportMode::parse(input.mode.as_deref())?;

    let rj_id = match input.rj_id {
        Some(value) if !value.trim().is_empty() => normalize_rj_id(&value)?,
        _ => extract_rj_id_from_path(&source).ok_or_else(|| "RJ id is required".to_string())?,
    };

    let mut index = read_asmr_index(&app)?;
    let previous_index = index.clone();
    let existing_work = index.works.iter().find(|work| work.rj_id == rj_id).cloned();
    let overwrite = input.overwrite.unwrap_or(false);
    if existing_work.is_some() && !overwrite {
        return Err("asmr work already exists".to_string());
    }

    let work_dir = existing_work
        .as_ref()
        .map(|work| stored_path(&app, &work.work_dir))
        .transpose()?
        .unwrap_or(asmr_work_dir(&app, &rj_id)?);
    if work_dir.exists() && !overwrite {
        return Err("DL_ASMR work directory already exists".to_string());
    }
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| existing_work.as_ref().map(|work| work.title.clone()))
        .unwrap_or_else(|| {
            source
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| rj_id.clone())
        });
    let source_cover_relative = find_first_image_file(&source)?
        .map(|path| {
            path.strip_prefix(&source)
                .map(Path::to_path_buf)
                .map_err(|error| format!("failed to resolve imported ASMR cover: {error}"))
        })
        .transpose()?;
    let default_folder = find_default_asmr_folder(&source)?;
    let importing_dir =
        data_root
            .join("_MyVault/Importing")
            .join(format!("{}-{}", rj_id, uuid::Uuid::new_v4()));
    let staged_transfer = stage_import_source(&source, &importing_dir, mode)?;

    let mut backup_path = None;
    if work_dir.exists() {
        let backup = data_root.join("_MyVault/Backups/DL_ASMR").join(format!(
            "{}-{}-{}",
            rj_id,
            now_ts(),
            uuid::Uuid::new_v4()
        ));
        if let Some(parent) = backup.parent() {
            if let Err(error) = fs::create_dir_all(parent) {
                rollback_staged_transfer(staged_transfer, &importing_dir, &source);
                return Err(format!("failed to prepare DL_ASMR backup: {error}"));
            }
        }
        if let Err(error) = fs::rename(&work_dir, &backup) {
            rollback_staged_transfer(staged_transfer, &importing_dir, &source);
            return Err(format!("failed to preserve previous DL_ASMR work: {error}"));
        }
        backup_path = Some(backup);
    }
    if let Err(error) = fs::rename(&importing_dir, &work_dir) {
        if let Some(backup) = backup_path.as_ref() {
            let _ = fs::rename(backup, &work_dir);
        }
        rollback_staged_transfer(staged_transfer, &importing_dir, &source);
        return Err(format!("failed to activate imported DL_ASMR work: {error}"));
    }
    let files_dir = work_dir.clone();
    let discovered_cover_path = source_cover_relative
        .as_deref()
        .map(|relative| relative_data_path(&app, &files_dir.join(relative)))
        .transpose()?;
    let preserved_cover_path = existing_work
        .as_ref()
        .and_then(|work| work.cover_path.as_ref())
        .filter(|path| {
            stored_path(&app, path)
                .map(|path| path.is_file())
                .unwrap_or(false)
        })
        .cloned();
    let preserved_opened_folder = existing_work
        .as_ref()
        .and_then(|work| work.last_opened_folder.as_ref())
        .and_then(|path| validate_relative_path(path).ok())
        .filter(|path| files_dir.join(path).is_dir());
    let preserved_audio_path = existing_work
        .as_ref()
        .and_then(|work| work.last_played_audio_path.as_ref())
        .and_then(|path| validate_relative_path(path).ok())
        .filter(|path| files_dir.join(path).is_file());
    let preserved_position_ms = if preserved_audio_path.is_some() {
        existing_work
            .as_ref()
            .map(|work| work.last_position_ms)
            .unwrap_or(0)
    } else {
        0
    };

    let ts = now_ts();
    let work = AsmrWork {
        rj_id: rj_id.clone(),
        title,
        circle: existing_work
            .as_ref()
            .map(|work| work.circle.clone())
            .unwrap_or_default(),
        voice_actors: existing_work
            .as_ref()
            .map(|work| work.voice_actors.clone())
            .unwrap_or_default(),
        tags: existing_work
            .as_ref()
            .map(|work| work.tags.clone())
            .unwrap_or_default(),
        status: existing_work
            .as_ref()
            .map(|work| work.status.clone())
            .unwrap_or_else(|| "new".to_string()),
        favorite: existing_work
            .as_ref()
            .map(|work| work.favorite)
            .unwrap_or(false),
        rating: existing_work.as_ref().and_then(|work| work.rating),
        note: existing_work
            .as_ref()
            .map(|work| work.note.clone())
            .unwrap_or_default(),
        work_dir: relative_data_path(&app, &work_dir)?,
        files_dir: relative_data_path(&app, &files_dir)?,
        cover_path: preserved_cover_path.or(discovered_cover_path),
        thumbnail_path: None,
        last_opened_folder: preserved_opened_folder.or(default_folder),
        last_played_audio_path: preserved_audio_path,
        last_position_ms: preserved_position_ms,
        imported_at: existing_work
            .as_ref()
            .map(|work| work.imported_at)
            .unwrap_or(ts),
        updated_at: ts,
    };

    index.works.retain(|item| item.rj_id != rj_id);
    index.works.push(work.clone());
    if let Err(error) = save_asmr_index(&app, &index, WorkWrites::Only(&rj_id)) {
        rollback_staged_transfer(staged_transfer, &work_dir, &source);
        if let Some(backup) = backup_path.as_ref() {
            let _ = fs::rename(backup, &work_dir);
        }
        let _ = save_asmr_index(&app, &previous_index, WorkWrites::Only(&rj_id));
        return Err(error);
    }

    let mut source_removed = staged_transfer == StagedTransfer::Renamed;
    let warning = if staged_transfer == StagedTransfer::CrossDeviceCopy {
        match fs::remove_dir_all(&source) {
            Ok(()) => {
                source_removed = true;
                None
            }
            // Detail only; the UI wraps it in a localized sentence.
            Err(error) => Some(format!("{}: {error}", source.display())),
        }
    } else {
        None
    };

    Ok(ImportAsmrWorkResult {
        work: hydrate_work(&app, &work)?,
        mode: mode.as_str().to_string(),
        source_removed,
        warning,
    })
}

#[tauri::command(async)]
pub(crate) fn update_asmr_work(
    app: AppHandle,
    input: UpdateAsmrWorkInput,
) -> Result<AsmrWork, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let rj_id = normalize_rj_id(&input.rj_id)?;
    let mut index = read_asmr_index(&app)?;
    let work = index
        .works
        .iter_mut()
        .find(|work| work.rj_id == rj_id)
        .ok_or_else(|| "asmr work not found".to_string())?;

    work.title = input.title.trim().to_string();
    work.circle = input.circle.trim().to_string();
    work.voice_actors = normalized_string_list(&input.voice_actors);
    work.tags = normalized_string_list(&input.tags);
    work.status = normalize_asmr_status(&input.status);
    work.favorite = input.favorite;
    work.rating = input.rating.filter(|rating| *rating <= 5);
    work.note = input.note;
    work.updated_at = now_ts();

    let updated = work.clone();
    save_asmr_index(&app, &index, WorkWrites::Only(&rj_id))?;
    hydrate_work(&app, &updated)
}

#[tauri::command(async)]
pub(crate) fn upsert_asmr_dictionary(
    app: AppHandle,
    input: UpsertAsmrDictionaryInput,
) -> Result<AsmrBootstrapPayload, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let value = input.value.trim().to_string();
    if value.is_empty() {
        return Err("dictionary value is required".to_string());
    }

    let mut index = read_asmr_index(&app)?;
    {
        let values = dictionary_values_mut(&mut index.dictionaries, &input.kind)?;
        if let Some(old_value) = input
            .old_value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            values.retain(|item| item != old_value);
            for work in &mut index.works {
                rename_asmr_work_dictionary_value(work, &input.kind, old_value, &value);
            }
        }
        if !values.iter().any(|item| item == &value) {
            values.push(value);
        }
    }
    normalize_asmr_index(&mut index);
    save_asmr_index(&app, &index, WorkWrites::All)?;
    asmr_payload_from_index(&app, index)
}

#[tauri::command(async)]
pub(crate) fn delete_asmr_dictionary(
    app: AppHandle,
    input: DeleteAsmrDictionaryInput,
) -> Result<AsmrBootstrapPayload, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let value = input.value.trim().to_string();
    if value.is_empty() {
        return Err("dictionary value is required".to_string());
    }

    let mut index = read_asmr_index(&app)?;
    {
        let values = dictionary_values_mut(&mut index.dictionaries, &input.kind)?;
        values.retain(|item| item != &value);
    }
    for work in &mut index.works {
        delete_asmr_work_dictionary_value(work, &input.kind, &value);
    }
    normalize_asmr_index(&mut index);
    save_asmr_index(&app, &index, WorkWrites::All)?;
    asmr_payload_from_index(&app, index)
}

#[tauri::command(async)]
pub(crate) fn list_asmr_folder(
    app: AppHandle,
    input: ListAsmrFolderInput,
) -> Result<AsmrFolderPayload, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let rj_id = normalize_rj_id(&input.rj_id)?;
    let folder_path = validate_relative_path(&input.folder_path)?;
    let mut index = read_asmr_index(&app)?;
    let root = indexed_work_files_dir(&app, &index, &rj_id)?;
    let folder = if folder_path.is_empty() {
        root.clone()
    } else {
        root.join(&folder_path)
    };

    if !folder.exists() || !folder.is_dir() {
        return Err("asmr folder not found".to_string());
    }

    if let Some(work) = index.works.iter_mut().find(|work| work.rj_id == rj_id) {
        work.last_opened_folder = if folder_path.is_empty() {
            None
        } else {
            Some(folder_path.clone())
        };
        work.updated_at = now_ts();
        save_asmr_index(&app, &index, WorkWrites::Only(&rj_id))?;
    }

    let mut items = Vec::new();
    for entry in
        fs::read_dir(&folder).map_err(|error| format!("failed to read asmr folder: {error}"))?
    {
        let entry = entry.map_err(|error| format!("failed to read asmr folder entry: {error}"))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if should_hide_work_file(&name) {
            continue;
        }
        let kind = asmr_file_kind(&path);
        let relative_path = path
            .strip_prefix(&root)
            .map_err(|error| format!("failed to resolve asmr file path: {error}"))?
            .to_string_lossy()
            .replace('\\', "/");
        let size = entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        let subtitle_path = if kind == "audio" {
            subtitle_for_audio(&root, &path)
        } else {
            None
        };
        items.push(AsmrFileItem {
            name,
            relative_path,
            absolute_path: frontend_absolute_path(&path),
            kind,
            size,
            subtitle_path,
        });
    }

    items.sort_by(|left, right| {
        file_kind_rank(&left.kind)
            .cmp(&file_kind_rank(&right.kind))
            .then_with(|| left.name.cmp(&right.name))
    });

    Ok(AsmrFolderPayload {
        rj_id,
        folder_path,
        items,
    })
}

#[tauri::command(async)]
pub(crate) fn update_asmr_playback(
    app: AppHandle,
    input: UpdateAsmrPlaybackInput,
) -> Result<AsmrWork, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let rj_id = normalize_rj_id(&input.rj_id)?;
    let audio_path = validate_relative_path(&input.audio_path)?;
    let mut index = read_asmr_index(&app)?;
    let work = index
        .works
        .iter_mut()
        .find(|work| work.rj_id == rj_id)
        .ok_or_else(|| "asmr work not found".to_string())?;
    work.last_played_audio_path = Some(audio_path);
    work.last_position_ms = input.position_ms;
    work.updated_at = now_ts();
    let updated = work.clone();
    save_asmr_index(&app, &index, WorkWrites::Only(&rj_id))?;
    hydrate_work(&app, &updated)
}

#[tauri::command(async)]
pub(crate) fn set_asmr_cover(app: AppHandle, input: SetAsmrCoverInput) -> Result<AsmrWork, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let rj_id = normalize_rj_id(&input.rj_id)?;
    let relative_path = validate_relative_path(&input.relative_path)?;
    if relative_path.is_empty() {
        return Err("cover path is required".to_string());
    }
    let file_name = Path::new(&relative_path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .ok_or_else(|| "cover path must identify a file".to_string())?;
    if is_legacy_cover_name(&file_name) {
        return Err("legacy _Cover files cannot be selected as cover".to_string());
    }
    let mut index = read_asmr_index(&app)?;
    let work_dir = indexed_work_files_dir(&app, &index, &rj_id)?;
    let source = work_dir.join(&relative_path);
    if !source.is_file() || !is_supported_image_file(&source) {
        return Err("selected work file is not a supported image".to_string());
    }
    let canonical_work_dir = fs::canonicalize(&work_dir)
        .map_err(|error| format!("failed to resolve work directory: {error}"))?;
    let canonical_source = fs::canonicalize(&source)
        .map_err(|error| format!("failed to resolve cover image: {error}"))?;
    if !canonical_source.starts_with(&canonical_work_dir) {
        return Err("cover image must stay inside the work directory".to_string());
    }

    let work = index
        .works
        .iter_mut()
        .find(|work| work.rj_id == rj_id)
        .ok_or_else(|| "asmr work not found".to_string())?;
    work.cover_path = Some(relative_data_path(&app, &source)?);
    work.thumbnail_path = None;
    work.updated_at = now_ts();
    let updated = work.clone();
    save_asmr_index(&app, &index, WorkWrites::Only(&rj_id))?;
    hydrate_work(&app, &updated)
}

#[tauri::command(async)]
pub(crate) fn read_asmr_text_file(
    app: AppHandle,
    input: ReadAsmrTextFileInput,
) -> Result<String, String> {
    let _command = COMMAND_LOCK
        .lock()
        .map_err(|_| "asmr command lock is poisoned")?;
    ensure_asmr_layout(&app)?;
    let rj_id = normalize_rj_id(&input.rj_id)?;
    let relative_path = validate_relative_path(&input.relative_path)?;
    let index = read_asmr_index(&app)?;
    let root = indexed_work_files_dir(&app, &index, &rj_id)?;
    let path = root.join(&relative_path);
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_string())
        .unwrap_or_default();
    if !is_subtitle_extension(&extension) {
        return Err("unsupported text file".to_string());
    }
    if !path.exists() || !path.is_file() {
        return Err("text file not found".to_string());
    }
    read_utf8_file(&path).map_err(|error| format!("failed to read text file: {error}"))
}
