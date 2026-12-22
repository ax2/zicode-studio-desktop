//! Verify one candidate per request so cancellation stops at the current original.
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::{Component, Path};

pub(super) fn check(
    db: &Connection,
    library: &Path,
    asset: i64,
    digest: &str,
) -> Result<Value, String> {
    // Never accept a source path from the renderer or disclose a machine grant.
    let relative: Option<String> = db
        .query_row(
            "SELECT a.relative_path FROM revision r
             LEFT JOIN asset_reference a ON a.asset=r.asset AND a.version=r.version
             WHERE r.asset=?1 AND r.version=1 AND r.digest=?2
             AND EXISTS(SELECT 1 FROM revision d
                        WHERE d.version=1 AND d.digest=r.digest AND d.asset<>r.asset)",
            params![asset, digest],
            |row| row.get(0),
        )
        .map_err(|_| "visual_assets_library_changed")?;
    let location = relative.filter(|name| {
        Path::new(name)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    });
    let problem = super::imports::read_original(db, library, asset, 1)
        .err()
        .map(|error| {
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            {
                "reference_source_missing".to_owned()
            } else {
                super::reference_import::public_error(error)
            }
        });
    Ok(json!({"relative": location, "problem": problem}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs;

    #[test]
    fn only_real_first_revision_copies_are_checked_without_repairing_missing_files() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.cache/task-scratch")
            .join(format!("copy-review-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let db = super::super::catalog::open(&root).unwrap();
        let bytes = b"original";
        let digest = format!("{:x}", Sha256::digest(bytes));
        let path = root.join(format!("{digest}.blob"));
        db.execute(
            "INSERT INTO blob VALUES (?1,?2)",
            params![digest, bytes.len()],
        )
        .unwrap();
        db.execute_batch("INSERT INTO asset VALUES (1,'a.png'),(2,'b.png'),(3,'a.png')")
            .unwrap();
        db.execute("INSERT INTO revision VALUES (1,1,?1),(3,2,?1)", [&digest])
            .unwrap();
        assert!(check(&db, &root, 1, &digest).is_err());
        db.execute("INSERT INTO revision VALUES (2,1,?1)", [&digest])
            .unwrap();
        assert!(check(&db, &root, 3, &digest).is_err());
        assert!(check(&db, &root, 1, "stale").is_err());
        assert_eq!(
            check(&db, &root, 1, &digest).unwrap()["problem"],
            "reference_source_missing"
        );
        assert!(!path.exists());
        fs::write(&path, bytes).unwrap();
        assert_eq!(
            check(&db, &root, 2, &digest).unwrap(),
            json!({"relative":null,"problem":null})
        );
        fs::write(&path, b"modified").unwrap();
        assert!(check(&db, &root, 1, &digest).unwrap()["problem"].is_string());
        assert_eq!(fs::read(&path).unwrap(), b"modified");
        drop(db);
        fs::remove_file(path).unwrap();
        fs::remove_file(root.join("catalog.sqlite")).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn checks_linked_copy_even_when_the_library_blob_still_exists() -> super::super::Result<()> {
        use super::super::{reference_grants::Grants, reference_source::Root};
        let profile = tempfile::tempdir()?;
        let library = profile.path().join("visual-assets");
        let external = profile.path().join("external");
        fs::create_dir(&library)?;
        fs::create_dir(&external)?;
        let name = "异名副本.png";
        let file = external.join(name);
        image::RgbImage::from_pixel(2, 2, image::Rgb([40, 100, 150])).save(&file)?;
        let source = Root::approve(&external)?;
        let (bytes, fp) = source.read(Path::new(name), None)?;
        let db = super::super::catalog::open(&library)?;
        let id: String = db.query_row("SELECT id FROM library", [], |row| row.get(0))?;
        let grant = Grants::open(profile.path())?.register(&id, &source)?;
        fs::write(library.join(format!("{}.blob", fp.sha256)), &bytes)?;
        db.execute(
            "INSERT INTO blob VALUES (?1,?2)",
            params![fp.sha256, bytes.len()],
        )?;
        db.execute("INSERT INTO asset VALUES (1,'original.png'),(2,?1)", [name])?;
        db.execute(
            "INSERT INTO revision VALUES (1,1,?1),(2,1,?1)",
            [&fp.sha256],
        )?;
        db.execute(
            "INSERT INTO asset_reference VALUES(2,1,?1,?2,?3)",
            params![grant, name, serde_json::to_string(&fp)?],
        )?;
        let review = || check(&db, &library, 2, &fp.sha256).unwrap();
        assert_eq!(review(), json!({"relative":name,"problem":null}));
        assert_eq!(fs::read(&file)?, bytes);
        fs::rename(&file, external.join("moved.png"))?;
        assert_eq!(review()["problem"], "reference_source_missing");
        assert!(!file.exists());
        assert!(check(&db, &library, 1, &fp.sha256)?["problem"].is_null());
        Ok(())
    }
}
