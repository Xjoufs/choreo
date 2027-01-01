// D10k 第 2 轮建议 2 草稿：零长度删段（删掉「存此刻」卡留下的 {start:t,end:t}）在读档、跟看与首次调号里同一口径。
// 读档清洗保留它（storedAnalysisNormalization），跟看的 editRegions 也应把它当有效删段，只在它两侧的卡之间断开。
// 补丁前 editRegions 对零长度删段返回 undefined（整段跟看停用），第二、三个用例失败。
import assert from "node:assert/strict";
import test from "node:test";

import { alignMeasurements, editRegions } from "../src/cv/motion/editRegions";
import { normalizeStoredRemovedSpans } from "../src/services/storedAnalysisNormalization";
import type { Formation } from "../src/types/formation";
import type { AutoFormationSegment } from "../src/types/nativePose";

const cards = [
  { start: 0, end: 2, formationId: "a" },
  { start: 4, end: 6, formationId: "b" },
  { start: 8, end: 10, formationId: "c" },
];
const forms: Formation[] = cards.map(c => ({
  formationId: c.formationId, name: c.formationId, videoTime: (c.start + c.end) / 2,
  dancers: [], isAIGenerated: true, isManuallyEdited: false,
}));
const segments = cards.map(c => ({
  segmentId: `s-${c.formationId}`, linkedFormationId: c.formationId,
  startTime: c.start, endTime: c.end, representativeTime: (c.start + c.end) / 2,
})) as unknown as AutoFormationSegment[];
const regions = (removed: { start: number; end: number }[]) =>
  editRegions(cards, alignMeasurements(forms, forms, segments)!, removed, []);

test("读档清洗保留零长度删段，剔除反向、负起点、非有限值", () => {
  assert.deepEqual(normalizeStoredRemovedSpans([
    { start: 102.5, end: 102.5 }, { start: 3, end: 2.9 }, { start: -1, end: -1 },
    { start: 3, end: Infinity }, { start: 1, end: 2 },
  ]), [{ start: 102.5, end: 102.5 }, { start: 1, end: 2 }]);
});

test("卡间的零长度删段与同一空档里的正长度删段断在同一处，跟看不整体停用", () => {
  const point = regions([{ start: 3, end: 3 }]);
  const span = regions([{ start: 2.5, end: 3.5 }]);
  assert.ok(span, "对照：正长度删段可用");
  assert.ok(point, "零长度删段不应让整段跟看停用");
  assert.equal(point.partial, true);
  assert.deepEqual(point.seams, span.seams);
  for (const t of [1, 3, 5, 7, 9]) assert.equal(point.contains(t), span.contains(t), `t=${t}`);
});

test("零长度删段正好落在卡边上时按卡间处理", () => {
  const edge = regions([{ start: 6, end: 6 }]);
  assert.ok(edge);
  assert.deepEqual(edge.seams, regions([{ start: 6, end: 7 }])!.seams);
});

test("仍拒绝读档会剔除的删段，以及落在未复核自动卡内部的零长度删段", () => {
  for (const bad of [{ start: 3, end: 2.9 }, { start: -1, end: -1 }, { start: 3, end: Infinity }, { start: NaN, end: NaN }]) {
    assert.equal(regions([bad]), undefined, JSON.stringify(bad));
  }
  assert.equal(regions([{ start: 5, end: 5 }]), undefined, "卡内删点没有复核证据，保持保守");
});
