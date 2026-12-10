use super::*;

fn receive_bookmarks(
    device: &mut Device,
    transfer: Value,
    selection: &[Uuid],
) -> Result<Value, String> {
    let review = device.request(json!({ "kind": "previewReceive", "transfer": transfer }))?;
    approve_bookmarks(device, &review, selection, true)
}

#[test]
fn profile_sync_bookmarks_appends_separate_approved_children_to_the_same_nested_folder() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [outer, inner, first, second, sentinel] = std::array::from_fn(|_| Uuid::new_v4());
    let source = save(
        &mut a,
        vec![
            folder(outer, "外层", None, 0),
            folder(inner, "内层", Some(outer), 1),
        ],
        vec![
            link(first, "先发送", "https://first.invalid/", Some(inner), 3),
            link(second, "后发送", "https://second.invalid/", Some(inner), 2),
        ],
    );
    save(
        &mut b,
        vec![folder(sentinel, "本机文件夹", None, 0)],
        vec![],
    );
    pair(&mut a, &mut b);

    let transfer = send_bookmarks(&mut a, &[first]);
    receive_bookmarks(&mut b, transfer, &[first]).unwrap();
    let mut after_first = library(&mut b);
    // Reorder the existing folder on B. Sender ranks must never reposition it.
    for folder in &mut after_first.folders {
        folder.position = Some(if folder.id == sentinel.to_string() {
            8
        } else if folder.id == outer.to_string() {
            0
        } else {
            1
        });
    }
    let retained = save(&mut b, after_first.folders, after_first.bookmarks);
    b.open();

    let transfer = send_bookmarks(&mut a, &[second]);
    receive_bookmarks(&mut b, transfer.clone(), &[second]).unwrap();
    b.open();
    let current = library(&mut b);
    assert_eq!(current.folders, retained.folders);
    assert_eq!(current.bookmarks[0], retained.bookmarks[0]);
    assert_eq!(current.bookmarks[1].id, second.to_string());
    assert_eq!(current.bookmarks[1].folder_id, Some(inner.to_string()));
    assert!(current.bookmarks[1].position > current.bookmarks[0].position);
    assert_eq!(current.revision, retained.revision + 1);
    assert_eq!(library(&mut a), source);
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
}

#[test]
fn profile_sync_bookmarks_rejects_different_or_standalone_folders_with_the_same_id() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [parent, other, incoming, retained] = std::array::from_fn(|_| Uuid::new_v4());
    let existing = save(
        &mut b,
        vec![folder(parent, "已有文件夹", None, 0)],
        vec![link(
            retained,
            "已有子项",
            "https://retained.invalid/",
            Some(parent),
            1,
        )],
    );
    pair(&mut a, &mut b);

    let child = link(
        incoming,
        "待添加",
        "https://incoming.invalid/",
        Some(parent),
        2,
    );
    save(
        &mut a,
        vec![folder(parent, "不同名称", None, 0)],
        vec![child.clone()],
    );
    let transfer = send_bookmarks(&mut a, &[incoming]);
    assert!(receive_bookmarks(&mut b, transfer, &[incoming]).is_err());
    assert_eq!(library(&mut b), existing);

    save(
        &mut a,
        vec![
            folder(other, "待新增外层", None, 0),
            folder(parent, "已有文件夹", Some(other), 1),
        ],
        vec![child.clone()],
    );
    let transfer = send_bookmarks(&mut a, &[incoming]);
    assert!(receive_bookmarks(&mut b, transfer, &[incoming]).is_err());
    assert_eq!(library(&mut b), existing);

    save(
        &mut a,
        vec![folder(parent, "已有文件夹", None, 0)],
        vec![child],
    );
    let transfer = send_bookmarks(&mut a, &[parent]);
    assert!(receive_bookmarks(&mut b, transfer, &[parent]).is_err());
    assert_eq!(library(&mut b), existing);

    let non_folder = save(
        &mut b,
        vec![],
        vec![link(parent, "不同种类", "https://old.invalid/", None, 0)],
    );
    let transfer = send_bookmarks(&mut a, &[incoming]);
    assert!(receive_bookmarks(&mut b, transfer, &[incoming]).is_err());
    assert_eq!(library(&mut b), non_folder);
}
