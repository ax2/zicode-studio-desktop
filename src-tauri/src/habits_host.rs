//! Narrow, source-bound Habits access for a future independent package.
use super::*;

const HABITS_PACKAGE_ID: &str = "com.zicode.habits.studio-package";

pub(super) fn handles_host_operation(plugin: &str, capability: &str) -> bool {
    plugin == HABITS_PACKAGE_ID
        && matches!(
            capability,
            "habits.list" | "habits.upsert" | "habits.toggle" | "habits.remove"
        )
}
// Habits 1.0.0 built from packages/habits-view.
const TRUSTED_HABITS_PACKAGE_DIGESTS: &[&str] = &[
    "bac1d4699a0a857cf9c9d7e94fdae0399e2936792a93838bcb67ed61dc1080b4",
];

/// Derive a read-only entry selection from current Host state, never from the View.
/// A supplied revision is a recheck, not an authorization credential.
pub(crate) fn select_entry(
    registry: &PluginRegistry,
    scene: &str,
    workspace: &str,
    root: &std::path::Path,
    expected: Option<&str>,
) -> Result<Value, ()> {
    select_entry_with_approved(
        registry,
        scene,
        workspace,
        root,
        expected,
        TRUSTED_HABITS_PACKAGE_DIGESTS,
    )
}

fn select_entry_with_approved(
    registry: &PluginRegistry,
    scene: &str,
    workspace: &str,
    root: &std::path::Path,
    expected: Option<&str>,
    approved: &[&str],
) -> Result<Value, ()> {
    let available = registry.approved_workspace_view_source(scene, HABITS_PACKAGE_ID, approved)
        && [
            "habits.list",
            "habits.upsert",
            "habits.toggle",
            "habits.remove",
        ]
        .iter()
        .all(|id| registry.capability(scene, HABITS_PACKAGE_ID, id).is_some())
        && registry
            .view_snapshot(scene, HABITS_PACKAGE_ID, "habits.main")
            .and_then(|snapshot| snapshot.read())
            .is_ok_and(|view| view.location == "main");
    if !available {
        return if expected.is_some() {
            Err(())
        } else {
            Ok(json!({"kind":"builtin"}))
        };
    }
    let (package_revision, scene_revision) = registry.execution_revision(scene, HABITS_PACKAGE_ID);
    let material = serde_json::to_vec(&json!([
        "habits-entry-v1",
        scene,
        workspace,
        root.to_string_lossy(),
        package_revision.to_string(),
        scene_revision.to_string()
    ]))
    .map_err(|_| ())?;
    let revision = format!("{:x}", Sha256::digest(material));
    if expected.is_some_and(|candidate| candidate != revision) {
        return Err(());
    }
    Ok(
        json!({"kind":"package", "pluginId":HABITS_PACKAGE_ID, "viewId":"habits.main",
        "sceneId":scene, "workspaceId":workspace, "revision":revision}),
    )
}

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
        if !registry.approved_workspace_view_source(&invocation.scene_id, HABITS_PACKAGE_ID, &approved) {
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
        let mut manifest: Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/habits-entry-proof/plugin.json"
        ))
        .unwrap();
        manifest["id"] = json!(id);
        std::fs::write(
            root.join("plugin.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        std::fs::write(
            root.join("view.html"),
            include_str!("../../tests/fixtures/habits-entry-proof/view.html"),
        )
        .unwrap();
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
    fn entry_proof_is_scoped_revocable_and_never_trusts_a_forged_declaration() {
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
        let mut registry = PluginRegistry::open(root).unwrap();
        registry.install_developer(&source).unwrap();
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        registry
            .set_permission("writing", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("writing", HABITS_PACKAGE_ID, true)
            .unwrap();
        assert_eq!(
            select_entry(&registry, "programming", "one", &workspace, None).unwrap()["kind"],
            "builtin"
        );
        let proof = select_entry_with_approved(
            &registry,
            "programming",
            "one",
            &workspace,
            None,
            &[&digest],
        )
        .unwrap();
        assert_eq!(proof["kind"], "package");
        assert_eq!(proof["viewId"], "habits.main");
        let revision = proof["revision"].as_str().unwrap();
        assert!(select_entry_with_approved(
            &registry,
            "programming",
            "one",
            &workspace,
            Some(revision),
            &[&digest]
        )
        .is_ok());
        assert!(select_entry_with_approved(
            &registry,
            "programming",
            "two",
            &other,
            Some(revision),
            &[&digest]
        )
        .is_err());
        assert!(select_entry_with_approved(
            &registry,
            "writing",
            "one",
            &workspace,
            Some(revision),
            &[&digest]
        )
        .is_err());
        assert!(select_entry_with_approved(
            &registry,
            "programming",
            "one",
            &other,
            Some(revision),
            &[&digest]
        )
        .is_err());
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", false)
            .unwrap();
        assert!(select_entry_with_approved(
            &registry,
            "programming",
            "one",
            &workspace,
            Some(revision),
            &[&digest]
        )
        .is_err());
        assert_eq!(
            select_entry_with_approved(
                &registry,
                "programming",
                "one",
                &workspace,
                None,
                &[&digest]
            )
            .unwrap()["kind"],
            "builtin"
        );
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        assert!(select_entry_with_approved(
            &registry,
            "programming",
            "one",
            &workspace,
            Some(revision),
            &[&digest]
        )
        .is_err());
        registry.install_developer(&fake).unwrap();
        registry
            .set_permission("programming", HABITS_PACKAGE_ID, "storage.plugin", true)
            .unwrap();
        registry
            .set_enabled("programming", HABITS_PACKAGE_ID, true)
            .unwrap();
        assert_eq!(
            select_entry_with_approved(
                &registry,
                "programming",
                "one",
                &workspace,
                None,
                &[&digest]
            )
            .unwrap()["kind"],
            "builtin"
        );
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
