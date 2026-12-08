use super::publish_history;
use super::site::{self, Layout};
use crate::windows_directory;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

const EXPIRES_AFTER: Duration = Duration::from_secs(10 * 60);
const MAX_ENTRIES: usize = 10_000;
const MAX_OUTPUT_BYTES: u64 = 512 * 1024 * 1024;
const CHANGED: &str = "blog_publish_changed";
const INVALID_TARGET: &str = "blog_publish_target";
const WRITE_FAILED: &str = "blog_publish_write_failed";

static PLANS: LazyLock<Mutex<Plans>> = LazyLock::new(|| Mutex::new(Plans::default()));

#[derive(Default)]
struct Plans(HashMap<String, Pending>);

struct Pending {
    root: PathBuf,
    id: Uuid,
    expires: Instant,
    publication: Publication,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    confirmation_id: String,
    source: PathBuf,
    destination: PathBuf,
    files: Vec<String>,
    total_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Receipt {
    destination: PathBuf,
    files: usize,
    verified: bool,
    history_saved: bool,
}

struct Publication {
    source: PathBuf,
    destination: PathBuf,
    destination_parent: windows_directory::DirectoryId,
    manifest: Manifest,
    source_kind: SourceKind,
}

enum SourceKind {
    SiteOutput,
    Generated { _build: Arc<tempfile::TempDir> },
    Historical(republish::HistoricalSource),
}

#[derive(PartialEq, Eq, Serialize, serde::Deserialize)]
pub(super) struct Manifest {
    files: BTreeMap<String, FileProof>,
    bytes: u64,
}

#[derive(PartialEq, Eq, Serialize, serde::Deserialize)]
struct FileProof(u64, [u8; 32]);

#[derive(Clone, Copy, PartialEq, Eq)]
enum CopyMode {
    Snapshot,
    Publication,
    HistoricalPublication,
}

#[path = "local_publish/recheck.rs"]
pub(super) mod recheck;

#[path = "local_publish/republish.rs"]
pub(super) mod republish;

impl Plans {
    fn install(
        &mut self,
        owner: &str,
        root: &Path,
        parent: Option<&Path>,
    ) -> Result<Option<Review>, &'static str> {
        self.install_output(owner, root, parent, None)
    }

    fn install_output(
        &mut self,
        owner: &str,
        root: &Path,
        parent: Option<&Path>,
        generated: Option<Arc<tempfile::TempDir>>,
    ) -> Result<Option<Review>, &'static str> {
        self.reset(owner);
        let Some(parent) = parent else {
            return Ok(None);
        };
        let publication = Publication::inspect_output(root, parent, generated)?;
        Ok(Some(self.remember(owner, root, publication)))
    }

    fn reset(&mut self, owner: &str) {
        self.0.retain(|_, p| p.expires > Instant::now());
        self.0.remove(owner);
    }

    fn remember(&mut self, owner: &str, root: &Path, publication: Publication) -> Review {
        let id = Uuid::new_v4();
        let review = Review {
            confirmation_id: id.to_string(),
            source: presented(&publication.source),
            destination: presented(&publication.destination),
            files: publication.manifest.files.keys().cloned().collect(),
            total_bytes: publication.manifest.bytes,
        };
        self.0.insert(
            owner.into(),
            Pending {
                id,
                root: root.to_owned(),
                expires: Instant::now() + EXPIRES_AFTER,
                publication,
            },
        );
        review
    }

    fn take(&mut self, owner: &str, root: &Path, id: &str) -> Result<Publication, &'static str> {
        self.0.retain(|_, p| p.expires > Instant::now());
        let id = Uuid::parse_str(id).map_err(|_| CHANGED)?;
        if !self
            .0
            .get(owner)
            .is_some_and(|p| p.id == id && p.root == root)
        {
            return Err(CHANGED);
        }
        self.0.remove(owner).map(|p| p.publication).ok_or(CHANGED)
    }
}

pub(super) fn prepare(
    owner: &str,
    root: &Path,
    parent: Option<&Path>,
) -> Result<Option<Review>, String> {
    Ok(PLANS
        .lock()
        .map_err(|_| "blog_busy")?
        .install(owner, root, parent)?)
}

pub(super) fn prepare_generated(
    owner: &str,
    root: &Path,
    parent: Option<&Path>,
    generated: Arc<tempfile::TempDir>,
) -> Result<Option<Review>, String> {
    Ok(PLANS.lock().map_err(|_| "blog_busy")?.install_output(
        owner,
        root,
        parent,
        Some(generated),
    )?)
}

pub(super) fn confirm(
    owner: &str,
    root: &Path,
    id: &str,
    profile: &Path,
) -> Result<Receipt, String> {
    let plan = PLANS
        .lock()
        .map_err(|_| "blog_busy")?
        .take(owner, root, id)?;
    let history = publish_history::History::open(profile)?;
    let entry = history.start(
        root,
        &presented(&plan.source),
        &presented(&plan.destination),
        &plan.manifest.digest(),
        plan.manifest.files.len(),
    )?;

    match plan.commit_recorded() {
        Ok((mut receipt, baseline)) => {
            let outcome = if receipt.verified {
                "verified"
            } else {
                "unverified"
            };
            receipt.history_saved = history
                .finish(entry, outcome, None, baseline.as_ref())
                .is_ok();
            Ok(receipt)
        }
        Err(error) => {
            history
                .finish(entry, "failed", Some(error), None)
                .map_err(|_| "blog_publish_failure_unrecorded")?;
            Err(error.into())
        }
    }
}

pub(super) fn cancel(owner: &str, root: &Path, id: &str) -> Result<(), String> {
    PLANS
        .lock()
        .map_err(|_| "blog_busy")?
        .take(owner, root, id)?;
    Ok(())
}

pub(super) fn shutdown() {
    if let Ok(mut plans) = PLANS.lock() {
        plans.0.clear();
    }
}

pub(super) fn detach(owner: &str) {
    if let Ok(mut plans) = PLANS.lock() {
        plans.0.remove(owner);
    }
}

fn presented(path: &Path) -> PathBuf {
    crate::process_command::working_directory(path)
}

pub(super) fn is_local_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        return false;
    };
    let drive = format!("{}:\\", char::from(letter));
    let wide: Vec<_> = drive.as_str().encode_utf16().chain([0]).collect();
    // Removable disk, fixed disk and RAM disk. Mapped network folders are outside this sink.
    matches!(unsafe { GetDriveTypeW(wide.as_ptr()) }, 2 | 3 | 6)
}

fn vacant(path: &Path) -> Result<(), &'static str> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        _ => Err(INVALID_TARGET),
    }
}

pub(super) fn pinned(path: &Path) -> io::Result<Vec<File>> {
    let (resolved, handles) = windows_directory::hold(path)?;
    if resolved != path {
        return Err(io::Error::other("directory changed"));
    }
    Ok(handles)
}

fn directory_id(handles: &[File]) -> io::Result<windows_directory::DirectoryId> {
    windows_directory::identity(
        handles
            .last()
            .ok_or_else(|| io::Error::other("missing directory handle"))?,
    )
}

fn hold_child_directories(root: &Path, path: &Path, create: bool) -> io::Result<Vec<File>> {
    let mut current = root.to_owned();
    let mut handles = Vec::new();
    let relative = path.strip_prefix(root).map_err(io::Error::other)?;
    for name in relative.components() {
        let Component::Normal(name) = name else {
            return Err(io::Error::other("invalid child directory"));
        };
        current.push(name);
        if create {
            match fs::create_dir(&current) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        handles.push(windows_directory::open(&current, false)?);
    }
    Ok(handles)
}

fn new_destination(
    root: &Path,
    parent: &Path,
    historical_source: Option<&Path>,
) -> Result<(PathBuf, windows_directory::DirectoryId), &'static str> {
    if !is_local_drive(parent) || !is_local_drive(root) {
        return Err(INVALID_TARGET);
    }
    let (parent, held) = windows_directory::hold(parent).map_err(|_| INVALID_TARGET)?;
    if !is_local_drive(&parent)
        || parent.starts_with(root)
        || historical_source.is_some_and(|source| parent.starts_with(source))
    {
        return Err(INVALID_TARGET);
    }
    let destination = parent.join(root.file_name().ok_or(INVALID_TARGET)?);
    vacant(&destination)?;
    Ok((
        destination,
        directory_id(&held).map_err(|_| INVALID_TARGET)?,
    ))
}

impl Publication {
    #[cfg(test)]
    fn inspect(root: &Path, parent: &Path) -> Result<Self, &'static str> {
        Self::inspect_output(root, parent, None)
    }

    fn inspect_output(
        root: &Path,
        parent: &Path,
        generated: Option<Arc<tempfile::TempDir>>,
    ) -> Result<Self, &'static str> {
        let (destination, destination_parent) = new_destination(root, parent, None)?;
        let source = if let Some(build) = generated.as_ref() {
            build.path().join("public")
        } else {
            let layout = Layout::at(root).map_err(|_| CHANGED)?;
            site::checked(root, layout.default_homepage(), false)
                .map_err(|_| "blog_publish_output_missing")?
                .parent()
                .ok_or("blog_publish_output_missing")?
                .to_owned()
        };
        let manifest = if generated.is_some() {
            Manifest::read_generated(&source)?
        } else {
            Manifest::read(&source)?
        };
        if !manifest
            .files
            .get("index.html")
            .is_some_and(|proof| proof.0 > 0)
        {
            return Err("blog_publish_output_missing");
        }
        Ok(Self {
            source,
            destination,
            destination_parent,
            manifest,
            source_kind: match generated {
                Some(build) => SourceKind::Generated { _build: build },
                None => SourceKind::SiteOutput,
            },
        })
    }

    #[cfg(test)]
    fn commit(self) -> Result<Receipt, &'static str> {
        self.commit_recorded().map(|(receipt, _)| receipt)
    }

    fn commit_recorded(self) -> Result<(Receipt, Option<recheck::Baseline>), &'static str> {
        let (receipt, target) = self.commit_to()?;
        let baseline = target.map(|target| recheck::Baseline {
            destination: self.destination,
            parent: self.destination_parent,
            target,
            manifest: self.manifest,
        });
        Ok((receipt, baseline))
    }

    fn commit_to(&self) -> Result<(Receipt, Option<windows_directory::DirectoryId>), &'static str> {
        self.install_to(|| Ok(()))
    }

    fn install_to(
        &self,
        checkpoint: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(Receipt, Option<windows_directory::DirectoryId>), &'static str> {
        let parent = self.destination.parent().ok_or(INVALID_TARGET)?;
        let parent_handles = pinned(parent).map_err(|_| INVALID_TARGET)?;
        if directory_id(&parent_handles).map_err(|_| INVALID_TARGET)? != self.destination_parent {
            return Err(INVALID_TARGET);
        }
        vacant(&self.destination)?;
        let historic_handles = match &self.source_kind {
            SourceKind::Historical(source) => Some(
                source
                    .verify(&self.source, &self.manifest)
                    .map_err(|_| CHANGED)?,
            ),
            _ => None,
        };
        let copy_mode = if historic_handles.is_some() {
            CopyMode::HistoricalPublication
        } else {
            let current = if matches!(self.source_kind, SourceKind::Generated { .. }) {
                Manifest::read_generated(&self.source)
            } else {
                Manifest::read(&self.source)
            };
            if current.map_err(|_| CHANGED)? != self.manifest {
                return Err(CHANGED);
            }
            CopyMode::Publication
        };

        let staged = tempfile::Builder::new()
            .prefix(".zicode-site-")
            .tempdir_in(parent)
            .map_err(|_| WRITE_FAILED)?;
        let stage_handle =
            windows_directory::open(staged.path(), true).map_err(|_| WRITE_FAILED)?;
        self.manifest
            .copy(&self.source, staged.path(), checkpoint, copy_mode)?;
        if Manifest::read_pinned(staged.path()).map_err(|_| WRITE_FAILED)? != self.manifest {
            return Err(WRITE_FAILED);
        }
        if historic_handles.is_some() && !recheck::matches_pinned(&self.source, &self.manifest) {
            return Err(CHANGED);
        }
        windows_directory::publish_open(&stage_handle, &self.destination)
            .map_err(|_| WRITE_FAILED)?;
        let target = windows_directory::identity(&stage_handle).ok();
        drop(staged.keep());
        drop(stage_handle);
        let verified =
            Manifest::read(&self.destination).is_ok_and(|actual| actual == self.manifest);
        Ok((
            Receipt {
                destination: presented(&self.destination),
                files: self.manifest.files.len(),
                verified,
                history_saved: false,
            },
            target,
        ))
    }
}

fn local_path(relative: &str) -> PathBuf {
    relative.split('/').collect()
}

pub(super) fn open_regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || site::linked(&metadata) {
        return Err(io::Error::other("not a regular file"));
    }
    Ok(file)
}

fn measure(mut input: File, mut out: impl Write, maximum: u64) -> io::Result<FileProof> {
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        if bytes > maximum {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "file exceeded approved size",
            ));
        }
        hash.update(&buffer[..count]);
        out.write_all(&buffer[..count])?;
    }
    Ok(FileProof(bytes, hash.finalize().into()))
}

fn single_link(file: &File) -> bool {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) }) != 0
        && info.nNumberOfLinks == 1
}

impl Manifest {
    pub(super) fn empty() -> Self {
        Self {
            files: BTreeMap::new(),
            bytes: 0,
        }
    }

    pub(super) fn append(&mut self, prefix: &str, nested: Self) {
        self.bytes += nested.bytes;
        self.files.extend(
            nested
                .files
                .into_iter()
                .map(|(name, value)| (format!("{prefix}/{name}"), value)),
        );
    }

    pub(super) fn names(&self) -> impl Iterator<Item = &String> {
        self.files.keys()
    }

    pub(super) fn digest(&self) -> String {
        let mut hash = Sha256::new();
        for (name, FileProof(bytes, contents)) in &self.files {
            hash.update((name.len() as u64).to_le_bytes());
            hash.update(name.as_bytes());
            hash.update(bytes.to_le_bytes());
            hash.update(contents);
        }
        format!("{:x}", hash.finalize())
    }

    pub(super) fn contains_path(&self, name: &str) -> bool {
        self.files.contains_key(name)
    }

    pub(super) fn add_file(
        &mut self,
        root: &Path,
        name: &str,
        limit: u64,
    ) -> Result<(), &'static str> {
        let _root = pinned(root).map_err(|_| CHANGED)?;
        let file = open_regular(&root.join(name)).map_err(|_| CHANGED)?;
        let proof = measure(file, io::sink(), limit).map_err(|_| CHANGED)?;
        self.bytes += proof.0;
        self.files.insert(name.to_owned(), proof);
        Ok(())
    }

    pub(super) fn check_limits(&self) -> Result<(), &'static str> {
        if self.bytes > MAX_OUTPUT_BYTES || self.files.len() > MAX_ENTRIES {
            return Err("blog_publish_output_limit");
        }
        Ok(())
    }

    pub(super) fn copy_pinned(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.copy(source_root, target_root, checkpoint, CopyMode::Publication)
    }

    /// A build snapshot is disposable and never resumed after a crash.
    pub(super) fn copy_snapshot(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.copy(source_root, target_root, checkpoint, CopyMode::Snapshot)
    }

    fn copy(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
        mode: CopyMode,
    ) -> Result<(), &'static str> {
        let mut pinned_parent: Option<(PathBuf, Vec<File>, Vec<File>)> = None;
        for (id, proof) in &self.files {
            checkpoint()?;
            let relative = local_path(id);
            let parent = relative.parent().ok_or(CHANGED)?;
            if pinned_parent
                .as_ref()
                .is_none_or(|(held, _, _)| held != parent)
            {
                let source_directory = source_root.join(parent);
                let target_directory = target_root.join(parent);
                let source_handles = pinned(&source_directory).map_err(|_| CHANGED)?;
                let target_handles = hold_child_directories(target_root, &target_directory, true)
                    .map_err(|_| WRITE_FAILED)?;
                pinned_parent = Some((parent.to_owned(), source_handles, target_handles));
            }
            let source = open_regular(&source_root.join(&relative)).map_err(|_| CHANGED)?;
            if mode == CopyMode::HistoricalPublication && !single_link(&source) {
                return Err(CHANGED);
            }
            let target = target_root.join(relative);
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map_err(|_| WRITE_FAILED)?;
            let copied = measure(source, &mut output, proof.0).map_err(|_| WRITE_FAILED)?;
            if &copied != proof {
                return Err(CHANGED);
            }
            if mode != CopyMode::Snapshot {
                output.sync_all().map_err(|_| WRITE_FAILED)?;
            }
        }
        Ok(())
    }

    pub(super) fn read(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_publish_output_invalid")?;
        Self::read_pinned(root)
    }

    fn read_pinned(root: &Path) -> Result<Self, &'static str> {
        Self::scan(root, MAX_ENTRIES, false)
    }

    pub(super) fn read_generated(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_publish_output_invalid")?;
        Self::scan(root, MAX_ENTRIES, true)
    }

    pub(super) fn read_dependencies(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_build_dependency_unverified")?;
        // The fixed Windows Astro closure alone has more than 10,000 files.
        Self::scan(root, 20_000, false)
    }

    fn scan(root: &Path, max_entries: usize, generated: bool) -> Result<Self, &'static str> {
        const INVALID_OUTPUT: &str = "blog_publish_output_invalid";
        const TOO_LARGE: &str = "blog_publish_output_limit";
        let mut files = BTreeMap::new();
        let mut bytes = 0;
        let mut entries = 0;
        let mut dirs = vec![root.to_owned()];
        while let Some(directory) = dirs.pop() {
            let _held =
                hold_child_directories(root, &directory, false).map_err(|_| INVALID_OUTPUT)?;
            for entry in directory.read_dir().map_err(|_| INVALID_OUTPUT)? {
                entries += 1;
                if entries > max_entries {
                    return Err(TOO_LARGE);
                }
                let entry = entry.map_err(|_| INVALID_OUTPUT)?;
                let path = entry.path();
                let metadata = path.symlink_metadata().map_err(|_| INVALID_OUTPUT)?;
                if site::linked(&metadata) || entry.file_name().eq_ignore_ascii_case(".git") {
                    return Err(INVALID_OUTPUT);
                }
                if metadata.is_dir() {
                    dirs.push(path);
                    continue;
                }
                if metadata.len() > MAX_OUTPUT_BYTES - bytes {
                    return Err(TOO_LARGE);
                }
                let name = path
                    .strip_prefix(root)
                    .ok()
                    .and_then(Path::to_str)
                    .ok_or(INVALID_OUTPUT)?
                    .replace(std::path::MAIN_SEPARATOR, "/");
                if name.chars().any(char::is_control) {
                    return Err(INVALID_OUTPUT);
                }
                let file = open_regular(&path).map_err(|_| INVALID_OUTPUT)?;
                // Generated artifacts must not retain references to an arbitrary file.
                if generated && !single_link(&file) {
                    return Err(INVALID_OUTPUT);
                }
                let proof =
                    measure(file, io::sink(), MAX_OUTPUT_BYTES - bytes).map_err(|error| {
                        if error.kind() == ErrorKind::InvalidData {
                            TOO_LARGE
                        } else {
                            INVALID_OUTPUT
                        }
                    })?;
                bytes += proof.0;
                files.insert(name, proof);
            }
        }
        Ok(Self { files, bytes })
    }
}

#[cfg(test)]
#[path = "local_publish/republish_tests.rs"]
mod republish_tests;
#[cfg(test)]
#[path = "local_publish/tests.rs"]
mod tests;
