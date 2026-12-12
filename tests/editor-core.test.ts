import assert from "node:assert/strict";
import { EditorState, type ChangeSpec } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { docStructureField } from "../src/editor/extensions/doc-structure";
import { appendSequentialDeltas, countMixedWords, wordCountField } from "../src/editor/change-tracking";
import type { TextDeltaPayload } from "../src/components/auto-recovery";

export async function runEditorCoreTests() {
  testHeadingEdits();
  const initial = "1. 甲🍎\n2. 乙\n3. 丙\n4. 丁";
  let state = EditorState.create({ doc: initial, extensions: [wordCountField] });
  const deltas: TextDeltaPayload[] = [];
  const edit = (changes: Array<{ from: number; to?: number; insert: string }>) => {
    const tr = state.update({ changes });
    appendSequentialDeltas(deltas, tr.changes);
    state = tr.state;
    assert.equal(state.field(wordCountField), countMixedWords(state.doc.toString()));
  };

  // 有序列表续行 + 连续重排，多处替换的偏移必须在应用前一段后仍然正确。
  edit([
    { from: state.doc.line(1).to, insert: "\n2. 新🍊" },
    { from: state.doc.line(2).from, to: state.doc.line(2).from + 1, insert: "3" },
    { from: state.doc.line(3).from, to: state.doc.line(3).from + 1, insert: "4" },
    { from: state.doc.line(4).from, to: state.doc.line(4).from + 1, insert: "5" },
  ]);
  edit([{ from: 0, to: 2, insert: "Title" }, { from: 3, to: 4, insert: "首行" }]);
  edit([{ from: state.doc.line(2).to, to: state.doc.line(3).from, insert: "" }]);
  let replay = initial;
  for (const { fromChar, toChar, insert } of deltas) {
    assert.ok(fromChar <= toChar && toChar <= replay.length);
    replay = replay.slice(0, fromChar) + insert + replay.slice(toChar);
  }
  assert.equal(replay, state.doc.toString());

  // 相同的行数不代表相同的词数。超长粘贴不得受函数实参数量上限影响。
  const oldState = state;
  state = EditorState.create({ doc: "a\nb\nc\nd", extensions: [wordCountField] });
  edit([{ from: 0, insert: "测试 " }]);
  assert.equal(state.field(wordCountField), 6);
  edit([{ from: 0, insert: "文\n".repeat(140000) }]);
  assert.equal(state.field(wordCountField), 140006);
  assert.equal(oldState.field(wordCountField), countMixedWords(oldState.doc.toString()));
}

function testHeadingEdits() {
  const create = (doc: string) => EditorState.create({
    doc,
    extensions: [markdown({ addKeymap: false }), docStructureField],
  });
  function check(source: string, changes: ChangeSpec, expectReuse = false) {
    const before = create(source);
    const after = before.update({ changes }).state;
    const cached = after.field(docStructureField);
    const fresh = create(after.doc.toString()).field(docStructureField);
    assert.deepEqual(cached, fresh, `Incremental structure diverged: ${after.doc.toString()}`);
    if (expectReuse) {
      assert.equal(cached.codeLineSet, before.field(docStructureField).codeLineSet,
        "Plain heading edits should not scan every line");
    }
    return cached;
  }

  // 同名标题按行定位，标题后的表格、公式、代码和子章节坐标也必须与新解析一致。
  const mixed = [
    "# 中文", "## 重复", "正文", "## 重复", "### 子标题", "", "| 表 |", "| --- |", "| 行 |",
    "", "$$", "x", "$$", "", "```js", "let x", "```", "", "```mermaid", "graph TD", "```", "# 后文",
  ].join("\n");
  const duplicate = mixed.lastIndexOf("重复");
  const renamed = check(mixed, [
    { from: 4, insert: "カナ Beta" },
    { from: mixed.indexOf("正文"), insert: "普通" },
    { from: duplicate, to: duplicate + 2, insert: "新名称Ａ" },
  ], true);
  assert.deepEqual(renamed.headings.map((h) => h.text),
    ["中文カナ Beta", "重复", "新名称Ａ", "子标题", "后文"]);
  check("# 标题\n## 后文", [{ from: 2, insert: "新" }, { from: 4, insert: "版本 2" }], true);
  check("## 原标题    \n正文", { from: 3, to: 4, insert: "新" }, true);

  // 必须保守处理级别变化、空标题、Setext、锚点预览、围栏、表格和行内格式。
  const fallbacks: Array<[string, string, string]> = [
    ["# 标题\n## 后文", "#", "##"],
    ["# 标题\n## 后文", "标题", ""],
    ["# 标题\n## 后文", "标题", "首行\n次行"],
    ["Setext\n===\n# 标题", "Setext", "新文本"],
    ["# 标题\n\n^anchor", "标题", "预览更新"],
    ["# 标题\n", "标题", "更名 ^anchor"],
    ["```md\n# 标题\n```\n## 后文", "标题", "仍为代码"],
    ["~~~\n# 标题\n~~~", "标题", "仍为代码"],
    ["> # 标题\n正文", "标题", "引用"],
    ["# 标题\n| --- |", "标题", "标题 | 表格"],
    ["# 标题\n## 后文", "标题", "**强调** [链接](doc.md)"],
    ["# [标题](url)\n", "标题", "新的链接"],
    ["# 标题\n\n# 结尾", "标题", "🎉 Café e\u0301"],
    ["---\n# 标题\n---\n正文", "标题", "仍为 YAML"],
  ];
  for (const [source, original, insert] of fallbacks) {
    const from = source.indexOf(original);
    check(source, { from, to: from + original.length, insert });
  }
}
