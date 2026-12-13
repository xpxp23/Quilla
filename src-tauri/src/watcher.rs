use crate::search::WorkspaceIndex;
use crate::Emitter;
use notify::event::ModifyKind;
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
pub struct FsChangePayload {
    pub paths: Vec<String>,
    pub kind: String,
    pub window_label: String,
    pub root: String,
    pub tree_changed: bool,
}

pub struct ThemeWatcher;

impl ThemeWatcher {
    /// 启动主题热重载监听器线程
    pub fn start_theme_watcher<P: AsRef<Path> + Send + 'static>(
        theme_dir: P,
        app_handle: AppHandle,
    ) {
        std::thread::spawn(move || {
            let (tx, rx) = channel();

            let watcher: Result<RecommendedWatcher, _> =
                RecommendedWatcher::new(tx, Config::default());

            if let Ok(mut watcher) = watcher {
                let _ = watcher.watch(theme_dir.as_ref(), RecursiveMode::Recursive);

                while let Ok(res) = rx.recv() {
                    if let Ok(event) = res {
                        let is_css_event = event.paths.iter().any(|p| {
                            p.extension()
                                .map_or(false, |ext| ext.eq_ignore_ascii_case("css"))
                        });
                        if is_css_event {
                            let _ = app_handle.emit("theme-updated", ());
                        }
                    }
                }
            }
        });
    }
}

const QUIET: Duration = Duration::from_millis(180);
const MAX_LATENCY: Duration = Duration::from_millis(900);

struct WindowWatcherEntry {
    root: PathBuf,
    active: Arc<AtomicBool>,
    _watcher: RecommendedWatcher,
}

impl Drop for WindowWatcherEntry {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

#[derive(Default)]
struct Changes {
    paths: HashSet<String>,
    tree_changed: bool,
    first: Option<Instant>,
    last: Option<Instant>,
}

impl Changes {
    fn push(&mut self, root: &Path, event: notify::Event, now: Instant) {
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let structure = !matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
        );
        for path in event.paths {
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            if relative.as_os_str().is_empty()
                || relative
                    .components()
                    .any(|p| crate::search::ignored_name(&p.as_os_str().to_string_lossy()))
            {
                continue;
            }
            let name = relative
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            if name.ends_with(".tmp") || name.ends_with(".bak") || name.ends_with(".draft.json") {
                continue;
            }
            // Parent directory mtime updates never require recursively
            // re-indexing the entire subtree.
            if !structure && !crate::search::is_indexable_markdown(&path) {
                continue;
            }
            self.paths.insert(path.to_string_lossy().into_owned());
            self.tree_changed |= structure;
            self.first.get_or_insert(now);
            self.last = Some(now);
        }
    }

    fn remaining(&self, now: Instant) -> Option<Duration> {
        let deadline = (self.first? + MAX_LATENCY).min(self.last? + QUIET);
        Some(deadline.saturating_duration_since(now))
    }
}

/// Each subscribed window receives its own changes. A save in one window
/// must not hide a concurrent edit, even if it targets the very same file.
#[derive(Default)]
pub struct WorkspaceWatcher {
    watchers: Mutex<HashMap<String, WindowWatcherEntry>>,
}

impl WorkspaceWatcher {
    pub fn unwatch_window(&self, window_label: &str) {
        if let Ok(mut map) = self.watchers.lock() {
            map.remove(window_label);
        }
    }

    pub fn watch_directory(
        &self,
        window_label: &str,
        root_path: &str,
        app_handle: AppHandle,
        workspace_index: WorkspaceIndex,
    ) -> Result<(), String> {
        let root = PathBuf::from(root_path);
        let mut map = self.watchers.lock().map_err(|e| e.to_string())?;
        if map
            .get(window_label)
            .is_some_and(|existing| existing.root == root)
        {
            return Ok(());
        }
        map.remove(window_label);
        let (tx, rx) = channel();
        let mut watcher =
            RecommendedWatcher::new(tx, Config::default()).map_err(|err| err.to_string())?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|err| err.to_string())?;
        let active = Arc::new(AtomicBool::new(true));
        let label = window_label.to_owned();
        map.insert(
            label.clone(),
            WindowWatcherEntry {
                root: root.clone(),
                active: Arc::clone(&active),
                _watcher: watcher,
            },
        );
        drop(map);
        std::thread::spawn(move || {
            let mut changes = Changes::default();
            while active.load(Ordering::Acquire) {
                // Access events and continuous writes cannot restart the deadline.
                let event = match changes.remaining(Instant::now()) {
                    None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                    Some(wait) if wait.is_zero() => Err(RecvTimeoutError::Timeout),
                    Some(wait) => rx.recv_timeout(wait),
                };
                match event {
                    Ok(Ok(event)) => changes.push(&root, event, Instant::now()),
                    Ok(Err(err)) => eprintln!("工作区监听异常: {err}"),
                    Err(RecvTimeoutError::Disconnected) => break,
                    Err(RecvTimeoutError::Timeout) => {
                        let batch = std::mem::take(&mut changes);
                        let paths: Vec<_> = batch.paths.into_iter().collect();
                        workspace_index.sync_changed_paths(&paths);
                        if !active.load(Ordering::Acquire) {
                            break;
                        }
                        let _ = app_handle.emit_to(
                            &label,
                            "workspace-fs-changed",
                            FsChangePayload {
                                paths,
                                kind: if batch.tree_changed {
                                    "structure"
                                } else {
                                    "modify"
                                }
                                .into(),
                                tree_changed: batch.tree_changed,
                                window_label: label.clone(),
                                root: root.to_string_lossy().into_owned(),
                            },
                        );
                    }
                }
            }
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, DataChange, RenameMode};

    #[test]
    fn batch_excludes_noise_but_keeps_both_files_and_renames() {
        let root = Path::new("notes");
        let now = Instant::now();
        let mut changes = Changes::default();
        let write = EventKind::Modify(ModifyKind::Data(DataChange::Content));
        for file in [
            "a.md",
            "a.md",
            "B.md",
            ".hidden/x.md",
            "node_modules/y.md",
            "x.tmp",
        ] {
            changes.push(
                root,
                notify::Event::new(write).add_path(root.join(file)),
                now,
            );
        }
        changes.push(
            root,
            notify::Event::new(write).add_path(PathBuf::from("other/foreign.md")),
            now,
        );
        assert_eq!(changes.paths.len(), 2);
        assert!(!changes.tree_changed);
        let rename = notify::Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(root.join(".quilla-temp.tmp"))
            .add_path(root.join("新.md"));
        changes.push(root, rename, now);
        assert_eq!(changes.paths.len(), 3);
        assert!(changes.tree_changed);
    }

    #[test]
    fn continuous_writes_and_access_events_cannot_starve_the_batch() {
        let root = Path::new("notes");
        let now = Instant::now();
        let mut changes = Changes::default();
        let event =
            notify::Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join("a.md"));
        changes.push(root, event.clone(), now);
        changes.push(
            root,
            notify::Event::new(EventKind::Access(AccessKind::Read)).add_path(root.join("b.md")),
            now + Duration::from_millis(160),
        );
        assert_eq!(changes.remaining(now + QUIET), Some(Duration::ZERO));
        for i in 1..=9 {
            changes.push(root, event.clone(), now + Duration::from_millis(i * 100));
        }
        assert_eq!(changes.remaining(now + MAX_LATENCY), Some(Duration::ZERO));
    }
}
