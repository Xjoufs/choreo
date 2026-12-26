// 盲审第四轮 1.18：英文界面写「5 formations and 1 transitions」。
// 英文句子里跟着数的名词（和它后面的动词）写成 {0|单数|复数}，tx 按那个数是不是 1 选一种。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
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

test("英文里前后接起来的两句话中间有空格，也没有中文句号", () => {
  const h = harness();
  const { tx, setTxLocale } = h.load("src/i18n/tx.ts");
  const { interruptionCopy } = h.load("src/components/workflow/AnalysisStep.tsx");
  const { describeIdentityCoverage } = h.load("src/text/identityText.ts");
  setTxLocale("en");
  const interrupted = { stage: "preparing", hasDetectionCache: true };
  const glued = [
    interruptionCopy(interrupted, 0).message, interruptionCopy(interrupted, 2).message,
    tx("上一次新识别的结果还没换上。重新识别出结果后会替换它，在它上面确认、对调、删掉、补点名的内容都找不回来。") + tx("现在的 {0} 个队形不受影响。", 3),
    tx("视频停在 {0}，这一刻属于「{1}」。替换后它的站位改成此刻识别到的位置，舞者的名字和颜色不变。", "0:05", "A") + tx("这个队形你自己摆过，摆的位置会没有。") +
      tx("你去掉的 {0} 号不会加回来。", "3") + tx("要另加一个队形，请先把视频拖到时间条上两个队形之间的空档。"),
    tx("人分得开时按位置和速度接得更远，挤在一起或交叉时改成保守。推荐。") + tx("点名时尽量选每个人都看得清的时刻，编号会更准。"),
    tx("没有标地面：站位是按舞者在画面里的远近大小自动估算的俯视位置，前后间距可能整体偏大或偏小。") + tx("这段视频里舞者前后移动很少，估算时假设镜头是水平的。"),
    tx("Beta：推断的编号可能有错，发现了直接改。") + tx("还没有标地面，位置仅为视频画面投影，不是准确的俯视队形。"),
    describeIdentityCoverage({ totalFrameCount: 10, usableFrameCount: 7, patchedFrameCount: 2, blankFrameCount: 1 }).detail,
  ];
  for (const text of glued) {
    assert.doesNotMatch(text, /[.!?;][A-Z]/, text);
    assert.doesNotMatch(text, /[。；]/, text);
  }
});

// 盲审第八轮 4.15：上下箭头写成「Nudge previous / next」：和「带入上 / 下一个队形」共用了「上」「下」两个词。
test("英文里微调的上下是 up / down，带入上一个队形是 previous", () => {
  const h = harness();
  const { tx, setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en");
  assert.deepEqual(["上", "下"].map((word) => tx("向{0}微调 0.5", tx(word))), ["Nudge up by 0.5", "Nudge down by 0.5"]);
  assert.match(tx("带入上一个队形的全部舞者（{0} 人）", 6), /previous formation \(6\)/);
});

// 读屏标签里写过 tx("选择 {0} 号{1}", id, doubt ? "（编号没把握）" : "")：整句翻译了，填进去的那一截还是中文。
test("填进译文里的值没有写死的中文：要么也走 tx，要么是查得到译名的名字", () => {
  const raw = [];
  const sources = readdirSync("src", { recursive: true }).filter((file) => /\.tsx?$/.test(file));
  assert.ok(sources.length > 100, "真的扫到了源码");
  for (const file of sources) {
    const source = ts.createSourceFile(file, readFileSync(`src/${file}`, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const isTx = (node) => ts.isCallExpression(node) && ["tx", "txMark"].includes(node.expression.getText(source));
    const inValue = (node) => {
      if (isTx(node)) return;
      const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : "";
      if (/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(text)) raw.push(`${file}：${text}`);
      ts.forEachChild(node, inValue);
    };
    const visit = (node) => {
      if (isTx(node)) node.arguments.slice(1).forEach(inValue);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(raw, []);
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
