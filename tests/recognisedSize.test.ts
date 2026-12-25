// 主人 2026-12-25 定（盲审第七轮 1.1、2.3）：默认的「标准队形」照真实大小画。排法仍是模板的（对齐、左右对称、
// 居中到舞台正中），宽和深照识别到的来。以前每个队形都是固定大小：三角形画窄、圆画大，视频里往里收的人在图上往外走；
// 标了舞台地面，默认图的前后排距离也不变。
import assert from "node:assert/strict";
import test from "node:test";

import { regularizeFormation } from "../src/cv/formationShape";
import { generateTemplate } from "../src/cv/formationTemplates";
import { assembleFormationRunFromFrames } from "../src/cv/identityAnalysis";
import { fillUnlabelledByElimination } from "../src/cv/identityFrames";
import { tidiedAtOwnSize, withRecognisedSize } from "../src/cv/recognisedSize";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";
import { loadRealFixture } from "./fixtures/realFixtures";

type Spot = [number, number];
/** 一个识别出来的队形：raw 是识别到的站位，每个人的标准槽位按配对给（缺省按槽位顺序）。 */
function formationOf(templateId: string, raw: Spot[], options: { slots?: number[]; lost?: number[]; shape?: Formation["shape"] } = {}): Formation {
  const slots = generateTemplate(templateId, raw.length)!;
  const dancer = (i: number, x: number, y: number): FormationDancer => ({
    id: i + 1, name: String(i + 1), x, y, trackingState: options.lost?.includes(i + 1) ? "lost" : "tracked",
  });
  return {
    formationId: templateId, name: templateId, videoTime: 1, isAIGenerated: true, isManuallyEdited: false, templateId,
    shape: options.shape ?? "rows",
    dancers: raw.map((_, i) => { const slot = slots[options.slots?.[i] ?? i]; return dancer(i, slot.x, slot.y); }),
    rawDancers: raw.map(([x, y], i) => dancer(i, x, y)),
  };
}
const sized = (formation: Formation, segments: unknown[] = []): Formation =>
  withRecognisedSize({ formations: [formation], segments } as unknown as AutoFormationAnalysisRun).formations[0];
const at = (formation: Formation, id: number) => formation.dancers.find((dancer) => dancer.id === id)!;
const span = (dancers: ReadonlyArray<{ x: number; y: number }>, axis: "x" | "y") =>
  Math.max(...dancers.map((d) => d[axis])) - Math.min(...dancers.map((d) => d[axis]));
const closest = (dancers: ReadonlyArray<{ x: number; y: number }>) =>
  Math.min(...dancers.flatMap((a, i) => dancers.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));
/** 每个人配到离识别站位最近的槽位（按各自的宽深换算以后）。 */
function nearestSlots(templateId: string, raw: Spot[]): number[] {
  const slots = generateTemplate(templateId, raw.length)!;
  const norm = (points: Spot[]) => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const unit = (v: number, all: number[]) => (v - Math.min(...all)) / Math.max(1, Math.max(...all) - Math.min(...all));
    return points.map(([x, y]) => [unit(x, xs), unit(y, ys)] as Spot);
  };
  const to = norm(slots.map((slot) => [slot.x, slot.y]));
  return norm(raw).map(([x, y]) => to.map(([u, v], j) => [Math.hypot(x - u, y - v), j]).sort((a, b) => a[0] - b[0])[0][1]);
}

// 盲审样例作品的队形 6（三角形）和队形 7（圆形）识别到的站位。
const TRIANGLE: Spot[] = [[50, 65], [34, 56], [66, 56], [23, 38], [50, 39], [77, 38]];
const CIRCLE: Spot[] = [[50, 64], [39, 59], [61, 59], [38, 43], [62, 43], [50, 33]];

test("三角形走到圆形：视频里往里收的 2、3 号，默认图上也往里收", () => {
  const from = formationOf("triangle-1-2-3", TRIANGLE, { slots: nearestSlots("triangle-1-2-3", TRIANGLE), shape: "triangle" });
  const to = formationOf("circle-6", CIRCLE, { slots: nearestSlots("circle-6", CIRCLE), shape: "circle" });
  assert.ok(at(to, 2).x < at(from, 2).x && at(to, 3).x > at(from, 3).x, "fixture: 固定大小时这两个人往外走");
  const [a, b] = [sized(from), sized(to)];
  assert.ok(at(b, 2).x > at(a, 2).x, `2 号往里收：${at(a, 2).x} → ${at(b, 2).x}`);
  assert.ok(at(b, 3).x < at(a, 3).x, `3 号往里收：${at(a, 3).x} → ${at(b, 3).x}`);
  for (const [made, raw] of [[a, TRIANGLE], [b, CIRCLE]] as const) {
    const seen = raw.map(([x, y]) => ({ x, y }));
    assert.ok(Math.abs(span(made.dancers, "x") - span(seen, "x")) < 4, "宽度和识别到的差不多");
    assert.ok(Math.abs(span(made.dancers, "y") - span(seen, "y")) < 4, "前后也差不多");
  }
});

test("仍然整齐：左右对称、同一排在一条线上、居中到舞台正中；识别到的站位不动", () => {
  // 两排各 3 人，识别到的歪一点、整体偏左偏后。
  const raw: Spot[] = [[22, 47], [41, 45], [58, 46], [21, 20], [39, 22], [61, 21]];
  const before = formationOf("grid-3x2", raw, { slots: nearestSlots("grid-3x2", raw), shape: "grid" });
  const made = sized(before);
  assert.deepEqual(made.rawDancers, before.rawDancers);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);
  near(at(made, 1).y, at(made, 3).y); near(at(made, 4).y, at(made, 6).y);
  near(at(made, 1).x + at(made, 3).x, 100); near(at(made, 2).x, 50);
  near(at(made, 1).y + at(made, 4).y, 100);
  assert.equal(made.templateId, "grid-3x2");
});

test("前后排隔多远照识别到的画：同一个方阵，标了地面量出来前后隔得远，默认图上也隔得远", () => {
  const grid = (gap: number): Spot[] => [[30, 50 + gap / 2], [50, 50 + gap / 2], [70, 50 + gap / 2], [30, 50 - gap / 2], [50, 50 - gap / 2], [70, 50 - gap / 2]];
  const gapOf = (gap: number) => {
    const raw = grid(gap);
    return span(sized(formationOf("grid-3x2", raw, { slots: nearestSlots("grid-3x2", raw), shape: "grid" })).dancers, "y");
  };
  assert.ok(Math.abs(gapOf(20) - 20) < 0.01);
  assert.ok(Math.abs(gapOf(44) - 44) < 0.01);
});

test("站得很挤的，圆点不叠在一起；很宽很深的，不出舞台", () => {
  const tight = sized(formationOf("row-5", [42, 46, 50, 54, 58].map((x): Spot => [x, 40]), { shape: "row" }));
  assert.ok(closest(tight.dancers) >= 8 - 1e-6, `最近两个人隔 ${closest(tight.dancers)}`);
  const wide = sized(formationOf("row-5", [0, 25, 50, 75, 100].map((x): Spot => [x, 40]), { shape: "row" }));
  assert.ok(Math.min(...wide.dancers.map((d) => d.x)) >= 4 - 1e-6 && Math.max(...wide.dancers.map((d) => d.x)) <= 96 + 1e-6);
});

test("识别到的前后几乎压成一条线时，默认图上还看得出是前 3 后 2，单看站位也认得回来", () => {
  const raw: Spot[] = [[36, 46], [50, 46], [64, 46], [43, 44.5], [57, 44.5]];
  const made = sized(formationOf("rows-3-2", raw, { slots: nearestSlots("rows-3-2", raw) }));
  assert.equal(regularizeFormation(made.dancers).templateId, "rows-3-2");
  assert.ok(Math.abs(span(made.dancers, "x") - 28) < 3, "宽度照样是识别到的");
});

test("丢失的人不参与量大小：他停在旧位置上，不能把整个队形撑宽", () => {
  const raw: Spot[] = [[30, 50], [40, 50], [50, 50], [60, 50], [98, 50]];
  const made = sized(formationOf("row-5", raw, { lost: [5], shape: "row" }));
  assert.ok(Math.abs(span(made.dancers, "x") - 40) < 0.01, `每人隔 10，五个人 40：${span(made.dancers, "x")}`);
});

test("认不出形状的、一路纵队的不动；段上的站位和队形一致", () => {
  const free = { ...formationOf("row-5", [42, 46, 50, 54, 58].map((x): Spot => [x, 40])), shape: "free" as const, templateId: "free" };
  assert.deepEqual(sized(free), free);
  const column = formationOf("column-5", [40, 42, 44, 46, 48].map((y): Spot => [50, y]), { shape: "column" });
  assert.deepEqual(sized(column, [{ linkedFormationId: "column-5", stacked: true }]), column);
  const row = formationOf("row-5", [20, 32, 44, 56, 68].map((x): Spot => [x, 40]), { shape: "row" });
  const run = withRecognisedSize({ formations: [row], segments: [{ linkedFormationId: "row-5", dancers: row.dancers }] } as unknown as AutoFormationAnalysisRun);
  assert.deepEqual(run.segments[0].dancers, run.formations[0].dancers);
});

test("「整理成标准」只排整齐，不改大小；已经整齐的再点一次不变", () => {
  const raw: Spot[] = [[32, 47], [51, 46], [68, 45], [41, 34], [60, 35]];
  const first = tidiedAtOwnSize(formationOf("rows-3-2", raw).rawDancers!)!;
  assert.equal(first.label, "前 3 后 2");
  assert.ok(Math.abs(span(first.dancers, "x") - 36) < 2 && Math.abs(span(first.dancers, "y") - 11.5) < 2,
    `${span(first.dancers, "x")} × ${span(first.dancers, "y")}`);
  const again = tidiedAtOwnSize(first.dancers)!;
  again.dancers.forEach((dancer, i) => assert.ok(Math.hypot(dancer.x - first.dancers[i].x, dancer.y - first.dancers[i].y) < 1e-6));
  assert.equal(tidiedAtOwnSize(formationOf("rows-3-2", [[10, 90], [52, 12], [88, 61], [33, 40], [71, 77]]).rawDancers!), null);
});

test("整条识别管线：真实素材里认出的队形，默认图的宽度和识别到的一致", () => {
  const fixture = loadRealFixture("itzy5-26-44.json.gz");
  const run = assembleFormationRunFromFrames({
    frames: fillUnlabelledByElimination(fixture.frames, fixture.expectedPeople, fixture.sampleFps), expectedPeople: fixture.expectedPeople,
    calibration: fixture.calibration, sampleFps: fixture.sampleFps, maxFormations: 80, platform: "ios", model: "m", engine: "coreml", targetPoints: [],
  });
  assert.equal(run.formations.length, 2);
  for (const formation of run.formations) {
    const drawn = span(formation.dancers, "x");
    assert.ok(Math.abs(drawn - span(formation.rawDancers!, "x")) < 3, `${formation.name}: 画 ${drawn}，识别到 ${span(formation.rawDancers!, "x")}`);
    assert.equal(regularizeFormation(formation.dancers).templateId, formation.templateId);
  }
});
