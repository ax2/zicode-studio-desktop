use super::{shortcut_popup, translate_at_endpoint, Approval, ModelEndpoint, Popup};
use crate::model_tools::{local_endpoint, mock_server};
use crate::translation::TranslationRequest;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

async fn translate_automatic(
    endpoint: &ModelEndpoint,
    popup: &Popup,
    enabled: bool,
) -> Option<String> {
    let (_, source_lang, target_lang) = popup.automatic_request(enabled)?;
    let result = translate_at_endpoint(
        endpoint,
        None,
        TranslationRequest {
            text: popup.draft.text.clone(),
            source_lang,
            target_lang,
        },
        CancellationToken::new(),
    )
    .await
    .unwrap();
    Some(result.translated)
}

#[tokio::test]
async fn shortcut_translation_sends_only_enabled_or_manually_submitted_requests() {
    let reply =
        json!({"choices":[{"message":{"content":"合成译文"},"finish_reason":"stop"}]}).to_string();
    let (url, received) = mock_server(vec![(200, reply, String::new()); 3]);
    let endpoint = local_endpoint(&url, false);
    let approval = Approval {
        workspace: "test-workspace".into(),
        scene: "test-scene".into(),
        provider: endpoint.choice.provider.clone(),
        model: endpoint.choice.model.clone(),
        identity: endpoint.request_identity(),
        destination: endpoint.choice.endpoint.clone(),
        local: endpoint.is_loopback(),
        preferred: "Chinese".into(),
        alternate: "English".into(),
    };

    let automatic = shortcut_popup(1, Ok("OK".into()), Some(&approval));
    assert_eq!(
        translate_automatic(&endpoint, &automatic, true)
            .await
            .as_deref(),
        Some("合成译文")
    );
    let disabled = shortcut_popup(2, Ok("Manual only".into()), Some(&approval));
    assert_eq!(translate_automatic(&endpoint, &disabled, false).await, None);
    let unapproved = shortcut_popup(3, Ok("Do not send".into()), None);
    assert_eq!(
        translate_automatic(&endpoint, &unapproved, true).await,
        None
    );
    let empty = shortcut_popup(4, Err("Clipboard contains no text"), Some(&approval));
    assert_eq!(translate_automatic(&endpoint, &empty, true).await, None);

    let manual = translate_at_endpoint(
        &endpoint,
        None,
        TranslationRequest {
            text: disabled.draft.text,
            source_lang: Some("English".into()),
            target_lang: disabled.draft.target_lang,
        },
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(manual.translated, "合成译文");

    let reenabled = shortcut_popup(5, Ok("再译".into()), Some(&approval));
    assert_eq!(
        translate_automatic(&endpoint, &reenabled, true)
            .await
            .as_deref(),
        Some("合成译文")
    );

    let requests = received.join().unwrap();
    assert_eq!(requests.len(), 3);
    for (request, expected_text, direction) in [
        (&requests[0], "OK", "text into Chinese"),
        (
            &requests[1],
            "Manual only",
            "text from English into Chinese",
        ),
        (&requests[2], "再译", "text into Chinese"),
    ] {
        let (headers, body) = request.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with("POST /v1/chat/completions"));
        assert!(!headers.to_ascii_lowercase().contains("authorization:"));
        let body: Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["model"], endpoint.choice.model);
        let prompt = body["messages"][0]["content"].as_str().unwrap();
        assert!(prompt.contains(direction));
        assert!(prompt.ends_with(expected_text));
    }
}
