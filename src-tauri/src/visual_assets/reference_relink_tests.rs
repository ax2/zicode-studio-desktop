use super::*;
use std::fs;

#[test]
fn repair_rechecks_choices_and_keeps_unselected_versions_and_tags() -> Result<()> {
    let folder = std::env::temp_dir().join(format!("studio-relink-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&folder)?;
    let owner = Owner {
        window: "window".into(),
        workspace: "workspace".into(),
        route: "assets".into(),
    };
    let mut db = Connection::open_in_memory()?;
    db.execute_batch(
        "CREATE TABLE revision(asset, version, digest);
        CREATE TABLE asset_reference(asset, version, root_id, relative_path, fingerprint);
        CREATE TABLE archived_reference(asset,version);
        CREATE TABLE asset_tag(asset,tag);
        INSERT INTO asset_tag VALUES(1,'标签');
        INSERT INTO revision VALUES(1,2,'later');",
    )?;
    let root = Root::approve(&folder)?;
    let write_image = |name: &str, color: u8| {
        image::RgbImage::from_pixel(2, 2, image::Rgb([color, 144, 215])).save(folder.join(name))
    };
    for (index, name) in ["one.png", "two.png", "three.png", "four.png"]
        .iter()
        .enumerate()
    {
        write_image(name, index as u8)?;
        let (_, fp) = root.read(Path::new(name), None)?;
        db.execute(
            "INSERT INTO revision VALUES(?1,1,?2)",
            params![index + 1, fp.sha256],
        )?;
        db.execute(
            "INSERT INTO asset_reference VALUES(?1,1,'old',?2,?3)",
            params![index + 1, name, serde_json::to_string(&fp)?],
        )?;
        fs::remove_file(folder.join(name))?;
    }
    for (name, byte) in [
        ("新位置.png", 0),
        ("copy.png", 0),
        ("two.png", 9),
        ("renamed.png", 3),
    ] {
        write_image(name, byte)?;
    }
    let tx = db.transaction()?;
    let run = |action, selection| {
        handle(
            &tx,
            &folder,
            owner.clone(),
            "library".into(),
            action,
            selection,
            || true,
        )
    };
    let prepare = || -> Result<String> {
        let value = run(
            Action::Preview {
                assets: vec![1, 2, 3, 4],
            },
            Some(Selection {
                root: Root::approve(&folder)?,
                files: [
                    "新位置.png",
                    "copy.png",
                    "two.png",
                    "renamed.png",
                    "missing.png",
                ]
                .iter()
                .map(PathBuf::from)
                .collect(),
            }),
        )?;
        assert_eq!(value["rows"][0]["matches"], json!([0, 1]));
        assert_eq!(value["rows"][1]["conflict"], true);
        assert_eq!(value["rows"][2]["matches"], json!([]));
        assert_eq!(value["unavailable"], 1);
        assert!(!value.to_string().contains("studio-relink-"));
        Ok(value["token"].as_str().unwrap().to_string())
    };
    let submit = |token| {
        run(
            Action::Apply {
                token,
                choices: vec![Choice { asset: 1, file: 1 }, Choice { asset: 4, file: 3 }],
            },
            None,
        )
    };
    let token = prepare()?;
    run(
        Action::Cancel {
            token: token.clone(),
        },
        None,
    )?;
    assert!(submit(token).is_err());
    assert!(run(
        Action::Apply {
            token: prepare()?,
            choices: vec![Choice { asset: 2, file: 2 }]
        },
        None
    )
    .is_err());
    let token = prepare()?;
    fs::rename(folder.join("renamed.png"), folder.join("moved.png"))?;
    assert!(submit(token).is_err());
    assert_eq!(record(&tx, 1)?.root, "old");
    assert!(!folder.join("visual-assets-authorizations.sqlite").exists());
    fs::rename(folder.join("moved.png"), folder.join("renamed.png"))?;
    let token = prepare()?;
    write_image("copy.png", 9)?;
    assert!(submit(token).is_err());
    write_image("copy.png", 0)?;
    let token = prepare()?;
    tx.execute(
        "UPDATE asset_reference SET root_id='moved' WHERE asset=4",
        [],
    )?;
    assert!(submit(token).is_err());
    assert_eq!(record(&tx, 1)?.root, "old");
    let token = prepare()?;
    assert_eq!(submit(token.clone())?["updated"], 2);
    assert!(submit(token).is_err());
    tx.commit()?;
    let saved = record(&db, 1)?;
    assert_eq!(saved.relative, "copy.png");
    assert_eq!(record(&db, 4)?.relative, "renamed.png");
    assert_eq!(record(&db, 2)?.root, "old");
    assert_eq!(record(&db, 3)?.root, "old");
    assert_eq!(
        Grants::load(&folder, "library", &saved.root)?
            .read(Path::new(&saved.relative), None)?
            .0,
        fs::read(folder.join("新位置.png"))?
    );
    assert!(db
        .prepare("SELECT 1 FROM asset_tag WHERE asset=1 AND tag='标签'")?
        .exists([])?);
    assert!(db
        .prepare("SELECT 1 FROM revision WHERE asset=1 AND version=2 AND digest='later'")?
        .exists([])?);
    fs::remove_dir_all(folder)?;
    Ok(())
}
