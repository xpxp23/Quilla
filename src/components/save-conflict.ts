import { invoke } from "@tauri-apps/api/core";
import { activateDialog } from "./dialog-focus";
import { computeLineDiff, type DiffRow } from "./time-machine";
import "./save-conflict.css";

export function conflictCopyName(title: string): string {
  const dot = title.lastIndexOf(".");
  return dot > 0 ? title.slice(0, dot) + " - 副本" + title.slice(dot)
    : (title || "未命名") + " - 副本.md";
}

// A large completely rewritten document can exhaust an older WebView with
// Myers traces or thousands of nodes. Show the first difference in that case.
function exceedsDiffBudget(text: string): boolean {
  if (text.length > 256 * 1024) return true;
  let lines = 1;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (i - start > 2000) return true;
    if (text[i] === "\n") {
      if (++lines > 600) return true;
      start = i + 1;
    }
  }
  return false;
}

type PreviewRow = DiffRow | { type: "gap"; text: string };

export function conflictPreview(disk: string, editor: string): {
  rows: PreviewRow[];
  summary: string;
} {
  const a = disk.replace(/\r\n?/g, "\n");
  const b = editor.replace(/\r\n?/g, "\n");
  if (a === b) return { rows: [], summary: "忽略换行符后两份正文相同，原文件未被覆盖。" };

  if (exceedsDiffBudget(a) || exceedsDiffBudget(b)) {
    let at = 0;
    let line = 1;
    let start = 0;
    while (at < a.length && a[at] === b[at]) {
      if (a[at] === "\n") {
        line++;
        start = at + 1;
      }
      at++;
    }
    const excerpt = (text: string) => {
      const from = Math.max(start, at - 100);
      const end = text.indexOf("\n", at);
      const to = Math.min(at + 180, end === -1 ? text.length : end);
      return (from > start ? "…" : "") + text.slice(from, to) +
        (to < text.length ? (text[to] === "\n" ? " ↵" : "…") : " ⟨文末⟩");
    };
    return {
      rows: [
        { type: "del", oldLine: line, text: excerpt(a) },
        { type: "add", newLine: line, text: excerpt(b) },
      ],
      summary: "文档较长，仅预览首处差异。另存副本会保留完整内容。",
    };
  }

  const diff = computeLineDiff(a, b);
  const rows: PreviewRow[] = [];
  let hidden = 0;
  let truncated = false;
  for (let i = 0; i < diff.length; i++) {
    const row = diff[i];
    if (row.type === "equal" &&
        (!diff[i - 1] || diff[i - 1].type === "equal") &&
        (!diff[i + 1] || diff[i + 1].type === "equal")) {
      hidden++;
      continue;
    }
    if (rows.length + (hidden ? 1 : 0) >= 160) {
      truncated = true;
      break;
    }
    if (hidden) rows.push({ type: "gap", text: "已省略 " + hidden + " 行相同内容" });
    hidden = 0;
    rows.push(row);
  }
  if (hidden && !truncated && rows.length < 160) {
    rows.push({ type: "gap", text: "已省略 " + hidden + " 行相同内容" });
  }
  return {
    rows,
    summary: truncated ? "仅预览前一部分差异。另存副本会保留完整内容。" : "对比结果只读，未改动原文件。",
  };
}

function renderPreview(panel: HTMLElement, disk: string, editor: string): string {
  const preview = conflictPreview(disk, editor);
  const fragment = document.createDocumentFragment();
  for (const item of preview.rows) {
    const row = document.createElement("div");
    row.className = "save-conflict-row is-" + item.type;
    if (item.type === "gap") {
      row.textContent = item.text;
    } else {
      const gutter = document.createElement("span");
      gutter.className = "save-conflict-gutter";
      gutter.textContent = String(item.newLine ?? item.oldLine) +
        (item.type === "add" ? " +" : item.type === "del" ? " −" : "  ");
      const body = document.createElement("span");
      body.className = "save-conflict-text";
      body.textContent = item.text || "↵";
      row.appendChild(gutter);
      row.appendChild(body);
    }
    fragment.appendChild(row);
  }
  panel.textContent = "";
  panel.appendChild(fragment);
  panel.hidden = !preview.rows.length;
  panel.scrollTop = 0;
  return preview.summary;
}

/** Read-only inspection. The caller retains the original tab and save lock. */
export function showSaveConflictDialog(options: {
  path: string;
  getEditorText: () => string | null;
  compareImmediately: boolean;
}): Promise<"copy" | "cancel"> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.id = "ty-save-conflict-modal";
    overlay.className = "ty-modal-overlay";
    overlay.innerHTML = `
      <div class="ty-modal-card save-conflict-card" role="dialog" aria-modal="true"
           aria-labelledby="conflict-title" aria-describedby="conflict-path conflict-hint">
        <div class="save-conflict-body">
          <h2 id="conflict-title">保存冲突</h2>
          <div id="conflict-path"></div>
          <div id="conflict-hint">磁盘文件已改变或无法读取，未覆盖原文件。另存后将切换至副本。</div>
          <div id="conflict-summary" role="status"></div>
          <div class="save-conflict-legend" hidden><span>− 磁盘版本</span><span>+ 我的编辑</span></div>
          <div id="conflict-preview" role="region" aria-label="只读差异对比" tabindex="0" hidden></div>
        </div>
        <div class="save-dialog-footer">
          <button type="button" class="save-dialog-btn btn-discard" id="conflict-compare" aria-controls="conflict-preview">对比差异</button>
          <button type="button" class="save-dialog-btn btn-cancel" id="conflict-cancel">继续编辑</button>
          <button type="button" class="save-dialog-btn btn-save" id="conflict-copy">另存副本…</button>
        </div>
      </div>`;
    overlay.querySelector("#conflict-path")!.textContent = options.path;
    const compare = overlay.querySelector<HTMLButtonElement>("#conflict-compare")!;
    const preview = overlay.querySelector<HTMLElement>("#conflict-preview")!;
    const summary = overlay.querySelector<HTMLElement>("#conflict-summary")!;
    const legend = overlay.querySelector<HTMLElement>(".save-conflict-legend")!;
    let finished = false;
    let reading = false;

    const finish = (choice: "copy" | "cancel") => {
      if (finished) return;
      finished = true;
      releaseFocus();
      overlay.remove();
      resolve(choice);
    };
    const cancel = () => finish("cancel");
    const inspect = async () => {
      if (reading || finished) return;
      reading = true;
      compare.setAttribute("aria-disabled", "true");
      summary.textContent = "正在读取磁盘版本…";
      preview.hidden = legend.hidden = true;
      try {
        const disk = await invoke<string>("read_file_content", { path: options.path, readOnly: true });
        if (finished) return;
        const editor = options.getEditorText();
        if (editor === null) return cancel();
        summary.textContent = renderPreview(preview, disk, editor);
        legend.hidden = preview.hidden;
        overlay.classList.toggle("has-preview", !preview.hidden);
        compare.textContent = "刷新对比";
      } catch {
        if (finished) return;
        summary.textContent = "无法读取磁盘版本。文件可能已移走或暂时不可读，仍可另存副本。";
        compare.textContent = "重新对比";
      } finally {
        reading = false;
        compare.removeAttribute("aria-disabled");
      }
    };

    overlay.querySelector("#conflict-cancel")!.addEventListener("click", cancel);
    overlay.querySelector("#conflict-copy")!.addEventListener("click", () => finish("copy"));
    compare.addEventListener("click", inspect);
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        cancel();
      }
    });
    overlay.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && (e.isComposing || e.repeat || e.keyCode === 229)) {
        e.preventDefault();
      }
    });
    const releaseFocus = activateDialog(overlay, compare, cancel);
    if (options.compareImmediately) void inspect();
  });
}
