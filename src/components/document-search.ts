/** RegExp.exec 保留完整上下文，兼容不支持后行断言的旧 WebKitGTK。 */
export function visitMatches(
  text: string,
  pattern: RegExp,
  wholeWord: boolean,
  visit: (match: RegExpExecArray) => void
) {
  const re = new RegExp(pattern.source, pattern.global ? pattern.flags : pattern.flags + "g");
  const word = /[0-9a-zA-Z_\u3400-\u9fff]/;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!m[0].length) {
      re.lastIndex++;
      continue;
    }
    if (wholeWord && (word.test(text.charAt(m.index - 1)) || word.test(text.charAt(re.lastIndex)))) {
      continue;
    }
    visit(m);
  }
}

/** 在原文匹配结果上展开替换组。只在命中片段上重跑正则会丢失前瞻、边界与捕获组。 */
export function expandReplacement(m: RegExpExecArray, replacement: string): string {
  return replacement.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (raw, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return m[0];
    if (key === "`") return m.input.slice(0, m.index);
    if (key === "'") return m.input.slice(m.index + m[0].length);
    if (key[0] === "<") {
      return m.groups ? m.groups[key.slice(1, -1)] ?? "" : raw;
    }
    const index = Number(key);
    if (index > 0 && index < m.length) return m[index] ?? "";
    const first = Number(key[0]);
    if (key.length === 2 && first > 0 && first < m.length) return (m[first] ?? "") + key[1];
    return raw;
  });
}

export function buildReplaceAllChanges(
  text: string, pattern: RegExp, wholeWord: boolean, replacement: string, regexMode: boolean
) {
  const changes: { from: number; to: number; insert: string }[] = [];
  // 稠密匹配分批拼接，既避免数万条编辑事务，又不把相距数页的稀疏修改合并。
  let pending: { from: number; to: number; insert: string } | undefined;
  let count = 0;
  visitMatches(text, pattern, wholeWord, (m) => {
    const insert = regexMode ? expandReplacement(m, replacement) : replacement;
    const to = m.index + m[0].length;
    if (pending && count < 256 && m.index - pending.to < 32) {
      pending.insert += text.slice(pending.to, m.index) + insert;
      pending.to = to;
      count++;
    } else {
      pending = { from: m.index, to, insert };
      changes.push(pending);
      count = 1;
    }
  });
  return changes;
}
