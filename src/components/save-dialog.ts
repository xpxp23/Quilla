import { activateDialog } from "./dialog-focus";

/**
 * 优雅的非阻塞全局轻提示 (Toast Notification)，彻底替代生硬的浏览器原生 alert()
 */
export function showToast(
  message: string,
  type: "info" | "success" | "error" = "info",
  durationMs: number = 2800
) {
  let container = document.getElementById("ty-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "ty-toast-container";
    container.className = "ty-toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.className = `ty-toast ty-toast-${type}`;
  const iconSvg =
    type === "error"
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`
      : type === "success"
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`;

  const span = document.createElement("span");
  span.textContent = message;
  toast.innerHTML = iconSvg;
  toast.appendChild(span);

  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add("fade-out");
    setTimeout(() => toast.remove(), 220);
  }, durationMs);
}

type SaveChoice = "save" | "discard" | "cancel";
let cancelActive: (() => void) | null = null;

/** 新请求替换旧请求时，先以取消结束旧 Promise，而不是直接移除 DOM。 */
function askConfirmation<T>(options: {
  id: string;
  title: string;
  question: string;
  description: string;
  buttons: { id: string; style: string; text: string; value: T }[];
  cancel: T;
}): Promise<T> {
  cancelActive?.();
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.id = options.id;
    overlay.className = "ty-modal-overlay";
    overlay.innerHTML = `
      <div class="ty-modal-card save-confirm-dialog" role="alertdialog" aria-modal="true"
           aria-labelledby="confirm-question" aria-describedby="confirm-description">
        <div class="save-dialog-header"></div>
        <div class="save-dialog-body">
          <div class="save-dialog-primary-text" id="confirm-question"></div>
          <div class="save-dialog-secondary-text" id="confirm-description"></div>
        </div>
        <div class="save-dialog-footer"></div>
      </div>
    `;
    overlay.querySelector(".save-dialog-header")!.textContent = options.title;
    overlay.querySelector("#confirm-question")!.textContent = options.question;
    overlay.querySelector("#confirm-description")!.textContent = options.description;
    const footer = overlay.querySelector(".save-dialog-footer")!;
    const finish = (choice: T) => {
      if (cancelActive !== cancel) return;
      cancelActive = null;
      releaseFocus();
      overlay.remove();
      resolve(choice);
    };
    const cancel = () => finish(options.cancel);
    const buttons = options.buttons.map(({ id, style, text, value }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.className = "save-dialog-btn " + style;
      button.textContent = text;
      button.addEventListener("click", () => finish(value));
      footer.appendChild(button);
      return button;
    });

    const cancelBtn = buttons.find((_, i) => options.buttons[i].value === options.cancel);
    overlay.addEventListener("click", (e) => {
      // 点击正文或选择文件名后，不把焦点留在不可逆操作上。
      if (!(e.target as HTMLElement).closest("button")) cancelBtn?.focus();
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        cancel();
      }
    });
    // 让按钮原生处理 Enter / Space，绝不能把「取消」上的回车解释成「保存」。
    overlay.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && (e.repeat || e.isComposing || e.keyCode === 229)) {
        e.preventDefault();
      }
    });
    cancelActive = cancel;
    const releaseFocus = activateDialog(overlay, buttons[0], cancel);
  });
}

export function showDeleteConfirmDialog(itemName: string): Promise<boolean> {
  return askConfirmation({
    id: "ty-delete-confirm-modal",
    title: "删除确认",
    question: `确定要永久删除“${itemName}”吗？`,
    description: "该项将从磁盘移除，无法撤销。",
    buttons: [
      { id: "del-dlg-btn-cancel", style: "btn-cancel", text: "取消", value: false },
      { id: "del-dlg-btn-confirm", style: "btn-danger", text: "永久删除", value: true },
    ],
    cancel: false,
  });
}

export function showSaveConfirmDialog(options?: { fileName?: string }): Promise<SaveChoice> {
  return askConfirmation<SaveChoice>({
    id: "ty-save-confirm-modal",
    title: "保存",
    question: "是否保存更改？",
    description: `如果不保存，你对“${options?.fileName || "当前文档"}”的更改将会丢失。`,
    buttons: [
      { id: "save-dlg-btn-save", style: "btn-save", text: "保存", value: "save" },
      { id: "save-dlg-btn-discard", style: "btn-discard", text: "放弃更改", value: "discard" },
      { id: "save-dlg-btn-cancel", style: "btn-cancel", text: "取消", value: "cancel" },
    ],
    cancel: "cancel",
  });
}

export function showAssetCleanupConfirmDialog(directory: string, count: number): Promise<boolean> {
  return askConfirmation({
    id: "ty-cleanup-confirm-modal",
    title: "整理图片资源",
    question: `将所选的 ${count} 张图片移到隔离区？`,
    description: `扫描范围：${directory}\n将重新检查磁盘上的引用。请先保存其他窗口中的文档；工作区外的引用不会被检查。图片可从「偏好设置 → 隔离区」恢复。`,
    buttons: [
      { id: "cleanup-cancel", style: "btn-cancel", text: "取消", value: false },
      { id: "cleanup-confirm", style: "btn-save", text: "移至隔离区", value: true },
    ],
    cancel: false,
  });
}
