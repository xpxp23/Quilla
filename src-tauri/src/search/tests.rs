use super::*;
use std::sync::Barrier;

#[test]
fn full_lines_are_searchable_and_only_previews_are_truncated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("长文.md");
    let text = format!(
        "---\ntags: [项目/羽墨]\n---\n{} preMarkdown 中文输入法 {}\n{}尾行末尾",
        "段落😀".repeat(140),
        "…".repeat(600),
        "\n".repeat(50_000)
    );
    fs::write(&path, text).unwrap();
    let index = WorkspaceIndex::default();
    let find = |query, exact| index.search_workspace_indexed(dir.path(), query, exact);
    for query in [
        "ark",
        "do",
        "w",
        "中文 输入",
        "#项目 ark 中文",
        "段落😀",
        "Markdown",
    ] {
        let hits = find(query, false);
        assert_eq!(hits.len(), 1, "{query}");
        assert_eq!(hits[0].line, 4);
        assert!(hits[0].text.chars().count() <= MAX_LINE_PREVIEW_CHARS + 2);
    }
    assert!(find("ark", false)[0].text.contains("Markdown"));
    assert!(find("markdown", true).is_empty());
    assert!(find("#项目/别处", false).is_empty());
    assert_eq!(find("尾行", false)[0].line, 50_005);
}

#[test]
fn readers_share_snapshots_and_updates_do_not_mutate_old_readers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    fs::write(&path, "#old/tag alpha").unwrap();
    fs::write(dir.path().join("unchanged.md"), "constant").unwrap();
    let index = WorkspaceIndex::default();
    let barrier = Barrier::new(4);
    let snapshots: Vec<_> = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    index.get_or_build_workspace(dir.path())
                })
            })
            .collect();
        threads.into_iter().map(|t| t.join().unwrap()).collect()
    });
    let before = &snapshots[0];
    assert!(snapshots.iter().all(|snap| Arc::ptr_eq(snap, before)));
    index.update_single_file(&path, Some("#new/tag beta"));
    let after = index.get_or_build_workspace(dir.path());
    let unchanged = normalize_path_key(&dir.path().join("unchanged.md").to_string_lossy());
    assert!(Arc::ptr_eq(
        &before.docs[&unchanged],
        &after.docs[&unchanged]
    ));
    assert!(Arc::ptr_eq(
        &before.inverted_tokens["con"],
        &after.inverted_tokens["con"]
    ));
    let old_key = before.inverted_tokens["alp"].iter().next().unwrap();
    let tag_key = before.tag_index["old"].iter().next().unwrap();
    assert!(Arc::ptr_eq(old_key, tag_key));
    assert!(before.tag_index.contains_key("old"));
    assert!(!after.tag_index.contains_key("old"));
    assert!(!after.inverted_tokens.contains_key("alp"));
    assert_eq!(
        index
            .search_workspace_indexed(dir.path(), "#new eta", false)
            .len(),
        1
    );
    index.remove_path(&path);
    let removed = index.get_or_build_workspace(dir.path());
    assert!(removed.tag_index.is_empty());
    assert!(removed.inverted_tokens.values().all(|set| !set.is_empty()));
}

#[test]
fn moved_directories_are_indexed_while_ignored_subtrees_stay_out() {
    let dir = tempfile::tempdir().unwrap();
    let index = WorkspaceIndex::default();
    index.get_or_build_workspace(dir.path());
    let subdir = dir.path().join("笔记");
    let hidden = dir.path().join(".quilla-quarantine");
    for folder in [&subdir, &hidden] {
        fs::create_dir(folder).unwrap();
        fs::write(folder.join("文档.md"), "正文").unwrap();
    }
    index.sync_changed_paths(&[
        subdir.to_string_lossy().into_owned(),
        hidden.join("文档.md").to_string_lossy().into_owned(),
    ]);
    assert_eq!(
        index
            .search_workspace_indexed(dir.path(), "正文", false)
            .len(),
        1
    );
    fs::remove_dir_all(&subdir).unwrap();
    index.sync_changed_paths(&[subdir.to_string_lossy().into_owned()]);
    assert!(index
        .search_workspace_indexed(dir.path(), "正文", false)
        .is_empty());
}

#[test]
fn search_cap_is_deterministic_across_rebuilds() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["z.md", "b.md", "a.md"] {
        fs::write(dir.path().join(name), "命中\n".repeat(300)).unwrap();
    }
    let index = WorkspaceIndex::default();
    for _ in 0..3 {
        index.refresh_workspace_incremental(dir.path());
        let hits = index.search_workspace_indexed(dir.path(), "命", false);
        assert_eq!(hits.len(), 500);
        assert_eq!(hits[0].file_name, "a.md");
        assert_eq!(hits[499].file_name, "b.md");
        assert_eq!(hits[499].line, 200);
    }
}

#[cfg(unix)]
#[test]
fn linux_backslash_and_case_are_part_of_file_identity() {
    assert_ne!(normalize_path_key("Note.md"), normalize_path_key("note.md"));
    assert_ne!(normalize_path_key("a/b.md"), normalize_path_key(r"a\b.md"));
}

#[test]
fn tag_cloud_returns_sorted_counts_without_note_previews() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("a.md"), "#work 仅保留计数\n#note\n#zeta").unwrap();
    fs::write(dir.path().join("b.md"), "#work").unwrap();
    let index = WorkspaceIndex::default();
    let tags = index.scan_workspace_tags(dir.path());
    assert_eq!(
        serde_json::to_value(tags).unwrap(),
        serde_json::json!([
            {"tag": "work", "count": 2}, {"tag": "note", "count": 1}, {"tag": "zeta", "count": 1}
        ])
    );
    assert_eq!(
        index
            .search_workspace_indexed(dir.path(), "#work", false)
            .len(),
        2
    );
}
