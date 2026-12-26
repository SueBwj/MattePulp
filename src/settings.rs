//! 设置持久化：%APPDATA%/Sue-Paper/settings.json

use std::io::{self, Write};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use sue_paper::tone::Tone;
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

use crate::locale::{self, Language};
use crate::schedule_clock::ScheduleSettings;
use crate::texture::TextureKind;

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
}

fn serialize_opacity<S: serde::Serializer>(tenths: &u32, serializer: S) -> Result<S::Ok, S::Error> {
    if tenths.is_multiple_of(10) {
        serializer.serialize_u32(tenths / 10)
    } else {
        serializer.serialize_f64(f64::from(*tenths) / 10.0)
    }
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
        if let Some(value) = fields
            .get("intensity")
            .and_then(|v| v.as_f64())
            .map(|opacity| opacity * 10.0)
            .filter(|v| (0.0..=300.0).contains(v) && v.fract() == 0.0)
        {
            settings.opacity_tenths = value as u32;
        }
        if let Some(value) = fields
            .get("tone")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
        {
            settings.tone = value;
        }
        if let Some(value) = fields
            .get("exclusions")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
        {
            settings.exclusions = value;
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
        }
    }
}

/// 现有设置目录：%APPDATA%/Sue-Paper（APPDATA 缺失时相对当前目录）。
/// 单实例锁也以该目录为身份，与 settings.json 的解析保持一致。
pub(crate) fn settings_dir() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(base).join("Sue-Paper")
}

fn settings_path() -> PathBuf {
    settings_dir().join("settings.json")
}

fn legacy_settings_path() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(base)
        .join("paperman-rs")
        .join("settings.json")
}

impl Settings {
    pub fn load() -> io::Result<(Self, bool)> {
        Self::load_from_paths(&settings_path(), &legacy_settings_path())
    }

    fn load_from_paths(current: &Path, legacy: &Path) -> io::Result<(Self, bool)> {
        if let Some(bytes) = read_optional(current)? {
            return Ok(decode(&bytes));
        }
        if let Some(bytes) = read_optional(legacy)? {
            let (settings, repaired) = decode(&bytes);
            // A failed migration leaves the legacy file authoritative.
            if !repaired {
                save_to_path(current, &settings)?;
            }
            return Ok((settings, repaired));
        }
        Ok((Self::default(), false))
    }

    pub fn update(&mut self, edit: impl FnOnce(&mut Self)) -> io::Result<bool> {
        self.update_at(&settings_path(), edit)
    }

    fn update_at(&mut self, path: &Path, edit: impl FnOnce(&mut Self)) -> io::Result<bool> {
        let mut next = self.clone();
        edit(&mut next);
        let next = next.normalized();
        if next == *self {
            return Ok(false);
        }
        save_to_path(path, &next)?;
        *self = next;
        Ok(true)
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
        "intensity" => value.as_f64() != clean[key].as_f64(),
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

fn save_to_path(path: &Path, settings: &Settings) -> io::Result<()> {
    let text = serde_json::to_vec_pretty(settings).map_err(io::Error::other)?;

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if let Some(bytes) = read_optional(path)? {
        if decode(&bytes).1 {
            preserve_original(path, &bytes)?;
        }
    }
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = std::fs::File::create_new(&temp)?;
    let result = (|| {
        file.write_all(&text)?;
        file.sync_all()?;
        drop(file);

        let from: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            MoveFileExW(
                PCWSTR(from.as_ptr()),
                PCWSTR(to.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
            .map_err(io::Error::other)
        }
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::locale::Language;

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
        let blocker = path.with_extension(format!("{}.tmp", std::process::id()));
        std::fs::write(&blocker, b"busy").unwrap();
        assert!(saved.update_at(&path, edit).is_err());
        assert_eq!(before, saved);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
        std::fs::remove_file(blocker).unwrap();
        assert!(saved.update_at(&path, edit).unwrap());
        let (mut restarted, repaired) = Settings::load_from_paths(&path, &legacy).unwrap();
        assert!(!repaired);
        assert_eq!(saved, restarted);
        let entry = restarted.paper_finishes.remove("ClassicMatte").unwrap();
        assert_eq!(Finish::read(&entry), finish);
        assert_eq!(restarted, before);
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
            assert_eq!(
                Settings::load_from_paths(&current, &legacy).unwrap().0,
                Settings::default()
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
        assert!(save_to_path(&path, &updated).is_err());
        assert!(!Settings::load_from_paths(&backup, &legacy)
            .unwrap()
            .0
            .schedule
            .valid_time());
        std::fs::remove_dir(&path).unwrap();
        std::fs::rename(&backup, &path).unwrap();
        save_to_path(&path, &updated).unwrap();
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
        save_to_path(&path, &settings).unwrap();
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
            let blocked = path.with_extension(format!("{}.tmp", std::process::id()));
            std::fs::create_dir(&blocked).unwrap();
            assert!(settings.update_at(&path, edit).is_err());
            assert_eq!(settings, saved);
            assert_eq!(
                Settings::load_from_paths(&path, &legacy).unwrap(),
                (saved, false)
            );
            std::fs::remove_dir(blocked).unwrap();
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
            assert_eq!(decode(&std::fs::read(&path).unwrap()), (settings, false));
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
        let expected = Settings {
            enabled: false,
            ..Settings::default()
        };
        save_to_path(&path, &expected).unwrap();
        let actual: Settings = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(actual, expected);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
