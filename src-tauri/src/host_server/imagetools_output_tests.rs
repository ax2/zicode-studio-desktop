use super::*;
use crate::metadata_store::MetadataStore;
use std::fs;
use std::io::Cursor;

const LEGACY: &str = "image-deadbeef12344abc9876543210abcdef.png";
const NON_FILE: &str = "image-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";

#[tokio::test]
#[ignore = "run alone because the Host initializes a process-wide isolated desktop profile"]
async fn image_tools_return_only_regular_generated_results_without_changing_old_bytes() {
    let fixture = tempfile::tempdir().unwrap();
    crate::desktop_profile::initialize([
        "--isolated-profile".into(),
        fixture.path().join("profile").into_os_string(),
    ])
    .unwrap();
    let workspace = fixture.path().join("workspace");
    let public = fixture.path().join("public");
    fs::create_dir(&workspace).unwrap();
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "<p>Image Tools fixture</p>").unwrap();
    let metadata = MetadataStore::open(&fixture.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start_with_mode(
        public,
        NativePiManager::new(4),
        auth,
        HashMap::from([("image-fixture".into(), workspace.clone())]),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();
    let get = |path: &str| {
        client
            .get(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
    };
    let read = |file: &str| {
        get("/v2/imagetools/file").query(&[("workspaceId", "image-fixture"), ("file", file)])
    };
    let post = |path: &str, value: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&value)
    };
    let output = workspace.join(".zicode/imagetools");
    let response = read(LEGACY).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(!output.exists());
    let response = read("image-short.png").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        response.json::<Value>().await.unwrap()["error"]["code"],
        "invalid_file_name"
    );
    assert!(!output.exists());

    fs::create_dir_all(&output).unwrap();
    fs::create_dir(output.join(NON_FILE)).unwrap();
    let response = read(NON_FILE).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(output.join(NON_FILE).is_dir());

    let mut old = Cursor::new(Vec::new());
    let image =
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(4, 3, image::Rgb([80, 30, 10])));
    image.write_to(&mut old, image::ImageFormat::Png).unwrap();
    let old = old.into_inner();
    fs::write(output.join(LEGACY), &old).unwrap();
    let data_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&old),
    );
    let set_enabled = |enabled| {
        post(
            "/v2/plugins/enablement",
            json!({
                "pluginId": "com.zicode.imagetools", "sceneId": "programming", "enabled": enabled,
            }),
        )
    };
    let response = set_enabled(true).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    for (format, extension, mime, image_format) in [
        ("png", "png", "image/png", image::ImageFormat::Png),
        ("jpeg", "jpg", "image/jpeg", image::ImageFormat::Jpeg),
        ("webp", "webp", "image/webp", image::ImageFormat::WebP),
    ] {
        let response = post(
            "/v2/imagetools/process",
            json!({
                "sceneId": "programming", "workspaceId": "image-fixture",
                "image": data_url, "format": format,
            }),
        )
        .send()
        .await
        .unwrap();
        let status = response.status();
        let result = response.json::<Value>().await.unwrap();
        assert_eq!(status, StatusCode::OK, "{format}: {result}");
        let filename = result["fileName"].as_str().unwrap();
        assert_ne!(filename, LEGACY);
        assert_eq!(result["format"], extension);
        assert_eq!(result["width"], 4);
        assert_eq!(result["height"], 3);
        let response = get(result["url"].as_str().unwrap()).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], mime);
        assert_eq!(response.headers()["cache-control"], "private, max-age=300");
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        let bytes = response.bytes().await.unwrap();
        assert_eq!(result["bytes"], bytes.len());
        assert_eq!(
            bytes.as_ref(),
            fs::read(output.join(filename)).unwrap().as_slice()
        );
        assert_eq!(image::guess_format(&bytes).unwrap(), image_format);
        assert_eq!(fs::read(output.join(LEGACY)).unwrap(), old);
    }

    let concat = json!({
        "sceneId": "programming", "workspaceId": "image-fixture",
        "images": [data_url, data_url], "columns": 2, "gap": 1,
    });
    let response = post("/v2/imagetools/concat", concat.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let result = response.json::<Value>().await.unwrap();
    assert_eq!(result["width"], 9);
    assert_eq!(result["height"], 3);
    let response = get(result["url"].as_str().unwrap()).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "image/png");
    let bytes = response.bytes().await.unwrap();
    let sheet = image::load_from_memory(&bytes).unwrap().to_rgba8();
    assert_eq!(sheet.dimensions(), (9, 3));
    assert_eq!(sheet.get_pixel(0, 0).0, [80, 30, 10, 255]);
    assert_eq!(sheet.get_pixel(4, 0).0, [255, 255, 255, 255]);
    assert_eq!(sheet.get_pixel(5, 0).0, [80, 30, 10, 255]);

    let count = fs::read_dir(&output).unwrap().count();
    let response = set_enabled(false).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    for (path, input) in [
        ("/v2/imagetools/concat", concat),
        (
            "/v2/imagetools/process",
            json!({
                "sceneId": "programming", "workspaceId": "image-fixture", "image": data_url,
            }),
        ),
    ] {
        let response = post(path, input).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "plugin_not_enabled"
        );
    }
    assert_eq!(fs::read_dir(&output).unwrap().count(), count);

    let response = read(LEGACY).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.bytes().await.unwrap().as_ref(), old.as_slice());
    host.stop_and_wait().await.unwrap();
    fixture.close().unwrap();
}
