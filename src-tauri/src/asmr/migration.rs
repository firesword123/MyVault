use super::files::{is_cover_extension, is_supported_image_file, normalize_rj_id};
use super::types::AsmrIndex;
use crate::core::{atomic_write_utf8_file, data_root_dir, now_ts};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CoverStorageMigrationReport {
    pub(super) migrated_at: u64,
    pub(super) cleared_works: Vec<String>,
    pub(super) removed_legacy_covers: Vec<String>,
    pub(super) removed_thumbnails: Vec<String>,
    pub(super) preserved_ambiguous_covers: Vec<String>,
}

pub(super) struct PathRepairResult {
    pub(super) repaired_paths: Vec<String>,
    pub(super) archived_root_metadata: Vec<String>,
}

fn path_repair_marker(root: &Path) -> PathBuf {
    root.join("_MyVault/Migrations/DL_ASMR-Paths-0.1.10.json")
}

pub(super) fn run_0_1_10_path_repair(
    app: &AppHandle,
    index: &mut AsmrIndex,
) -> Result<Option<PathRepairResult>, String> {
    let root = data_root_dir(app)?;
    if path_repair_marker(&root).is_file() {
        return Ok(None);
    }
    let repaired_paths = repair_0_1_9_work_paths(index);
    let archived_root_metadata = archive_misrouted_root_metadata_at(&root, index)?;
    Ok(Some(PathRepairResult {
        repaired_paths,
        archived_root_metadata,
    }))
}

pub(super) fn repair_0_1_9_work_paths(index: &mut AsmrIndex) -> Vec<String> {
    let mut repaired = Vec::new();
    for work in &mut index.works {
        let Ok(rj_id) = normalize_rj_id(&work.rj_id) else {
            continue;
        };
        let expected_work_dir = format!("DL_ASMR/{rj_id}");
        let mut changed = false;
        if work.work_dir.replace('\\', "/") == rj_id {
            work.work_dir = expected_work_dir.clone();
            changed = true;
        }
        if work.files_dir.replace('\\', "/") == rj_id {
            work.files_dir = expected_work_dir.clone();
            changed = true;
        }
        if let Some(cover_path) = work.cover_path.as_mut() {
            let normalized = cover_path.replace('\\', "/");
            let wrong_prefix = format!("{rj_id}/");
            if normalized.starts_with(&wrong_prefix) {
                *cover_path = format!("DL_ASMR/{normalized}");
                changed = true;
            }
        }
        if changed {
            repaired.push(rj_id);
        }
    }
    repaired.sort();
    repaired.dedup();
    repaired
}

pub(super) fn archive_misrouted_root_metadata_at(
    root: &Path,
    index: &AsmrIndex,
) -> Result<Vec<String>, String> {
    let mut archived = Vec::new();
    for work in &index.works {
        let Ok(rj_id) = normalize_rj_id(&work.rj_id) else {
            continue;
        };
        let source_dir = root.join(&rj_id);
        let correct_dir = root.join("DL_ASMR").join(&rj_id);
        if !source_dir.is_dir() || !correct_dir.is_dir() {
            continue;
        }

        let entries = fs::read_dir(&source_dir)
            .map_err(|error| format!("failed to inspect misplaced {rj_id} metadata: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to inspect misplaced {rj_id} metadata: {error}"))?;
        let safe = entries.iter().all(|entry| {
            entry
                .file_type()
                .map(|kind| kind.is_file())
                .unwrap_or(false)
                && matches!(
                    entry.file_name().to_string_lossy().as_ref(),
                    "_Work.json" | "_Work.json.bak"
                )
        });
        if !safe {
            continue;
        }

        let backup_dir = root
            .join("_MyVault/Backups/Repair-0.1.10/UnexpectedRootWorkMetadata")
            .join(&rj_id);
        fs::create_dir_all(&backup_dir)
            .map_err(|error| format!("failed to create repair backup for {rj_id}: {error}"))?;
        for entry in entries {
            let mut target = backup_dir.join(entry.file_name());
            if target.exists() {
                let file_name = entry.file_name().to_string_lossy().to_string();
                target = backup_dir.join(format!("{file_name}-{}", uuid::Uuid::new_v4()));
            }
            fs::rename(entry.path(), &target).map_err(|error| {
                format!("failed to archive misplaced {rj_id} metadata: {error}")
            })?;
        }
        fs::remove_dir(&source_dir).map_err(|error| {
            format!("failed to remove empty misplaced {rj_id} directory: {error}")
        })?;
        archived.push(rj_id);
    }
    archived.sort();
    archived.dedup();
    Ok(archived)
}

pub(super) fn write_0_1_10_repair_report(
    app: &AppHandle,
    repaired_paths: &[String],
    archived_root_metadata: &[String],
) -> Result<(), String> {
    let repaired_at = now_ts();
    let root = data_root_dir(app)?;
    let path = path_repair_marker(&root);
    let raw = serde_json::to_string_pretty(&serde_json::json!({
        "version": "0.1.10",
        "repairedAt": repaired_at,
        "repairedLibraryPaths": repaired_paths,
        "archivedUnexpectedRootMetadata": archived_root_metadata,
    }))
    .map_err(|error| format!("failed to serialize DL_ASMR repair report: {error}"))?;
    atomic_write_utf8_file(&path, &raw)
        .map_err(|error| format!("failed to save DL_ASMR repair marker: {error}"))
}

fn cover_storage_migration_path(root: &Path) -> PathBuf {
    root.join("_MyVault/Migrations/DL_ASMR-CoverPaths-v2.json")
}

pub(super) fn is_legacy_cover_name(name: &str) -> bool {
    let path = Path::new(name);
    path.file_stem()
        .map(|stem| stem.to_string_lossy().eq_ignore_ascii_case("_Cover"))
        .unwrap_or(false)
        && path
            .extension()
            .map(|extension| is_cover_extension(&extension.to_string_lossy()))
            .unwrap_or(false)
}

pub(super) fn indexed_legacy_cover_name(stored_path: &str, rj_id: &str) -> Option<String> {
    let normalized = stored_path.replace('\\', "/");
    let prefix = format!("DL_ASMR/{rj_id}/");
    if normalized.len() <= prefix.len()
        || !normalized
            .get(..prefix.len())
            .map(|value| value.eq_ignore_ascii_case(&prefix))
            .unwrap_or(false)
    {
        return None;
    }
    let name = &normalized[prefix.len()..];
    (!name.contains('/') && is_legacy_cover_name(name)).then(|| name.to_string())
}

fn relative_report_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn files_are_equal(left: &Path, right: &Path) -> Result<bool, String> {
    let left_metadata = fs::metadata(left)
        .map_err(|error| format!("failed to inspect {}: {error}", left.display()))?;
    let right_metadata = fs::metadata(right)
        .map_err(|error| format!("failed to inspect {}: {error}", right.display()))?;
    if left_metadata.len() != right_metadata.len() {
        return Ok(false);
    }

    let mut left_file = fs::File::open(left)
        .map_err(|error| format!("failed to read {}: {error}", left.display()))?;
    let mut right_file = fs::File::open(right)
        .map_err(|error| format!("failed to read {}: {error}", right.display()))?;
    let mut left_buffer = [0_u8; 64 * 1024];
    let mut right_buffer = [0_u8; 64 * 1024];
    loop {
        let left_read = left_file
            .read(&mut left_buffer)
            .map_err(|error| format!("failed to read {}: {error}", left.display()))?;
        let right_read = right_file
            .read(&mut right_buffer)
            .map_err(|error| format!("failed to read {}: {error}", right.display()))?;
        if left_read != right_read || left_buffer[..left_read] != right_buffer[..right_read] {
            return Ok(false);
        }
        if left_read == 0 {
            return Ok(true);
        }
    }
}

pub(super) fn legacy_cover_has_user_copy(
    work_dir: &Path,
    legacy_cover: &Path,
) -> Result<bool, String> {
    if !is_supported_image_file(legacy_cover) {
        return Ok(false);
    }
    let legacy_size = fs::metadata(legacy_cover)
        .map_err(|error| format!("failed to inspect {}: {error}", legacy_cover.display()))?
        .len();
    let mut directories = VecDeque::from([work_dir.to_path_buf()]);
    while let Some(directory) = directories.pop_front() {
        let mut entries = fs::read_dir(&directory)
            .map_err(|error| format!("failed to inspect {}: {error}", directory.display()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to inspect {}: {error}", directory.display()))?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|error| format!("failed to inspect {}: {error}", path.display()))?;
            if file_type.is_dir() {
                directories.push_back(path);
                continue;
            }
            if !file_type.is_file() || path == legacy_cover {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.eq_ignore_ascii_case("_Work.json")
                || name.eq_ignore_ascii_case("_Work.json.bak")
                || is_legacy_cover_name(&name)
            {
                continue;
            }
            if entry.metadata().map(|metadata| metadata.len()).unwrap_or(0) == legacy_size
                && is_supported_image_file(&path)
                && files_are_equal(legacy_cover, &path)?
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(super) fn migrate_legacy_cover_storage(
    app: &AppHandle,
    index: &mut AsmrIndex,
) -> Result<Option<CoverStorageMigrationReport>, String> {
    let root = data_root_dir(app)?;
    migrate_legacy_cover_storage_at(&root, index)
}

pub(super) fn migrate_legacy_cover_storage_at(
    root: &Path,
    index: &mut AsmrIndex,
) -> Result<Option<CoverStorageMigrationReport>, String> {
    if cover_storage_migration_path(root).exists() {
        return Ok(None);
    }

    let mut report = CoverStorageMigrationReport {
        migrated_at: now_ts(),
        ..CoverStorageMigrationReport::default()
    };
    for work in &mut index.works {
        let rj_id = normalize_rj_id(&work.rj_id)?;
        let work_dir = root.join("DL_ASMR").join(&rj_id);
        let indexed_legacy_name = work
            .cover_path
            .as_deref()
            .and_then(|path| indexed_legacy_cover_name(path, &rj_id));
        if indexed_legacy_name.is_some() {
            work.cover_path = None;
            report.cleared_works.push(rj_id.clone());
        }
        if work.thumbnail_path.take().is_some() {
            report.cleared_works.push(rj_id.clone());
        }

        let thumbnail = root
            .join("_MyVault/Index/DL_ASMR/Thumbnails")
            .join(format!("{rj_id}.jpg"));
        if thumbnail.is_file() {
            fs::remove_file(&thumbnail).map_err(|error| {
                format!(
                    "failed to remove legacy DL_ASMR thumbnail {}: {error}",
                    thumbnail.display()
                )
            })?;
            report
                .removed_thumbnails
                .push(relative_report_path(root, &thumbnail));
        }

        if !work_dir.is_dir() {
            continue;
        }
        let entries = fs::read_dir(&work_dir)
            .map_err(|error| format!("failed to inspect {}: {error}", work_dir.display()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("failed to inspect {}: {error}", work_dir.display()))?;
        for entry in entries {
            let path = entry.path();
            if !entry
                .file_type()
                .map(|file_type| file_type.is_file())
                .unwrap_or(false)
            {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_legacy_cover_name(&name) {
                continue;
            }
            let indexed = indexed_legacy_name
                .as_deref()
                .map(|indexed_name| indexed_name.eq_ignore_ascii_case(&name))
                .unwrap_or(false);
            if indexed || legacy_cover_has_user_copy(&work_dir, &path)? {
                fs::remove_file(&path).map_err(|error| {
                    format!(
                        "failed to remove legacy DL_ASMR cover {}: {error}",
                        path.display()
                    )
                })?;
                report
                    .removed_legacy_covers
                    .push(relative_report_path(root, &path));
            } else {
                report
                    .preserved_ambiguous_covers
                    .push(relative_report_path(root, &path));
            }
        }
    }

    report.cleared_works.sort();
    report.cleared_works.dedup();
    report.removed_legacy_covers.sort();
    report.removed_thumbnails.sort();
    report.preserved_ambiguous_covers.sort();
    for directory in [
        root.join("_MyVault/Index/DL_ASMR/Thumbnails"),
        root.join("_MyVault/Index/DL_ASMR"),
        root.join("_MyVault/Index"),
    ] {
        if directory.is_dir()
            && fs::read_dir(&directory)
                .map(|mut entries| entries.next().is_none())
                .unwrap_or(false)
        {
            let _ = fs::remove_dir(&directory);
        }
    }
    Ok(Some(report))
}

pub(super) fn write_cover_storage_migration_report(
    app: &AppHandle,
    report: &CoverStorageMigrationReport,
) -> Result<(), String> {
    let path = cover_storage_migration_path(&data_root_dir(app)?);
    let raw = serde_json::to_string_pretty(report)
        .map_err(|error| format!("failed to serialize cover storage migration: {error}"))?;
    atomic_write_utf8_file(&path, &raw)
        .map_err(|error| format!("failed to save cover storage migration report: {error}"))
}
