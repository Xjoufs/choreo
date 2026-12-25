import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

// 2026-12-23 盲审 2.5：自动名里的编号按队形现在的位置显示（src/text/displayNames.ts）。位置是调用方给的：
// 漏给一处，那一处就又照存着的数显示，和时间条对不上。这里用语法树查界面代码里的每一处调用，不靠人记。
const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());

function sourceFiles(directory) {
  return readdirSync(path.join(sourceRoot, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return /\.tsx?$/.test(entry.name) ? [relative] : [];
  });
}

test("界面代码里每一处 displayFormationName 都给了队形的位置", () => {
  const missing = [];
  let calls = 0;
  for (const file of [...sourceFiles("src"), ...sourceFiles("app")]) {
    const source = ts.createSourceFile(file, readFileSync(path.join(sourceRoot, file), "utf8"), ts.ScriptTarget.Latest, true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["displayFormationName", "numberedFormationName", "spokenFormationName"].includes(node.expression.text)) {
        calls += 1;
        if (node.arguments.length < 2) missing.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.ok(calls > 10, `应该查到界面里的调用，实际只查到 ${calls} 处`);
  assert.deepEqual(missing, [], "这些地方没给位置，自动名会照存着的编号显示");
});
