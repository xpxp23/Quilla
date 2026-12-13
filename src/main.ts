import { WorkspaceSearch } from "./components/workspace-search";
import { StartPage } from "./components/start-page";
import { DiskSync, type WorkspaceChanges } from "./components/disk-sync";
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
} from "./components/theme-studio";
import { initFloatingToolbars } from "./editor/extensions/floating-toolbars";
import { initSmartPaste } from "./editor/extensions/smart-paste";
import {
  setActiveDocumentPath,
  setViewDocumentPath,
  clearImageCache,
  restoreFoldState,
} from "./editor/extensions/live-preview";
import { forceRefreshEffect } from "./editor/extensions/refresh-effect";
import { initFindReplace, FindReplaceController } from "./components/find-replace";
import { undo, redo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { pulseSearchMatch } from "./editor/extensions/search-highlighter";
import { showSaveConfirmDialog, showToast } from "./components/save-dialog";
import { conflictCopyName, showSaveConflictDialog } from "./components/save-conflict";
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
} from "./editor/extensions/wiki-link";
import { navigateToAnchor } from "./editor/extensions/anchor-navigator";
import {
  openKnowledgeGraphModal,
  renderSidebarTagsCloud,
} from "./components/knowledge-graph";
import {
  openTimeMachineModal,
} from "./components/time-machine";
import { quillaPluginRegistry } from "./editor/plugin-system";


class App {
  private currentFilePath: string | null = null;
  private currentWorkspaceRoot: string | null = null;
  private workspaceFileCache: Array<{ path: string; name: string; stem: string }> = [];
  private isModified: boolean = false;
  private savedContent = "";
  private startPage?: StartPage;
  private loadSequence: number = 0;
  private editorView: EditorView | null = null;
  private findReplaceCtrl: FindReplaceController | null = null;
  private tabsManager: TabsManager | null = null;
  private backlinksCtrl: BacklinksController | null = null;
  private currentHeadings: OutlineHeading[] = [];
  private autoSaveTimer: any = null;
  private pendingTabSaves = new Set<string>();
  private saveConflicts = new WeakMap<DocumentTab, string>();
  private search = new WorkspaceSearch({
    view: () => this.editorView,
    path: () => this.currentFilePath,
    open: (path) => this.loadFile(path),
  });
  private workspaceSequence = 0;
  private workspaceSwitchPending = false;
  private workspaceRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private isClosingConfirmationOpen = false;
  private allowWindowUnload = false;
  private diskSync = new DiskSync({
    tabs: () => this.tabsManager,
    busy: (tab) => this.pendingTabSaves.has(tab.id),
    accept: (tab, disk) => this.acceptDiskRevision(tab, disk),
    missing: (tab) => {
      if (tab.filePath) this.handleFileDeleted(tab.filePath);
      showToast("原文件已移走或删除，内容已保留，请另存为。", "info");
    },
    unavailable: (tab) => this.noteSaveConflict(tab, true),
  });

  private releaseTab(tab: DocumentTab) {
    this.pendingTabSaves.delete(tab.id);
    this.diskSync.released(tab);
  }

  private acceptDiskRevision(tab: DocumentTab, disk: string) {
    const tabs = this.tabsManager;
    if (!tabs || !tab.filePath) return;
    if (disk === tab.savedContent) {
      if (this.saveConflicts.delete(tab)) this.updateSaveStatus(tab);
      return;
    }
    tabs.flushTabEdits(tab);
    const current = tabs.getTabDocument(tab).toString();
    const same = documentTextMatches(current, disk);
    if (!same && !documentTextMatches(current, tab.savedContent)) {
      this.noteSaveConflict(tab, true);
      return;
    }
    const active = tabs.getActiveTab() === tab;
    if (active) this.savedContent = disk;
    this.saveConflicts.delete(tab);
    tabs.applyDiskRevision(tab, disk);
    clearRecoverySnapshot(tab.filePath, tab.id);
    if (active) {
      this.isModified = false;
      updateWindowTitle(tab.title, false);
      this.updateSaveStatus(tab);
      this.findReplaceCtrl?.notifyDocChanged();
      if (!same) showToast("已同步外部修改", "info");
    }
  }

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
    document.getElementById("footer-save-status")?.addEventListener("click", (event) => {
      // WebKit doesn't focus buttons on a pointer click. Remember the actual
      // trigger before opening a dialog so Escape can return to it.
      (event.currentTarget as HTMLElement).focus();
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
        return this.workspaceFileCache;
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
          await invoke("create_file", {
            path: fullPath,
            initialContent: initialMd,
          });
          await this.loadWorkspace(this.currentWorkspaceRoot, true);
          await this.loadFile(fullPath);
          showToast(`已自动创建并打开笔记：${fileName}`, "success");
        } catch (err) {
          showToast(`创建双链笔记失败: ${err}`, "error");
        }
      },
      onFilterByTag: (tag) => this.searchTag(tag),
      onSearchTag: (tag) => this.searchTag(tag),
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
      if (tag) this.searchTag(tag);
    });

    const writeContainer = document.getElementById("write")!;
    this.editorView = createEditor(writeContainer, "", {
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
    this.tabsManager.init(null, "未命名.md", "");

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
        return this.workspaceFileCache.map((file) => file.path);
      },
    });

    document.getElementById("w-quick-open")?.addEventListener("click", () => quickOpen.open());
    this.startPage = new StartPage(this.editorView, {
      openFile: () => void this.promptOpenFile(),
      openPath: (path) => void this.loadFile(path),
      startWriting: (text, title) => this.beginWriting(text, title),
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

    listen<{ path: string; sourceWindow: string }>("quilla-cross-window-file-saved", (event) => {
      const currentWinLabel =
        (window as any).__TAURI_METADATA__?.__currentWindow?.label ||
        (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
      if (currentWinLabel && event.payload?.sourceWindow === currentWinLabel) return;
      if (event.payload?.path) this.diskSync.changed([event.payload.path]);
    }).catch(() => {});

    listen<string>("workspace-watch-failed", () => {
      showToast("无法自动监听这个文件夹，请使用文件栏的刷新按钮。", "info");
    }).catch(() => {});

    listen<WorkspaceChanges>("workspace-fs-changed", ({ payload }) => {
      const root = this.currentWorkspaceRoot;
      if (!payload?.paths || (payload.root && (!root || pathKey(root) !== pathKey(payload.root)))) return;
      this.diskSync.changed(payload.paths);
      if (!root) return;
      this.search.changed("workspace");
      if (payload.tree_changed ?? (payload.kind !== "modify")) {
        clearTimeout(this.workspaceRefreshTimer);
        this.workspaceRefreshTimer = setTimeout(() => {
          if (this.currentWorkspaceRoot === root && !this.workspaceSwitchPending) {
            void this.loadWorkspace(root, true, true);
          }
        }, 240);
      } else {
        this.backlinksCtrl?.refresh();
        if (document.getElementById("panel-search")?.classList.contains("active")) {
          this.refreshSidebarTags();
        }
      }
    }).catch(() => {});

    const toggleSidebar = () => {
      if (document.body.classList.toggle("pin-outline")) this.search.resume();
    };
    document.getElementById("footer-toggle-sidebar")?.addEventListener("click", toggleSidebar);

    const toggleSourceBtn = document.getElementById("footer-toggle-source");
    const toggleSourceMode = () => {
      this.startPage?.dismiss();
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
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        toggleSourceMode();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggleSidebar();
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
        this.publish("pdf");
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
      onNewFromTemplate: () => {
        const active = this.tabsManager?.getActiveTab();
        if (!active || !this.editorView) return;
        if (active.filePath || active.isModified || this.editorView.state.doc.length) {
          this.tabsManager?.createNewBlankTab();
        }
        this.startPage?.show();
      },
      onNewWindow: () => this.createNewWindow(),
      onOpenFile: () => this.promptOpenFile(),
      onOpenFileByPath: (filePath) => this.loadFile(filePath),
      onOpenFolder: () => this.openWorkspaceFolder(),
      onSaveFile: () => this.saveFile(),
      onSaveFileAs: () => this.saveFileAs(),
      onOpenTimeMachine: () => this.openTimeMachine(),
      onOpenKnowledgeGraph: () => this.openKnowledgeGraph(),
      onOpenThemeStudio: () => openThemeStudioModal(),
      onCopyWeChatHtml: () => this.publish("wechat"),
      onExportWordDoc: () => this.publish("word"),
      onExportSharePoster: () => this.publish("poster"),
      onToggleSidebar: toggleSidebar,
      onToggleSourceMode: toggleSourceMode,
      onToggleTypewriterMode: toggleTW,
      onToggleFocusMode: toggleFC,
      onSwitchTheme: (theme) => {
        themeLoader.setTheme(theme);
      },
      onExportHtml: () => this.publish("html"),
      onPrint: () => this.publish("pdf"),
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

      // Restore the previous note before offering the empty startup surface.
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

    if (!isNewWin && !urlNew && !urlTransfer && !urlOpen && !cliFiles.length && !this.currentFilePath) {
      this.startPage.show();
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

  private searchTag(tag: string) {
    document.body.classList.add("pin-outline");
    document.getElementById("tab-search")?.click();
    void this.search.search("#" + tag);
  }

  private refreshSidebarTags() {
    if (!document.getElementById("panel-search")?.classList.contains("active")) return;
    const container = document.getElementById("workspace-tags-cloud");
    const docText = this.editorView?.state.doc.toString() || "";
    void renderSidebarTagsCloud(container, docText, (tag) => void this.search.search("#" + tag));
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
            await invoke("create_file", {
              path: fullPath,
              initialContent: `# ${cleanName.replace(/\.md$/i, "")}\n\n`,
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

  private async publish(format: import("./components/publish-document").ExportFormat) {
    const view = this.tabsManager?.getFocusedView() || this.editorView;
    if (!view) return;
    const tab = this.tabsManager?.getFocusedTab();
    // Capture before the import: a different tab may be active when it completes.
    const snapshot = {
      text: view.state.doc.toString(),
      path: tab ? tab.filePath : this.currentFilePath,
      title: tab?.title.replace(/\.(md|markdown|txt)$/i, "") || "羽墨笔记",
      words: view.state.field(wordCountField),
    };
    try {
      const { publishDocument } = await import("./components/publish-document");
      await publishDocument(format, snapshot);
    } catch (error) {
      showToast("导出失败，请检查目标路径和可用空间。" + String(error), "error");
    }
  }

  /**
   * 当通过多标签栏切换当前激活标签时，完整同步 App 状态、标题栏、文件树高亮、大纲、字数与反向链接
   */
  private syncFromActiveTab(tab: DocumentTab) {
    this.startPage?.setPath(tab.filePath);
    this.search.changed("document");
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
      this.releaseTab(tab);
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
      const clampedWidth = Math.max(198, Math.min(e.clientX, 520, window.innerWidth - 340));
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
    const buttons = tabs.map((name) => document.getElementById("tab-" + name)!);
    buttons.forEach((button, i) => {
      button.addEventListener("keydown", (event) => {
        const dest = event.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length
          : event.key === "ArrowRight" ? (i + 1) % tabs.length
          : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : event.key === "Enter" || event.key === " " ? i : -1;
        if (dest < 0) return;
        event.preventDefault();
        buttons[dest].click();
        if (dest !== i || tabs[i] !== "search") buttons[dest].focus();
      });
      button.addEventListener("click", () => {
        buttons.forEach((item, j) => {
          item.classList.toggle("active", i === j);
          item.setAttribute("aria-selected", String(i === j));
          item.tabIndex = i === j ? 0 : -1;
          document.getElementById("panel-" + tabs[j])?.classList.toggle("active", i === j);
        });
        if (tabs[i] === "search") {
          this.search.resume();
          this.refreshSidebarTags();
          document.getElementById("workspace-search-input")?.focus();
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
      this.releaseTab(tab);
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
      await invoke("save_file_content", { path, content, expectedContent });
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
        this.releaseTab(tab);
        return await this.reviewSaveConflict(tab, false);
      }
      if (!silent) showToast(`保存文件失败: ${err}`, "error");
      if (isActive()) {
        const status = document.getElementById("footer-save-status");
        if (status) status.textContent = "保存失败";
      }
      return false;
    } finally {
      this.releaseTab(tab);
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
      this.startPage?.setPath(path);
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
        this.releaseTab(tab);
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
      const diskText = preserveDocumentEol(content, tab.savedContent);
      await invoke("save_file_content", { path: targetPath, content: diskText, createNew: copyOnly });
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
      this.releaseTab(tab);
    }
  }

  private beginWriting(text = "", title?: string) {
    const view = this.editorView;
    const tab = this.tabsManager?.getActiveTab();
    if (!view || !tab || !this.startPage?.visible) return;
    this.startPage.dismiss();
    if (!tab.filePath && !view.state.doc.length && text) {
      if (title) tab.title = title;
      view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.indexOf("\n\n\n") + 2 } });
      this.tabsManager?.flushTabEdits(tab);
    }
    view.focus();
  }

  private async newFile() {
    if (this.startPage?.visible) {
      this.beginWriting();
      return;
    }
    if (this.tabsManager) {
      this.tabsManager.createNewBlankTab("");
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
    this.search.setWorkspace(null);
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

  private handleContentChange(content: string, deltas?: TextDeltaPayload[]) {
    if (content.length) this.startPage?.dismiss();
    this.search.changed("document");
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
      this.currentWorkspaceRoot = folderPath;
      this.search.setWorkspace(folderPath);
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
      this.startPage?.setPath(newPath);
      setActiveDocumentPath(newPath);
      if (this.editorView) setViewDocumentPath(this.editorView, newPath);
      localStorage.setItem("typora_last_file", newPath);
      const fileName = newPath.split(/[\\/]/).pop() || "未命名.md";
      updateWindowTitle(fileName, this.isModified);
    } else if (normCur.startsWith(normOld + "/")) {
      const rest = this.currentFilePath.slice(oldPath.length);
      const updated = newPath + rest;
      this.currentFilePath = updated;
      this.startPage?.setPath(updated);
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
    const tabs = this.tabsManager;
    if (!tabs) return;
    const affected = tabs.getAllTabs().filter((tab) => tab.filePath && isPathWithin(tab.filePath, deletedPath));
    for (const tab of affected) {
      tabs.flushTabEdits(tab);
      this.saveConflicts.delete(tab);
      clearRecoverySnapshot(tab.filePath, tab.id);
    }
    tabs.handleFileDeleted(deletedPath);
    for (const tab of affected) {
      if (tab.isModified) saveRecoverySnapshot(null, tabs.getTabDocument(tab).toString(), tab.title, undefined, tab.id);
    }
    if (!this.currentFilePath) return;
    const normCur = pathKey(this.currentFilePath);
    const normDel = pathKey(deletedPath);
    if (normCur === normDel || normCur.startsWith(normDel + "/")) {
      this.currentFilePath = null;
      this.startPage?.setPath(null);
      setActiveDocumentPath(null);
      if (this.editorView) setViewDocumentPath(this.editorView, null);
      localStorage.removeItem("typora_last_file");
      this.savedContent = "";
      const active = tabs.getActiveTab();
      this.isModified = active?.isModified ?? false;
      updateWindowTitle(active?.title || "未命名.md", this.isModified);
      if (active) this.updateSaveStatus(active);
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
      if (this.tabsManager) {
        // Flush the old tab while its recovery key and baseline still match.
        this.tabsManager.openOrActivateFileTab(filePath, fileName, content, true);
        addRecentFile(filePath);
      } else {
        this.currentFilePath = filePath;
        this.savedContent = content;
        this.isModified = false;
        clearImageCache();
        setActiveDocumentPath(filePath);
        addRecentFile(filePath);
        localStorage.setItem("typora_last_file", filePath);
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
