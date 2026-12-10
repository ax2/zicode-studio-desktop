use super::{execute_wasi_bundle, resource_input, resource_output, WorkerRequest};
use crate::plugin_resource_execution::table_merge;
use serde_json::json;
use wasmtime::OptLevel;

fn input(mime: &str, bytes: &[u8]) -> resource_input::Resource {
    resource_input::Resource {
        descriptor: resource_input::Descriptor {
            resource_id: uuid::Uuid::new_v4().to_string(),
            content_version: "0".repeat(64),
            mime_type: mime.into(),
            byte_length: bytes.len(),
        },
        bytes: bytes.to_vec(),
    }
}

#[test]
fn table_merge_worker_reads_ordered_inputs_and_returns_the_two_draft1_resources() {
    let csv = b"id\n18446744073709551615\n";
    let table = br#"{"headers":["id"],"rows":[[18446744073709551615]]}"#;
    let metadata = json!({
        "ok": true, "error": null,
        "data": {"text":"One row","leftRows":1,"rightRows":1,"outputRows":1,"outputColumns":1,
            "sourceByteCounts":[3,4],"csvBytes":csv.len(),"jsonBytes":table.len()}
    })
    .to_string();
    let bytes_in_wat =
        |bytes: &[u8]| -> String { bytes.iter().map(|byte| format!(r"\{byte:02x}")).collect() };
    let fixture = format!(r#"(module
      (import "wasi_snapshot_preview1" "fd_write" (func $fd_write (param i32 i32 i32 i32) (result i32)))
      (import "zicode_resource_input_draft1" "read" (func $read (param i32 i64 i32 i32) (result i32)))
      (import "zicode_resource_output_draft1" "create" (func $create (param i32 i64) (result i32)))
      (import "zicode_resource_output_draft1" "write" (func $write (param i32 i32 i32) (result i32)))
      (import "zicode_resource_output_draft1" "finish" (func $finish (param i32) (result i32)))
      (memory (export "memory") 1)
      (data (i32.const 64) "{csv_data}")
      (data (i32.const 128) "{table_data}")
      (data (i32.const 512) "{metadata_data}")
      (func $write_blob (param $mime i32) (param $address i32) (param $size i32)
        (local $record i32)
        (local.set $record (call $create (local.get $mime) (i64.extend_i32_u (local.get $size))))
        (if (i32.lt_s (local.get $record) (i32.const 0)) (then unreachable))
        (if (i32.ne (local.get $size) (call $write (local.get $record) (local.get $address) (local.get $size))) (then unreachable))
        (if (call $finish (local.get $record)) (then unreachable)))
      (func (export "_start")
        (if (i32.ne (call $read (i32.const 0) (i64.const 0) (i32.const 32) (i32.const 4)) (i32.const 3)) (then unreachable))
        (if (i32.ne (i32.load8_u (i32.const 32)) (i32.const 111)) (then unreachable))
        (if (i32.ne (call $read (i32.const 1) (i64.const 0) (i32.const 32) (i32.const 4)) (i32.const 4)) (then unreachable))
        (if (i32.ne (i32.load8_u (i32.const 32)) (i32.const 102)) (then unreachable))
        (call $write_blob (i32.const 23) (i32.const 64) (i32.const {csv_len}))
        (call $write_blob (i32.const 28) (i32.const 128) (i32.const {table_len}))
        (i32.store (i32.const 0) (i32.const 512))
        (i32.store (i32.const 4) (i32.const {metadata_len}))
        (drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))))"#,
        csv_data=bytes_in_wat(csv), table_data=bytes_in_wat(table), metadata_data=bytes_in_wat(metadata.as_bytes()),
        csv_len=csv.len(), table_len=table.len(), metadata_len=metadata.len(),
    ).into_bytes();
    let request = WorkerRequest {
        worker_path: String::new(),
        worker_kind: "wasi".into(),
        plugin_id: table_merge::PLUGIN.into(),
        capability_id: Some("devtools.table-merge-file.left".into()),
        command_id: None,
        execution_profile: Some(table_merge::PROFILE.into()),
        scene_id: "programming".into(),
        input: json!({"leftFormat":"csv","rightFormat":"json"}),
    };
    let sources = || {
        vec![
            input("text/csv", b"one"),
            input("application/json", b"four"),
        ]
    };
    let call = |req, resources, binary| {
        execute_wasi_bundle(
            req,
            OptLevel::None,
            resources,
            Some(fixture.clone()),
            binary,
        )
    };
    let result = call(&request, sources(), true).unwrap();
    let mut output = Vec::new();
    resource_output::write(&mut output, &result).unwrap();
    let round_trip =
        resource_output::decode_with_profile(&output, resource_output::Profile::TableMerge1)
            .unwrap();
    table_merge::validate_output(&round_trip, &[b"one", b"four"]).unwrap();
    assert_eq!(round_trip.resources[0].bytes, csv);
    assert_eq!(round_trip.resources[1].bytes, table);
    assert!(resource_output::decode(&output).is_err());
    assert_eq!(
        call(&request, vec![input("text/csv", b"one")], true)
            .err()
            .unwrap(),
        "resource_profile_unsupported"
    );
    let oversized = vec![b'x'; table_merge::MAX_FILE + 1];
    assert_eq!(
        call(
            &request,
            vec![
                input("text/csv", &oversized),
                input("application/json", b"four")
            ],
            true
        )
        .err()
        .unwrap(),
        "resource_input_too_large"
    );
    assert!(call(&request, sources(), false).is_err());
}
