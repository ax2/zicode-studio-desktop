//! Fetch a public page and extract readable Markdown and source metadata.
use crate::notes_vault::NotesError;
use futures_util::StreamExt;
use std::{net::IpAddr, time::Duration};

pub(super) struct CapturedPage {
    pub(super) title: String,
    pub(super) markdown: String,
    pub(super) final_url: String,
    pub(super) author: Option<String>,
    pub(super) published_at: Option<String>,
    pub(super) site_name: Option<String>,
    pub(super) image: Option<String>,
}

pub(super) async fn fetch_capture_source(raw_url: &str) -> Result<CapturedPage, NotesError> {
    const MAX_CAPTURE_BYTES: usize = 2 * 1024 * 1024;
    const MAX_REDIRECTS: usize = 5;
    let mut url = reqwest::Url::parse(raw_url)
        .map_err(|_| NotesError::new("invalid_parameters", "Enter a valid HTTP(S) URL"))?;
    for redirect_count in 0..=MAX_REDIRECTS {
        let addresses = validate_capture_url(&url).await?;
        let host = url
            .host_str()
            .ok_or_else(|| NotesError::new("capture_blocked", "URL host is missing"))?;
        // Prefer the configured system proxy so web capture also works on
        // networks where outbound HTTPS must be proxied. `validate_capture_url`
        // above still resolves the host and rejects loopback/private addresses,
        // and `resolve_to_addrs` below keeps the direct (no-proxy) path pinned
        // to that validated address against DNS rebinding.
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .user_agent("ZiCode-Notes-Capture/1.0");
        if !addresses.is_empty() && host.parse::<IpAddr>().is_err() {
            builder = builder.resolve_to_addrs(host, &addresses);
        }
        let client = builder
            .build()
            .map_err(|_| NotesError::new("capture_failed", "Cannot initialize web capture"))?;
        let response = client
            .get(url.clone())
            .header(
                reqwest::header::ACCEPT,
                "text/html, text/plain;q=0.8, application/xhtml+xml;q=0.7",
            )
            .send()
            .await
            .map_err(|_| NotesError::new("capture_failed", "Cannot retrieve the web page"))?;
        if response.status().is_redirection() {
            if redirect_count == MAX_REDIRECTS {
                return Err(NotesError::new(
                    "capture_failed",
                    "The web page redirected too many times",
                ));
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| {
                    NotesError::new(
                        "capture_failed",
                        "The web page returned an invalid redirect",
                    )
                })?;
            url = url
                .join(location)
                .map_err(|_| NotesError::new("capture_failed", "Redirect URL is invalid"))?;
            continue;
        }
        if !response.status().is_success() {
            return Err(NotesError::new(
                "capture_failed",
                format!("The web page returned HTTP {}", response.status().as_u16()),
            ));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_CAPTURE_BYTES as u64)
        {
            return Err(NotesError::new(
                "payload_too_large",
                "The web page exceeds the 2 MiB capture limit",
            ));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if !content_type.is_empty()
            && !content_type.starts_with("text/html")
            && !content_type.starts_with("text/plain")
            && !content_type.starts_with("application/xhtml+xml")
        {
            return Err(NotesError::new(
                "capture_blocked",
                "Only HTML and plain-text pages can be captured",
            ));
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk =
                chunk.map_err(|_| NotesError::new("capture_failed", "Web page download failed"))?;
            if bytes.len().saturating_add(chunk.len()) > MAX_CAPTURE_BYTES {
                return Err(NotesError::new(
                    "payload_too_large",
                    "The web page exceeds the 2 MiB capture limit",
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        let text = crate::web_extract::decode_html_bytes(&bytes, &content_type);
        let is_plain = content_type.starts_with("text/plain");
        let article = if is_plain {
            None
        } else {
            Some(crate::web_extract::extract(&text, url.as_ref()))
        };
        let title = if is_plain {
            url.path_segments()
                .and_then(|mut segments| segments.rfind(|value| !value.is_empty()))
                .unwrap_or(host)
                .to_string()
        } else {
            article
                .as_ref()
                .map(|article| article.title.clone())
                .filter(|value| !value.trim().is_empty())
                .or_else(|| {
                    extract_tag_text(&text, "title").map(|value| decode_html_entities(&value))
                })
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| host.to_string())
        };
        let markdown = if is_plain {
            text.trim().to_string()
        } else {
            article
                .as_ref()
                .map(|article| article.content_markdown.clone())
                .unwrap_or_default()
        };
        if markdown.trim().is_empty() {
            return Err(NotesError::new(
                "capture_failed",
                "No readable page content was found",
            ));
        }
        let (author, site_name, image) = match &article {
            Some(article) => (
                article
                    .byline
                    .clone()
                    .or_else(|| extract_meta_content(&text, &["author", "article:author"])),
                article.site_name.clone(),
                article.image.clone(),
            ),
            None => (
                extract_meta_content(&text, &["author", "article:author"]),
                None,
                None,
            ),
        };
        return Ok(CapturedPage {
            title: title.trim().chars().take(200).collect(),
            markdown,
            final_url: url.to_string(),
            author,
            published_at: extract_meta_content(
                &text,
                &[
                    "article:published_time",
                    "date",
                    "datePublished",
                    "publishdate",
                ],
            ),
            site_name,
            image,
        });
    }
    Err(NotesError::new(
        "capture_failed",
        "The web page could not be captured",
    ))
}

async fn validate_capture_url(url: &reqwest::Url) -> Result<Vec<std::net::SocketAddr>, NotesError> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(NotesError::new(
            "capture_blocked",
            "Only credential-free HTTP(S) URLs are allowed",
        ));
    }
    let host = url
        .host_str()
        .ok_or_else(|| NotesError::new("capture_blocked", "URL host is missing"))?;
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".localhost") {
        return Err(NotesError::new(
            "capture_blocked",
            "Loopback and private network URLs are not allowed",
        ));
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| NotesError::new("capture_blocked", "URL port is invalid"))?;
    let addresses = if let Ok(address) = host.parse::<IpAddr>() {
        vec![std::net::SocketAddr::new(address, port)]
    } else {
        tokio::net::lookup_host((host, port))
            .await
            .map_err(|_| NotesError::new("capture_failed", "Cannot resolve the web page host"))?
            .collect::<Vec<_>>()
    };
    if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
        return Err(NotesError::new(
            "capture_blocked",
            "Loopback and private network URLs are not allowed",
        ));
    }
    Ok(addresses)
}

fn is_public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            let [a, b, c, _] = address.octets();
            !(address.is_private()
                || address.is_loopback()
                || address.is_link_local()
                || address.is_unspecified()
                || address.is_multicast()
                || address.is_broadcast()
                || a == 0
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && c == 2)
                || (a == 198 && b == 51 && c == 100)
                || (a == 203 && b == 0 && c == 113)
                || (a == 198 && (18..=19).contains(&b)))
        }
        IpAddr::V6(address) => {
            let first = address.segments()[0];
            !(address.is_loopback()
                || address.is_unspecified()
                || address.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80)
        }
    }
}

fn extract_tag_text(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let open = format!("<{tag}");
    let start = lower.find(&open)?;
    let content_start = lower[start..].find('>')? + start + 1;
    let close = format!("</{tag}>");
    let end = lower[content_start..].find(&close)? + content_start;
    Some(
        strip_html_tags(&html[content_start..end])
            .trim()
            .to_string(),
    )
}

fn extract_meta_content(html: &str, names: &[&str]) -> Option<String> {
    let lower = html.to_lowercase();
    let mut offset = 0usize;
    while let Some(relative) = lower[offset..].find("<meta") {
        let start = offset + relative;
        let end = lower[start..].find('>')? + start + 1;
        let tag = &html[start..end];
        let name = html_attribute(tag, "name").or_else(|| html_attribute(tag, "property"));
        if name.as_ref().is_some_and(|value| {
            names
                .iter()
                .any(|candidate| value.eq_ignore_ascii_case(candidate))
        }) {
            return html_attribute(tag, "content")
                .map(|value| decode_html_entities(&value))
                .filter(|value| !value.trim().is_empty());
        }
        offset = end;
    }
    None
}

fn html_attribute(tag: &str, attribute: &str) -> Option<String> {
    let lower = tag.to_lowercase();
    let mut offset = 0usize;
    while let Some(relative) = lower[offset..].find(attribute) {
        let start = offset + relative;
        let before_ok = start == 0 || !lower.as_bytes()[start - 1].is_ascii_alphanumeric();
        let mut cursor = start + attribute.len();
        while lower
            .as_bytes()
            .get(cursor)
            .is_some_and(u8::is_ascii_whitespace)
        {
            cursor += 1;
        }
        if before_ok && lower.as_bytes().get(cursor) == Some(&b'=') {
            cursor += 1;
            while lower
                .as_bytes()
                .get(cursor)
                .is_some_and(u8::is_ascii_whitespace)
            {
                cursor += 1;
            }
            let quote = *tag.as_bytes().get(cursor)?;
            if matches!(quote, b'"' | b'\'') {
                cursor += 1;
                let end = tag[cursor..].find(quote as char)? + cursor;
                return Some(tag[cursor..end].to_string());
            }
        }
        offset = start + attribute.len();
    }
    None
}

fn strip_html_tags(value: &str) -> String {
    let mut output = String::new();
    let mut in_tag = false;
    for character in value.chars() {
        match character {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => output.push(character),
            _ => {}
        }
    }
    output
}

fn decode_html_entities(value: &str) -> String {
    value
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

#[cfg(test)]
mod tests {
    use super::is_public_ip;

    #[test]
    fn web_capture_sanitizes_active_html_and_rejects_private_network_addresses() {
        let article = crate::web_extract::extract(
            r#"<main><h1>Public title</h1><script>alert("secret")</script><p>Readable <strong>text</strong>.</p></main>"#,
            "https://example.com/",
        );
        let markdown = article.content_markdown;
        assert!(markdown.contains("# Public title"));
        assert!(markdown.contains("Readable **text**."));
        assert!(!markdown.contains("alert"));
        assert!(!is_public_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("10.2.3.4".parse().unwrap()));
        assert!(!is_public_ip("::1".parse().unwrap()));
        assert!(is_public_ip("1.1.1.1".parse().unwrap()));
    }
}
