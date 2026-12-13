use super::{
    get_file_modified_ms, is_indexable_markdown, normalize_path_key, SearchEngine, WorkspaceCache,
    WorkspaceIndex, BLACKLIST,
};
use rayon::prelude::*;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Readers keep a consistent snapshot even while a refresh parses files. Only
/// writers for the same root serialize. Never hold the registry lock over I/O.
#[derive(Default)]
pub(super) struct WorkspaceSlot {
    writer: Mutex<()>,
    snapshot: Mutex<Option<Arc<WorkspaceCache>>>,
}

impl WorkspaceSlot {
    fn current(&self) -> Option<Arc<WorkspaceCache>> {
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn edit(&self, change: impl FnOnce(&mut WorkspaceCache)) {
        let mut current = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cache) = current.as_mut() {
            change(Arc::make_mut(cache));
        }
    }
}

pub(crate) fn ignored_name(name: &str) -> bool {
    name.starts_with('.')
        || name.eq_ignore_ascii_case("assets")
        || name.to_ascii_lowercase().ends_with(".assets")
        || BLACKLIST
            .iter()
            .any(|&item| name.eq_ignore_ascii_case(item))
}

fn relative_path<'a>(key: &'a str, root: &str) -> Option<&'a str> {
    key.strip_prefix(root)?.strip_prefix('/')
}

impl WorkspaceIndex {
    fn slot(&self, root: &Path) -> Arc<WorkspaceSlot> {
        let key = normalize_path_key(&root.to_string_lossy());
        self.caches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(key)
            .or_default()
            .clone()
    }

    fn build_snapshot(root: &Path, slot: &WorkspaceSlot, refresh: bool) -> Arc<WorkspaceCache> {
        let _writer = slot.writer.lock().unwrap_or_else(|e| e.into_inner());
        let old = slot.current();
        if !refresh {
            if let Some(snapshot) = old {
                return snapshot;
            }
        }
        let docs = SearchEngine::collect_markdown_files(root)
            .into_par_iter()
            .filter_map(|path| {
                let key = normalize_path_key(&path.to_string_lossy());
                if let Some(prev) = old.as_ref().and_then(|c| c.docs.get(&key)) {
                    if prev.modified_ms > 0 && prev.modified_ms == get_file_modified_ms(&path) {
                        return Some((key, Arc::clone(prev)));
                    }
                }
                Self::parse_doc_entry(&path, None).map(|doc| (key, Arc::new(doc)))
            })
            .collect::<HashMap<_, _>>();
        let mut cache = WorkspaceCache {
            root: root.to_string_lossy().into_owned(),
            docs,
            ..Default::default()
        };
        cache.rebuild_inverted_indices();
        let snapshot = Arc::new(cache);
        *slot.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&snapshot));
        snapshot
    }

    pub fn get_or_build_workspace(&self, root: &Path) -> Arc<WorkspaceCache> {
        let slot = self.slot(root);
        slot.current()
            .unwrap_or_else(|| Self::build_snapshot(root, &slot, false))
    }

    pub fn refresh_workspace_incremental(&self, root: &Path) -> Arc<WorkspaceCache> {
        Self::build_snapshot(root, &self.slot(root), true)
    }

    fn matching_slots(&self, key: &str) -> Vec<Arc<WorkspaceSlot>> {
        self.caches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(root, _)| {
                relative_path(key, root).is_some_and(|relative| {
                    let mut parts = relative.split('/');
                    parts.clone().count() <= 8 && !parts.any(ignored_name)
                })
            })
            .map(|(_, slot)| Arc::clone(slot))
            .collect()
    }

    pub fn update_single_file(&self, path: &Path, content: Option<&str>) {
        if !is_indexable_markdown(path) {
            return;
        }
        let key = normalize_path_key(&path.to_string_lossy());
        for slot in self.matching_slots(&key) {
            let _writer = slot.writer.lock().unwrap_or_else(|e| e.into_inner());
            let Some(doc) = Self::parse_doc_entry(path, content) else {
                // A transient read failure during an editor's atomic replace
                // does not imply that the previous index entry was deleted.
                continue;
            };
            slot.edit(|cache| {
                cache.remove_document(&key);
                cache.insert_document(key.clone(), Arc::new(doc));
            });
        }
    }

    pub fn remove_path(&self, path: &Path) {
        let target = normalize_path_key(&path.to_string_lossy());
        let slots: Vec<_> = self
            .caches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(root, _)| {
                root.as_str() == target
                    || relative_path(&target, root).is_some()
                    || relative_path(root, &target).is_some()
            })
            .map(|(_, slot)| Arc::clone(slot))
            .collect();
        for slot in slots {
            let _writer = slot.writer.lock().unwrap_or_else(|e| e.into_inner());
            slot.edit(|cache| {
                if cache.docs.contains_key(&target) {
                    cache.remove_document(&target);
                    return;
                }
                let removed: Vec<_> = cache
                    .docs
                    .keys()
                    .filter(|key| relative_path(key, &target).is_some())
                    .cloned()
                    .collect();
                for key in removed {
                    cache.remove_document(&key);
                }
            });
        }
    }

    pub fn handle_rename(&self, old_path: &Path, new_path: &Path) {
        self.remove_path(old_path);
        self.sync_path(new_path);
    }

    fn sync_path(&self, path: &Path) {
        if path.is_symlink() {
            self.remove_path(path);
        } else if path.is_dir() {
            for child in SearchEngine::collect_markdown_files(path) {
                self.update_single_file(&child, None);
            }
        } else if path.is_file() {
            self.update_single_file(path, None);
        } else if matches!(path.try_exists(), Ok(false)) {
            self.remove_path(path);
        }
    }

    pub fn sync_changed_paths(&self, paths: &[String]) {
        for raw in paths {
            self.sync_path(Path::new(raw));
        }
    }
}
