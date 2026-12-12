/** 旧版 WebKitGTK 可能没有异步剪贴板 API，或未授予其写入权限。 */
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 仅在浏览器确认已写入后返回成功；否则尝试兼容路径。
  }
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  // 在 copy 事件里直接写纯文本，不移动焦点、不破坏编辑器和表格的原选区。
  let handled = false;
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    try {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopImmediatePropagation();
      handled = true;
    } catch {
      // 宿主可能拒绝访问系统剪贴板。
    }
  };
  document.addEventListener("copy", write, true);
  try {
    return document.execCommand("copy") && handled;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", write, true);
  }
}
