use super::*;
use crate::plugin_worker::resource_output::Blob;

fn manifest() -> Value {
    let capabilities: Vec<_> = CAPABILITIES
        .iter()
        .map(|id| {
            json!({
                "id": id, "title":"Merge table files", "executionProfile": PROFILE,
                "resourceInputMin":2, "resourceInputMax":2, "resourceInputMimeTypes": TYPES,
                "maxResultBytes":MAX_METADATA,
                "directory":{"categoryId":"files","description":"Merge two table snapshots"},
                "inputSchema":{
                    "type":"object", "additionalProperties":false,
                    "required":["leftFormat","rightFormat"],
                    "properties":{
                        "leftFormat":{"type":"string","enum":["csv","tsv","json"]},
                        "rightFormat":{"type":"string","enum":["csv","tsv","json"]},
                        "leftKey":{"type":"string","maxLength":1024},
                        "rightKey":{"type":"string","maxLength":1024}
                    }
                },
                "outputSchema":{"type":"object"}
            })
        })
        .collect();
    json!({
        "schemaVersion":2, "id":PLUGIN, "name":"Table merge files", "description":"Merge two confirmed snapshots",
        "version":"0.1.0", "publisher":"zicode", "license":"MIT",
        "engines":{"zicode":">=0.7.2 <1.0.0","pluginApi":"^1.0.0"},
        "requiredProfiles":{(PROFILE):VERSION,"resource.input.types.v1":"=1.0.0-preview.1",
          "resource.output.types.v1":"=1.0.0-preview.1","tool.directory.v1":"=1.0.0-preview.1",
          "output.schema.v1":"=1.0.0-rc.1"},
        "runtime":{"wasi":"runtime/tools.wasm","resourceInputProfile":INPUT,
          "resourceOutputProfile":crate::plugin_worker::resource_output::PROFILE},
        "activationEvents":CAPABILITIES.iter().map(|id| format!("onCapability:{id}")).collect::<Vec<_>>(),
        "contributes":{"activities":[],"commands":[],"views":[],"piTools":[],"capabilities":capabilities},
        "permissions":{"required":[{"name":"resource.read","reason":"Read two confirmed snapshots."}],"optional":[]}
    })
}

#[test]
fn only_the_fixed_plugin_and_four_read_only_resource_tools_can_negotiate() {
    let check = |value: Value| {
        let manifest = serde_json::from_value(value).unwrap();
        crate::plugin_registry::validate_manifest(&manifest, None)
    };
    let original = manifest();
    assert!(check(original.clone()).is_ok());
    for (path, value) in [
        ("/id", json!("com.example.other")),
        (
            "/requiredProfiles/resource.wasi.table-merge.v1",
            json!(">=1.0.0-preview.1"),
        ),
        (
            "/runtime/resourceOutputProfile",
            json!("resource.wasi.output.draft2"),
        ),
        (
            "/contributes/capabilities/0/id",
            json!("devtools.table-merge-file.other"),
        ),
        ("/contributes/capabilities/0/resourceInputMax", json!(3)),
        ("/contributes/capabilities/0/resourceInputMin", json!(1)),
        (
            "/contributes/capabilities/0/resourceInputMimeTypes/1",
            json!("image/png"),
        ),
        (
            "/contributes/capabilities/0/maxResultBytes",
            json!(MAX_METADATA + 1),
        ),
        (
            "/permissions/optional",
            json!([{"name":"model.generate","reason":"Unexpected"}]),
        ),
    ] {
        let mut mutant = original.clone();
        *mutant.pointer_mut(path).unwrap() = value;
        assert!(check(mutant).is_err(), "{path}");
    }
    let mut mutant = original.clone();
    mutant["requiredProfiles"]
        .as_object_mut()
        .unwrap()
        .remove(PROFILE);
    assert!(check(mutant).is_err());
}

#[test]
fn authorizes_two_inputs_with_explicit_formats_and_byte_limits() {
    assert!(
        validate_parameters(&json!({"leftFormat":"csv","rightFormat":"json","rightKey":""}))
            .is_ok()
    );
    assert!(validate_parameters(
        &json!({"leftFormat":"tsv","rightFormat":"csv","leftKey":"界".repeat(341)})
    )
    .is_ok());
    for invalid in [
        json!({"leftFormat":"txt","rightFormat":"json"}),
        json!({"leftFormat":"csv"}),
        json!({"leftFormat":"csv","rightFormat":"json","leftKey":null}),
        json!({"leftFormat":"csv","rightFormat":"json","leftKey":"界".repeat(342)}),
        json!({"leftFormat":"csv","rightFormat":"json","inputLeft":"replacement"}),
    ] {
        assert_eq!(validate_parameters(&invalid), Err("invalid_parameters"));
    }
    let pair = [(CSV, MAX_FILE), (JSON, MAX_FILE - 1)];
    assert!(validate_inputs(PLUGIN, Some(CAPABILITIES[0]), pair.into_iter()).is_ok());
    assert_eq!(
        validate_inputs(PLUGIN, Some(CAPABILITIES[0]), pair.into_iter().take(1)),
        Err("resource_profile_unsupported")
    );
    assert_eq!(
        validate_inputs("com.example.other", Some(CAPABILITIES[0]), pair.into_iter()),
        Err("resource_profile_unsupported")
    );
    assert_eq!(
        validate_inputs(
            PLUGIN,
            Some(CAPABILITIES[0]),
            [(CSV, MAX_FILE + 1), pair[1]].into_iter()
        ),
        Err("resource_input_too_large")
    );
    assert_eq!(
        validate_inputs(
            PLUGIN,
            Some(CAPABILITIES[0]),
            [("image/png", 1), pair[1]].into_iter()
        ),
        Err("resource_input_type_unsupported")
    );
}

fn bundle() -> Bundle {
    let csv = b"id\n18446744073709551615\n".to_vec();
    let table = br#"{"headers":["id"],"rows":[[18446744073709551615]]}"#.to_vec();
    Bundle {
        profile: Profile::TableMerge1,
        binary: true,
        result: json!({"ok":true,"data":{"text":"One row","leftRows":1,"rightRows":1,
            "outputRows":1,"outputColumns":1,"sourceByteCounts":[3,4],
            "csvBytes":csv.len(),"jsonBytes":table.len()},"error":null}),
        resources: vec![
            Blob {
                mime_type: CSV.into(),
                bytes: csv,
            },
            Blob {
                mime_type: JSON.into(),
                bytes: table,
            },
        ],
    }
}

#[test]
fn validates_order_dimensions_metadata_and_preserves_exact_output_bytes() {
    let sources: &[&[u8]] = &[b"one", b"four"];
    let good = bundle();
    assert!(validate_output(&good, sources).is_ok());
    assert_eq!(
        good.resources[1].bytes,
        br#"{"headers":["id"],"rows":[[18446744073709551615]]}"#
    );
    assert_eq!(
        validate_output(&good, &[b"four", b"one"]),
        Err(INVALID_OUTPUT)
    );
    let mut reversed = bundle();
    reversed.resources.swap(0, 1);
    assert_eq!(validate_output(&reversed, sources), Err(INVALID_OUTPUT));
    for (replacement, field) in [
        (json!([4, 3]), "sourceByteCounts"),
        (json!(999), "csvBytes"),
        (json!(999), "jsonBytes"),
        (json!(2), "outputColumns"),
        (json!(2), "outputRows"),
        (json!("x".repeat(MAX_METADATA)), "text"),
    ] {
        let mut bad = bundle();
        bad.result["data"][field] = replacement;
        assert_eq!(
            validate_output(&bad, sources),
            Err(INVALID_OUTPUT),
            "{field}"
        );
    }
    for invalid in [
        br#"{"headers":["id"],"rows":[[]]}"#.as_slice(),
        br#"{"headers":["id"],"headers":["id"],"rows":[[1]]}"#,
    ] {
        let mut bad = bundle();
        bad.resources[1].bytes = invalid.to_vec();
        bad.result["data"]["jsonBytes"] = json!(invalid.len());
        assert_eq!(validate_output(&bad, sources), Err(INVALID_OUTPUT));
    }
    let mut failed = bundle();
    failed.result =
        json!({"ok":false,"data":null,"error":{"code":"INVALID_UTF8","message":"Invalid input."}});
    assert_eq!(validate_output(&failed, sources), Err(INVALID_OUTPUT));
    failed.resources.clear();
    assert!(validate_output(&failed, sources).is_ok());
    failed.result["data"] = json!({});
    assert_eq!(validate_output(&failed, sources), Err(INVALID_OUTPUT));
}

#[test]
fn table_output_profile_reuses_draft1_wire_without_extending_legacy_mimes() {
    let draft = crate::plugin_worker::resource_output::PROFILE;
    assert_eq!(
        Profile::negotiate(Some(draft), Some(PROFILE)).unwrap(),
        Some(Profile::TableMerge1)
    );
    assert!(Profile::negotiate(None, Some(PROFILE)).is_err());
    assert_eq!(Profile::TableMerge1.name(), draft);
    assert_eq!(Profile::TableMerge1.max_records(), 2);
    assert_eq!(Profile::TableMerge1.max_file(), MAX_OUTPUT);
    assert_eq!(Profile::TableMerge1.max_bytes(), 2 * MAX_OUTPUT);
    assert_eq!(crate::plugin_output_types::MIMES[23], CSV);
    assert_eq!(crate::plugin_output_types::MIMES[28], JSON);
    assert!(Profile::TableMerge1.permits_mime(CSV));
    assert!(Profile::TableMerge1.permits_mime(JSON));
    assert!(!Profile::TableMerge1.permits_mime("text/plain"));
    assert!(!Profile::Draft1.permits_mime(JSON));
}
