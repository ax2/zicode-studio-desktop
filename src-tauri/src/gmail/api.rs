use super::oauth::{self, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use futures_util::{stream, StreamExt, TryStreamExt};
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const BASE: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
pub fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
async fn get(
    client: &Client,
    url: &str,
    access: &str,
    q: &[(&str, &str)],
    limit: usize,
) -> Result<Value> {
    let res = client
        .get(url)
        .bearer_auth(access)
        .query(q)
        .send()
        .await
        .map_err(|_| "gmail_network")?;
    decode(res, limit).await
}

async fn decode(res: reqwest::Response, limit: usize) -> Result<Value> {
    if !res.status().is_success() {
        return Err(match res.status().as_u16() {
            400 => "gmail_bad_request",
            401 => "gmail_reauthorize",
            403 => forbidden_error(res).await,
            404 => "gmail_not_found",
            429 => "gmail_rate_limited",
            _ => "gmail_api_failed",
        });
    }
    serde_json::from_slice(&oauth::bytes(res, limit).await?).map_err(|_| "gmail_invalid_response")
}

pub(super) fn validate_mutation(ids: &[String], add: &[String], remove: &[String]) -> Result<()> {
    if ids.is_empty() || ids.len() > 50 || add.len() > 50 || remove.len() > 50
        || !ids.iter().chain(add).chain(remove).all(|id| valid_id(id))
        || ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len()
        || add.iter().any(|id| remove.contains(id))
    {
        return Err("gmail_invalid");
    }
    Ok(())
}

fn message_labels(message: &Value, id: &str) -> Result<Vec<String>> {
    if message["id"] != id {
        return Err("gmail_invalid_response");
    }
    match message.get("labelIds") {
        None => Ok(Vec::new()),
        Some(labels) => labels.as_array().ok_or("gmail_invalid_response")?.iter()
            .map(|label| label.as_str().filter(|s| valid_id(s)).map(str::to_owned)
                .ok_or("gmail_invalid_response"))
            .collect(),
    }
}

async fn write_message(
    client: &Client, base: &str, token: &str, id: &str, action: &str, body: Option<Value>,
) -> Result<Vec<String>> {
    if !valid_id(id) {
        return Err("gmail_invalid");
    }
    let mut request = client.post(format!("{base}/messages/{id}/{action}"))
        .bearer_auth(token)
        .query(&[("fields", "id,labelIds")]);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|_| "gmail_network")?;
    message_labels(&decode(response, 131072).await?, id)
}

pub(super) async fn modify_message(
    client: &Client, base: &str, token: &str, id: &str, add_labels: &[String], remove_labels: &[String],
) -> Result<Vec<String>> {
    validate_mutation(&[id.to_owned()], add_labels, remove_labels)?;
    if add_labels.is_empty() && remove_labels.is_empty() {
        return Err("gmail_invalid");
    }
    write_message(client, base, token, id, "modify",
        Some(json!({"addLabelIds": add_labels, "removeLabelIds": remove_labels}))).await
}

pub(super) async fn trash_message(client: &Client, base: &str, token: &str, id: &str) -> Result<Vec<String>> {
    write_message(client, base, token, id, "trash", None).await
}

pub(super) async fn current_labels(client: &Client, base: &str, token: &str, id: &str) -> Result<Vec<String>> {
    if !valid_id(id) {
        return Err("gmail_invalid");
    }
    let data = get(client, &format!("{base}/messages/{id}"), token,
        &[("format", "minimal"), ("fields", "id,labelIds")], 131072).await?;
    message_labels(&data, id)
}
async fn forbidden_error(response: reqwest::Response) -> &'static str {
    let details = oauth::bytes(response, 8 * 1024)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<Value>(&body).ok());
    let rate_limited = details
        .as_ref()
        .and_then(|value| value.pointer("/error/errors"))
        .and_then(Value::as_array)
        .is_some_and(|reasons| {
            reasons.iter().any(|detail| {
                matches!(
                    detail["reason"].as_str(),
                    Some("rateLimitExceeded" | "userRateLimitExceeded")
                )
            })
        });
    if rate_limited {
        "gmail_rate_limited"
    } else {
        "gmail_permission_denied"
    }
}

pub async fn profile(client: &Client, base: &str, token: &str) -> Result<String> {
    get(client, &format!("{base}/profile"), token, &[], 8192).await?["emailAddress"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or("gmail_invalid_response")
}
fn summary(m: &Value) -> Result<Value> {
    let id = m["id"]
        .as_str()
        .filter(|s| valid_id(s))
        .ok_or("gmail_invalid_response")?;
    let header = |name: &str| {
        m["payload"]["headers"]
            .as_array()
            .and_then(|items| {
                items.iter().find(|h| {
                    h["name"]
                        .as_str()
                        .is_some_and(|s| s.eq_ignore_ascii_case(name))
                })
            })
            .and_then(|v| v["value"].as_str())
    };
    let mut summary = json!({"id":id,"internalDate":m["internalDate"].as_str().and_then(|s|s.parse::<i64>().ok()).unwrap_or(0),"from":header("From").unwrap_or_default(),"subject":header("Subject").unwrap_or_default(),"date":header("Date").unwrap_or_default(),"snippet":m["snippet"].as_str().unwrap_or("")});
    // Optional display fields keep older saved summaries and reply metadata compatible.
    if let Some(sent_at) =
        header("Date").and_then(|raw| chrono::DateTime::parse_from_rfc2822(raw.trim()).ok())
    {
        summary["sentAtMs"] = json!(sent_at.timestamp_millis());
    }
    for (name, key) in [("To", "to"), ("Cc", "cc")] {
        if let Some(value) = header(name)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 4096)
        {
            summary[key] = json!(value);
        }
    }
    if let Some(labels) = m["labelIds"].as_array().filter(|labels| labels.iter().all(|id| {
        id.as_str().is_some_and(valid_id)
    })) {
        summary["unread"] = json!(labels.iter().any(|label| label == "UNREAD"));
        summary["starred"] = json!(labels.iter().any(|label| label == "STARRED"));
    }
    summary["reply"] = json!(super::reply::metadata(m, header));
    Ok(summary)
}
pub async fn labels(client: &Client, base: &str, token: &str) -> Result<Value> {
    let data = get(
        client,
        &format!("{base}/labels"),
        token,
        &[],
        2 * 1024 * 1024,
    )
    .await?;
    label_directory(&data)
}

fn label_directory(data: &Value) -> Result<Value> {
    let rows = data["labels"].as_array().ok_or("gmail_invalid_response")?;
    let mut labels = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row["id"]
            .as_str()
            .filter(|id| valid_id(id))
            .ok_or("gmail_invalid_response")?;
        let name = row["name"]
            .as_str()
            .filter(|name| !name.is_empty())
            .ok_or("gmail_invalid_response")?;
        let mut label = json!({ "id": id, "name": name });
        if let Some(label_type @ ("system" | "user")) = row["type"].as_str() {
            label["type"] = json!(label_type);
        }
        labels.push(label);
    }
    Ok(json!(labels))
}

#[cfg(test)]
mod label_directory_tests {
    use super::*;

    #[test]
    fn label_metadata_keeps_provider_identity_type_and_legacy_shape() {
        let raw = json!({ "labels": [
            { "id": "INBOX", "name": "Inbox", "type": "system" },
            { "id": "Label_12", "name": "Projects/Archive", "type": "user" },
            { "id": "old", "name": "Cached", "other": true }
        ] });
        assert_eq!(label_directory(&raw).unwrap(), json!([
            { "id": "INBOX", "name": "Inbox", "type": "system" },
            { "id": "Label_12", "name": "Projects/Archive", "type": "user" },
            { "id": "old", "name": "Cached" }
        ]));
    }
}

pub async fn list(
    client: &Client,
    base: &str,
    token: &str,
    label: &str,
    cursor: Option<&str>,
    limit: u8,
) -> Result<Value> {
    if !valid_id(label)
        || !(1..=30).contains(&limit)
        || cursor.is_some_and(|p| p.len() > 2048 || p.chars().any(char::is_control))
    {
        return Err("gmail_invalid");
    }
    let max = limit.to_string();
    let mut query = vec![("labelIds", label), ("maxResults", max.as_str())];
    if matches!(label, "SPAM" | "TRASH") {
        query.push(("includeSpamTrash", "true"));
    }
    if let Some(c) = cursor {
        query.push(("pageToken", c))
    }
    let data = get(client, &format!("{base}/messages"), token, &query, 131072)
        .await
        .map_err(|e| {
            if cursor.is_some() && e == "gmail_bad_request" {
                "gmail_page_expired"
            } else {
                e
            }
        })?;
    let ids = match data.get("messages") {
        None => vec![],
        Some(v) => v
            .as_array()
            .ok_or("gmail_invalid_response")?
            .iter()
            .map(|m| {
                m["id"]
                    .as_str()
                    .filter(|s| valid_id(s))
                    .map(str::to_owned)
                    .ok_or("gmail_invalid_response")
            })
            .collect::<Result<Vec<_>>>()?,
    };
    if ids.len() > limit as usize {
        return Err("gmail_invalid_response");
    }
    let items: Vec<_> = stream::iter(ids)
        .map(|id: String| async move {
            match metadata(client, base, token, &id).await {
                Ok(m) if has_label(&m, label)? => summary(&m).map(Some),
                Ok(_) | Err("gmail_not_found") => Ok(None),
                Err(e) => Err(e),
            }
        })
        .buffered(4)
        .try_collect()
        .await?;
    Ok(
        json!({"items":items.into_iter().flatten().collect::<Vec<_>>(),"nextCursor":data["nextPageToken"].as_str()}),
    )
}
async fn metadata(client: &Client, base: &str, token: &str, id: &str) -> Result<Value> {
    if !valid_id(id) {
        return Err("gmail_invalid");
    }
    let message = get(
        client,
        &format!("{base}/messages/{id}"),
        token,
        &[
            ("format", "metadata"),
            ("metadataHeaders", "From"),
            ("metadataHeaders", "To"),
            ("metadataHeaders", "Cc"),
            ("metadataHeaders", "Date"),
            ("metadataHeaders", "Subject"),
            ("metadataHeaders", "Reply-To"),
            ("metadataHeaders", "Message-ID"),
            ("metadataHeaders", "References"),
            ("metadataHeaders", "In-Reply-To"),
        ],
        131072,
    )
    .await?;
    if message["id"] != id {
        return Err("gmail_invalid_response");
    }
    Ok(message)
}

fn has_label(m: &Value, label: &str) -> Result<bool> {
    match m.get("labelIds") {
        None => Ok(false),
        Some(labels) => Ok(labels
            .as_array()
            .ok_or("gmail_invalid_response")?
            .iter()
            .any(|v| v == label)),
    }
}

pub enum Membership {
    Present(Value),
    OutsideLabel,
    Deleted,
}

pub async fn membership(
    client: &Client,
    base: &str,
    token: &str,
    label: &str,
    ids: std::collections::BTreeSet<String>,
) -> Result<Vec<(String, Membership)>> {
    stream::iter(ids)
        .map(|id| async move {
            match metadata(client, base, token, &id).await {
                Err("gmail_not_found") => Ok((id, Membership::Deleted)),
                Err(error) => Err(error),
                Ok(m) => {
                    let belongs = has_label(&m, label)?;
                    Ok((
                        id,
                        if belongs {
                            Membership::Present(summary(&m)?)
                        } else {
                            Membership::OutsideLabel
                        },
                    ))
                }
            }
        })
        .buffered(4)
        .try_collect()
        .await
}

fn history_id(data: &Value) -> Result<String> {
    data["historyId"]
        .as_str()
        .filter(|s| s.parse::<u64>().is_ok())
        .map(str::to_owned)
        .ok_or("gmail_invalid_response")
}
pub async fn latest_history(client: &Client, base: &str, token: &str) -> Result<String> {
    history_id(&get(client, &format!("{base}/profile"), token, &[], 8192).await?)
}

// Read unfiltered history: a label filter can omit removals from that label.
pub async fn changes(
    client: &Client,
    base: &str,
    token: &str,
    start: &str,
    label: &str,
    cached: &std::collections::BTreeSet<String>,
) -> Result<(String, std::collections::BTreeSet<String>)> {
    let mut ids = std::collections::BTreeSet::new();
    let mut seen = std::collections::HashSet::new();
    let mut page = None::<String>;
    loop {
        let mut query = vec![("startHistoryId", start), ("maxResults", "100")];
        if let Some(ref p) = page {
            query.push(("pageToken", p));
        }
        let rows = get(
            client,
            &format!("{base}/history"),
            token,
            &query,
            4 * 1024 * 1024,
        )
        .await?;
        if let Some(history) = rows.get("history") {
            for event in history.as_array().ok_or("gmail_invalid_response")? {
                for kind in [
                    "messagesAdded",
                    "messagesDeleted",
                    "labelsAdded",
                    "labelsRemoved",
                ] {
                    if let Some(values) = event.get(kind) {
                        for v in values.as_array().ok_or("gmail_invalid_response")? {
                            let id = v["message"]["id"].as_str();
                            if kind.starts_with("labels") {
                                let labels =
                                    v["labelIds"].as_array().ok_or("gmail_invalid_response")?;
                                let changes_membership = labels.iter().any(|value| value == label);
                                let changes_known_flags = id.is_some_and(|id| cached.contains(id))
                                    && labels.iter().any(|value| value == "UNREAD" || value == "STARRED");
                                if !changes_membership && !changes_known_flags {
                                    continue;
                                }
                            }
                            ids.insert(
                                id.filter(|id| valid_id(id))
                                    .ok_or("gmail_invalid_response")?
                                    .to_owned(),
                            );
                        }
                    }
                }
            }
        }
        match rows.get("nextPageToken") {
            None => return Ok((history_id(&rows)?, ids)),
            Some(v) => {
                let next = v
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 2048)
                    .ok_or("gmail_invalid_response")?;
                if !seen.insert(next.to_owned()) {
                    return Err("gmail_invalid_response");
                }
                page = Some(next.to_owned());
            }
        }
    }
}

fn body_part(p: &Value, mime: &str, depth: u8) -> Result<Option<String>> {
    if depth > 20 {
        return Err("gmail_message_too_complex");
    }
    if p["headers"].as_array().is_some_and(|headers| {
        headers.iter().any(|header| {
            header["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("Content-Disposition"))
                && header["value"]
                    .as_str()
                    .and_then(|v| v.split(';').next())
                    .is_some_and(|v| v.trim().eq_ignore_ascii_case("attachment"))
        })
    }) || p
        .get("filename")
        .and_then(Value::as_str)
        .is_some_and(|v| !v.is_empty())
    {
        return Ok(None);
    }
    if p["mimeType"]
        .as_str()
        .is_some_and(|kind| kind.eq_ignore_ascii_case(mime))
    {
        if let Some(encoded) = p["body"]["data"].as_str() {
            let body = URL_SAFE_NO_PAD
                .decode(encoded.trim_end_matches('='))
                .map_err(|_| "gmail_invalid_response")?;
            if body.len() > 1024 * 1024 {
                return Err("gmail_response_too_large");
            }
            return Ok(Some(String::from_utf8_lossy(&body).into_owned()));
        }
    }
    if let Some(parts) = p["parts"].as_array().filter(|_| {
        p["mimeType"]
            .as_str()
            .is_some_and(|kind| kind.starts_with("multipart/"))
    }) {
        for part in parts {
            if let Some(v) = body_part(part, mime, depth + 1)? {
                return Ok(Some(v));
            }
        }
    }
    Ok(None)
}
fn attachments<'a>(part: &'a Value, depth: u8, found: &mut Vec<&'a Value>) -> Result<()> {
    if depth > 20 || found.len() >= 1024 {
        return Err("gmail_message_too_complex");
    }
    let named = part["filename"]
        .as_str()
        .is_some_and(|name| !name.is_empty());
    let attached = part["headers"].as_array().is_some_and(|headers| {
        headers.iter().any(|h| {
            h["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("Content-Disposition"))
                && h["value"]
                    .as_str()
                    .and_then(|v| v.split(';').next())
                    .is_some_and(|v| v.trim().eq_ignore_ascii_case("attachment"))
        })
    });
    if named || attached {
        found.push(part);
    } else if part["mimeType"]
        .as_str()
        .is_some_and(|mime| mime.starts_with("multipart/"))
    {
        for child in part["parts"].as_array().into_iter().flatten() {
            attachments(child, depth + 1, found)?;
        }
    }
    Ok(())
}
fn attachment_name(part: &Value) -> &str {
    part["filename"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment.bin")
}
fn attachment_source(part: &Value) -> Option<String> {
    let part_id = part["partId"].as_str();
    let remote_id = part["body"]["attachmentId"].as_str();
    let inline = part["body"]["data"].as_str().map(|data| data.trim_end_matches('='));
    if part_id.is_none() && remote_id.is_none() && inline.is_none() {
        return None;
    }
    let identity = json!([part_id, remote_id, inline]);
    Some(format!("{:x}", Sha256::digest(identity.to_string().as_bytes())))
}
async fn full_message(client: &Client, base: &str, token: &str, id: &str) -> Result<Value> {
    if !valid_id(id) {
        return Err("gmail_invalid");
    }
    let m = get(
        client,
        &format!("{base}/messages/{id}"),
        token,
        &[("format", "full")],
        3 * 1024 * 1024,
    )
    .await?;
    if m["id"] != id {
        return Err("gmail_invalid_response");
    }
    Ok(m)
}
fn inline_parts<'a>(part: &'a Value, html: &str, depth: u8, found: &mut Vec<(&'a Value, &'a str, &'a str, u64)>) {
    use studio_alibaba_mail::inline_images as images;
    if depth > 20 || found.len() >= images::MAX_INLINE_IMAGES { return; }
    if let Some(mime) = part["mimeType"].as_str() {
        if mime.starts_with("multipart/") {
            for child in part["parts"].as_array().into_iter().flatten() {
                inline_parts(child, html, depth + 1, found);
            }
            return;
        }
        if !matches!(mime.to_ascii_lowercase().as_str(), "image/png" | "image/jpeg" | "image/webp" | "image/gif") { return; }
        let find_header = |name: &str| {
            part["headers"].as_array()?.iter().find_map(|header| {
                header["name"].as_str().filter(|field| field.eq_ignore_ascii_case(name))?;
                header["value"].as_str()
            })
        };
        if find_header("Content-Disposition").and_then(|value| value.split(';').next())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("attachment")) { return; }
        if let (Some(cid), Some(size)) = (
            find_header("Content-ID").and_then(images::content_id),
            part["body"]["size"].as_u64().filter(|size| *size <= images::MAX_INLINE_BYTES as u64),
        ) {
            if images::referenced(html, cid) && !found.iter().any(|(_, existing, _, _)| existing.eq_ignore_ascii_case(cid)) {
                found.push((&part["body"], cid, mime, size));
            }
        }
    }
}

pub async fn read(client: &Client, base: &str, token: &str, id: &str) -> Result<Value> {
    let m = full_message(client, base, token, id).await?;
    let mut parts = Vec::new();
    attachments(&m["payload"], 0, &mut parts)?;
    let mut result = summary(&m)?;
    result["attachments"] = json!(parts
        .iter()
        .enumerate()
        .map(|(id, p)| json!({"id":id,"name":attachment_name(p),"size":p["body"]["size"],"source":attachment_source(p)}))
        .collect::<Vec<_>>());
    let body = body_part(&m["payload"], "text/plain", 0)?;
    let html = match body_part(&m["payload"], "text/html", 0) {
        Ok(html) => html,
        Err(_) if body.is_some() => None,
        Err(error) => return Err(error),
    };
    if let Some(html) = html.as_ref().map(|html| html.to_ascii_lowercase()).filter(|html| html.contains("cid:")) {
        let mut candidates = Vec::new();
        inline_parts(&m["payload"], &html, 0, &mut candidates);
        let mut images = Vec::new();
        for (part, cid, mime, size) in candidates {
            if let Ok(bytes) = attachment_bytes(client, base, token, id, part, size).await {
                if let Some(image) = studio_alibaba_mail::inline_images::inline_image(cid, mime, &bytes) {
                    images.push(image);
                }
            }
        }
        result["inlineImages"] = json!(images);
    }
    result["html"] = json!(html);
    result["plainText"] = json!(body);
    Ok(result)
}
pub async fn attachment(
    client: &Client,
    base: &str,
    token: &str,
    id: &str,
    index: usize,
    expected: &Value,
) -> Result<Vec<u8>> {
    const LIMIT: u64 = 25 * 1024 * 1024;
    let m = full_message(client, base, token, id).await?;
    let mut parts = Vec::new();
    attachments(&m["payload"], 0, &mut parts)?;
    let part = parts.get(index).ok_or("mail_attachment_missing")?;
    let body = &part["body"];
    let size = body["size"].as_u64().ok_or("gmail_invalid_response")?;
    if expected["name"] != attachment_name(part)
        || expected["size"].as_u64() != Some(size)
        || expected["source"].as_str().is_some_and(|source| attachment_source(part).as_deref() != Some(source))
    {
        return Err("mail_attachment_changed");
    }
    if size > LIMIT {
        return Err("gmail_response_too_large");
    }
    attachment_bytes(client, base, token, id, body, size).await
}

async fn attachment_bytes(
    client: &Client, base: &str, token: &str, id: &str, body: &Value, size: u64,
) -> Result<Vec<u8>> {
    let remote;
    let encoded = if let Some(key) = body["attachmentId"].as_str() {
        if key.is_empty()
            || key.len() > 2048
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("gmail_invalid_response");
        }
        remote = get(
            client,
            &format!("{base}/messages/{id}/attachments/{key}"),
            token,
            &[],
            (size as usize).div_ceil(3) * 4 + 4096,
        )
        .await?;
        if remote["size"].as_u64() != Some(size) {
            return Err("mail_attachment_changed");
        }
        remote["data"].as_str()
    } else {
        body["data"].as_str()
    };
    let bytes = URL_SAFE_NO_PAD
        .decode(
            encoded
                .ok_or("gmail_invalid_response")?
                .trim_end_matches('='),
        )
        .map_err(|_| "gmail_invalid_response")?;
    if bytes.len() as u64 != size {
        return Err("mail_attachment_changed");
    }
    Ok(bytes)
}
pub(super) fn valid_address(v: &str) -> bool {
    v.len() <= 254
        && v.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && !domain.is_empty()
                && !domain.contains('@')
                && local
                    .bytes()
                    .all(|x| x.is_ascii_alphanumeric() || b"._+-".contains(&x))
                && domain
                    .bytes()
                    .all(|x| x.is_ascii_alphanumeric() || b".-".contains(&x))
        })
}
pub(super) fn validate_message(from: &str, to: &str, subject: &str, body: &str) -> Result<()> {
    if !valid_address(from)
        || !valid_address(to)
        || subject.len() > 4096
        || subject.chars().any(char::is_control)
        || body.len() > 1_048_576
    {
        return Err("gmail_invalid_draft");
    }
    Ok(())
}
pub(super) fn mime_message(from: &str, to: &str, subject: &str, body: &str) -> Result<Vec<u8>> {
    validate_message(from, to, subject, body)?;
    let mut words = vec![];
    let mut part = String::new();
    for ch in subject.chars() {
        if part.len() + ch.len_utf8() > 42 {
            words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(part.as_bytes())));
            part.clear()
        }
        part.push(ch)
    }
    if !part.is_empty() {
        words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(part.as_bytes())))
    }
    let body = STANDARD.encode(
        body.replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\n', "\r\n"),
    );
    let folded = body
        .as_bytes()
        .chunks(76)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\r\n");
    Ok(format!("From: {from}\r\nTo: {to}\r\nSubject: {}\r\nDate: {}\r\nMessage-ID: <{}@zicode.local>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{folded}\r\n",words.join("\r\n "),chrono::Utc::now().to_rfc2822(),Uuid::new_v4()).into_bytes())
}
pub async fn send(
    client: &Client,
    base: &str,
    token: &str,
    raw: &str,
    thread: Option<&str>,
) -> (&'static str, Option<String>) {
    let payload = match thread {
        Some(thread) => json!({"raw":raw,"threadId":thread}),
        None => json!({"raw":raw}),
    };
    let Ok(res) = client
        .post(format!("{base}/messages/send"))
        .bearer_auth(token)
        .json(&payload)
        .send()
        .await
    else {
        return ("unknown", None);
    };
    if res.status().is_client_error() {
        return ("rejected", None);
    }
    if res.status().is_success() {
        if let Ok(bytes) = oauth::bytes(res, 65536).await {
            if let Ok(m) = serde_json::from_slice::<Value>(&bytes) {
                if let Some(id) = m["id"].as_str().filter(|s| valid_id(s)) {
                    return ("accepted", Some(id.into()));
                }
            }
        }
    }
    ("unknown", None)
}

#[cfg(test)]
mod display_header_tests {
    use super::*;

    #[test]
    fn unread_requires_a_complete_message_label_snapshot() {
        for (labels, expected) in [
            (json!(["INBOX", "UNREAD"]), Some(true)),
            (json!(["INBOX"]), Some(false)),
            (json!([]), Some(false)),
            (json!(["UNREAD", null]), None),
            (json!("UNREAD"), None),
            (Value::Null, None),
        ] {
            let message = summary(&json!({ "id": "saved-id", "labelIds": labels })).unwrap();
            assert_eq!(message.get("unread").and_then(Value::as_bool), expected);
        }
        assert!(summary(&json!({ "id": "legacy" })).unwrap().get("unread").is_none());
    }

    #[test]
    fn bounds_optional_display_headers_and_preserves_stable_id_and_internal_date() {
        let raw = json!({
            "id": "ab23",
            "internalDate": "1796878825000",
            "payload": {"headers": [
                {"name": "date", "value": "Thu, 10 Dec 2026 13:00:00 +0800"},
                {"name": "To", "value": " Operations <ops@example.test> "},
                {"name": "Cc", "value": "x".repeat(4097)}
            ]}
        });
        let fields = summary(&raw).unwrap();
        assert_eq!(fields["id"], "ab23");
        assert_eq!(fields["internalDate"], 1_796_878_825_000_i64);
        assert_eq!(fields["sentAtMs"], 1_796_878_800_000_i64);
        assert_eq!(fields["to"], "Operations <ops@example.test>");
        assert!(fields.get("cc").is_none());

        let missing = summary(&json!({"id": "old"})).unwrap();
        assert!(missing.get("sentAtMs").is_none());
        assert!(missing.get("to").is_none());
    }
}
