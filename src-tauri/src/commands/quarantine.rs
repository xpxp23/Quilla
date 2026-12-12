//! Read-only review first, then recheck just the user's selection. The original
//! relative path is also the on-disk index for old and new quarantine batches.
mod paths;

use super::{
    extract_referenced_image_filenames, resolve_window_workspace, urlencoding_decode, AppState,
};
use base64::prelude::*;
use paths::{is_link, Folder};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const QUARANTINE: &str = ".quilla-quarantine";
const PREVIEW_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAsset {
    relative_path: String,
    batch: Option<String>,
    size: u64,
    // JS numbers cannot represent a nanosecond timestamp exactly.
    modified: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupResult {
    moved: usize,
    skipped: usize,
    failed: usize,
    batch: Option<String>,
}

fn asset_root(
    window: &tauri::Window,
    state: &AppState,
    workspace: Option<String>,
    file: Option<String>,
) -> Result<PathBuf, String> {
    let current = resolve_window_workspace(window, state);
    if current != workspace {
        return Err("工作区已变化，请重新打开图片管理".into());
    }
    let root = current
        .as_deref()
        .map(Path::new)
        .or_else(|| {
            file.as_deref()
                .map(Path::new)
                .filter(|p| p.is_file())
                .and_then(Path::parent)
        })
        .filter(|p| p.is_absolute() && p.is_dir())
        .ok_or_else(|| "请先打开工作区或保存当前文档".to_owned())?;
    fs::canonicalize(root).map_err(|e| format!("无法读取目标目录：{e}"))
}

async fn background<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|e| format!("图片处理任务异常：{e}"))?
}

#[tauri::command]
pub async fn list_image_assets(
    current_file_path: Option<String>,
    workspace_root: Option<String>,
    quarantined: bool,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Vec<ImageAsset>, String> {
    let root = asset_root(&window, &state, workspace_root, current_file_path)?;
    background(move || list(&root, quarantined)).await
}

#[tauri::command]
pub async fn preview_image_asset(
    current_file_path: Option<String>,
    workspace_root: Option<String>,
    asset: ImageAsset,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let root = asset_root(&window, &state, workspace_root, current_file_path)?;
    background(move || preview(&root, &asset)).await
}

#[tauri::command]
pub async fn cleanup_orphan_assets(
    current_file_path: Option<String>,
    workspace_root: Option<String>,
    selected: Vec<ImageAsset>,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<CleanupResult, String> {
    let root = asset_root(&window, &state, workspace_root, current_file_path)?;
    background(move || quarantine(&root, selected)).await
}

#[tauri::command]
pub async fn restore_quarantined_asset(
    current_file_path: Option<String>,
    workspace_root: Option<String>,
    asset: ImageAsset,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let root = asset_root(&window, &state, workspace_root, current_file_path)?;
    background(move || restore(&root, &asset)).await
}

fn excluded(name: &str) -> bool {
    [".git", QUARANTINE, "node_modules", "target"]
        .iter()
        .any(|v| name.eq_ignore_ascii_case(v))
}

fn batch_valid(batch: &str) -> bool {
    batch.strip_prefix("images-").is_some_and(|s| {
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    })
}

fn image_ext(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_asset_path(root: &Path, relative: &str) -> bool {
    // IPC uses '/' on all systems. No native drive prefixes, alternate streams,
    // dot components, NULs or hidden quarantine subtrees are accepted.
    if relative.contains(['\\', ':', '\0'])
        || relative.split('/').any(|s| {
            s.is_empty()
                || s == "."
                || s == ".."
                || excluded(s)
                || (cfg!(windows) && s.ends_with([' ', '.']))
        })
    {
        return false;
    }
    let image = root.join(relative);
    let folder = image
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    (folder == "assets" || folder.ends_with(".assets"))
        && matches!(
            image_ext(&image).as_str(),
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "avif"
        )
}

fn stamp(meta: &fs::Metadata) -> String {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_nanos().to_string())
        .unwrap_or_default()
}

fn list(root: &Path, quarantined: bool) -> Result<Vec<ImageAsset>, String> {
    let base = if quarantined {
        let dir = root.join(QUARANTINE);
        match fs::symlink_metadata(&dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Ok(m) if m.is_dir() && !is_link(&m) => dir,
            _ => return Err("隔离目录不可访问或不是普通目录".into()),
        }
    } else {
        root.to_owned()
    };
    let walker = ignore::WalkBuilder::new(&base)
        .hidden(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            if excluded(&name) || (quarantined && entry.depth() == 1 && !batch_valid(&name)) {
                return false;
            }
            #[cfg(windows)]
            if entry.metadata().is_ok_and(|m| is_link(&m)) {
                return false;
            }
            true
        })
        .build();

    let mut documents = vec![];
    let mut candidates = vec![];
    for item in walker {
        let entry = item.map_err(|e| format!("目录扫描不完整，未移动任何图片：{e}"))?;
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let path = entry.path();
        if !quarantined
            && matches!(
                image_ext(path).as_str(),
                "md" | "markdown"
                    | "mdown"
                    | "mkd"
                    | "txt"
                    | "html"
                    | "htm"
                    | "css"
                    | "json"
                    | "yaml"
                    | "yml"
            )
        {
            documents.push(path.to_owned());
            continue;
        }
        let Some(relative) = path.strip_prefix(&base).ok().and_then(Path::to_str) else {
            continue;
        };
        #[cfg(windows)]
        let relative: &str = &relative.replace('\\', "/");
        let (batch, relative) = if quarantined {
            let Some((batch, relative)) = relative.split_once('/') else {
                continue;
            };
            (Some(batch.to_owned()), relative)
        } else {
            (None, relative)
        };
        if !is_asset_path(root, relative) {
            continue;
        }
        let meta = entry
            .metadata()
            .map_err(|e| format!("无法读取图片信息：{e}"))?;
        if is_link(&meta) || !meta.is_file() {
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy().to_lowercase();
        candidates.push((
            ImageAsset {
                relative_path: relative.to_owned(),
                batch,
                size: meta.len(),
                modified: stamp(&meta),
            },
            name,
        ));
    }
    for path in documents {
        if candidates.is_empty() {
            break;
        }
        let content = fs::read_to_string(&path)
            .map_err(|e| format!("无法读取 {}，未移动任何图片：{e}", path.display()))?;
        let text = urlencoding_decode(&content).to_lowercase();
        let explicit = extract_referenced_image_filenames(&content);
        candidates.retain(|(_, name)| !text.contains(name) && !explicit.contains(name));
    }
    let mut assets: Vec<_> = candidates.into_iter().map(|(item, _)| item).collect();
    assets.sort_unstable_by(|a, b| {
        b.batch
            .cmp(&a.batch)
            .then(a.relative_path.cmp(&b.relative_path))
    });
    Ok(assets)
}

// Both original and archived locations are derived, never supplied as paths by the UI.
fn source(root: &Path, asset: &ImageAsset) -> Result<(Folder, fs::File), String> {
    if !is_asset_path(root, &asset.relative_path) {
        return Err("图片路径无效，请重新扫描".into());
    }
    let original = Path::new(&asset.relative_path);
    let parent = original.parent().unwrap();
    let relative = match asset.batch.as_deref() {
        Some(batch) if batch_valid(batch) => Path::new(QUARANTINE).join(batch).join(parent),
        Some(_) => return Err("隔离批次无效".into()),
        None => parent.to_owned(),
    };
    let dir = Folder::open(root, &relative, false).map_err(|e| format!("图片目录不可用：{e}"))?;
    let file = dir
        .image(original.file_name().unwrap())
        .map_err(|e| format!("无法读取原图，请刷新列表：{e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("无法读取图片信息：{e}"))?;
    if meta.len() != asset.size || stamp(&meta) != asset.modified {
        return Err("图片已变化，请刷新列表后重试".into());
    }
    Ok((dir, file))
}

fn preview(root: &Path, asset: &ImageAsset) -> Result<String, String> {
    let mime = match image_ext(Path::new(&asset.relative_path)).as_str() {
        "jpg" | "jpeg" => "jpeg",
        "png" => "png",
        "gif" => "gif",
        "webp" => "webp",
        _ => return Err("此格式不提供预览，可按路径整理或恢复".into()),
    };
    if asset.size > PREVIEW_LIMIT {
        return Err("图片超过 2 MiB，不加载预览".into());
    }
    let (_, file) = source(root, asset)?;
    let mut data = Vec::new();
    file.take(PREVIEW_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() as u64 > PREVIEW_LIMIT {
        return Err("图片超过 2 MiB，不加载预览".into());
    }
    let raster = match mime {
        "jpeg" => data.starts_with(&[0xff, 0xd8, 0xff]),
        "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        "webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
        _ => false,
    };
    if !raster {
        return Err("图片格式与扩展名不符，无法预览".into());
    }
    Ok(format!(
        "data:image/{mime};base64,{}",
        BASE64_STANDARD.encode(data)
    ))
}

fn move_asset(root: &Path, asset: &ImageAsset, target_batch: Option<&str>) -> Result<(), String> {
    let (dir, _file) = source(root, asset)?;
    let original = Path::new(&asset.relative_path);
    let parent = original.parent().unwrap();
    let relative = match target_batch {
        Some(batch) => Path::new(QUARANTINE).join(batch).join(parent),
        None => parent.to_owned(),
    };
    let dest = Folder::open(root, &relative, true).map_err(|e| format!("无法创建目标目录：{e}"))?;
    dir.move_to(original.file_name().unwrap(), &dest)
        .map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => {
                "原位置已有同名文件，未覆盖。请先移开或重命名该文件，再恢复。".into()
            }
            _ => format!("移动失败，请检查目录和权限：{e}"),
        })
}

fn restore(root: &Path, asset: &ImageAsset) -> Result<(), String> {
    if asset.batch.is_none() {
        return Err("请选择隔离区中的图片".into());
    }
    move_asset(root, asset, None)
}

fn quarantine(root: &Path, selected: Vec<ImageAsset>) -> Result<CleanupResult, String> {
    let selected: HashSet<_> = selected.into_iter().collect();
    if selected.is_empty() {
        return Err("请先选择待隔离的图片".into());
    }
    let batch = format!(
        "images-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let mut result = CleanupResult {
        moved: 0,
        skipped: selected.len(),
        failed: 0,
        batch: None,
    };
    // Re-scan at commit time: a newly unreferenced or changed image must never be
    // included just because it happens to be present when the user confirms.
    for item in list(root, false)? {
        if !selected.contains(&item) {
            continue;
        }
        result.skipped -= 1;
        if move_asset(root, &item, Some(&batch)).is_ok() {
            result.moved += 1;
        } else {
            result.failed += 1;
        }
    }
    if result.moved > 0 {
        result.batch = Some(batch);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, relative: &str, data: &[u8]) -> PathBuf {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, data).unwrap();
        path
    }

    fn archive(root: &Path) -> Vec<ImageAsset> {
        let mut stored = list(root, true).unwrap();
        stored.sort_by_key(|a| a.relative_path.clone());
        stored
    }

    #[test]
    fn preview_is_read_only_and_only_confirmed_candidates_move() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "nested/Note.assets/in use.png", b"keep");
        write(root, "assets/in use.png", b"keep");
        write(root, "assets/unused.png", b"keep");
        write(root, "nested/Note.assets/图片 %20.png", b"restore");
        write(
            root,
            "Readme.md",
            b"![caption](nested/Note.assets/in%20use.png)",
        );
        let assets = list(root, false).unwrap();
        assert_eq!(assets.len(), 2);
        assert!(!root.join(QUARANTINE).exists());
        assert_eq!(assets[1].relative_path, "nested/Note.assets/图片 %20.png");
        let result = quarantine(root, vec![assets[1].clone(), assets[1].clone()]).unwrap();
        assert_eq!((result.moved, result.skipped, result.failed), (1, 0, 0));
        assert!(root.join("assets/unused.png").is_file());
        assert!(root.join("nested/Note.assets/in use.png").is_file());
        let stored = archive(root);
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].batch, result.batch);
        let old = root.join(&stored[0].relative_path);
        assert!(!old.exists());
        restore(root, &stored[0]).unwrap();
        assert_eq!(fs::read(old).unwrap(), b"restore");
        assert!(archive(root).is_empty());
    }

    #[test]
    fn second_scan_skips_new_references_modified_and_unreviewed_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "assets/a.png", b"old");
        write(root, "assets/b.png", b"edited later");
        let review = list(root, false).unwrap();
        write(root, "readme.md", b"![new](assets/a.png)");
        write(root, "assets/b.png", b"changed");
        write(root, "assets/c.png", b"new file");
        let result = quarantine(root, review).unwrap();
        assert_eq!((result.moved, result.skipped, result.failed), (0, 2, 0));
        assert!(!root.join(QUARANTINE).exists());
        assert!(root.join("assets/c.png").is_file());
    }

    #[test]
    fn scan_error_preserves_all_assets() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let image = write(root, "assets/a.png", b"keep");
        let selected = list(root, false).unwrap();
        write(root, "note.md", &[0xff]);
        assert!(quarantine(root, selected).is_err());
        assert_eq!(fs::read(&image).unwrap(), b"keep");
        assert!(!root.join(QUARANTINE).exists());
    }

    #[test]
    fn two_legacy_batches_can_coexist_and_never_replace_a_newer_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let first = write(
            root,
            ".quilla-quarantine/images-A4Bm11/日记/a.assets/照片.jpg",
            b"first",
        );
        let second = write(
            root,
            ".quilla-quarantine/images-B4Bm11/日记/a.assets/照片.jpg",
            b"second",
        );
        let stored = archive(root);
        assert_eq!(stored.len(), 2);
        let entry = stored
            .iter()
            .find(|a| a.batch.as_deref() == Some("images-A4Bm11"))
            .unwrap();
        restore(root, entry).unwrap(); // Recreates nested folders.
        assert!(!first.exists());
        let other = stored
            .iter()
            .find(|a| a.batch.as_deref() == Some("images-B4Bm11"))
            .unwrap();
        assert!(restore(root, other).unwrap_err().contains("未覆盖"));
        assert_eq!(fs::read(second).unwrap(), b"second");
        assert_eq!(fs::read(root.join(&entry.relative_path)).unwrap(), b"first");
        assert_eq!(archive(root).len(), 1);
    }

    #[test]
    fn rejects_bad_batches_paths_and_stale_images() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let src = write(
            root,
            ".quilla-quarantine/images-ok/assets/safe.png",
            b"saved",
        );
        write(root, ".quilla-quarantine/unrelated/assets/a.png", b"keep");
        write(
            root,
            ".quilla-quarantine/images-ok/elsewhere/a.png",
            b"keep",
        );
        write(root, ".quilla-quarantine/images-ok/assets/note.md", b"keep");
        let stored = archive(root);
        assert_eq!(stored.len(), 1);
        for path in [
            "../assets/a.png",
            "assets/../assets/a.png",
            "/assets/a.png",
            "C:/assets/a.png",
            r"assets\bad.png",
            ".git/assets/a.png",
            "assets/a.png:bad.png",
            "assets/a.md",
            ".quilla-quarantine/assets/a.png",
        ] {
            let mut item = stored[0].clone();
            item.relative_path = path.to_owned();
            assert!(!is_asset_path(root, path), "{path}");
            assert!(restore(root, &item).is_err());
        }
        for batch in [
            "",
            "..",
            "images-../../tmp",
            "../images-ok",
            "images-",
            "other",
        ] {
            let mut item = stored[0].clone();
            item.batch = Some(batch.to_owned());
            assert!(restore(root, &item).is_err());
        }
        fs::write(&src, b"edited outside Quilla").unwrap();
        assert!(restore(root, &stored[0]).unwrap_err().contains("已变化"));
        assert!(src.exists());
        assert!(!root.join("assets").exists());
    }

    #[cfg(unix)]
    #[test]
    fn no_links_through_origin_quarantine_batch_or_destination() {
        use std::os::unix::fs::symlink;
        let root_dir = tempfile::tempdir().unwrap();
        let root = root_dir.path();
        let other_dir = tempfile::tempdir().unwrap();
        let other = other_dir.path();
        let source = write(root, "notes/assets/bird.png", b"bird");
        let selected = list(root, false).unwrap();
        symlink(other, root.join(QUARANTINE)).unwrap();
        assert!(list(root, true).is_err());
        assert_eq!(quarantine(root, selected.clone()).unwrap().failed, 1);
        assert!(source.exists());
        fs::remove_file(root.join(QUARANTINE)).unwrap();
        quarantine(root, selected).unwrap();
        let item = archive(root).remove(0);
        let backup = root
            .join(QUARANTINE)
            .join(item.batch.as_deref().unwrap())
            .join(&item.relative_path);
        fs::remove_dir(root.join("notes/assets")).unwrap();
        fs::remove_dir(root.join("notes")).unwrap();
        symlink(other, root.join("notes")).unwrap();
        assert!(restore(root, &item).is_err());
        assert!(!other.join("assets").exists());
        assert!(backup.is_file());
        fs::remove_file(root.join("notes")).unwrap();
        fs::remove_file(&backup).unwrap();
        let target = write(other, "bird.png", b"outside");
        symlink(&target, &backup).unwrap();
        assert!(archive(root).is_empty());
        assert!(restore(root, &item).is_err());
        assert!(preview(root, &item).is_err());
        assert_eq!(fs::read(target).unwrap(), b"outside");
    }

    #[test]
    fn raster_previews_are_bounded_and_ignore_svg_or_wrong_extensions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "assets/a.gif", b"GIF89a");
        write(root, "assets/b.svg", b"<svg/>");
        write(root, "assets/c.png", b"<svg/>");
        let large = write(root, "assets/d.jpg", &[]);
        fs::File::create(large)
            .unwrap()
            .set_len(PREVIEW_LIMIT + 1)
            .unwrap();
        let assets = list(root, false).unwrap();
        assert_eq!(assets.len(), 4);
        assert_eq!(
            preview(root, &assets[0]).unwrap(),
            "data:image/gif;base64,R0lGODlh"
        );
        for item in assets.iter().skip(1) {
            assert!(preview(root, item).is_err());
        }
    }
}
