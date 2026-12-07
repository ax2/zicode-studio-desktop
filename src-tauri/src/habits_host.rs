//! Narrow, source-bound Habits access for a future independent package.
use super::*;

const HABITS_PACKAGE_ID: &str = "com.zicode.habits.studio-package";
// An official package has not yet been frozen. Never add fixture digests here.
const TRUSTED_HABITS_PACKAGE_DIGESTS: &[&str] = &[];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Upsert {
    id: Option<String>,
    name: String,
    emoji: String,
    color: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Toggle {
    habit_id: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Remove {
    habit_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {}

impl CapabilityBroker {
    pub(super) fn dispatch_habits_package(
        &self,
        registry: &PluginRegistry,
        invocation: &CapabilityInvocation,
    ) -> Result<Value, CapabilityError> {
        #[allow(unused_mut)]
        let mut approved = TRUSTED_HABITS_PACKAGE_DIGESTS.to_vec();
        #[cfg(test)]
        if let Some(digest) = self.habits_fixture_digest.as_deref() {
            approved.push(digest);
        }
        if !registry.approved_habits_source(&invocation.scene_id, HABITS_PACKAGE_ID, &approved) {
            return Err(CapabilityError::new(
                "plugin_not_trusted",
                "Habits package is not trusted or its storage permission is unavailable",
            ));
        }
        let root = self.workspace_root(&invocation.workspace_id)?;
        let invalid =
            |_| CapabilityError::new("invalid_parameters", "Invalid Habits operation input");
        let failed = |error| CapabilityError::new("habits_unavailable", error);
        match invocation.capability_id.as_str() {
            "habits.list" => {
                let _: List = serde_json::from_value(invocation.input.clone()).map_err(invalid)?;
                let (habits, entries) = crate::habit_tracker::list(&root).map_err(failed)?;
                Ok(json!({"habits":habits,"entries":entries}))
            }
            "habits.upsert" => {
                let input: Upsert =
                    serde_json::from_value(invocation.input.clone()).map_err(invalid)?;
                if input.id.as_ref().is_some_and(|id| id.len() > 100)
                    || input.emoji.len() > 128
                    || input.color.len() > 128
                {
                    return Err(CapabilityError::new(
                        "invalid_parameters",
                        "Habit fields exceed the allowed size",
                    ));
                }
                let habit = crate::habit_tracker::upsert(
                    &root,
                    input.id.as_deref(),
                    &input.name,
                    &input.emoji,
                    &input.color,
                )
                .map_err(failed)?;
                Ok(json!({"habit":habit}))
            }
            "habits.toggle" => {
                let input: Toggle =
                    serde_json::from_value(invocation.input.clone()).map_err(invalid)?;
                if input.habit_id.len() > 100 || input.date.len() != 10 {
                    return Err(CapabilityError::new(
                        "invalid_parameters",
                        "Invalid habit identity or date",
                    ));
                }
                let entry = crate::habit_tracker::toggle(&root, &input.habit_id, &input.date)
                    .map_err(failed)?;
                Ok(json!({"entry":entry}))
            }
            "habits.remove" => {
                let input: Remove =
                    serde_json::from_value(invocation.input.clone()).map_err(invalid)?;
                if input.habit_id.len() > 100 {
                    return Err(CapabilityError::new(
                        "invalid_parameters",
                        "Invalid habit identity",
                    ));
                }
                let removed =
                    crate::habit_tracker::remove(&root, &input.habit_id).map_err(failed)?;
                Ok(json!({"removed":removed}))
            }
            _ => Err(CapabilityError::new(
                "capability_unavailable",
                "Habits operation is unavailable",
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::RwLock;

    fn package(root: &std::path::Path, id: &str, marker: &str) {
        std::fs::create_dir_all(root).unwrap();
        let capabilities: Vec<Value> = [
            "habits.list",
            "habits.upsert",
            "habits.toggle",
            "habits.remove",
        ]
        .iter()
        .map(|id| json!({"id":id,"title":id,"inputSchema":{"type":"object"}}))
        .collect();
        std::fs::write(root.join("plugin.json"), serde_json::to_vec(&json!({
            "schemaVersion":1,"id":id,"name":"Isolated habits fixture","description":"Synthetic fixture",
            "version":"1.0.0","publisher":"test","contributes":{"capabilities":capabilities},
            "permissions":{"required":[{"name":"storage.plugin","reason":"Test storage"}]}
        })).unwrap()).unwrap();
        std::fs::write(root.join("marker.txt"), marker).unwrap();
    }

    fn call(
        broker: &mut CapabilityBroker,
        registry: &PluginRegistry,
        workspace: &str,
        id: &str,
        input: Value,
    ) -> Result<Value, CapabilityError> {
        broker.invoke(
            registry,
            CapabilityInvocation {
                caller: "plugin".into(),
                scene_id: "programming".into(),
                workspace_id: workspace.into(),
                plugin_id: HABITS_PACKAGE_ID.into(),
                capability_id: id.into(),
                tool_call_id: None,
                idempotency_scope: None,
                input,
            },
        )
    }

    #[test]
    fn approved_content_and_live_permission_bind_every_operation_to_the_workspace() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("plugins");
        let source = fixture.path().join("approved");
        let fake = fixture.path().join("fake");
        let workspace = fixture.path().join("one");
        let other = fixture.path().join("two");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        package(&source, HABITS_PACKAGE_ID, "approved");
        package(&fake, HABITS_PACKAGE_ID, "forged");
        let digest = PluginRegistry::preview_developer_package(&root, &source)
            .unwrap()
            .content_sha256;
        let mut registry = PluginRegistry::open(root.clone()).unwrap();
        registry.install_developer(&source).unwrap();
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        let roots = Arc::new(RwLock::new(HashMap::from([
            ("one".into(), workspace.clone()),
            ("two".into(), other),
        ])));
        let mut broker = CapabilityBroker::new(root.clone())
            .unwrap()
            .with_workspace_registry(roots, fixture.path().join("system"));
        let path = workspace.join(".zicode/habits/habits.json");
        assert_eq!(
            call(
                &mut broker,
                &registry,
                "one",
                "habits.upsert",
                json!({"name":"Read","emoji":"📖","color":"#123"})
            )
            .unwrap_err()
            .code,
            "plugin_not_trusted"
        );
        assert!(!path.exists());
        broker.habits_fixture_digest = Some(digest);
        let item = call(
            &mut broker,
            &registry,
            "one",
            "habits.upsert",
            json!({"name":"Read","emoji":"📖","color":"#123"}),
        )
        .unwrap();
        let id = item["habit"]["id"].as_str().unwrap();
        call(
            &mut broker,
            &registry,
            "one",
            "habits.toggle",
            json!({"habitId":id,"date":"2026-12-08"}),
        )
        .unwrap();
        assert_eq!(
            call(&mut broker, &registry, "one", "habits.list", json!({})).unwrap()["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(
            call(&mut broker, &registry, "two", "habits.list", json!({})).unwrap()["habits"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            call(&mut broker, &registry, "unknown", "habits.list", json!({}))
                .unwrap_err()
                .code,
            "workspace_not_found"
        );
        let before = std::fs::read(&path).unwrap();
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", false)
            .unwrap();
        assert!(call(
            &mut broker,
            &registry,
            "one",
            "habits.remove",
            json!({"habitId":id})
        )
        .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        drop(registry);
        let mut registry = PluginRegistry::open(root).unwrap();
        assert_eq!(
            call(&mut broker, &registry, "one", "habits.list", json!({})).unwrap()["habits"][0]
                ["id"],
            id
        );
        call(
            &mut broker,
            &registry,
            "one",
            "habits.remove",
            json!({"habitId":id}),
        )
        .unwrap();
        std::fs::write(&path, b"invalid").unwrap();
        assert!(call(&mut broker, &registry, "one", "habits.list", json!({})).is_err());
        assert!(call(
            &mut broker,
            &registry,
            "one",
            "habits.upsert",
            json!({"name":"Lost","emoji":"x","color":"red"})
        )
        .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"invalid");
        registry.install_developer(&fake).unwrap();
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        assert_eq!(
            call(&mut broker, &registry, "one", "habits.list", json!({}))
                .unwrap_err()
                .code,
            "plugin_not_trusted"
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"invalid");
        let collision = fixture.path().join("builtin-collision");
        package(&collision, "com.zicode.habits", "fake");
        assert!(registry.install_developer(&collision).is_err());
    }
}
