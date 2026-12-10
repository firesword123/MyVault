use super::files::{
    asmr_file_kind, find_first_image_file, frontend_absolute_path, should_hide_work_file,
    stage_import_source, supported_image_format, validate_import_source, AsmrImportMode,
    StagedTransfer,
};
use super::migration::{
    archive_misrouted_root_metadata_at, indexed_legacy_cover_name, legacy_cover_has_user_copy,
    migrate_legacy_cover_storage_at, repair_0_1_9_work_paths,
};
use super::reconcile_asmr_index_at;
use super::types::{AsmrDictionaries, AsmrIndex, AsmrWork};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn sample_work() -> AsmrWork {
    AsmrWork {
        rj_id: "RJ123".to_string(),
        title: "Work".to_string(),
        circle: String::new(),
        voice_actors: Vec::new(),
        tags: Vec::new(),
        status: "new".to_string(),
        favorite: false,
        rating: None,
        note: String::new(),
        work_dir: "RJ123".to_string(),
        files_dir: "RJ123".to_string(),
        cover_path: Some("RJ123/_Cover.png".to_string()),
        thumbnail_path: Some("_MyVault/Index/DL_ASMR/Thumbnails/RJ123.jpg".to_string()),
        last_opened_folder: None,
        last_played_audio_path: None,
        last_position_ms: 0,
        imported_at: 1,
        updated_at: 1,
    }
}

fn sample_index() -> AsmrIndex {
    AsmrIndex {
        version: 2,
        works: vec![sample_work()],
        dictionaries: AsmrDictionaries::default(),
    }
}

fn temp_root(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("myvault-asmr-{label}-{}", uuid::Uuid::new_v4()))
}

fn write_test_image(path: &Path, format: image::ImageFormat, size: u32) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    image::DynamicImage::new_rgba8(size, size)
        .save_with_format(path, format)
        .unwrap();
}

#[test]
fn detects_supported_images_from_contents_instead_of_extension() {
    let root = temp_root("image-header");
    let disguised_webp = root.join("cover.jpg");
    write_test_image(&disguised_webp, image::ImageFormat::WebP, 2);

    assert_eq!(
        supported_image_format(&disguised_webp),
        Some(image::ImageFormat::WebP)
    );
    assert_eq!(asmr_file_kind(&disguised_webp), "image");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn first_cover_scan_is_sorted_and_prefers_the_current_directory() {
    let root = temp_root("cover-scan");
    write_test_image(
        &root.join("nested/00-nested.png"),
        image::ImageFormat::Png,
        2,
    );
    write_test_image(&root.join("20-cover.png"), image::ImageFormat::Png, 2);
    write_test_image(&root.join("10-cover.png"), image::ImageFormat::Png, 2);

    assert_eq!(
        find_first_image_file(&root).unwrap(),
        Some(root.join("10-cover.png"))
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn only_proven_duplicate_or_indexed_legacy_covers_are_removable() {
    assert_eq!(
        indexed_legacy_cover_name("DL_ASMR/RJ123/_Cover.jpg", "RJ123").as_deref(),
        Some("_Cover.jpg")
    );
    assert!(indexed_legacy_cover_name("DL_ASMR/RJ123/user-cover.jpg", "RJ123").is_none());
    assert!(indexed_legacy_cover_name("DL_ASMR/RJ999/_Cover.jpg", "RJ123").is_none());

    let duplicate_root = temp_root("duplicate-cover");
    let original = duplicate_root.join("RJ123.jpg");
    let legacy = duplicate_root.join("_Cover.jpg");
    write_test_image(&original, image::ImageFormat::WebP, 2);
    fs::copy(&original, &legacy).unwrap();
    assert!(legacy_cover_has_user_copy(&duplicate_root, &legacy).unwrap());

    let unique_root = temp_root("unique-cover");
    let unique_legacy = unique_root.join("_Cover.png");
    write_test_image(&unique_legacy, image::ImageFormat::Png, 3);
    assert!(!legacy_cover_has_user_copy(&unique_root, &unique_legacy).unwrap());

    let _ = fs::remove_dir_all(duplicate_root);
    let _ = fs::remove_dir_all(unique_root);
}

#[test]
fn cover_migration_removes_owned_files_and_preserves_ambiguous_user_data() {
    let root = temp_root("cover-migration");
    let work_dir = root.join("DL_ASMR/RJ123");
    let original = work_dir.join("RJ123.jpg");
    let indexed_legacy = work_dir.join("_Cover.jpg");
    let ambiguous_legacy = work_dir.join("_Cover.png");
    let thumbnail = root.join("_MyVault/Index/DL_ASMR/Thumbnails/RJ123.jpg");
    write_test_image(&original, image::ImageFormat::WebP, 2);
    fs::copy(&original, &indexed_legacy).unwrap();
    write_test_image(&ambiguous_legacy, image::ImageFormat::Png, 3);
    write_test_image(&thumbnail, image::ImageFormat::Jpeg, 2);

    let mut index = sample_index();
    index.works[0].work_dir = "DL_ASMR/RJ123".to_string();
    index.works[0].files_dir = "DL_ASMR/RJ123".to_string();
    index.works[0].cover_path = Some("DL_ASMR/RJ123/_Cover.jpg".to_string());
    let report = migrate_legacy_cover_storage_at(&root, &mut index)
        .unwrap()
        .unwrap();

    assert!(original.is_file());
    assert!(!indexed_legacy.exists());
    assert!(ambiguous_legacy.is_file());
    assert!(!thumbnail.exists());
    assert!(index.works[0].cover_path.is_none());
    assert!(index.works[0].thumbnail_path.is_none());
    assert_eq!(
        report.removed_legacy_covers,
        vec!["DL_ASMR/RJ123/_Cover.jpg".to_string()]
    );
    assert_eq!(
        report.preserved_ambiguous_covers,
        vec!["DL_ASMR/RJ123/_Cover.png".to_string()]
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn ordinary_work_files_are_classified_instead_of_filtered() {
    let root = temp_root("ordinary-file");
    fs::create_dir_all(&root).unwrap();
    let readme = root.join("readme.txt");
    let archive = root.join("resources.zip");
    fs::write(&readme, "readme").unwrap();
    fs::write(&archive, "archive").unwrap();
    assert_eq!(asmr_file_kind(&readme), "file");
    assert_eq!(asmr_file_kind(&archive), "file");
    assert!(should_hide_work_file("_Work.json"));
    assert!(!should_hide_work_file("_Work.json.bak"));
    assert!(!should_hide_work_file("_Cover.jpg"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn move_import_staging_renames_the_source_on_the_same_volume() {
    let root = temp_root("move-import");
    let source = root.join("source/RJ123");
    let staging = root.join("data/_MyVault/Importing/RJ123");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("track.flac"), "media").unwrap();

    let transfer = stage_import_source(&source, &staging, AsmrImportMode::Move).unwrap();

    assert!(transfer == StagedTransfer::Renamed);
    assert!(!source.exists());
    assert!(staging.join("track.flac").is_file());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn import_source_cannot_overlap_the_data_root() {
    let root = temp_root("import-overlap");
    let data_root = root.join("data");
    let managed_source = data_root.join("DL_ASMR/RJ123");
    fs::create_dir_all(&managed_source).unwrap();

    assert!(validate_import_source(&data_root, &managed_source).is_err());
    assert!(validate_import_source(&managed_source, &data_root).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn reconcile_removes_deleted_works_from_the_index() {
    let root = temp_root("reconcile-delete");
    fs::create_dir_all(root.join("DL_ASMR")).unwrap();
    let mut index = sample_index();
    index.works[0].work_dir = "DL_ASMR/RJ123".to_string();
    index.works[0].files_dir = "DL_ASMR/RJ123".to_string();

    reconcile_asmr_index_at(&root, &mut index).unwrap();

    assert!(index.works.is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn reconcile_tracks_a_work_moved_inside_dl_asmr() {
    let root = temp_root("reconcile-move");
    let moved = root.join("DL_ASMR/Archive/RJ123");
    fs::create_dir_all(&moved).unwrap();
    let mut index = sample_index();
    index.works[0].work_dir = "DL_ASMR/RJ123".to_string();
    index.works[0].files_dir = "DL_ASMR/RJ123".to_string();
    fs::write(
        moved.join("_Work.json"),
        serde_json::to_string_pretty(&index.works[0]).unwrap(),
    )
    .unwrap();

    reconcile_asmr_index_at(&root, &mut index).unwrap();

    assert_eq!(index.works.len(), 1);
    assert_eq!(index.works[0].work_dir, "DL_ASMR/Archive/RJ123");
    assert_eq!(index.works[0].files_dir, "DL_ASMR/Archive/RJ123");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn repairs_paths_written_by_0_1_9() {
    let mut index = sample_index();
    assert_eq!(
        repair_0_1_9_work_paths(&mut index),
        vec!["RJ123".to_string()]
    );
    let work = &index.works[0];
    assert_eq!(work.work_dir, "DL_ASMR/RJ123");
    assert_eq!(work.files_dir, "DL_ASMR/RJ123");
    assert_eq!(work.cover_path.as_deref(), Some("DL_ASMR/RJ123/_Cover.png"));
    assert!(repair_0_1_9_work_paths(&mut index).is_empty());
}

#[test]
fn archives_only_safe_misrouted_root_metadata() {
    let root = temp_root("repair");
    fs::create_dir_all(root.join("DL_ASMR/RJ123")).unwrap();
    fs::create_dir_all(root.join("RJ123")).unwrap();
    fs::write(root.join("RJ123/_Work.json"), "wrong path metadata").unwrap();
    fs::write(root.join("RJ123/_Work.json.bak"), "older metadata").unwrap();

    let archived = archive_misrouted_root_metadata_at(&root, &sample_index()).unwrap();
    assert_eq!(archived, vec!["RJ123".to_string()]);
    assert!(!root.join("RJ123").exists());
    assert!(root
        .join("_MyVault/Backups/Repair-0.1.10/UnexpectedRootWorkMetadata/RJ123/_Work.json")
        .is_file());
    assert!(root
        .join("_MyVault/Backups/Repair-0.1.10/UnexpectedRootWorkMetadata/RJ123/_Work.json.bak")
        .is_file());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn preserves_a_misrouted_directory_if_it_contains_user_data() {
    let root = temp_root("unsafe-repair");
    fs::create_dir_all(root.join("DL_ASMR/RJ123")).unwrap();
    fs::create_dir_all(root.join("RJ123")).unwrap();
    fs::write(root.join("RJ123/_Work.json"), "metadata").unwrap();
    fs::write(root.join("RJ123/audio.flac"), "user data").unwrap();

    assert!(archive_misrouted_root_metadata_at(&root, &sample_index())
        .unwrap()
        .is_empty());
    assert!(root.join("RJ123/audio.flac").is_file());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn strips_windows_verbatim_prefixes_from_frontend_paths() {
    assert_eq!(
        frontend_absolute_path(Path::new(r"\\?\E:\MyVaultData\DL_ASMR\track.mp3")),
        r"E:\MyVaultData\DL_ASMR\track.mp3"
    );
    assert_eq!(
        frontend_absolute_path(Path::new(r"\\?\UNC\server\share\track.mp3")),
        r"\\server\share\track.mp3"
    );
}
