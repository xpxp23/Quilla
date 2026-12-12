import { ChangeSet, StateField, Text } from "@codemirror/state";
import type { TextDeltaPayload } from "../components/auto-recovery";

/** 与详情弹窗统一：单个中日文字符计一词，连续英文、数字和连接符计一词。 */
export function countMixedWords(text: string): number {
  const pattern = /[\u4e00-\u9fa5\u3040-\u30ff]|[a-zA-Z0-9_\-]+/g;
  let count = 0;
  while (pattern.exec(text)) count++;
  return count;
}

function countLines(doc: Text, from: number, to: number): number {
  if (from > to) return 0;
  if (from === to) return countMixedWords(doc.line(from).text);
  let total = 0;
  const iter = doc.iterLines(from, to + 1);
  while (!iter.next().done) total += countMixedWords(iter.value);
  return total;
}

/**
 * 缓存随文档状态而非视图走；多处替换可能涉及同一行，新旧两侧分别去重。
 * 直接对受影响的行做差，无需移动整个行数组或把大段粘贴展开成函数实参。
 */
export const wordCountField = StateField.define<number>({
  create: ({ doc }) => countLines(doc, 1, doc.lines),
  update(count, tr) {
    if (!tr.docChanged) return count;
    const oldDoc = tr.startState.doc;
    const newDoc = tr.newDoc;
    let lastOld = 0;
    let lastNew = 0;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const endA = oldDoc.lineAt(toA).number;
      const endB = newDoc.lineAt(toB).number;
      count -= countLines(oldDoc, Math.max(lastOld + 1, oldDoc.lineAt(fromA).number), endA);
      count += countLines(newDoc, Math.max(lastNew + 1, newDoc.lineAt(fromB).number), endB);
      lastOld = endA;
      lastNew = endB;
    });
    return count;
  },
});

/**
 * Rust 按数组顺序应用增量；第 N 段之前的修改已经生效，所以起点取新文档坐标，
 * 删除长度取旧文档区间长度。CodeMirror 与后端约定的单位均为 UTF-16。
 */
export function appendSequentialDeltas(target: TextDeltaPayload[], changes: ChangeSet) {
  changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    target.push({
      fromChar: fromB,
      toChar: fromB + (toA - fromA),
      insert: inserted.toString(),
    });
  });
}
