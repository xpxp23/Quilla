import { wordCountField } from "./editor/change-tracking";
import { documentTextMatches, preserveDocumentEol } from "./utils/document-text";
import { pathKey, isPathWithin } from "./utils/path-key";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "katex/dist/katex.min.css";
import {
  createEditor,
  createEditorStateForView,
  resetEditorDocument,
  toggleTypewriterMode,
  isTypewriterModeActive,
  toggleFocusMode,
  isFocusModeActive,
  countMixedWords,
  extractOutlineHeadings,
} from "./editor";
import { themeLoader, BUILTIN_THEMES, THEME_ORDER, THEME_SERIES_META } from "./themes/theme-loader";
import { initTitlebar, updateWindowTitle } from "./components/titlebar";
import {
  renderOutline,
  OutlineHeading,
  reorderDocumentHeading,
  syncActiveOutlineHeading,
  toggleAllOutlineFold,
  registerOutlineEditorGetter,
} from "./components/outline";
import {
  renderFileTree,
  FileItem,
  syncActiveTreeItem,
  triggerInlineCreateInTree,
  toggleTreeSortMode,
} from "./components/file-tree";
import { initMenus } from "./components/menu";
import { initQuickOpen, addRecentFile } from "./components/quick-open";
import { initStatsPopover } from "./components/stats-popover";
import {
  getPreferences,
  setAssetCleanupContext,
  applyPreferencesToDOM,
  onPreferencesChange,
  openPreferencesModal,
} from "./components/preferences";
import {
  applyThemeStudioToDOM,
  openThemeStudioModal,
  buildThemeStudioExportVariablesCss,
} from "./components/theme-studio";
import { initFloatingToolbars } from "./editor/extensions/floating-toolbars";
import { initSmartPaste } from "./editor/extensions/smart-paste";
import {
  setActiveDocumentPath,
  setViewDocumentPath,
  clearImageCache,
  stripInlineMarkdown,
  restoreFoldState,
} from "./editor/extensions/live-preview";
import { highlightCodeBlockToHtml } from "./editor/extensions/code-highlighter";
import { forceRefreshEffect } from "./editor/extensions/refresh-effect";
import { initFindReplace, FindReplaceController } from "./components/find-replace";
import { undo, redo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { pulseSearchMatch } from "./editor/extensions/search-highlighter";
import { showSaveConfirmDialog, showToast } from "./components/save-dialog";
import { conflictCopyName, showSaveConflictDialog } from "./components/save-conflict";
import { isTableDelimiter } from "./editor/extensions/table-editor";
import {
  saveRecoverySnapshot,
  clearRecoverySnapshot,
  checkAndPromptRecovery,
  TextDeltaPayload,
} from "./components/auto-recovery";
import { TabsManager, DocumentTab } from "./components/tabs-manager";
import {
  registerWikiWorkspaceProvider,
  BacklinksController,
  parseWikiLinksInLine,
  fetchTransclusionSectionContent,
} from "./editor/extensions/wiki-link";
import { navigateToAnchor } from "./editor/extensions/anchor-navigator";
import {
  openKnowledgeGraphModal,
  renderSidebarTagsCloud,
} from "./components/knowledge-graph";
import {
  openTimeMachineModal,
} from "./components/time-machine";
import {
  copyForWeChatOrZhihu,
  exportWordDocument,
  openSharePosterModal,
  openPdfExportModal,
} from "./components/publisher-export";
import { renderMarkdownDocumentToHtml } from "./editor/markdown-ast-renderer";
import { quillaPluginRegistry } from "./editor/plugin-system";


const INITIAL_DEMO_DOC = `---
title: Quilla (羽墨) v0.15.0 全景工作台指南
author: Quilla Studio
tags: [Markdown, 双链知识库, 无限白板, 幻灯片演示, 效率工具/写作]
version: 0.15.0
---

# 欢迎使用 Quilla (羽墨) v0.15.0


这是一个基于 **Rust + Tauri v2 + CodeMirror 6 Lezer AST** 打造的极速、现代化的 Markdown 所见即所得编辑器与本地知识库系统。支持内联标签如 #知识管理/双链笔记 与 #Markdown写作（点击标签可直接在侧边栏聚合检索）。

内置 **墨观（Inkstone）** 中国风主题——玄墨 / 宣纸 / 沧海 / 青瓷等六个变体，色值取自 526 个中国传统色，遵循「红做记号、青做动作」的配色伦理；点击底部状态栏的「主题」即可在卡片式面板中切换，也可跟随系统深浅色自动换房间。

> [!TIP] Quilla v0.15.0 核心演进与生产力跃升
> - **同文档左右分屏**：两个视图同步编辑，可独立定位、折叠，并按行对齐滚动。
> - **第一阶段 · 统一词法与独立多实例分屏**：全新 \`inline-tokenizer.ts\` 统一双端内联词法解析并内置中文数字区间（如 1~2周、3~6个月）3 层边界守卫；分屏状态与文档路径迁入 CodeMirror \`StateField\` 实现真正的多实例隔离。
> - **第二阶段 · 表格深层增强、多卡自动切片与 PDF 矢量书签**：支持表格列宽拖拽比例持久化与 \`Shift+Enter\` 可视化多行软回车；海报长图新增 ` + "`375px / 430px`" + ` 手机视口及 **小红书 3:4 / 朋友圈 9:16 多卡片自动分页切片**；PDF 导出自动注入 H1~H6 原生可折叠目录书签。
> - **第三阶段 · 增量全文检索引擎、块级双向同步与主题工作坊**：Rust 倒排分词与 Bigram 增量检索引擎实现毫秒级检索与 \`#标签\` 组合过滤；支持 \`![[笔记#^block-id]]\` 块级嵌入原位双向同步编辑；内置 **主题与排版预设工作坊（Theme Studio）**。

---

## 体验 1：章节折叠、块级双向同步嵌入与悬挂缩进列表

点击任意标题右侧的折叠图标（或通过大纲右键菜单）即可收起整章正文。您还可以使用 \`![[#体验 4：一体式代码块卡片与数学公式]]\` 或块 ID \`![[#^core-arch]]\` 在任意位置实时嵌入并双向同步编辑内容：

![[#体验 4：一体式代码块卡片与数学公式]]

1. 一级核心架构：Rust Ropey 增量缓冲 + CodeMirror 6 Lezer 语法树，支持多行自动换行后的完美悬挂缩进对齐 ^core-arch
2. 多级列表智能编号（在任意层级按 \`Tab\` / \`Shift+Tab\` 自动归零并重排后续序号，光标始终精准落于文本右侧）：
   1. 子级列表项自动从 \`1.\` 独立起算，软换行时文字左边缘严格对齐首行正文起点
   2. 按 \`Alt + ↑/↓\` 可整块上下移动，按 \`Ctrl + D\` 一键克隆当前块
3. 可视化交互表格（支持拖拽列宽按比例同步导出、拖拽行列换位与 \`Shift+Enter\` 单元格内直接多行换行）：

| 模块名称 | 核心技术 | 关键特性 | 性能指标 |
| :--- | :---: | :--- | ---: |
| Unified Tokenizer | 3-Layer Lexical Guard | 根除 \`1~2周...3~6个月\` 误判与双端差异 | 100% 一致 |
| Carousel & PDF | 3:4 / 9:16 Slicer + Outlines | 小红书多图自动切片 + PDF 原生目录书签 | 出版级 |
| Incremental FTS | Inverted Bigram + Block Sync | 毫秒级增量检索 + \`![[#^block-id]]\` 双向同步 | < 1ms |
| Theme Studio | Live CSS Variables | 字号缩放 / 段距 / 主题色 / 水印签名微调 | 实时预览 |

---

## 体验 2：GitHub 风格 Callout 高亮卡片

> [!NOTE] 笔记与提示 (Note / Tip / Important / Warning / Caution)
> 光标移出时自动渲染为带四周边框、矢量图标与主题色的精致卡片，点击头部或移入首行即可原位修改类型与标题。

> [!WARNING] 多渠道一键发布与主题工作坊
> 按 \`Ctrl+Shift+T\` 打开 **「主题与排版预设工作坊」** 定制专属模板，或点击主菜单导出 **手机窄屏长图 / 小红书多图卡片**！

---

## 体验 3：Mermaid 流程图渲染 (实时边写边预览)

\`\`\`mermaid
flowchart LR
    Start["Quilla v0.15.0"] --> Phase1["统一词法解析 & 独立多实例分屏"]
    Start --> Phase2["表格列宽持久化 & 小红书多卡切片 & PDF书签"]
    Start --> Phase3["增量全文检索 & 块级双向同步 & 主题工作坊"]
\`\`\`

---

## 体验 4：一体式代码块卡片与数学公式

\`\`\`rust
fn main() {
    println!("Hello, Quilla (羽墨) v0.15.0!");
    let rope = ropey::Rope::from_str("支持代码块一键折叠、自动缩进格式化与点击左侧行号整行选中");
    println!("文档字符数: {}", rope.len_chars());
}
\`\`\`

- 质能方程：$E = mc^2$，欧拉恒等式：$e^{i\\pi} + 1 = 0$，化学分子式：$\text{H}_2\text{O}$（或下标 H~2~O 与上标 x^2^）
- 高斯正态分布积分公式：
$$
\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}
$$
`;

function sanitizeHref(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^(javascript:|vbscript:|data:text\/html)/i.test(trimmed)) {
    return "#";
  }
  return trimmed;
}

class App {
  private currentFilePath: string | null = null;
  private currentWorkspaceRoot: string | null = null;
  private workspaceFileCache: Array<{ path: string; name: string; stem: string }> = [];
  private isModified: boolean = false;
  private savedContent: string = INITIAL_DEMO_DOC;
  private loadSequence: number = 0;
  private editorView: EditorView | null = null;
  private findReplaceCtrl: FindReplaceController | null = null;
  private tabsManager: TabsManager | null = null;
  private backlinksCtrl: BacklinksController | null = null;
  private currentHeadings: OutlineHeading[] = [];
  private autoSaveTimer: any = null;
  private pendingTabSaves = new Set<string>();
  private saveConflicts = new WeakMap<DocumentTab, string>();
  private searchSequence = 0;
  private workspaceSequence = 0;
  private workspaceSwitchPending = false;
  private workspaceRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private isClosingConfirmationOpen = false;
  private allowWindowUnload = false;
  private searchCaseSensitive: boolean = false;
  private searchDebounceTimer: any = null;
  private lastSelfSaveInfo: { path: string; timestamp: number } = { path: "", timestamp: 0 };

  async init() {
    applyPreferencesToDOM();
    applyThemeStudioToDOM();
    themeLoader.init();

    initTitlebar({
      onClose: () => this.handleWindowClose(),
    });

    document.getElementById("w-settings")?.addEventListener("click", () => {
      openPreferencesModal();
    });
    document.getElementById("w-graph-btn")?.addEventListener("click", () => {
      this.openKnowledgeGraph();
    });
    document.getElementById("w-history-btn")?.addEventListener("click", () => {
      this.openTimeMachine();
    });
    document.getElementById("footer-save-status")?.addEventListener("click", () => {
      const tab = this.tabsManager?.getActiveTab();
      if (tab && this.hasSaveConflict(tab)) void this.reviewSaveConflict(tab, true);
      else this.openTimeMachine();
    });

    this.initSidebarResizer();
    this.initSidebarTabs();
    this.initSidebarActions();

    // 注册 [[Wiki Links]] 工作区上下文提供器
    registerWikiWorkspaceProvider({
      getWorkspaceRoot: () => this.currentWorkspaceRoot,
      getActiveFilePath: () => this.currentFilePath,
      getWorkspaceMarkdownFiles: async () => {
        if (this.workspaceFileCache.length > 0) {
          return this.workspaceFileCache;
        }
        return this.refreshWorkspaceMarkdownIndex();
      },
      onOpenWikiTarget: async (filePath, headingAnchor) => {
        const loaded = await this.loadFile(filePath);
        if (loaded && headingAnchor && this.editorView) {
          setTimeout(() => {
            if (this.editorView) {
              navigateToAnchor(this.editorView, headingAnchor);
            }
          }, 50);
        }
      },
      onCreateAndOpenWikiFile: async (targetName, headingAnchor) => {
        if (!this.currentWorkspaceRoot) {
          showToast("请先打开工作区文件夹以创建双链笔记", "info");
          return;
        }
        const cleanName = targetName.replace(/[\\/:*?"<>|]/g, "_").trim();
        const fileName = cleanName.toLowerCase().endsWith(".md")
          ? cleanName
          : `${cleanName}.md`;
        const sep = this.currentWorkspaceRoot.includes("\\") ? "\\" : "/";
        const fullPath = `${this.currentWorkspaceRoot.replace(/[\\/]+$/, "")}${sep}${fileName}`;
        const initialHeading = headingAnchor ? `\n\n## ${headingAnchor}\n\n` : "\n\n";
        const initialMd = `# ${cleanName.replace(/\.md$/i, "")}${initialHeading}`;
        try {
          await invoke("save_file_content", {
            path: fullPath,
            content: initialMd,
          });
          await this.loadWorkspace(this.currentWorkspaceRoot, true);
          await this.loadFile(fullPath);
          showToast(`已自动创建并打开笔记：${fileName}`, "success");
        } catch (err) {
          showToast(`创建双链笔记失败: ${err}`, "error");
        }
      },
      onFilterByTag: (tag: string) => {
        document.body.classList.add("pin-outline");
        document.getElementById("tab-search")?.click();
        const searchInput = document.getElementById(
          "workspace-search-input"
        ) as HTMLInputElement | null;
        if (searchInput) {
          searchInput.value = `#${tag}`;
          this.performSearch(`#${tag}`);
        }
      },
      onSearchTag: (tag: string) => {
        document.body.classList.add("pin-outline");
        document.getElementById("tab-search")?.click();
        const searchInput = document.getElementById(
          "workspace-search-input"
        ) as HTMLInputElement | null;
        if (searchInput) {
          searchInput.value = `#${tag}`;
          this.performSearch(`#${tag}`);
        }
      },
      onOpenGraphModal: () => {
        this.openKnowledgeGraph();
      },
    });

    // 监听反向链接面板知识图谱按钮与全局标签点击事件
    window.addEventListener("quilla-open-graph-view", () => {
      this.openKnowledgeGraph();
    });
    window.addEventListener("quilla-filter-by-tag", (e: any) => {
      const tag = e.detail?.tag;
      if (!tag) return;
      document.body.classList.add("pin-outline");
      document.getElementById("tab-search")?.click();
      const searchInput = document.getElementById(
        "workspace-search-input"
      ) as HTMLInputElement | null;
      if (searchInput) {
        searchInput.value = `#${tag}`;
        this.performSearch(`#${tag}`);
      }
    });

    const writeContainer = document.getElementById("write")!;
    this.editorView = createEditor(writeContainer, INITIAL_DEMO_DOC, {
      onImmediateDocTransaction: (tr) => this.tabsManager?.handlePrimaryImmediateTransaction(tr),
      onChange: (content, deltas) => this.handleContentChange(content, deltas),
      onStatsUpdate: (words, chars) => this.updateStats(words, chars),
      onOutlineUpdate: (headings) => this.updateOutline(headings),
      onCursorLineChange: (line) => {
        const outlineContainer = document.getElementById("outline-content");
        syncActiveOutlineHeading(outlineContainer, this.currentHeadings, line);
      },
      onOpenFile: (filePath) => this.loadFile(filePath),
      onOpenWorkspace: (dirPath) => this.loadWorkspace(dirPath),
    });

    // 初始化多文档标签栏与左右分屏控制器
    this.tabsManager = new TabsManager({
      getPrimaryView: () => this.editorView,
      onActiveTabChanged: (tab) => this.syncFromActiveTab(tab),
      onTabCloseConfirm: async (tab) => {
        if (!tab.isModified) return "discard";
        this.tabsManager?.activateTab(tab.id);
        return this.confirmDiscardOrSave(tab);
      },
      onNewBlankTabRequest: () => {
        this.newFile();
      },
      onOpenFileRequest: (filePath) => {
        this.loadFile(filePath);
      },
      onOpenWorkspaceRequest: (folderPath) => { void this.loadWorkspace(folderPath); },
      onSaveTabRequest: async (tab) => {
        if (this.tabsManager && tab.id !== this.tabsManager.getActiveTab()?.id) {
          this.tabsManager.activateTab(tab.id);
        }
        await this.saveFile(false, tab);
      },
      onSaveTabAsRequest: async (tab) => {
        if (this.tabsManager && tab.id !== this.tabsManager.getActiveTab()?.id) {
          this.tabsManager.activateTab(tab.id);
        }
        await this.saveFileAs(tab);
      },
      onOpenInNewWindowRequest: async (tab) => {
        await this.openTabInNewWindow(tab);
      },
      onSecondaryDocChanged: (tab, content) => {
        saveRecoverySnapshot(tab.filePath, content, tab.title, undefined, tab.id);
      },
      onStatsUpdate: (words, chars) => this.updateStats(words, chars),
      onOutlineUpdate: (headings) => this.updateOutline(headings),
    });
    this.tabsManager.init(null, "未命名.md", INITIAL_DEMO_DOC);

    // 注册大纲右键菜单编辑器获取器
    registerOutlineEditorGetter(() => this.tabsManager?.getFocusedView() || this.editorView);

    // 初始化底部 [[Wiki Links]] 反向链接面板
    const writeWrapper = document.getElementById("write-wrapper");
    if (writeWrapper) {
      this.backlinksCtrl = new BacklinksController(writeWrapper, (filePath, line, targetName) => {
        this.loadFile(filePath).then((ok) => {
          if (ok && this.editorView) {
            pulseSearchMatch(this.editorView, line, targetName);
          }
        });
      });
    }

    setAssetCleanupContext(() => {
      const tabs = this.tabsManager;
      tabs?.snapshotActiveTabState();
      return {
        workspaceRoot: this.currentWorkspaceRoot,
        filePath: this.currentFilePath,
        hasDirtyTabs: this.pendingTabSaves.size > 0 ||
          (tabs?.getAllTabs().some((tab) => tab.isModified) ?? this.isModified),
      };
    });
    this.findReplaceCtrl = initFindReplace(this.editorView, () => this.tabsManager?.getFocusedView() || this.editorView!);

    const quickOpen = initQuickOpen({
      onOpenFile: (filePath) => this.loadFile(filePath),
      getWorkspaceFiles: async () => {
        const list = await this.refreshWorkspaceMarkdownIndex();
        return list.map((f) => f.path);
      },
    });

    initStatsPopover(this.editorView, () => this.tabsManager?.getFocusedView() || this.editorView!);
    initFloatingToolbars(this.editorView, (filePath) => this.loadFile(filePath));
    initSmartPaste(this.editorView);

    // 监听偏好设置与主题工作坊变更并实时刷新编辑器装饰器与自动保存策略
    onPreferencesChange(() => {
      if (this.editorView) {
        this.editorView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
      const secView = this.tabsManager?.getSecondaryView();
      if (secView) {
        secView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
      this.setupAutoSaveTimer();
    });
    window.addEventListener("app-theme-changed", () => {
      if (this.editorView) {
        this.editorView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
      const secView = this.tabsManager?.getSecondaryView();
      if (secView) {
        secView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
    });
    window.addEventListener("quilla-theme-studio-changed", () => {
      if (this.editorView) {
        this.editorView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
      const secView = this.tabsManager?.getSecondaryView();
      if (secView) {
        secView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
      }
    });
    this.setupAutoSaveTimer();

    // 窗口失焦自动保存 (当偏好设置为 onBlur 时)
    window.addEventListener("blur", () => {
      const prefs = getPreferences();
      if (prefs.autoSaveMode === "onBlur" && this.isModified && this.currentFilePath) {
        this.saveFile(true);
      }
    });

    // 监听系统双击 .md 文件热唤起与单实例转发事件 (Single-Instance IPC / macOS RunEvent::Opened)
    const openExternal = async (path: string, restoreWorkspace = false) => {
      if (typeof path !== "string" || !path.trim()) return;
      const isDir = await invoke<boolean>("check_is_directory", { path }).catch(() => false);
      if (isDir) {
        await this.loadWorkspace(path).catch(() => {});
        return;
      }
      if (restoreWorkspace) {
        const lastWorkspace = localStorage.getItem("typora_last_workspace");
        if (lastWorkspace) await this.loadWorkspace(lastWorkspace, true).catch(() => {});
      }
      await this.loadFile(path);
      if (!this.currentWorkspaceRoot) {
        const parentDir = path.replace(/[\\/][^\\/]+$/, "");
        if (parentDir && parentDir !== path) {
          await this.loadWorkspace(parentDir, true).catch(() => {});
        }
      }
    };
    // Serialize multi-selection, including launches received during initial loading.
    // Starting two reads concurrently makes the latest-read guard discard a valid open.
    let releaseExternal!: () => void;
    let externalTail = new Promise<void>((resolve) => { releaseExternal = resolve; });
    await listen<string | string[]>("quilla-open-external-file", (event) => {
      const paths = Array.isArray(event.payload) ? event.payload : [event.payload];
      for (const path of paths) {
        externalTail = externalTail.then(() => openExternal(path)).catch((error) => {
          console.warn("打开外部文件失败:", error);
        });
      }
    }).catch(() => {});

    // 监听来自多窗口状态总线的实时保存广播 (Multi-Window State Bus)
    // 严格过滤当前窗口自己发出的保存事件，彻底根治按 Ctrl+S 保存时重置 EditorState 导致的页面乱跳 (Bug #4)
    listen<{ path: string; sourceWindow: string }>(
      "quilla-cross-window-file-saved",
      async (event) => {
        const savedPath = event.payload?.path;
        if (!savedPath) return;
        const currentWinLabel =
          (window as any).__TAURI_METADATA__?.__currentWindow?.label ||
          (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ||
          "";
        if (currentWinLabel && event.payload?.sourceWindow === currentWinLabel) {
          return;
        }
        const normSaved = pathKey(savedPath);
        if (
          !currentWinLabel && normSaved === this.lastSelfSaveInfo.path &&
          Date.now() - this.lastSelfSaveInfo.timestamp < 2500
        ) {
          return;
        }
        try {
          const diskContent = await invoke<string>("read_file_content", {
            path: savedPath, readOnly: true,
          });
          if (this.tabsManager?.getAllTabs().some((tab) =>
            tab.filePath && pathKey(tab.filePath) === normSaved && this.pendingTabSaves.has(tab.id)
          )) return;
          this.tabsManager?.syncExternalFileSaved(savedPath, diskContent);
          for (const tab of this.tabsManager?.getAllTabs() ?? []) {
            if (!tab.filePath || pathKey(tab.filePath) !== normSaved) continue;
            if (tab.savedContent === diskContent) this.saveConflicts.delete(tab);
            else this.noteSaveConflict(tab, true);
          }
          const activeTab = this.tabsManager?.getActiveTab();
          if (activeTab?.filePath && pathKey(activeTab.filePath) === normSaved) {
            this.savedContent = activeTab.savedContent;
            this.handleContentChange(this.tabsManager!.getTabDocument(activeTab).toString());
          }
        } catch {
          // ignore
        }
      }
    ).catch(() => {});

    // 监听来自 Rust WorkspaceWatcher 的工作区与当前文件外部磁盘变动事件
    listen<{ paths: string[]; kind: string }>("workspace-fs-changed", async (event) => {
      const watchedRoot = this.currentWorkspaceRoot;
      if (watchedRoot) {
        clearTimeout(this.workspaceRefreshTimer);
        this.workspaceRefreshTimer = setTimeout(() => {
          if (this.currentWorkspaceRoot === watchedRoot && !this.workspaceSwitchPending) {
            void this.loadWorkspace(watchedRoot, true, true);
          }
        }, 240);
      }
      if (this.currentFilePath && event.payload?.paths) {
        const normActive = pathKey(this.currentFilePath);
        const isCurrentModifiedExternally = event.payload.paths.some(
          (p) => pathKey(p) === normActive
        );
        if (isCurrentModifiedExternally && event.payload.kind === "modify") {
          try {
            const capturedTab = this.tabsManager?.getActiveTab();
            const diskContent = await invoke<string>("read_file_content", {
              path: this.currentFilePath, readOnly: true,
            });
            if (!this.currentFilePath || pathKey(this.currentFilePath) !== normActive ||
                this.tabsManager?.getActiveTab() !== capturedTab ||
                (capturedTab && this.pendingTabSaves.has(capturedTab.id))) return;
            const currentDoc = this.editorView?.state.doc.toString() || "";
            if (capturedTab && diskContent === capturedTab.savedContent) {
              if (this.saveConflicts.delete(capturedTab)) this.updateSaveStatus(capturedTab);
              return;
            }
            if (capturedTab && documentTextMatches(currentDoc, diskContent)) {
              this.finishTabSave(capturedTab, this.currentFilePath, diskContent);
            } else if (capturedTab) {
              if (documentTextMatches(currentDoc, this.savedContent) && this.editorView) {
                this.saveConflicts.delete(capturedTab);
                this.savedContent = diskContent;
                const prevScroll = this.editorView.scrollDOM.scrollTop;
                const prevHead = Math.min(
                  this.editorView.state.selection.main.head,
                  diskContent.length
                );
                this.editorView.dispatch({
                  changes: { from: 0, to: currentDoc.length, insert: diskContent },
                  selection: { anchor: prevHead },
                });
                this.editorView.scrollDOM.scrollTop = prevScroll;
                this.tabsManager?.updateActiveTabSavedMeta(
                  this.currentFilePath,
                  this.currentFilePath.split(/[\\/]/).pop() || "未命名.md",
                  diskContent
                );
                showToast("外部文件已更新，内容已自动同步", "info");
              } else {
                this.noteSaveConflict(capturedTab, true);
              }
            }
          } catch {
            // ignore
          }
        }
      }
    }).catch(() => {});

    document.getElementById("footer-toggle-sidebar")?.addEventListener("click", () => {
      document.body.classList.toggle("pin-outline");
    });

    const toggleSourceBtn = document.getElementById("footer-toggle-source");
    const toggleSourceMode = () => {
      const isSource = document.body.classList.toggle("source-mode");
      if (toggleSourceBtn) {
        toggleSourceBtn.classList.toggle("active-mode", isSource);
        const labelSpan = toggleSourceBtn.querySelector(".footer-btn-label");
        if (labelSpan) {
          labelSpan.textContent = isSource ? "实时预览" : "源码模式";
        } else {
          toggleSourceBtn.innerHTML = isSource ? "&lt;/&gt; 实时预览" : "&lt;/&gt; 源码模式";
        }
      }
      const activeView = this.tabsManager?.getFocusedView() || this.editorView;
      if (activeView) {
        activeView.dispatch({
          effects: forceRefreshEffect.of(true),
        });
        activeView.focus();
      }
    };
    toggleSourceBtn?.addEventListener("click", toggleSourceMode);

    const typewriterBtn = document.getElementById("footer-toggle-typewriter");
    const focusBtn = document.getElementById("footer-toggle-focus");

    const syncModeButtons = () => {
      const targetView = this.tabsManager?.getFocusedView() || this.editorView;
      if (targetView) {
        const isTW = isTypewriterModeActive(targetView);
        const isFC = isFocusModeActive(targetView);
        if (typewriterBtn) {
          typewriterBtn.classList.toggle("active-mode", isTW);
          typewriterBtn.title = isTW ? "打字机模式 (已开启, 按 F9 关闭)" : "打字机模式 (F9)";
        }
        if (focusBtn) {
          focusBtn.classList.toggle("active-mode", isFC);
          focusBtn.title = isFC ? "专注模式 (已开启, 按 F8 关闭)" : "专注模式 (F8)";
        }
      }
    };

    const toggleTW = () => {
      const targetView = this.tabsManager?.getFocusedView() || this.editorView;
      if (targetView) {
        toggleTypewriterMode(targetView);
        syncModeButtons();
        targetView.focus();
      }
    };

    const toggleFC = () => {
      const targetView = this.tabsManager?.getFocusedView() || this.editorView;
      if (targetView) {
        toggleFocusMode(targetView);
        syncModeButtons();
        targetView.focus();
      }
    };

    typewriterBtn?.addEventListener("click", toggleTW);
    focusBtn?.addEventListener("click", toggleFC);
    syncModeButtons();

    const themeBtn = document.getElementById("footer-theme-selector");
    themeBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showThemePicker(e);
    });

    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        toggleSourceMode();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        document.body.classList.toggle("pin-outline");
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        openThemeStudioModal();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        this.openKnowledgeGraph();
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        this.openTimeMachine();
      } else if (e.key === "F9") {
        e.preventDefault();
        toggleTW();
      } else if (e.key === "F8") {
        e.preventDefault();
        toggleFC();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n" && !e.shiftKey) {
        e.preventDefault();
        this.newFile();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n" && e.shiftKey) {
        e.preventDefault();
        this.createNewWindow();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !e.shiftKey) {
        e.preventDefault();
        this.saveFile();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && e.shiftKey) {
        e.preventDefault();
        this.saveFileAs();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o" && !e.shiftKey) {
        e.preventDefault();
        this.promptOpenFile();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        this.printDocument();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        const targetView = this.tabsManager?.getFocusedView() || this.editorView;
        if (targetView && targetView.hasFocus) {
          return;
        }
        const active = document.activeElement as HTMLElement;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.isContentEditable)
        ) {
          return;
        }
        if (targetView) {
          e.preventDefault();
          undo(targetView);
        }
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        const targetView = this.tabsManager?.getFocusedView() || this.editorView;
        if (targetView && targetView.hasFocus) {
          return;
        }
        const active = document.activeElement as HTMLElement;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.isContentEditable)
        ) {
          return;
        }
        if (targetView) {
          e.preventDefault();
          redo(targetView);
        }
      }
    });

    initMenus(this.editorView, {
      getActiveView: () => this.tabsManager?.getFocusedView() || this.editorView!,
      onNewFile: () => this.newFile(),
      onNewWindow: () => this.createNewWindow(),
      onOpenFile: () => this.promptOpenFile(),
      onOpenFileByPath: (filePath) => this.loadFile(filePath),
      onOpenFolder: () => this.openWorkspaceFolder(),
      onSaveFile: () => this.saveFile(),
      onSaveFileAs: () => this.saveFileAs(),
      onOpenTimeMachine: () => this.openTimeMachine(),
      onOpenKnowledgeGraph: () => this.openKnowledgeGraph(),
      onOpenThemeStudio: () => openThemeStudioModal(),
      onCopyWeChatHtml: () => this.handleCopyWeChatHtml(),
      onExportWordDoc: () => this.handleExportWordDoc(),
      onExportSharePoster: () => this.handleExportSharePoster(),
      onToggleSidebar: () => document.body.classList.toggle("pin-outline"),
      onToggleSourceMode: toggleSourceMode,
      onToggleTypewriterMode: toggleTW,
      onToggleFocusMode: toggleFC,
      onSwitchTheme: (theme) => {
        themeLoader.setTheme(theme);
      },
      onExportHtml: () => this.exportHtml(),
      onPrint: () => this.printDocument(),
      onQuickOpen: () => quickOpen.open(),
    });

    window.addEventListener("beforeunload", (e) => {
      const anyDirty =
        this.isModified || (this.tabsManager?.getAllTabs().some((t) => t.isModified) ?? false);
      if (anyDirty && !this.allowWindowUnload) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    // 全文搜索：支持输入防抖实时检索、回车立即检索及大小写敏感切换
    const searchInput = document.getElementById("workspace-search-input") as HTMLInputElement;
    const searchCaseBtn = document.getElementById("workspace-search-case-btn");

    searchCaseBtn?.addEventListener("click", () => {
      this.searchCaseSensitive = !this.searchCaseSensitive;
      searchCaseBtn.classList.toggle("active", this.searchCaseSensitive);
      if (searchInput && searchInput.value.trim()) {
        this.performSearch(searchInput.value.trim());
      }
    });

    searchInput?.addEventListener("input", () => {
      clearTimeout(this.searchDebounceTimer);
      ++this.searchSequence;
      const val = searchInput.value.trim();
      if (!val) {
        const resultsContainer = document.getElementById("workspace-search-results");
        const metaEl = document.getElementById("workspace-search-meta");
        if (resultsContainer) resultsContainer.innerHTML = "";
        if (metaEl) metaEl.classList.add("hidden");
        return;
      }
      this.searchDebounceTimer = setTimeout(() => {
        this.performSearch(val);
      }, 220);
    });

    searchInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        clearTimeout(this.searchDebounceTimer);
        this.performSearch(searchInput.value.trim());
      }
    });

    const isNewWin = await invoke<boolean>("is_blank_new_window").catch(() => false);
    const cliFiles = await invoke<string[]>("get_cli_open_files").catch(() => []);

    const urlParams = new URLSearchParams(window.location.search);
    const urlTransfer = urlParams.get("transfer");
    const urlOpen = urlParams.get("open");
    const urlNew = urlParams.get("new");

    if (urlTransfer) {
      const transferKey = `quilla_window_transfer_${urlTransfer}`;
      const rawTransfer = localStorage.getItem(transferKey);
      if (rawTransfer) {
        try {
          const payload = JSON.parse(rawTransfer);
          const active = this.tabsManager?.getActiveTab();
          if (active && this.editorView) {
            active.filePath = payload.filePath || null;
            active.title = payload.title || "未命名.md";
            active.savedContent = payload.savedContent ?? "";
            active.isModified = Boolean(payload.isModified);
            active.foldSnapshot = payload.foldSnapshot;
            restoreFoldState(active.foldSnapshot, this.editorView);
            active.editorState = createEditorStateForView(
              this.editorView,
              payload.content ?? ""
            );
            this.editorView.setState(active.editorState);
            setViewDocumentPath(this.editorView, active.filePath);
            this.tabsManager?.renderTabs();
            this.syncFromActiveTab(active);
            if (active.isModified) {
              saveRecoverySnapshot(active.filePath, payload.content ?? "", active.title, undefined, active.id);
            }
            localStorage.setItem(transferKey + "::ack", "1");
          }
        } catch (e) {
          console.warn("解析跨窗口标签迁移数据失败:", e);
        }
      }
    } else if (cliFiles.length || urlOpen) {
      const targets = cliFiles.length ? cliFiles : [urlOpen!];
      for (const [index, path] of targets.entries()) {
        await openExternal(path, index === 0).catch((error) => {
          console.warn("打开启动文件失败:", error);
        });
      }
    } else if (isNewWin || urlNew === "1") {
      const active = this.tabsManager?.getActiveTab();
      if (active && this.editorView) {
        active.filePath = null;
        active.title = "未命名.md";
        active.savedContent = "";
        active.isModified = false;
        active.editorState = createEditorStateForView(this.editorView, "");
        this.editorView.setState(active.editorState);
        setViewDocumentPath(this.editorView, null);
        this.tabsManager?.renderTabs();
        this.syncFromActiveTab(active);
      } else {
        await this.newFile();
      }
    } else {
      const lastWorkspace = localStorage.getItem("typora_last_workspace");
      if (lastWorkspace) {
        await this.loadWorkspace(lastWorkspace).catch(() => {
          this.closeWorkspace();
        });
      } else {
        this.closeWorkspace();
      }

      // 自动恢复上次打开的文档，若不存在或已被删除则优雅降级展示欢迎演示文档
      const lastFile = localStorage.getItem("typora_last_file");
      if (lastFile) {
        const loaded = await this.loadFile(lastFile, true);
        if (!loaded) {
          localStorage.removeItem("typora_last_file");
          setActiveDocumentPath(null);
          if (this.editorView) setViewDocumentPath(this.editorView, null);
          updateWindowTitle("未命名.md", false);
        }
      } else {
        setActiveDocumentPath(null);
        if (this.editorView) setViewDocumentPath(this.editorView, null);
        updateWindowTitle("未命名.md", false);
      }
    }

    releaseExternal();
    // 刷新侧边栏标签云
    this.refreshSidebarTags();

    // 当窗口由“新建独立窗口”、“标签页拖拽拆分”或“命令行打开指定文件”启动时，跳过全局崩溃快照弹窗 (Bug 3 修复)
    const isExplicitSpawn =
      isNewWin ||
      urlNew === "1" ||
      Boolean(urlTransfer) ||
      cliFiles.length > 0 ||
      Boolean(urlOpen);

    if (!isExplicitSpawn) {
      await checkAndPromptRecovery(async (snapshot) => {
        let diskContent = "";
        if (snapshot.filePath) {
          diskContent = await invoke<string>("read_file_content", { path: snapshot.filePath }).catch(() => "");
        }
        const tabs = this.tabsManager;
        const view = this.editorView;
        if (!tabs || !view) return;
        // A clean tab for this file can accept the draft. Never replace an
        // editor that received edits while the recovery banner was visible.
        const existing = snapshot.filePath ? tabs.getAllTabs().find((tab) =>
          tab.filePath && pathKey(tab.filePath) === pathKey(snapshot.filePath!)
        ) : undefined;
        if (existing) tabs.flushTabEdits(existing);
        const reuse = existing && documentTextMatches(tabs.getTabDocument(existing).toString(), existing.savedContent);
        const active = reuse ? existing : tabs.createNewBlankTab("");
        const path = existing && !reuse ? null : snapshot.filePath;
        if (reuse) tabs.activateTab(active.id);
        active.filePath = path;
        active.title = existing && !reuse ? `恢复：${snapshot.title}` : snapshot.title;
        active.savedContent = path ? diskContent : "";
        active.editorState = createEditorStateForView(view, snapshot.content);
        view.setState(active.editorState);
        active.isModified = !documentTextMatches(view.state.doc.toString(), active.savedContent);
        tabs.renderTabs();
        this.syncFromActiveTab(active);
        this.handleContentChange(snapshot.content);
        showToast("已恢复未保存的文档草稿", "success");
      });
    }
  }

  private refreshSidebarTags() {
    const tagsCloudEl = document.getElementById("workspace-tags-cloud");
    const docText = this.editorView?.state.doc.toString() || "";
    renderSidebarTagsCloud(tagsCloudEl, docText, (tag) => {
      const searchInput = document.getElementById(
        "workspace-search-input"
      ) as HTMLInputElement | null;
      if (searchInput) {
        searchInput.value = `#${tag}`;
        this.performSearch(`#${tag}`);
      }
    });
  }

  private openKnowledgeGraph() {
    const activeTab = this.tabsManager?.getActiveTab();
    const activeTitle =
      activeTab?.title ||
      (this.currentFilePath ? this.currentFilePath.split(/[\\/]/).pop()! : "未命名.md");
    openKnowledgeGraphModal({
      view: this.tabsManager?.getFocusedView() || this.editorView,
      activeFilePath: this.currentFilePath,
      activeTitle,
      hasWorkspace: Boolean(this.currentWorkspaceRoot),
      onOpenNote: async (pathOrName, exists) => {
        if (exists) {
          await this.loadFile(pathOrName);
        } else if (this.currentWorkspaceRoot) {
          const cleanName = pathOrName.replace(/[\\/:*?"<>|]/g, "_").trim();
          const fileName = cleanName.toLowerCase().endsWith(".md")
            ? cleanName
            : `${cleanName}.md`;
          const sep = this.currentWorkspaceRoot.includes("\\") ? "\\" : "/";
          const fullPath = `${this.currentWorkspaceRoot.replace(/[\\/]+$/, "")}${sep}${fileName}`;
          try {
            await invoke("save_file_content", {
              path: fullPath,
              content: `# ${cleanName.replace(/\.md$/i, "")}\n\n`,
            });
            await this.loadWorkspace(this.currentWorkspaceRoot, true);
            await this.loadFile(fullPath);
            showToast(`已创建并打开双链节点：${fileName}`, "success");
          } catch (e) {
            showToast(`创建节点失败: ${e}`, "error");
          }
        } else {
          showToast(`节点「${pathOrName}」尚未创建本地文件（请先打开工作区文件夹）`, "info");
        }
      },
    });
  }

  private openTimeMachine() {
    const focusedView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!focusedView) return;

    const filePath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const docTitle =
      focusedTab?.title ||
      (filePath ? filePath.split(/[\\/]/).pop()! : "未命名.md");

    openTimeMachineModal({
      view: focusedView,
      filePath,
      docTitle,
      onRestored: (newContent) => {
        if (focusedView === this.editorView) {
          this.handleContentChange(newContent);
        }
      },
    });
  }

  private async handleCopyWeChatHtml() {
    const targetView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!targetView) return;
    const docText = targetView.state.doc.toString();
    const docPath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const title = docPath
      ? docPath.split(/[\\/]/).pop()!.replace(/\.(md|markdown|txt)$/i, "")
      : focusedTab?.title.replace(/\.(md|markdown|txt)$/i, "") || "羽墨笔记";
    const bodyHtml = await this.renderMarkdownToHtmlBody(docText, docPath);
    await copyForWeChatOrZhihu(bodyHtml, title);
  }

  private async handleExportWordDoc() {
    const targetView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!targetView) return;
    const docText = targetView.state.doc.toString();
    const docPath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const title = docPath
      ? docPath.split(/[\\/]/).pop()!.replace(/\.(md|markdown|txt)$/i, "")
      : focusedTab?.title.replace(/\.(md|markdown|txt)$/i, "") || "document-export";
    const bodyHtml = await this.renderMarkdownToHtmlBody(docText, docPath);
    await exportWordDocument(bodyHtml, title);
  }

  private async handleExportSharePoster() {
    const targetView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!targetView) return;
    const docText = targetView.state.doc.toString();
    const docPath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const title = docPath
      ? docPath.split(/[\\/]/).pop()!.replace(/\.(md|markdown|txt)$/i, "")
      : focusedTab?.title.replace(/\.(md|markdown|txt)$/i, "") || "羽墨分享卡片";
    const bodyHtml = await this.renderMarkdownToHtmlBody(docText, docPath);
    const words = countMixedWords(docText);
    openSharePosterModal({
      bodyHtml,
      title,
      wordCount: words,
      charCount: docText.length,
    });
  }

  /**
   * 当通过多标签栏切换当前激活标签时，完整同步 App 状态、标题栏、文件树高亮、大纲、字数与反向链接
   */
  private syncFromActiveTab(tab: DocumentTab) {
    // Closing the last tab reuses its object for a new, untitled document.
    if (!tab.filePath) this.saveConflicts.delete(tab);
    this.currentFilePath = tab.filePath;
    this.savedContent = tab.savedContent;
    this.isModified = tab.isModified;
    clearImageCache();
    setActiveDocumentPath(tab.filePath);
    if (this.editorView) {
      setViewDocumentPath(this.editorView, tab.filePath);
    }
    if (tab.filePath) {
      localStorage.setItem("typora_last_file", tab.filePath);
    }

    updateWindowTitle(tab.title, tab.isModified);
    this.updateSaveStatus(tab);

    const treeContainer = document.getElementById("file-library-tree");
    syncActiveTreeItem(treeContainer, tab.filePath);

    if (this.editorView) {
      const state = this.editorView.state;
      this.updateStats(state.field(wordCountField), state.doc.length);
      this.updateOutline(extractOutlineHeadings(state.doc, state));
      this.editorView.focus();
    }

    this.findReplaceCtrl?.notifyDocChanged();
    this.backlinksCtrl?.refresh();
    if (document.getElementById("panel-search")?.classList.contains("active")) {
      this.refreshSidebarTags();
    }
  }

  private async refreshWorkspaceMarkdownIndex(): Promise<
    Array<{ path: string; name: string; stem: string }>
  > {
    if (!this.currentWorkspaceRoot) {
      this.workspaceFileCache = [];
      return [];
    }
    try {
      const res = await invoke<any[]>("list_workspace_files", {
        root: this.currentWorkspaceRoot,
      });
      const list: Array<{ path: string; name: string; stem: string }> = [];
      const traverse = (items: any[]) => {
        for (const item of items) {
          if (!item.is_dir && /\.(md|markdown|txt)$/i.test(item.name)) {
            list.push({
              path: item.path,
              name: item.name,
              stem: item.name.replace(/\.(md|markdown|txt)$/i, ""),
            });
          }
          if (item.children) traverse(item.children);
        }
      };
      traverse(res);
      this.workspaceFileCache = list;
      return list;
    } catch {
      return [];
    }
  }

  private setupAutoSaveTimer() {
    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    const prefs = getPreferences();
    if (prefs.autoSaveMode === "interval") {
      const ms = Math.max(5, prefs.autoSaveIntervalSec || 30) * 1000;
      this.autoSaveTimer = setInterval(() => {
        if (this.isModified && this.currentFilePath) {
          this.saveFile(true);
        }
      }, ms);
    }
  }

  private async createNewWindow(filePath?: string | null, transferId?: string | null): Promise<boolean> {
    try {
      await invoke("create_new_window", {
        filePath: filePath || null,
        transferId: transferId || null,
      });
      return true;
    } catch (err) {
      console.error("新建窗口失败:", err);
      showToast(`新建窗口失败: ${err}`, "error");
      return false;
    }
  }

  private async openTabInNewWindow(tab: DocumentTab) {
    const tabs = this.tabsManager;
    if (!tabs || this.pendingTabSaves.has(tab.id)) return;
    tabs.snapshotActiveTabState();
    const originalDoc = tabs.getTabDocument(tab);
    const path = tab.filePath;
    const transferId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const transferKey = `quilla_window_transfer_${transferId}`;
    this.pendingTabSaves.add(tab.id);
    try {
      localStorage.setItem(
        transferKey,
        JSON.stringify({
          filePath: path,
          title: tab.title,
          content: originalDoc.toString(),
          savedContent: tab.savedContent,
          isModified: tab.isModified,
          foldSnapshot: tab.foldSnapshot,
        })
      );
      if (!await this.createNewWindow(path, transferId)) return;
      const deadline = Date.now() + 5000;
      while (localStorage.getItem(transferKey + "::ack") !== "1" && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
      }
      const accepted = localStorage.getItem(transferKey + "::ack") === "1";
      if (accepted && tab.filePath === path && tabs.getTabDocument(tab) === originalDoc) {
        tabs.detachTabAfterTransfer(tab.id);
      } else {
        showToast("未移除原标签页，避免丢失未保存的修改", "info");
      }
    } catch {
      showToast("无法迁移标签页，原文档已保留", "error");
    } finally {
      this.pendingTabSaves.delete(tab.id);
      try {
        localStorage.removeItem(transferKey);
        localStorage.removeItem(transferKey + "::ack");
      } catch { /* original remains available */ }
    }
  }

  private initSidebarResizer() {
    const resizer = document.getElementById("sidebar-resizer");
    if (!resizer) return;

    const savedWidth = localStorage.getItem("typora_sidebar_width");
    if (savedWidth) {
      document.documentElement.style.setProperty("--sidebar-width", savedWidth);
    }

    let isResizing = false;

    resizer.addEventListener("mousedown", () => {
      isResizing = true;
      resizer.classList.add("resizing");
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
    });

    window.addEventListener("mousemove", (e) => {
      if (!isResizing) return;
      const clampedWidth = Math.max(180, Math.min(e.clientX, 550));
      document.documentElement.style.setProperty("--sidebar-width", `${clampedWidth}px`);
    });

    const stopSidebarResize = () => {
      if (!isResizing) return;
      isResizing = false;
      resizer.classList.remove("resizing");
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      const currentWidth = getComputedStyle(document.documentElement)
        .getPropertyValue("--sidebar-width")
        .trim();
      localStorage.setItem("typora_sidebar_width", currentWidth);
    };
    window.addEventListener("mouseup", stopSidebarResize);
    window.addEventListener("blur", stopSidebarResize);
  }

  private initSidebarTabs() {
    const tabs = ["files", "outline", "search"];
    tabs.forEach((tab) => {
      document.getElementById(`tab-${tab}`)?.addEventListener("click", () => {
        tabs.forEach((t) => {
          document.getElementById(`tab-${t}`)?.classList.remove("active");
          document.getElementById(`panel-${t}`)?.classList.remove("active");
        });
        document.getElementById(`tab-${tab}`)?.classList.add("active");
        document.getElementById(`panel-${tab}`)?.classList.add("active");
        if (tab === "search") {
          this.refreshSidebarTags();
          const searchInput = document.getElementById("workspace-search-input") as HTMLInputElement;
          searchInput?.focus();
        }
      });
    });
  }

  private initSidebarActions() {
    document.getElementById("open-folder-empty-btn")?.addEventListener("click", () => {
      this.openWorkspaceFolder();
    });

    document.getElementById("workspace-folder-trigger")?.addEventListener("click", () => {
      this.openWorkspaceFolder();
    });

    document.getElementById("sidebar-action-new-file")?.addEventListener("click", () => {
      this.createSidebarNewFile();
    });
    document.getElementById("sidebar-action-new-folder")?.addEventListener("click", () => {
      this.createSidebarNewFolder();
    });
    document.getElementById("sidebar-action-sort")?.addEventListener("click", () => {
      const nextSort = toggleTreeSortMode();
      this.refreshWorkspace();
      showToast(
        nextSort === "modified" ? "文件树已按最近修改时间排序" : "文件树已按名称 A-Z 排序",
        "info"
      );
    });
    document.getElementById("sidebar-action-refresh")?.addEventListener("click", () => {
      this.refreshWorkspace();
    });
    document.getElementById("sidebar-action-close")?.addEventListener("click", () => {
      this.closeWorkspace();
    });

    document.getElementById("sidebar-footer-new-file")?.addEventListener("click", () => {
      this.createSidebarNewFile();
    });
    document.getElementById("sidebar-footer-open-folder")?.addEventListener("click", () => {
      this.openWorkspaceFolder();
    });

    document.getElementById("outline-toggle-all-btn")?.addEventListener("click", () => {
      const outlineContainer = document.getElementById("outline-content");
      toggleAllOutlineFold(outlineContainer, this.currentHeadings);
    });
  }

  private async handleWindowClose() {
    if (this.isClosingConfirmationOpen) return;
    this.isClosingConfirmationOpen = true;
    try {
      this.tabsManager?.snapshotActiveTabState();
      const allTabs = [...(this.tabsManager?.getAllTabs() ?? [])];
      const discards = new Map<DocumentTab, ReturnType<TabsManager["getTabDocument"]>>();
      for (const tab of allTabs) {
        if (tab.isModified) {
          this.tabsManager?.activateTab(tab.id);
          const choice = await this.confirmDiscardOrSave(tab, false);
          if (choice === "cancel") return;
          if (choice === "discard" && this.tabsManager) {
            discards.set(tab, this.tabsManager.getTabDocument(tab));
          }
        }
      }
      this.tabsManager?.snapshotActiveTabState();
      if (this.tabsManager?.getAllTabs().some((tab) =>
        tab.isModified && discards.get(tab) !== this.tabsManager!.getTabDocument(tab)
      )) {
        showToast("关闭过程中还有新修改，请检查后再关闭", "info");
        return;
      }
      for (const tab of discards.keys()) clearRecoverySnapshot(tab.filePath, tab.id);
      this.allowWindowUnload = true;
      await invoke("window_close");
    } catch (e) {
      this.allowWindowUnload = false;
      console.error("关闭窗口失败:", e);
    } finally {
      this.isClosingConfirmationOpen = false;
    }
  }

  private async confirmDiscardOrSave(
    activeTab = this.tabsManager?.getActiveTab(), clearOnDiscard = true
  ): Promise<"save" | "discard" | "cancel"> {
    if (!activeTab || !this.tabsManager) return "discard";
    if (documentTextMatches(this.tabsManager.getTabDocument(activeTab).toString(), activeTab.savedContent)) {
      return "discard";
    }
    const fileName = activeTab.title;

    const choice = await showSaveConfirmDialog({ fileName });
    if (choice === "save") {
      const success = await this.saveFile(false, activeTab);
      return success ? "save" : "cancel";
    }
    if (choice === "discard" && clearOnDiscard) {
      clearRecoverySnapshot(activeTab.filePath, activeTab.id);
    }
    return choice;
  }

  private hasSaveConflict(tab: DocumentTab): boolean {
    return !!tab.filePath && this.saveConflicts.get(tab) === tab.filePath;
  }

  private updateSaveStatus(tab: DocumentTab, savedLabel = "已保存") {
    const status = document.getElementById("footer-save-status");
    if (!status || this.tabsManager?.getActiveTab() !== tab) return;
    const conflict = this.hasSaveConflict(tab);
    status.textContent = conflict ? "保存冲突 · 对比" : tab.isModified ? "● 未保存" : savedLabel;
    status.title = conflict ? "对比磁盘内容或另存副本" : "点击打开版本历史时间机器 (Ctrl+Alt+H)";
    status.classList.toggle("is-dirty", conflict || tab.isModified);
  }

  private noteSaveConflict(tab: DocumentTab, notify: boolean) {
    if (!tab.filePath) return;
    const first = !this.hasSaveConflict(tab);
    this.saveConflicts.set(tab, tab.filePath);
    this.updateSaveStatus(tab);
    if (notify && first) {
      const hint = this.tabsManager?.getActiveTab() === tab
        ? "点击底部的“对比”查看。" : "切回该标签后，点击底部的“对比”查看。";
      showToast(`“${tab.title}”有保存冲突，未覆盖原文件。${hint}`, "info", 4500);
    }
  }

  private async reviewSaveConflict(tab: DocumentTab, compareImmediately: boolean): Promise<boolean> {
    const tabs = this.tabsManager;
    const path = tab.filePath;
    if (!tabs || !path || !this.hasSaveConflict(tab) || this.pendingTabSaves.has(tab.id) ||
        document.querySelector(".ty-modal-overlay:not(.hidden), .ty-quick-open-overlay:not(.hidden)")) {
      return false;
    }
    const stillOpen = () => tab.filePath === path && tabs.getAllTabs().includes(tab);
    this.pendingTabSaves.add(tab.id);
    try {
      const choice = await showSaveConflictDialog({
        path,
        compareImmediately,
        getEditorText: () => stillOpen() ? tabs.getTabDocument(tab).toString() : null,
      });
      if (choice !== "copy" || !stillOpen()) return false;
    } finally {
      this.pendingTabSaves.delete(tab.id);
    }
    return this.saveFileAs(tab);
  }

  public async saveFile(silent: boolean = false, explicitTab?: DocumentTab): Promise<boolean> {
    const tabs = this.tabsManager;
    const tab = explicitTab ?? (silent ? tabs?.getActiveTab() : tabs?.getFocusedTab());
    if (!tab || !tabs || this.pendingTabSaves.has(tab.id)) return false;
    const path = tab.filePath;
    if (!path) return silent ? false : this.saveFileAs(tab);
    // A timer/blur must neither interrupt typing nor retry a known conflict.
    if (silent && this.hasSaveConflict(tab)) return false;
    tabs.flushTabEdits(tab);
    const expectedContent = tab.savedContent;
    const content = preserveDocumentEol(tabs.getTabDocument(tab).toString(), expectedContent);
    this.pendingTabSaves.add(tab.id);
    const isActive = () => tabs.getActiveTab()?.id === tab.id;
    if (isActive()) {
      const status = document.getElementById("footer-save-status");
      if (status) status.textContent = "保存中...";
    }
    try {
      this.lastSelfSaveInfo = { path: pathKey(path), timestamp: Date.now() };
      await invoke("save_file_content", { path, content, expectedContent });
      this.lastSelfSaveInfo = { path: pathKey(path), timestamp: Date.now() };
      // A rename/delete may have happened during the native write. Do not
      // reassign the old path or alter the active tab's state in that case.
      if (tab.filePath !== path || !tabs.getAllTabs().includes(tab)) return false;
      const clean = this.finishTabSave(tab, path, content, silent);
      quillaPluginRegistry.notifyDocumentSaved(path, content);
      if (isActive() && document.getElementById("panel-search")?.classList.contains("active")) {
        this.refreshSidebarTags();
      }
      return clean;
    } catch (err) {
      if (tab.filePath !== path || !tabs.getAllTabs().includes(tab)) return false;
      if (String(err).includes("QUILLA_FILE_CHANGED")) {
        const interactive = !silent && tabs.getFocusedTab() === tab;
        this.noteSaveConflict(tab, !interactive);
        if (!interactive) return false;
        this.pendingTabSaves.delete(tab.id);
        return await this.reviewSaveConflict(tab, false);
      }
      if (!silent) showToast(`保存文件失败: ${err}`, "error");
      if (isActive()) {
        const status = document.getElementById("footer-save-status");
        if (status) status.textContent = "保存失败";
      }
      return false;
    } finally {
      this.pendingTabSaves.delete(tab.id);
    }
  }

  private finishTabSave(
    tab: DocumentTab, path: string, content: string, silent = false,
    oldPath: string | null = path
  ): boolean {
    const tabs = this.tabsManager!;
    const title = path.split(/[\\/]/).pop() || "未命名.md";
    const currentContent = tabs.getTabDocument(tab).toString();
    this.saveConflicts.delete(tab);
    tabs.updateTabSavedMetaById(tab.id, path, title, content, !documentTextMatches(currentContent, content));
    if (oldPath !== path) clearRecoverySnapshot(oldPath, tab.id);
    if (tab.isModified) {
      saveRecoverySnapshot(path, currentContent, title, undefined, tab.id);
    } else {
      clearRecoverySnapshot(path, tab.id);
    }
    addRecentFile(path);
    if (tabs.getActiveTab()?.id === tab.id) {
      this.currentFilePath = path;
      this.savedContent = content;
      this.isModified = tab.isModified;
      localStorage.setItem("typora_last_file", path);
      updateWindowTitle(title, tab.isModified);
      this.updateSaveStatus(tab, silent ? "已自动保存" : "已保存");
    }
    return !tab.isModified;
  }

  public async saveFileAs(explicitTab?: DocumentTab): Promise<boolean> {
    const tabs = this.tabsManager;
    const tab = explicitTab ?? tabs?.getFocusedTab();
    if (!tab || !tabs || this.pendingTabSaves.has(tab.id)) return false;
    const oldPath = tab.filePath;
    const copyOnly = this.hasSaveConflict(tab);
    const stillOpen = () => tab.filePath === oldPath && tabs.getAllTabs().includes(tab);
    this.pendingTabSaves.add(tab.id);
    try {
      const selectedPath = await invoke<string | null>("select_save_file_path", {
        defaultName: copyOnly ? conflictCopyName(tab.title) : tab.title || "未命名.md",
      });
      if (!selectedPath || !stillOpen()) return false;
      const targetPath = selectedPath;
      if (oldPath && pathKey(oldPath) === pathKey(targetPath)) {
        if (copyOnly) {
          showToast("副本不能使用原文件路径，请选择新文件名", "info");
          return false;
        }
        this.pendingTabSaves.delete(tab.id);
        return await this.saveFile(false, tab);
      }
      tabs.flushTabEdits(tab);
      const currentOwner = tabs.getAllTabs().find(
        (other) => other !== tab && other.filePath && pathKey(other.filePath) === pathKey(targetPath)
      );
      if (currentOwner) {
        showToast("目标文件已在另一个标签页打开，请改用其他文件名", "info");
        return false;
      }

      const originalDoc = tabs.getTabDocument(tab);
      let content = originalDoc.toString();
      if (!oldPath && content.includes("quilla-unsaved")) {
        const tempImgRegex = /(!\[[^\]]*\]\()([^)\n]*quilla-unsaved[^)\n]*)(\))/g;
        const prefs = getPreferences();
        let match: RegExpExecArray | null;
        const assetPaths = new Map<string, string>();
        while ((match = tempImgRegex.exec(content))) {
          const oldTempPath = match[2];
          if (assetPaths.has(oldTempPath)) continue;
          try {
            const newRelPath = await invoke<string>("copy_image_to_assets", {
              docPath: targetPath,
              sourcePath: oldTempPath,
              folderMode: prefs.imageFolderMode,
              customFolder: prefs.customImageFolder,
              namingMode: prefs.imageNamingMode,
            });
            assetPaths.set(oldTempPath, newRelPath);
          } catch {
            // Keep the initial path if the image migration fails.
          }
        }
        content = content.replace(tempImgRegex, (_whole, prefix, oldTempPath, suffix) =>
          `${prefix}${assetPaths.get(oldTempPath) ?? oldTempPath}${suffix}`
        );
      }

      if (!stillOpen()) return false;
      this.lastSelfSaveInfo = { path: pathKey(targetPath), timestamp: Date.now() };
      const diskText = preserveDocumentEol(content, tab.savedContent);
      await invoke("save_file_content", { path: targetPath, content: diskText, createNew: copyOnly });
      this.lastSelfSaveInfo = { path: pathKey(targetPath), timestamp: Date.now() };
      if (!stillOpen()) return false;

      // Only migrate in-editor image paths if the exact snapshot still lives
      // in this tab. Never overwrite edits made while the picker/write ran.
      if (content !== originalDoc.toString() && tabs.getTabDocument(tab) === originalDoc) {
        tabs.replaceTabDocument(tab, content);
      }
      const clean = this.finishTabSave(tab, targetPath, diskText, false, oldPath);
      if (tabs.getActiveTab()?.id === tab.id) {
        clearImageCache();
        setActiveDocumentPath(targetPath);
        this.editorView?.dispatch({ effects: forceRefreshEffect.of(true) });
        syncActiveTreeItem(document.getElementById("file-library-tree"), targetPath);
        this.backlinksCtrl?.refresh();
        this.refreshSidebarTags();
      }

      if (this.currentWorkspaceRoot && isPathWithin(targetPath, this.currentWorkspaceRoot)) {
        void this.loadWorkspace(this.currentWorkspaceRoot, true);
      }
      showToast(clean ? `已保存至 ${tab.title}` : "已写入副本，之后的编辑仍未保存", clean ? "success" : "info");
      return clean;
    } catch (err) {
      showToast(String(err).includes("QUILLA_COPY_EXISTS")
        ? "目标文件已存在，未覆盖任何内容。请换一个副本文件名。"
        : `另存为失败: ${err}`, "error");
      return false;
    } finally {
      this.pendingTabSaves.delete(tab.id);
    }
  }

  private async newFile() {
    if (this.tabsManager) {
      const tab = this.tabsManager.createNewBlankTab("");
      this.syncFromActiveTab(tab);
      return;
    }

    const choice = await this.confirmDiscardOrSave();
    if (choice === "cancel") return;

    this.currentFilePath = null;
    localStorage.removeItem("typora_last_file");
    clearImageCache();
    setActiveDocumentPath(null);
    const initialText = "";
    this.savedContent = initialText;
    this.isModified = false;
    updateWindowTitle("未命名.md", false);
    const saveStatus = document.getElementById("footer-save-status");
    if (saveStatus) {
      saveStatus.textContent = "已保存";
      saveStatus.classList.remove("is-dirty");
    }

    if (this.editorView) {
      resetEditorDocument(this.editorView, initialText);
      setViewDocumentPath(this.editorView, null);
      this.editorView.focus();
    }

    const treeContainer = document.getElementById("file-library-tree");
    syncActiveTreeItem(treeContainer, null);
  }

  private async createSidebarNewFile() {
    if (!this.currentWorkspaceRoot) {
      this.newFile();
      return;
    }
    document.body.classList.add("pin-outline");
    document.getElementById("tab-files")?.click();
    const treeContainer = document.getElementById("file-library-tree");
    triggerInlineCreateInTree(treeContainer, false, this.currentWorkspaceRoot, 0);
  }

  private async createSidebarNewFolder() {
    if (!this.currentWorkspaceRoot) {
      showToast("请先打开工作区文件夹", "info");
      return;
    }
    document.body.classList.add("pin-outline");
    document.getElementById("tab-files")?.click();
    const treeContainer = document.getElementById("file-library-tree");
    triggerInlineCreateInTree(treeContainer, true, this.currentWorkspaceRoot, 0);
  }

  private refreshWorkspace() {
    if (this.currentWorkspaceRoot) {
      this.loadWorkspace(this.currentWorkspaceRoot, true);
    }
  }

  private closeWorkspace() {
    ++this.workspaceSequence;
    ++this.searchSequence;
    this.workspaceSwitchPending = false;
    clearTimeout(this.workspaceRefreshTimer);
    this.currentWorkspaceRoot = null;
    this.workspaceFileCache = [];
    localStorage.removeItem("typora_last_workspace");
    document.body.classList.remove("has-workspace");
    invoke("close_workspace_watcher").catch(() => {});

    const emptyState = document.getElementById("sidebar-empty-state");
    const wsContainer = document.getElementById("sidebar-workspace-container");
    if (emptyState) emptyState.style.display = "flex";
    if (wsContainer) wsContainer.style.display = "none";

    const treeContainer = document.getElementById("file-library-tree");
    if (treeContainer) treeContainer.innerHTML = "";
    this.backlinksCtrl?.refresh();
    this.refreshSidebarTags();
  }

  private async promptOpenFile() {
    try {
      const selectedPath: string | null = await invoke("select_open_file_path");
      if (selectedPath) {
        await this.loadFile(selectedPath);
      }
    } catch (err) {
      showToast(`打开文件对话框失败: ${err}`, "error");
    }
  }

  /**
   * 完整出版级 Markdown -> HTML 递归异步渲染管线：
   * 支持：连续段落合并、引用块内递归块级语法、GitHub 风格 Callout 高亮卡片、[[Wiki Links]] 双链胶囊、
   * ![[文档#标题]] 块级嵌入卡片、#多级标签、标准 W3C 嵌套列表树、Mermaid 矢量 SVG、KaTeX 公式及内联 Base64 图片。
   */
  private async renderMarkdownToHtmlBody(
    md: string,
    overrideDocPath?: string | null
  ): Promise<string> {
    const inlineImages = getPreferences().inlineExportImages !== false;
    const effectiveDocPath =
      overrideDocPath !== undefined ? overrideDocPath : this.currentFilePath;
    const resolveImgSrc = async (rawSrc: string): Promise<string> => {
      if (
        !inlineImages ||
        rawSrc.startsWith("http://") ||
        rawSrc.startsWith("https://") ||
        rawSrc.startsWith("data:")
      ) {
        return rawSrc;
      }
      try {
        return await invoke<string>("read_image_base64", {
          docPath: effectiveDocPath,
          relPath: rawSrc,
        });
      } catch {
        return rawSrc;
      }
    };

    const showLineNumbers = getPreferences().showCodeLineNumbers;
    const isDarkTheme = document.body.classList.contains("theme-night");

    return renderMarkdownDocumentToHtml(md, {
      fullMarkdown: md,
      showLineNumbers,
      isDarkTheme,
      resolveImageSrc: resolveImgSrc,
      highlightCodeBlockToHtml,
      fetchTransclusionContent: fetchTransclusionSectionContent,
    });
  }

  /**
   * 全量无损打印 / 导出 PDF
   */
  private async printDocument() {
    const targetView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!targetView) return;
    const docText = targetView.state.doc.toString();
    const docPath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const title = docPath
      ? docPath.split(/[\\/]/).pop()!.replace(/\.(md|markdown|txt)$/i, "")
      : focusedTab?.title.replace(/\.(md|markdown|txt)$/i, "") ||
        "document-export";
    const rawBodyHtml = await this.renderMarkdownToHtmlBody(docText, docPath);
    const bodyHtml = quillaPluginRegistry.runExportHtmlTransformers(rawBodyHtml, "pdf");
    const themeMeta = themeLoader.getThemeMeta();

    openPdfExportModal({
      title,
      bodyHtml,
      wordCount: countMixedWords(docText),
      themeCss: themeMeta.css,
      isDark: themeMeta.isDark,
      onSystemPrintFallback: (compiledBodyHtml, pageCss) => {
        let printStyle = document.getElementById("quilla-print-page-style") as HTMLStyleElement | null;
        if (!printStyle) {
          printStyle = document.createElement("style");
          printStyle.id = "quilla-print-page-style";
          document.head.appendChild(printStyle);
        }
        printStyle.textContent = pageCss;

        let printMount = document.getElementById("quilla-print-mount");
        if (!printMount) {
          printMount = document.createElement("div");
          printMount.id = "quilla-print-mount";
          document.body.appendChild(printMount);
        }
        printMount.innerHTML = compiledBodyHtml;

        const cleanup = () => {
          if (printMount) printMount.innerHTML = "";
          window.removeEventListener("afterprint", cleanup);
        };
        window.addEventListener("afterprint", cleanup);

        setTimeout(() => {
          window.print();
        }, 60);
      },
    });
  }

  private async exportHtml() {
    const targetView = this.tabsManager?.getFocusedView() || this.editorView;
    const focusedTab = this.tabsManager?.getFocusedTab();
    if (!targetView) return;
    const docText = targetView.state.doc.toString();
    const docPath = focusedTab ? focusedTab.filePath : this.currentFilePath;
    const title = docPath
      ? docPath.split(/[\\/]/).pop()!.replace(/\.(md|markdown|txt)$/i, "")
      : focusedTab?.title.replace(/\.(md|markdown|txt)$/i, "") || "document-export";
    const themeMeta = themeLoader.getThemeMeta();
    const themeCss = themeMeta.css;
    const studioCss = buildThemeStudioExportVariablesCss();
    const isNight = themeMeta.isDark;
    const bodyClass = isNight ? `theme-${themeMeta.id} theme-night` : `theme-${themeMeta.id}`;
    const bodyHtml = await this.renderMarkdownToHtmlBody(docText, docPath);

    const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${this.escapeHtml(title)}</title>
  <style>
    ${themeCss}
    ${studioCss}
    body { max-width: 860px; margin: 40px auto; padding: 0 24px; line-height: var(--editor-line-height, 1.75); background-color: var(--surface-canvas, #ffffff); color: var(--text-color, #24292f); font-family: var(--font-sans, sans-serif); }
    table.md-table { border-collapse: collapse; width: 100%; max-width: 100%; table-layout: fixed; margin: 1.2rem 0; }
    table.md-table th, table.md-table td { border: 1px solid var(--border-color, #dfe2e5); padding: 8px 12px; min-width: 0 !important; word-break: break-word; overflow-wrap: anywhere; vertical-align: top; }
    table.md-table.md-table-dense th, table.md-table.md-table-dense td { font-size: 12.5px; padding: 6px 8px; }
    table.md-table.md-table-ultra-dense th, table.md-table.md-table-ultra-dense td { font-size: 11.5px; padding: 4px 6px; }
    table.md-table th { background-color: var(--table-header-bg); font-weight: 600; border-bottom: 1px solid var(--border-strong); }
    table.md-table th code, table.md-table td code { white-space: pre-wrap; word-break: break-all; }
    .exported-code-card { margin: 1.2rem 0; border-radius: 8px; background: var(--code-bg); border: 1px solid var(--border-color); overflow: hidden; }
    .exported-code-header { display: flex; align-items: center; justify-content: space-between; padding: 6px 14px; background: var(--code-header-bg); border-bottom: 1px solid var(--border-color); font-family: -apple-system, BlinkMacSystemFont, Consolas, sans-serif; font-size: 12px; color: var(--control-text-color, #57606a); }
    .exported-code-dots { display: inline-flex; align-items: center; gap: 5px; margin-right: 8px; }
    .exported-code-dots i { display: inline-block; width: 9px; height: 9px; border-radius: 50%; }
    .exported-code-dots i.dot-red { background: #ff5f56; }
    .exported-code-dots i.dot-amber { background: #ffbd2e; }
    .exported-code-dots i.dot-green { background: #27c93f; }
    .exported-code-lang { font-weight: 700; letter-spacing: 0.05em; color: var(--primary-color); background: var(--action-soft); padding: 1px 7px; border-radius: 999px; font-size: 11px; }
    .exported-code-meta { margin-left: auto; font-size: 11px; opacity: 0.72; }
    pre { margin: 0; padding: 12px 16px; background: transparent; border: none; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; font-family: Consolas, "JetBrains Mono", monospace; font-size: 13px; line-height: 1.65; }
    pre > code { background: transparent !important; border: none !important; padding: 0 !important; font-size: inherit !important; }
    :not(pre) > code { font-family: Consolas, "JetBrains Mono", monospace; font-size: 87%; background-color: var(--code-inline-bg); padding: 2px 5px; border-radius: 4px; border: 1px solid var(--border-color, #dfe2e5); }
    .exported-code-line {
      position: relative;
      display: block;
      min-height: 1.65em;
      line-height: 1.65;
      white-space: pre-wrap !important;
      word-break: break-word !important;
      overflow-wrap: anywhere !important;
    }
    .exported-code-line[data-code-line] {
      padding-left: 44px !important;
    }
    .exported-code-line[data-code-line]::before {
      content: attr(data-code-line);
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 30px;
      padding-right: 8px;
      margin: 0;
      text-align: right;
      color: var(--control-text-color, #8c959f);
      border-right: 1px solid var(--border-color, #d0d7de);
      opacity: 0.68;
      user-select: none;
      box-sizing: border-box;
    }
    .cm-syn-keyword { color: var(--syn-keyword); font-weight: 600; }
    .cm-syn-string { color: var(--syn-string); }
    .cm-syn-comment { color: var(--syn-comment); font-style: italic; }
    .cm-syn-number { color: var(--syn-number); }
    .cm-syn-type { color: var(--syn-type); }
    .cm-syn-function { color: var(--syn-function); }
    .cm-syn-attr { color: var(--syn-attr); }
    .cm-syn-operator { color: var(--syn-operator); }
    blockquote { border-left: 3.5px solid var(--quote-border-color); margin: 1rem 0; padding: 4px 16px; color: var(--text-secondary); background: var(--quote-bg); }
    .cm-callout-export { border: 1px solid var(--action-border); border-left: 4px solid var(--callout-note); border-radius: 6px; padding: 10px 16px; margin: 1rem 0; background: var(--callout-note-bg); }
    .cm-callout-export.cm-callout-tip { border-color: var(--action-border); border-left-color: var(--callout-tip); background: var(--callout-tip-bg); }
    .cm-callout-export.cm-callout-important { border-color: var(--action-border); border-left-color: var(--callout-important); background: var(--callout-important-bg); }
    .cm-callout-export.cm-callout-warning { border-color: var(--action-border); border-left-color: var(--callout-warning); background: var(--callout-warning-bg); }
    .cm-callout-export.cm-callout-caution { border-color: var(--action-border); border-left-color: var(--callout-caution); background: var(--callout-caution-bg); }
    .cm-callout-header-widget { font-weight: 700; margin-bottom: 4px; color: var(--callout-note); }
    .cm-callout-header-tip { color: var(--callout-tip); }
    .cm-callout-header-important { color: var(--callout-important); }
    .cm-callout-header-warning { color: var(--callout-warning); }
    .cm-callout-header-caution { color: var(--callout-caution); }
    .cm-wikilink, .cm-hashtag { color: var(--primary-color); background: var(--action-soft); padding: 1px 7px; border-radius: 10px; font-weight: 500; font-size: 0.92em; }
    li.task-list-item { list-style: none; }
    .md-mermaid-card { text-align: center; margin: 1.4rem 0; }
    .cm-footnote-def { margin: 6px 0; padding-left: 12px; border-left: 2px solid var(--border-color, #d0d7de); font-size: 0.92em; color: var(--control-text-color, #57606a); }
    .fn-backref { text-decoration: none; margin-left: 4px; color: var(--primary-color, #0969da); }
    s, del { text-decoration: line-through; opacity: 0.75; }
    .katex-mathml { display: none; }
  </style>
</head>
<body id="write" class="${bodyClass}">
${bodyHtml}
</body>
</html>`;

    try {
      const savePath: string | null = await invoke("select_export_html_path", {
        defaultName: `${title}.html`,
      });
      if (savePath && savePath.trim()) {
        await invoke("save_file_content", {
          path: savePath.trim(),
          content: fullHtml,
        });
        showToast("HTML 导出成功", "success");
      }
      return;
    } catch {
      const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${title}.html`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  private handleContentChange(content: string, deltas?: TextDeltaPayload[]) {
    const isDirty = !documentTextMatches(content, this.savedContent);
    this.isModified = isDirty;
    const activeTab = this.tabsManager?.getActiveTab();
    const fileName = this.currentFilePath
      ? this.currentFilePath.split(/[\\/]/).pop()!
      : activeTab?.title || "未命名.md";
    updateWindowTitle(fileName, isDirty);

    this.tabsManager?.notifyPrimaryDocChanged(content, isDirty);
    if (activeTab) this.updateSaveStatus(activeTab);
    this.findReplaceCtrl?.notifyDocChanged();

    if (isDirty) {
      saveRecoverySnapshot(this.currentFilePath, content, fileName, deltas, activeTab?.id);
    } else {
      clearRecoverySnapshot(this.currentFilePath, activeTab?.id);
    }
  }

  private updateStats(words: number, chars: number) {
    const wEl = document.getElementById("footer-word-count");
    const cEl = document.getElementById("footer-char-count");
    if (wEl) wEl.textContent = `${words} 词`;
    if (cEl) cEl.textContent = `${chars} 字符`;
  }

  private updateOutline(headings: OutlineHeading[]) {
    this.currentHeadings = headings;
    const outlineContainer = document.getElementById("outline-content");
    if (!outlineContainer) return;

    renderOutline(
      outlineContainer,
      headings,
      (targetLine) => {
        if (this.editorView) {
          const lineObj = this.editorView.state.doc.line(targetLine);
          const prefixMatch = lineObj.text.match(/^(\s*(?:>\s*)*#{1,6}\s+)/);
          const visibleAnchor = lineObj.from + (prefixMatch ? prefixMatch[0].length : 0);
          this.editorView.dispatch({
            selection: { anchor: visibleAnchor },
            effects: [
              EditorView.scrollIntoView(lineObj.from, { y: "start", yMargin: 40 }),
            ],
          });
          this.editorView.focus();
        }
      },
      (fromIdx, toIdx, insertAfter) => {
        if (this.editorView) {
          reorderDocumentHeading(
            this.editorView,
            this.currentHeadings,
            fromIdx,
            toIdx,
            insertAfter
          );
        }
      }
    );

    if (this.editorView) {
      const curLine = this.editorView.state.doc.lineAt(
        this.editorView.state.selection.main.head
      ).number;
      syncActiveOutlineHeading(outlineContainer, headings, curLine);
    }
  }

  private async openWorkspaceFolder() {
    try {
      const folderPath: string = await invoke("select_workspace_folder");
      if (folderPath && folderPath.trim()) {
        await this.loadWorkspace(folderPath);
      }
    } catch (e) {
      console.error("选择工作区文件夹失败:", e);
    }
  }

  private async loadWorkspace(folderPath: string, silent = false, treeOnly = false) {
    if (treeOnly && this.workspaceSwitchPending) return;
    const seq = ++this.workspaceSequence;
    if (!treeOnly) this.workspaceSwitchPending = true;
    try {
      const files: FileItem[] = await invoke("list_workspace_files", { root: folderPath, treeOnly });
      if (seq !== this.workspaceSequence) return;
      if (this.currentWorkspaceRoot !== folderPath) ++this.searchSequence;
      this.currentWorkspaceRoot = folderPath;
      localStorage.setItem("typora_last_workspace", folderPath);
      document.body.classList.add("has-workspace");

      // 更新扁平工作区文档索引缓存供 [[Wiki Links]] 极速补全
      const flatList: Array<{ path: string; name: string; stem: string }> = [];
      const walk = (items: FileItem[]) => {
        for (const it of items) {
          if (!it.is_dir && /\.(md|markdown|txt)$/i.test(it.name)) {
            flatList.push({
              path: it.path,
              name: it.name,
              stem: it.name.replace(/\.(md|markdown|txt)$/i, ""),
            });
          }
          if (it.children) walk(it.children);
        }
      };
      walk(files);
      this.workspaceFileCache = flatList;

      const folderName = folderPath.split(/[\\/]/).pop() || folderPath;
      const nameEl = document.getElementById("workspace-folder-name");
      if (nameEl) {
        nameEl.textContent = folderName;
        nameEl.title = folderPath;
      }

      const emptyState = document.getElementById("sidebar-empty-state");
      const wsContainer = document.getElementById("sidebar-workspace-container");
      if (emptyState) emptyState.style.display = "none";
      if (wsContainer) wsContainer.style.display = "block";

      const treeContainer = document.getElementById("file-library-tree")!;
      // 若当前正在进行内联重命名或新建输入，静默刷新暂缓以防打断用户输入
      if (silent && treeContainer.querySelector(".tree-inline-input")) {
        return;
      }

      renderFileTree(treeContainer, files, {
        workspaceRoot: folderPath,
        activeFilePath: this.currentFilePath,
        onFileSelect: (filePath) => this.loadFile(filePath),
        onRefresh: () => this.loadWorkspace(folderPath, true),
        onFileRenamed: (oldPath, newPath) => this.handleFileRenamed(oldPath, newPath),
        onFileDeleted: (deletedPath) => this.handleFileDeleted(deletedPath),
      });

      this.backlinksCtrl?.refresh();
      this.refreshSidebarTags();
    } catch (e) {
      if (seq !== this.workspaceSequence) return;
      console.error("加载工作区失败:", e);
      if (!silent) {
        this.closeWorkspace();
      }
    } finally {
      if (!treeOnly && seq === this.workspaceSequence) this.workspaceSwitchPending = false;
    }
  }

  private handleFileRenamed(oldPath: string, newPath: string) {
    this.tabsManager?.handleFileRenamed(oldPath, newPath);
    if (!this.currentFilePath) return;
    const normCur = pathKey(this.currentFilePath);
    const normOld = pathKey(oldPath);
    if (normCur === normOld) {
      this.currentFilePath = newPath;
      setActiveDocumentPath(newPath);
      if (this.editorView) setViewDocumentPath(this.editorView, newPath);
      localStorage.setItem("typora_last_file", newPath);
      const fileName = newPath.split(/[\\/]/).pop() || "未命名.md";
      updateWindowTitle(fileName, this.isModified);
    } else if (normCur.startsWith(normOld + "/")) {
      const rest = this.currentFilePath.slice(oldPath.length);
      const updated = newPath + rest;
      this.currentFilePath = updated;
      setActiveDocumentPath(updated);
      if (this.editorView) setViewDocumentPath(this.editorView, updated);
      localStorage.setItem("typora_last_file", updated);
      const fileName = updated.split(/[\\/]/).pop() || "未命名.md";
      updateWindowTitle(fileName, this.isModified);
    }
    const treeContainer = document.getElementById("file-library-tree");
    syncActiveTreeItem(treeContainer, this.currentFilePath);
    this.backlinksCtrl?.refresh();
  }

  private handleFileDeleted(deletedPath: string) {
    this.tabsManager?.handleFileDeleted(deletedPath);
    if (!this.currentFilePath) return;
    const normCur = pathKey(this.currentFilePath);
    const normDel = pathKey(deletedPath);
    if (normCur === normDel || normCur.startsWith(normDel + "/")) {
      this.currentFilePath = null;
      setActiveDocumentPath(null);
      if (this.editorView) setViewDocumentPath(this.editorView, null);
      localStorage.removeItem("typora_last_file");
      updateWindowTitle("未命名.md", this.isModified);
      const treeContainer = document.getElementById("file-library-tree");
      syncActiveTreeItem(treeContainer, null);
    }
    this.backlinksCtrl?.refresh();
  }

  public async loadFile(filePath: string, silentOnError: boolean = false): Promise<boolean> {
    if (!filePath) return false;
    const seq = ++this.loadSequence;
    const normTarget = pathKey(filePath);
    const normCurrent = pathKey(this.currentFilePath || "");
    if (normTarget === normCurrent) {
      const treeContainer = document.getElementById("file-library-tree");
      syncActiveTreeItem(treeContainer, filePath);
      return true;
    }

    // 若该文件已在某个标签页中打开，直接激活该标签页，无需重复读取磁盘或打断其他未保存标签
    const existingTab = this.tabsManager
      ?.getAllTabs()
      .find((t) => t.filePath && pathKey(t.filePath) === normTarget);
    if (existingTab && this.tabsManager) {
      this.tabsManager.activateTab(existingTab.id);
      return true;
    }

    try {
      const content: string = await invoke("read_file_content", { path: filePath });
      if (seq !== this.loadSequence) {
        return false;
      }

      const fileName = filePath.split(/[\\/]/).pop() || "未命名.md";
      this.currentFilePath = filePath;
      this.savedContent = content;
      this.isModified = false;
      clearImageCache();
      setActiveDocumentPath(filePath);
      if (this.editorView) setViewDocumentPath(this.editorView, filePath);
      addRecentFile(filePath);
      localStorage.setItem("typora_last_file", filePath);

      if (this.tabsManager) {
        const tab = this.tabsManager.openOrActivateFileTab(filePath, fileName, content, true);
        this.syncFromActiveTab(tab);
      } else {
        updateWindowTitle(fileName, false);
        const saveStatus = document.getElementById("footer-save-status");
        if (saveStatus) {
          saveStatus.textContent = "已保存";
          saveStatus.classList.remove("is-dirty");
        }
        if (this.editorView) {
          resetEditorDocument(this.editorView, content);
          setViewDocumentPath(this.editorView, filePath);
        }
        const treeContainer = document.getElementById("file-library-tree");
        syncActiveTreeItem(treeContainer, filePath);
        this.backlinksCtrl?.refresh();
        this.refreshSidebarTags();
      }
      return true;
    } catch (e) {
      if (!silentOnError) {
        console.error("Failed to load file:", e);
        showToast(`无法打开文件: ${e}`, "error");
      }
      return false;
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  private highlightKeywordHtml(text: string, keyword: string): string {
    if (!keyword) return this.escapeHtml(text);
    const terms = keyword
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (terms.length === 0) return this.escapeHtml(text);
    const re = new RegExp(`(${terms.join("|")})`, this.searchCaseSensitive ? "g" : "gi");
    const parts = text.split(re);
    return parts
      .map((part, idx) =>
        idx % 2 === 1
          ? `<mark class="search-keyword-hit">${this.escapeHtml(part)}</mark>`
          : this.escapeHtml(part)
      )
      .join("");
  }

  private async performSearch(keyword: string) {
    const resultsContainer = document.getElementById("workspace-search-results");
    const metaEl = document.getElementById("workspace-search-meta");
    if (!resultsContainer) return;
    const seq = ++this.searchSequence;

    if (!keyword) {
      resultsContainer.innerHTML = "";
      metaEl?.classList.add("hidden");
      return;
    }

    resultsContainer.innerHTML = `<div class="search-status-hint">搜索中...</div>`;
    metaEl?.classList.add("hidden");

    const workspaceRoot = this.currentWorkspaceRoot;
    try {
      const matches = await invoke<Array<{ file: string; line: number; text: string }>>(
        "search_workspace_content",
        { keyword, caseSensitive: this.searchCaseSensitive }
      ).catch((error) => {
        if (workspaceRoot) throw error;
        return [];
      });
      if (seq !== this.searchSequence) return;
      resultsContainer.innerHTML = "";
      if (matches.length === 0) {
        // 若未打开工作区但在当前文档中有匹配，展示当前文档内匹配行（支持多分词与 #标签 组合匹配）
        const localDoc = this.editorView?.state.doc;
        let localTotal = 0;
        const localHits: Array<{ line: number; text: string }> = [];
        if (localDoc) {
          const terms = (this.searchCaseSensitive ? keyword : keyword.toLowerCase())
            .split(/\s+/)
            .filter(Boolean);
          for (let i = 1; i <= localDoc.lines; i++) {
            const lText = localDoc.line(i).text;
            const hay = this.searchCaseSensitive ? lText : lText.toLowerCase();
            if (terms.every((t) => hay.includes(t))) {
              localTotal++;
              if (localHits.length < 500) localHits.push({ line: i, text: lText.trim() });
            }
          }
        }
        if (localHits.length === 0) {
          resultsContainer.innerHTML = `<div class="search-status-hint">无匹配结果</div>`;
          return;
        }
        if (metaEl) {
          metaEl.textContent = localTotal > localHits.length
            ? `当前文档 ${localTotal} 处匹配，显示前 ${localHits.length} 处`
            : `当前文档内共 ${localTotal} 处匹配`;
          metaEl.classList.remove("hidden");
        }
        localHits.forEach((h) => {
          const item = document.createElement("div");
          item.className = "search-result-item";
          item.innerHTML = `
            <div class="search-result-file">当前文档</div>
            <div class="search-result-text"><span class="search-result-line">L${h.line}</span> ${this.highlightKeywordHtml(h.text, keyword)}</div>
          `;
          item.addEventListener("click", () => {
            if (this.editorView && this.editorView.state.doc === localDoc) {
              pulseSearchMatch(this.editorView, h.line, keyword.split(/\s+/)[0] || keyword);
            }
          });
          resultsContainer.appendChild(item);
        });
        return;
      }

      const fileSet = new Set(matches.map((m) => m.file));
      if (metaEl) {
        metaEl.textContent =
          matches.length >= 500
            ? `已展示前 500 处匹配（分布在 ${fileSet.size} 个文件中）`
            : `共 ${matches.length} 处匹配（${fileSet.size} 个文件）`;
        metaEl.classList.remove("hidden");
      }

      const primaryTerm = keyword.trim().split(/\s+/)[0] || keyword;
      matches.forEach((m) => {
        const item = document.createElement("div");
        item.className = "search-result-item";
        const fileName = m.file.split(/[\\/]/).pop() || m.file;
        item.innerHTML = `
          <div class="search-result-file" title="${this.escapeHtml(m.file)}">${this.escapeHtml(fileName)}</div>
          <div class="search-result-text"><span class="search-result-line">L${m.line}</span> ${this.highlightKeywordHtml(m.text, keyword)}</div>
        `;
        item.addEventListener("click", () => {
          this.loadFile(m.file).then((loaded) => {
            if (loaded && this.editorView && this.currentFilePath && pathKey(this.currentFilePath) === pathKey(m.file)) {
              pulseSearchMatch(this.editorView, m.line, primaryTerm);
            }
          });
        });
        resultsContainer.appendChild(item);
      });
    } catch {
      if (seq !== this.searchSequence) return;
      resultsContainer.innerHTML = `<div class="search-status-hint">搜索未完成，请重试</div>`;
    }
  }

  private showThemePicker(e: MouseEvent) {
    let picker = document.getElementById("app-theme-picker-popover");
    if (!picker) {
      picker = document.createElement("div");
      picker.id = "app-theme-picker-popover";
      picker.className = "theme-picker-panel hidden";
      document.body.appendChild(picker);

      picker.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const target = evt.target as HTMLElement;
        const actionEl = target.closest("[data-action]") as HTMLElement | null;
        if (actionEl?.dataset.action === "open-theme-studio") {
          picker?.classList.add("hidden");
          openThemeStudioModal();
          return;
        }
        if (actionEl?.dataset.action === "toggle-system-theme") {
          const nextMode = themeLoader.getMode() === "system" ? "manual" : "system";
          themeLoader.setMode(nextMode);
          this.renderThemePicker(picker!);
          return;
        }
        if (actionEl?.dataset.action === "set-system-pair") {
          const pair = actionEl.dataset.pair === "sea-celadon" ? "sea-celadon" : "ink-paper";
          themeLoader.setSystemPair(pair);
          this.renderThemePicker(picker!);
          return;
        }
        const card = target.closest(".theme-card") as HTMLElement | null;
        if (!card?.dataset.theme) return;
        themeLoader.setTheme(card.dataset.theme);
        picker?.classList.add("hidden");
      });

      document.addEventListener("click", () => {
        picker?.classList.add("hidden");
      });
    }

    this.renderThemePicker(picker);
    picker.classList.remove("hidden");

    const targetEl =
      document.getElementById("footer-theme-selector") || (e.target as HTMLElement);
    const rect = targetEl.getBoundingClientRect();
    picker.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    picker.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 360))}px`;
    picker.style.top = "auto";
  }

  private renderThemePicker(picker: HTMLElement) {
    const cur = themeLoader.getTheme();
    const mode = themeLoader.getMode();
    const seriesOrder: Array<"inkstone" | "classic"> = ["inkstone", "classic"];

    const seriesBlock = (series: "inkstone" | "classic") => {
      const meta = THEME_SERIES_META[series];
      const items = THEME_ORDER.map((id) => BUILTIN_THEMES[id]).filter((t) => t.series === series);
      return `
        <div class="theme-series">
          <div class="theme-series-head">
            <span class="theme-series-title">${meta.title}</span>
            <span class="theme-series-sub">${meta.subtitle}</span>
          </div>
          <div class="theme-grid">
            ${items
              .map(
                (t) => `
              <button type="button" class="theme-card ${t.id === cur ? "active" : ""}" data-theme="${t.id}" title="${this.escapeHtml(t.fullLabel)} · ${this.escapeHtml(t.tagline)}">
                <span class="theme-card-stage" style="background:${t.canvas};color:${t.ink}">
                  <span class="theme-card-aa">Aa 文</span>
                  <span class="theme-card-swipes">
                    ${t.swatches.map((c) => `<i style="background:${c}"></i>`).join("")}
                  </span>
                </span>
                <span class="theme-card-meta">
                  <span class="theme-card-name">${this.escapeHtml(t.label)}</span>
                  <span class="theme-card-check">${t.id === cur ? "✓" : ""}</span>
                </span>
              </button>`
              )
              .join("")}
          </div>
        </div>`;
    };

    const sysPair = themeLoader.getSystemPair();
    picker.innerHTML = `
      <div class="theme-picker-head">
        <span class="theme-picker-title">主题</span>
        <button type="button" class="theme-picker-mode ${mode === "system" ? "active" : ""}" data-action="toggle-system-theme">
          <span class="theme-picker-mode-dot"></span>跟随系统
        </button>
      </div>
      ${
        mode === "system"
          ? `<div class="theme-picker-pair-bar">
              <button type="button" class="theme-pair-chip ${sysPair === "ink-paper" ? "active" : ""}" data-action="set-system-pair" data-pair="ink-paper">墨与纸 (玄墨 ↔ 宣纸)</button>
              <button type="button" class="theme-pair-chip ${sysPair === "sea-celadon" ? "active" : ""}" data-action="set-system-pair" data-pair="sea-celadon">海与瓷 (沧海 ↔ 青瓷)</button>
            </div>`
          : ""
      }
      <div class="theme-picker-body">
        ${seriesOrder.map(seriesBlock).join("")}
      </div>
      <div class="theme-picker-foot">
        <button type="button" class="theme-picker-studio" data-action="open-theme-studio">主题与排版工作坊…</button>
        <span class="theme-picker-hint">Ctrl+Shift+T</span>
      </div>
    `;
  }
}

const app = new App();
window.addEventListener("DOMContentLoaded", () => {
  app.init();
});
