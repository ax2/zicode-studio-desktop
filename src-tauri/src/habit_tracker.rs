//! Habit tracker: a workspace-scoped store for habits and daily check-ins.

use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

const MAX_HABITS: usize = 200;
const MAX_NAME_CHARS: usize = 120;
static STORE_MUTATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    pub id: String,
    pub name: String,
    pub emoji: String,
    pub color: String,
    pub created_at: String,
    pub archived: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitEntry {
    pub habit_id: String,
    pub date: String,
    pub value: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HabitsFile {
    habits: Vec<Habit>,
    entries: Vec<HabitEntry>,
}

fn habits_path(workspace_root: &Path) -> PathBuf {
    workspace_root
        .join(".zicode")
        .join("habits")
        .join("habits.json")
}

fn read_file(workspace_root: &Path) -> Result<HabitsFile, String> {
    match std::fs::read(habits_path(workspace_root)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| "Habit data is invalid and was not changed".to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HabitsFile::default()),
        Err(_) => Err("Habit data could not be read and was not changed".to_string()),
    }
}

fn write_file(workspace_root: &Path, file: &HabitsFile) -> Result<(), String> {
    let path = habits_path(workspace_root);
    let parent = path.parent().ok_or("Cannot find habits directory")?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("Cannot create habits directory: {error}"))?;
    let bytes = serde_json::to_vec_pretty(file)
        .map_err(|error| format!("Cannot serialize habits: {error}"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Cannot save habits: {error}"))?;
    temporary
        .write_all(&bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|error| format!("Cannot save habits: {error}"))?;
    temporary
        .persist(&path)
        .map_err(|error| format!("Cannot save habits: {error}"))?;
    Ok(())
}

fn update_file<T>(
    workspace_root: &Path,
    apply: impl FnOnce(&mut HabitsFile) -> Result<T, String>,
) -> Result<T, String> {
    // Both the old entry and the package broker use this workspace store.
    let _guard = STORE_MUTATION
        .lock()
        .map_err(|_| "Habit data could not be locked".to_string())?;
    let mut file = read_file(workspace_root)?;
    let result = apply(&mut file)?;
    write_file(workspace_root, &file)?;
    Ok(result)
}

pub fn list(workspace_root: &Path) -> Result<(Vec<Habit>, Vec<HabitEntry>), String> {
    let file = read_file(workspace_root)?;
    Ok((file.habits, file.entries))
}

pub fn upsert(
    workspace_root: &Path,
    id: Option<&str>,
    name: &str,
    emoji: &str,
    color: &str,
) -> Result<Habit, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Habit name is required".to_string());
    }
    if trimmed.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Habit name exceeds the {MAX_NAME_CHARS} character limit"
        ));
    }
    update_file(workspace_root, |file| {
        if let Some(existing_id) = id {
            let habit = file
                .habits
                .iter_mut()
                .find(|habit| habit.id == existing_id)
                .ok_or_else(|| "Habit not found".to_string())?;
            habit.name = trimmed.to_string();
            habit.emoji = emoji.trim().to_string();
            habit.color = color.trim().to_string();
            return Ok(habit.clone());
        }
        if file.habits.len() >= MAX_HABITS {
            return Err(format!(
                "The maximum of {MAX_HABITS} habits has been reached"
            ));
        }
        let habit = Habit {
            id: Uuid::new_v4().simple().to_string(),
            name: trimmed.to_string(),
            emoji: emoji.trim().to_string(),
            color: color.trim().to_string(),
            created_at: Utc::now().to_rfc3339(),
            archived: false,
        };
        file.habits.insert(0, habit.clone());
        Ok(habit)
    })
}

pub fn toggle(
    workspace_root: &Path,
    habit_id: &str,
    date: &str,
) -> Result<Option<HabitEntry>, String> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| "Habit date must use YYYY-MM-DD format".to_string())?;
    update_file(workspace_root, |file| {
        if !file.habits.iter().any(|habit| habit.id == habit_id) {
            return Err("Habit not found".to_string());
        }
        if let Some(index) = file
            .entries
            .iter()
            .position(|entry| entry.habit_id == habit_id && entry.date == date)
        {
            file.entries.remove(index);
            return Ok(None);
        }
        let entry = HabitEntry {
            habit_id: habit_id.to_string(),
            date: date.to_string(),
            value: 1.0,
        };
        file.entries.push(entry.clone());
        Ok(Some(entry))
    })
}

pub fn remove(workspace_root: &Path, habit_id: &str) -> Result<bool, String> {
    update_file(workspace_root, |file| {
        let before = file.habits.len();
        file.habits.retain(|habit| habit.id != habit_id);
        file.entries.retain(|entry| entry.habit_id != habit_id);
        Ok(file.habits.len() < before)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root() -> PathBuf {
        std::env::temp_dir().join(format!("habit-tracker-test-{}", Uuid::new_v4().simple()))
    }

    #[test]
    fn upserts_and_lists_habits() {
        let root = tmp_root();
        let habit = upsert(&root, None, "  Read  ", "📖", "#4f8cff").unwrap();
        assert_eq!(habit.name, "Read");
        let (habits, _) = list(&root).unwrap();
        assert_eq!(habits.len(), 1);
        let updated = upsert(&root, Some(&habit.id), "Read 20 pages", "📚", "#2bb673").unwrap();
        assert_eq!(updated.name, "Read 20 pages");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn toggles_and_removes_entries() {
        let root = tmp_root();
        let habit = upsert(&root, None, "Walk", "🚶", "#2bb673").unwrap();
        assert!(toggle(&root, &habit.id, "2026-08-13").unwrap().is_some());
        let (_, entries) = list(&root).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(toggle(&root, &habit.id, "2026-08-13").unwrap().is_none());
        let (_, entries) = list(&root).unwrap();
        assert!(entries.is_empty());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn removes_habits_with_their_entries() {
        let root = tmp_root();
        let habit = upsert(&root, None, "Meditate", "🧘", "#c15f9f").unwrap();
        toggle(&root, &habit.id, "2026-08-13").unwrap();
        assert!(remove(&root, &habit.id).unwrap());
        let (habits, entries) = list(&root).unwrap();
        assert!(habits.is_empty());
        assert!(entries.is_empty());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn invalid_existing_data_is_never_replaced_by_an_empty_store() {
        let root = tmp_root();
        let path = habits_path(&root);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let original = br#"{"habits":[{"id":"old"}],"entries":["#;
        std::fs::write(&path, original).unwrap();
        assert!(list(&root).is_err());
        assert!(upsert(&root, None, "New", "✅", "#4f8cff").is_err());
        assert!(toggle(&root, "old", "2026-08-13").is_err());
        assert!(remove(&root, "old").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), original);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn old_format_round_trips_through_the_same_store() {
        let root = tmp_root();
        let path = habits_path(&root);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r##"{"habits":[{"id":"old","name":"Read","emoji":"📖","color":"#123456","createdAt":"2026-01-01T00:00:00Z","archived":false}],"entries":[{"habitId":"old","date":"2026-08-12","value":1.0}]}"##).unwrap();
        let (habits, entries) = list(&root).unwrap();
        assert_eq!(habits[0].id, "old");
        assert_eq!(entries[0].date, "2026-08-12");
        toggle(&root, "old", "2026-08-13").unwrap();
        let (habits, entries) = list(&root).unwrap();
        assert_eq!(habits[0].id, "old");
        assert_eq!(entries.len(), 2);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn concurrent_mutations_preserve_all_workspace_records() {
        use std::sync::Barrier;

        const COUNT: usize = 8;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let tracked = upsert(root, None, "Track dates", "✅", "#4f8cff").unwrap();
        let edited: Vec<_> = (0..COUNT)
            .map(|index| upsert(root, None, &format!("Edit {index}"), "📖", "#4f8cff").unwrap())
            .collect();
        let deleted: Vec<_> = (0..COUNT)
            .map(|index| {
                let habit =
                    upsert(root, None, &format!("Delete {index}"), "🚶", "#2bb673").unwrap();
                toggle(root, &habit.id, "2026-12-01").unwrap();
                habit
            })
            .collect();
        let start = Barrier::new(4 * COUNT);

        std::thread::scope(|scope| {
            let start = &start;
            let tracked_id = tracked.id.as_str();
            for (index, (edit, delete)) in edited.iter().zip(&deleted).enumerate() {
                scope.spawn(move || {
                    start.wait();
                    upsert(root, None, &format!("Added {index}"), "📚", "#4f8cff").unwrap();
                });
                scope.spawn(move || {
                    start.wait();
                    upsert(
                        root,
                        Some(&edit.id),
                        &format!("Edited {index}"),
                        "📖",
                        "#4f8cff",
                    )
                    .unwrap();
                });
                scope.spawn(move || {
                    start.wait();
                    assert!(remove(root, &delete.id).unwrap());
                });
                scope.spawn(move || {
                    start.wait();
                    let day = format!("2026-12-{:02}", index + 2);
                    assert!(toggle(root, tracked_id, &day).unwrap().is_some());
                });
            }
        });

        let (habits, entries) = list(root).unwrap();
        assert_eq!(habits.len(), 2 * COUNT + 1);
        assert_eq!(entries.len(), COUNT);
        for (index, edit) in edited.iter().enumerate() {
            assert!(habits
                .iter()
                .any(|habit| habit.name == format!("Added {index}")));
            assert!(habits
                .iter()
                .any(|habit| habit.id == edit.id && habit.name == format!("Edited {index}")));
            assert!(entries.iter().any(|entry| entry.habit_id == tracked.id
                && entry.date == format!("2026-12-{:02}", index + 2)));
        }
        assert!(deleted
            .iter()
            .all(|delete| habits.iter().all(|habit| habit.id != delete.id)));
    }

    #[cfg(windows)]
    #[test]
    fn failed_replacement_preserves_bytes_and_allows_retry() {
        use std::os::windows::fs::OpenOptionsExt;

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let habit = upsert(root, None, "Existing", "📖", "#4f8cff").unwrap();
        let path = habits_path(root);
        let original = std::fs::read(&path).unwrap();
        // An open Windows handle can permit read/write but refuse replacement.
        const SHARE_READ_WRITE: u32 = 0x0000_0001 | 0x0000_0002;
        let open = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(SHARE_READ_WRITE)
            .open(&path)
            .unwrap();
        let failure = upsert(root, Some(&habit.id), "Changed", "📖", "#4f8cff").unwrap_err();
        assert!(failure.starts_with("Cannot save habits:"));
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1
        );

        drop(open);
        upsert(root, Some(&habit.id), "Changed", "📖", "#4f8cff").unwrap();
        assert_eq!(list(root).unwrap().0[0].name, "Changed");
    }

    #[test]
    fn rejects_invalid_dates() {
        let root = tmp_root();
        let habit = upsert(&root, None, "Run", "🏃", "#e0a63f").unwrap();
        assert!(toggle(&root, &habit.id, "not-a-date").is_err());
        std::fs::remove_dir_all(&root).ok();
    }
}
