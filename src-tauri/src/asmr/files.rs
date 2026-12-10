use super::migration::is_legacy_cover_name;
use super::types::{AsmrIndex, AsmrWork};
use crate::core::{asmr_dir, data_root_dir};
use std::{
    collections::VecDeque,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

pub(super) fn normalize_rj_id(raw: &str) -> Result<String, String> {
    let upper = raw.trim().to_ascii_uppercase();
    let candidate = if upper.starts_with("RJ") {
        upper
    } else {
        format!("RJ{upper}")
    };

    let valid = candidate.len() > 2 && candidate[2..].bytes().all(|byte| byte.is_ascii_digit());
    if valid {
        Ok(candidate)
    } else {
        Err("invalid RJ id".to_string())
    }
}

pub(super) fn extract_rj_id_from_path(path: &Path) -> Option<String> {
    path.components().rev().find_map(|component| {
        let value = component.as_os_str().to_string_lossy();
        extract_rj_id_from_text(&value)
    })
}

fn extract_rj_id_from_text(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    for index in 0..bytes.len().saturating_sub(2) {
        if !bytes[index].eq_ignore_ascii_case(&b'R')
            || !bytes[index + 1].eq_ignore_ascii_case(&b'J')
        {
            continue;
        }
        let mut end = index + 2;
        while end < bytes.len() && bytes[end].is_ascii_digit() {
            end += 1;
        }
        if end > index + 2 {
            return Some(value[index..end].to_ascii_uppercase());
        }
    }
    None
}

pub(super) fn validate_relative_path(path: &str) -> Result<String, String> {
    let normalized = path.trim().trim_matches('/').replace('\\', "/");
    if normalized.is_empty() {
        return Ok(String::new());
    }

    let candidate = Path::new(&normalized);
    let valid = normalized
        .split('/')
        .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
        && !candidate.is_absolute()
        && candidate
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)));
    if valid {
        Ok(normalized)
    } else {
        Err("invalid relative path".to_string())
    }
}

pub(super) fn stored_path(app: &AppHandle, value: &str) -> Result<PathBuf, String> {
    stored_path_at(&data_root_dir(app)?, value)
}

pub(super) fn stored_path_at(data_root: &Path, value: &str) -> Result<PathBuf, String> {
    let relative = validate_relative_path(value)?;
    if relative.is_empty() {
        return Err("stored DL_ASMR path is empty".to_string());
    }
    Ok(data_root.join(relative))
}

pub(super) fn frontend_absolute_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(network_path) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{network_path}")
    } else if let Some(local_path) = value.strip_prefix(r"\\?\") {
        local_path.to_string()
    } else {
        value.into_owned()
    }
}

pub(super) fn relative_data_path(app: &AppHandle, path: &Path) -> Result<String, String> {
    relative_data_path_at(&data_root_dir(app)?, path)
}

pub(super) fn relative_data_path_at(data_root: &Path, path: &Path) -> Result<String, String> {
    path.strip_prefix(data_root)
        .map_err(|error| format!("failed to make DL_ASMR path relative: {error}"))
        .map(|relative| relative.to_string_lossy().replace('\\', "/"))
}

pub(super) fn hydrate_work(app: &AppHandle, work: &AsmrWork) -> Result<AsmrWork, String> {
    let mut hydrated = work.clone();
    hydrated.work_dir = frontend_absolute_path(&stored_path(app, &work.work_dir)?);
    hydrated.files_dir = frontend_absolute_path(&stored_path(app, &work.files_dir)?);
    hydrated.cover_path = work
        .cover_path
        .as_deref()
        .map(|path| stored_path(app, path).map(|value| frontend_absolute_path(&value)))
        .transpose()?;
    hydrated.thumbnail_path = work
        .thumbnail_path
        .as_deref()
        .map(|path| stored_path(app, path).map(|value| frontend_absolute_path(&value)))
        .transpose()?;
    Ok(hydrated)
}

pub(super) fn asmr_work_dir(app: &AppHandle, rj_id: &str) -> Result<PathBuf, String> {
    Ok(asmr_dir(app)?.join(normalize_rj_id(rj_id)?))
}

pub(super) fn indexed_work_files_dir(
    app: &AppHandle,
    index: &AsmrIndex,
    rj_id: &str,
) -> Result<PathBuf, String> {
    let work = index
        .works
        .iter()
        .find(|work| work.rj_id == rj_id)
        .ok_or_else(|| "asmr work not found".to_string())?;
    stored_path(app, &work.files_dir)
}

fn copy_dir_recursive(source: &Path, target: &Path) -> Result<(), String> {
    if !source.is_dir() {
        return Err("source path must be a directory".to_string());
    }
    fs::create_dir_all(target).map_err(|error| format!("failed to create target dir: {error}"))?;

    for entry in
        fs::read_dir(source).map_err(|error| format!("failed to read source dir: {error}"))?
    {
        let entry = entry.map_err(|error| format!("failed to read source entry: {error}"))?;
        let source_path = entry.path();
        let target_path = target.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|error| format!("failed to inspect source entry: {error}"))?;
        if file_type.is_dir() {
            copy_dir_recursive(&source_path, &target_path)?;
        } else if file_type.is_file() {
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("failed to create target parent: {error}"))?;
            }
            fs::copy(&source_path, &target_path)
                .map_err(|error| format!("failed to copy file: {error}"))?;
        }
    }

    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum AsmrImportMode {
    Copy,
    Move,
}

impl AsmrImportMode {
    pub(super) fn parse(value: Option<&str>) -> Result<Self, String> {
        match value.map(str::trim).filter(|value| !value.is_empty()) {
            None | Some("copy") => Ok(Self::Copy),
            Some("move") => Ok(Self::Move),
            Some(_) => Err("invalid ASMR import mode".to_string()),
        }
    }

    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Copy => "copy",
            Self::Move => "move",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum StagedTransfer {
    Copied,
    Renamed,
    CrossDeviceCopy,
}

pub(super) fn rollback_staged_transfer(transfer: StagedTransfer, staged_dir: &Path, source: &Path) {
    if transfer == StagedTransfer::Renamed {
        let _ = fs::rename(staged_dir, source);
    } else {
        let _ = fs::remove_dir_all(staged_dir);
    }
}

pub(super) fn validate_import_source(data_root: &Path, source: &Path) -> Result<(), String> {
    let source = fs::canonicalize(source)
        .map_err(|error| format!("failed to resolve ASMR import source: {error}"))?;
    let data_root = fs::canonicalize(data_root)
        .map_err(|error| format!("failed to resolve MyVault data root: {error}"))?;
    if source.starts_with(&data_root) || data_root.starts_with(&source) {
        return Err("ASMR import source must not overlap the MyVault data directory".to_string());
    }
    Ok(())
}

pub(super) fn stage_import_source(
    source: &Path,
    staging: &Path,
    mode: AsmrImportMode,
) -> Result<StagedTransfer, String> {
    if let Some(parent) = staging.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to prepare ASMR import staging: {error}"))?;
    }
    match mode {
        AsmrImportMode::Copy => {
            if let Err(error) = copy_dir_recursive(source, staging) {
                let _ = fs::remove_dir_all(staging);
                return Err(error);
            }
            Ok(StagedTransfer::Copied)
        }
        AsmrImportMode::Move => match fs::rename(source, staging) {
            Ok(()) => Ok(StagedTransfer::Renamed),
            Err(error) if error.kind() == ErrorKind::CrossesDevices => {
                if let Err(error) = copy_dir_recursive(source, staging) {
                    let _ = fs::remove_dir_all(staging);
                    return Err(error);
                }
                Ok(StagedTransfer::CrossDeviceCopy)
            }
            Err(error) => Err(format!("failed to move ASMR source into staging: {error}")),
        },
    }
}

pub(super) fn is_audio_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mp3" | "wav" | "flac" | "m4a" | "ogg"
    )
}

pub(super) fn is_subtitle_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "vtt" | "srt" | "lrc" | "ass" | "ssa"
    )
}

pub(super) fn asmr_file_kind(path: &Path) -> String {
    if path.is_dir() {
        return "folder".to_string();
    }
    if is_supported_image_file(path) {
        return "image".to_string();
    }
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_string())
        .unwrap_or_default();
    if is_audio_extension(&extension) {
        "audio".to_string()
    } else if is_subtitle_extension(&extension) {
        "subtitle".to_string()
    } else {
        "file".to_string()
    }
}

pub(super) fn file_kind_rank(kind: &str) -> u8 {
    match kind {
        "folder" => 0,
        "audio" => 1,
        "image" => 2,
        "subtitle" => 3,
        _ => 4,
    }
}

pub(super) fn should_hide_work_file(name: &str) -> bool {
    name.eq_ignore_ascii_case("_Work.json")
}

pub(super) fn subtitle_for_audio(root: &Path, path: &Path) -> Option<String> {
    let parent = path.parent()?;
    let file_stem = path.file_stem()?.to_string_lossy();
    let file_name = path.file_name()?.to_string_lossy();
    ["vtt", "srt", "lrc"].iter().find_map(|extension| {
        [
            format!("{file_stem}.{extension}"),
            format!("{file_name}.{extension}"),
        ]
        .into_iter()
        .find_map(|name| {
            let candidate = parent.join(name);
            if !candidate.exists() {
                return None;
            }
            candidate
                .strip_prefix(root)
                .ok()
                .map(|relative| relative.to_string_lossy().replace('\\', "/"))
        })
    })
}

pub(super) fn is_cover_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
    )
}

pub(super) fn supported_image_format(path: &Path) -> Option<image::ImageFormat> {
    let reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let format = reader.format()?;
    matches!(
        format,
        image::ImageFormat::Jpeg
            | image::ImageFormat::Png
            | image::ImageFormat::Gif
            | image::ImageFormat::WebP
            | image::ImageFormat::Bmp
    )
    .then_some(format)
}

pub(super) fn is_supported_image_file(path: &Path) -> bool {
    path.is_file() && supported_image_format(path).is_some()
}

pub(super) fn find_first_image_file(root: &Path) -> Result<Option<PathBuf>, String> {
    let mut directories = VecDeque::from([root.to_path_buf()]);
    while let Some(directory) = directories.pop_front() {
        let mut entries = fs::read_dir(&directory)
            .map_err(|error| {
                format!(
                    "failed to scan {} for cover images: {error}",
                    directory.display()
                )
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| {
                format!(
                    "failed to scan {} for cover images: {error}",
                    directory.display()
                )
            })?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());

        for entry in &entries {
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|error| format!("failed to inspect {}: {error}", path.display()))?;
            if !file_type.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.eq_ignore_ascii_case("_Work.json")
                || name.eq_ignore_ascii_case("_Work.json.bak")
                || is_legacy_cover_name(&name)
            {
                continue;
            }
            if is_supported_image_file(&path) {
                return Ok(Some(path));
            }
        }
        for entry in entries {
            let path = entry.path();
            if entry
                .file_type()
                .map_err(|error| format!("failed to inspect {}: {error}", path.display()))?
                .is_dir()
            {
                directories.push_back(path);
            }
        }
    }
    Ok(None)
}

pub(super) fn find_default_asmr_folder(files_dir: &Path) -> Result<Option<String>, String> {
    let mut directories = vec![files_dir.to_path_buf()];
    let mut best: Option<String> = None;

    while let Some(current) = directories.pop() {
        for entry in fs::read_dir(&current)
            .map_err(|error| format!("failed to scan asmr folders: {error}"))?
        {
            let entry =
                entry.map_err(|error| format!("failed to read asmr folder entry: {error}"))?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let relative = path
                .strip_prefix(files_dir)
                .map_err(|error| format!("failed to resolve asmr folder path: {error}"))?
                .to_string_lossy()
                .replace('\\', "/");
            if entry
                .file_name()
                .to_string_lossy()
                .to_ascii_lowercase()
                .contains("mp3")
            {
                let replace = best
                    .as_ref()
                    .map(|current_best| relative.len() < current_best.len())
                    .unwrap_or(true);
                if replace {
                    best = Some(relative.clone());
                }
            }
            directories.push(path);
        }
    }

    Ok(best)
}

#[derive(Default)]
pub(super) struct AsmrImportStats {
    pub(super) file_count: u64,
    pub(super) folder_count: u64,
    pub(super) total_size: u64,
    pub(super) audio_count: u64,
    pub(super) subtitle_count: u64,
    pub(super) image_count: u64,
    pub(super) other_count: u64,
    pub(super) associated_subtitle_count: u64,
}

pub(super) fn scan_asmr_import_source(source: &Path) -> Result<AsmrImportStats, String> {
    let mut stats = AsmrImportStats::default();
    let mut directories = vec![source.to_path_buf()];

    while let Some(current) = directories.pop() {
        for entry in
            fs::read_dir(&current).map_err(|error| format!("failed to scan source: {error}"))?
        {
            let entry = entry.map_err(|error| format!("failed to read source entry: {error}"))?;
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|error| format!("failed to inspect source entry: {error}"))?;
            if file_type.is_dir() {
                stats.folder_count += 1;
                directories.push(path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }

            stats.file_count += 1;
            stats.total_size += entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
            let extension = path
                .extension()
                .map(|extension| extension.to_string_lossy().to_string())
                .unwrap_or_default();
            if is_audio_extension(&extension) {
                stats.audio_count += 1;
                if subtitle_for_audio(source, &path).is_some() {
                    stats.associated_subtitle_count += 1;
                }
            } else if is_subtitle_extension(&extension) {
                stats.subtitle_count += 1;
            } else if is_supported_image_file(&path) {
                stats.image_count += 1;
            } else {
                stats.other_count += 1;
            }
        }
    }

    Ok(stats)
}
