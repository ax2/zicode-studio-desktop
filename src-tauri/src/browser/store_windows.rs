use super::{decode_session, Store};
use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClosedWindow {
    pub label: String,
    pub active_title: Option<String>,
    pub profile_name: Option<String>,
    pub profile_available: bool,
    pub tab_count: Option<usize>,
}

pub(super) fn create(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS browser_windows(label TEXT PRIMARY KEY, parent TEXT NOT NULL, open INTEGER NOT NULL CHECK(open IN(0,1)), sequence INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS browser_windows_family ON browser_windows(parent,open,sequence);").map_err(|e|e.to_string())
}

impl Store {
    pub(crate) fn browser_parent(&self, child: &str) -> Result<String, String> {
        self.0
            .query_row(
                "SELECT parent FROM browser_windows WHERE label=?1",
                [child],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }
    pub(crate) fn insert_browser_window(&self, parent: &str, label: &str) -> Result<(), String> {
        if crate::browser_windows::private(label) || crate::browser_windows::private(parent) {
            return Err("Private browser windows are not saved".into());
        }
        self.0.execute("INSERT INTO browser_windows(label,parent,open,sequence) SELECT ?1,?2,1,COALESCE(MAX(sequence),0)+1 FROM browser_windows",params![label,parent]).map_err(|e|e.to_string())?;
        Ok(())
    }
    pub(crate) fn mark_browser_window(&self, label: &str, opened: bool) -> Result<(), String> {
        let count=self.0.execute("UPDATE browser_windows SET open=?2,sequence=(SELECT COALESCE(MAX(sequence),0)+1 FROM browser_windows) WHERE label=?1",params![label,opened]).map_err(|e|e.to_string())?;
        if count != 1 {
            return Err("Unknown browser window".into());
        }
        Ok(())
    }
    pub(crate) fn closed_browser_windows(
        &self,
        parent: &str,
        limit: u32,
    ) -> Result<Vec<ClosedWindow>, String> {
        let mut query = self
            .0
            .prepare(
                "SELECT b.label,s.revision,s.payload,p.name,wp.profile IS NULL OR p.id IS NOT NULL FROM browser_windows b
             LEFT JOIN browser_sessions s ON b.label=s.owner
             LEFT JOIN browser_window_profiles wp ON b.label=wp.owner
             LEFT JOIN browser_named_profiles p ON wp.profile=p.id
             WHERE b.parent=?1 AND b.open=0 ORDER BY b.sequence DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map(params![parent, limit], |row| {
                let stored: Option<i64> = row.get(1)?;
                let payload: Option<String> = row.get(2)?;
                let session = stored
                    .zip(payload)
                    .and_then(|(revision, payload)| decode_session(revision, &payload).ok());
                let active_title = session.as_ref().and_then(|session| {
                    session
                        .tabs
                        .iter()
                        .find(|tab| Some(&tab.id) == session.active_tab.as_ref())
                        .or_else(|| session.tabs.first())
                        .map(|tab| tab.title.clone())
                });
                let tab_count = session.map(|session| session.tabs.len());
                Ok(ClosedWindow {
                    label: row.get(0)?,
                    active_title,
                    profile_name: row.get(3)?,
                    profile_available: row.get(4)?,
                    tab_count,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn closed_browser_window_for(
        &self,
        parent: &str,
        label: &str,
    ) -> Result<bool, String> {
        self.is_closed_window(label, Some(parent))
    }

    pub(crate) fn is_closed_browser_window(&self, label: &str) -> Result<bool, String> {
        self.is_closed_window(label, None)
    }

    fn is_closed_window(&self, label: &str, parent: Option<&str>) -> Result<bool, String> {
        self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_windows WHERE label=?1 AND open=0 AND (?2 IS NULL OR parent=?2))",
            params![label, parent],
            |row| row.get(0),
        ).map_err(|e| e.to_string())
    }

    pub(crate) fn finish_browser_window_reopen(&self, label: &str) -> Result<bool, String> {
        let count = self.0.execute(
            "UPDATE browser_windows SET open=1,sequence=(SELECT COALESCE(MAX(sequence),0)+1 FROM browser_windows)
             WHERE label=?1 AND open=0",
            [label],
        ).map_err(|e| e.to_string())?;
        Ok(count == 1)
    }
    pub(crate) fn remove_unopened_browser_window(&self, label: &str) -> Result<(), String> {
        let transaction = self.0.unchecked_transaction().map_err(|e| e.to_string())?;
        transaction
            .execute(
                "DELETE FROM browser_window_profiles WHERE owner=?1",
                [label],
            )
            .map_err(|e| e.to_string())?;
        transaction
            .execute("DELETE FROM browser_windows WHERE label=?1", [label])
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())
    }

    pub(crate) fn open_browser_windows(&self, parent: &str) -> Result<Vec<String>, String> {
        let mut query = self
            .0
            .prepare(
                "SELECT label FROM browser_windows WHERE parent=?1 AND open=1 ORDER BY sequence",
            )
            .map_err(|e| e.to_string())?;
        let result = query
            .query_map([parent], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string());
        result
    }
}
