use super::*;

#[test]
fn landscape_portrait_alpha_order_numbers_and_missing_sources() {
    let load = |id| match id {
        1 => Some(RgbaImage::from_pixel(60, 160, Rgba([255, 0, 0, 255]))),
        2 => Some(RgbaImage::from_pixel(160, 60, Rgba([0, 255, 0, 255]))),
        3 => Some(RgbaImage::from_pixel(10, 10, Rgba([255, 0, 255, 0]))),
        _ => None,
    };
    let bytes = render(&[2, 1, 3], load).unwrap();
    let out = image::load_from_memory(&bytes).unwrap().into_rgba8();
    assert_eq!(out.dimensions(), (768, 288));
    assert_eq!(out.get_pixel(128, 128)[1], 255);
    assert_eq!(out.get_pixel(384, 128)[0], 255);
    assert_eq!(out.get_pixel(640, 128).0, [239, 243, 248, 255]);
    assert_eq!(out.get_pixel(130, 256)[0], 255);
    assert_eq!(out.get_pixel(386, 256)[0], 25);
    assert_ne!(bytes, render(&[1, 2, 3], load).unwrap());
    assert_eq!(
        render(&[1, 4], load).unwrap_err(),
        "contact_sheet_missing_2"
    );
    for invalid in [vec![], vec![1, 1], (1..=17).collect()] {
        assert!(render(&invalid, load).is_err());
    }
}

#[test]
fn publish_requires_current_scope_and_never_replaces_a_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("编号.png");
    assert!(publish(&path, b"cancelled", || false).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    assert!(publish(&dir.path().join("unsafe.txt"), b"bad", || true).is_err());
    let race = dir.path().join("race.png");
    assert!(publish(&race, b"new", || {
        std::fs::write(&race, b"original").unwrap();
        true
    })
    .is_err());
    assert_eq!(std::fs::read(race).unwrap(), b"original");
    publish(&path, b"saved", || true).unwrap();
    assert_eq!(publish(&path, b"other", || true).unwrap_err(), OCCUPIED);
    assert_eq!(std::fs::read(path).unwrap(), b"saved");
}
