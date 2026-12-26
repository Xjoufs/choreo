import assert from "node:assert/strict";

import { getFormationStageSize } from "../src/components/formationStageSizing";
import { PHONE_EDITOR_META_ROWS, phoneEditorVideoHeights } from "../src/utils/screenLayout";

assert.equal(getFormationStageSize(390, 844), 366);
assert.equal(getFormationStageSize(1280, 720), 518.4);
assert.equal(getFormationStageSize(1934, 1216), 760);
assert.equal(getFormationStageSize(10, 844), 0);

// 2026-11-22：手机编辑页的视频参考以前固定 96 点高（16:9 的全景只有屏幕三分之一宽）。
// 标准档按窗口高度给；放大档只多拿走队形名那一行的高度（2026-12-23 起名字和时间是一行），所以舞台不变小；两档都不超过画面铺满屏宽时的高度。
const WIDE = 16 / 9;
assert.deepEqual(phoneEditorVideoHeights(440, 956, WIDE), { standard: 189, large: 239 });   // iPhone 16 Pro Max
assert.deepEqual(phoneEditorVideoHeights(402, 874, WIDE), { standard: 156, large: 206 });   // iPhone 16 Pro
assert.deepEqual(phoneEditorVideoHeights(390, 844, WIDE), { standard: 144, large: 194 });   // iPhone 14 / 15
assert.deepEqual(phoneEditorVideoHeights(375, 667, WIDE), { standard: 96, large: 146 });    // 小屏：标准档不低于原来的 96
assert.deepEqual(phoneEditorVideoHeights(466, 678, WIDE), { standard: 96, large: 146 });    // Duo 合上
assert.deepEqual(phoneEditorVideoHeights(440, 956, 9 / 16), { standard: 189, large: 239 }); // 竖拍：按高度封顶，不会长到 782
for (const [width, height] of [[440, 956], [402, 874], [390, 844], [375, 667], [466, 678]]) {
  const { standard, large } = phoneEditorVideoHeights(width, height, WIDE);
  assert.ok(standard >= 96 && large >= standard && large - standard <= PHONE_EDITOR_META_ROWS, `${width}x${height}`);
  assert.ok(large <= Math.round(width / WIDE), `${width}x${height}: never taller than the picture at full width`);
}
assert.deepEqual(phoneEditorVideoHeights(440, 956, 4), { standard: 110, large: 110 });      // 超宽画面：铺满屏宽就这么高，没有可放大的
assert.deepEqual(phoneEditorVideoHeights(440, 956, Number.NaN), phoneEditorVideoHeights(440, 956, WIDE));

console.log("formation stage sizing tests passed");
