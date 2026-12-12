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
  await wait(70);
  check(!imeState.isViewComposing(left) && imeState.isViewComposing(right), "左右分屏输入法状态独立");
  composition(right.contentDOM, "compositionend");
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
