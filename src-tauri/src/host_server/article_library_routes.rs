//! Local Markdown article library exposed through the desktop Host.
use super::{
    api_error, articles_system_root, ensure_articles_authorized, plugin_api_error,
    ArticlesSceneQuery, HostState,
};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/articles", get(list_articles_http))
        .route("/v2/articles/article", get(read_article_http))
        .route("/v2/articles/save", post(save_article_http))
        .route("/v2/articles/delete", post(delete_article_http))
        .route("/v2/articles/sync", post(sync_articles_http))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadArticleQuery {
    scene_id: String,
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveArticleRequest {
    scene_id: String,
    slug: String,
    markdown: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteArticleRequest {
    scene_id: String,
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncArticlesRequest {
    scene_id: String,
    source_dir: String,
}

async fn list_articles_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ArticlesSceneQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_articles_authorized(&state, &query.scene_id)?;
    let system_root = articles_system_root()?;
    let articles = crate::articles::list(&system_root).map_err(|error| {
        plugin_api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "articles_unavailable",
            &error,
        )
    })?;
    Ok(Json(json!({ "articles": articles })))
}

async fn read_article_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ReadArticleQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_articles_authorized(&state, &query.scene_id)?;
    let system_root = articles_system_root()?;
    let article = crate::articles::read(&system_root, &query.slug)
        .map_err(|error| plugin_api_error(StatusCode::NOT_FOUND, "article_not_found", &error))?;
    Ok(Json(serde_json::to_value(article).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize article",
        )
    })?))
}

async fn save_article_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<SaveArticleRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_articles_authorized(&state, &request.scene_id)?;
    let system_root = articles_system_root()?;
    crate::articles::save(&system_root, &request.slug, &request.markdown)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "invalid_article", &error))?;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_article_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<DeleteArticleRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_articles_authorized(&state, &request.scene_id)?;
    let system_root = articles_system_root()?;
    let deleted = crate::articles::delete(&system_root, &request.slug)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "invalid_article", &error))?;
    Ok(Json(json!({ "deleted": deleted })))
}

async fn sync_articles_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<SyncArticlesRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_articles_authorized(&state, &request.scene_id)?;
    let system_root = articles_system_root()?;
    let copied = crate::articles::sync_from_dir(&system_root, &request.source_dir)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "sync_failed", &error))?;
    Ok(Json(json!({ "copied": copied })))
}
