import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { appendSequentialDeltas, countMixedWords, wordCountField } from "../src/editor/change-tracking";
import type { TextDeltaPayload } from "../src/components/auto-recovery";

export async function runEditorCoreTests() {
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
