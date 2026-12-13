import { invoke } from "@tauri-apps/api/core";
import { activateDialog } from "./dialog-focus";
import { showAssetCleanupConfirmDialog, showToast } from "./save-dialog";
import "./image-quarantine.css";

export interface AssetCleanupContext {
  workspaceRoot: string | null;
  filePath: string | null;
  hasDirtyTabs: boolean;
}

interface ImageAsset {
  relativePath: string;
  size: number;
  modified: string;
  batch: string | null;
}

interface CleanupResult {
  moved: number;
  skipped: number;
  failed: number;
  batch: string | null;
}

const PAGE_SIZE = 40;

function directoryOf(ctx: AssetCleanupContext): string {
  if (ctx.workspaceRoot) return ctx.workspaceRoot;
  const path = ctx.filePath || "";
  const last = /windows/i.test(navigator.userAgent)
    ? Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) : path.lastIndexOf("/");
  return path.slice(0, last + 1);
}

function canPreview(item: ImageAsset) {
  return /\.(jpe?g|png|gif|webp)$/i.test(item.relativePath) && item.size <= 2 * 1024 * 1024;
}

function descriptionOf(asset: ImageAsset) {
  const size = asset.size < 1024 ? asset.size + " B"
    : asset.size < 1048576 ? Math.ceil(asset.size / 1024) + " KiB"
    : (asset.size / 1048576).toFixed(1) + " MiB";
  const label = canPreview(asset) ? size : size + " · 不提供预览";
  if (!asset.batch) return label;
  // Legacy batches have random suffixes. Only timestamp batches have a known date.
  const id = asset.batch.slice("images-".length);
  const batch = /^\d{19}$/.test(id)
    ? new Date(Number(id.slice(0, 13))).toLocaleString("zh-CN", { hour12: false }) : "批次 " + id;
  return label + " · " + batch;
}

function action(text: string, onClick: () => void, secondary = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pref-action-btn" + (secondary ? " secondary" : "");
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

/** A fresh dialog per review: stale IPC replies cannot update a reopened review. */
export function openImageManager(
  quarantined: boolean,
  getContext: () => AssetCleanupContext | undefined,
  result: HTMLElement,
) {
  const before = getContext();
  const directory = before && directoryOf(before);
  if (!before || !directory) {
    showToast("请先打开工作区或保存当前文档");
    return;
  }
  if (!quarantined && before.hasDirtyTabs) {
    showToast("请先保存所有已修改的文档，再检查图片");
    return;
  }
  const args = { currentFilePath: before.filePath, workspaceRoot: before.workspaceRoot };
  const overlay = document.createElement("div");
  overlay.id = "image-manager";
  overlay.className = "ty-modal-overlay";
  overlay.innerHTML = `
    <div class="ty-modal-card image-manager-card" role="dialog" aria-modal="true"
         aria-labelledby="image-manager-title" aria-describedby="image-manager-tip">
      <div class="ty-modal-header">
        <div class="modal-title" id="image-manager-title"></div>
        <button class="modal-close-btn" type="button" aria-label="关闭图片管理">✕</button>
      </div>
      <div class="image-scope">
        <div class="image-root" dir="auto"></div>
        <div class="pref-desc" id="image-manager-tip"></div>
      </div>
      <div class="image-toolbar">
        <label><input type="checkbox" class="pref-checkbox" id="image-select-page"> 全选本页</label>
        <input type="search" class="pref-text-input" placeholder="按文件名或路径筛选" aria-label="筛选图片">
        <button type="button" class="pref-action-btn secondary" id="image-reload">刷新</button>
      </div>
      <div class="image-items" role="list" aria-label="图片列表"></div>
      <div class="image-status" role="status"></div>
      <div class="ty-modal-footer">
        <div class="image-pagination">
          <button type="button" class="pref-action-btn secondary" id="image-prev">上一页</button>
          <span class="image-count"></span>
          <button type="button" class="pref-action-btn secondary" id="image-next">下一页</button>
        </div>
        <button type="button" class="modal-confirm-btn" id="image-main-action"></button>
      </div>
    </div>`;
  const query = <T extends HTMLElement = HTMLElement>(selector: string) => overlay.querySelector<T>(selector)!;
  const closeBtn = query<HTMLButtonElement>(".modal-close-btn");
  const filter = query<HTMLInputElement>("input[type=search]");
  const reload = query<HTMLButtonElement>("#image-reload");
  const all = query<HTMLInputElement>("#image-select-page");
  const list = query(".image-items");
  const status = query(".image-status");
  const prev = query<HTMLButtonElement>("#image-prev");
  const next = query<HTMLButtonElement>("#image-next");
  const primary = query<HTMLButtonElement>("#image-main-action");
  query(".image-root").textContent = directory;
  query(".image-root").title = directory;
  let loading = false;
  let readFailed = false;
  let recentBatch: string | null = null;
  let writing = false;
  let items: ImageAsset[] = [];
  let pageItems: ImageAsset[] = [];
  let page = 0;
  let matchCount = 0;
  const selected = new Set<ImageAsset>();

  function close() {
    if (writing) return;
    releaseFocus();
    overlay.remove();
  }
  const releaseFocus = activateDialog(overlay, closeBtn, close);
  closeBtn.onclick = close;
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

  function checkContext() {
    const now = getContext();
    if (!now || now.filePath !== args.currentFilePath || now.workspaceRoot !== args.workspaceRoot) {
      throw new Error("文档或工作区已变化，请关闭后重新打开图片管理。");
    }
    if (!quarantined && now.hasDirtyTabs) throw new Error("有未保存的更改，请先保存所有文档。");
  }

  function notice(message: string, error = false) {
    status.textContent = message;
    status.classList.toggle("image-problem", error);
  }

  function updateSelection() {
    const count = pageItems.filter(item => selected.has(item)).length;
    all.checked = count > 0 && count === pageItems.length;
    all.indeterminate = count > 0 && count < pageItems.length;
    all.disabled = !pageItems.length || writing || loading;
    primary.textContent = quarantined ? "完成" : `移至隔离区（${selected.size}）`;
    primary.disabled = writing || (!quarantined && (loading || !selected.size));
  }

  function disableControls() {
    closeBtn.disabled = writing;
    filter.disabled = reload.disabled = writing || loading;
    list.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button,input").forEach(el => el.disabled = writing);
    updateSelection();
  }

  async function togglePreview(asset: ImageAsset, row: HTMLElement, button: HTMLButtonElement) {
    const previous = list.querySelector(".image-preview");
    const same = previous?.parentElement === row;
    previous?.remove();
    const open = list.querySelector("button[aria-expanded=true]");
    if (open) {
      open.textContent = "预览";
      open.setAttribute("aria-expanded", "false");
    }
    if (same || writing) return;
    button.setAttribute("aria-expanded", "true");
    button.textContent = "收起";
    const panel = document.createElement("div");
    panel.className = "image-preview";
    panel.setAttribute("role", "status");
    panel.textContent = "正在读取预览…";
    row.appendChild(panel);
    try {
      checkContext();
      const data = await invoke<string>("preview_image_asset", { ...args, asset });
      if (!panel.isConnected) return;
      if (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(data)) throw new Error("无法预览此格式");
      const image = document.createElement("img");
      image.alt = asset.relativePath;
      image.onerror = () => { panel.textContent = "无法显示此图片，原文件未改动。"; };
      image.onload = () => { if (panel.isConnected) row.scrollIntoView({ block: "nearest" }); };
      panel.textContent = "";
      panel.appendChild(image);
      image.src = data;
    } catch (error) {
      panel.textContent = String(error);
    }
  }

  function render() {
    const needle = filter.value.trim().toLowerCase();
    const matches = needle ? items.filter(item => item.relativePath.toLowerCase().includes(needle)) : items;
    matchCount = matches.length;
    page = Math.max(0, Math.min(page, Math.ceil(matches.length / PAGE_SIZE) - 1));
    const offset = page * PAGE_SIZE;
    pageItems = matches.slice(offset, offset + PAGE_SIZE);
    query(".image-count").textContent = matches.length > PAGE_SIZE
      ? `${offset + 1}–${offset + pageItems.length} / ${matches.length}` : `共 ${matches.length} 张`;
    prev.hidden = next.hidden = matches.length <= PAGE_SIZE;
    prev.disabled = writing || page === 0;
    next.disabled = writing || offset + PAGE_SIZE >= matches.length;
    list.textContent = "";
    if (!pageItems.length) {
      const empty = document.createElement("div");
      empty.className = "image-empty";
      empty.textContent = loading ? "正在读取图片列表…" : readFailed ? "请检查目录后刷新列表" : items.length ? "没有匹配的图片"
        : quarantined ? "隔离区暂无图片" : "未发现疑似未引用的图片";
      list.appendChild(empty);
    }
    for (const item of pageItems) {
      const row = document.createElement("div");
      row.className = "image-item";
      row.setAttribute("role", "listitem");
      const details = document.createElement(quarantined ? "div" : "label");
      details.className = "image-details";
      if (!quarantined) {
        const check = document.createElement("input");
        check.type = "checkbox";
        check.className = "pref-checkbox";
        check.checked = selected.has(item);
        check.onchange = () => {
          if (check.checked) selected.add(item); else selected.delete(item);
          updateSelection();
        };
        details.appendChild(check);
      }
      const names = document.createElement("span");
      const path = document.createElement("bdi");
      path.textContent = item.relativePath;
      const meta = document.createElement("small");
      meta.textContent = descriptionOf(item);
      if (item.batch && item.batch === recentBatch) meta.textContent += " · 本次隔离";
      names.append(path, meta);
      details.appendChild(names);
      row.appendChild(details);
      if (canPreview(item)) {
        const button = action("预览", () => void togglePreview(item, row, button), true);
        button.setAttribute("aria-expanded", "false");
        row.appendChild(button);
      }
      if (quarantined) {
        const button = action("恢复", () => void restore(item, button));
        button.title = "恢复到 " + item.relativePath;
        button.setAttribute("aria-label", "恢复 " + item.relativePath);
        button.classList.add("image-restore");
        row.appendChild(button);
      }
      list.appendChild(row);
    }
    disableControls();
  }

  async function load(summary = "") {
    loading = true;
    readFailed = false;
    selected.clear();
    items = [];
    page = 0;
    filter.value = "";
    query("#image-manager-title").textContent = quarantined ? "图片隔离区" : "检查未引用图片";
    query("#image-manager-tip").textContent = quarantined
      ? "恢复到原路径，不覆盖同名文件。支持从以前的整理批次中恢复。"
      : "只检查磁盘上的文档，其他目录中的引用可能未被发现。勾选后确认才会移动图片。";
    all.parentElement!.hidden = quarantined;
    notice(summary);
    render();
    try {
      checkContext();
      const data = await invoke<ImageAsset[]>("list_image_assets", { ...args, quarantined });
      if (!overlay.isConnected) return;
      checkContext();
      items = recentBatch ? data.filter(it => it.batch === recentBatch).concat(data.filter(it => it.batch !== recentBatch)) : data;
    } catch (error) {
      readFailed = true;
      notice(summary + " 读取失败：" + String(error), true);
    } finally {
      loading = false;
      if (overlay.isConnected) render();
    }
  }

  async function restore(asset: ImageAsset, button: HTMLButtonElement) {
    if (writing || loading) return;
    const index = pageItems.indexOf(asset);
    const scroll = list.scrollTop;
    try {
      checkContext();
      writing = true;
      disableControls();
      prev.disabled = next.disabled = true;
      notice("正在恢复图片…");
      await invoke("restore_quarantined_asset", { ...args, asset });
      items = items.filter(item => item !== asset);
      result.textContent = "已恢复到原路径：" + asset.relativePath;
      notice(result.textContent);
      writing = false;
      render();
      list.scrollTop = scroll;
      const buttons = list.querySelectorAll<HTMLButtonElement>(".image-restore");
      (buttons[Math.min(index, buttons.length - 1)] || primary).focus();
    } catch (error) {
      writing = false;
      disableControls();
      prev.disabled = page === 0;
      next.disabled = (page + 1) * PAGE_SIZE >= matchCount;
      notice("未恢复：" + String(error), true);
      button.focus();
    }
  }

  const moveSelected = async () => {
    if (writing || loading || !selected.size) return;
    const chosen = Array.from(selected);
    primary.focus();
    if (!await showAssetCleanupConfirmDialog(directory, chosen.length)) return;
    try {
      checkContext();
      writing = true;
      disableControls();
      prev.disabled = next.disabled = true;
      notice("正在重新检查引用，未确认的图片不会移动…");
      const response = await invoke<CleanupResult>("cleanup_orphan_assets", { ...args, selected: chosen });
      let summary = `已隔离 ${response.moved} 张图片。`;
      if (response.skipped) summary += `已跳过 ${response.skipped} 张已变化或被引用的图片。`;
      if (response.failed) summary += `${response.failed} 张移动失败，请检查目录和权限。`;
      result.textContent = summary;
      writing = false;
      recentBatch = response.batch;
      quarantined = response.moved > 0;
      await load(summary);
      if (overlay.isConnected) closeBtn.focus();
    } catch (error) {
      writing = false;
      render();
      notice("未隔离：" + String(error), true);
      primary.focus();
    }
  };

  filter.oninput = () => { page = 0; render(); list.scrollTop = 0; };
  reload.onclick = () => void load();
  prev.onclick = () => { if (!writing) { page--; render(); list.scrollTop = 0; } };
  next.onclick = () => { if (!writing) { page++; render(); list.scrollTop = 0; } };
  all.onchange = () => {
    pageItems.forEach(item => { if (all.checked) selected.add(item); else selected.delete(item); });
    render();
  };
  primary.onclick = () => { if (quarantined) close(); else void moveSelected(); };
  void load();
}
