//! Storage and retrieval of note attachments.

use super::{
    atomic_write, attachment_mime_from_name, validate_attachment, validate_attachment_id,
    validate_opaque_id, AttachmentDescriptor, NotesError, NotesVault, MAX_ATTACHMENT_BYTES,
};
use std::fs;
use uuid::Uuid;

impl NotesVault {
    pub fn store_attachment(
        &self,
        notebook_id: &str,
        note_id: &str,
        file_name: &str,
        mime_type: &str,
        bytes: &[u8],
    ) -> Result<AttachmentDescriptor, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        self.get_note(&notebook_id, &note_id)?;
        if bytes.is_empty() || bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(NotesError::new(
                "payload_too_large",
                "Attachments must contain 1 byte to 5 MiB",
            ));
        }
        let (extension, normalized_mime, image) = validate_attachment(file_name, mime_type)?;
        let id = format!("{}.{}", Uuid::new_v4(), extension);
        let directory = self
            .vault_root(&notebook_id)?
            .join("public")
            .join("attachments")
            .join(&note_id);
        let path = directory.join(&id);
        atomic_write(&path, bytes)?;
        let public_path = format!("/attachments/{note_id}/{id}");
        let escaped_name = file_name.replace(['[', ']'], "");
        let markdown = if image {
            format!("![{escaped_name}]({public_path})")
        } else {
            format!("[{escaped_name}]({public_path})")
        };
        Ok(AttachmentDescriptor {
            id,
            note_id,
            file_name: file_name.trim().to_string(),
            mime_type: normalized_mime.to_string(),
            size: bytes.len(),
            public_path,
            markdown,
        })
    }

    pub fn read_attachment(
        &self,
        notebook_id: &str,
        note_id: &str,
        attachment_id: &str,
    ) -> Result<(Vec<u8>, String), NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        let attachment_id = validate_attachment_id(attachment_id)?;
        let note_exists = self.note_path(&notebook_id, &note_id)?.is_file()
            || self.trash_path(&notebook_id, &note_id)?.is_file();
        if !note_exists {
            return Err(NotesError::new("note_not_found", "Note does not exist"));
        }
        let path = self
            .vault_root(&notebook_id)?
            .join("public")
            .join("attachments")
            .join(&note_id)
            .join(&attachment_id);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| NotesError::new("attachment_not_found", "Attachment does not exist"))?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() > MAX_ATTACHMENT_BYTES as u64
        {
            return Err(NotesError::new(
                "attachment_not_found",
                "Attachment is not a valid file",
            ));
        }
        let mime = attachment_mime_from_name(&attachment_id)?;
        let bytes = fs::read(path)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read attachment"))?;
        Ok((bytes, mime.to_string()))
    }
}
