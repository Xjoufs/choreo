// 翻译接入检查，供 tests/i18nCoverage.test.mjs 和手工排查用：
//   toplevel：tx(...) 写在模块顶层（不在任何函数里）——模块加载时语言还没定，会永远是中文。
//   bare    ：还没包进 tx(...) 的面向用户的中文字符串（JSX 文本、字符串、模板字符串）。
//   keys    ：源码里所有 tx("…") 的原文（第一个参数必须是字符串字面量）。
// 用法：node tools/i18n/scan.mjs [toplevel|bare|keys] <file>...
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const HAN = /[一-鿿]/;

/** 这些调用的参数是匹配用的，不是给人看的。 */
const NON_UI_CALLS = new Set(["test", "match", "replace", "includes", "startsWith", "endsWith", "indexOf", "split", "RegExp"]);

export function scanFile(file) {
  return scanSource(file, readFileSync(file, "utf8"));
}

export function scanSource(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const toplevel = [];
  const bare = [];
  const keys = [];
  const dynamic = [];
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const insideFunction = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent)) return true;
    }
    return false;
  };
  // 只跳过已收录的原文。插值、条件分支和内层调用的参数仍会显示给用户。
  const keyNodes = new Set();
  const isUserFacing = (node) => {
    const parent = node.parent;
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return false;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isCaseClause(parent)) return false;
    if (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind)) return false;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      const callee = parent.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      if (NON_UI_CALLS.has(name)) return false;
    }
    if (ts.isLiteralTypeNode(parent)) return false;
    return true;
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["tx", "txMark"].includes(node.expression.text)) {
      const translates = node.expression.text === "tx";
      const first = node.arguments[0];
      if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
        keyNodes.add(first);
        const valueCount = translates && !node.arguments.some(ts.isSpreadElement) ? node.arguments.length - 1 : null;
        keys.push({ line: lineOf(node), text: first.text, valueCount });
      } else if (translates) dynamic.push({ line: lineOf(node), text: node.getText().slice(0, 80) });
      if (translates && !insideFunction(node)) toplevel.push({ line: lineOf(node), text: node.getText().slice(0, 80) });
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAN.test(node.text) && !keyNodes.has(node) && isUserFacing(node)) {
      bare.push({ line: lineOf(node), text: node.text.slice(0, 80) });
    }
    if (ts.isTemplateExpression(node)) {
      const literal = node.head.text + node.templateSpans.map((span) => span.literal.text).join("");
      if (HAN.test(literal) && isUserFacing(node)) bare.push({ line: lineOf(node), text: node.getText().slice(0, 80) });
    }
    if (ts.isJsxText(node) && HAN.test(node.text)) bare.push({ line: lineOf(node), text: node.text.trim().slice(0, 80) });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { toplevel, bare, keys, dynamic };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("tools/i18n/scan.mjs")) {
  const [mode, ...files] = process.argv.slice(2);
  for (const file of files) {
    const result = scanFile(file)[mode] ?? [];
    for (const item of result) console.log(`${file}:${item.line}: ${item.text.replace(/\n/g, " ")}`);
  }
}
