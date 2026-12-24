// 盲审第四轮 1.18：英文界面写「5 formations and 1 transitions」。
// 英文句子里跟着数的名词（和它后面的动词）写成 {0|单数|复数}，tx 按那个数是不是 1 选一种。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

test("tx 的单复数写法：按数字是不是 1 选一种，只出文字，中文不受影响", () => {
  const h = harness();
  const { tx, setTxLocale } = h.load("src/i18n/tx.ts");
  assert.equal(tx("{0} 个队形、{1} 段过渡需要你确认", 5, 1), "5 个队形、1 段过渡需要你确认");
  setTxLocale("en");
  assert.equal(tx("{0} 个队形、{1} 段过渡需要你确认", 5, 1), "5 formations and 1 transition need your check");
  assert.equal(tx("{0} 个队形、{1} 段过渡需要你确认", 1, 3), "1 formation and 3 transitions need your check");
  assert.equal(tx("{0} 段过渡需要你确认", 1), "1 transition needs your confirmation", "动词跟着变");
  assert.equal(tx("{0} 段过渡需要你确认", 2), "2 transitions need your confirmation");
  assert.equal(tx("{0} 个队形、{1} 段过渡待确认", 0, 1), "0 formations and 1 transition to confirm", "0 用复数");
  assert.equal(tx("改成 {0} 人？", 1), "Change to 1 dancer?");
  assert.equal(tx("改成 {0} 人？", "6"), "Change to 6 dancers?", "值是字符串也认");
});

test("英文表里跟在数字后面的这些名词都写了单复数两种", () => {
  const source = ts.transpileModule(readFileSync("src/i18n/en.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", source)(module, module.exports);
  const bare = Object.entries(module.exports.EN)
    .filter(([, english]) => /\{\d\} (formations|transitions|dancers|frames|namings|moments|people)\b/.test(english))
    .map(([chinese, english]) => `${chinese} → ${english}`);
  assert.deepEqual(bare, []);
  // 两种写法都要有内容，括号要配对：写漏一个竖线时整段会原样露出来。
  const broken = Object.entries(module.exports.EN)
    .filter(([, english]) => /\{\d\|[^{}]*\}/.test(english) && (english.match(/\{\d\|[^{}]*\}/g) ?? []).some((part) => !/^\{\d\|[^|{}]+\|[^|{}]+\}$/.test(part)))
    .map(([chinese, english]) => `${chinese} → ${english}`);
  assert.deepEqual(broken, []);
});
