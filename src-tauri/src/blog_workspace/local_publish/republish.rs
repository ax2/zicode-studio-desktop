use super::{
    new_destination, publish_history, recheck, Manifest, Publication, Review, SourceKind, PLANS,
};
use crate::windows_directory::DirectoryId;
use std::{
    fs::File,
    path::{Path, PathBuf},
};

const UNAVAILABLE: &str = "blog_publish_historical_artifact_unavailable";
const PRIVATE: &str = "blog_publish_historical_artifact_private";

pub(super) struct HistoricalSource {
    site: PathBuf,
    parent: DirectoryId,
    target: DirectoryId,
}

impl HistoricalSource {
    pub(super) fn verify(
        &self,
        source: &Path,
        manifest: &Manifest,
    ) -> Result<Vec<File>, &'static str> {
        let parent = source.parent().ok_or(UNAVAILABLE)?;
        let mut handles =
            recheck::hold_original_parent(&self.site, parent, &self.parent).ok_or(UNAVAILABLE)?;
        handles.push(recheck::open_original_target(source, &self.target).ok_or(UNAVAILABLE)?);
        if !recheck::matches_pinned(source, manifest) {
            return Err(UNAVAILABLE);
        }
        Ok(handles)
    }
}

pub(in crate::blog_workspace) fn prepare(
    owner: &str,
    root: &Path,
    parent: Option<&Path>,
    profile: &Path,
    publication_id: i64,
) -> Result<Option<Review>, &'static str> {
    let mut plans = PLANS.lock().map_err(|_| "blog_busy")?;
    plans.reset(owner);
    let Some(parent) = parent else {
        return Ok(None);
    };
    let recheck::Baseline {
        destination: source,
        parent: source_parent,
        target,
        manifest,
    } = publish_history::baseline(profile, root, publication_id)
        .map_err(|_| UNAVAILABLE)?
        .ok_or(UNAVAILABLE)?;
    if manifest
        .names()
        .any(|path| path.split('/').any(private_component))
    {
        return Err(PRIVATE);
    }
    let historical = HistoricalSource {
        site: root.to_owned(),
        parent: source_parent,
        target,
    };
    let _held = historical.verify(&source, &manifest)?;
    let (destination, destination_parent) = new_destination(root, parent, Some(&source))?;
    Ok(Some(plans.remember(
        owner,
        root,
        Publication {
            source,
            destination,
            destination_parent,
            manifest,
            source_kind: SourceKind::Historical(historical),
        },
    )))
}

fn private_component(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.as_str(),
        ".git"
            | ".gitconfig"
            | ".git-credentials"
            | "node_modules"
            | ".env"
            | ".npmrc"
            | ".yarnrc"
            | ".yarnrc.yml"
            | ".netrc"
            | "_netrc"
            | ".pypirc"
            | ".ssh"
            | ".aws"
            | ".gnupg"
            | "credentials.json"
            | "secrets.json"
    ) || name.starts_with(".env.")
        || [".key", ".p12", ".pfx", ".pem"]
            .iter()
            .any(|ext| name.ends_with(ext))
}
