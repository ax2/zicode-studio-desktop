//! A picker-held handle for a single ID Photo layout.
use super::{export::Context, local_file, *};
use crate::idphoto::{self, IdPhotoRequest, IdPhotoResult};
use crate::runtime_coordinator::{RuntimeState, RuntimeTarget};
use std::{fs::File, path::Path};

pub(crate) const SCOPE_CHANGED: &str =
    "The ID Photo workspace or permission changed. Choose the photo again.";

#[derive(PartialEq, Eq)]
pub(crate) struct Scope {
    runtime: RuntimeTarget,
    permissions: (uuid::Uuid, uuid::Uuid),
    pub(crate) root: PathBuf,
}

impl HostServer {
    pub(crate) fn idphoto_original_scope(&self, context: &Context) -> Result<Scope, String> {
        let (workspace, session) = crate::desktop_tools::route_identity(&context.route)?;
        if workspace != context.workspace {
            return Err(SCOPE_CHANGED.into());
        }
        let runtime = self
            .state
            .runtimes
            .statuses()?
            .into_iter()
            .find(|status| {
                status.target.workspace_id == workspace
                    && status.target.session_id == session
                    && !matches!(status.state, RuntimeState::Crashed | RuntimeState::Stopped)
            })
            .ok_or(SCOPE_CHANGED)?
            .target;
        let permissions = idphoto_permission_revision(&self.state, &runtime.scene_id)
            .map_err(|_| SCOPE_CHANGED)?;
        let root = self.project_resource_root(workspace)?;
        Ok(Scope {
            runtime,
            permissions,
            root,
        })
    }
}

pub(crate) struct SelectedOriginal {
    file: File,
    stamp: String,
    expires: Instant,
    pub(crate) name: String,
    pub(crate) length: usize,
}

impl SelectedOriginal {
    pub(crate) fn open(path: &Path) -> Result<Self, String> {
        let invalid = "Choose a regular PNG, JPEG or WebP photo up to 32 MiB.";
        let directory = path.parent().ok_or(invalid)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(invalid)?;
        let file = local_directory::open_picked_file(directory, name).map_err(|_| invalid)?;
        let (stamp, length) = local_file::files::stamp(&file).map_err(|_| invalid)?;
        let name = name
            .chars()
            .filter(|ch| {
                !ch.is_control() && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            .collect();
        Ok(Self {
            file,
            stamp,
            expires: Instant::now() + Duration::from_secs(120),
            name,
            length,
        })
    }

    pub(crate) fn generate(
        self,
        confirmed: bool,
        request: &IdPhotoRequest,
        root: &Path,
        workspace: &str,
        check_scope: impl Fn() -> Result<(), String>,
    ) -> Result<Option<IdPhotoResult>, String> {
        if !confirmed {
            return Ok(None);
        }
        check_scope()?;
        let control = local_file::reading::Control::new(self.expires);
        let bytes = local_file::files::snapshot_opened(self.file, &self.stamp, &control)
            .map_err(|_| "The selected photo expired or could not be read. Choose it again.")?;
        idphoto::layout_original(request, &bytes, root, workspace, check_scope).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn options() -> IdPhotoRequest {
        serde_json::from_value(json!({
            "image": "",
            "template": "one_inch",
            "sheet": "5inch",
            "cols": 1,
            "rows": 1
        }))
        .unwrap()
    }

    #[test]
    fn idphoto_original_cancel_or_wrong_scope_never_decodes_the_selected_file() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("synthetic.png");
        std::fs::write(&path, b"not image bytes").unwrap();
        let selected = SelectedOriginal::open(&path).unwrap();
        assert_eq!(selected.length, 15);
        assert!(selected
            .generate(false, &options(), temp.path(), "ws", || panic!("cancelled"))
            .unwrap()
            .is_none());
        assert_eq!(
            SelectedOriginal::open(&path)
                .unwrap()
                .generate(true, &options(), temp.path(), "ws", || Err(
                    SCOPE_CHANGED.into()
                ))
                .err()
                .unwrap(),
            SCOPE_CHANGED
        );
        assert!(!temp.path().join(".zicode").exists());
        assert_eq!(std::fs::read(path).unwrap(), b"not image bytes");
    }

    #[test]
    fn idphoto_original_checks_scope_again_and_preserves_the_input_and_history() {
        let workspace = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        let path = source.path().join("synthetic.png");
        image::RgbaImage::from_pixel(48, 64, image::Rgba([35, 100, 170, 255]))
            .save(&path)
            .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let checks = Cell::new(0);
        assert_eq!(
            SelectedOriginal::open(&path)
                .unwrap()
                .generate(true, &options(), workspace.path(), "ws", || {
                    checks.set(checks.get() + 1);
                    if checks.get() == 1 {
                        Ok(())
                    } else {
                        Err(SCOPE_CHANGED.into())
                    }
                })
                .err()
                .unwrap(),
            SCOPE_CHANGED
        );
        assert_eq!(checks.get(), 2);
        assert!(!workspace.path().join(".zicode").exists());
        let result = SelectedOriginal::open(&path)
            .unwrap()
            .generate(true, &options(), workspace.path(), "ws", || Ok(()))
            .unwrap()
            .unwrap();
        let png = idphoto::output::read(workspace.path(), &result.file_name).unwrap();
        let sheet = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(sheet.dimensions(), (result.width_px, result.height_px));
        assert!(sheet.pixels().any(|pixel| pixel.0 == [35, 100, 170, 255]));
        assert!(result
            .url
            .starts_with("/v2/idphoto/file?workspaceId=ws&file="));
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }
}
