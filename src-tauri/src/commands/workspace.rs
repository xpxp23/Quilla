use super::FileItem;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// Same file types and exclusions as the search index and watcher. Do not
/// descend into symlinked directories or stat unrelated binary files.
pub(super) fn list_tree(root: &Path) -> Vec<FileItem> {
    const MAX_DEPTH: usize = 8;
    const MAX_ITEMS: usize = 3500;
    fn get_modified_ms(path: &Path) -> u64 {
        fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn build_tree(dir: &Path, depth: usize, count: &mut usize) -> Vec<FileItem> {
        if depth >= MAX_DEPTH || *count >= MAX_ITEMS {
            return Vec::new();
        }

        let mut items = Vec::new();
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                if *count >= MAX_ITEMS {
                    break;
                }
                let path = entry.path();
                let file_name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string();
                if crate::search::ignored_name(&file_name) {
                    continue;
                }
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if !kind.is_dir()
                    && !(kind.is_file() && crate::search::is_indexable_markdown(&path))
                {
                    continue;
                }
                let modified_ms = get_modified_ms(&path);

                if kind.is_dir() {
                    *count += 1;
                    let children = build_tree(&path, depth + 1, count);
                    items.push(FileItem {
                        name: file_name,
                        path: path.to_string_lossy().to_string(),
                        is_dir: true,
                        modified_ms,
                        children: Some(children),
                    });
                } else {
                    *count += 1;
                    items.push(FileItem {
                        name: file_name,
                        path: path.to_string_lossy().to_string(),
                        is_dir: false,
                        modified_ms,
                        children: None,
                    });
                }
            }
        }
        items.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        items
    }

    build_tree(root, 0, &mut 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tree_and_index_agree_on_visible_notes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for folder in [
            "docs",
            ".git",
            "node_modules",
            "Book.assets",
            ".quilla-quarantine",
        ] {
            fs::create_dir(root.join(folder)).unwrap();
            fs::write(root.join(folder).join("示例.MD"), "示例").unwrap();
        }
        fs::write(root.join("一.txt"), "text").unwrap();
        fs::write(root.join("二.png"), "ignored").unwrap();
        let tree = list_tree(root);
        assert_eq!(tree.len(), 2);
        assert_eq!(tree[0].name, "docs");
        assert_eq!(tree[0].children.as_ref().unwrap()[0].name, "示例.MD");
        assert_eq!(
            crate::search::SearchEngine::collect_markdown_files(root).len(),
            2
        );
    }
}
