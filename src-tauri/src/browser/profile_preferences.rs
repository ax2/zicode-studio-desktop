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

    fn preference_profile(&self, owner: &str) -> Result<String, String> {
        if let Some(profile) = self.profile_for_window(owner)? {
            uuid::Uuid::parse_str(&profile.id).map_err(|_| "Invalid browser profile identity")?;
            Ok(profile.id)
        } else {
            self.default_profile()
        }
    }
}
