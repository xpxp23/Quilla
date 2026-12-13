import { pathKey } from "../utils/path-key";
import { activateDialog } from "./dialog-focus";

export interface RecentFileItem {
  path: string;
  name: string;
  lastOpened: number;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function getRecentFiles(): RecentFileItem[] {
  try {
    const raw = localStorage.getItem("typora_recent_files");
    const items = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(items)) return [];
    return items.filter((f) => typeof f?.path === "string" && f.path && typeof f.name === "string").slice(0, 20);
  } catch {
    return [];
  }
}

function displayName(path: string): string {
  const separator = /windows/i.test(navigator.userAgent) ? /[\\/]/ : /\//;
  return path.split(separator).pop() || path;
}

export function addRecentFile(filePath: string) {
  if (!filePath) return;
  const key = pathKey(filePath);
  const list = getRecentFiles().filter((f) => pathKey(f.path) !== key);
  list.unshift({ path: filePath, name: displayName(filePath), lastOpened: Date.now() });
  try {
    localStorage.setItem("typora_recent_files", JSON.stringify(list.slice(0, 20)));
    window.dispatchEvent(new Event("quilla-recent-changed"));
  } catch (e) {
    // 历史记录写入失败不应导致文档打开/保存被报告为失败。
    console.warn("无法保存最近文件列表", e);
  }
}

export function clearRecentFiles() {
  try {
    localStorage.removeItem("typora_recent_files");
    window.dispatchEvent(new Event("quilla-recent-changed"));
  } catch (e) {
    console.warn("无法清空最近文件列表", e);
  }
}

function fuzzyMatch(text: string, query: string): { matches: boolean; score: number } {
  const t = text.toLowerCase();
  const q = query;
  if (!q) return { matches: true, score: 0 };

  const directIdx = t.indexOf(q);
  if (directIdx !== -1) {
    return { matches: true, score: 200 - Math.min(99, directIdx) };
  }

  let tIdx = 0;
  let qIdx = 0;
  let score = 0;
  while (tIdx < t.length && qIdx < q.length) {
    if (t[tIdx] === q[qIdx]) {
      qIdx++;
      score = Math.min(100, score + 10);
    }
    tIdx++;
  }

  if (qIdx === q.length) {
    return { matches: true, score };
  }

  return { matches: false, score: -1 };
}

export interface QuickOpenOptions {
  onOpenFile: (filePath: string) => void;
  getWorkspaceFiles?: () => Promise<string[]>;
}

let quickOpenInstance: {
  open: () => void;
  close: () => void;
  toggle: () => void;
} | null = null;

export function getQuickOpenInstance() {
  return quickOpenInstance;
}

const SVG_SEARCH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`;
const SVG_FILE_MD = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`;

/**
 * 初始化快速文件漫游 (Ctrl+P / Cmd+P) 居中毛玻璃命令面板
 */
export function initQuickOpen(options: QuickOpenOptions) {
  const overlay = document.createElement("div");
  overlay.id = "ty-quick-open-overlay";
  overlay.className = "ty-quick-open-overlay hidden";

  overlay.innerHTML = `
    <div class="ty-quick-open-box" role="dialog" aria-modal="true" aria-label="快速打开文件">
      <div class="quick-open-search-bar">
        <span class="quick-open-icon">${SVG_SEARCH}</span>
        <input type="text" id="quick-open-input" role="combobox" aria-label="文件名或路径" aria-expanded="true" aria-controls="quick-open-results" aria-autocomplete="list" placeholder="输入文件名或路径，支持模糊匹配" spellcheck="false" autocomplete="off" />
        <span class="quick-open-kbd" id="quick-open-status" role="status"></span>
      </div>
      <div class="quick-open-results" id="quick-open-results" role="listbox" aria-label="匹配的文件"></div>
      <div class="quick-open-footer">
        <span>↑↓ 选择</span>
        <span>↵ 打开</span>
        <span>Esc 关闭</span>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const input = overlay.querySelector("#quick-open-input") as HTMLInputElement;
  const resultsContainer = overlay.querySelector("#quick-open-results") as HTMLElement;

  const status = overlay.querySelector("#quick-open-status") as HTMLElement;
  type Candidate = { path: string; name: string; isRecent: boolean };
  let candidateList: Candidate[] = [];
  let filteredList: Candidate[] = [];
  let selectedIndex = 0;
  let releaseFocus: (() => void) | null = null;
  let generation = 0;
  let loading = false;
  let loadFailed = false;
  let composing = false;
  let pendingFrame: number | null = null;

  function select(index: number) {
    if (!filteredList.length) return;
    const old = resultsContainer.children[selectedIndex];
    old?.classList.remove("active");
    old?.setAttribute("aria-selected", "false");
    selectedIndex = (index + filteredList.length) % filteredList.length;
    const active = resultsContainer.children[selectedIndex];
    active.classList.add("active");
    active.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  }

  function renderResults(total: number) {
    resultsContainer.textContent = "";
    input.removeAttribute("aria-activedescendant");
    const count = total > filteredList.length ? `显示前 ${filteredList.length} / ${total} 项` : `${total} 项`;
    status.textContent = loading ? "正在读取工作区…" : loadFailed ? "工作区读取失败" : count;
    if (!filteredList.length) {
      const empty = document.createElement("div");
      empty.className = "quick-open-empty";
      empty.textContent = loading ? "正在读取工作区文件…" : loadFailed ? "暂时无法读取工作区，请重试"
        : candidateList.length ? "没有匹配的文件，试试更短的关键词" : "暂无最近文件。打开文件夹后，可在这里快速切换笔记。";
      resultsContainer.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    filteredList.forEach((item, idx) => {
      const itemEl = document.createElement("div");
      itemEl.className = "quick-open-item";
      itemEl.id = "quick-open-option-" + idx;
      itemEl.setAttribute("role", "option");
      itemEl.setAttribute("aria-selected", "false");
      itemEl.dataset.index = String(idx);
      itemEl.title = item.path;
      const displayPath = item.path.length > 55 ? "…" + item.path.slice(-52) : item.path;
      itemEl.innerHTML = `
        <div class="item-left">
          <span class="file-icon">${SVG_FILE_MD}</span>
          <div class="file-info">
            <div class="file-name">${escapeHtml(item.name)}</div>
            <div class="file-path">${escapeHtml(displayPath)}</div>
          </div>
        </div>
        <span class="quick-open-badge ${item.isRecent ? "recent" : "ws"}">${item.isRecent ? "最近" : "工作区"}</span>
      `;
      fragment.appendChild(itemEl);
    });
    resultsContainer.appendChild(fragment);
    select(selectedIndex);
  }

  function filterCandidates(keepSelection = false) {
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
    pendingFrame = null;
    const previous = keepSelection ? filteredList[selectedIndex]?.path : null;
    const query = input.value.trim().toLowerCase();
    let total = candidateList.length;
    if (!query) {
      filteredList = candidateList.slice(0, 30);
    } else {
      // 仅保留最高分的 40 个结果，避免对整个大工作区分配对象并排序。
      const best: { item: Candidate; score: number }[] = [];
      total = 0;
      for (const item of candidateList) {
        const name = fuzzyMatch(item.name, query);
        const path = fuzzyMatch(item.path, query);
        if (!name.matches && !path.matches) continue;
        total++;
        const score = Math.max(name.score * 1.5, path.score);
        if (best.length === 40 && score <= best[39].score) continue;
        let at = best.length;
        while (at && best[at - 1].score < score) at--;
        best.splice(at, 0, { item, score });
        if (best.length > 40) best.pop();
      }
      filteredList = best.map(({ item }) => item);
    }
    selectedIndex = previous ? Math.max(0, filteredList.findIndex((f) => f.path === previous)) : 0;
    renderResults(total);
  }

  async function open() {
    if (releaseFocus) {
      input.focus();
      input.select();
      return;
    }
    const request = ++generation;
    composing = false;
    input.value = "";
    candidateList = getRecentFiles().map(({ name, path }) => ({ name, path, isRecent: true }));
    loading = Boolean(options.getWorkspaceFiles);
    loadFailed = false;
    // 先接管输入焦点并展示最近文件，不能等目录 IPC 返回才允许输入。
    releaseFocus = activateDialog(overlay, input, close);
    filterCandidates();
    if (!options.getWorkspaceFiles) return;
    try {
      const files = await options.getWorkspaceFiles();
      if (request !== generation) return;
      const seen = new Set(candidateList.map((f) => pathKey(f.path)));
      for (const path of files) {
        const key = pathKey(path);
        if (seen.has(key)) continue;
        seen.add(key);
        candidateList.push({ path, name: displayName(path), isRecent: false });
      }
    } catch (e) {
      if (request !== generation) return;
      loadFailed = true;
      console.warn("读取工作区文件清单失败:", e);
    }
    loading = false;
    if (!composing) filterCandidates(pendingFrame === null);
  }

  function close() {
    if (!releaseFocus) return;
    generation++;
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
    pendingFrame = null;
    releaseFocus();
    releaseFocus = null;
    candidateList = [];
    filteredList = [];
    resultsContainer.textContent = "";
    input.removeAttribute("aria-activedescendant");
  }

  function toggle() {
    if (releaseFocus) close();
    else void open();
  }

  function choose(index: number) {
    const target = filteredList[index];
    if (!target) return;
    close();
    options.onOpenFile(target.path);
  }

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  resultsContainer.addEventListener("mousedown", (e) => e.preventDefault());
  resultsContainer.addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".quick-open-item");
    if (row && pendingFrame === null && !composing) choose(Number(row.dataset.index));
  });
  input.addEventListener("compositionstart", () => {
    composing = true;
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
    pendingFrame = null;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    if (releaseFocus) filterCandidates();
  });
  input.addEventListener("input", () => {
    if (composing || pendingFrame !== null) return;
    pendingFrame = requestAnimationFrame(() => filterCandidates());
  });
  function isShortcut(e: KeyboardEvent) {
    return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "p";
  }
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229 || composing) {
      e.stopPropagation();
      return;
    }
    if (isShortcut(e)) {
      e.stopPropagation();
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
    e.preventDefault();
    if (pendingFrame !== null) filterCandidates();
    if (e.key === "Enter") choose(selectedIndex);
    else select(selectedIndex + (e.key === "ArrowDown" ? 1 : -1));
  });

  window.addEventListener("keydown", (e) => {
    if (!e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && isShortcut(e)) {
      e.preventDefault();
      toggle();
    }
  });
  quickOpenInstance = { open, close, toggle };
  return quickOpenInstance;
}
