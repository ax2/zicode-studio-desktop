//! Validation, storage and retrieval of note attachments.
#[cfg(test)]
mod tests;

use super::{
    atomic_write, validate_opaque_id, AttachmentDescriptor, NotesError, NotesVault,
    MAX_ATTACHMENT_BYTES,
};
use std::{fs, path::Path};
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

fn validate_attachment(
    file_name: &str,
    mime_type: &str,
) -> Result<(&'static str, &'static str, bool), NotesError> {
    if file_name.trim().is_empty()
        || file_name.chars().count() > 255
        || file_name.chars().any(char::is_control)
    {
        return Err(NotesError::new(
            "invalid_parameters",
            "Attachment filename is invalid",
        ));
    }
    let extension = Path::new(file_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    // Uploads accept JPEG's long extension, but stored identifiers use only the canonical suffix.
    let descriptor = attachment_type(if extension == "jpeg" {
        "jpg"
    } else {
        &extension
    })?;
    let supplied = mime_type.trim().to_ascii_lowercase();
    if !supplied.is_empty()
        && supplied != "application/octet-stream"
        && supplied != descriptor.1
        && !(descriptor.0 == "md" && supplied == "text/plain")
        && !(descriptor.0 == "csv" && supplied == "application/vnd.ms-excel")
    {
        return Err(NotesError::new(
            "invalid_parameters",
            "Attachment MIME type does not match its extension",
        ));
    }
    Ok(descriptor)
}

pub(super) fn validate_attachment_id(value: &str) -> Result<String, NotesError> {
    let (uuid, extension) = value
        .rsplit_once('.')
        .ok_or_else(|| NotesError::new("invalid_parameters", "Invalid attachment ID"))?;
    let uuid = Uuid::parse_str(uuid)
        .map_err(|_| NotesError::new("invalid_parameters", "Invalid attachment ID"))?;
    attachment_mime_from_extension(extension)?;
    let canonical = format!("{}.{}", uuid, extension.to_ascii_lowercase());
    if canonical != value {
        return Err(NotesError::new(
            "invalid_parameters",
            "Invalid attachment ID",
        ));
    }
    Ok(canonical)
}

pub(super) fn attachment_mime_from_name(value: &str) -> Result<&'static str, NotesError> {
    let extension = Path::new(value)
        .extension()
        .and_then(|candidate| candidate.to_str())
        .unwrap_or_default();
    attachment_mime_from_extension(extension)
}

pub(super) fn attachment_mime_from_extension(extension: &str) -> Result<&'static str, NotesError> {
    Ok(attachment_type(extension)?.1)
}

fn attachment_type(extension: &str) -> Result<(&'static str, &'static str, bool), NotesError> {
    Ok(match extension {
        "png" => ("png", "image/png", true),
        "jpg" => ("jpg", "image/jpeg", true),
        "gif" => ("gif", "image/gif", true),
        "webp" => ("webp", "image/webp", true),
        "pdf" => ("pdf", "application/pdf", false),
        "txt" => ("txt", "text/plain", false),
        "md" => ("md", "text/markdown", false),
        "csv" => ("csv", "text/csv", false),
        "json" => ("json", "application/json", false),
        _ => {
            return Err(NotesError::new(
                "invalid_parameters",
                "Attachment type is not allowed",
            ))
        }
    })
}
