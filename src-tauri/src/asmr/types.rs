use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrIndex {
    pub(super) version: u32,
    pub(super) works: Vec<AsmrWork>,
    pub(super) dictionaries: AsmrDictionaries,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrDictionaries {
    pub(super) tags: Vec<String>,
    pub(super) voice_actors: Vec<String>,
    pub(super) circles: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrWork {
    pub(super) rj_id: String,
    pub(super) title: String,
    pub(super) circle: String,
    pub(super) voice_actors: Vec<String>,
    pub(super) tags: Vec<String>,
    pub(super) status: String,
    pub(super) favorite: bool,
    pub(super) rating: Option<u8>,
    pub(super) note: String,
    pub(super) work_dir: String,
    pub(super) files_dir: String,
    pub(super) cover_path: Option<String>,
    pub(super) thumbnail_path: Option<String>,
    pub(super) last_opened_folder: Option<String>,
    pub(super) last_played_audio_path: Option<String>,
    pub(super) last_position_ms: u64,
    pub(super) imported_at: u64,
    pub(super) updated_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrBootstrapPayload {
    pub(super) works: Vec<AsmrWork>,
    pub(super) dictionaries: AsmrDictionaries,
    pub(super) library_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrFolderPayload {
    pub(super) rj_id: String,
    pub(super) folder_path: String,
    pub(super) items: Vec<AsmrFileItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrFileItem {
    pub(super) name: String,
    pub(super) relative_path: String,
    pub(super) absolute_path: String,
    pub(super) kind: String,
    pub(super) size: u64,
    pub(super) subtitle_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportAsmrWorkInput {
    pub(super) source_path: String,
    pub(super) rj_id: Option<String>,
    pub(super) title: Option<String>,
    pub(super) overwrite: Option<bool>,
    pub(super) mode: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportAsmrWorkResult {
    pub(super) work: AsmrWork,
    pub(super) mode: String,
    pub(super) source_removed: bool,
    pub(super) warning: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewAsmrImportInput {
    pub(super) source_path: String,
    pub(super) rj_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AsmrImportPreview {
    pub(super) source_path: String,
    pub(super) rj_id: String,
    pub(super) already_exists: bool,
    pub(super) file_count: u64,
    pub(super) folder_count: u64,
    pub(super) total_size: u64,
    pub(super) audio_count: u64,
    pub(super) subtitle_count: u64,
    pub(super) image_count: u64,
    pub(super) other_count: u64,
    pub(super) associated_subtitle_count: u64,
    pub(super) default_folder: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateAsmrWorkInput {
    pub(super) rj_id: String,
    pub(super) title: String,
    pub(super) circle: String,
    pub(super) voice_actors: Vec<String>,
    pub(super) tags: Vec<String>,
    pub(super) status: String,
    pub(super) favorite: bool,
    pub(super) rating: Option<u8>,
    pub(super) note: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListAsmrFolderInput {
    pub(super) rj_id: String,
    pub(super) folder_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateAsmrPlaybackInput {
    pub(super) rj_id: String,
    pub(super) audio_path: String,
    pub(super) position_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpsertAsmrDictionaryInput {
    pub(super) kind: String,
    pub(super) old_value: Option<String>,
    pub(super) value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteAsmrDictionaryInput {
    pub(super) kind: String,
    pub(super) value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetAsmrCoverInput {
    pub(super) rj_id: String,
    pub(super) relative_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadAsmrTextFileInput {
    pub(super) rj_id: String,
    pub(super) relative_path: String,
}
