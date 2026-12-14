use super::*;
use crate::metadata_store::tool_access::{RecentEntry, ToolAccess};

#[test]
fn cross_plugin_categories_search_and_personalized_facets_precede_paging() {
    let mut registry = tests::registry();
    let plugin = registry.plugins.values_mut().next().unwrap();
    plugin.manifest.schema_version = 2;
    plugin.manifest.engines = json!({"zicode":">=0.1.0 <1.0.0","pluginApi":"^1.0.0"});
    plugin.manifest.required_profiles = json!({"tool.directory.v1":"=1.0.0-preview.1"});
    for (i, cap) in plugin.manifest.contributes["capabilities"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        cap["directory"] = json!({"categoryId":if i % 2 == 0 {"text"} else {"data"},
            "aliases":["ＢＡＳＥ６４",format!("别名{i}")], "description":"纯本地 文本转换"});
    }
    super::super::validate_manifest(&plugin.manifest, None).unwrap();
    let mut other = plugin.clone();
    other.manifest.id = "com.zicode.other".into();
    registry.plugins.insert(other.manifest.id.clone(), other);
    let mut query = CatalogQuery {
        scene_id: "programming".into(),
        category_id: Some("text".into()),
        ..Default::default()
    };
    let first = registry.manual_catalog(&query).unwrap();
    assert_eq!(first["total"], 206);
    assert_eq!(
        first["categories"],
        json!([{"id":"data","count":204},{"id":"text","count":206}])
    );
    assert_eq!(first["items"].as_array().unwrap().len(), 40);
    assert!(!first.to_string().contains("inputSchema"));
    query.query = "base64 纯本地 别名204".into();
    let searched = registry.manual_catalog(&query).unwrap();
    assert_eq!(searched["total"], 2);
    assert_eq!(searched["categories"], first["categories"]);
    query.plugin_id = Some("com.zicode.other".into());
    assert_eq!(registry.manual_catalog(&query).unwrap()["total"], 1);
    query.query = "".into();
    query.plugin_id = None;
    let access = ToolAccess {
        revision: 4,
        favorites: vec![first["items"][0]["accessId"].as_str().unwrap().into()],
        recent: vec![RecentEntry {
            id: first["items"][1]["accessId"].as_str().unwrap().into(),
            used_at: 1,
        }],
        ..Default::default()
    };
    query.view = CatalogView::Favorites;
    let favorites = registry
        .manual_catalog_with_access(&query, Some(&access))
        .unwrap();
    assert_eq!(favorites["total"], 1);
    assert_eq!(favorites["categories"], json!([{"id":"text","count":1}]));
    query.category_id = Some("removed-category".into());
    assert_eq!(
        registry
            .manual_catalog_with_access(&query, Some(&access))
            .unwrap()["total"],
        0
    );
    query.category_id = Some("x".repeat(65));
    assert_eq!(
        registry
            .manual_catalog_with_access(&query, Some(&access))
            .unwrap_err(),
        "invalid_parameters"
    );
    query.category_id = None;
    query.view = CatalogView::Recent;
    assert_eq!(
        registry
            .manual_catalog_with_access(&query, Some(&access))
            .unwrap()["items"][0]["accessId"],
        access.recent[0].id
    );
}

#[test]
fn legacy_tools_stay_uncategorized_and_metadata_change_invalidates_revision() {
    let mut registry = tests::registry();
    let mut query = CatalogQuery {
        scene_id: "programming".into(),
        category_id: Some("uncategorized".into()),
        ..Default::default()
    };
    let first = registry.manual_catalog(&query).unwrap();
    assert_eq!(first["total"], 205);
    assert_eq!(
        first["categories"],
        json!([{"id":"uncategorized","count":205}])
    );
    registry
        .plugins
        .values_mut()
        .next()
        .unwrap()
        .manifest
        .description = "metadata changed".into();
    query.revision = Some(first["revision"].as_str().unwrap().into());
    query.offset = 40;
    assert_eq!(
        registry.manual_catalog(&query).unwrap_err(),
        "catalog_changed"
    );
}

#[test]
fn searched_tools_rank_exact_names_then_prefixes_aliases_and_descriptions() {
    let mut registry = tests::registry();
    let plugin = registry.plugins.values_mut().next().unwrap();
    plugin.manifest.schema_version = 2;
    plugin.manifest.engines = json!({"zicode":">=0.1.0 <1.0.0","pluginApi":"^1.0.0"});
    plugin.manifest.required_profiles = json!({"tool.directory.v1":"=1.0.0-preview.1"});
    let caps = plugin.manifest.contributes["capabilities"]
        .as_array_mut()
        .unwrap();
    caps[150]["title"] = json!("Needle");
    caps[100]["title"] = json!("Needle conversion");
    caps[50]["directory"] = json!({"categoryId":"text","aliases":["superneedle"]});
    caps[0]["directory"] = json!({"categoryId":"text","description":"Find the needle"});
    super::super::validate_manifest(&plugin.manifest, None).unwrap();
    let mut query = CatalogQuery {
        scene_id: "programming".into(),
        query: "ＮＥＥＤＬＥ".into(),
        ..Default::default()
    };
    let page = registry.manual_catalog(&query).unwrap();
    assert_eq!(page["total"], 4);
    assert_eq!(
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["capabilityId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["text.150", "text.100", "text.050", "text.000"]
    );
    query.query.clear();
    assert_eq!(
        registry.manual_catalog(&query).unwrap()["items"][0]["capabilityId"],
        "text.000"
    );
    query.query = "needle".into();
    query.view = CatalogView::Recent;
    let plugin_id = "com.zicode.catalog-fixture";
    let access = ToolAccess {
        recent: ["text.000", "text.150"]
            .map(|id| RecentEntry {
                id: tool_access_id(plugin_id, id),
                used_at: 1,
            })
            .to_vec(),
        ..Default::default()
    };
    let recent = registry
        .manual_catalog_with_access(&query, Some(&access))
        .unwrap();
    assert_eq!(
        recent["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["capabilityId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["text.000", "text.150"]
    );
}

#[test]
fn legacy_capability_description_remains_discoverable_without_directory_metadata() {
    let mut registry = tests::registry();
    let plugin = registry.plugins.values_mut().next().unwrap();
    plugin.manifest.contributes["capabilities"][42]["description"] = json!("Needle use hint");
    let query = CatalogQuery {
        scene_id: "programming".into(),
        query: "needle hint".into(),
        ..Default::default()
    };
    let page = registry.manual_catalog(&query).unwrap();
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["capabilityId"], "text.042");
    assert_eq!(page["items"][0]["description"], "Needle use hint");
}

#[test]
fn catalog_searches_past_first_page_by_chinese_alias_pinyin_and_english_name() {
    let mut registry = tests::registry();
    let plugin = registry.plugins.values_mut().next().unwrap();
    plugin.manifest.schema_version = 2;
    plugin.manifest.engines = json!({"zicode":">=0.1.0 <1.0.0","pluginApi":"^1.0.0"});
    plugin.manifest.required_profiles = json!({"tool.directory.v1":"=1.0.0-preview.1"});
    let caps = plugin.manifest.contributes["capabilities"]
        .as_array_mut()
        .unwrap();
    caps[150]["title"] = json!("JSON Formatter");
    caps[150]["directory"] = json!({"categoryId":"text","aliases":["JSON\u{683c}\u{5f0f}\u{5316}","\u{4ee3}\u{7801}\u{6392}\u{7248}","pretty print"]});
    caps[100]["title"] = json!("JSON Formatter alternatives");
    caps[50]["title"] = json!("JGSH");
    super::super::validate_manifest(&plugin.manifest, None).unwrap();
    let mut query = CatalogQuery {
        scene_id: "programming".into(),
        ..Default::default()
    };
    assert!(
        registry.manual_catalog(&query).unwrap()["total"]
            .as_u64()
            .unwrap()
            > 100
    );
    for text in [
        "JSON\u{683c}\u{5f0f}\u{5316}",
        "gsh",
        "dmpb",
        "pretty print",
        "JSON Formatter",
    ] {
        query.query = text.into();
        assert_eq!(
            registry.manual_catalog(&query).unwrap()["items"][0]["capabilityId"],
            "text.150",
            "{text}"
        );
    }
    query.query = "\u{ff2a}\u{ff27}\u{ff33}\u{ff28}".into();
    let mixed = registry.manual_catalog(&query).unwrap();
    assert_eq!(mixed["total"], 2);
    assert_eq!(mixed["items"][0]["capabilityId"], "text.050");
    assert_eq!(mixed["items"][1]["capabilityId"], "text.150");
    query.query.clear();
    assert_eq!(
        registry.manual_catalog(&query).unwrap()["items"][0]["capabilityId"],
        "text.000"
    );
}

#[test]
fn source_and_availability_filter_the_full_catalog_before_paging() {
    let mut registry = tests::registry();
    let mut template = registry.plugins.pop_first().unwrap().1;
    for (index, cap) in template.manifest.contributes["capabilities"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        cap["directory"] = json!({"categoryId": if index % 2 == 0 { "text" } else { "data" }});
    }
    for (id, origin, enabled, required) in [
        ("com.zicode.internal", PluginOrigin::BuiltIn, true, false),
        ("com.zicode.granted", PluginOrigin::Developer, true, false),
        ("com.zicode.disabled", PluginOrigin::Developer, false, false),
        ("com.zicode.unapproved", PluginOrigin::Developer, true, true),
    ] {
        let mut plugin = template.clone();
        plugin.manifest.id = id.into();
        plugin.origin = origin;
        plugin.enabled_by_default = enabled;
        if required {
            plugin.manifest.permissions.required =
                serde_json::from_value(json!([{"name":"resource.read","reason":"Read input"}]))
                    .unwrap();
        }
        registry.plugins.insert(id.into(), plugin);
    }
    registry
        .scene_plugin_state_mut("programming", "com.zicode.unapproved")
        .enabled = Some(false);
    let mut query = CatalogQuery {
        scene_id: "programming".into(),
        category_id: Some("text".into()),
        source_kind: Some(CatalogSource::External),
        availability: Some(CatalogAvailability::NeedsPermission),
        ..Default::default()
    };
    let first = registry.manual_catalog(&query).unwrap();
    assert_eq!(first["total"], 103);
    assert_eq!(first["items"].as_array().unwrap().len(), 40);
    assert!(first["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["pluginId"] == "com.zicode.unapproved"
            && item["availability"] == "needsPermission"
            && item["enabled"] == false));
    query.revision = Some(first["revision"].as_str().unwrap().into());
    query.offset = 40;
    assert_eq!(
        registry.manual_catalog(&query).unwrap()["items"][0]["capabilityId"],
        "text.080"
    );
    query.offset = 0;
    query.availability = Some(CatalogAvailability::Disabled);
    assert_eq!(
        registry.manual_catalog(&query).unwrap()["items"][0]["pluginId"],
        "com.zicode.disabled"
    );
    query.source_kind = Some(CatalogSource::BuiltIn);
    assert_eq!(registry.manual_catalog(&query).unwrap()["total"], 0);
    query.availability = Some(CatalogAvailability::Available);
    assert_eq!(
        registry.manual_catalog(&query).unwrap()["items"][0]["pluginId"],
        "com.zicode.internal"
    );
    query.source_kind = None;
    query.availability = None;
    query.category_id = None;
    assert_eq!(registry.manual_catalog(&query).unwrap()["total"], 820);
}
