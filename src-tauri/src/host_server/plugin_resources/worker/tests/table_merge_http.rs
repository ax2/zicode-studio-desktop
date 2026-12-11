//! The frozen provider through the local-file, Worker and confirmed export APIs.
use super::*;
use crate::plugin_resource_execution::table_merge;
use base64::{engine::general_purpose::STANDARD, Engine};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "run alone with the frozen table merge provider receipt and a current Windows Worker"]
async fn table_merge_frozen_host_preserves_ordered_files_and_both_exports() {
    let package = PathBuf::from(std::env::var_os("ZICODE_TEST_TABLE_MERGE_PACKAGE").unwrap());
    let receipt: Value = serde_json::from_slice(
        &std::fs::read(std::env::var_os("ZICODE_TEST_TABLE_MERGE_RECEIPT").unwrap()).unwrap(),
    )
    .unwrap();
    for path in ["plugin.json", "runtime/tools.wasm"] {
        let recorded = receipt["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|recorded| recorded["path"] == path)
            .unwrap();
        let bytes = std::fs::read(package.join(path)).unwrap();
        assert_eq!(recorded["size"], bytes.len());
        assert_eq!(recorded["sha256"], sha256_hex(&bytes));
    }
    let test = tempfile::tempdir().unwrap();
    let root = test.path().canonicalize().unwrap();
    crate::desktop_profile::initialize([
        "--isolated-profile".into(),
        root.join("profile").into_os_string(),
    ])
    .unwrap();
    assert!(!crate::desktop_profile::system_credentials_enabled());
    let workspace = root.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::create_dir_all(root.join("public")).unwrap();
    let metadata =
        crate::metadata_store::MetadataStore::open(&root.join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let runtimes = NativePiManager::new(16);
    let issued = RuntimeTarget::new(
        "fe5ceeaa-c29d-43d1-829a-356334c2985b",
        "table-merge-host",
        "table-merge-host-instance",
    );
    let runtime = runtimes.register_in_memory(issued.clone()).unwrap();
    let host = HostServer::start_with_mode(
        root.join("public"),
        runtimes,
        auth,
        HashMap::new(),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    host.state.plugin_tokens.lock().unwrap().insert(
        issued.instance_id.clone(),
        RuntimePluginToken {
            token_hash: sha256_hex(b"table-merge-test-fixture-only"),
            target: issued.clone(),
            expires_at: SystemTime::now() + PLUGIN_BROKER_TOKEN_TTL,
        },
    );
    let target = host
        .state
        .runtimes
        .bind_session_id(&issued, "table-merge-session")
        .unwrap();
    host.state
        .data
        .workspace_roots()
        .write()
        .unwrap()
        .insert(target.workspace_id.clone(), workspace.clone());
    *host
        .state
        .plugin_resource_workers
        .executable
        .lock()
        .unwrap() = Some(PathBuf::from(
        std::env::var_os("ZICODE_TEST_RESOURCE_WORKER_EXE").unwrap(),
    ));
    let operation = "devtools.table-merge-file.left";
    {
        let mut registry = host.state.plugins.lock().unwrap();
        assert_eq!(
            registry.install_developer(&package).unwrap(),
            table_merge::PLUGIN
        );
        registry
            .set_permission("programming", table_merge::PLUGIN, "resource.read", true)
            .unwrap();
        registry
            .set_enabled("programming", table_merge::PLUGIN, true)
            .unwrap();
        let detail = registry
            .manual_tool_detail(&crate::plugin_registry::manual_catalog::DetailQuery {
                scene_id: "programming".into(),
                plugin_id: table_merge::PLUGIN.into(),
                capability_id: operation.into(),
                revision: registry.manual_revision("programming"),
                resource_mime_type: None,
            })
            .unwrap();
        assert_eq!(detail["capability"]["resourceInputMin"], 2);
        assert_eq!(detail["capability"]["resourceInputMax"], 2);
        assert_eq!(
            detail["capability"]["resourceInputLabels"],
            json!(["Left table file", "Right table file"])
        );
    }
    let owner = json!({"runtimeId":target.instance_id,"sessionId":target.session_id,
        "pluginId":table_merge::PLUGIN,"capabilityId":operation});
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let post = |path, body| output_http::post(&host, &client, path, body);
    let left_text = "left snapshot".repeat(5);
    let padding = "data".repeat(25);
    let count = 192;
    let mut left_file = String::from("id,name\n");
    let mut right_rows = Vec::new();
    let mut expected_rows = Vec::new();
    let mut expected_csv = String::from("id,name,id_right1,value,note\n");
    for index in 0..count {
        let key = format!("key-{index:03}");
        left_file.push_str(&format!("{key},{left_text}\n"));
        if index % 2 == 0 {
            right_rows.push(json!([key, u64::MAX, padding]));
            expected_rows.push(json!([key, left_text, key, u64::MAX, padding]));
            expected_csv.push_str(&format!("{key},{left_text},{key},{},{padding}\n", u64::MAX));
        } else {
            right_rows.push(json!([format!("unmatched-{index}"), u64::MAX, padding]));
            expected_rows.push(json!([key, left_text, null, null, null]));
            expected_csv.push_str(&format!("{key},{left_text},,,\n"));
        }
    }
    let headers = json!(["id", "name", "id_right1", "value", "note"]);
    let right_file =
        serde_json::to_vec(&json!({"headers":["id","value","note"],"rows":right_rows})).unwrap();
    let sources = [
        ("left.csv", left_file.as_bytes()),
        ("right.json", right_file.as_slice()),
    ];
    let mut accesses = Vec::new();
    for (path, bytes) in sources {
        assert!(bytes.len() > 8192 && bytes.len() <= table_merge::MAX_FILE);
        std::fs::write(workspace.join(path), bytes).unwrap();
        let prepare = json!({"schemaVersion":1,"owner":owner,"relativePath":path});
        let preview: Value = post("prepare-local-file", prepare.clone())
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(preview["contentRead"], false);
        let cancelled: Value = post(
            "cancel-local-file",
            json!({"schemaVersion":1,"owner":owner,
            "grantId":preview["grantId"],"confirmed":false}),
        )
        .await
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
        assert_eq!(cancelled["contentRead"], false);
        let preview: Value = post("prepare-local-file", prepare)
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let imported: Value = post(
            "commit-local-file",
            json!({"schemaVersion":1,"owner":owner,
            "grantId":preview["grantId"],"confirmed":true}),
        )
        .await
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
        assert_eq!(imported["contentVersion"], sha256_hex(bytes));
        accesses.push(
            json!({"schemaVersion":1,"owner":owner,"resourceId":imported["resourceId"],
            "contentVersion":imported["contentVersion"]}),
        );
    }

    let params = json!({"leftFormat":"csv","rightFormat":"json","leftKey":"id","rightKey":"id"});
    let lone: Value = post(
        "prepare-call",
        json!({"schemaVersion":1,"access":accesses[0],"input":params}),
    )
    .await
    .error_for_status()
    .unwrap()
    .json()
    .await
    .unwrap();
    let denied: Value = post(
        "invoke-call",
        json!({"access":accesses[0],"callId":lone["callId"],
        "hostInstanceId":lone["hostInstanceId"],"input":params}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(denied["error"]["code"], "resource_profile_unsupported");
    let prepare = |access| json!({"schemaVersion":1,"access":access,"additionalAccesses":[accesses[1]],"input":params});
    let ticket: Value = post("prepare-call", prepare(&accesses[0]))
        .await
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let result: Value = post(
        "invoke-call",
        json!({"access":accesses[0],"additionalAccesses":[accesses[1]],
        "callId":ticket["callId"],"hostInstanceId":ticket["hostInstanceId"],"input":params}),
    )
    .await
    .error_for_status()
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(result["result"]["ok"], true, "{result}");
    assert_eq!(
        result["result"]["data"]["sourceByteCounts"],
        json!([left_file.len(), right_file.len()])
    );
    let outputs = result["resources"].as_array().unwrap();
    assert_eq!(outputs.len(), 2);
    for (position, mime) in ["text/csv", "application/json"].into_iter().enumerate() {
        let output = &outputs[position];
        assert_eq!(output["mimeType"], mime);
        assert_eq!(
            output["derivedFromAll"][0]["resourceId"],
            accesses[0]["resourceId"]
        );
        assert_eq!(
            output["derivedFromAll"][1]["resourceId"],
            accesses[1]["resourceId"]
        );
        let access = json!({"schemaVersion":1,"owner":owner,"resourceId":output["resourceId"],"contentVersion":output["contentVersion"]});
        let (mut exported, length) = (Vec::new(), output["byteLength"].as_u64().unwrap() as usize);
        while exported.len() < length {
            let chunk: Value = post(
                "read-view",
                json!({"access":access,"offset":exported.len(),
                "length":(length-exported.len()).min(MAX_CHUNK)}),
            )
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
            let bytes = STANDARD
                .decode(chunk["dataBase64"].as_str().unwrap())
                .unwrap();
            assert!(!bytes.is_empty());
            exported.extend_from_slice(&bytes);
        }
        assert_eq!(sha256_hex(&exported), output["contentVersion"]);
        if position == 0 {
            assert_eq!(exported, expected_csv.as_bytes());
        } else {
            assert_eq!(
                serde_json::from_slice::<Value>(&exported).unwrap(),
                json!({"headers":headers,"rows":expected_rows})
            );
            assert!(std::str::from_utf8(&exported)
                .unwrap()
                .contains("18446744073709551615"));
        }
        let save = || post("prepare-save", json!({"schemaVersion":1,"source":access}));
        let preview: Value = save()
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let occupied = workspace.join(preview["preview"]["relativePath"].as_str().unwrap());
        let mut confirm = json!({"schemaVersion":1,"source":access,"grantId":preview["grantId"],"confirmed":false});
        assert!(!post("commit-save", confirm.clone())
            .await
            .status()
            .is_success());
        assert!(!occupied.exists());
        let previous = b"existing local output must remain intact";
        let output_folder = occupied.parent().unwrap();
        std::fs::create_dir_all(output_folder).unwrap();
        std::fs::write(&occupied, previous).unwrap();
        confirm["confirmed"] = json!(true);
        let refused = post("commit-save", confirm).await;
        assert!(!refused.status().is_success());
        let refused: Value = refused.json().await.unwrap();
        assert_eq!(refused["error"]["code"], "resource_save_conflict");
        assert_eq!(std::fs::read(&occupied).unwrap(), previous);
        assert!(!output_folder.join("receipt.json").exists());

        let retry: Value = save()
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let path = workspace.join(retry["preview"]["relativePath"].as_str().unwrap());
        assert_ne!(path, occupied);
        assert!(!path.exists());
        post(
            "commit-save",
            json!({"schemaVersion":1,"source":access,"grantId":retry["grantId"],"confirmed":true}),
        )
        .await
        .error_for_status()
        .unwrap();
        assert_eq!(std::fs::read(path).unwrap(), exported);
        assert_eq!(std::fs::read(occupied).unwrap(), previous);
    }
    let oversized = output_http::material(
        &host,
        &client,
        &owner,
        &vec![b'x'; table_merge::MAX_FILE + 1],
    )
    .await;
    let ticket: Value = post("prepare-call", prepare(&oversized))
        .await
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let error: Value = post(
        "invoke-call",
        json!({"access":oversized,"additionalAccesses":[accesses[1]],
        "callId":ticket["callId"],"hostInstanceId":ticket["hostInstanceId"],"input":params}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(error["error"]["code"], "resource_input_too_large");
    for (path, bytes) in sources {
        assert_eq!(std::fs::read(workspace.join(path)).unwrap(), bytes);
    }
    eprintln!("Real Host: mixed CSV and JSON snapshots, ordered provenance, exact export bytes, input rejection and source preservation");
    drop(runtime);
    host.stop_and_wait().await.unwrap();
}
