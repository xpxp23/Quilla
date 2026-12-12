/** WebKitGTK 4.0 不能依赖 inert、showModal() 或 addEventListener({signal})。 */
export function activateDialog(overlay: HTMLElement, initial: HTMLElement, cancel: () => void) {
  const previous = document.activeElement;
  // 可复用的浮层重新打开时要回到最上层。
  document.body.appendChild(overlay);
  overlay.classList.remove("hidden");
  const onKeyDown = (e: KeyboardEvent) => {
    // 不让关闭标签、保存、打印等全局快捷键穿过模态框。
    e.stopPropagation();
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (e.key === "Tab") {
      const buttons = Array.from(overlay.querySelectorAll<HTMLElement>(
        "button, input, select, textarea, a[href], [tabindex]"
      )).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
      if (!buttons.length) return;
      e.preventDefault();
      const current = buttons.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (current <= 0 ? buttons.length - 1 : current - 1) : (current + 1) % buttons.length;
      buttons[next].focus();
    }
  };
  // 点击非交互区后，旧 WebKit 可能把焦点移到 body，恢复到框内以免误操作。
  const recoverFocus = (e: KeyboardEvent) => {
    if (e.target !== document.body || overlay.classList.contains("hidden")) return;
    const dialogs = document.querySelectorAll(".ty-modal-overlay:not(.hidden), .ty-quick-open-overlay:not(.hidden)");
    if (dialogs[dialogs.length - 1] !== overlay) return;
    initial.focus();
    onKeyDown(e);
  };
  overlay.addEventListener("keydown", onKeyDown);
  window.addEventListener("keydown", recoverFocus, true);
  initial.focus();
  return () => {
    overlay.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keydown", recoverFocus, true);
    overlay.classList.add("hidden");
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
}
