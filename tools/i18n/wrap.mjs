// 把源文件里还没接上翻译入口的中文包进 tx(...)（按语法树找位置，和 scan.mjs 的 bare 判定一致）：
//   JSX 文本        >中文<                ->  >{tx("中文")}<
//   JSX 属性        label="中文"          ->  label={tx("中文")}
//   字符串          "中文"                ->  tx("中文")
//   模板字符串      `已删除“${name}”`      ->  tx("已删除“{0}”", name)
// 用法：node tools/i18n/wrap.mjs <file>...
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const HAN = /[一-鿿]/;
const NON_UI_CALLS = new Set(["test", "match", "replace", "includes", "startsWith", "endsWith", "indexOf", "split", "RegExp"]);

function wrapFile(file) {
  const raw = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits = [];
  const insideTx = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && (parent.expression.text === "tx" || parent.expression.text === "txMark")) return true;
      if (ts.isFunctionLike(parent)) return false;
    }
    return false;
  };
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
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAN.test(node.text) && !insideTx(node) && isUserFacing(node)) {
      const call = `tx(${JSON.stringify(node.text)})`;
      edits.push({ start: node.getStart(), end: node.getEnd(), text: ts.isJsxAttribute(node.parent) ? `{${call}}` : call });
      return;
    }
    if (ts.isTemplateExpression(node) && !insideTx(node)) {
      const literal = node.head.text + node.templateSpans.map((span) => span.literal.text).join("");
      if (HAN.test(literal) && isUserFacing(node)) {
        // 嵌套在占位里的中文先不动（外层整句作为一个原文）；占位表达式原样作为参数。
        let key = node.head.text;
        const args = [];
        node.templateSpans.forEach((span, index) => {
          key += `{${index}}` + span.literal.text;
          args.push(span.expression.getText());
        });
        edits.push({ start: node.getStart(), end: node.getEnd(), text: `tx(${JSON.stringify(key)}${args.map((arg) => `, ${arg}`).join("")})` });
        return;
      }
    }
    if (ts.isJsxText(node) && HAN.test(node.text)) {
      const text = node.text;
      const lead = text.match(/^\s*/)[0];
      const trail = text.match(/\s*$/)[0];
      const core = text.slice(lead.length, text.length - trail.length).replace(/\s*\n\s*/g, "");
      edits.push({ start: node.getFullStart(), end: node.getEnd(), text: `${lead}{tx(${JSON.stringify(core)})}${trail}` });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (edits.length === 0) return 0;
  let result = raw;
  edits.sort((a, b) => b.start - a.start).forEach((edit) => { result = result.slice(0, edit.start) + edit.text + result.slice(edit.end); });
  if (!/import \{[^}]*\btx\b[^}]*\} from "[./]+i18n\/tx"/.test(result)) {
    const from = path.relative(path.dirname(file), "src/i18n/tx").replace(/\\/g, "/");
    const specifier = from.startsWith(".") ? from : `./${from}`;
    const newline = result.includes("\r\n") ? "\r\n" : "\n";
    const imports = [...result.matchAll(/^import [^;]*?;\r?\n/gm)];
    const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length : 0;
    result = result.slice(0, at) + `import { tx } from "${specifier}";${newline}` + result.slice(at);
  }
  writeFileSync(file, result);
  return edits.length;
}

for (const file of process.argv.slice(2)) console.log(file, wrapFile(file));
