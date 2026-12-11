//! Legacy Image Tools HTTP processing, concatenation and result retrieval.

use super::{api_error, plugin_api_error, HostState, MAX_IDPHOTO_HTTP_BODY_BYTES};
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
            "/v2/imagetools/process",
            post(process_image_http).layer(DefaultBodyLimit::max(MAX_IDPHOTO_HTTP_BODY_BYTES)),
        )
        .route(
            "/v2/imagetools/concat",
            post(concat_images_http).layer(DefaultBodyLimit::max(MAX_IDPHOTO_HTTP_BODY_BYTES)),
        )
        .route("/v2/imagetools/file", get(read_imagetools_file))
}

async fn process_image_http(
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
    ensure_imagetools_authorized(&state, &scene_id)?;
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
    let input: crate::image_tools::ImageProcessRequest =
        serde_json::from_value(request).map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "invalid_parameters",
                &format!("Invalid image input: {error}"),
            )
        })?;
    let result = crate::image_tools::process(&input, &workspace_root, &workspace_id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "process_failed", &error))?;
    Ok(Json(serde_json::to_value(result).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize image result",
        )
    })?))
}

async fn concat_images_http(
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
    ensure_imagetools_authorized(&state, &scene_id)?;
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
    let input: crate::image_tools::ImageConcatRequest =
        serde_json::from_value(request).map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "invalid_parameters",
                &format!("Invalid concat input: {error}"),
            )
        })?;
    let result = crate::image_tools::concat(&input, &workspace_root, &workspace_id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "concat_failed", &error))?;
    Ok(Json(serde_json::to_value(result).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize image result",
        )
    })?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageToolsFileQuery {
    workspace_id: String,
    file: String,
}

async fn read_imagetools_file(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ImageToolsFileQuery>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let mime = crate::image_tools::output::result_mime(&query.file).ok_or_else(|| {
        plugin_api_error(
            StatusCode::BAD_REQUEST,
            "invalid_file_name",
            "invalid image file name",
        )
    })?;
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
    let bytes = crate::image_tools::output::read(&workspace_root, &query.file).map_err(|_| {
        plugin_api_error(
            StatusCode::NOT_FOUND,
            "file_not_found",
            "image file not found",
        )
    })?;
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, mime)
        .header(axum::http::header::CACHE_CONTROL, "private, max-age=300")
        .header("x-content-type-options", "nosniff")
        .body(Body::from(bytes))
        .map_err(|_| {
            plugin_api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "stream_failed",
                "cannot stream image file",
            )
        })
}

fn ensure_imagetools_authorized(
    state: &HostState,
    scene_id: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let plugin = registry
        .execution_plugin(scene_id, "com.zicode.imagetools")
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| {
            plugin_api_error(
                StatusCode::FORBIDDEN,
                "plugin_not_enabled",
                "Image Tools is not enabled in this scene",
            )
        })?;
    if !plugin
        .permission_grants
        .get("storage.plugin")
        .copied()
        .unwrap_or(false)
    {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Image Tools storage permission is not granted",
        ));
    }
    Ok(())
}
