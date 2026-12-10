//! Legacy ID Photo desktop layout and PNG retrieval through the Host.
use super::{
    api_error, idphoto_permission_revision, plugin_api_error, HostState,
    MAX_IDPHOTO_HTTP_BODY_BYTES,
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::StatusCode,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route(
            "/v2/idphoto/layout",
            post(layout_idphoto_http).layer(DefaultBodyLimit::max(MAX_IDPHOTO_HTTP_BODY_BYTES)),
        )
        .route("/v2/idphoto/file", get(read_idphoto_file))
}

async fn layout_idphoto_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<Value>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let scene_id = request
        .get("sceneId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let workspace_id = request
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "workspaceId is required"))?
        .to_string();
    idphoto_permission_revision(&state, &scene_id)?;
    let workspace_root = state
        .data
        .workspace_root_path(&workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let input: crate::idphoto::IdPhotoRequest =
        serde_json::from_value(request).map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "invalid_parameters",
                &format!("Invalid idphoto input: {error}"),
            )
        })?;
    // The workbench sends the selected preview. Only the Pi capability accepts
    // workspace paths, which are resolved through the registered root handle.
    if !input.image.starts_with("data:") {
        return Err(plugin_api_error(
            StatusCode::BAD_REQUEST,
            "invalid_parameters",
            "Choose a photo in ID Photo Layout before generating a sheet.",
        ));
    }
    let result = crate::idphoto::layout(&input, &workspace_root, &workspace_id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "layout_failed", &error))?;
    Ok(Json(serde_json::to_value(result).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize idphoto result",
        )
    })?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IdPhotoFileQuery {
    workspace_id: String,
    file: String,
}

async fn read_idphoto_file(
    State(state): State<Arc<HostState>>,
    Query(query): Query<IdPhotoFileQuery>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let workspace_root = state
        .data
        .workspace_root_path(&query.workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let bytes = crate::idphoto::output::read(&workspace_root, &query.file).map_err(|error| {
        if error.kind() == std::io::ErrorKind::InvalidInput {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "invalid_file_name",
                "invalid idphoto file name",
            )
        } else {
            plugin_api_error(
                StatusCode::NOT_FOUND,
                "file_not_found",
                "idphoto file not found",
            )
        }
    })?;
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, "image/png")
        .header(axum::http::header::CACHE_CONTROL, "private, max-age=300")
        .header("x-content-type-options", "nosniff")
        .body(Body::from(bytes))
        .map_err(|_| {
            plugin_api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "stream_failed",
                "cannot stream idphoto file",
            )
        })
}
