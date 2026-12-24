// 盲测第 2 轮 3.28：分享失败只弹「错误 / 导出失败」，看不出项目坏没坏、为什么失败、接下来怎么办。
import assert from "node:assert/strict";
import test from "node:test";

import { setTxLocale } from "../src/i18n/tx";
import { describeAnalysisError } from "../src/text/analysisErrorText";
import { describeSaveError } from "../src/text/saveErrorText";
import { describeShareError } from "../src/text/shareErrorText";

const SAFE = /项目本身没有受影响/;
const cases: Array<[string, unknown, RegExp]> = [
  ["磁盘满", new Error("You can’t save the file “a.dance” because the volume “Data” is out of space."), /存储空间不够，要分享的那份文件写不出来/],
  ["磁盘满（errno）", "ENOSPC: no space left on device", /存储空间不够/],
  ["浏览器存储上限", { name: "QuotaExceededError", message: "" }, /存储空间不够/],
  ["这个平台没有分享", Object.assign(new Error("The method or property Sharing.shareAsync is not available on web, are you sure you've linked all the native dependencies properly?"), { code: "ERR_UNAVAILABLE" }), /这台设备或这个浏览器用不了分享/],
  ["只有错误码", { code: "ERR_UNAVAILABLE" }, /用不了分享/],
  ["分享面板被取消", Object.assign(new Error("Share canceled"), { name: "AbortError" }), /这次分享被取消了/],
  ["系统中断", new Error("The operation was cancelled."), /这次分享被取消了/],
];

test("认得出的原因各有一句：先说项目没事，再说原因和下一步，不附技术原文", () => {
  for (const [label, caught, reason] of cases) {
    const text = describeShareError(caught);
    assert.match(text, reason, label);
    assert.match(text, SAFE, label);
    assert.match(text, /没有发出去|写不出来/, label);
    assert.doesNotMatch(text, /技术信息/, label);
  }
});

test("认不出原因：照样说项目没事、文件没发出去、怎么再试，并附上技术原文", () => {
  const text = describeShareError(new Error("Cannot determine currently presented view controller"));
  assert.match(text, /这次没有分享出去/);
  assert.match(text, SAFE);
  assert.match(text, /请再试一次；还是不行的话，把 App 关掉重新打开后再试。/);
  assert.match(text, /（技术信息：Cannot determine currently presented view controller）$/);
  for (const nothing of [undefined, null, {}, 42]) {
    assert.match(describeShareError(nothing), /这次没有分享出去/);
    assert.doesNotMatch(describeShareError(nothing), /技术信息/);
  }
  assert.ok(describeShareError(new Error("x".repeat(500))).length < 280, "技术原文截短");
});

test("英文界面：整句都是英文，技术原文的括号和标签也是", () => {
  setTxLocale("en");
  try {
    for (const [label, caught] of cases) {
      const text = describeShareError(caught);
      assert.match(text, /The project itself is not affected/, label);
      assert.doesNotMatch(text, /[\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]/, label);
    }
    const unknown = describeShareError(new Error("weird native thing"));
    assert.match(unknown, /The file was not shared\. .* \(Technical details: weird native thing\)$/);
    assert.doesNotMatch(unknown, /[\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]/);
    // 保存、识别失败附的技术原文走同一处，英文里也不再是全角括号加「技术信息」。
    assert.match(describeSaveError(new Error("AsyncStorage.setItem rejected")), / \(Technical details: AsyncStorage\.setItem rejected\)$/);
    assert.match(describeAnalysisError(new Error("weird native thing")), / \(Technical details: weird native thing\)$/);
  } finally {
    setTxLocale("zh");
  }
});

test("保存失败认空间不够的规则没变（和分享是同一处）", () => {
  assert.match(describeSaveError(new Error("database or disk is full (code 13 SQLITE_FULL)")), /存储空间不够，最近的修改没有存上/);
  assert.match(describeSaveError(new Error("AsyncStorage.setItem rejected: unknown")), /（技术信息：AsyncStorage\.setItem rejected: unknown）$/);
});
