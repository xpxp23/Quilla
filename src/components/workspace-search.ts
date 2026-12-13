import type { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import { pathKey } from "../utils/path-key";
import { pulseSearchMatch } from "../editor/extensions/search-highlighter";
import "./workspace-search.css";

interface Hit { file: string; line: number; text: string }
interface Options {
  view(): EditorView | null;
  path(): string | null;
  open(path: string): Promise<boolean>;
}

const LIMIT = 500;
const PAGE_SIZE = 40;

/** Yield between batches on WebKitGTK. Search a stable CodeMirror snapshot
 * without joining the entire note or sending unsaved text over IPC. */
async function searchDocument(doc: Text, query: string, exact: boolean, current: () => boolean) {
  const terms = (exact ? query : query.toLowerCase()).split(/\s+/);
  const hits: Hit[] = [];
  let line = 0;
  let start = performance.now();
  for (const raw of doc.iterLines()) {
    line++;
    if (line % 256 === 0 && performance.now() - start > 7) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!current()) return [];
      start = performance.now();
    }
    const text = exact ? raw : raw.toLowerCase();
    if (!terms.every((term) => text.includes(term))) continue;
    const from = Math.max(0, text.indexOf(terms[0]) - 48);
    const snippet = raw.slice(from, from + 220).trim();
    hits.push({ file: "", line, text: (from ? "…" : "") + snippet + (raw.length > from + 220 ? "…" : "") });
    if (hits.length === LIMIT) break;
  }
  return hits;
}

function resultRow(hit: Hit, label: string, terms: RegExp) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "search-result-item";
  row.title = hit.file || hit.text;
  const file = document.createElement("span");
  file.className = "search-result-file";
  file.textContent = label;
  const line = document.createElement("span");
  line.className = "search-result-line";
  line.textContent = "L" + hit.line;
  const snippet = document.createElement("span");
  snippet.className = "search-result-text";
  snippet.appendChild(line);
  hit.text.split(terms).forEach((part, index) => {
    if (index % 2 === 0) snippet.appendChild(document.createTextNode(part));
    else {
      const mark = document.createElement("mark");
      mark.className = "search-keyword-hit";
      mark.textContent = part;
      snippet.appendChild(mark);
    }
  });
  row.append(file, snippet);
  return row;
}

export class WorkspaceSearch {
  private input = document.querySelector<HTMLInputElement>("#workspace-search-input")!;
  private scope = document.querySelector<HTMLSelectElement>("#search-scope")!;
  private results = document.getElementById("workspace-search-results")!;
  private meta = document.getElementById("workspace-search-meta")!;
  private exact = false;
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private composing = false;
  private needsRefresh = false;
  private root: string | null = null;

  constructor(private options: Options) {
    const toggle = document.getElementById("workspace-search-case-btn")!;
    toggle.addEventListener("click", () => {
      this.exact = !this.exact;
      toggle.classList.toggle("active", this.exact);
      toggle.setAttribute("aria-pressed", String(this.exact));
      void this.search();
    });
    this.scope.addEventListener("change", () => void this.search());
    this.input.addEventListener("compositionstart", () => {
      this.composing = true;
      this.cancel();
    });
    this.input.addEventListener("compositionend", () => {
      this.composing = false;
      this.queue();
    });
    this.input.addEventListener("input", () => this.queue());
    this.input.addEventListener("keydown", (event) => {
      if (this.composing || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        void this.search();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        this.results.querySelector<HTMLButtonElement>("button")?.focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (this.input.value) void this.search("");
        else this.options.view()?.focus();
      }
    });
    this.results.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return;
      event.preventDefault();
      const row = (event.target as HTMLElement).closest("button");
      if (event.key === "Escape" || (event.key === "ArrowUp" && !row?.previousElementSibling)) {
        this.input.focus();
        return;
      }
      const target = event.key === "ArrowUp" ? row?.previousElementSibling : row?.nextElementSibling;
      (target as HTMLElement | null)?.focus();
    });
    this.setWorkspace(null);
  }

  setWorkspace(root: string | null) {
    const switched = this.root !== root;
    this.root = root;
    this.scope.options[0].disabled = !root;
    if (switched || !root) this.scope.value = root ? "workspace" : "document";
    if (switched) this.changed(root ? "workspace" : "document");
  }

  changed(scope: "document" | "workspace") {
    if (this.scope.value !== scope || !this.input.value.trim()) return;
    this.cancel();
    this.needsRefresh = true;
    this.resume();
  }

  resume() {
    if (this.needsRefresh && document.body.classList.contains("pin-outline") &&
        document.getElementById("panel-search")?.classList.contains("active")) {
      this.queue();
    }
  }

  private cancel() {
    clearTimeout(this.timer);
    return ++this.revision;
  }

  private queue() {
    this.cancel();
    if (this.composing) return;
    if (!this.input.value.trim()) void this.search();
    else this.timer = setTimeout(() => void this.search(), 190);
  }

  private message(text: string) {
    this.results.replaceChildren();
    this.meta.classList.toggle("hidden", !text);
    this.meta.textContent = text;
  }

  async search(value = this.input.value) {
    this.needsRefresh = false;
    const request = this.cancel();
    if (value !== this.input.value) this.input.value = value;
    const query = value.trim();
    if (!query) { this.message(""); return; }
    const current = () => request === this.revision;
    const doc = this.scope.value === "document" ? this.options.view()?.state.doc : null;
    this.message("正在搜索…");
    try {
      const hits = doc ? await searchDocument(doc, query, this.exact, current)
        : await invoke<Hit[]>("search_workspace_content", { keyword: query, caseSensitive: this.exact });
      if (!current()) return;
      if (!hits.length) { this.message("没有找到匹配的内容"); return; }
      const count = hits.length >= LIMIT ? "前 500 处匹配" : hits.length + " 处匹配";
      this.message(doc ? "当前文档 · " + count : new Set(hits.map((hit) => hit.file)).size + " 个文件 · " + count);
      const terms = query.split(/\s+/);
      const escaped = terms.map((t) => t.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"));
      const pattern = new RegExp("(" + escaped.join("|") + ")", this.exact ? "g" : "gi");
      const primary = terms.find((term) => !term.startsWith("#")) ?? terms[0];
      let rendered = 0;
      const nextPage = () => {
        if (!current()) return;
        const batch = document.createDocumentFragment();
        const end = Math.min(hits.length, rendered + PAGE_SIZE);
        for (; rendered < end; rendered++) {
          const hit = hits[rendered];
          const label = doc ? "当前文档" : hit.file.slice((this.root || "").length).replace(/^[\\/]/, "");
          const row = resultRow(hit, label, pattern);
          row.addEventListener("click", async () => {
            if (!current()) return;
            if (!doc && !await this.options.open(hit.file)) return;
            const view = this.options.view();
            if (!view || !current()) return;
            if (doc ? view.state.doc !== doc : pathKey(this.options.path() || "") !== pathKey(hit.file)) return;
            pulseSearchMatch(view, hit.line, primary, this.exact);
          });
          batch.appendChild(row);
        }
        if (rendered < hits.length) {
          const more = document.createElement("button");
          more.type = "button";
          more.className = "search-more";
          more.textContent = "显示更多（剩余 " + (hits.length - rendered) + " 处）";
          more.addEventListener("click", () => {
            const before = rendered;
            more.remove();
            nextPage();
            (this.results.children[before] as HTMLElement)?.focus();
          });
          batch.appendChild(more);
        }
        this.results.appendChild(batch);
      };
      nextPage();
    } catch {
      if (current()) this.message("搜索未完成，请重试");
    }
  }
}
