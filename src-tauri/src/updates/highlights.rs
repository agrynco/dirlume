use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

use semver::{BuildMetadata, Version};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const BUNDLED: &str = include_str!(concat!(env!("OUT_DIR"), "/release-highlights.json"));
const HEADING: &str = "## What's new";
const MAX_HIGHLIGHTS: usize = 8;
const MAX_HIGHLIGHT_LENGTH: usize = 240;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledRelease {
    version: String,
    highlights: Vec<String>,
    previous_highlights: Vec<VersionedHighlights>,
    show_on_startup: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VersionedHighlights {
    pub version: String,
    pub highlights: Vec<String>,
}

fn valid_highlights(highlights: Vec<String>) -> Vec<String> {
    if highlights.len() > MAX_HIGHLIGHTS
        || highlights.iter().any(|line| {
            line.is_empty()
                || line.chars().count() > MAX_HIGHLIGHT_LENGTH
                || line.chars().any(char::is_control)
        })
    {
        return Vec::new();
    }
    highlights
}

pub(super) fn release_highlights(body: Option<&str>) -> Vec<String> {
    let Some(body) = body else { return Vec::new() };
    valid_highlights(
        body.lines()
            .skip_while(|line| line.trim() != HEADING)
            .skip(1)
            .skip_while(|line| line.is_empty())
            .map_while(|line| line.strip_prefix("- "))
            .map(str::trim)
            .map(str::to_owned)
            .collect(),
    )
}

pub(super) fn product_version(app: &AppHandle) -> Version {
    let mut version = app.package_info().version.clone();
    version.build = BuildMetadata::EMPTY;
    version
}

fn bundled_releases(document: &str) -> Vec<VersionedHighlights> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Bundle {
        History(Vec<VersionedHighlights>),
        Single(VersionedHighlights),
    }
    match serde_json::from_str::<Bundle>(document) {
        Ok(Bundle::History(releases)) => releases,
        Ok(Bundle::Single(release)) => vec![release],
        Err(_) => Vec::new(),
    }
}

fn highlights_for(releases: &[VersionedHighlights], version: &Version) -> Vec<String> {
    let version = version.to_string();
    releases
        .iter()
        .find(|release| release.version == version)
        .map(|release| valid_highlights(release.highlights.clone()))
        .unwrap_or_default()
}

pub(super) fn stable_version(tag: &str) -> Option<Version> {
    Version::parse(tag)
        .ok()
        .filter(|version| version.pre.is_empty() && version.build.is_empty())
}

pub(super) fn previous_highlights(
    releases: Vec<VersionedHighlights>,
    from: &Version,
    destination: &Version,
) -> Vec<VersionedHighlights> {
    let mut history = BTreeMap::new();
    for mut release in releases {
        let Some(version) = stable_version(&release.version) else {
            continue;
        };
        if !version.cmp_precedence(from).is_gt() || !version.cmp_precedence(destination).is_lt() {
            continue;
        }
        release.highlights = valid_highlights(release.highlights);
        history.entry(version).or_insert(release);
    }
    history.into_values().rev().collect()
}

fn history_directory(app: &AppHandle) -> Result<PathBuf, tauri::Error> {
    #[cfg(feature = "ui-automation")]
    if let Some(directory) = std::env::var_os("DIRLUME_TEST_HIGHLIGHTS_DIR") {
        return Ok(PathBuf::from(directory));
    }
    #[cfg(windows)]
    if let Some(directory) = crate::portable::root() {
        return Ok(directory.join("release-highlights"));
    }
    #[cfg(feature = "ui-automation")]
    if let Some(directory) =
        super::fixture::read(app).and_then(|fixture| fixture.history_directory())
    {
        return Ok(directory);
    }
    Ok(app.path().app_config_dir()?.join("release-highlights"))
}

fn is_unseen(directory: &Path, version: &Version) -> io::Result<bool> {
    if !version.pre.is_empty() {
        return Ok(false);
    }
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(true),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let previous = name.to_str().and_then(|name| Version::parse(name).ok());
        if previous.is_some_and(|previous| {
            previous.pre.is_empty() && !previous.cmp_precedence(version).is_lt()
        }) && entry.file_type()?.is_file()
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn acknowledge(directory: &Path, version: &Version) -> io::Result<()> {
    if !is_unseen(directory, version)? {
        return Ok(());
    }
    fs::create_dir_all(directory)?;
    // Separate immutable markers let overlapping app runs preserve the highest acknowledged version.
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join(version.to_string()))
    {
        Ok(marker) => marker.sync_all(),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error),
    }
}

fn previous_run(directory: &Path, installed: &Version) -> io::Result<Option<Version>> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut previous = None;
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        if let Some(version) = entry.file_name().to_str().and_then(stable_version) {
            if version < *installed && previous.as_ref().is_none_or(|old| version > *old) {
                previous = Some(version);
            }
        }
    }
    Ok(previous)
}

fn record_run(directory: &Path, installed: &Version) -> io::Result<Option<Version>> {
    if !installed.pre.is_empty() {
        return Ok(None);
    }
    let runs = directory.join("installed");
    let name = installed.to_string();
    let record = runs.join(&name);
    match fs::read_to_string(&record) {
        Ok(previous) => return Ok(stable_version(&previous)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    // An existing acknowledgment for this version predates the range history.
    let from = if directory.join(&name).is_file() {
        None
    } else {
        previous_run(&runs, installed)?.max(previous_run(directory, installed)?)
    };
    fs::create_dir_all(&runs)?;
    let mut temporary = tempfile::NamedTempFile::new_in(&runs)?;
    if let Some(version) = &from {
        write!(temporary, "{version}")?;
    }
    temporary.as_file().sync_all()?;
    match temporary.persist_noclobber(&record) {
        Ok(_) => Ok(from),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
            fs::read_to_string(&record).map(|previous| stable_version(&previous))
        }
        Err(error) => Err(error.error),
    }
}

#[tauri::command]
pub async fn installed_release(app: AppHandle) -> InstalledRelease {
    let version = product_version(&app);
    let releases = bundled_releases(BUNDLED);
    let highlights = highlights_for(&releases, &version);
    let directory = history_directory(&app).ok();
    let from = directory
        .as_deref()
        .and_then(|path| record_run(path, &version).ok().flatten());
    let previous_highlights = from
        .map(|from| previous_highlights(releases, &from, &version))
        .unwrap_or_default();
    let show_on_startup = (!highlights.is_empty() || !previous_highlights.is_empty())
        && directory
            .as_deref()
            .and_then(|path| is_unseen(path, &version).ok())
            .unwrap_or(false);
    InstalledRelease {
        version: version.to_string(),
        highlights,
        previous_highlights,
        show_on_startup,
    }
}

#[tauri::command]
pub async fn acknowledge_release(app: AppHandle) -> Result<(), &'static str> {
    const FAILED: &str = "Could not save your What's new preference.";
    let version = product_version(&app);
    acknowledge(&history_directory(&app).map_err(|_| FAILED)?, &version).map_err(|_| FAILED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_reads_bundled_highlights_for_the_installed_product() {
        let bundled = r#"{"version":"1.2.3","highlights":["The installed version."]}"#;
        let parsed = bundled_releases(bundled);
        assert_eq!(
            highlights_for(&parsed, &Version::new(1, 2, 3)),
            ["The installed version."]
        );
        assert!(highlights_for(&parsed, &Version::new(1, 2, 4)).is_empty());
        assert!(bundled_releases("null").is_empty());
    }

    #[test]
    fn only_reads_the_current_highlights_section_from_release_notes() {
        let body =
            "## What's new\r\n\r\n- First change\r\n- Second change\r\n\r\n## Downloads\r\n- Other";
        assert_eq!(
            release_highlights(Some(body)),
            ["First change", "Second change"]
        );
        assert!(release_highlights(Some("## Downloads\n- Installer")).is_empty());
        assert!(release_highlights(None).is_empty());
        assert!(release_highlights(Some("## What's new\n- \t")).is_empty());
    }

    #[test]
    fn picks_only_available_stable_highlights_between_versions() {
        let entry = |version: &str, highlights: &[&str]| VersionedHighlights {
            version: version.to_owned(),
            highlights: highlights.iter().map(|line| (*line).to_owned()).collect(),
        };
        let releases = vec![
            entry("1.2.0", &["The running release"]),
            entry("1.3.0", &["First skipped release"]),
            entry("1.4.0-rc.1", &["Prerelease"]),
            entry("1.4.0+42", &["Build"]),
            entry("1.4.0", &["Second skipped release"]),
            entry("1.4.1", &[]),
            entry("1.5.0", &["Destination"]),
            entry("1.6.0", &["Newer than destination"]),
        ];
        let destination = Version::new(1, 5, 0);
        assert_eq!(
            previous_highlights(releases.clone(), &Version::new(1, 2, 0), &destination),
            [
                entry("1.4.1", &[]),
                entry("1.4.0", &["Second skipped release"]),
                entry("1.3.0", &["First skipped release"]),
            ]
        );
        assert!(previous_highlights(releases, &Version::new(1, 4, 1), &destination).is_empty());
    }

    #[test]
    fn records_upgrade_sources_across_restarts_and_reads_old_acknowledgments() {
        let scratch = tempfile::tempdir().unwrap();
        let one = Version::new(1, 2, 0);
        let two = Version::new(1, 5, 0);
        let three = Version::new(1, 6, 0);
        let legacy = scratch.path().join("legacy");
        let fresh = scratch.path().join("fresh");
        assert_eq!(record_run(&fresh, &one).unwrap(), None);
        assert_eq!(record_run(&fresh, &two).unwrap(), Some(one.clone()));
        acknowledge(&fresh, &two).unwrap();
        assert!(!is_unseen(&fresh, &two).unwrap());
        assert_eq!(record_run(&fresh, &two).unwrap(), Some(one.clone()));
        assert_eq!(record_run(&fresh, &three).unwrap(), Some(two.clone()));
        acknowledge(&legacy, &one).unwrap();
        assert_eq!(record_run(&legacy, &two).unwrap(), Some(one));
        assert_eq!(
            record_run(&scratch.path().join("other"), &two).unwrap(),
            None
        );
    }

    #[test]
    fn acknowledging_stable_versions_handles_restart_rollback_and_other_installations() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("first");
        let second = root.path().join("second");
        let older = Version::new(1, 2, 3);
        let current = Version::new(1, 4, 0);
        assert!(is_unseen(&first, &older).unwrap());
        acknowledge(&first, &current).unwrap();
        acknowledge(&first, &older).unwrap();
        assert!(!is_unseen(&first, &current).unwrap());
        assert!(!is_unseen(&first, &older).unwrap());
        assert!(!is_unseen(&first, &Version::parse("1.4.0+57").unwrap()).unwrap());
        assert!(!is_unseen(&first, &Version::parse("1.5.0-rc.1").unwrap()).unwrap());
        assert!(is_unseen(&first, &Version::new(1, 5, 0)).unwrap());
        assert!(is_unseen(&second, &current).unwrap());
        assert_eq!(fs::read_dir(&first).unwrap().count(), 1);
    }
}
