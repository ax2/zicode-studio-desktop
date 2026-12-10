//! Bounded, resource-only table joins and combinations.
use crate::{
    plugin_output_types::JSON,
    plugin_registry::PluginManifest,
    plugin_worker::resource_output::{Bundle, Profile},
};
use serde_json::{json, Value};

pub(crate) const PROFILE: &str = "resource.wasi.table-merge.v1";
pub(crate) const PLUGIN: &str = "com.zicode.devtools.table-merge-file";
pub(crate) const MAX_FILE: usize = 64 * 1024;
pub(crate) const MAX_OUTPUT: usize = 256 * 1024;
pub(crate) const MAX_METADATA: usize = 8 * 1024;
pub(crate) const FUEL: u64 = 100_000_000;
pub(crate) const TSV: &str = "text/tab-separated-values";
const VERSION: &str = "=1.0.0-preview.1";
const INPUT: &str = "resource.wasi.input.draft2";
const CSV: &str = "text/csv";
const TYPES: [&str; 5] = ["application/octet-stream", JSON, "text/plain", CSV, TSV];
const CAPABILITIES: [&str; 4] = [
    "devtools.table-merge-file.left",
    "devtools.table-merge-file.inner",
    "devtools.table-merge-file.append",
    "devtools.table-merge-file.columns",
];
const INVALID_OUTPUT: &str = "invalid_output";

pub(crate) fn selected(profile: Option<&str>) -> bool {
    profile == Some(PROFILE)
}

pub(crate) fn matches_capability(plugin: &str, capability: Option<&str>) -> bool {
    plugin == PLUGIN && capability.is_some_and(|id| CAPABILITIES.contains(&id))
}

pub(crate) fn validate_manifest(manifest: &PluginManifest) -> Result<(), String> {
    let Some(version) = manifest.required_profiles.get(PROFILE) else {
        return Ok(());
    };
    let invalid = || "Invalid table merge resource profile declaration".to_owned();
    let caps = manifest.contributes["capabilities"]
        .as_array()
        .ok_or_else(invalid)?;
    let permissions = &manifest.permissions;
    if manifest.id != PLUGIN
        || manifest.schema_version != 2
        || version.as_str() != Some(VERSION)
        || permissions.required.len() != 1
        || permissions.required[0].name != "resource.read"
        || !permissions.optional.is_empty()
        || manifest.runtime["wasi"].as_str().is_none()
        || manifest.runtime["resourceInputProfile"] != INPUT
        || manifest.runtime["resourceOutputProfile"]
            != crate::plugin_worker::resource_output::PROFILE
        || [
            "resource.input.types.v1",
            "resource.output.types.v1",
            "output.schema.v1",
            "tool.directory.v1",
        ]
        .into_iter()
        .any(|name| manifest.required_profiles.get(name).is_none())
        || ["activities", "views", "commands", "piTools"]
            .into_iter()
            .any(|key| {
                manifest.contributes[key]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
            })
        || caps.len() != CAPABILITIES.len()
    {
        return Err(invalid());
    }
    for id in CAPABILITIES {
        let cap = caps
            .iter()
            .find(|cap| cap["id"] == id)
            .ok_or_else(invalid)?;
        let types = cap["resourceInputMimeTypes"]
            .as_array()
            .ok_or_else(invalid)?;
        if cap["executionProfile"] != PROFILE
            || cap["resourceInputMin"] != 2
            || cap["resourceInputMax"] != 2
            || cap
                .get("resourceInputProfile")
                .is_some_and(|value| value != INPUT)
            || types.len() != TYPES.len()
            || TYPES
                .iter()
                .any(|mime| !types.iter().any(|value| value == *mime))
            || !cap["inputSchema"].is_object()
            || !cap["outputSchema"].is_object()
            || !cap["directory"].is_object()
            || cap["maxResultBytes"].as_u64() != Some(MAX_METADATA as u64)
        {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(crate) fn validate_parameters(input: &Value) -> Result<(), &'static str> {
    let input = input.as_object().ok_or("invalid_parameters")?;
    if ["leftFormat", "rightFormat"].into_iter().any(|key| {
        !matches!(
            input.get(key).and_then(Value::as_str),
            Some("csv" | "tsv" | "json")
        )
    }) || input.keys().any(|key| {
        !matches!(
            key.as_str(),
            "leftFormat" | "rightFormat" | "leftKey" | "rightKey"
        )
    }) || ["leftKey", "rightKey"].into_iter().any(|key| {
        input
            .get(key)
            .is_some_and(|value| value.as_str().is_none_or(|key| key.len() > 1024))
    }) {
        return Err("invalid_parameters");
    }
    Ok(())
}

pub(crate) fn validate_inputs<'a>(
    plugin: &str,
    capability: Option<&str>,
    inputs: impl ExactSizeIterator<Item = (&'a str, usize)>,
) -> Result<(), &'static str> {
    if !matches_capability(plugin, capability) || inputs.len() != 2 {
        return Err("resource_profile_unsupported");
    }
    for (mime, size) in inputs {
        if size > MAX_FILE {
            return Err("resource_input_too_large");
        }
        if !TYPES.contains(&mime) {
            return Err("resource_input_type_unsupported");
        }
    }
    Ok(())
}

pub(crate) fn validate_output(bundle: &Bundle, source_bytes: &[&[u8]]) -> Result<(), &'static str> {
    let [left, right] = source_bytes else {
        return Err(INVALID_OUTPUT);
    };
    if bundle.profile != Profile::TableMerge1
        || !bundle.binary
        || left.len() > MAX_FILE
        || right.len() > MAX_FILE
        || serde_json::to_vec(&bundle.result)
            .map_err(|_| INVALID_OUTPUT)?
            .len()
            > MAX_METADATA
    {
        return Err(INVALID_OUTPUT);
    }
    let envelope = bundle.result.as_object().ok_or(INVALID_OUTPUT)?;
    if envelope.len() != 3 || !envelope.contains_key("data") || !envelope.contains_key("error") {
        return Err(INVALID_OUTPUT);
    }
    if bundle.result["ok"] == false {
        let error = bundle.result["error"].as_object().ok_or(INVALID_OUTPUT)?;
        let valid_code = error
            .get("code")
            .and_then(Value::as_str)
            .is_some_and(|code| {
                !code.is_empty()
                    && code.len() <= 64
                    && code.bytes().all(|byte| {
                        byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_'
                    })
            });
        if bundle.resources.is_empty()
            && bundle.result["data"].is_null()
            && error.len() == 2
            && valid_code
            && error
                .get("message")
                .and_then(Value::as_str)
                .is_some_and(|message| !message.is_empty())
        {
            return Ok(());
        }
        return Err(INVALID_OUTPUT);
    }
    let [csv, output] = bundle.resources.as_slice() else {
        return Err(INVALID_OUTPUT);
    };
    let data = bundle.result["data"].as_object().ok_or(INVALID_OUTPUT)?;
    if bundle.result["ok"] != true
        || !bundle.result["error"].is_null()
        || csv.mime_type != CSV
        || output.mime_type != JSON
        || csv.bytes.len() > MAX_OUTPUT
        || output.bytes.len() > MAX_OUTPUT
        || std::str::from_utf8(&csv.bytes).is_err()
        || data.len() != 8
        || data.get("text").and_then(Value::as_str).is_none()
        || data.get("leftRows").and_then(Value::as_u64).is_none()
        || data.get("rightRows").and_then(Value::as_u64).is_none()
        || data.get("sourceByteCounts") != Some(&json!([left.len(), right.len()]))
        || data.get("csvBytes").and_then(Value::as_u64) != Some(csv.bytes.len() as u64)
        || data.get("jsonBytes").and_then(Value::as_u64) != Some(output.bytes.len() as u64)
    {
        return Err(INVALID_OUTPUT);
    }
    let table = crate::plugin_json_decode::parse(&output.bytes).map_err(|_| INVALID_OUTPUT)?;
    let headers = table["headers"].as_array().ok_or(INVALID_OUTPUT)?;
    let rows = table["rows"].as_array().ok_or(INVALID_OUTPUT)?;
    if table.as_object().is_none_or(|table| table.len() != 2)
        || headers.iter().any(|header| !header.is_string())
        || rows.iter().any(|row| {
            row.as_array()
                .is_none_or(|cells| cells.len() != headers.len())
        })
        || data.get("outputRows").and_then(Value::as_u64) != Some(rows.len() as u64)
        || data.get("outputColumns").and_then(Value::as_u64) != Some(headers.len() as u64)
    {
        return Err(INVALID_OUTPUT);
    }
    Ok(())
}

#[cfg(test)]
#[path = "plugin_resource_table_merge_tests.rs"]
mod tests;
