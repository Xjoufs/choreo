// 2026-11-25：英文界面。盲审里五个人都报了「选 English 几乎不起作用」——只有设置页接了翻译。
// 这里守住三件事：界面文字都走 tx(...)；每一句原文在 en.ts 里都有英文、占位一致；tx 不写在模块顶层。
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import { scanFile, scanSource } from "../tools/i18n/scan.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name).replace(/\\/g, "/");
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [full] : [];
  });
}

function loadModule(file, requireStub = () => ({})) {
  const output = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", output)(requireStub, module, module.exports);
  return module.exports;
}

const files = [...sourceFiles("src"), ...sourceFiles("app")].filter((file) => !file.startsWith("src/i18n/"));
const scans = files.map((file) => ({ file, ...scanFile(file) }));
const { EN } = loadModule("src/i18n/en.ts");
const placeholders = (text) => (text.match(/\{\d+\}/g) ?? []).sort().join(",");

/** 不走 tx 的中文：存进项目的名字（显示时由 displayNames 换语言），以及只在调试条里出现的文字。 */
// 2026-11-30 加 formationTemplates.ts：标准队形的形状名（一排、前 3 后 2、方阵…）和 formationShape.ts 一样是存进项目的名字，
// 显示时由 displayNames.ts 换语言；displayNames.ts 自己就是那张对照表。
const DATA_FILES = new Set(["src/text/displayNames.ts", "src/cv/formationShape.ts", "src/cv/formationTemplates.ts", "src/native/poseDebugFormat.ts"]);
const DATA_TEXT = /^(新)?队形 |^`(新)?队形 | \(副本\)`?$|^未命名编舞$|^群舞队形练习$|^群舞队形练习（副本）$|^手工示例队形$|^队形 \(已修复\)$/;

test("nested tx values still report untranslated literals, excluding keys and non-UI matches", () => {
  const sample = scanSource("sample.tsx", [
    'const title = txMark("标题");',
    'const label = () => tx("{0} 和 {1}", tx("左"), flag ? "右" : tx(title));',
    'const note = () => tx("提示 {0}", `编号 ${count}`);',
    'const compare = () => tx("结果 {0}", name === "默认" || name.includes("旧") ? tx("是") : "否");',
    'const view = <Text>{tx("说明 {0}", "未翻译")}</Text>;',
  ].join("\n"));
  assert.deepEqual(sample.bare.map(item => item.text), ["右", "`编号 ${count}`", "否", "未翻译"]);
  assert.deepEqual(sample.keys.map(key => key.text), ["标题", "{0} 和 {1}", "左", "提示 {0}", "结果 {0}", "是", "说明 {0}"]);
});

// 与 tx 的替换规则一致。txMark 只声明原文，展开参数的个数也不能从源码直接得出。
function missingValues(key, translation) {
  if (key.valueCount == null) return [];
  return [...translation.matchAll(/\{(\d+)(?:\|[^|{}]*\|[^{}]*)?\}/g)]
    .filter(([, index]) => Number(index) >= key.valueCount)
    .map(([token]) => token);
}

test("tx calls must supply both displayed values and English plural selectors", () => {
  const { keys } = scanSource("sample.ts", 'tx("甲"); tx("乙", who); tx("丙", who, count); txMark("丁"); tx("戊", ...values);');
  assert.deepEqual(keys.map(key => missingValues(key, "{0} {1|enters|enter}")), [
    ["{0}", "{1|enters|enter}"], ["{1|enters|enter}"], [], [], [],
  ]);
  const missing = scans.flatMap(({ file, keys }) => keys.flatMap(key =>
    missingValues(key, EN[key.text] ?? key.text).map(token => `${file}:${key.line} ${key.text} → ${token}`)));
  assert.deepEqual(missing, []);
});

test("every sentence shown to the user goes through tx(), so the English interface has no stray Chinese", () => {
  const stray = scans.flatMap(({ file, bare }) => DATA_FILES.has(file) ? [] : bare
    .filter((item) => !DATA_TEXT.test(item.text))
    .map((item) => `${file}:${item.line}: ${item.text}`));
  assert.deepEqual(stray, []);
});

test("every sentence has an English counterpart with the same placeholders", () => {
  const missing = [];
  const mismatched = [];
  for (const { file, keys } of scans) {
    for (const key of keys) {
      if (!(key.text in EN)) missing.push(`${file}:${key.line}: ${key.text}`);
      else if (placeholders(key.text) !== placeholders(EN[key.text])) mismatched.push(`${file}:${key.line}: ${key.text}`);
    }
  }
  assert.deepEqual(missing, [], "sentences without English");
  assert.deepEqual(mismatched, [], "placeholders differ between the Chinese and the English");
});

// 盲审第十轮 4.25：空舞台上写「Tap Place on stage」，按钮其实叫「Tap stage to add」。
test("a button named in a sentence is called the same in English as on the button", () => {
  const plain = (text) => text.toLowerCase().replace(/[-\s]+/g, " ");
  const wrong = [];
  for (const [zh, en] of Object.entries(EN)) {
    // 「舞者 → 全选」是一层一层点进去的：每一层都是一个按钮。
    const named = [...zh.matchAll(/「([^」]+)」/g)].flatMap(([, name]) => name.split(/\s*→\s*/)).filter((name) => name in EN && !/^\{\d\}$/.test(name));
    for (const name of named) if (!plain(en).includes(plain(EN[name]))) wrong.push(`「${name}」 is “${EN[name]}” on the button, but: ${en}`);
  }
  assert.deepEqual(wrong, []);
});

test("src/cv returns structured data and leaves the wording to src/text", () => {
  const worded = scans.filter(({ file, keys, dynamic }) => file.startsWith("src/cv/") && keys.length + dynamic.length > 0).map(({ file }) => file);
  assert.deepEqual(worded, []);
});

test("tx() is never called while a module loads: the language is not known yet at that point", () => {
  const early = scans.flatMap(({ file, toplevel }) => toplevel.map((item) => `${file}:${item.line}: ${item.text}`));
  assert.deepEqual(early, []);
});

test("tx fills placeholders, falls back to the Chinese source, and stored names are translated only when shown", () => {
  const txModule = loadModule("src/i18n/tx.ts", (specifier) => specifier === "./en" ? { EN } : {});
  const { tx, setTxLocale, getTxLocale } = txModule;
  assert.equal(tx("已删除“{0}”", "开场"), "已删除“开场”");
  setTxLocale("en");
  assert.equal(tx("已删除“{0}”", "Intro"), "Deleted “Intro”");
  assert.equal(tx("从 {0} 秒起对调 {1} 号和 {2} 号", 39, 2, 4), "Swap No. 2 and No. 4 from 39 s on", "English may reorder the values");
  assert.equal(tx("一句没有英文的话"), "一句没有英文的话", "a missing sentence shows the Chinese rather than nothing");
  const names = loadModule("src/text/displayNames.ts", (specifier) => specifier === "../i18n/tx" ? { getTxLocale }
    : specifier === "../utils/addFormation" ? loadModule("src/utils/addFormation.ts") : {});
  assert.equal(names.displayFormationName("队形 3 · 一排"), "Formation 3 · row");
  assert.equal(names.displayFormationName("队形 2 · 前 3 后 2"), "Formation 2 · 3 front, 2 back");
  assert.equal(names.displayFormationName("新队形 0:08 · 一列"), "New formation 0:08 · column");
  assert.equal(names.displayFormationName("队形 2 (副本)"), "Formation 2 (copy)");
  assert.equal(names.displayFormationName("副歌 · 我的排法"), "副歌 · 我的排法", "a name the user typed is left alone");
  assert.equal(names.displayProjectTitle("未命名编舞"), "Untitled piece");
  setTxLocale("zh");
  assert.equal(names.displayFormationName("队形 3 · 一排"), "队形 3 · 一排");
  assert.equal(tx("已删除“{0}”", "开场"), "已删除“开场”");
});

// 2026-12-04 改口（.workflow/dec-delivery/20-design.md 用词约定）：界面上统一说 识别 / 检查编号 / 新识别的结果 / 对齐网格，
// 这些旧词不再出现在给用户看的句子里。"应用"当 App 讲时写 App，当"生效"讲时写具体动作（换成新的、确定）。
const RETIRED_WORDS = /预览|采用|应用|模板|吸附|置信度|分析|复核|重新关联/;
test("retired words stay out of what the user reads", () => {
  const found = scans.flatMap(({ file, keys }) => keys
    .filter((key) => RETIRED_WORDS.test(key.text))
    .map((key) => `${file}:${key.line}: ${key.text}`));
  assert.deepEqual(found, []);
});
