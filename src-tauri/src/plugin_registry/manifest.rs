//! Parse plugin.json and enforce the manifest admission contract before registration.
use super::{
    directory_metadata, engine_compatibility, file_input, profile_compatibility,
    resource_input_types, runtime_contract, view_operation_directory, PluginManifest,
};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path};

const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const MAX_SCHEMA_DEPTH: usize = 32;

pub(super) fn load_manifest(package_root: &Path) -> Result<PluginManifest, String> {
    let path = package_root.join("plugin.json");
    let metadata =
        fs::metadata(&path).map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    if !metadata.is_file() || metadata.len() > MAX_MANIFEST_BYTES {
        return Err("plugin.json must be a regular file no larger than 256 KiB".into());
    }
    let bytes = fs::read(&path).map_err(|error| format!("Cannot read plugin.json: {error}"))?;
    let raw: Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Malformed plugin.json: {error}"))?;
    validate_json_depth(&raw, 0)?;
    let manifest: PluginManifest =
        serde_json::from_value(raw).map_err(|error| format!("Invalid plugin.json: {error}"))?;
    validate_manifest(&manifest, Some(package_root))?;
    Ok(manifest)
}

pub(crate) fn validate_manifest(
    manifest: &PluginManifest,
    package_root: Option<&Path>,
) -> Result<(), String> {
    runtime_contract::validate(&manifest.runtime)?;
    engine_compatibility::validate(&manifest.engines)?;
    profile_compatibility::validate(manifest)?;
    view_operation_directory::validate(manifest)?;
    file_input::validate_manifest(manifest)?;
    resource_input_types::validate(manifest)?;
    if !valid_plugin_id(&manifest.id) {
        return Err(format!("Invalid plugin ID {}", manifest.id));
    }
    if manifest.name.trim().is_empty()
        || manifest.description.trim().is_empty()
        || manifest.publisher.trim().is_empty()
    {
        return Err("name, description, and publisher are required".into());
    }
    if !valid_semver(&manifest.version) {
        return Err(format!("Invalid plugin version {}", manifest.version));
    }
    if !manifest.contributes.is_null() && !manifest.contributes.is_object() {
        return Err("contributes must be an object".into());
    }
    for group in ["capabilities", "viewOperations"] {
        if manifest
            .contributes
            .get(group)
            .is_some_and(|v| !v.is_array())
        {
            return Err(format!("{group} must be an array"));
        }
    }
    let mut permissions = HashSet::new();
    for permission in manifest
        .permissions
        .required
        .iter()
        .chain(&manifest.permissions.optional)
    {
        if permission.name.trim().is_empty() || !permissions.insert(&permission.name) {
            return Err("Empty or duplicate permission declaration".into());
        }
    }
    let mut contribution_ids = HashSet::new();
    for (group, id_field) in [
        ("activities", "id"),
        ("views", "id"),
        ("commands", "id"),
        ("capabilities", "id"),
        ("piTools", "name"),
    ] {
        for (index, contribution) in manifest
            .contributes
            .get(group)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
        {
            let id = contribution
                .get(id_field)
                .and_then(Value::as_str)
                .ok_or_else(|| format!("{group} contribution is missing {id_field}"))?;
            if group == "capabilities"
                && (id.trim().is_empty()
                    || contribution
                        .get("title")
                        .is_some_and(|title| !title.is_string()))
            {
                return Err("Invalid capability ID or title".into());
            }
            let unique = format!("{group}:{id}");
            if !contribution_ids.insert(unique) {
                return Err(format!("Duplicate {group} contribution {id}"));
            }
            if group == "views" {
                let location = contribution
                    .get("location")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("View {id} is missing location"))?;
                if !matches!(location, "sidebar" | "main") {
                    return Err(format!("View {id} location must be sidebar or main"));
                }
                if package_root.is_some()
                    && contribution.get("entry").and_then(Value::as_str).is_none()
                {
                    return Err(format!("Developer view {id} is missing entry"));
                }
            }
            if group == "activities" {
                if index != 0 && contribution.get("directory").is_some() {
                    return Err(
                        "Only the primary activity may declare application directory metadata"
                            .into(),
                    );
                }
                directory_metadata::validate_activity(manifest, contribution)?;
            }
            for field in ["entry", "icon"] {
                if let Some(path) = contribution.get(field).and_then(Value::as_str) {
                    validate_resource_path(path, package_root)?;
                }
            }
        }
    }
    let capability_ids = manifest
        .contributes
        .get("capabilities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|value| value.get("id").and_then(Value::as_str))
        .collect::<HashSet<_>>();
    for capability in manifest
        .contributes
        .get("capabilities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let schema = capability
            .get("inputSchema")
            .ok_or_else(|| "capabilities contribution is missing inputSchema".to_string())?;
        validate_input_schema(schema)?;
        if let Some(maximum) = capability.get("resourceInputMax") {
            if !matches!(maximum.as_u64(), Some(2..=4))
                || manifest
                    .runtime
                    .get("resourceInputProfile")
                    .and_then(Value::as_str)
                    != Some("resource.wasi.input.draft2")
                || manifest
                    .runtime
                    .get("wasi")
                    .and_then(Value::as_str)
                    .is_none()
            {
                return Err("resourceInputMax requires a WASI resource input profile and a value from 2 to 4".into());
            }
        }
        directory_metadata::validate(manifest, capability)?;
        crate::plugin_capabilities::output_contract::validate_contribution(
            manifest.schema_version,
            &manifest.required_profiles,
            capability,
        )?;
    }
    for tool in manifest
        .contributes
        .get("piTools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
        if !valid_pi_tool_name(name) {
            return Err(format!("Invalid Pi tool name {name}"));
        }
        if matches!(
            name,
            "studio_plugin_search" | "studio_plugin_load" | "studio_plugin_call"
        ) {
            return Err(format!(
                "Pi tool name {name} is reserved for the Studio catalog"
            ));
        }
        let capability = tool
            .get("capability")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("Pi tool {name} is missing capability"))?;
        if !capability_ids.contains(capability) {
            return Err(format!(
                "Pi tool {name} references undeclared capability {capability}"
            ));
        }
        validate_input_schema(
            tool.get("inputSchema")
                .ok_or_else(|| format!("Pi tool {name} is missing inputSchema"))?,
        )?;
    }
    if let Some(worker) = manifest.runtime.get("worker") {
        let worker = worker
            .as_str()
            .ok_or_else(|| "runtime.worker must be a string path".to_string())?;
        validate_resource_path(worker, package_root)?;
    }
    if let Some(wasi) = manifest.runtime.get("wasi") {
        let wasi = wasi
            .as_str()
            .ok_or_else(|| "runtime.wasi must be a string path".to_string())?;
        validate_resource_path(wasi, package_root)?;
        if Path::new(wasi).extension().and_then(|value| value.to_str()) != Some("wasm") {
            return Err("runtime.wasi must reference a .wasm module".into());
        }
    }
    Ok(())
}

fn validate_input_schema(schema: &Value) -> Result<(), String> {
    validate_json_depth(schema, 0)?;
    crate::plugin_capabilities::schema_constraints::validate_declaration(schema)?;
    let object = schema
        .as_object()
        .ok_or_else(|| "Plugin inputSchema must be a JSON object".to_string())?;
    if object.get("type").and_then(Value::as_str) != Some("object") {
        return Err("Plugin inputSchema root type must be object".into());
    }
    if let Some(properties) = object.get("properties") {
        if !properties.is_object() {
            return Err("Plugin inputSchema properties must be an object".into());
        }
    }
    if let Some(required) = object.get("required") {
        let required = required
            .as_array()
            .ok_or_else(|| "Plugin inputSchema required must be an array".to_string())?;
        if required.iter().any(|value| !value.is_string()) {
            return Err("Plugin inputSchema required entries must be strings".into());
        }
    }
    Ok(())
}

fn valid_pi_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

pub(super) fn validate_resource_path(
    path: &str,
    package_root: Option<&Path>,
) -> Result<(), String> {
    let relative = Path::new(path);
    if path.trim().is_empty()
        || relative.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
        || path.contains("://")
    {
        return Err(format!("Resource path escapes the plugin package: {path}"));
    }
    if let Some(root) = package_root {
        let candidate = root.join(relative);
        if !candidate.is_file() {
            return Err(format!("Plugin resource does not exist: {path}"));
        }
        let canonical_root = root
            .canonicalize()
            .map_err(|error| format!("Cannot resolve plugin root: {error}"))?;
        let canonical_candidate = candidate
            .canonicalize()
            .map_err(|error| format!("Cannot resolve plugin resource {path}: {error}"))?;
        if !canonical_candidate.starts_with(&canonical_root) {
            return Err(format!("Resource path escapes the plugin package: {path}"));
        }
    }
    Ok(())
}

fn validate_json_depth(value: &Value, depth: usize) -> Result<(), String> {
    if depth > MAX_SCHEMA_DEPTH {
        return Err(format!(
            "plugin.json exceeds maximum nesting depth {MAX_SCHEMA_DEPTH}"
        ));
    }
    match value {
        Value::Array(items) => {
            for item in items {
                validate_json_depth(item, depth + 1)?;
            }
        }
        Value::Object(fields) => {
            for item in fields.values() {
                validate_json_depth(item, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn valid_plugin_id(id: &str) -> bool {
    let mut segments = id.split('.');
    let mut count = 0;
    for segment in segments.by_ref() {
        count += 1;
        if segment.is_empty()
            || !segment
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            return false;
        }
    }
    count >= 2
}

pub(super) fn valid_semver(version: &str) -> bool {
    let core = version.split_once('+').map_or(version, |(value, _)| value);
    let core = core.split_once('-').map_or(core, |(value, _)| value);
    let parts: Vec<_> = core.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && (part == &"0" || !part.starts_with('0'))
        })
}
