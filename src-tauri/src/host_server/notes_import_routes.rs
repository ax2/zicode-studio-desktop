//! Folder, external file and single Markdown imports through the desktop Host.
#[cfg(test)]
mod tests;

use super::{
    ensure_notes_authorized, notes_api_error, notes_unavailable, ExportAllNotesQuery, HostState,
    MAX_BACKUP_HTTP_BODY_BYTES,
};
use crate::notes_vault::{NotesError, NotesVault};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route(
            "/v2/notes/import-folder",
            post(import_notes_folder).layer(DefaultBodyLimit::max(MAX_BACKUP_HTTP_BODY_BYTES)),
        )
        .route(
            "/v2/notes/import-external",
            post(import_external_notes).layer(DefaultBodyLimit::max(MAX_BACKUP_HTTP_BODY_BYTES)),
        )
        .route("/v2/notes/import-markdown", post(import_markdown_note))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportMarkdownRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    file_name: String,
    markdown: String,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum DuplicateStrategy {
    #[default]
    NewCopy,
    Skip,
}

impl DuplicateStrategy {
    fn review(
        self,
        enabled: bool,
        confirmed: bool,
    ) -> Result<Option<Self>, (StatusCode, Json<Value>)> {
        if self == Self::Skip && (!enabled || !confirmed) {
            return Err(notes_api_error(NotesError::new(
                "invalid_parameters",
                "Preview the JEX file or Markdown folder before skipping conflicting notes",
            )));
        }
        Ok(enabled.then_some(self))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExternalNotesImportQuery {
    #[serde(flatten)]
    scope: ExportAllNotesQuery,
    file_name: String,
    #[serde(default)]
    confirmed_digest: Option<String>,
    #[serde(default)]
    duplicate_strategy: DuplicateStrategy,
    #[serde(default)]
    target_notebook_id: Option<String>,
}

async fn import_external_notes(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ExternalNotesImportQuery>,
    bytes: Bytes,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(
        &state,
        &query.scope.scene_id,
        query.confirmed_digest.is_some(),
    )?;
    let mut reviewed_input = Sha256::new();
    reviewed_input.update(query.scope.workspace_id.as_bytes());
    reviewed_input.update([0]);
    reviewed_input.update(query.file_name.as_bytes());
    reviewed_input.update([0]);
    reviewed_input.update(&bytes);
    let digest = format!("{:x}", reviewed_input.finalize());
    let review = query.duplicate_strategy.review(
        query.file_name.to_ascii_lowercase().ends_with(".jex"),
        query.confirmed_digest.is_some(),
    )?;
    if review.is_none() {
        verify_import_digest(query.confirmed_digest.as_deref(), &digest)?;
    }
    let supports_existing =
        crate::notes_vault::external_import_supports_existing_notebook(&query.file_name);
    if query.target_notebook_id.is_some()
        && (!supports_existing || query.confirmed_digest.is_none())
    {
        return Err(notes_api_error(NotesError::new(
            "invalid_parameters",
            "Choose an existing notebook only when confirming a plain text or Markdown note",
        )));
    }
    let vault = state
        .notes
        .lock()
        .map_err(|_| notes_unavailable())?
        .scoped(&query.scope.workspace_id)
        .map_err(notes_api_error)?;
    tokio::task::spawn_blocking(move || {
        let (bundle, warnings) =
            crate::notes_vault::prepare_external_import(&query.file_name, bytes.as_ref())
                .map_err(notes_api_error)?;
        if let Some(target) = query.target_notebook_id {
            let draft = bundle
                .notebooks
                .into_iter()
                .next()
                .and_then(|book| book.notes.into_iter().next())
                .ok_or_else(notes_unavailable)?;
            let note = vault
                .create_note(
                    &target,
                    &draft.summary.title,
                    &draft.content,
                    draft.summary.tags,
                    draft.summary.icon,
                    draft.summary.source,
                )
                .map_err(notes_api_error)?;
            return Ok(Json(json!({ "note": note, "warnings": warnings })));
        }
        finish_external_import(
            vault,
            bundle,
            warnings,
            digest,
            query.confirmed_digest.as_deref(),
            supports_existing,
            review,
        )
    })
    .await
    .map_err(|_| notes_unavailable())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FolderNotesImportQuery {
    #[serde(flatten)]
    scope: ExportAllNotesQuery,
    #[serde(default)]
    confirmed_digest: Option<String>,
    #[serde(default)]
    duplicate_strategy: DuplicateStrategy,
}

async fn import_notes_folder(
    State(state): State<Arc<HostState>>,
    Query(query): Query<FolderNotesImportQuery>,
    mut multipart: axum::extract::Multipart,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(
        &state,
        &query.scope.scene_id,
        query.confirmed_digest.is_some(),
    )?;
    let mut files = std::collections::BTreeMap::new();
    let mut total_bytes = 0usize;
    let bad_upload = || {
        notes_api_error(NotesError::new(
            "invalid_parameters",
            "Invalid Markdown folder upload",
        ))
    };
    while let Some(field) = multipart.next_field().await.map_err(|_| bad_upload())? {
        if files.len() >= crate::notes_vault::MAX_FOLDER_FILES {
            return Err(notes_api_error(NotesError::new(
                "payload_too_large",
                "The selected folder contains more than 4,096 files",
            )));
        }
        let path = field.name().ok_or_else(bad_upload)?.to_owned();
        if path.len() > 1024 || files.contains_key(&path) {
            return Err(bad_upload());
        }
        let bytes = field.bytes().await.map_err(|_| bad_upload())?;
        total_bytes += bytes.len();
        if total_bytes > crate::notes_vault::MAX_FOLDER_BYTES {
            return Err(notes_api_error(NotesError::new(
                "payload_too_large",
                "The selected folder exceeds 64 MiB",
            )));
        }
        files.insert(path, bytes);
    }
    let vault = state
        .notes
        .lock()
        .map_err(|_| notes_unavailable())?
        .scoped(&query.scope.workspace_id)
        .map_err(notes_api_error)?;
    tokio::task::spawn_blocking(move || {
        let mut hash = Sha256::new();
        hash.update(b"notes-import-directory\0");
        hash.update(query.scope.workspace_id.as_bytes());
        hash.update([0]);
        for (path, bytes) in &files {
            hash.update((path.len() as u64).to_le_bytes());
            hash.update(path.as_bytes());
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
        }
        let digest = format!("{:x}", hash.finalize());
        let review = query
            .duplicate_strategy
            .review(true, query.confirmed_digest.is_some())?;
        let (bundle, warnings) =
            crate::notes_vault::prepare_folder_import(files).map_err(notes_api_error)?;
        finish_external_import(
            vault,
            bundle,
            warnings,
            digest,
            query.confirmed_digest.as_deref(),
            false,
            review,
        )
    })
    .await
    .map_err(|_| notes_unavailable())?
}

fn verify_import_digest(
    expected: Option<&str>,
    digest: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    if expected.is_some_and(|expected| expected != digest) {
        return Err(notes_api_error(NotesError::new(
            "invalid_parameters",
            "The selected files changed after preview",
        )));
    }
    Ok(())
}

fn finish_external_import(
    vault: NotesVault,
    mut bundle: crate::notes_vault::VaultExportBundle,
    warnings: Vec<String>,
    mut digest: String,
    confirmed: Option<&str>,
    supports_existing: bool,
    strategy: Option<DuplicateStrategy>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let mut review = strategy
        .map(|_| vault.review_external_import(&bundle))
        .transpose()
        .map_err(notes_api_error)?;
    if let Some(review) = &review {
        digest = review.digest(&digest, &bundle);
    }
    if strategy.is_some() && confirmed.is_some_and(|value| value != digest) {
        return Err(notes_api_error(NotesError::new(
            "invalid_parameters",
            "The selected files or existing notes changed after preview. Preview the import again.",
        )));
    }
    verify_import_digest(confirmed, &digest)?;
    if confirmed.is_some() {
        let skipped = if strategy == Some(DuplicateStrategy::Skip) {
            let review = review.take().ok_or_else(notes_unavailable)?;
            if review.incomplete {
                return Err(notes_api_error(NotesError::new(
                    "invalid_parameters",
                    "The duplicate scan is incomplete. Import copies or narrow the import.",
                )));
            }
            review.apply(&mut bundle)
        } else {
            0
        };
        let notebooks = vault.import_all_export(bundle).map_err(notes_api_error)?;
        return Ok(Json(json!({
            "notebooks": notebooks, "warnings": warnings, "skippedNotes": skipped,
        })));
    }
    let current = vault.list_notebooks().map_err(notes_api_error)?;
    let previews = bundle
        .notebooks
        .iter()
        .map(|book| {
            let source_title = &book.notebook.title;
            let title = format!("{source_title} (Imported)");
            let title_exists = current.iter().any(|existing| {
                existing.title.eq_ignore_ascii_case(source_title)
                    || existing.title.eq_ignore_ascii_case(&title)
            });
            json!({
                "id": book.notebook.id,
                "parentId": book.notebook.parent_id,
                "titleExists": title_exists,
                "title": title,
                "noteCount": book.notes.len(),
                "attachmentCount": book.attachments.len(),
                "conflicts": review.as_ref().and_then(|review| review.conflicts.get(&book.notebook.id)),
            })
        })
        .collect::<Vec<_>>();
    let mut result = json!({
        "digest": digest, "preview": previews, "warnings": warnings,
        "duplicateStrategy": "newCopy",
    });
    if let Some(review) = &review {
        result["duplicateReviewIncomplete"] = json!(review.incomplete);
    }
    if supports_existing {
        result["targetNotebooks"] = Value::Array(
            current
                .iter()
                .map(|book| json!({ "id": book.id, "title": book.title }))
                .collect(),
        );
    }
    Ok(Json(result))
}

async fn import_markdown_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ImportMarkdownRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let note = scoped
        .import_markdown(&request.notebook_id, &request.file_name, &request.markdown)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "note": note })))
}
