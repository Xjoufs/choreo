import assert from "node:assert/strict";
import test from "node:test";

import { withRegularShapes } from "../src/cv/identityAnalysis";
import { swapInFormation, withDancerLooks } from "../src/cv/runCorrections";
import { withShapeOfDancers } from "../src/cv/formationShape";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import { importProjectJSON } from "../src/services/projectStorage";
import { displayFormationName } from "../src/text/displayNames";
import { setTxLocale } from "../src/i18n/tx";
import type { FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function runWith(formations: Array<{ id: string; dancers: FormationDancer[]; reasons?: AutoFormationAnalysisRun["segments"][number]["reviewReasons"]; stacked?: boolean }>): AutoFormationAnalysisRun {
  return {
    engine: "coreml", platform: "ios", model: "test", sampleFps: 10, expectedPeople: formations[0].dancers.length,
    processedAt: "2026-11-30T00:00:00.000Z", applicationStatus: "preview",
    frames: [],
    segments: formations.map((f, i) => ({
      segmentId: `auto-segment-${i + 1}`, linkedFormationId: f.id,
      startTime: i * 10, endTime: i * 10 + 3, representativeTime: i * 10 + 1, confidence: 0.9, lowConfidence: false,
      needsReview: Boolean(f.reasons), expectedPeople: f.dancers.length, detectedPeople: f.dancers.length,
      sourceFrameTimestamps: [], dancers: f.dancers,
      ...(f.reasons ? { reviewReasons: f.reasons } : {}),
      ...(f.stacked ? { stacked: true } : {}),
    })),
    formations: formations.map((f, i) => ({
      formationId: f.id, name: `Formation ${i + 1}`, videoTime: i * 10 + 1, dancers: f.dancers,
      isAIGenerated: true, isManuallyEdited: false, needsReview: Boolean(f.reasons),
      ...(f.reasons ? { reviewReasons: f.reasons } : {}),
    })),
    formationTransitions: [],
  };
}

const dancers = (list: Array<[number, number]>, lost: number[] = []): FormationDancer[] =>
  list.map(([x, y], i) => ({ id: i + 1, name: String(i + 1), x, y, trackingState: lost.includes(i + 1) ? "lost" : "tracked" }));

// test2-b 队形 8 / 7 / 2 的原始站位（舞台坐标）。
const F8 = dancers([[42.54, 54.92], [61.57, 50.89], [77.45, 66.92], [49.97, 72.81], [27.21, 71.65]]);
const F7 = dancers([[25.41, 65.08], [46.61, 41.91], [59.66, 45.04], [74.9, 64.36], [47.3, 65.2]], [2]);
const F2 = dancers([[26.69, 40.19], [38.18, 31.11], [62.64, 32.27], [76.51, 41.66], [47.24, 40.39]]);
const SCATTER = dancers([[10, 10], [80, 25], [45, 50], [15, 85], [90, 65]]);

test("withRegularShapes：先存原始站位 rawDancers，再写吸附后的 dancers、templateId 和形状名", () => {
  const out = withRegularShapes(runWith([{ id: "a", dancers: F8 }]), undefined, null);
  const formation = out.formations[0];
  assert.deepEqual(formation.rawDancers?.map((d) => [d.id, d.x, d.y]), F8.map((d) => [d.id, d.x, d.y]));
  assert.equal(formation.templateId, "rows-3-2");
  assert.equal(formation.shape, "rows");
  assert.equal(formation.name, "队形 1 · 前 3 后 2");
  assert.deepEqual(formation.dancers.map((d) => [d.x, d.y]), [[38, 39], [62, 39], [74, 61], [50, 61], [26, 61]]);
  assert.deepEqual(out.segments[0].dancers.map((d) => [d.x, d.y]), formation.dancers.map((d) => [d.x, d.y]));
});

test("队形 7（1 人丢失）、队形 2（4 人蹲姿，有把握的人少）都吸附成对称的前 3 后 2", () => {
  const out = withRegularShapes(runWith([
    { id: "seven", dancers: F7 },
    { id: "two", dancers: F2, reasons: [{ kind: "posture", dancerIds: [1, 2, 3, 4], whole: true, wholeDancerIds: [1, 2, 3, 4] }] },
  ]), undefined, null);
  for (const formation of out.formations) {
    assert.equal(formation.templateId, "rows-3-2", formation.formationId);
    const front = formation.dancers.filter((d) => d.y === 61).map((d) => d.x).sort((a, b) => a - b);
    const back = formation.dancers.filter((d) => d.y === 39).map((d) => d.x).sort((a, b) => a - b);
    assert.deepEqual(front, [26, 50, 74]);
    assert.deepEqual(back, [38, 62]);
  }
});

test("最好的模板也不像：dancers 保持原始站位，标「形状待确认」（shape 原因，优先级最低）", () => {
  const out = withRegularShapes(runWith([{ id: "s", dancers: SCATTER }]), undefined, null);
  const formation = out.formations[0];
  assert.equal(formation.shape, "free");
  assert.equal(formation.templateId, "free");
  assert.deepEqual(formation.dancers.map((d) => [d.x, d.y]), SCATTER.map((d) => [d.x, d.y]));
  assert.deepEqual(formation.rawDancers?.map((d) => [d.x, d.y]), SCATTER.map((d) => [d.x, d.y]));
  assert.equal(formation.needsReview, true);
  assert.deepEqual(formation.reviewReasons?.[formation.reviewReasons.length - 1], { kind: "shape", dancerIds: [1, 2, 3, 4, 5] });
  assert.equal(out.segments[0].needsReview, true);
  assert.equal(formation.name, "队形 1 · 自由队形");
});

test("一路纵队：仍按前后顺序排成标准一列（居中 x = 50），并保留原始站位", () => {
  const column = dancers([[48, 30], [51, 50], [49, 70]]);
  const out = withRegularShapes(runWith([{ id: "c", dancers: column, stacked: true }]), undefined, null);
  const formation = out.formations[0];
  assert.equal(formation.shape, "column");
  assert.equal(formation.templateId, "column-3");
  assert.ok(formation.dancers.every((d) => d.x === 50));
  assert.deepEqual(formation.rawDancers?.map((d) => d.x), [48, 51, 49]);
});

test("对调 / 改名改色：两套站位同步", () => {
  const run = withRegularShapes(runWith([{ id: "a", dancers: F8 }]), undefined, null);
  const swapped = swapInFormation(run, "a", 1, 3);
  const formation = swapped.formations[0];
  const rawOf = (id: number) => formation.rawDancers!.find((d) => d.id === id)!;
  assert.deepEqual([rawOf(1).x, rawOf(1).y], [77.45, 66.92]);
  assert.deepEqual([rawOf(3).x, rawOf(3).y], [42.54, 54.92]);
  const looks = withDancerLooks(swapped.formations, [{ ...formation, dancers: formation.dancers.map((d) => d.id === 2 ? { ...d, name: "小王", color: "#ff0000" } : d) }]);
  const raw2 = looks[0].rawDancers!.find((d) => d.id === 2)!;
  assert.equal(raw2.name, "小王");
  assert.equal(raw2.color, "#ff0000");
});

test("手动改站位：只重新认形状、改自动名，不吸附，原始站位留作参考", () => {
  const run = withRegularShapes(runWith([{ id: "a", dancers: F8 }]), undefined, null);
  const moved = run.formations[0].dancers.map((d) => ({ ...d, x: d.x + 1 }));
  const edited = withShapeOfDancers(run.formations[0], moved);
  assert.deepEqual(edited.dancers.map((d) => d.x), moved.map((d) => d.x));
  assert.equal(edited.isManuallyEdited, true);
  assert.equal(edited.rawDancers, run.formations[0].rawDancers);
  assert.equal(edited.name, "队形 1 · 前 3 后 2");
  assert.equal(edited.templateId, "rows-3-2");
});

test("读档：shape 原因、rawDancers、templateId 保留并清洗；旧项目没有这些字段照常打开", () => {
  assert.deepEqual(normalizeReviewReasons([{ kind: "shape", dancerIds: [2, 1, 9, 99] }]), [{ kind: "shape", dancerIds: [1, 2, 9] }]);
  const file = {
    version: "1", project: { title: "t" },
    formations: [
      {
        formationId: "a", name: "队形 1 · 前 3 后 2", videoTime: 1, isAIGenerated: true, isManuallyEdited: false,
        needsReview: true, reviewReasons: [{ kind: "shape", dancerIds: [1] }],
        dancers: [{ id: 1, name: "1", x: 26, y: 61 }],
        rawDancers: [{ id: 1, name: "1", x: 120, y: 61 }, { id: 2, name: "2", x: Number.NaN, y: 3 }],
        templateId: "rows-3-2", shape: "rows",
      },
      { formationId: "b", name: "旧", videoTime: 2, isAIGenerated: false, isManuallyEdited: false, dancers: [{ id: 1, name: "1", x: 5, y: 5 }], rawDancers: "坏的", templateId: 3 },
    ],
  };
  const parsed = importProjectJSON(JSON.stringify(file))!;
  const [a, b] = parsed.formations;
  assert.deepEqual(a.reviewReasons, [{ kind: "shape", dancerIds: [1] }]);
  assert.deepEqual(a.rawDancers?.map((d) => [d.id, d.x, d.y]), [[1, 100, 61]]);
  assert.equal(a.templateId, "rows-3-2");
  assert.equal(b.rawDancers, undefined);
  assert.equal(b.templateId, undefined);
});

test("新形状名的中英映射", () => {
  setTxLocale("en");
  try {
    assert.equal(displayFormationName("队形 3 · 方阵"), "Formation 3 · grid");
    assert.equal(displayFormationName("队形 3 · 菱形"), "Formation 3 · diamond");
    assert.equal(displayFormationName("队形 3 · 弧形"), "Formation 3 · arc");
    assert.equal(displayFormationName("队形 3 · 倒弧形"), "Formation 3 · inverted arc");
    assert.equal(displayFormationName("队形 3 · 圆形"), "Formation 3 · circle");
    // 收尾 F5：C1 以前存的自动名后缀「2-1-2」显示时换成现在的名字「2-1-2（前后错开）」。
    assert.equal(displayFormationName("队形 3 · 2-1-2"), "Formation 3 · 2-1-2 (staggered)");
  } finally {
    setTxLocale("zh");
  }
});
