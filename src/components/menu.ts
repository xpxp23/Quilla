import { copyPlainText } from "../editor/clipboard";
import { showToast } from "./save-dialog";
import { buildSmartMarkdownLink } from "../editor/extensions/inline-boundary-guard";
import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { openShortcutGuide, formatModKey } from "./shortcut-guide";
import { openPreferencesModal } from "./preferences";
import { openThemeStudioModal } from "./theme-studio";
import { getRecentFiles, clearRecentFiles } from "./quick-open";
import { handleOpenLink } from "../editor/index";
import { smartToggleFormat } from "../editor/extensions/formatting-keymap";
import {
  resolveSemanticBlockSpan,
  convertBlockSpanType,
} from "../editor/extensions/block-handle";
import { insertTableCommand } from "../editor/extensions/table-editor";
import { htmlToMarkdown } from "../editor/extensions/smart-paste";

export interface MenuActions {
  onNewFile: () => void;
  onNewFromTemplate: () => void;
  onNewWindow?: () => void;
  onOpenFile: () => void;
  onOpenFileByPath?: (filePath: string) => void;
  onOpenFolder: () => void;
  onSaveFile: () => void;
  onSaveFileAs?: () => void;
  onToggleSidebar?: () => void;
  onToggleSourceMode?: () => void;
  onToggleTypewriterMode?: () => void;
  onToggleFocusMode?: () => void;
  onSwitchTheme?: (themeName: string) => void;
  onExportHtml: () => void;
  onExportWordDoc?: () => void;
  onExportSharePoster?: () => void;
  onCopyWeChatHtml?: () => void;
  onOpenTimeMachine?: () => void;
  onOpenKnowledgeGraph?: () => void;
  onOpenThemeStudio?: () => void;
  onPrint?: () => void;
  onQuickOpen?: () => void;
  getActiveView?: () => EditorView;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const SVG = {
  file: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`,
  window: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line></svg>`,
  folderOpen: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`,
  clock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
  history: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path><path d="M12 7v5l4 2"></path></svg>`,
  sync: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>`,
  graph: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"></circle><circle cx="18" cy="6" r="3"></circle><circle cx="12" cy="18" r="3"></circle><line x1="8.6" y1="7.5" x2="15.4" y2="7.5"></line><line x1="7.5" y1="8.6" x2="10.5" y2="15.4"></line><line x1="16.5" y1="8.6" x2="13.5" y2="15.4"></line></svg>`,
  canvas: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="8" y="14" width="8" height="7" rx="1.5"></rect><path d="M6.5 10v2a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2"></path></svg>`,
  slides: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`,
  save: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>`,
  saveAs: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
  print: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>`,
  globe: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>`,
  sparkles: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"></path></svg>`,
  palette: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"></path></svg>`,
  image: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`,
  undo: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>`,
  redo: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`,
  keyboard: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2" ry="2"></rect><line x1="6" y1="8" x2="6.01" y2="8"></line><line x1="10" y1="8" x2="10.01" y2="8"></line><line x1="14" y1="8" x2="14.01" y2="8"></line><line x1="18" y1="8" x2="18.01" y2="8"></line><line x1="8" y1="16" x2="16" y2="16"></line></svg>`,
  settings: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
  copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
  scissors: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg>`,
  clipboard: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>`,
  link: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`,
  table: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="3" y1="15" x2="21" y2="15"></line><line x1="9" y1="3" x2="9" y2="21"></line><line x1="15" y1="3" x2="15" y2="21"></line></svg>`,
  code: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>`,
  strike: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 4H9a3 3 0 0 0-2.83 4"></path><path d="M14 12a4 4 0 0 1 0 8H6"></path><line x1="4" y1="12" x2="20" y2="12"></line></svg>`,
};

/**
 * 初始化左上角汉堡弹出菜单与右键上下文菜单
 */
export function initMenus(defaultView: EditorView, actions: MenuActions) {
  const getView = () => (actions.getActiveView ? actions.getActiveView() : defaultView);
  const mod = formatModKey();
  const menuContainer = document.createElement("div");
  menuContainer.id = "app-hamburger-menu";
  menuContainer.className = "ty-dropdown-menu hidden";
  menuContainer.innerHTML = `
    <div class="menu-section">
      <div class="menu-item" data-action="new">
        <div class="menu-item-left"><span class="m-icon">${SVG.file}</span><span>新建标签</span></div>
        <span class="shortcut">${mod}+N</span>
      </div>
      <div class="menu-item" data-action="new-template">
        <div class="menu-item-left"><span class="m-icon">${SVG.file}</span><span>从模板新建…</span></div>
      </div>
      <div class="menu-item" data-action="new-window">
        <div class="menu-item-left"><span class="m-icon">${SVG.window}</span><span>新建独立窗口</span></div>
        <span class="shortcut">${mod}+Shift+N</span>
      </div>
      <div class="menu-item" data-action="open-file">
        <div class="menu-item-left"><span class="m-icon">${SVG.folderOpen}</span><span>打开文件...</span></div>
        <span class="shortcut">${mod}+O</span>
      </div>
      <div class="menu-item" data-action="open-folder">
        <div class="menu-item-left"><span class="m-icon">${SVG.folderOpen}</span><span>打开文件夹...</span></div>
      </div>
      <div class="menu-item has-submenu" id="menu-recent-files">
        <div class="menu-item-left"><span class="m-icon">${SVG.clock}</span><span>打开最近文件</span></div>
        <span class="submenu-arrow">›</span>
      </div>
      <div class="ty-submenu" id="submenu-recent-container" role="group" aria-label="最近文件"></div>
      <div class="menu-divider"></div>
      <div class="menu-item" data-action="save">
        <div class="menu-item-left"><span class="m-icon">${SVG.save}</span><span>保存</span></div>
        <span class="shortcut">${mod}+S</span>
      </div>
      <div class="menu-item" data-action="save-as">
        <div class="menu-item-left"><span class="m-icon">${SVG.saveAs}</span><span>另存为...</span></div>
        <span class="shortcut">${mod}+Shift+S</span>
      </div>
      <div class="menu-item" data-action="time-machine">
        <div class="menu-item-left"><span class="m-icon">${SVG.history}</span><span>版本历史 / 时间机器...</span></div>
        <span class="shortcut">${mod}+Alt+H</span>
      </div>
      <div class="menu-divider"></div>
      <div class="menu-item" data-action="copy-wechat">
        <div class="menu-item-left"><span class="m-icon">${SVG.sparkles}</span><span>复制为公众号 / 知乎富文本</span></div>
      </div>
      <div class="menu-item" data-action="export-html">
        <div class="menu-item-left"><span class="m-icon">${SVG.globe}</span><span>导出为独立 HTML...</span></div>
      </div>
      <div class="menu-item" data-action="export-word">
        <div class="menu-item-left"><span class="m-icon">${SVG.file}</span><span>导出为 Word 文档 (.doc)...</span></div>
      </div>
      <div class="menu-item" data-action="export-poster">
        <div class="menu-item-left"><span class="m-icon">${SVG.image}</span><span>导出为长图 / 小红书多图卡片...</span></div>
      </div>
      <div class="menu-item" data-action="print">
        <div class="menu-item-left"><span class="m-icon">${SVG.print}</span><span>打印 / 导出为 PDF (含书签)...</span></div>
        <span class="shortcut">${mod}+Shift+P</span>
      </div>
    </div>
    <div class="menu-divider"></div>
    <div class="menu-section">
      <div class="menu-item" data-action="undo">
        <div class="menu-item-left"><span class="m-icon">${SVG.undo}</span><span>撤销</span></div>
        <span class="shortcut">${mod}+Z</span>
      </div>
      <div class="menu-item" data-action="redo">
        <div class="menu-item-left"><span class="m-icon">${SVG.redo}</span><span>重做</span></div>
        <span class="shortcut">${mod}+Y</span>
      </div>
      <div class="menu-item" data-action="knowledge-graph">
        <div class="menu-item-left"><span class="m-icon">${SVG.graph}</span><span>双链知识图谱...</span></div>
        <span class="shortcut">${mod}+G</span>
      </div>
      <div class="menu-item" data-action="theme-studio">
        <div class="menu-item-left"><span class="m-icon">${SVG.palette}</span><span>主题与排版工作坊...</span></div>
        <span class="shortcut">${mod}+Shift+T</span>
      </div>
      <div class="menu-item" data-action="quick-open">
        <div class="menu-item-left"><span class="m-icon">${SVG.search}</span><span>快速漫游...</span></div>
        <span class="shortcut">${mod}+P</span>
      </div>
      <div class="menu-item" data-action="shortcut-guide">
        <div class="menu-item-left"><span class="m-icon">${SVG.keyboard}</span><span>快捷键指南</span></div>
        <span class="shortcut">F1</span>
      </div>
      <div class="menu-item" data-action="preferences">
        <div class="menu-item-left"><span class="m-icon">${SVG.settings}</span><span>偏好设置...</span></div>
        <span class="shortcut">${mod}+,</span>
      </div>
    </div>
  `;
  document.body.appendChild(menuContainer);

  const menuBtn = document.getElementById("w-menu-btn");
  const recentMenuItem = menuContainer.querySelector<HTMLElement>("#menu-recent-files")!;
  recentMenuItem.setAttribute("aria-controls", "submenu-recent-container");
  menuContainer.setAttribute("role", "menu");
  menuContainer.setAttribute("aria-label", "主菜单");
  menuBtn?.setAttribute("aria-haspopup", "menu");
  menuBtn?.setAttribute("aria-controls", menuContainer.id);
  menuBtn?.setAttribute("aria-expanded", "false");
  const hideMenu = () => {
    if (menuContainer.classList.contains("hidden")) return;
    menuContainer.classList.add("hidden");
    menuBtn?.setAttribute("aria-expanded", "false");
  };
  const expandRecent = (open: boolean) => {
    recentMenuItem.classList.toggle("open", open);
    recentMenuItem.setAttribute("aria-expanded", String(open));
  };
  menuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!menuContainer.classList.contains("hidden")) return hideMenu();
    contextMenu.classList.add("hidden");
    menuContainer.classList.remove("hidden");
    menuBtn.setAttribute("aria-expanded", "true");
    expandRecent(false);
    const recentContainer = document.getElementById("submenu-recent-container");
    if (recentContainer) {
      const recentList = getRecentFiles();
      if (recentList.length === 0) {
        recentContainer.innerHTML = `<div style="padding: 8px 14px; font-size: 12px; color: var(--control-text-color); text-align: left;">暂无最近文件</div>`;
      } else {
        recentContainer.innerHTML =
          recentList
            .slice(0, 10)
            .map(
              (f) => `
            <div class="menu-item recent-file-item" data-path="${encodeURIComponent(f.path)}" title="${escapeHtml(f.path)}">
              <div class="menu-item-left">
                <span class="m-icon">${SVG.file}</span>
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width: 170px; text-align: left;">${escapeHtml(f.name)}</span>
              </div>
            </div>
          `
            )
            .join("") +
          `
            <div class="menu-divider"></div>
            <div class="menu-item" data-action="clear-recent" style="color: var(--control-text-color);">
              <div class="menu-item-left">
                <span class="m-icon">${SVG.trash}</span>
                <span>清空最近记录</span>
              </div>
            </div>
          `;
      }
    }

    menuContainer.querySelectorAll<HTMLElement>(".menu-item").forEach(item => {
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
    });
    const rect = menuBtn.getBoundingClientRect();
    menuContainer.style.top = `${rect.bottom + 4}px`;
    menuContainer.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menuContainer.offsetWidth - 8))}px`;
    menuContainer.scrollTop = 0;
    menuContainer.querySelector<HTMLElement>(".menu-item")?.focus();
  });

  menuContainer.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const target = document.activeElement as HTMLElement;
    const items = Array.from(menuContainer.querySelectorAll<HTMLElement>(".menu-item"))
      .filter(item => item.getClientRects().length);
    const i = items.indexOf(target);
    const n = items.length;
    if (e.key === "ArrowDown") items[(i + 1) % n]?.focus();
    else if (e.key === "ArrowUp") items[(i + n - 1) % n]?.focus();
    else if (e.key === "Home") items[0]?.focus();
    else if (e.key === "End") items[n - 1]?.focus();
    else if (e.key === "ArrowRight" && target === recentMenuItem) {
      expandRecent(true);
      menuContainer.querySelector<HTMLElement>(".recent-file-item")?.focus();
    } else if (e.key === "ArrowLeft") {
      expandRecent(false);
      recentMenuItem.focus();
    } else if (e.key === "Enter" || e.key === " ") target.click();
    else if (e.key === "Escape" || e.key === "Tab") {
      hideMenu();
      menuBtn?.focus();
      if (e.key === "Tab") return;
    } else {
      if (e.ctrlKey || e.metaKey || e.key === "F1") hideMenu();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  });

  menuContainer.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest(".menu-item") as HTMLElement;
    if (!item) return;

    if (item === recentMenuItem) {
      e.stopPropagation();
      expandRecent(!item.classList.contains("open"));
      item.focus();
      return;
    }
    hideMenu();
    menuBtn?.focus();

    const action = item.dataset.action;
    const recentPath = item.dataset.path;
    const view = getView();

    if (recentPath) {
      actions.onOpenFileByPath?.(decodeURIComponent(recentPath));
    } else if (action === "clear-recent") {
      clearRecentFiles();
      const recentContainer = document.getElementById("submenu-recent-container");
      if (recentContainer) {
        recentContainer.innerHTML = `<div style="padding: 8px 14px; font-size: 12px; color: var(--control-text-color); text-align: left;">暂无最近文件</div>`;
      }
      return;
    } else if (action === "new") actions.onNewFile();
    else if (action === "new-template") actions.onNewFromTemplate();
    else if (action === "new-window") actions.onNewWindow?.();
    else if (action === "open-file") actions.onOpenFile();
    else if (action === "open-folder") actions.onOpenFolder();
    else if (action === "save") actions.onSaveFile();
    else if (action === "save-as") actions.onSaveFileAs?.();
    else if (action === "time-machine") actions.onOpenTimeMachine?.();
    else if (action === "knowledge-graph") actions.onOpenKnowledgeGraph?.();
    else if (action === "theme-studio")
      actions.onOpenThemeStudio ? actions.onOpenThemeStudio() : openThemeStudioModal();
    else if (action === "copy-wechat") actions.onCopyWeChatHtml?.();
    else if (action === "export-html") actions.onExportHtml();
    else if (action === "export-word") actions.onExportWordDoc?.();
    else if (action === "export-poster") actions.onExportSharePoster?.();
    else if (action === "print") (actions.onPrint ? actions.onPrint() : window.print());
    else if (action === "quick-open") actions.onQuickOpen?.();
    else if (action === "undo") {
      undo(view);
    } else if (action === "redo") {
      redo(view);
    } else if (action === "shortcut-guide") {
      openShortcutGuide();
    } else if (action === "preferences") {
      openPreferencesModal();
    }
  });

  // 2. 自定义动态上下文敏感右键菜单
  const contextMenu = document.createElement("div");
  contextMenu.id = "app-context-menu";
  contextMenu.className = "ty-dropdown-menu hidden";
  document.body.appendChild(contextMenu);

  let currentContextTarget: {
    type: "table" | "image" | "link" | "text";
    element: HTMLElement;
    span?: { startLine: number; endLine: number };
  } | null = null;

  const writeArea = document.getElementById("content");
  writeArea?.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest(".cm-block-handle, .cm-block-context-menu")) {
      return;
    }

    e.preventDefault();

    const view = getView();
    const tableEl = target.closest(".in-place-edit") as HTMLElement;
    const imgEl = target.closest(".md-image-card") as HTMLElement;
    const linkEl = target.closest(".cm-link") as HTMLElement;

    if (tableEl) {
      currentContextTarget = { type: "table", element: tableEl };
      contextMenu.innerHTML = `
        <div class="menu-section">
          <div class="menu-item-group-title">表格行列</div>
          <div class="menu-item" data-action="tbl-add-row-above"><div class="menu-item-left"><span class="m-icon">↑</span><span>上方插入行</span></div></div>
          <div class="menu-item" data-action="tbl-add-row-below"><div class="menu-item-left"><span class="m-icon">↓</span><span>下方插入行</span></div><span class="shortcut">${mod}+Enter</span></div>
          <div class="menu-item" data-action="tbl-add-col-left"><div class="menu-item-left"><span class="m-icon">←</span><span>左侧插入列</span></div></div>
          <div class="menu-item" data-action="tbl-add-col-right"><div class="menu-item-left"><span class="m-icon">→</span><span>右侧插入列</span></div></div>
          <div class="menu-item" data-action="tbl-soft-break"><div class="menu-item-left"><span class="m-icon">↵</span><span>单元格内软回车换行</span></div><span class="shortcut">Shift+Enter</span></div>
          <div class="menu-item" data-action="tbl-reset-col-widths"><div class="menu-item-left"><span class="m-icon">⇔</span><span>均分重置列宽比例</span></div></div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item-group-title">列对齐</div>
          <div class="menu-item" data-action="tbl-align-left"><div class="menu-item-left"><span class="m-icon">⇤</span><span>靠左对齐</span></div></div>
          <div class="menu-item" data-action="tbl-align-center"><div class="menu-item-left"><span class="m-icon">↔</span><span>居中对齐</span></div></div>
          <div class="menu-item" data-action="tbl-align-right"><div class="menu-item-left"><span class="m-icon">⇥</span><span>靠右对齐</span></div></div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item danger-item" data-action="tbl-del-row"><div class="menu-item-left"><span class="m-icon">${SVG.trash}</span><span>删除当前行</span></div></div>
          <div class="menu-item danger-item" data-action="tbl-del-col"><div class="menu-item-left"><span class="m-icon">${SVG.trash}</span><span>删除当前列</span></div></div>
          <div class="menu-item danger-item" data-action="tbl-del-table"><div class="menu-item-left"><span class="m-icon">${SVG.trash}</span><span>删除整个表格</span></div></div>
        </div>
      `;
    } else if (imgEl) {
      currentContextTarget = { type: "image", element: imgEl };
      contextMenu.innerHTML = `
        <div class="menu-section">
          <div class="menu-item-group-title">图片尺寸</div>
          <div class="menu-item" data-action="img-size-25"><div class="menu-item-left"><span class="m-icon">25</span><span>缩放至 25%</span></div></div>
          <div class="menu-item" data-action="img-size-50"><div class="menu-item-left"><span class="m-icon">50</span><span>缩放至 50%</span></div></div>
          <div class="menu-item" data-action="img-size-80"><div class="menu-item-left"><span class="m-icon">80</span><span>缩放至 80%</span></div></div>
          <div class="menu-item" data-action="img-size-100"><div class="menu-item-left"><span class="m-icon">100</span><span>原始尺寸 100%</span></div></div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item-group-title">排版对齐</div>
          <div class="menu-item" data-action="img-align-left"><div class="menu-item-left"><span class="m-icon">⇤</span><span>居左排版</span></div></div>
          <div class="menu-item" data-action="img-align-center"><div class="menu-item-left"><span class="m-icon">↔</span><span>居中排版</span></div></div>
          <div class="menu-item" data-action="img-align-right"><div class="menu-item-left"><span class="m-icon">⇥</span><span>居右排版</span></div></div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item" data-action="img-copy-src"><div class="menu-item-left"><span class="m-icon">${SVG.copy}</span><span>复制图片地址</span></div></div>
          <div class="menu-item danger-item" data-action="img-delete"><div class="menu-item-left"><span class="m-icon">${SVG.trash}</span><span>删除图片</span></div></div>
        </div>
      `;
    } else if (linkEl) {
      currentContextTarget = { type: "link", element: linkEl };
      const href = linkEl.dataset.href || "";
      contextMenu.innerHTML = `
        <div class="menu-section">
          <div class="menu-item" data-action="link-open"><div class="menu-item-left"><span class="m-icon">${SVG.globe}</span><span>在浏览器中打开</span></div></div>
          <div class="menu-item" data-action="link-copy" data-url="${escapeHtml(href)}"><div class="menu-item-left"><span class="m-icon">${SVG.copy}</span><span>复制链接地址</span></div></div>
        </div>
      `;
    } else {
      const sel = view.state.selection.main;
      const headLine = view.state.doc.lineAt(sel.head).number;
      const span = resolveSemanticBlockSpan(view.state, headLine);
      const lineCount = span.endLine - span.startLine + 1;
      currentContextTarget = { type: "text", element: target, span };
      contextMenu.innerHTML = `
        <div class="menu-section">
          <div class="menu-item-group-title">${
            lineCount > 1 ? `段落批量转换 (${lineCount} 行)` : "段落转换为 (Turn Into)"
          }</div>
          <div class="block-turn-into-grid">
            <button type="button" class="block-turn-btn" data-turn="h1" title="一级标题 (${mod}+1)">H1</button>
            <button type="button" class="block-turn-btn" data-turn="h2" title="二级标题 (${mod}+2)">H2</button>
            <button type="button" class="block-turn-btn" data-turn="h3" title="三级标题 (${mod}+3)">H3</button>
            <button type="button" class="block-turn-btn" data-turn="h4" title="四级标题 (${mod}+4)">H4</button>
            <button type="button" class="block-turn-btn" data-turn="p" title="普通段落 (${mod}+0)">正文</button>
            <button type="button" class="block-turn-btn" data-turn="ul" title="无序列表">• 列表</button>
            <button type="button" class="block-turn-btn" data-turn="ol" title="有序列表">1. 列表</button>
            <button type="button" class="block-turn-btn" data-turn="task" title="待办任务">☑ 任务</button>
            <button type="button" class="block-turn-btn" data-turn="quote" title="引用块">❝ 引用</button>
            <button type="button" class="block-turn-btn" data-turn="callout" title="GitHub Callout 提示框">提示卡</button>
            <button type="button" class="block-turn-btn" data-turn="code" title="围栏代码块">&lt;/&gt; 代码</button>
          </div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item" data-action="cut">
            <div class="menu-item-left"><span class="m-icon">${SVG.scissors}</span><span>剪切</span></div>
            <span class="shortcut">${mod}+X</span>
          </div>
          <div class="menu-item" data-action="copy">
            <div class="menu-item-left"><span class="m-icon">${SVG.copy}</span><span>复制</span></div>
            <span class="shortcut">${mod}+C</span>
          </div>
          <div class="menu-item" data-action="copy-wechat">
            <div class="menu-item-left"><span class="m-icon">${SVG.sparkles}</span><span>复制为公众号富文本</span></div>
          </div>
          <div class="menu-item" data-action="paste">
            <div class="menu-item-left"><span class="m-icon">${SVG.clipboard}</span><span>智能粘贴</span></div>
            <span class="shortcut">${mod}+V</span>
          </div>
          <div class="menu-item" data-action="paste-plain">
            <div class="menu-item-left"><span class="m-icon">${SVG.file}</span><span>纯文本粘贴</span></div>
            <span class="shortcut">${mod}+Shift+V</span>
          </div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item" data-action="bold">
            <div class="menu-item-left"><span class="m-icon"><strong>B</strong></span><span>加粗</span></div>
            <span class="shortcut">${mod}+B</span>
          </div>
          <div class="menu-item" data-action="italic">
            <div class="menu-item-left"><span class="m-icon"><em>I</em></span><span>斜体</span></div>
            <span class="shortcut">${mod}+I</span>
          </div>
          <div class="menu-item" data-action="strike">
            <div class="menu-item-left"><span class="m-icon">${SVG.strike}</span><span>删除线</span></div>
            <span class="shortcut">${mod}+Shift+X</span>
          </div>
          <div class="menu-item" data-action="highlight">
            <div class="menu-item-left"><span class="m-icon">==</span><span>荧光高亮</span></div>
            <span class="shortcut">${mod}+Shift+H</span>
          </div>
          <div class="menu-item" data-action="code">
            <div class="menu-item-left"><span class="m-icon">${SVG.code}</span><span>行内代码</span></div>
            <span class="shortcut">${mod}+E</span>
          </div>
          <div class="menu-item" data-action="link">
            <div class="menu-item-left"><span class="m-icon">${SVG.link}</span><span>插入链接</span></div>
            <span class="shortcut">${mod}+K</span>
          </div>
        </div>
        <div class="menu-divider"></div>
        <div class="menu-section">
          <div class="menu-item" data-action="table">
            <div class="menu-item-left"><span class="m-icon">${SVG.table}</span><span>插入表格</span></div>
            <span class="shortcut">${mod}+Alt+T</span>
          </div>
          <div class="menu-item" data-action="codeblock">
            <div class="menu-item-left"><span class="m-icon">${SVG.code}</span><span>插入代码块</span></div>
            <span class="shortcut">${mod}+Shift+K</span>
          </div>
          <div class="menu-item" data-action="mathblock">
            <div class="menu-item-left"><span class="m-icon">∑</span><span>插入公式块</span></div>
            <span class="shortcut">${mod}+Shift+M</span>
          </div>
        </div>
      `;
    }

    contextMenu.classList.remove("hidden");
    hideMenu();
    contextMenu.scrollTop = 0;
    const menuWidth = contextMenu.offsetWidth;
    const menuHeight = contextMenu.offsetHeight || 350;
    const posX = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const posY = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    contextMenu.style.top = `${posY}px`;
    contextMenu.style.left = `${posX}px`;
  });

  contextMenu.addEventListener("click", async (e) => {
    const view = getView();
    const turnBtn = (e.target as HTMLElement).closest(".block-turn-btn") as HTMLElement | null;
    if (turnBtn && turnBtn.dataset.turn) {
      const sel = view.state.selection.main;
      const headLine = view.state.doc.lineAt(sel.head).number;
      const span = currentContextTarget?.span || resolveSemanticBlockSpan(view.state, headLine);
      convertBlockSpanType(view, span, turnBtn.dataset.turn);
      contextMenu.classList.add("hidden");
      return;
    }

    const item = (e.target as HTMLElement).closest(".menu-item") as HTMLElement;
    if (!item) return;
    const act = item.dataset.action;
    contextMenu.classList.add("hidden");
    const { doc, selection } = view.state;
    const unchanged = () => getView() === view && view.dom.isConnected &&
      view.state.doc === doc && view.state.selection.eq(selection);
    const copy = async (value: string) => {
      const success = await copyPlainText(value);
      if (!success) showToast(`无法写入剪贴板，请使用 ${mod}+C 复制。`, "error");
      return success;
    };

    if (act?.startsWith("tbl-") && currentContextTarget?.element) {
      const btnAct = act.replace("tbl-", "");
      const tblToolbarBtn = currentContextTarget.element
        .closest(".table-figure, .cm-table-widget, .in-place-edit")
        ?.querySelector(`[data-act="${btnAct}"]`) as HTMLElement | null;
      if (tblToolbarBtn) {
        tblToolbarBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      }
    } else if (act?.startsWith("img-") && currentContextTarget?.element) {
      const from = parseInt(currentContextTarget.element.dataset.from || "0", 10);
      const to = parseInt(currentContextTarget.element.dataset.to || "0", 10);
      const src = currentContextTarget.element.dataset.src || "";
      const alt = currentContextTarget.element.dataset.alt || "";
      let width = currentContextTarget.element.dataset.width || "";
      let align = currentContextTarget.element.dataset.align || "left";

      if (act === "img-size-25") width = "25%";
      else if (act === "img-size-50") width = "50%";
      else if (act === "img-size-80") width = "80%";
      else if (act === "img-size-100") width = "";
      else if (act === "img-align-left") align = "left";
      else if (act === "img-align-center") align = "center";
      else if (act === "img-align-right") align = "right";
      else if (act === "img-copy-src") {
        await copy(src);
      } else if (act === "img-delete") {
        view.dispatch({ changes: { from, to, insert: "" } });
      }

      if (act.startsWith("img-size-") || act.startsWith("img-align-")) {
        const wAttr = width ? ` width="${escapeHtml(width)}"` : "";
        const aAttr = align !== "left" ? ` align="${escapeHtml(align)}"` : "";
        const altAttr = alt ? ` alt="${escapeHtml(alt)}"` : "";
        const tag =
          width || align !== "left"
            ? `<img src="${escapeHtml(src)}"${altAttr}${wAttr}${aAttr} />`
            : `![${alt}](${src})`;
        view.dispatch({ changes: { from, to, insert: tag } });
      }
    } else if (act === "link-open" && currentContextTarget?.element) {
      const href = currentContextTarget.element.dataset.href;
      if (href) handleOpenLink(href, actions.onOpenFileByPath, view);
    } else if (act === "link-copy" && currentContextTarget?.element) {
      const href = currentContextTarget.element.dataset.href;
      if (href) await copy(href);
    } else if (act === "copy-wechat") {
      actions.onCopyWeChatHtml?.();
    } else if (act === "cut" || act === "copy") {
      const { from, to } = selection.main;
      if (from < to && await copy(view.state.sliceDoc(from, to)) && act === "cut") {
        if (!unchanged()) return showToast("选区已变化，内容已复制，未剪切。");
        view.dispatch({ changes: { from, to, insert: "" } });
      }
    } else if (act === "paste" || act === "paste-plain") {
      let text = "";
      const clipboard = navigator.clipboard;
      if (act === "paste" && clipboard?.read) {
        try {
          for (const item of await clipboard.read()) {
            if (!item.types.includes("text/html")) continue;
            const blob = await item.getType("text/html");
            const md = htmlToMarkdown(await blob.text());
            if (md?.trim()) { text = md; break; }
          }
        } catch {
          // 旧版 WebKit 或宿主可能仅允许读取纯文本。
        }
      }
      if (!text) {
        try {
          text = await clipboard.readText();
        } catch {
          return showToast(`无法读取剪贴板，请使用 ${mod}+V 粘贴。`, "error");
        }
      }
      if (!text) return;
      if (!unchanged()) return showToast("选区已变化，请重新粘贴。");
      const { from, to } = selection.main;
      const insert = text.replace(/\r\n?/g, "\n");
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
    } else if (act === "bold") {
      smartToggleFormat(view, "**");
    } else if (act === "italic") {
      smartToggleFormat(view, "*");
    } else if (act === "strike") {
      smartToggleFormat(view, "~~");
    } else if (act === "highlight") {
      smartToggleFormat(view, "==");
    } else if (act === "code") {
      smartToggleFormat(view, "`");
    } else if (act === "link") {
      const sel = view.state.selection.main;
      const from = sel.from;
      const rawTxt = view.state.sliceDoc(from, sel.to);
      const smartLink = buildSmartMarkdownLink(rawTxt);
      view.dispatch({
        changes: { from, to: sel.to, insert: smartLink.insertStr },
        selection: {
          anchor: from + 1,
          head: from + 1 + smartLink.labelValue.length,
        },
      });
      view.dom.dispatchEvent(
        new CustomEvent("quilla-edit-active-link", {
          detail: {
            from,
            to: from + smartLink.insertStr.length,
            text: smartLink.labelValue,
            url: smartLink.urlValue,
            focusField: smartLink.isUrlInput ? "text" : "url",
          },
        })
      );
    } else if (act === "table") {
      insertTableCommand(view);
    } else if (act === "codeblock") {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const isEmpty = line.text.trim().length === 0;
      const prefix = isEmpty ? "" : "\n";
      const insertPos = isEmpty ? line.from : line.to;
      const insertStr = `${prefix}\`\`\`\n\n\`\`\`\n`;
      view.dispatch({
        changes: { from: insertPos, to: line.to, insert: insertStr },
        selection: { anchor: insertPos + prefix.length + 4 },
      });
    } else if (act === "mathblock") {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const isEmpty = line.text.trim().length === 0;
      const prefix = isEmpty ? "" : "\n";
      const insertPos = isEmpty ? line.from : line.to;
      const insertStr = `${prefix}$$\n\n$$\n`;
      view.dispatch({
        changes: { from: insertPos, to: line.to, insert: insertStr },
        selection: { anchor: insertPos + prefix.length + 3 },
      });
    }

    contextMenu.classList.add("hidden");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      contextMenu.classList.add("hidden");
      hideMenu();
    }
  });
  window.addEventListener("click", () => {
    hideMenu();
    contextMenu.classList.add("hidden");
  });
}
