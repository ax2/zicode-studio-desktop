//! Local reading mode returns bounded text blocks with links. Page markup stays in WebView2.
use super::capture::Capture;
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Article {
    pub title: String,
    pub url: String,
    pub blocks: Vec<Block>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Block {
    kind: BlockKind,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fragment: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    links: Vec<Link>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Link {
    // Offsets match the extractor and renderer's UTF-16 string indices.
    start: usize,
    end: usize,
    url: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum BlockKind {
    H1,
    H2,
    H3,
    H4,
    H5,
    H6,
    Paragraph,
    Bullet,
    Ordered,
    Quote,
    Code,
}

#[cfg(windows)]
fn decode(raw: &str, url: &str) -> Result<Article, String> {
    if raw.len() > 440_000 {
        return Err("Browser capture exceeded its size limit".into());
    }
    let mut article: Article =
        serde_json::from_str(raw).map_err(|_| "Invalid browser content response")?;
    if article.url != url
        || article.title.chars().count() > 512
        || article.blocks.len() > 400
        || article
            .blocks
            .iter()
            .map(|block| block.text.chars().count())
            .sum::<usize>()
            > 64_000
    {
        return Err("Browser page changed or exceeded capture limits".into());
    }
    let mut remaining_links = 128;
    for block in &mut article.blocks {
        if block
            .fragment
            .as_ref()
            .is_some_and(|fragment| fragment.len() > 2048)
        {
            block.fragment = None;
        }
        if block.links.is_empty() {
            continue;
        }
        let mut positions = vec![false; block.text.encode_utf16().count() + 1];
        let mut offset = 0;
        positions[0] = true;
        for character in block.text.chars() {
            offset += character.len_utf16();
            positions[offset] = true;
        }
        let mut previous_end = 0;
        block.links.retain(|link| {
            let valid = remaining_links > 0
                && link.start >= previous_end
                && link.start < link.end
                && link.end < positions.len()
                && positions[link.start]
                && positions[link.end]
                && link.url.len() <= 2048
                && reqwest::Url::parse(&link.url).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.host_str().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                });
            if valid {
                previous_end = link.end;
                remaining_links -= 1;
            }
            valid
        });
    }
    Ok(article)
}

#[tauri::command]
pub(crate) async fn browser_read_article(
    window: WebviewWindow,
    tab: String,
    expected_url: String,
) -> Result<Capture<Article>, String> {
    crate::require_workspace_window(&window)?;
    #[cfg(windows)]
    {
        if !(expected_url.starts_with("https://") || expected_url.starts_with("http://")) {
            return Err("This browser action is not available yet".into());
        }
        super::capture::run(
            window,
            tab,
            expected_url,
            None,
            include_str!("reader.js"),
            decode,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (tab, expected_url);
        Err("Integrated browser is currently available on Windows".into())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::decode;
    use serde_json::json;

    #[test]
    fn keeps_valid_reader_links_and_rejects_invalid_ranges_and_destinations() {
        let url = "https://example.org/article";
        let raw = json!({
            "title": "Article", "url": url, "truncated": false,
            "blocks": [{
                "kind": "paragraph", "text": "📘中文",
                "fragment": "参考",
                "links": [
                    {"start":1,"end":2,"url":"https://example.org/broken-offset"},
                    {"start":2,"end":3,"url":"javascript:void(0)"},
                    {"start":2,"end":4,"url":"https://user@example.org/private"},
                    {"start":2,"end":4,"url":"https://example.org/article#reference"},
                    {"start":3,"end":4,"url":"https://example.org/overlap"}
                ]
            }]
        });
        let article = decode(&raw.to_string(), url).unwrap();
        let block = &article.blocks[0];
        assert_eq!(block.fragment.as_deref(), Some("参考"));
        assert_eq!(block.links.len(), 1);
        assert_eq!(block.links[0].start, 2);
        assert_eq!(block.links[0].end, 4);
    }
}
