import type { EditorView } from "@codemirror/view";
import { getRecentFiles, clearRecentFiles } from "./quick-open";
import { pathKey } from "../utils/path-key";
import "./start-page.css";

interface StartActions {
  openFile(): void;
  openPath(path: string): void;
  startWriting(text: string, title?: string): void;
}

const templates = [
  {
    title: "每日笔记", description: "日期、随记与待办",
    icon: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
    text: (date: string) => `# ${date}\n\n## 随记\n\n\n\n## 今日待办\n\n- [ ] \n`,
  },
  {
    title: "会议纪要", description: "议题、讨论与决议",
    icon: '<path d="M4 4h16v13H9l-5 4V4Zm4 5h8m-8 4h5"/>',
    text: (date: string) => `# 会议纪要\n\n日期　${date}\n\n参会人　\n\n## 议题\n\n\n\n## 讨论与决议\n\n\n\n## 后续行动\n\n- [ ] \n`,
  },
  {
    title: "项目计划", description: "目标、里程碑与分工",
    icon: '<path d="M4 6l2 2 3-4m3 2h8M4 13l2 2 3-4m3 2h8M4 20h5m3 0h8"/>',
    text: (date: string) => `# 项目计划\n\n启动日期　${date}\n\n## 目标\n\n\n\n## 里程碑\n\n| 事项 | 负责人 | 截止日期 |\n| --- | --- | --- |\n|  |  |  |\n\n## 下一步\n\n- [ ] \n`,
  },
];

function localDate() {
  const today = new Date();
  return [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

function icon(paths: string) {
  return `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

/** This surface never owns editor text, history, or a file on disk. */
export class StartPage {
  private root = document.getElementById("start-page")!;
  private recent = document.getElementById("sidebar-recent")!;
  private rows = new Map<string, HTMLButtonElement>();
  private activePath: string | null = null;

  constructor(private view: EditorView, private actions: StartActions) {
    const list = document.getElementById("starter-templates")!;
    for (const template of templates) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "starter-template";
      button.innerHTML = `<span class="starter-symbol">${icon(template.icon)}</span>
        <span class="starter-title">${template.title}</span>
        <span class="starter-description">${template.description}</span>
        ${icon('<path d="m9 6 6 6-6 6"/>')}`;
      button.addEventListener("click", () => {
        const date = localDate();
        this.actions.startWriting(template.text(date), date + " " + template.title + ".md");
      });
      list.appendChild(button);
    }
    document.getElementById("start-new")!.addEventListener("click", () => this.actions.startWriting(""));
    document.getElementById("start-open")!.addEventListener("click", actions.openFile);
    document.getElementById("recent-clear")!.addEventListener("click", clearRecentFiles);
    window.addEventListener("quilla-recent-changed", () => this.refreshRecent());
    window.addEventListener("storage", (event) => {
      if (event.key === "typora_recent_files") this.refreshRecent();
    });
    // Leave composition and paste entirely to CodeMirror on both engines.
    for (const name of ["beforeinput", "compositionstart", "paste", "drop"]) {
      view.contentDOM.addEventListener(name, () => this.dismiss(), true);
    }
    this.refreshRecent();
  }

  get visible() { return !this.root.hidden; }

  show() {
    if (this.view.state.doc.length || this.activePath) return;
    this.root.hidden = false;
    document.body.classList.add("at-start");
    this.view.focus();
  }

  dismiss() {
    if (!this.visible) return;
    this.root.hidden = true;
    document.body.classList.remove("at-start");
  }

  setPath(path: string | null) {
    this.dismiss();
    if (this.activePath === path) return;
    if (this.activePath) this.rows.get(pathKey(this.activePath))?.removeAttribute("aria-current");
    this.activePath = path;
    if (path) this.rows.get(pathKey(path))?.setAttribute("aria-current", "page");
  }

  private refreshRecent() {
    const files = getRecentFiles();
    document.getElementById("recent-clear")!.hidden = !files.length;
    const fragment = document.createDocumentFragment();
    const next = new Map<string, HTMLButtonElement>();
    for (const file of files) {
      const key = pathKey(file.path);
      if (next.has(key)) continue;
      const existing = this.rows.get(key);
      if (existing && existing.title === file.path) {
        fragment.appendChild(existing);
        next.set(key, existing);
        continue;
      }
      const row = document.createElement("button");
      row.type = "button";
      row.className = "recent-entry";
      row.title = file.path;
      if (this.activePath && key === pathKey(this.activePath)) {
        row.setAttribute("aria-current", "page");
      }
      row.innerHTML = icon('<path d="M6 3h8l5 5v13H6zM14 3v5h5M9 12h7m-7 4h5"/>');
      const text = document.createElement("span");
      text.textContent = file.name;
      const parent = document.createElement("small");
      parent.textContent = file.path.slice(0, -file.name.length).replace(/[\\/]$/, "");
      text.appendChild(parent);
      row.appendChild(text);
      row.addEventListener("click", () => this.actions.openPath(file.path));
      fragment.appendChild(row);
      next.set(key, row);
    }
    this.rows = next;
    this.recent.replaceChildren(fragment);
  }
}
