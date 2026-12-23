// 架构检查用的 import 图：用项目自带的 TypeScript 解析器读源码（不是文本 grep），不引入新依赖。
// 输入都是「路径 → 源码」的 Map，所以 architecture.test.mjs 能拿内存里的小例子验证检查器本身。
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const K = ts.SyntaxKind;

/** 读 dirs 下匹配 pattern 的文件；键是相对 root、用 / 分隔的路径。exclude 按路径前缀排除。 */
export function readSources(root, dirs, { pattern = /\.tsx?$/, exclude = [] } = {}) {
  const sources = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.name === "node_modules" || exclude.some((prefix) => file.startsWith(prefix))) continue;
      if (entry.isDirectory()) walk(file);
      else if (pattern.test(entry.name)) sources.set(file, readFileSync(path.join(root, file), "utf8"));
    }
  };
  dirs.forEach(walk);
  return sources;
}

/**
 * 每个文件解析成 { imports, exports, stars, accessed }：
 * - imports：{ to | pkg | asset, typeOnly, names }。names 为 null 表示整个模块被拿走
 *   （namespace import、require()、import()），用到哪些名字看 accessed；
 * - exports：本文件导出的名字（含 default 和具名转出）；stars：`export *` 的目标；
 * - accessed：文件里按名字取的属性（x.name、x["name"]、const { name } = x）。
 * aliases 把包名指到仓库里的文件（本地 Expo 模块）。
 */
export function parseModules(sources, { aliases = {} } = {}) {
  const resolve = (from, specifier) => {
    if (aliases[specifier]) return { to: aliases[specifier] };
    if (!specifier.startsWith(".")) {
      return { pkg: specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/") };
    }
    const base = path.posix.join(path.posix.dirname(from), specifier);
    const to = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((file) => sources.has(file));
    return to ? { to } : { asset: base };
  };

  return new Map([...sources].map(([file, text]) => [file, parseModule(file, text, (specifier) => resolve(file, specifier))]));
}

function parseModule(file, text, resolve) {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const module = { imports: [], exports: new Set(), stars: [], accessed: new Set() };
  const addImport = (specifier, typeOnly, names) => {
    const target = { ...resolve(specifier.text), typeOnly, names };
    module.imports.push(target);
    return target;
  };
  // 每个名字都写了 type 的 import { type A, type B } 也只是类型依赖。
  const allTypes = (elements) => elements.length > 0 && elements.every((element) => element.isTypeOnly);

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : null;
      const names = [...(clause?.name ? ["default"] : []), ...(named ?? []).map((element) => (element.propertyName ?? element.name).text)];
      const typeOnly = Boolean(clause?.isTypeOnly) || Boolean(!clause?.name && named && allTypes(named));
      addImport(node.moduleSpecifier, typeOnly, bindings && ts.isNamespaceImport(bindings) ? null : names);
    } else if (ts.isExportDeclaration(node)) {
      const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : null;
      if (named) named.forEach((element) => module.exports.add(element.name.text));
      else if (node.exportClause) module.exports.add(node.exportClause.name.text);
      if (node.moduleSpecifier) {
        const typeOnly = node.isTypeOnly || Boolean(named && allTypes(named));
        const star = !node.exportClause;
        const names = star ? [] : named ? named.map((element) => (element.propertyName ?? element.name).text) : null;
        const target = addImport(node.moduleSpecifier, typeOnly, names);
        if (star && target.to) module.stars.push(target.to);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      let name = node.qualifier;
      while (name && ts.isQualifiedName(name)) name = name.left;
      addImport(node.argument.literal, true, name ? [name.text] : null);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      addImport(node.moduleReference.expression, node.isTypeOnly, null);
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === K.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      addImport(node.arguments[0], false, null);
    } else if (ts.isPropertyAccessExpression(node)) {
      module.accessed.add(node.name.text);
    } else if (ts.isQualifiedName(node)) {
      module.accessed.add(node.right.text);
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      module.accessed.add(node.argumentExpression.text);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) module.accessed.add(name.text);
    } else if (ts.isExportAssignment(node)) {
      module.exports.add("default");
    }
    if (node.parent === source && ts.canHaveModifiers(node)) addDeclaredExports(node, module.exports);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return module;
}

function addDeclaredExports(node, exports) {
  const modifiers = ts.getModifiers(node) ?? [];
  if (!modifiers.some((modifier) => modifier.kind === K.ExportKeyword)) return;
  if (modifiers.some((modifier) => modifier.kind === K.DefaultKeyword)) {
    exports.add("default");
  } else if (ts.isVariableStatement(node)) {
    const addName = (name) => (ts.isIdentifier(name)
      ? exports.add(name.text)
      : name.elements.forEach((element) => ts.isBindingElement(element) && addName(element.name)));
    node.declarationList.declarations.forEach((declaration) => addName(declaration.name));
  } else if (node.name) {
    exports.add(node.name.text);
  }
}

/** 文件级 import 环（强连通分量，值和类型依赖都算），每个环写成一行 "a <-> b"。 */
export function findCycles(modules) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const cycles = [];
  const connect = (file) => {
    index.set(file, index.size);
    low.set(file, index.get(file));
    stack.push(file);
    let selfImport = false;
    for (const { to } of modules.get(file)?.imports ?? []) {
      if (!to) continue;
      if (to === file) selfImport = true;
      if (!index.has(to)) {
        connect(to);
        low.set(file, Math.min(low.get(file), low.get(to)));
      } else if (stack.includes(to)) {
        low.set(file, Math.min(low.get(file), index.get(to)));
      }
    }
    if (low.get(file) !== index.get(file)) return;
    const members = stack.splice(stack.indexOf(file));
    if (members.length > 1 || selfImport) cycles.push(members.sort().join(" <-> "));
  };
  for (const file of modules.keys()) if (!index.has(file)) connect(file);
  return cycles.sort();
}

/** 文件属于路径前缀最长的那一层（src/cv/identity 先于 src/cv）。 */
export function layerOf(file, layers) {
  return Object.keys(layers)
    .filter((dir) => file.startsWith(`${dir}/`))
    .sort((a, b) => b.length - a.length)[0];
}

/**
 * 对照层级表找越界依赖。表里每层：uses = 可依赖的层或单个文件；usesTypesOf = 只许 import type 的层；
 * packages: false = 不许值依赖任何 npm 包。返回越界、不属于任何层的文件，以及没人再用到的单文件许可。
 */
export function checkLayers(modules, layers) {
  const violations = new Set();
  const unlayered = [];
  const usedFilePermits = new Set();
  for (const [file, { imports }] of modules) {
    const from = layerOf(file, layers);
    if (!from) {
      unlayered.push(file);
      continue;
    }
    const { uses = [], usesTypesOf = [], packages = true } = layers[from];
    for (const { to, pkg, typeOnly } of imports) {
      if (pkg && !packages && !typeOnly) violations.add(`${file} -> npm:${pkg}`);
      if (!to) continue;
      const target = layerOf(to, layers);
      if (target === from || uses.includes(target) || (typeOnly && usesTypesOf.includes(target))) continue;
      if (uses.includes(to)) usedFilePermits.add(`${from} -> ${to}`);
      else violations.add(`${file} -> ${to}`);
    }
  }
  const unusedFilePermits = Object.entries(layers)
    .flatMap(([dir, { uses = [] }]) => uses.filter((item) => !(item in layers)).map((item) => `${dir} -> ${item}`))
    .filter((permit) => !usedFilePermits.has(permit));
  return { violations: [...violations].sort(), unlayered, unusedFilePermits };
}

/**
 * scope 目录里没有别的文件按名字引用的导出。
 * unused：谁都不引用（只在本文件里用也算——那就不该 export）；testOnly：只有 tests 引用。
 * .mjs / .cjs 按路径加载编译产物，看不出名字来自哪个模块，所以它们取过的同名属性都算引用（宁可漏报，不误报）；
 * default 不这样算，否则任何一次 x.default 都会放过全部默认导出。
 */
export function findUnusedExports(modules, scope) {
  const users = new Map();
  const use = (file, name, user) => {
    const module = modules.get(file);
    if (!module || file === user) return;
    if (module.exports.has(name)) {
      const key = `${file}#${name}`;
      users.set(key, (users.get(key) ?? new Set()).add(user));
    } else if (name !== "default") {
      module.stars.forEach((star) => use(star, name, user));
    }
  };
  const looseUsers = new Map();
  for (const [file, module] of modules) {
    for (const { to, names } of module.imports) {
      if (to) (names ?? module.accessed).forEach((name) => use(to, name, file));
    }
    if (/\.[mc]?js$/.test(file)) {
      module.accessed.forEach((name) => looseUsers.set(name, (looseUsers.get(name) ?? new Set()).add(file)));
    }
  }
  const unused = [];
  const testOnly = [];
  for (const [file, module] of modules) {
    if (!file.startsWith(`${scope}/`)) continue;
    for (const name of module.exports) {
      const key = `${file}#${name}`;
      const all = [...(users.get(key) ?? []), ...((name !== "default" && looseUsers.get(name)) || [])];
      if (all.length === 0) unused.push(key);
      else if (all.every((user) => user.startsWith("tests/"))) testOnly.push(key);
    }
  }
  return { unused: unused.sort(), testOnly: testOnly.sort() };
}
