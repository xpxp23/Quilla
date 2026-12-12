import { MapMode } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { getViewDocumentPath } from "./live-preview";
import { getPreferences } from "../../components/preferences";
import { showToast } from "../../components/save-dialog";

export interface DragDropCallbacks {
  onOpenFile?: (filePath: string) => void;
  onOpenWorkspace?: (dirPath: string) => void;
}

/**
 * 将 Linux / 银河麒麟 Peony 文件管理器拖拽产生的 `file://` URI 解码为本地物理路径
 */
export function parseDroppedFileUri(rawUri: string): string | null {
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^file:\/\//i.test(trimmed)) {
    let rest = trimmed.slice("file://".length).replace(/^localhost\//i, "/");
    if (!rest.startsWith("/") && !/^[a-zA-Z]:[\\/]/.test(rest)) {
      rest = "//" + rest; // file://server/share
    }
    try {
      rest = decodeURIComponent(rest);
    } catch {
      // 文件名可能包含未转义的百分号。
    }
    return rest.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  }
  return null;
}

/**
 * 将本地图片或 Base64 图像一键上传至当前配置的图床 (PicGo / GitHub / 自定义 Webhook)
 */
export async function uploadImageAssetToBed(options: {
  localPath?: string;
  base64Data?: string;
  filename: string;
}): Promise<string> {
  const prefs = getPreferences();
  const cfg = prefs.imageBedConfig;
  if (!cfg || cfg.provider === "none") {
    throw new Error("请先在「偏好设置 -> 图片资产与图床服务」中配置图床通道 (PicGo / GitHub / 自定义)");
  }

  return await invoke<string>("upload_image_to_bed", {
    localPath: options.localPath || null,
    base64Data: options.base64Data || null,
    filename: options.filename,
    config: {
      provider: cfg.provider,
      picgoUrl: cfg.picgoUrl || "http://127.0.0.1:36677/upload",
      githubRepo: cfg.githubRepo || "",
      githubBranch: cfg.githubBranch || "main",
      githubToken: cfg.githubToken || "",
      githubPathPrefix: cfg.githubPathPrefix || "assets",
      githubCustomDomain: cfg.githubCustomDomain || "",
      customUploadUrl: cfg.customUploadUrl || "",
      customAuthHeader: cfg.customAuthHeader || "",
    },
  });
}

interface AttachmentTarget {
  from: number;
  to: number;
}

/** 延迟完成的图片读写仍属于最初的文档；同文档的其他编辑只映射插入点。 */
export const attachmentTargetsPlugin = ViewPlugin.fromClass(
  class {
    readonly targets = new Set<AttachmentTarget>();

    update(update: ViewUpdate) {
      if (!update.docChanged || !this.targets.size) return;
      const changes = update.changes;
      for (const target of this.targets) {
        const { from, to } = target;
        // 原选区已被用户修改时，不能用图片替换新输入的文字。
        if (from !== to && changes.touchesRange(from, to)) {
          this.targets.delete(target);
          continue;
        }
        const mapped = changes.mapPos(from, -1, MapMode.TrackDel);
        if (mapped === null) {
          this.targets.delete(target);
          continue;
        }
        target.from = mapped;
        target.to = from === to ? mapped : changes.mapPos(to, -1);
      }
    }

    destroy() {
      this.targets.clear();
    }
  }
);

function trackAttachment(view: EditorView, from: number, to = from) {
  const targets = view.plugin(attachmentTargetsPlugin)!.targets;
  const range = { from, to };
  const docPath = getViewDocumentPath(view);
  const initialSelection = view.state.selection.main;
  targets.add(range);
  const release = () => targets.delete(range);
  return {
    docPath,
    release,
    insert(text: string) {
      if (!release() || !view.dom.isConnected || getViewDocumentPath(view) !== docPath) {
        showToast("目标文档或选区已更改，未自动插入附件", "info");
        return;
      }
      const current = view.state.selection.main;
      const moveCursor = current.eq(initialSelection);
      view.dispatch({
        changes: { ...range, insert: text },
        selection: moveCursor ? { anchor: range.from + text.length } : undefined,
        userEvent: "input.paste",
      });
    },
  };
}

// Tauri v1 将一次拖入广播到整个窗口，不是每个分屏各一次。只注册一个窗口监听。
// WeakMap 不持有已销毁的编辑器；无坐标时依次选择悬停、聚焦、首个可见视图。
const nativeDropTargets = new WeakMap<HTMLElement, (paths: string[]) => void>();
let listeningForDrops = false;
const recentDroppedPaths = new Map<string, number>();

function ensureNativeDropListener() {
  if (listeningForDrops || !("__TAURI__" in window || "__TAURI_IPC__" in window || "__TAURI_INTERNALS__" in window)) return;
  listeningForDrops = true;
  void import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "over") return;
      const panes = Array.from(document.querySelectorAll<HTMLElement>(".cm-editor")).filter(
        (pane) => nativeDropTargets.has(pane) && pane.getClientRects().length
      );
      const target = panes.find((pane) => pane.classList.contains("drag-hover")) ||
        panes.find((pane) => pane.contains(document.activeElement)) || panes[0];
      panes.forEach((pane) => pane.classList.remove("drag-hover"));
      if (payload.type === "drop" && target && payload.paths?.length) {
        nativeDropTargets.get(target)?.(payload.paths);
      }
    }))
    .catch(() => {
      listeningForDrops = false; // 保留 DOM 拖入兜底
    });
}

/**
 * 注册剪贴板图片粘贴与外部文件拖入管道（支持 ./assets、./${filename}.assets、同级目录与自定义目录策略，
 * 支持粘贴/拖入时自动上传至 PicGo / GitHub / 自定义图床，并通过 Rust check_is_directory 精准区分文件夹与附件）
 */
export function setupImageAndDropHandlers(
  view: EditorView,
  callbacks?: DragDropCallbacks
) {
  const dom = view.dom;
  const resolveDrop = async (filePath: string, docPath: string | null): Promise<string | undefined> => {
    const now = Date.now();
    const prev = recentDroppedPaths.get(filePath);
    if (prev !== undefined && now - prev < 250) return;
    recentDroppedPaths.set(filePath, now);
    if (recentDroppedPaths.size > 32) recentDroppedPaths.clear();

    const lowerName = filePath.toLowerCase();
    const fileName = filePath.split(/[\\/]/).pop() || "file";

    if (
      lowerName.endsWith(".png") ||
      lowerName.endsWith(".jpg") ||
      lowerName.endsWith(".jpeg") ||
      lowerName.endsWith(".gif") ||
      lowerName.endsWith(".svg") ||
      lowerName.endsWith(".webp") ||
      lowerName.endsWith(".bmp") ||
      lowerName.endsWith(".avif")
    ) {
      const prefs = getPreferences();

      // 若开启了自动上传图床，优先尝试上传图床并直接插入远端 URL
      if (prefs.autoUploadImageToBed && prefs.imageBedConfig?.provider !== "none") {
        try {
          showToast(`正在上传图片至 ${prefs.imageBedConfig.provider.toUpperCase()} 图床...`, "info");
          const remoteUrl = await uploadImageAssetToBed({
            localPath: filePath,
            filename: fileName,
          });
          return `![${fileName}](${remoteUrl})\n`;
        } catch (uploadErr) {
          showToast(`图床上传失败，已自动降级存为本地相对路径 (${uploadErr})`, "info");
        }
      }

      try {
        const relPath: string = await invoke("copy_image_to_assets", {
          docPath,
          sourcePath: filePath,
          folderMode: prefs.imageFolderMode,
          customFolder: prefs.customImageFolder || null,
          namingMode: prefs.imageNamingMode || "original",
        });
        return `![${fileName}](${relPath})\n`;
      } catch (err) {
        console.error("复制拖入图片失败:", err);
        showToast("复制图片失败，请检查目标目录权限", "info");
      }
      return;
    }

    if (
      lowerName.endsWith(".md") ||
      lowerName.endsWith(".markdown") ||
      lowerName.endsWith(".mdown") ||
      lowerName.endsWith(".txt")
    ) {
      if (callbacks?.onOpenFile) {
        callbacks.onOpenFile(filePath);
      }
      return;
    }

    // 校验是否为真实文件夹：仅文件夹才切换工作区，其他类型文件作为 Markdown 链接插入
    const isDir = await invoke<boolean>("check_is_directory", { path: filePath }).catch(
      () => false
    );
    if (isDir) {
      if (callbacks?.onOpenWorkspace) {
        callbacks.onOpenWorkspace(filePath);
      }
    } else {
      const normalizedHref = filePath.replace(/\\/g, "/");
      return `[${fileName}](${normalizedHref})`;
    }
    return;
  };

  const handleDroppedPaths = async (paths: string[], pos: number) => {
    const target = trackAttachment(view, pos);
    try {
      const pieces = await Promise.all(paths.map((path) => resolveDrop(path, target.docPath)));
      const text = pieces.filter(Boolean).join("");
      if (text) target.insert(text);
    } finally {
      target.release();
    }
  };

  // 1. 拦截剪贴板图片粘贴 (Ctrl+V)
  dom.addEventListener("paste", (e: ClipboardEvent) => {
    if ((e.target as Element | null)?.closest(".tbl-cell-editor, input, textarea, .in-place-edit")) return;
    const items = e.clipboardData?.items;
    if (!items) return;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (!file) continue;
        e.preventDefault();
        e.stopImmediatePropagation();

        const { from, to } = view.state.selection.main;
        const target = trackAttachment(view, from, to);
        const docPath = target.docPath;
        const reader = new FileReader();
        reader.onerror = reader.onabort = () => {
          target.release();
          showToast("读取剪贴板图片失败", "info");
        };
        reader.onload = async () => {
          const base64Data = reader.result as string;
          const ext = item.type.split("/")[1] || "png";
          const filename = `image-${Date.now()}.${ext}`;
          const prefs = getPreferences();

          try {
            const relPath: string = await invoke("save_image_asset", {
              docPath,
              filename,
              base64Data,
              folderMode: prefs.imageFolderMode,
              customFolder: prefs.customImageFolder || null,
              namingMode: prefs.imageNamingMode || "timestamp",
            });

            let finalUrl = relPath;
            if (prefs.autoUploadImageToBed && prefs.imageBedConfig?.provider !== "none") {
              try {
                showToast(`正在上传粘贴图片至 ${prefs.imageBedConfig.provider.toUpperCase()} 图床...`, "info");
                let resolvedLocalPath: string | undefined;
                if (docPath && !relPath.startsWith("http")) {
                  const parentDir = docPath.replace(/[\\/][^\\/]+$/, "");
                  resolvedLocalPath = `${parentDir}/${relPath.replace(/^\.\//, "")}`;
                }
                finalUrl = await uploadImageAssetToBed({
                  localPath: resolvedLocalPath,
                  base64Data,
                  filename,
                });
                showToast("粘贴图片已自动上传图床", "success");
              } catch (uploadErr) {
                showToast(`图床上传失败，已保留本地相对路径 (${uploadErr})`, "info");
              }
            }

            const insertText = `![${filename}](${finalUrl})\n`;
            target.insert(insertText);
          } catch (err) {
            console.error("保存粘贴图片失败:", err);
            showToast("粘贴图片失败，请检查目标目录权限", "info");
          } finally {
            target.release();
          }
        };
        reader.readAsDataURL(file);
        return;
      }
    }
  }, true);

  // 2. Tauri 原生拖入只交给一个可见编辑器。
  nativeDropTargets.set(dom, (paths) => {
    void handleDroppedPaths(paths, view.state.selection.main.head);
  });
  ensureNativeDropListener();

  // 3. 浏览器原生外部文件 drag/drop 事件兜底 (兼容银河麒麟 Peony / Linux XDG text/uri-list)
  dom.addEventListener("dragover", (e: DragEvent) => {
    const types = e.dataTransfer?.types;
    if (
      !types ||
      (!Array.from(types).includes("Files") && !Array.from(types).includes("text/uri-list"))
    ) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    dom.classList.add("drag-hover");
  });

  dom.addEventListener("dragleave", (e: DragEvent) => {
    if (!dom.contains(e.relatedTarget as Node | null)) {
      dom.classList.remove("drag-hover");
    }
  });

  dom.addEventListener("drop", (e: DragEvent) => {
    const files = e.dataTransfer?.files;
    const uriList = e.dataTransfer?.getData("text/uri-list") || "";
    if ((!files || files.length === 0) && !uriList.includes("file://")) return;

    e.preventDefault();
    e.stopPropagation();
    dom.classList.remove("drag-hover");

    const dropPos =
      view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;

    const paths: string[] = [];
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const localPath = (file as any).path || "";
        if (localPath) {
          paths.push(localPath);
        }
      }
    }

    // 银河麒麟 Peony / Linux WebKitGTK 下 File.path 可能为空，从 text/uri-list 提取本地路径
    if (!paths.length && uriList) {
      for (const rawLine of uriList.split(/\r?\n/)) {
        const parsed = parseDroppedFileUri(rawLine);
        if (parsed) {
          paths.push(parsed);
        }
      }
    }
    if (paths.length) void handleDroppedPaths(paths, dropPos);
  }, true);
}
