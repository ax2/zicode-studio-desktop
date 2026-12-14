use super::{SearchEngine, Store};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Overrides {
    pub search_engine: Option<SearchEngine>,
    pub vertical_tabs: Option<bool>,
}

pub(super) fn create(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS browser_profile_preferences (
            profile TEXT PRIMARY KEY,
            search_engine TEXT CHECK(search_engine IN ('bing','baidu','google','duckDuckGo')),
            vertical_tabs INTEGER CHECK(vertical_tabs IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS browser_custom_search (
            profile TEXT PRIMARY KEY,
            template TEXT NOT NULL
        );",
    )
    .map_err(|error| error.to_string())
}

impl Store {
    pub(super) fn effective_profile_preferences(
        &self,
        profile: Option<&str>,
    ) -> Result<(SearchEngine, bool), String> {
        let (engine, vertical) = self
            .0
            .query_row(
                "SELECT COALESCE(p.search_engine,g.engine), COALESCE(p.vertical_tabs,l.vertical,0)
             FROM browser_search_preferences g
             LEFT JOIN browser_profile_preferences p ON p.profile=?1
             LEFT JOIN browser_tab_layout l ON l.id=1
             WHERE g.id=1",
                [profile],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| error.to_string())?;
        Ok((SearchEngine::from_preference(engine)?, vertical))
    }

    pub(super) fn profile_overrides(&self, profile: &str) -> Result<Overrides, String> {
        let row: Option<(Option<String>, Option<bool>)> = self.0.query_row(
            "SELECT search_engine,vertical_tabs FROM browser_profile_preferences WHERE profile=?1",
            [profile],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(|error| error.to_string())?;
        let (engine, vertical_tabs) = row.unwrap_or_default();
        Ok(Overrides {
            search_engine: engine.map(SearchEngine::from_preference).transpose()?,
            vertical_tabs,
        })
    }

    pub(super) fn set_profile_overrides(
        &self,
        profile: &str,
        overrides: &Overrides,
    ) -> Result<(), String> {
        self.0.execute(
            "INSERT INTO browser_profile_preferences(profile,search_engine,vertical_tabs) VALUES(?1,?2,?3)
             ON CONFLICT(profile) DO UPDATE SET search_engine=excluded.search_engine,vertical_tabs=excluded.vertical_tabs",
            params![profile, overrides.search_engine.map(SearchEngine::preference), overrides.vertical_tabs],
        ).map(|_| ()).map_err(|error| error.to_string())
    }

    pub(crate) fn set_window_search_engine(
        &self,
        owner: &str,
        engine: SearchEngine,
    ) -> Result<SearchEngine, String> {
        let profile = self.preference_profile(owner)?;
        self.0
            .execute(
                "INSERT INTO browser_profile_preferences(profile,search_engine) VALUES(?1,?2)
             ON CONFLICT(profile) DO UPDATE SET search_engine=excluded.search_engine",
                params![profile, engine.preference()],
            )
            .map_err(|error| error.to_string())?;
        Ok(engine)
    }

    pub(crate) fn set_window_vertical_tabs(
        &self,
        owner: &str,
        vertical: bool,
    ) -> Result<(), String> {
        let profile = self.preference_profile(owner)?;
        self.0
            .execute(
                "INSERT INTO browser_profile_preferences(profile,vertical_tabs) VALUES(?1,?2)
             ON CONFLICT(profile) DO UPDATE SET vertical_tabs=excluded.vertical_tabs",
                params![profile, vertical],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub(super) fn custom_search_template(&self, profile: &str) -> Result<Option<String>, String> {
        let template: Option<String> = self
            .0
            .query_row(
                "SELECT template FROM browser_custom_search WHERE profile=?1",
                [profile],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        // A malformed saved value must not prevent the browser from starting.
        Ok(template.filter(|template| crate::browser::search_template::validate(template).is_ok()))
    }

    pub(crate) fn set_window_custom_search_template(
        &self,
        owner: &str,
        template: Option<String>,
    ) -> Result<Option<String>, String> {
        let profile = self.preference_profile(owner)?;
        let result = match template.as_deref() {
            Some(value) => {
                crate::browser::search_template::validate(value)?;
                self.0.execute(
                    "INSERT INTO browser_custom_search(profile,template) VALUES(?1,?2)
                     ON CONFLICT(profile) DO UPDATE SET template=excluded.template",
                    params![profile, value],
                )
            }
            None => self.0.execute(
                "DELETE FROM browser_custom_search WHERE profile=?1",
                [profile],
            ),
        };
        result.map_err(|error| error.to_string())?;
        Ok(template)
    }

    fn preference_profile(&self, owner: &str) -> Result<String, String> {
        if let Some(profile) = self.profile_for_window(owner)? {
            uuid::Uuid::parse_str(&profile.id).map_err(|_| "Invalid browser profile identity")?;
            Ok(profile.id)
        } else {
            self.default_profile()
        }
    }
}

#[cfg(test)]
mod custom_search_tests {
    use super::*;

    const FIRST: &str = "https://first.example.org/search?q={query}";
    const SECOND: &str = "https://second.example.org/search?lang=zh&text={query}";

    #[test]
    fn custom_search_templates_follow_the_profile_across_reopen_and_clear() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        // Opening a previously existing database must add only the new side table.
        store
            .set_window_search_engine("default", SearchEngine::Google)
            .unwrap();
        store
            .0
            .execute("DROP TABLE browser_custom_search", [])
            .unwrap();
        drop(store);

        let store = Store::open(directory.path()).unwrap();
        let first = store.add_profile("Custom A").unwrap();
        let second = store.add_profile("Custom B").unwrap();
        store.bind_profile("a", &first).unwrap();
        store.bind_profile("a-other-window", &first).unwrap();
        store.bind_profile("b", &second).unwrap();
        assert_eq!(
            serde_json::to_value(store.state("a").unwrap()).unwrap()["customSearchTemplate"],
            serde_json::Value::Null,
        );
        assert_eq!(
            store
                .set_window_custom_search_template("a", Some(FIRST.into()))
                .unwrap()
                .as_deref(),
            Some(FIRST),
        );
        store
            .set_window_search_engine("a", SearchEngine::Baidu)
            .unwrap();
        store
            .set_window_custom_search_template("b", Some(SECOND.into()))
            .unwrap();
        assert!(store
            .set_window_custom_search_template("a", Some("https://localhost/?q={query}".into()))
            .is_err(),);
        assert_eq!(
            store.state("a").unwrap().custom_search_template.as_deref(),
            Some(FIRST)
        );
        drop(store);

        let store = Store::open(directory.path()).unwrap();
        assert_eq!(
            store
                .state("a-other-window")
                .unwrap()
                .custom_search_template
                .as_deref(),
            Some(FIRST)
        );
        assert_eq!(
            store.state("b").unwrap().custom_search_template.as_deref(),
            Some(SECOND)
        );
        assert_eq!(store.state("default").unwrap().custom_search_template, None);
        assert_eq!(
            store.state("default").unwrap().search_engine,
            SearchEngine::Google
        );
        assert_eq!(
            store.set_window_custom_search_template("a", None).unwrap(),
            None
        );
        drop(store);

        let store = Store::open(directory.path()).unwrap();
        assert_eq!(
            store
                .state("a-other-window")
                .unwrap()
                .custom_search_template,
            None
        );
        assert_eq!(
            store.state("a-other-window").unwrap().search_engine,
            SearchEngine::Baidu
        );
        assert_eq!(
            store.state("b").unwrap().custom_search_template.as_deref(),
            Some(SECOND)
        );
    }

    #[test]
    fn invalid_saved_custom_search_values_fall_back_to_the_built_in_engine() {
        let store = Store::memory().unwrap();
        let owned = store.state("window").unwrap();
        store
            .0
            .execute(
                "INSERT INTO browser_custom_search(profile, template) VALUES(?1,?2)",
                params![owned.profile_id, "https://search.example.org/{query}"],
            )
            .unwrap();
        let state = store.state("window").unwrap();
        assert_eq!(state.custom_search_template, None);
        assert_eq!(state.search_engine, owned.search_engine);
        store
            .set_window_custom_search_template("window", Some(FIRST.into()))
            .unwrap();
        let other_private_store = Store::memory().unwrap();
        assert_eq!(
            other_private_store
                .state("private-peer")
                .unwrap()
                .custom_search_template,
            None
        );
    }
}
