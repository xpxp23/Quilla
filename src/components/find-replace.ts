import { visitMatches, expandReplacement, buildReplaceAllChanges } from "./document-search";
import { EditorView } from "@codemirror/view";
import { setSearchMatchesEffect } from "../editor/extensions/search-highlighter";
import { findTablesInDoc } from "../editor/extensions/table-editor";
import { forceRefreshEffect } from "../editor/extensions/refresh-effect";

export interface FindReplaceController {
  open: (replaceMode?: boolean) => void;
  close: () => void;
  notifyDocChanged: () => void;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function initFindReplace(defaultView: EditorView, getActiveView?: () => EditorView): FindReplaceController {
  const resolveView = () => (getActiveView ? getActiveView() : defaultView);
  let view = defaultView;
  const bar = document.createElement("div");
  bar.id = "ty-find-replace";
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", "文档查找与替换");
  bar.className = "ty-find-replace-bar hidden";
  bar.innerHTML = `
    <div class="find-row">
      <div class="find-input-wrap">
        <input type="text" id="find-input" aria-label="在文档中查找" class="find-input" placeholder="在文档中查找..." spellcheck="false" autocomplete="off" />
        <span id="find-count" role="status" class="find-count">0/0</span>
      </div>
      <div class="find-actions">
        <button type="button" id="find-prev-btn" class="find-btn" title="上一个 (Shift+Enter)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <button type="button" id="find-next-btn" class="find-btn" title="下一个 (Enter)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
        <button type="button" id="find-case-btn" class="find-btn" title="区分大小写">Aa</button>
        <button type="button" id="find-word-btn" class="find-btn" title="全词匹配">W</button>
        <button type="button" id="find-regex-btn" class="find-btn" title="使用正则表达式 (支持 $1 捕获组替换)">.*</button>
        <button type="button" id="find-toggle-replace" aria-controls="replace-row" aria-expanded="false" class="find-btn" title="展开/收起替换 (Ctrl+H)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>
        </button>
        <button type="button" id="find-close-btn" class="find-btn close-btn" title="关闭 (Esc)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
    </div>
    <div id="replace-row" class="replace-row hidden">
      <input type="text" id="replace-input" aria-label="替换为" class="replace-input" placeholder="替换为 (正则模式支持 $1, $2)..." spellcheck="false" autocomplete="off" />
      <div class="replace-actions">
        <button type="button" id="replace-btn" class="find-btn text-btn">替换</button>
        <button type="button" id="replace-all-btn" class="find-btn text-btn">全部替换</button>
      </div>
    </div>
  `;
  document.body.appendChild(bar);

  const findInput = bar.querySelector("#find-input") as HTMLInputElement;
  const replaceInput = bar.querySelector("#replace-input") as HTMLInputElement;
  const findCount = bar.querySelector("#find-count") as HTMLElement;
  const prevBtn = bar.querySelector("#find-prev-btn") as HTMLElement;
  const nextBtn = bar.querySelector("#find-next-btn") as HTMLElement;
  const caseBtn = bar.querySelector("#find-case-btn") as HTMLElement;
  const wordBtn = bar.querySelector("#find-word-btn") as HTMLElement;
  const regexBtn = bar.querySelector("#find-regex-btn") as HTMLElement;
  const toggleReplaceBtn = bar.querySelector("#find-toggle-replace") as HTMLElement;
  const closeBtn = bar.querySelector("#find-close-btn") as HTMLElement;
  const replaceRow = bar.querySelector("#replace-row") as HTMLElement;
  const replaceBtn = bar.querySelector("#replace-btn") as HTMLElement;
  const replaceAllBtn = bar.querySelector("#replace-all-btn") as HTMLElement;

  let isCaseSensitive = false;
  let isWholeWord = false;
  let isRegex = false;
  // 仅为当前一页构建装饰；查找导航和全部替换不受高亮数量限制。
  const HIGHLIGHT_PAGE = 500;
  let positions: number[] = [];
  let searchedDoc: EditorView["state"]["doc"] | null = null;
  let searchedQuery = "";
  let composing = false;
  let findDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  for (const button of [caseBtn, wordBtn, regexBtn]) {
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-label", button.title);
  }
  let activeRegex: RegExp | null = null;
  let currentIndex = -1;

  function clearTableSearchHighlights() {
    view.dom.querySelectorAll(".tbl-search-hit").forEach((el) => {
      el.classList.remove("tbl-search-hit");
    });
  }

  function highlightTableCellIfInsideTable(matchFrom: number) {
    clearTableSearchHighlights();
    if (!activeRegex || !view.dom.querySelector("figure.table-figure")) return;
    const tables = findTablesInDoc(view.state);
    const hitTable = tables.find((t) => matchFrom >= t.from && matchFrom <= t.to);
    if (!hitTable) return;

    const fig =
      view.dom.querySelector<HTMLElement>(
        `figure.table-figure[data-from-pos="${hitTable.from}"], figure.table-figure[data-fromPos="${hitTable.from}"]`
      ) ||
      Array.from(view.dom.querySelectorAll<HTMLElement>("figure.table-figure")).find(
        (f) => Number(f.dataset.fromPos) === hitTable.from
      );
    if (!fig) return;

    const checkRe = new RegExp(activeRegex.source, activeRegex.flags.replace("g", ""));
    fig.querySelectorAll<HTMLElement>("th, td").forEach((cell) => {
      if (checkRe.test(cell.textContent || "")) {
        cell.classList.add("tbl-search-hit");
      }
    });
    fig.scrollIntoView({ block: "center" });
  }

  function cancelPending() {
    if (findDebounceTimer !== null) clearTimeout(findDebounceTimer);
    findDebounceTimer = null;
  }

  function clearHighlights() {
    clearTableSearchHighlights();
    if (view.dom.isConnected) view.dispatch({ effects: setSearchMatchesEffect.of(null) });
  }

  function performSearch(moveSelection = true) {
    cancelPending();
    const active = resolveView();
    if (active !== view) {
      clearHighlights();
      view = active;
    }
    const query = findInput.value;
    searchedDoc = view.state.doc;
    searchedQuery = query;
    positions = [];
    activeRegex = null;
    currentIndex = -1;
    clearTableSearchHighlights();
    findInput.classList.remove("regex-error");
    findInput.removeAttribute("aria-invalid");

    if (query) {
      try {
        activeRegex = new RegExp(isRegex ? query : escapeRegExp(query), isCaseSensitive ? "g" : "gi");
      } catch {
        findInput.classList.add("regex-error");
        findInput.setAttribute("aria-invalid", "true");
        findCount.textContent = "语法错误";
        clearHighlights();
        return;
      }
      const start = view.state.selection.main.from;
      visitMatches(searchedDoc.toString(), activeRegex, isWholeWord, (m) => {
        if (currentIndex === -1 && m.index >= start) currentIndex = positions.length / 2;
        positions.push(m.index, m.index + m[0].length);
      });
    }
    if (positions.length) {
      highlightMatch(Math.max(0, currentIndex), moveSelection);
    } else {
      findCount.textContent = "0/0";
      clearHighlights();
    }
  }

  function highlightMatch(index: number, moveSelection = true) {
    const total = positions.length / 2;
    if (index < 0 || index >= total) return;
    currentIndex = index;
    findCount.textContent = `${index + 1}/${total}`;
    const offset = Math.floor(index / HIGHLIGHT_PAGE) * HIGHLIGHT_PAGE;
    const matches = [];
    for (let i = offset; i < Math.min(offset + HIGHLIGHT_PAGE, total); i++) {
      matches.push({ from: positions[2 * i], to: positions[2 * i + 1] });
    }
    const anchor = positions[2 * index];
    view.dispatch({
      selection: moveSelection ? { anchor, head: positions[2 * index + 1] } : undefined,
      scrollIntoView: moveSelection,
      effects: setSearchMatchesEffect.of({ matches, currentIndex: index - offset }),
    });
    if (moveSelection) highlightTableCellIfInsideTable(anchor);
  }

  function stale() {
    return findDebounceTimer !== null || view !== resolveView() ||
      searchedDoc !== view.state.doc || searchedQuery !== findInput.value;
  }

  function navigate(delta: number) {
    if (composing) return;
    if (stale()) {
      performSearch(true);
      if (delta > 0) return;
    }
    const total = positions.length / 2;
    if (total) highlightMatch((currentIndex + delta + total) % total);
  }

  function replace(all: boolean) {
    if (composing) return;
    // 查询尚在防抖、文档刚修改、切换标签或左右分屏时，绝不能沿用旧偏移。
    if (stale()) performSearch(false);
    if (!activeRegex || currentIndex < 0 || view.state.readOnly) return;
    const raw = replaceInput.value;
    const text = view.state.doc.toString();
    if (all) {
      const changes = buildReplaceAllChanges(text, activeRegex, isWholeWord, raw, isRegex);
      view.dispatch({ changes, effects: forceRefreshEffect.of(true), userEvent: "input.replace.all" });
    } else {
      const from = positions[2 * currentIndex];
      const to = positions[2 * currentIndex + 1];
      activeRegex.lastIndex = from;
      const m = activeRegex.exec(text);
      if (!m || m.index !== from || m[0].length !== to - from) return;
      const insert = isRegex ? expandReplacement(m, raw) : raw;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        effects: forceRefreshEffect.of(true),
        userEvent: "input.replace",
      });
    }
    performSearch(true);
  }

  function scheduleSearch() {
    cancelPending();
    if (composing || bar.classList.contains("hidden")) return;
    findDebounceTimer = setTimeout(() => performSearch(true), 140);
  }
  findInput.addEventListener("input", scheduleSearch);
  bar.addEventListener("compositionstart", () => {
    composing = true;
    cancelPending();
  });
  bar.addEventListener("compositionend", (event) => {
    composing = false;
    if (event.target === findInput) scheduleSearch();
  });
  bar.addEventListener("keydown", (e) => {
    if (composing || e.isComposing || e.keyCode === 229) {
      e.stopPropagation();
      return;
    }
    if (e.key !== "Enter") return;
    if (e.target === findInput) {
      e.preventDefault();
      navigate(e.shiftKey ? -1 : 1);
    } else if (e.target === replaceInput) {
      e.preventDefault();
      replace(false);
    }
  });
  prevBtn.addEventListener("click", () => navigate(-1));
  nextBtn.addEventListener("click", () => navigate(1));

  caseBtn.addEventListener("click", () => {
    isCaseSensitive = !isCaseSensitive;
    caseBtn.classList.toggle("active", isCaseSensitive);
    caseBtn.setAttribute("aria-pressed", String(isCaseSensitive));
    performSearch(true);
  });

  wordBtn.addEventListener("click", () => {
    isWholeWord = !isWholeWord;
    wordBtn.classList.toggle("active", isWholeWord);
    wordBtn.setAttribute("aria-pressed", String(isWholeWord));
    performSearch(true);
  });

  regexBtn.addEventListener("click", () => {
    isRegex = !isRegex;
    regexBtn.classList.toggle("active", isRegex);
    regexBtn.setAttribute("aria-pressed", String(isRegex));
    performSearch(true);
  });

  toggleReplaceBtn.addEventListener("click", () => {
    const hidden = replaceRow.classList.toggle("hidden");
    toggleReplaceBtn.setAttribute("aria-expanded", String(!hidden));
    if (!replaceRow.classList.contains("hidden")) {
      replaceInput.focus();
    }
  });

  closeBtn.addEventListener("click", () => controller.close());
  replaceBtn.addEventListener("click", () => replace(false));
  replaceAllBtn.addEventListener("click", () => replace(true));

  const controller: FindReplaceController = {
    open(replaceMode = false) {
      bar.classList.remove("hidden");
      replaceRow.classList.toggle("hidden", !replaceMode);
      toggleReplaceBtn.setAttribute("aria-expanded", String(replaceMode));

      const activeView = resolveView();
      const sel = activeView.state.selection.main;
      if (!bar.contains(document.activeElement) && !sel.empty && sel.to - sel.from < 100) {
        const text = activeView.state.sliceDoc(sel.from, sel.to).trim();
        if (text && !text.includes("\n")) {
          findInput.value = text;
        }
      } else if (!bar.contains(document.activeElement)) {
        const domSel = window.getSelection()?.toString().trim() || "";
        if (domSel && domSel.length < 100 && !domSel.includes("\n")) {
          findInput.value = domSel;
        }
      }

      if (replaceMode && findInput.value) {
        replaceInput.focus();
        replaceInput.select();
      } else {
        findInput.focus();
        findInput.select();
      }

      performSearch(true);
    },
    close() {
      bar.classList.add("hidden");
      cancelPending();
      composing = false;
      positions = [];
      searchedDoc = null;
      activeRegex = null;
      clearHighlights();
      resolveView().focus();
    },
    notifyDocChanged() {
      if (!bar.classList.contains("hidden") && !composing && findDebounceTimer === null && stale()) {
        performSearch(false);
      }
    },
  };

  window.addEventListener("focusin", () => {
    if (resolveView() !== view && !bar.classList.contains("hidden")) {
      // 避免在编辑器自身的 focus 更新中嵌套 dispatch。
      void Promise.resolve().then(controller.notifyDocChanged);
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || composing) return;
    if (e.key === "Escape" && !bar.classList.contains("hidden")) {
      e.preventDefault();
      controller.close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      controller.open(false);
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      controller.open(true);
    }
  });

  return controller;
}
