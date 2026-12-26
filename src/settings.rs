//! 设置持久化：%APPDATA%/Sue-Paper/settings.json

use std::fs;
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use sue_paper::tone::Tone;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_FILE_NOT_FOUND, GENERIC_READ, GENERIC_WRITE,
    HANDLE,
};
use windows::Win32::Storage::FileSystem::{
    FileDispositionInfo, FileIdInfo, GetFileInformationByHandleEx, MoveFileExW, ReOpenFile,
    ReplaceFileW, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, MOVEFILE_WRITE_THROUGH,
};

use crate::locale::{self, Language};
use crate::schedule_clock::ScheduleSettings;
use crate::texture::TextureKind;

#[derive(Debug)]
pub enum SettingsError {
    ChangedOnDisk,
    RecoveryRequired(PathBuf),
    Io(io::Error),
}

impl From<io::Error> for SettingsError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Settings {
    pub enabled: bool,
    pub texture: TextureKind,
    /// Tenths of a percent, so each UI point adds exactly 0.3% opacity.
    #[serde(rename = "intensity", serialize_with = "serialize_opacity")]
    pub opacity_tenths: u32,
    pub tone: Tone,
    // Keep unedited papers and future fields intact on every settings write.
    #[serde(
        rename = "paperFinishes",
        skip_serializing_if = "serde_json::Map::is_empty"
    )]
    pub paper_finishes: serde_json::Map<String, serde_json::Value>,
    /// 排除列表：进程可执行文件名（小写），如 "photoshop.exe"
    pub exclusions: Vec<String>,
    /// 用户选定的界面语言。缺省时跟随系统 UI 语言。
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "locale::serialize_language"
    )]
    pub language: Option<Language>,
    pub schedule: ScheduleSettings,
    // Exact bytes last loaded or successfully written. None means the file
    // was absent, which is distinct from an empty or damaged document.
    #[serde(skip)]
    original: Option<Vec<u8>>,
}

fn serialize_opacity<S: serde::Serializer>(tenths: &u32, serializer: S) -> Result<S::Ok, S::Error> {
    if tenths.is_multiple_of(10) {
        serializer.serialize_u32(tenths / 10)
    } else {
        serializer.serialize_f64(f64::from(*tenths) / 10.0)
    }
}

// Work from the JSON token. A rounded f64 cannot tell 20 apart from
// 20.000000000000000001. Accept equivalent decimals and exponents exactly.
fn exact_tenths(value: &serde_json::Value) -> Option<u32> {
    let number = value.as_number()?.as_str();
    let (mantissa, exponent) = number.split_once(['e', 'E']).unwrap_or((number, "0"));
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = format!("{whole}{fraction}");
    let significant = digits.trim_end_matches('0');
    if significant.is_empty() || significant == "-" {
        return Some(0);
    }
    let shift = exponent
        .parse::<i64>()
        .ok()?
        .checked_sub(fraction.len() as i64)?
        .checked_add((digits.len() - significant.len()) as i64 + 1)?;
    let factor = 10u32.checked_pow(shift.try_into().ok()?)?;
    significant
        .parse::<u32>()
        .ok()?
        .checked_mul(factor)
        .filter(|v| *v <= 300)
}

impl<'de> Deserialize<'de> for Settings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        let fields = value
            .as_object()
            .ok_or_else(|| serde::de::Error::custom("expected a settings object"))?;
        let mut settings = Self::default();
        if let Some(value) = fields.get("enabled").and_then(|v| v.as_bool()) {
            settings.enabled = value;
        }
        if let Some(value) = fields
            .get("texture")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
        {
            settings.texture = value;
        }
        if let Some(value) = fields.get("intensity").and_then(exact_tenths) {
            settings.opacity_tenths = value;
        }
        if let Some(value) = fields
            .get("tone")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
        {
            settings.tone = value;
        }
        if let Some(names) = fields.get("exclusions").and_then(|v| v.as_array()) {
            settings.exclusions = names
                .iter()
                .filter_map(|name| name.as_str().map(str::to_owned))
                .collect();
        }
        if let Some(papers) = fields.get("paperFinishes").and_then(|v| v.as_object()) {
            settings.paper_finishes = papers.clone();
        }
        settings.language = fields
            .get("language")
            .and_then(|v| locale::deserialize_language(v.clone()).ok())
            .flatten();
        if let Some(value) = fields.get("schedule") {
            settings.schedule = ScheduleSettings::from_document(value);
        }
        Ok(settings)
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            texture: TextureKind::ClassicMatte,
            opacity_tenths: 200,
            tone: Tone::Original,
            paper_finishes: Default::default(),
            exclusions: Vec::new(),
            language: None,
            schedule: ScheduleSettings::default(),
            original: None,
        }
    }
}

#[cfg(not(test))]
fn app_data() -> PathBuf {
    std::env::var("APPDATA")
        .unwrap_or_else(|_| ".".to_string())
        .into()
}

#[cfg(test)]
fn app_data() -> PathBuf {
    std::env::temp_dir().join(format!(
        "mattepulp-test-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ))
}

/// 现有设置目录：%APPDATA%/Sue-Paper（APPDATA 缺失时相对当前目录）。
/// 单实例锁也以该目录为身份，与 settings.json 的解析保持一致。
pub(crate) fn settings_dir() -> PathBuf {
    app_data().join("Sue-Paper")
}

fn settings_path() -> PathBuf {
    settings_dir().join("settings.json")
}

fn legacy_settings_path() -> PathBuf {
    app_data().join("paperman-rs").join("settings.json")
}

impl Settings {
    pub fn load() -> Result<(Self, bool), SettingsError> {
        Self::load_from_paths(&settings_path(), &legacy_settings_path())
    }

    fn load_from_paths(current: &Path, legacy: &Path) -> Result<(Self, bool), SettingsError> {
        if let Some(bytes) = read_optional(current)? {
            let (mut settings, repaired) = decode(&bytes);
            settings.original = Some(bytes);
            return Ok((settings, repaired));
        }
        if let Some(bytes) = read_optional(legacy)? {
            let (mut settings, repaired) = decode(&bytes);
            // A failed migration leaves the legacy file authoritative.
            if !repaired {
                settings.save_to_path(current)?;
            }
            return Ok((settings, repaired));
        }
        Ok((Self::default(), false))
    }

    pub fn update(&mut self, edit: impl FnOnce(&mut Self)) -> Result<bool, SettingsError> {
        self.update_at(&settings_path(), edit)
    }

    fn update_at(
        &mut self,
        path: &Path,
        edit: impl FnOnce(&mut Self),
    ) -> Result<bool, SettingsError> {
        let mut next = self.clone();
        edit(&mut next);
        next = next.normalized();
        if next == *self {
            self.check_original(path)?;
            return Ok(false);
        }
        next.save_to_path(path)?;
        *self = next;
        Ok(true)
    }

    fn check_original(&self, path: &Path) -> Result<(), SettingsError> {
        if read_optional(path)? != self.original {
            return Err(SettingsError::ChangedOnDisk);
        }
        Ok(())
    }

    fn save_to_path(&mut self, path: &Path) -> Result<(), SettingsError> {
        let text = serde_json::to_vec_pretty(self).map_err(io::Error::other)?;

        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        self.check_original(path)?;
        if let Some(expected) = &self.original {
            if decode(expected).1 {
                preserve_original(path, expected)?;
            }
            with_backup(path, |backup| {
                let pin = self.install_candidate(path, &text, Some(backup))?;
                check_replacement(path, backup, expected, &text, pin)
            })?;
        } else {
            self.install_candidate(path, &text, None)?;
        }
        self.original = Some(text);
        Ok(())
    }

    fn install_candidate(
        &self,
        path: &Path,
        text: &[u8],
        backup: Option<&Path>,
    ) -> Result<fs::File, SettingsError> {
        let (temp, mut file) = create_candidate(path, open_exclusive)?;
        let prepare = (|| -> Result<_, SettingsError> {
            file.write_all(text)?;
            file.sync_all()?;
            self.check_original(path)?;
            Ok(pin_identity(&file)?)
        })();
        let pin = prepare.inspect_err(|_| {
            let _ = mark_for_deletion(&file);
        })?;
        drop(file);

        #[cfg(test)]
        if let Some(inject) = BEFORE_INSTALL.take() {
            inject(path);
        }
        let result = match backup {
            None => install_new(&temp, path),
            Some(backup) => replace_file(path, &temp, backup),
        };
        result.inspect_err(|_| {
            // Even the temporary name may have been reused after a failed move.
            let _ = remove_if_matching(&temp, text, Some(&pin));
        })?;
        Ok(pin)
    }

    fn normalized(mut self) -> Self {
        if self.opacity_tenths > 300 {
            self.opacity_tenths = Self::default().opacity_tenths;
        }
        self.exclusions = self
            .exclusions
            .into_iter()
            .map(|name| name.trim().to_lowercase())
            .filter(|name| !name.is_empty())
            .collect();
        self.exclusions.sort_unstable();
        self.exclusions.dedup();
        self
    }

    /// Adds `name`, or removes it when it is already stored.
    /// Refuses to add this process's own file name. An existing own-process entry can still be removed.
    pub fn toggle_exclusion(&mut self, name: &str, own: Option<&str>) -> bool {
        if let Some(index) = self.exclusions.iter().position(|entry| entry == name) {
            self.exclusions.remove(index);
            return true;
        }
        if own == Some(name) {
            return false;
        }
        self.exclusions.push(name.to_string());
        true
    }
}

#[cfg(test)]
thread_local! {
    pub(crate) static BEFORE_INSTALL: std::cell::Cell<Option<fn(&Path)>> = const { std::cell::Cell::new(None) };
    static FAIL_FILE_ID: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static BEFORE_RESTORE: std::cell::Cell<Option<fn(&Path)>> = const { std::cell::Cell::new(None) };
}

fn open_exclusive(temp: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(GENERIC_WRITE.0 | DELETE.0)
        .share_mode(0)
        .open(temp)
}

// Cleanup can leave an unverified file behind. Move on to a fresh name
// even across failed saves. Exclusive creation also handles PID reuse.
fn create_candidate(
    path: &Path,
    mut open: impl FnMut(&Path) -> io::Result<fs::File>,
) -> io::Result<(PathBuf, fs::File)> {
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT: AtomicU32 = AtomicU32::new(0);
    let pid = std::process::id();
    let mut retries = 64;
    loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let temp = path.with_extension(format!("{pid}.{id}.tmp"));
        match open(&temp) {
            Ok(file) => return Ok((temp, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && retries > 0 => retries -= 1,
            Err(e) => return Err(e),
        }
    }
}

// Reserve an empty directory: ReplaceFileW may overwrite a pre-existing
// backup name. Never reuse a recovery left by a failed or interrupted save.
fn with_backup(
    path: &Path,
    install: impl FnOnce(&Path) -> Result<(), SettingsError>,
) -> Result<(), SettingsError> {
    for index in 1u64.. {
        let dir = path.with_extension(format!("recovery-{index}"));
        match fs::create_dir(&dir) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
        let backup = dir.join("settings.json");
        let result = install(&backup);
        // Only remove an empty directory. A displaced file may be the sole copy.
        let _ = fs::remove_dir(dir);
        return result;
    }
    unreachable!()
}

fn check_replacement(
    path: &Path,
    backup: &Path,
    expected: &[u8],
    candidate: &[u8],
    pin: fs::File,
) -> Result<(), SettingsError> {
    let recovery = || SettingsError::RecoveryRequired(backup.into());
    // Compare the file actually displaced, not another preflight read.
    if remove_if_matching(backup, expected, None).map_err(|_| recovery())? {
        return Ok(());
    }
    #[cfg(test)]
    if let Some(inject) = BEFORE_RESTORE.take() {
        inject(path);
    }
    // Require both the same file and unmodified contents.
    if !remove_if_matching(path, candidate, Some(&pin)).map_err(|_| recovery())? {
        return Err(recovery());
    }
    // FileDispositionInfo takes effect when the last handle closes.
    drop(pin);
    install_new(backup, path).map_err(|_| recovery())?;
    Err(SettingsError::ChangedOnDisk)
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn install_new(from: &Path, to: &Path) -> Result<(), SettingsError> {
    unsafe {
        MoveFileExW(
            PCWSTR(wide(from).as_ptr()),
            PCWSTR(wide(to).as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|e| {
        if e.code() == ERROR_ALREADY_EXISTS.to_hresult()
            || e.code() == ERROR_FILE_EXISTS.to_hresult()
        {
            SettingsError::ChangedOnDisk
        } else {
            SettingsError::Io(io::Error::other(e))
        }
    })
}

fn replace_file(path: &Path, temp: &Path, backup: &Path) -> Result<(), SettingsError> {
    let result = unsafe {
        ReplaceFileW(
            PCWSTR(wide(path).as_ptr()),
            PCWSTR(wide(temp).as_ptr()),
            PCWSTR(wide(backup).as_ptr()),
            Default::default(),
            None,
            None,
        )
    }
    .map_err(|e| {
        if e.code() == ERROR_FILE_NOT_FOUND.to_hresult() {
            SettingsError::ChangedOnDisk
        } else {
            SettingsError::Io(io::Error::other(e))
        }
    });
    if result.is_err() {
        // ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 can leave just the backup.
        let recovery = || SettingsError::RecoveryRequired(backup.into());
        if backup.try_exists().map_err(|_| recovery())? {
            install_new(backup, path).map_err(|_| recovery())?;
        }
    }
    result
}

// ReplaceFileW opens the replacement without sharing. Retain only attribute
// access, sharing all data and delete access, to pin the file ID across the
// rename without keeping the writer open or reopening a possibly reused name.
fn pin_identity(file: &fs::File) -> io::Result<fs::File> {
    unsafe {
        let handle = ReOpenFile(
            HANDLE(file.as_raw_handle()),
            FILE_READ_ATTRIBUTES.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            Default::default(),
        )
        .map_err(io::Error::other)?;
        Ok(fs::File::from_raw_handle(handle.0))
    }
}

fn file_id(file: &fs::File) -> io::Result<FILE_ID_INFO> {
    #[cfg(test)]
    if FAIL_FILE_ID.take() {
        return Err(io::Error::other("file ID unavailable"));
    }
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle()),
            FileIdInfo,
            std::ptr::from_mut(&mut id).cast(),
            std::mem::size_of_val(&id) as u32,
        )
    }
    .map_err(io::Error::other)?;
    if id.FileId == Default::default() {
        return Err(io::Error::other("missing file ID"));
    }
    Ok(id)
}

// Read and mark for deletion on the same exclusive handle. A path-based
// remove after a read would reintroduce the race during rollback.
fn remove_if_matching(path: &Path, expected: &[u8], pin: Option<&fs::File>) -> io::Result<bool> {
    let mut file = fs::OpenOptions::new()
        .access_mode(GENERIC_READ.0 | DELETE.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .share_mode(0)
        .open(path)?;
    if let Some(pin) = pin {
        if file_id(pin)? != file_id(&file)? {
            return Ok(false);
        }
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    if bytes != expected {
        return Ok(false);
    }
    mark_for_deletion(&file)?;
    Ok(true)
}

fn mark_for_deletion(file: &fs::File) -> io::Result<()> {
    let delete = FILE_DISPOSITION_INFO {
        DeleteFile: true.into(),
    };
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            std::ptr::from_ref(&delete).cast(),
            std::mem::size_of_val(&delete) as u32,
        )
    }
    .map_err(io::Error::other)
}

fn read_optional(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

// Compare only supplied fields, before normalizing process names. Missing keys
// are valid in older files, and JSON 20.0 and 20 represent the same opacity.
fn decode(bytes: &[u8]) -> (Settings, bool) {
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_slice(bytes) else {
        return (Settings::default(), true);
    };
    let settings: Settings = serde_json::from_value(fields.clone().into()).unwrap_or_default();
    let clean = serde_json::to_value(&settings).unwrap_or_default();
    let repaired = fields.iter().any(|(key, value)| match key.as_str() {
        "paperFinishes" if value.as_object().is_some_and(|m| m.is_empty()) => false,
        "intensity" => exact_tenths(value).is_none(),
        "schedule" => value.as_object().is_none_or(|rules| {
            rules
                .iter()
                .any(|(name, field)| clean[key].get(name) != Some(field))
        }),
        "language" if value.is_null() => false,
        _ => clean.get(key) != Some(value),
    });
    (settings.normalized(), repaired)
}

// Never replace the only copy of unreadable or partially recovered input.
// Use exclusive creation so a later recovery cannot overwrite an earlier one.
fn preserve_original(path: &Path, bytes: &[u8]) -> io::Result<()> {
    for index in 1u64.. {
        let backup = path.with_extension(format!("recovery-{index}.json"));
        match std::fs::File::create_new(&backup) {
            Ok(mut file) => {
                file.write_all(bytes)?;
                return file.sync_all();
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if std::fs::read(&backup).is_ok_and(|saved| saved == bytes) {
                    return Ok(());
                }
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

#[cfg(test)]
pub(crate) fn block_replacement(path: &Path) -> fs::File {
    fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::locale::Language;

    const RESTORED: &[u8] = b"{\r\n  \"enabled\": false, \"intensity\": 15.7\r\n}\r\n";

    fn restore_external(path: &Path) {
        let external = path.with_extension("external");
        fs::write(&external, RESTORED).unwrap();
        fs::rename(external, path).unwrap();
    }

    #[test]
    fn commit_boundary_rejects_replacement_creation_and_deletion_then_retries() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        for (exists, removed) in [(true, false), (false, false), (true, true)] {
            if exists {
                fs::write(&path, b"{}").unwrap();
            }
            let (mut settings, _) = Settings::load().unwrap();
            let saved = settings.clone();
            BEFORE_INSTALL.set(Some(if removed {
                |path| fs::remove_file(path).unwrap()
            } else {
                restore_external
            }));
            assert!(matches!(
                settings.update(|s| s.tone = Tone::LightWarm),
                Err(SettingsError::ChangedOnDisk)
            ));
            assert_eq!(settings, saved);
            assert_eq!(
                read_optional(&path).unwrap().as_deref(),
                (!removed).then_some(RESTORED)
            );
            assert_eq!(
                fs::read_dir(settings_dir()).unwrap().count(),
                usize::from(!removed)
            );
            let (mut reloaded, repaired) = Settings::load().unwrap();
            assert!(!repaired);
            assert!(reloaded.update(|s| s.tone = Tone::LightWarm).unwrap());
            assert_eq!(reloaded.enabled, removed);
            assert_eq!(Settings::load().unwrap(), (reloaded, false));
            fs::remove_file(&path).unwrap();
            assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 0);
        }
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn candidate_creation_retries_only_name_collisions() {
        fs::create_dir_all(settings_dir()).unwrap();
        let mut occupied = None;
        let (temp, file) = create_candidate(&settings_path(), |path| {
            if occupied.is_none() {
                fs::write(path, b"unrelated").unwrap();
                occupied = Some(path.to_owned());
            }
            open_exclusive(path)
        })
        .unwrap();
        drop(file);
        let occupied = occupied.unwrap();
        assert_ne!(temp, occupied);
        assert_eq!(fs::read(occupied).unwrap(), b"unrelated");
        let mut attempts = 0;
        let error = create_candidate(&settings_path(), |_| {
            attempts += 1;
            assert_eq!(attempts, 1);
            Err(io::ErrorKind::PermissionDenied.into())
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn blocked_replacement_cleans_up_and_retries_without_reloading() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        fs::write(&path, RESTORED).unwrap();
        let (mut settings, _) = Settings::load().unwrap();
        let saved = settings.clone();
        let lock = block_replacement(&path);
        assert!(matches!(
            settings.update(|s| s.tone = Tone::WarmPaper),
            Err(SettingsError::Io(_))
        ));
        assert_eq!(fs::read(&path).unwrap(), RESTORED);
        assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 1);
        assert_eq!(settings, saved);
        drop(lock);
        assert!(settings.update(|s| s.tone = Tone::WarmPaper).unwrap());
        assert_eq!(Settings::load().unwrap(), (settings, false));
        assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 1);
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn retry_after_failed_cleanup_preserves_unverified_candidate() {
        for failures in [1, 3] {
            fs::create_dir_all(settings_dir()).unwrap();
            let path = settings_path();
            fs::write(&path, RESTORED).unwrap();
            let (mut settings, _) = Settings::load().unwrap();
            let saved = settings.clone();
            let lock = block_replacement(&path);
            let edit = |s: &mut Settings| s.tone = Tone::WarmPaper;
            for _ in 0..failures {
                BEFORE_INSTALL.set(Some(|_| FAIL_FILE_ID.set(true)));
                assert!(matches!(settings.update(edit), Err(SettingsError::Io(_))));
                assert!(BEFORE_INSTALL.get().is_none());
                assert!(!FAIL_FILE_ID.get(), "cleanup did not query the file ID");
                assert_eq!(settings, saved);
                assert_eq!(fs::read(&path).unwrap(), RESTORED);
            }
            let orphans: Vec<_> = fs::read_dir(settings_dir())
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|p| p.extension().is_some_and(|ext| ext == "tmp"))
                .collect();
            assert_eq!(orphans.len(), failures);
            drop(lock);
            assert!(settings.update(edit).unwrap());
            assert_eq!(Settings::load().unwrap(), (settings, false));
            let bytes = fs::read(&path).unwrap();
            for orphan in orphans {
                assert_eq!(fs::read(orphan).unwrap(), bytes);
            }
            assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), failures + 1);
            fs::remove_dir_all(app_data()).unwrap();
        }
    }

    #[test]
    fn rollback_keeps_an_independent_copy_of_the_candidate() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        fs::write(&path, b"{}").unwrap();
        let (mut settings, _) = Settings::load().unwrap();
        BEFORE_INSTALL.set(Some(|path| {
            restore_external(path);
            fs::hard_link(path, path.with_extension("b")).unwrap();
        }));
        BEFORE_RESTORE.set(Some(|path| {
            let third = path.with_extension("third");
            fs::write(&third, fs::read(path).unwrap()).unwrap();
            fs::hard_link(&third, path.with_extension("c")).unwrap();
            // Move the open candidate aside first. Windows may reject a
            // rename over an open destination even with delete sharing.
            fs::rename(path, path.with_extension("candidate")).unwrap();
            fs::rename(third, path).unwrap();
        }));
        let result = settings.update(|s| s.tone = Tone::WarmPaper);
        let Err(SettingsError::RecoveryRequired(original)) = result else {
            panic!("expected recovery path for B, got {result:?}");
        };
        assert_eq!(settings.tone, Tone::Original);
        assert_eq!(fs::read(&original).unwrap(), RESTORED);
        assert_eq!(Settings::load().unwrap().0.tone, Tone::WarmPaper);
        // Verify both names still refer to the original files, even for equal bytes.
        fs::write(path.with_extension("b"), b"B").unwrap();
        fs::write(path.with_extension("c"), b"C").unwrap();
        assert_eq!(fs::read(original).unwrap(), b"B");
        assert_eq!(fs::read(path).unwrap(), b"C");
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn rollback_without_identity_keeps_both_files_and_reports_recovery() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        fs::write(&path, b"{}").unwrap();
        let (mut settings, _) = Settings::load().unwrap();
        BEFORE_INSTALL.set(Some(restore_external));
        BEFORE_RESTORE.set(Some(|_| FAIL_FILE_ID.set(true)));
        let Err(SettingsError::RecoveryRequired(original)) = settings.update(|s| s.enabled = false)
        else {
            panic!("missing recovery notice");
        };
        assert!(settings.enabled);
        assert!(!Settings::load().unwrap().0.enabled);
        assert_eq!(fs::read(original).unwrap(), RESTORED);
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn rollback_keeps_a_third_version_and_the_displaced_original() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        fs::write(&path, b"{}").unwrap();
        let (mut settings, _) = Settings::load().unwrap();
        BEFORE_INSTALL.set(Some(restore_external));
        const THIRD: &[u8] = br#"{"intensity":7}"#;
        BEFORE_RESTORE.set(Some(|path| fs::write(path, THIRD).unwrap()));
        let Err(SettingsError::RecoveryRequired(original)) = settings.update(|s| s.enabled = false)
        else {
            panic!("expected recovery notice with the original path");
        };
        assert!(settings.enabled);
        assert_eq!(fs::read(&path).unwrap(), THIRD);
        assert_eq!(fs::read(&original).unwrap(), RESTORED);
        let (mut reloaded, _) = Settings::load().unwrap();
        assert!(reloaded.update(|s| s.tone = Tone::WarmPaper).unwrap());
        assert_eq!(fs::read(original).unwrap(), RESTORED);
        assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 2);
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn restart_after_precision_conflict_preserves_bytes_only_when_needed() {
        fs::create_dir_all(settings_dir()).unwrap();
        let path = settings_path();
        for number in ["20", "20.0", "2.000e1", "157e-1", "0.3", "30.00", "-0.0"] {
            fs::write(&path, format!(r#"{{"intensity":{number}}}"#)).unwrap();
            let (mut settings, repaired) = Settings::load().unwrap();
            assert!(!repaired, "{number}");
            settings.update(|s| s.tone = Tone::WarmPaper).unwrap();
            assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 1, "{number}");
        }
        let (mut settings, _) = Settings::load().unwrap();
        let precise = br#"{"intensity":20.000000000000000001,"enabled":false}"#;
        fs::write(&path, precise).unwrap();
        assert!(matches!(
            settings.update(|s| s.tone = Tone::LightWarm),
            Err(SettingsError::ChangedOnDisk)
        ));
        let (mut reloaded, repaired) = Settings::load().unwrap();
        assert!(repaired);
        assert!(reloaded.update(|s| s.tone = Tone::LightWarm).unwrap());
        assert!(!reloaded.enabled);
        assert_eq!(Settings::load().unwrap(), (reloaded, false));
        assert_eq!(
            fs::read(path.with_extension("recovery-1.json")).unwrap(),
            precise
        );
        assert_eq!(fs::read_dir(settings_dir()).unwrap().count(), 2);
        fs::remove_dir_all(app_data()).unwrap();
    }

    #[test]
    fn external_restore_blocks_stale_tone_change() {
        let dir = std::env::temp_dir().join(format!("mattepulp-restore-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let legacy = dir.join("legacy.json");
        std::fs::write(&path, br#"{"tone":"Original","enabled":true}"#).unwrap();
        let (mut settings, _) = Settings::load_from_paths(&path, &legacy).unwrap();
        let restored = br#"{"enabled":false,"intensity":15.7,"language":"en","exclusions":["notes.exe"],"schedule":{"timed":true,"start":"22:00"}}"#;
        let saved = settings.clone();
        std::fs::write(&path, restored).unwrap();
        let edits: [fn(&mut Settings); 6] = [
            |s| s.tone = Tone::LightWarm,
            |s| s.enabled = false,
            |s| s.schedule.timed = true,
            |s| s.language = Some(Language::ZhHans),
            |s| s.exclusions.push("mail.exe".into()),
            |_| {},
        ];
        for edit in edits {
            assert!(matches!(
                settings.update_at(&path, edit),
                Err(SettingsError::ChangedOnDisk)
            ));
            assert_eq!(settings, saved);
            assert_eq!(std::fs::read(&path).unwrap(), restored);
        }

        let (mut reloaded, repaired) = Settings::load_from_paths(&path, &legacy).unwrap();
        assert!(!repaired);
        assert!(reloaded
            .update_at(&path, |s| s.tone = Tone::LightWarm)
            .unwrap());
        let (after, _) = Settings::load_from_paths(&path, &legacy).unwrap();
        assert_eq!(after.tone, Tone::LightWarm);
        assert_eq!(after.opacity_tenths, 157);
        assert_eq!(after.language, Some(Language::En));
        assert_eq!(after.exclusions, ["notes.exe"]);
        assert!(!after.enabled && after.schedule.timed);
        assert_eq!(after.schedule.start, "22:00");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn compare_raw_bytes_even_when_decoded_values_match() {
        let dir = std::env::temp_dir().join(format!("mattepulp-exact-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let legacy = dir.join("legacy.json");
        let original = br#"{"intensity":20}"#;
        std::fs::write(&path, original).unwrap();
        let (mut settings, _) = Settings::load_from_paths(&path, &legacy).unwrap();
        for restored in [
            r#"{"intensity":20.000000000000000001}"#,
            r#"{"intensity":20,"future":{"precision":0.123456789123456789}}"#,
            r#"{"intensity":20,"schedule":{"start":"21:00"}}"#,
        ] {
            std::fs::write(&path, restored).unwrap();
            assert!(matches!(
                settings.update_at(&path, |s| s.tone = Tone::WarmPaper),
                Err(SettingsError::ChangedOnDisk)
            ));
            assert_eq!(std::fs::read(&path).unwrap(), restored.as_bytes());
        }
        std::fs::remove_file(&path).unwrap();
        assert!(matches!(
            settings.save_to_path(&path),
            Err(SettingsError::ChangedOnDisk)
        ));
        assert!(!path.exists());
        let (mut first_run, _) = Settings::load_from_paths(&path, &legacy).unwrap();
        std::fs::write(&path, original).unwrap();
        assert!(matches!(
            first_run.save_to_path(&path),
            Err(SettingsError::ChangedOnDisk)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(settings
            .update_at(&path, |s| s.tone = Tone::WarmPaper)
            .unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn mixed_exclusions_keep_valid_names_and_original() {
        let dir = std::env::temp_dir().join(format!("mattepulp-mixed-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let original = br#"{"exclusions":["notes.exe",7]}"#;
        std::fs::write(&path, original).unwrap();
        let (mut settings, repaired) =
            Settings::load_from_paths(&path, &dir.join("legacy")).unwrap();
        assert!(repaired);
        assert_eq!(settings.exclusions, ["notes.exe"]);
        let lock = block_replacement(&path);
        assert!(matches!(
            settings.update_at(&path, |s| s.tone = Tone::WarmPaper),
            Err(SettingsError::Io(_))
        ));
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(settings.tone, Tone::Original);
        drop(lock);
        settings
            .update_at(&path, |s| s.tone = Tone::WarmPaper)
            .unwrap();
        let backup = std::fs::read(path.with_extension("recovery-1.json")).unwrap();
        assert!(!path.with_extension("recovery-2.json").exists());
        let restarted = Settings::load_from_paths(&path, &dir.join("legacy"))
            .unwrap()
            .0;
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(backup, original);
        assert_eq!(settings.exclusions, ["notes.exe"]);
        assert_eq!(restarted.exclusions, ["notes.exe"]);
    }

    #[test]
    fn finish_write_failure_then_retry_and_restart_preserve_legacy_fields() {
        use sue_paper::finish::{Appearance, Finish, Preset};
        let dir = std::env::temp_dir().join(format!("mattepulp-finishes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let legacy = dir.join("legacy.json");
        let old = r#"{"enabled":false,"intensity":20,"tone":"WarmPaper","exclusions":["reader.exe"],"schedule":{"timed":true},"paperFinishes":{"RicePaper":{"preset":"fine","future":true}}}"#;
        std::fs::write(&path, old).unwrap();
        let (mut saved, repaired) = Settings::load_from_paths(&path, &legacy).unwrap();
        assert!(!repaired);
        let before = saved.clone();
        let finish = Finish {
            preset: Preset::Custom,
            appearance: Appearance::Dark,
            custom: Some([81, 80, 90, 10, 25, 11]),
        };
        let edit = |s: &mut Settings| {
            assert!(finish.store(&mut s.paper_finishes, s.texture));
        };
        let lock = block_replacement(&path);
        assert!(saved.update_at(&path, edit).is_err());
        assert_eq!(before, saved);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
        drop(lock);
        assert!(saved.update_at(&path, edit).unwrap());
        let (mut restarted, repaired) = Settings::load_from_paths(&path, &legacy).unwrap();
        assert!(!repaired);
        assert_eq!(saved, restarted);
        let entry = restarted.paper_finishes.remove("ClassicMatte").unwrap();
        assert_eq!(Finish::read(&entry), finish);
        assert_eq!(
            serde_json::to_value(restarted).unwrap(),
            serde_json::to_value(before).unwrap()
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_fields_use_defaults() {
        let settings: Settings = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(!settings.enabled);
        assert_eq!(settings.texture, TextureKind::ClassicMatte);
        assert_eq!(settings.opacity_tenths, 200);
        assert_eq!(settings.language, None);
        assert_eq!(settings.schedule, ScheduleSettings::default());
    }

    #[test]
    fn unknown_texture_preserves_other_settings() {
        let text = r#"{"enabled":false,"texture":"FutureTexture","intensity":25,"exclusions":[" Foo.EXE "],"language":"en","future":true}"#;
        let settings = serde_json::from_str::<Settings>(text)
            .map(Settings::normalized)
            .unwrap_or_default();
        assert!(!settings.enabled);
        assert_eq!(settings.texture, TextureKind::ClassicMatte);
        assert_eq!(settings.opacity_tenths, 250);
        assert_eq!(settings.exclusions, ["foo.exe"]);
        assert_eq!(settings.language, Some(Language::En));
    }

    #[test]
    fn invalid_fields_fall_back_independently() {
        for field in ["enabled", "texture", "intensity", "exclusions", "language"] {
            let mut value = serde_json::json!({
                "enabled": false, "texture": "Parchment", "intensity": 30,
                "exclusions": ["notes.exe"], "language": "en"
            });
            value[field] = serde_json::json!({"invalid": true});
            let settings: Settings = serde_json::from_value(value).unwrap();
            assert_eq!(settings.enabled, field == "enabled", "{field}");
            assert_eq!(
                settings.texture,
                if field == "texture" {
                    TextureKind::ClassicMatte
                } else {
                    TextureKind::Parchment
                },
                "{field}"
            );
            assert_eq!(
                settings.opacity_tenths,
                if field == "intensity" { 200 } else { 300 },
                "{field}"
            );
            assert_eq!(
                settings.exclusions,
                if field == "exclusions" {
                    vec![]
                } else {
                    vec!["notes.exe"]
                },
                "{field}"
            );
            assert_eq!(
                settings.language,
                if field == "language" {
                    None
                } else {
                    Some(Language::En)
                },
                "{field}"
            );
        }
    }

    #[test]
    fn load_migrates_legacy_settings_and_rejects_invalid_documents() {
        let dir = std::env::temp_dir().join(format!(
            "mattepulp-load-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let current = dir.join("Sue-Paper/settings.json");
        let legacy = dir.join("paperman-rs/settings.json");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        for (texture, intensity) in [
            ("ClassicMatte", 0),
            ("ClassicMatte", 5),
            ("ClassicMatte", 15),
            ("WhisperWeave", 20),
            ("Parchment", 25),
            ("VellumMist", 30),
        ] {
            std::fs::write(
                &legacy,
                format!(r#"{{"enabled":false,"texture":"{texture}","intensity":{intensity}}}"#),
            )
            .unwrap();
            let loaded = Settings::load_from_paths(&current, &legacy).unwrap().0;
            assert!(!loaded.enabled);
            assert_eq!(loaded.opacity_tenths, intensity * 10);
            assert_eq!(serde_json::to_value(loaded.texture).unwrap(), texture);
            assert_eq!(
                Settings::load_from_paths(&current, &legacy).unwrap().0,
                loaded
            );
            std::fs::remove_file(&current).unwrap();
        }
        for text in ["{", "[]", "null", "42"] {
            std::fs::write(&current, text).unwrap();
            let (settings, repaired) = Settings::load_from_paths(&current, &legacy).unwrap();
            assert!(repaired);
            assert_eq!(
                settings,
                Settings {
                    original: Some(text.as_bytes().to_vec()),
                    ..Settings::default()
                }
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn normalization_repairs_user_config() {
        let settings = Settings {
            opacity_tenths: 990,
            exclusions: vec![" Foo.EXE ".into(), "foo.exe".into(), "".into()],
            language: Some(Language::En),
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.opacity_tenths, 200);
        assert_eq!(settings.exclusions, ["foo.exe"]);
        assert_eq!(settings.language, Some(Language::En));
    }

    #[test]
    fn schedule_round_trips_after_failed_save_without_resetting_existing_fields() {
        let dir =
            std::env::temp_dir().join(format!("mattepulp-schedule-retry-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let legacy = dir.join("unused-legacy.json");
        std::fs::write(
            &path,
            r#"{"enabled":false,"intensity":30,"exclusions":["demo.exe"],"language":"en","schedule":{"timed":true,"start":42,"sunset":true,"latitude":"bad","longitude":"0"}}"#,
        )
        .unwrap();
        let mut updated = Settings::load_from_paths(&path, &legacy).unwrap().0;
        assert!(!updated.enabled && updated.opacity_tenths == 300);
        assert_eq!(updated.exclusions, ["demo.exe"]);
        assert_eq!(updated.language, Some(Language::En));
        assert!(!updated.schedule.valid_time() && !updated.schedule.valid_location());
        updated.schedule.start = "21:00".into();
        assert!(updated.schedule.valid_time());
        let backup = dir.join("backup.json");
        std::fs::rename(&path, &backup).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(updated.save_to_path(&path).is_err());
        assert!(!Settings::load_from_paths(&backup, &legacy)
            .unwrap()
            .0
            .schedule
            .valid_time());
        std::fs::remove_dir(&path).unwrap();
        std::fs::rename(&backup, &path).unwrap();
        updated.save_to_path(&path).unwrap();
        assert_eq!(
            Settings::load_from_paths(&path, &legacy).unwrap().0,
            updated
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn exclusion_toggle_adds_and_removes_without_adding_this_process() {
        let mut settings = Settings::default();
        assert!(settings.toggle_exclusion("photos.exe", Some("sue-paper.exe")));
        assert_eq!(settings.exclusions, ["photos.exe"]);
        assert!(!settings.toggle_exclusion("sue-paper.exe", Some("sue-paper.exe")));
        assert_eq!(settings.exclusions, ["photos.exe"]);
        settings.exclusions.push("sue-paper.exe".into());
        assert!(settings.toggle_exclusion("sue-paper.exe", Some("sue-paper.exe")));
        assert_eq!(settings.exclusions, ["photos.exe"]);
        assert!(settings.toggle_exclusion("photos.exe", Some("sue-paper.exe")));
        assert!(settings.exclusions.is_empty());
    }

    #[test]
    fn language_choice_is_saved_and_unknown_values_do_not_reset_other_fields() {
        let chosen = Settings {
            enabled: false,
            opacity_tenths: 300,
            language: Some(Language::ZhHans),
            ..Settings::default()
        };
        let json = serde_json::to_string(&chosen).unwrap();
        assert!(json.contains("\"language\":\"zh-Hans\""));
        let loaded: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(loaded, chosen);

        let legacy = r#"{"enabled":false,"texture":"Parchment","intensity":25}"#;
        let old: Settings = serde_json::from_str(legacy).unwrap();
        assert!(!old.enabled);
        assert_eq!(old.texture, TextureKind::Parchment);
        assert_eq!(old.opacity_tenths, 250);
        assert_eq!(old.language, None);

        let unknown = r#"{"enabled":false,"intensity":15,"language":"zh-Hant"}"#;
        let fallback: Settings = serde_json::from_str(unknown).unwrap();
        assert!(!fallback.enabled);
        assert_eq!(fallback.opacity_tenths, 150);
        assert_eq!(fallback.language, None);
        assert!(!serde_json::to_string(&Settings::default())
            .unwrap()
            .contains("language"));
    }

    #[test]
    fn invalid_tone_falls_back_without_losing_other_fields() {
        let old = r#"{"enabled":false,"texture":"Parchment","intensity":25,"exclusions":["demo.exe"],"language":"en","schedule":{"timed":true,"start":"21:00","end":"22:00"}}"#;
        let expected: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(expected.tone, Tone::Original);
        assert_eq!(expected.texture, TextureKind::Parchment);
        assert_eq!(expected.opacity_tenths, 250);
        assert_eq!(expected.language, Some(Language::En));
        assert_eq!(expected.exclusions, ["demo.exe"]);
        assert!(!expected.enabled && expected.schedule.timed && expected.schedule.valid_time());
        for invalid in ["null", "[]", "42", "{}", r#""Sepia""#] {
            let text = format!(r#"{},"tone":{invalid}}}"#, &old[..old.len() - 1]);
            assert_eq!(serde_json::from_str::<Settings>(&text).unwrap(), expected);
        }
    }

    #[test]
    fn failed_edits_leave_memory_and_restart_unchanged_then_retry() {
        let dir = std::env::temp_dir().join(format!("mattepulp-edits-{}", std::process::id()));
        let path = dir.join("settings.json");
        let legacy = dir.join("unused.json");
        let mut settings = Settings::default();
        settings.save_to_path(&path).unwrap();
        let edits: [fn(&mut Settings); 8] = [
            |s| s.enabled = false,
            |s| s.texture = TextureKind::RicePaper,
            |s| s.tone = Tone::LightWarm,
            |s| s.language = Some(Language::ZhHans),
            |s| {
                s.toggle_exclusion("notes.exe", None);
            },
            |s| s.opacity_tenths = 51,
            |s| s.language = None,
            |s| {
                s.texture = TextureKind::Mulberry;
                s.tone = Tone::WarmPaper;
                s.opacity_tenths = 69;
            },
        ];
        for edit in edits {
            let saved = settings.clone();
            let lock = block_replacement(&path);
            assert!(settings.update_at(&path, edit).is_err());
            assert_eq!(settings, saved);
            assert_eq!(
                Settings::load_from_paths(&path, &legacy).unwrap(),
                (saved, false)
            );
            drop(lock);
            assert!(settings.update_at(&path, edit).unwrap());
            assert_eq!(
                Settings::load_from_paths(&path, &legacy).unwrap(),
                (settings.clone(), false)
            );
        }
        assert_eq!(settings.opacity_tenths, 69);
        assert!(!settings.update_at(&path, |_| {}).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn damaged_files_survive_edits_byte_for_byte() {
        let dir = std::env::temp_dir().join(format!("mattepulp-recover-{}", std::process::id()));
        let path = dir.join("settings.json");
        std::fs::create_dir_all(&dir).unwrap();
        let damaged: &[&[u8]] = &[b"{", &[0xff], br#"{"enabled":false,"intensity":20,"tone":[],"language":"unknown","schedule":{"start":42}}"#];
        for bytes in damaged {
            std::fs::write(&path, bytes).unwrap();
            let (mut settings, repaired) =
                Settings::load_from_paths(&path, &dir.join("legacy")).unwrap();
            assert!(repaired);
            assert_eq!(settings.enabled, !bytes.starts_with(br#"{"enabled""#));
            settings
                .update_at(&path, |s| s.texture = TextureKind::RicePaper)
                .unwrap();
            assert_eq!(
                Settings::load_from_paths(&path, &dir.join("legacy")).unwrap(),
                (settings, false)
            );
        }
        for (i, bytes) in damaged.iter().enumerate() {
            assert_eq!(
                std::fs::read(path.with_extension(format!("recovery-{}.json", i + 1))).unwrap(),
                *bytes
            );
        }
        assert!(
            !decode(br#"{"intensity":20.0,"exclusions":[" Note.exe "],"schedule":{"timed":true}}"#)
                .1
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_save_replaces_existing_file() {
        let dir = std::env::temp_dir().join(format!(
            "mattepulp-settings-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let path = dir.join("settings.json");
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(&path, b"old").unwrap();
        let (mut settings, _) = Settings::load_from_paths(&path, &dir.join("legacy")).unwrap();
        settings.update_at(&path, |s| s.enabled = false).unwrap();
        let actual: Settings = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            actual,
            Settings {
                enabled: false,
                ..Settings::default()
            }
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
