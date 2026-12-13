// pnpm dev 后访问 /tests/editor-browser.html。使用真实 CodeMirror 视图，模拟 DOM 事件；不代替系统输入法实测。
import { copyPlainText } from "../src/editor/clipboard";
import { undo } from "@codemirror/commands";
import {
  adaptEditorStateForView,
  createEditor,
  createEditorStateForView,
  flushPendingEditorChanges,
  type EditorCallbacks,
} from "../src/editor";
import { parseDroppedFileUri } from "../src/editor/extensions/image-handler";
import { setActiveDocumentPath, setViewDocumentPath } from "../src/editor/extensions/live-preview";
import { imeState } from "../src/editor/extensions/ime-guard";

const log = document.getElementById("log")!;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(condition: boolean, detail: string) {
  if (!condition) failures++;
  log.textContent += (condition ? "✓ " : "✗ ") + detail + "\n";
}
function tracker() {
  const updates: string[] = [];
  const stats: number[] = [];
  let outlines = 0;
  const callbacks: EditorCallbacks = {
    onChange: (content) => updates.push(content),
    onStatsUpdate: (words) => stats.push(words),
    onOutlineUpdate: () => outlines++,
  };
  return { updates, stats, callbacks, outlines: () => outlines };
}
const pressEnter = (node: HTMLElement) => node.dispatchEvent(new KeyboardEvent("keydown", {
  key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true,
}));
const composition = (node: HTMLElement, type: string, data = "") =>
  node.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));

async function run() {
  // 仅模拟 Tauri 的文件操作；不要在宿主里触发真实文件读写。
  const drops: Array<(event: { payload: { type: string; paths: string[] } }) => void> = [];
  const copyPaths: string[] = [];
  const saves: Array<{ path: string; done: (path: string) => void }> = [];
  (window as any).__TAURI__ = {
    window: { appWindow: { onFileDropEvent: (fn: (typeof drops)[number]) => drops.push(fn) } },
    invoke: async (cmd: string, args: any) => {
      if (cmd === "save_image_asset") {
        return new Promise<string>((done) => saves.push({ path: args.docPath, done }));
      }
      if (cmd === "copy_image_to_assets") {
        copyPaths.push(args.docPath);
        return "./assets/drop.png";
      }
      return null;
    },
  };
  const a = tracker();
  const b = tracker();
  const left = createEditor(document.getElementById("left")!, "甲乙丙\n丁戊", a.callbacks);
  const right = createEditor(document.getElementById("right")!, "新文档", b.callbacks);
  const replace = (text: string) => left.setState(createEditorStateForView(left, text));

  left.dispatch({ changes: { from: 0, insert: "旧" } });
  replace("x\ny");
  await wait(170);
  check(!a.updates.length, "切换文档后没有上一文档延迟发来的通知");
  left.dispatch({ changes: { from: 0, insert: "一 " } });
  flushPendingEditorChanges(left);
  check(a.updates.join("") === "一 x\ny" && a.stats[a.stats.length - 1] === 3, "同样行数的文档不会继承旧词数");
  check(a.outlines() === 1, "修改正文未重建大纲");
  left.dispatch({ changes: { from: 0, insert: "# " } });
  flushPendingEditorChanges(left);
  check(a.outlines() === 2, "新增标题后更新大纲");
  right.dispatch({ changes: { from: 0, insert: "分屏" } });
  flushPendingEditorChanges(right);
  left.setState(adaptEditorStateForView(left, right.state));
  check(undo(left) && left.state.doc.toString() === "新文档", "切换分屏保留撤销历史");
  flushPendingEditorChanges(left);
  check(b.updates.length === 1 && a.updates[a.updates.length - 1] === "新文档", "分屏切换后不串用事件回调");

  replace("1. 项目");
  left.focus();
  left.dispatch({ selection: { anchor: left.state.doc.length } });
  composition(left.contentDOM, "compositionstart");
  const unconsumed = pressEnter(left.contentDOM);
  check(unconsumed && left.state.doc.toString() === "1. 项目", "候选词尚未落入 DOM 时 Enter 不触发列表续行");
  composition(right.contentDOM, "compositionstart");
  composition(left.contentDOM, "compositionend", "中");
  const confirmation = pressEnter(left.contentDOM);
  check(confirmation && left.state.doc.toString() === "1. 项目", "合成结束时的确认键不产生额外换行");
  // CodeMirror also guards Safari's first post-composition key for 100ms.
  // Test the independent editor guard first, then a fresh user keypress.
  await wait(70);
  check(!imeState.isViewComposing(left) && imeState.isViewComposing(right), "左右分屏输入法状态独立");
  composition(right.contentDOM, "compositionend");
  await wait(60);
  pressEnter(left.contentDOM);
  check(left.state.doc.toString().includes("\n2. "), "结束合成后恢复列表续行");

  replace("| 列 |\n| --- |\n| 原文 |");
  const cell = left.dom.querySelector<HTMLElement>("tbody .tbl-cell-editor")!;
  cell.focus();
  composition(cell, "compositionstart");
  cell.textContent = "zhong";
  cell.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  await wait(320);
  check(!left.state.doc.toString().includes("zhong"), "停留在表格候选词上不写入拼音预编辑文本");
  cell.textContent = "中";
  composition(cell, "compositionend", "中");
  cell.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flushPendingEditorChanges(left);
  check(left.state.doc.toString().includes("中") && a.updates[a.updates.length - 1].includes("中"),
    "单元格输入后立即保存包含刚上屏的汉字");

  replace("正文\n\n~~~json\n{\"a\":1}\n~~~\n");
  const digit = left.state.doc.toString().indexOf("1");
  left.dispatch({ changes: { from: digit, to: digit + 1, insert: "2" } });
  left.dom.querySelector<HTMLElement>(".code-format-btn")!.click();
  check(left.state.doc.toString().includes("2") && !left.state.doc.toString().includes("1"),
    "编辑代码块后格式化不会恢复旧内容");
  replace("第一行\n\n[TOC]\n\n正文\n\n# 原标题\n");
  left.dispatch({ changes: { from: left.state.doc.line(5).to, insert: "追加一段文字" } });
  left.dom.querySelector<HTMLElement>(".cm-toc-item")!.click();
  check(left.state.selection.main.head === left.state.doc.line(7).from,
    "在标题前追加正文后，目录仍跳到正确位置");
  left.dispatch({ changes: { from: left.state.doc.line(7).to, insert: "更新" } });
  check(left.dom.querySelector(".cm-toc-item")?.textContent === "原标题更新", "目录随标题改名刷新");

  // 模拟没有 navigator.clipboard 的旧宿主，确认旧 API 只复制纯文本且监听会被清理。
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const originalExec = document.execCommand;
  try {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const data = new DataTransfer();
    document.execCommand = () => {
      document.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return true;
    };
    check(await copyPlainText("麒麟测试") && data.getData("text/plain") === "麒麟测试", "旧剪贴板复制纯文本");
    data.clearData();
    document.execCommand("copy");
    check(!data.getData("text/plain"), "普通复制未残留上次文本");
    document.execCommand = () => false;
    check(!(await copyPlainText("无法复制")), "剪贴板失败时不报告成功");
  } finally {
    document.execCommand = originalExec;
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }

  check(parseDroppedFileUri("file:///home/user/%E9%BA%92%E9%BA%9F%201.md") === "/home/user/麒麟 1.md" &&
    parseDroppedFileUri("file://localhost/C:/test%201.md") === "C:/test 1.md",
    "Peony 中文路径和 Windows localhost 路径正确解码");
  setActiveDocumentPath("/主屏/a.md", left);
  setViewDocumentPath(right, "/副屏/b.md");
  right.focus();
  // The Tauri drop bridge is a lazy module on a cold Vite server.
  for (let n = 0; n < 200 && !drops.length; n++) await wait(10);
  for (const drop of drops) drop({ payload: { type: "drop", paths: ["/图片/test.png"] } });
  for (let n = 0; n < 100 && !right.state.doc.toString().includes("drop.png"); n++) await wait(5);
  check(drops.length === 1 && copyPaths.join("") === "/副屏/b.md" &&
    right.state.doc.toString().includes("drop.png") && !left.state.doc.toString().includes("drop.png"),
    "Tauri 窗口拖入一次只投递给当前分屏，使用本视图目录");
  const pasteImage = async () => {
    const before = saves.length;
    const transfer = new DataTransfer();
    transfer.items.add(new File(["fixture"], "test.png", { type: "image/png" }));
    right.contentDOM.dispatchEvent(new ClipboardEvent("paste", {
      clipboardData: transfer, bubbles: true, cancelable: true,
    }));
    for (let n = 0; n < 100 && saves.length === before; n++) await wait(5);
    return saves[before];
  };
  const pending = await pasteImage();
  right.setState(createEditorStateForView(right, "另一篇"));
  setViewDocumentPath(right, "/副屏/c.md");
  pending.done("./assets/old.png");
  await wait(10);
  check(pending.path === "/副屏/b.md" && right.state.doc.toString() === "另一篇", "异步图片不写入后来打开的标签");
  right.dispatch({ selection: { anchor: 1 } });
  const delayed = await pasteImage();
  right.dispatch({ changes: { from: 0, insert: "先" }, selection: { anchor: 4 } });
  delayed.done("./assets/mapped.png");
  await wait(10);
  const mapped = right.state.doc.toString();
  check(mapped.startsWith("先另![") && mapped.endsWith("一篇") && right.state.selection.main.head === mapped.length,
    "同一文档继续输入后，异步图片插入点随原文移动且不抢光标");

  const count = a.updates.length;
  left.destroy();
  right.destroy();
  await wait(200);
  check(a.updates.length === count, "销毁编辑器后不再触发变更回调");
}

run()
  .catch((error) => check(false, String(error.stack || error)))
  .finally(() => {
    document.documentElement.dataset.result = failures ? "failed" : "passed";
  });
