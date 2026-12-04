use super::Result;
use std::{
    fs::File,
    path::{Path, PathBuf},
};

/// Keep the selected directory and its ancestors from being renamed during queued work.
pub fn hold(path: &Path) -> Result<(PathBuf, Vec<File>)> {
    Ok(crate::windows_directory::hold(path)?)
}
