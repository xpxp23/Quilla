import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/tauri-compat/mermaid-runtime.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
});
const context = vm.createContext({ exports: {} });
vm.runInContext("delete Object.groupBy;", context);
vm.runInContext(outputText, context);
const groupBy = vm.runInContext("Object.groupBy", context);
const symbol = Symbol("test");
const groups = groupBy(new Set(["a", "b", "c"]), (_, i) => i === 1 ? symbol : "__proto__");
assert.equal(Object.getPrototypeOf(groups), null);
assert.deepEqual([...groups.__proto__], ["a", "c"]);
assert.deepEqual([...groups[symbol]], ["b"]);
assert.throws(() => groupBy([], null), /function/);
vm.runInContext(outputText, context);
assert.equal(vm.runInContext("Object.groupBy", context), groupBy);
console.log("Mermaid legacy parser grouping checks passed");
