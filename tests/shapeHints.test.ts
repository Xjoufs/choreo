/**
 * D10o：形状队形「默认只在时间轴上标记，用户点选并确认才升成卡」（design: .tmp-tests/round62/d10o-mark/design.md）。
 * GPT 第 2 轮审查（.tmp-tests/round62/review-shape-2/review.md）必须改 R1–R6 的反例，外加守护。
 * 断言搬自 .tmp-tests/round62/d10o-tests/shapeMarks.test.ts（13 条，接口名按 design.md 改为 shapeHints / detectShapeHints / promoteShapeHint），
 * 断言强度不降：守护①原来比「打开 / 关掉形状层」两次装配，现在标记根本不进识别结果（不存盘、现算），
 * 改为比「现算标记、点一条升卡（丢掉结果）前后」同一份识别结果逐字节不变，并要求识别结果里没有任何标记字段。
 * 全部用合成数据，不按片名、秒数、人数特判。
 *
 * 接口（src/cv/shapeHolds.ts）：
 *   detectShapeHints(run, calibration, { borrowed? }): ShapeFormationHint[]   纯函数，不改 run、不出卡
 *   visibleShapeHints(hints, formations)                                         时间轴上画的（被现有卡挡住的隐藏，最多 30 条）
 *   promoteShapeHint(run, hintId, calibration, current?, { borrowed? })          点选确认：{ analysis, formations, transitions, formationId } | null
 */
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";

import type { IdentityLabel } from "../src/cv/identity";
import { buildFormationTransitions } from "../src/cv/autoFormationAnalysis";
import { buildFormationTimeline, stageAtTime, timelineSegments } from "../src/cv/formationTimeline";
import { assembleFormationRunFromFrames, buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { buildIdentityPoseFrames, fillUnlabelledByElimination } from "../src/cv/identityFrames";
import { buildTrajectories, mirrorTrajectories, routeGroundPointOf, transitionKey } from "../src/cv/realTrajectories";
import { observedBoxes } from "../src/cv/anonymousTransition";
import { isShapeCard, measurementSourcePolicy, observationFor, observationScope, resolveRemovedSpans, SHAPE_SCOPE, withRemovedSpans } from "../src/cv/slotOccupancy";
import { mirrorTimeline } from "../src/cv/mirrorView";
import { acceptRebuiltHolds, confirmedFormation, mergeRebuiltKeepingEdits, swapKeepingEdits, withoutFormation } from "../src/cv/runCorrections";
import { observationsOf } from "../src/cv/realTrajectories";
import { detectShapeHints, promoteShapeHint, setShapeHintsEnabledForTests, SHAPE_HINTS_ENABLED, visibleShapeHints } from "../src/cv/shapeHolds";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import { portableAnalysis } from "../src/services/portableProject";
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";
import type { Formation } from "../src/types/formation";
import type {
  AutoFormationAnalysisRun, AutoFormationSegment, NativePoseFrameDetection, NativePosePerson, ShapeFormationHint,
} from "../src/types/nativePose";

type ShapeMark = ShapeFormationHint;
import type { VideoDetectionResult } from "../src/types/videoDetection";

// D11b：产品里形状提示入口默认关闭（SHAPE_HINTS_ENABLED）。本文件的形状测试都在“打开”条件下跑，证明打开后功能完整；
// 关闭条件另由文末 D11b 测试覆盖。
setShapeHintsEnabledForTests(true);

type Run = AutoFormationAnalysisRun;
type Frame = NativePoseFrameDetection;
const FPS = 10;

/* ─── 夹具 A：1000×600 画面、人高 100 像素（与审查 inspect.cjs 同口径，复现审查里的数） ─── */
const W = 1000;
const HGT = 600;

function person(id: number, x: number, y: number, extra: Partial<NativePosePerson> = {}): NativePosePerson {
  return {
    targetDancerId: id, trackId: String(id), trackingState: "tracked", identityConfidence: 1, confidence: 0.99,
    footPoint: { x, y }, bbox: { x1: x - 12, x2: x + 12, y1: y - 100, y2: y }, keypoints: [], boxSource: "own", ...extra,
  } as NativePosePerson;
}
function frame(t: number, persons: NativePosePerson[], boxes: NativePosePerson[] = persons): Frame {
  return {
    timestamp: t, imageSize: { width: W, height: HGT }, persons, detectionCandidates: boxes,
    detectionCount: boxes.length, rawDetectionCount: boxes.length, needsReview: false,
  } as unknown as Frame;
}
/** n 帧、10 fps；t 取两位小数。 */
const sample = (fn: (i: number, t: number) => Frame, n = 21): Frame[] =>
  Array.from({ length: n }, (_, i) => fn(i, Math.round(i * 10) / 100));
/** 没有任何原有卡的识别结果（只有帧）。 */
function bareRun(frames: Frame[], expectedPeople = 2, identity: Record<string, unknown> = {}): Run {
  return {
    frames, expectedPeople, sampleFps: FPS, formations: [], segments: [], formationTransitions: [], targetPoints: [],
    platform: "ios", model: "pose-960-coreml", engine: "coreml", processedAt: "2026-12-31T00:00:00.000Z",
    applicationStatus: "preview", identity: { tracking: "auto", ...identity },
  } as unknown as Run;
}
/** people 人保持相对站位、每帧一起横移 speed 像素。speed 3 = 0.3 人高/秒（R4 的慢速）。 */
const pan = (speed: number, people = 2, n = 21) =>
  sample((i, t) => frame(t, Array.from({ length: people }, (_, k) => person(k + 1, 100 + k * 140 + speed * i, 300))), n);

/* ─── 夹具 B：1920×1080、人高 400，两张原有实名卡夹一个空档（同 d10n2 tests/shapeHolds.test.ts 的 scenario） ─── */
const WB = 1920;
const HB = 1080;
const H = 400;
type Place = { x: number; y: number };
type Layout = Place[];
const lerp = (a: Layout, b: Layout, s: number): Layout => a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * s, y: p.y + (b[i].y - p.y) * s }));
const shifted = (a: Layout, dx: number, dy = 0): Layout => a.map((p) => ({ x: p.x + dx, y: p.y + dy }));

function frameB(t: number, layout: Layout, unsure: (id: number) => boolean = () => false): Frame {
  const box = (p: Place) => ({ x1: p.x - 60, y1: p.y - H, x2: p.x + 60, y2: p.y });
  const candidates = layout.map((p) => ({ confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y } }));
  const persons = layout.map((p, i) => {
    const id = i + 1;
    const weak = unsure(id);
    return {
      targetDancerId: id, trackId: `dancer-${id}`, trackingState: "tracked" as const, identityConfidence: weak ? 0.5 : 1,
      confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y }, needsReview: weak, boxSource: "own" as const,
    };
  });
  return {
    timestamp: Math.round(t * 100) / 100, imageSize: { width: WB, height: HB }, detectionCandidates: candidates, persons,
    needsReview: false, rawDetectionCount: candidates.length, detectionCount: candidates.length,
  } as unknown as Frame;
}

interface GapScenario {
  a: Layout; b: Layout;
  /** 空档里 3.5–5.5 秒的站位（s 从 0 到 1）。 */
  middle: (s: number) => Layout;
  unsure?: (id: number, t: number) => boolean;
}
/** 0–2.5 秒站 a（原有卡 A），6.5–9.9 秒站 b（原有卡 B），3.5–5.5 秒是 middle，其间各走 1 秒。 */
function gapFrames({ a, b, middle, unsure }: GapScenario): Frame[] {
  const frames: Frame[] = [];
  for (let k = 0; k < 100; k += 1) {
    const t = k / FPS;
    let layout: Layout;
    if (t <= 2.5) layout = a;
    else if (t < 3.5) layout = lerp(a, middle(0), (t - 2.5) / 1);
    else if (t <= 5.5) layout = middle((t - 3.5) / 2);
    else if (t < 6.5) layout = lerp(middle(1), b, (t - 5.5) / 1);
    else layout = b;
    frames.push(frameB(t, layout, (id) => unsure?.(id, t) ?? false));
  }
  return frames;
}
function gapRun(scenario: GapScenario): Run {
  const frames = gapFrames(scenario);
  const people = scenario.a.length;
  const card = (id: string, start: number, end: number, rep: number, layout: Layout, n: number): [Formation, AutoFormationSegment] => {
    const dancers = layout.map((p, i) => ({ id: i + 1, name: String(i + 1), x: p.x / WB * 100, y: p.y / HB * 100,
      trackId: `dancer-${i + 1}`, trackingState: "tracked" as const, identityConfidence: 1 }));
    return [
      { formationId: id, videoTime: rep, name: `队形 ${n}`, dancers, rawDancers: dancers,
        isAIGenerated: true, isManuallyEdited: false, needsReview: false } as Formation,
      { segmentId: `segment-${id}`, linkedFormationId: id, startTime: start, endTime: end, representativeTime: rep,
        confidence: 0.9, lowConfidence: false, needsReview: false, expectedPeople: people, detectedPeople: people,
        sourceFrameTimestamps: frames.filter((f) => f.timestamp >= start && f.timestamp <= end).map((f) => f.timestamp),
        dancers, holdSource: "core" } as AutoFormationSegment,
    ];
  };
  const [fa, sa] = card("auto-a", 0, 2.5, 1.2, scenario.a, 1);
  const [fb, sb] = card("auto-b", 6.5, 9.9, 8, scenario.b, 2);
  return {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: FPS, expectedPeople: people,
    processedAt: "2026-12-31T00:00:00.000Z", applicationStatus: "preview", targetPoints: [],
    identity: { tracking: "auto" }, frames, segments: [sa, sb], formations: [fa, fb],
    formationTransitions: buildFormationTransitions([sa, sb]),
  } as unknown as Run;
}

const ROW4: Layout = [{ x: 600, y: 740 }, { x: 800, y: 740 }, { x: 1000, y: 740 }, { x: 1200, y: 740 }];
const BOXED4: Layout = [{ x: 750, y: 820 }, { x: 1050, y: 820 }, { x: 800, y: 640 }, { x: 1000, y: 640 }];
const DIAG4: Layout = [{ x: 600, y: 600 }, { x: 800, y: 680 }, { x: 1000, y: 760 }, { x: 1200, y: 840 }];
/** 空档里整体一起横移（0.375 人高/秒），相对站位一直是前 2 后 2：形状队形，应出一条标记。 */
const travelling4: GapScenario = { a: ROW4, b: DIAG4, middle: (s) => shifted(BOXED4, -150 + 300 * s) };

/* ─── 小工具 ─── */
/** 时间轴上的标记：现算（不存盘），被现有卡挡住的不画。 */
const marksOf = (r: Run): ShapeMark[] => visibleShapeHints(detectShapeHints(r, null), r.formations);
/** 标记不进识别结果，原样返回（保留草稿写法，便于对照）。 */
const withMarks = (r: Run): Run => r;
/** 标记上可显示实名的号。 */
const namedIds = (m: ShapeMark) => m.dancers.filter((d) => !d.unidentified && d.id > 0).map((d) => d.id);
const isShape = (s: AutoFormationSegment) => (s.holdSource as string) === "shape";
const shapeIds = (formations: Formation[]) => formations.map((f) => f.formationId).filter((id) => id.startsWith("auto-shape-"));
const spans = (list: Array<{ startTime: number; endTime: number }>) => list.map((s) => [s.startTime, s.endTime]);
const current = (r: Run) => ({ formations: r.formations, transitions: r.formationTransitions });
/** 点一条标记（缺省第一条），返回升卡后的结果和新卡。 */
function promote(r: Run, pick: (m: ShapeMark) => boolean = () => true): { run: Run; card: Formation; segment: AutoFormationSegment } {
  const mark = marksOf(r).find(pick);
  assert.ok(mark, `应有可点的标记：${JSON.stringify(spans(marksOf(r)))}`);
  const promoted = promoteShapeHint(r, mark!.hintId, null);
  assert.ok(promoted, "点标记应升出一张卡");
  const next: Run | null = promoted && { ...promoted.analysis, formations: promoted.formations, formationTransitions: promoted.transitions };
  const before = new Set(r.formations.map((f) => f.formationId));
  const added = next!.formations.filter((f) => !before.has(f.formationId));
  assert.equal(added.length, 1, "点一条标记只升一张卡");
  const segment = next!.segments.find((s) => s.linkedFormationId === added[0].formationId)!;
  assert.ok(segment && isShape(segment));
  return { run: next!, card: added[0], segment };
}
/** 模拟存档再打开（同审查 inspect.cjs 的 pack）。 */
const reopen = (r: Run) => importProjectJSON(JSON.stringify({
  version: 1, project: { title: "Synthetic" }, formations: r.formations, formationTransitions: r.formationTransitions,
  autoAnalysis: { ...r, applicationStatus: "applied" },
}));
/** 去掉随时钟变的字段和标记字段，比较「卡、段、过渡、调号记录」本身。 */
function strip(r: Run | null | undefined): unknown {
  if (!r) return r;
  const { processedAt: _p, processingTimeSeconds: _s, ...rest } = r as Run & { processingTimeSeconds?: unknown };
  return rest;
}
/** Map / Set 也能比的序列化。 */
const serial = (value: unknown) => JSON.stringify(value, (_k, v) => (v instanceof Map ? [...v] : v instanceof Set ? [...v] : v));
/** 跟看页在 t 时刻显示的实名号（匿名位是负数，不算）。 */
function namedAt(r: Run, t: number): number[] {
  const timeline = buildFormationTimeline(r.formations, r.segments);
  const routes = buildTrajectories(r, r.formations, null, { followVideo: true });
  return stageAtTime(timeline, t, routes).dancers.map((d) => d.id).filter((id) => id > 0).sort((a, b) => a - b);
}
/** 跟看页在 t 时刻某号的舞台 x。 */
function stageX(r: Run, t: number, id: number): number {
  const timeline = buildFormationTimeline(r.formations, r.segments);
  const routes = buildTrajectories(r, r.formations, null, { followVideo: true });
  const dancer = stageAtTime(timeline, t, routes).dancers.find((d) => d.id === id);
  assert.ok(dancer, `${t} 秒应看得到 ${id} 号`);
  return dancer!.x;
}
const ASSEMBLE = { sampleFps: FPS, calibration: null, platform: "ios", model: "pose-960-coreml", engine: "coreml" as const };

/* ════════════ 守护 ①：不点标记 = 没有形状层 ════════════ */

test("守护①：不点标记时，卡、段、过渡、路线、跟看、调号结果与没有形状层逐字节一致；识别结果里没有任何标记字段", () => {
  const frames = gapFrames(travelling4);
  const targetPoints = [{ x: 0.3, y: 0.7 }, { x: 0.4, y: 0.7 }, { x: 0.5, y: 0.7 }, { x: 0.6, y: 0.7 }];
  const options = { ...ASSEMBLE, frames, expectedPeople: 4, targetPoints, identity: { tracking: "auto" } as unknown as Run["identity"] };
  // off：装配结果的深拷贝，从没被形状层碰过；on：同一份装配结果，时间轴现算了标记、还在副本上点过一条升卡（结果丢掉）。
  const on = assembleFormationRunFromFrames(options);
  const text = serial(on);
  const off = JSON.parse(text) as Run;
  assert.ok(marksOf(on).length >= 1, `空档里整体横移的一段应出标记（不然本守护是空的）：${JSON.stringify(spans(marksOf(on)))}`);
  assert.ok(promoteShapeHint(on, marksOf(on)[0].hintId, null), "夹具：标记能升卡");
  assert.equal(serial(on), text, "现算标记、在副本上升卡都不改识别结果（逐字节）");
  assert.ok(!text.includes("shapeHints") && !text.includes("shape-hint-") && !text.includes("auto-shape-"), "识别结果里没有标记字段、标记或 shape 卡");
  assert.ok(!on.segments.some(isShape), "默认不出 shape 卡");
  assert.deepEqual(strip(on), strip(off), "整份识别结果相同");

  // 路线（编排、跟看两种）和跟看画面逐时刻相同。
  assert.equal(serial(buildTrajectories(on, on.formations, null)), serial(buildTrajectories(off, off.formations, null)));
  assert.equal(serial(buildTrajectories(on, on.formations, null, { followVideo: true })),
    serial(buildTrajectories(off, off.formations, null, { followVideo: true })));
  for (let k = 0; k < 100; k += 3) {
    const t = k / FPS;
    const look = (r: Run) => serial(stageAtTime(buildFormationTimeline(r.formations, r.segments), t,
      buildTrajectories(r, r.formations, null, { followVideo: true })));
    assert.equal(look(on), look(off), `${t} 秒跟看画面`);
  }

  // 调号（区间对调、单卡对调）结果相同。
  const range = (r: Run) => swapKeepingEdits(r, null, current(r), 3, 1, 2, undefined, { endTime: 6 });
  const a = range(on), b = range(off);
  assert.deepEqual([a?.formations, a?.transitions, strip(a?.analysis)], [b?.formations, b?.transitions, strip(b?.analysis)]);
  const first = on.formations[0]?.formationId;
  if (first) {
    const scoped = (r: Run) => swapKeepingEdits(r, null, current(r), 0, 1, 2, { formationId: first });
    const c = scoped(on), d = scoped(off);
    assert.deepEqual([c?.formations, c?.transitions, strip(c?.analysis)], [d?.formations, d?.transitions, strip(d?.analysis)]);
  }
});

/* ════════════ 守护 ②：旧存档 ════════════ */

test("守护②：旧存档（没有 shapeMarks / promotedShapes 字段）读档、存档、再读档往返不变，读档不补算标记、不冒出 shape 卡", () => {
  const legacy = { ...gapRun(travelling4), applicationStatus: "applied" } as Run;
  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const stateOf = (file: { formations: Formation[]; formationTransitions?: unknown; autoAnalysis?: Run | null }) => ({
    choreography: { title: "旧档", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [], formations: file.formations },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: file.autoAnalysis, analysisPreview: null, reviewSource: "applied", formationTransitions: file.formationTransitions ?? [],
  }) as never;
  // 旧版本写出的档：同一个导出器，只是没有标记字段（导出器会补 frameIndex / fps，所以旧档按导出结果造，而不是手写 JSON）。
  const raw = exportProjectJSON(stateOf({ formations: legacy.formations, formationTransitions: legacy.formationTransitions, autoAnalysis: legacy }), editor);
  assert.ok(!raw.includes("shapeHints") && !raw.includes("shape-hint-"), "夹具：旧档里没有新字段");
  const first = importProjectJSON(raw);
  assert.ok(first?.autoAnalysis);
  assert.equal("shapeHints" in first!.autoAnalysis!, false, "读档不补算、不补空数组");
  assert.equal((first!.autoAnalysis!.identity as { promotedShapes?: unknown } | undefined)?.promotedShapes, undefined);
  assert.deepEqual(first!.formations.map((f) => f.formationId), ["auto-a", "auto-b"]);
  assert.ok(!first!.autoAnalysis!.segments.some(isShape));
  assert.deepEqual(first!.autoAnalysis!.segments, legacy.segments, "旧段原样读回");
  assert.deepEqual(first!.formationTransitions, legacy.formationTransitions, "旧过渡原样读回");

  const second = importProjectJSON(exportProjectJSON(stateOf(first!), editor));
  assert.ok(second?.autoAnalysis);
  assert.equal("shapeHints" in second!.autoAnalysis!, false, "存回去也不带标记字段");
  assert.deepEqual(second!.formations, first!.formations);
  assert.deepEqual(second!.formationTransitions, first!.formationTransitions);
  assert.deepEqual(strip(second!.autoAnalysis), strip(first!.autoAnalysis));
  const third = importProjectJSON(exportProjectJSON(stateOf(second!), editor));
  assert.ok(third, "再存再读能读回");
  // createdAt / modifiedAt 随导出时钟变，不比；作品内容逐字节比。
  const body = (file: typeof second) => serial([file?.formations, file?.formationTransitions, file?.autoAnalysis]);
  assert.equal(body(third), body(second), "再存再读一字不差");
});

/* ════════════ R1 借来的框显示成实名：仍需修 ════════════ */

test("R1 仍需修：借来的框与本帧未绑定候选同 bbox 时，标记不把这号列为实名，升出的卡上每个实名号在代表帧都有当帧实框", () => {
  // 2 号只在奇数帧（和最后一帧）有自己的编号；偶数帧由上游从邻帧借框（buildIdentityPoseFrames 真实生成借框记录）。
  // 借来的框与本帧那个没绑号的候选 bbox 相同，只有脚点不同（0 秒本帧候选 x=240，借来的 x=246）。
  const detection = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: FPS, durationSeconds: 2.1,
    imageSize: { width: W, height: HGT },
    frames: Array.from({ length: 21 }, (_, i) => ({
      timestamp: i / FPS,
      detections: [person(1, 100, 300), person(2, 240, 300, { footPoint: { x: i === 0 ? 240 : 246, y: 300 } })]
        .map((p) => ({ bbox: p.bbox, footPoint: p.footPoint, score: p.confidence, hist: null, valid: null })),
    })),
  } as unknown as VideoDetectionResult;
  const labels: IdentityLabel[] = detection.frames.flatMap((_f, pos) => [
    { pos, det: 0, dancer: 1, source: "appearance" },
    ...(pos % 2 === 1 || pos === 20 ? [{ pos, det: 1, dancer: 2, source: "appearance" }] : []),
  ] as IdentityLabel[]);
  const borrowed = new Set<NativePosePerson>();
  const frames = buildIdentityPoseFrames(detection, labels, 2, FPS, [], borrowed);
  assert.ok(borrowed.size > 0, "夹具：上游应生成借框");
  const borrowedAt = (t: number, id: number) => {
    const f = frames.find((q) => Math.abs(q.timestamp - t) < 1e-6);
    const p = f?.persons.find((q) => q.targetDancerId === id);
    return !p || borrowed.has(p);
  };
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  // 两个入口都要守住：装配后直接算、存档重开后再算（均只读 person.boxSource，不依赖内存集合）。
  for (const [tag, target] of [["装配后", run], ["重开后", reopen(run)!.autoAnalysis!]] as const) {
    const marks = marksOf(target);
    assert.ok(marks.length >= 1, `${tag}：两人相对站位稳定 2 秒，应有标记`);
    for (const m of marks) for (const id of namedIds(m)) {
      assert.ok(!borrowedAt(m.representativeTime, id), `${tag}：标记 ${m.hintId} 的 ${id} 号在代表帧 ${m.representativeTime} 秒是借框`);
    }
    const { card } = promote(target);
    for (const d of card.dancers.filter((q) => !q.unidentified && q.id > 0)) {
      assert.ok(!borrowedAt(card.videoTime, d.id), `${tag}：卡上 ${d.id} 号在代表帧 ${card.videoTime} 秒是借框，却显示成实名（置信 ${d.identityConfidence}）`);
    }
  }
});

test("R1 仍需修：确证率的分母是整个覆盖区间的全部采样帧（没人的帧也算），9/21 不够一半就不实名", () => {
  // 3 人 2 秒；第 9–11、15–17 帧画面里没人；2 号只在前 9 帧出现（9/21 < 一半，若按「有人帧」15 算就成了 9/15）。
  const empty = new Set([9, 10, 11, 15, 16, 17]);
  const frames = sample((i, t) => frame(t, empty.has(i) ? []
    : [person(1, 100, 300), person(3, 430, 300), ...(i < 9 ? [person(2, 240, 300)] : [])]));
  const run = withMarks(bareRun(frames, 3));
  const marks = marksOf(run);
  assert.ok(marks.length >= 1, "1、3 号相对站位稳定，应有标记");
  assert.ok(marks.every((m) => !namedIds(m).includes(2)), JSON.stringify(marks.map((m) => [m.hintId, namedIds(m)])));
  const { card } = promote(run);
  assert.ok(!card.dancers.some((d) => d.id === 2), JSON.stringify(card.dancers.map((d) => [d.id, d.identityConfidence])));
  assert.ok(card.reviewReasons?.find((r) => r.kind === "identity")?.dancerIds?.includes(2), "缺号原因要列出 2 号");
});

/* ════════════ R2 局部对调让已接受的卡缩短 / 重复 / 清空：默认路径消失；升卡后仍需修 ════════════ */

test("R2 守护：不点标记时局部对调与没有形状层时逐字节一致，不会凭空多出 shape 卡", () => {
  const plain = gapRun(travelling4);
  const marked = withMarks(plain);
  assert.ok(marksOf(marked).length >= 1, "夹具：空档里应有标记");
  const accept = (r: Run) => ({ ...r, formations: r.formations.map(confirmedFormation) }) as Run;
  for (const [start, end] of [[0, 0.5], [3, 6], [3.6, 5.4], [0, 9.9]]) {
    const a = swapKeepingEdits(accept(marked), null, current(accept(marked)), start, 1, 2, undefined, { endTime: end });
    const b = swapKeepingEdits(accept(plain), null, current(accept(plain)), start, 1, 2, undefined, { endTime: end });
    assert.deepEqual([a?.formations, a?.transitions, strip(a?.analysis)], [b?.formations, b?.transitions, strip(b?.analysis)], `${start}–${end}`);
    assert.deepEqual(shapeIds(a?.formations ?? []), []);
  }
});

test("R2 仍需修：升卡并确认后，任何区间对调都保留这一张卡：同 ID、同起止、同代表时刻，不缩短、不重复、不清空，重开仍一张", () => {
  for (const [start, end] of [[0, 0.5], [0, 1], [0.2, 1.8], [0.5, 1.5], [1.5, 2]]) {
    const { run, card, segment } = promote(withMarks(bareRun(pan(3))));
    const accepted = { ...run, formations: run.formations.map(confirmedFormation) } as Run;
    const out = swapKeepingEdits(accepted, null, current(accepted), start, 1, 2, undefined, { endTime: end });
    assert.ok(out, `${start}–${end} 对调应生效`);
    const tag = `${start}–${end}`;
    assert.deepEqual(shapeIds(out!.formations), [card.formationId], `${tag} 作品上仍是这一张卡`);
    assert.deepEqual(out!.analysis.segments.filter(isShape).map((s) => [s.linkedFormationId, s.startTime, s.endTime]),
      [[card.formationId, segment.startTime, segment.endTime]], `${tag} 分析段：不缩短、不清空`);
    assert.equal(out!.formations.find((f) => f.formationId === card.formationId)!.videoTime, card.videoTime, `${tag} 代表时刻不漂`);
    const back = reopen({ ...out!.analysis, formations: out!.formations, formationTransitions: out!.transitions } as Run);
    assert.deepEqual(shapeIds(back?.formations ?? []), [card.formationId], `${tag} 重开仍一张`);
  }
});

test("R2 仍需修：补点名重切（换一批帧重新装配再合并）保留同一张卡，原 [0.9,2] 不被扩成 [0,2]、ID 与代表时刻不变", () => {
  const late = promote(withMarks(bareRun(pan(3).filter((f) => f.timestamp >= 0.9))));
  const reopened = reopen(late.run);
  const saved = reopened?.autoAnalysis;
  assert.ok(saved && reopened, "存档能读回");
  assert.deepEqual(spans(saved!.segments.filter(isShape)), [[late.segment.startTime, late.segment.endTime]], "存档保留 shape 段");
  // 补点名：用完整的一批帧重新装配，再按 useAutoFormationAnalysis 的补点名入口合并（countChangedConfirmed）。
  const rebuilt = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: pan(3), expectedPeople: 2, targetPoints: [], identity: saved!.identity });
  const out = mergeRebuiltKeepingEdits(saved!, rebuilt, { formations: reopened!.formations, transitions: reopened!.formationTransitions ?? [] }, 0,
    { countChangedConfirmed: true });
  assert.deepEqual(out.formations.filter((f) => shapeIds([f]).length).map((f) => [f.formationId, f.videoTime]),
    [[late.card.formationId, late.card.videoTime]]);
  assert.deepEqual(out.analysis.segments.filter(isShape).map((s) => [s.linkedFormationId, s.startTime, s.endTime, s.representativeTime]),
    [[late.card.formationId, late.segment.startTime, late.segment.endTime, late.segment.representativeTime]]);
  // 合并后不再在这一段标出标记（不会让用户再升一张重复的）。
  const merged = { ...out.analysis, formations: out.formations, formationTransitions: out.transitions } as Run;
  assert.ok(!marksOf(merged).some((m) => m.startTime < late.segment.endTime && m.endTime > late.segment.startTime),
    JSON.stringify(spans(marksOf(merged))));
});

/* ════════════ R3 插卡后实名路线消失：默认路径消失；升卡后仍需修 ════════════ */

const ROW3: Layout = [{ x: 600, y: 740 }, { x: 900, y: 740 }, { x: 1200, y: 740 }];
const TRI3: Layout = [{ x: 750, y: 820 }, { x: 1050, y: 820 }, { x: 900, y: 640 }];
const DIAG3: Layout = [{ x: 600, y: 600 }, { x: 900, y: 720 }, { x: 1200, y: 840 }];
/** 空档里三人整体横移成三角；3 号只在 3.5–3.7 秒确认，之后待复核（升出的卡上 3 号只能是匿名位）。 */
const partlyNamed: GapScenario = {
  a: ROW3, b: DIAG3, middle: (s) => shifted(TRI3, -150 + 300 * s),
  unsure: (id, t) => id === 3 && t > 3.75 && t <= 5.5,
};
const ROUTE_TIMES = [3, 4.5, 6];

test("R3 守护：不点标记时路线和跟看画面与没有标记字段时完全一致", () => {
  const plain = gapRun(partlyNamed);
  const marked = withMarks(plain);
  assert.ok(marksOf(marked).length >= 1, "夹具：空档里应有标记");
  assert.equal(serial(buildTrajectories(marked, marked.formations, null)), serial(buildTrajectories(plain, plain.formations, null)));
  for (const t of ROUTE_TIMES) assert.deepEqual(namedAt(marked, t), namedAt(plain, t), `${t} 秒`);
});

test("R3 仍需修：两张实名卡之间升出只有部分人实名的卡，原本跨空档可跟的实名路线照旧可跟（卡前、卡内、卡后都在）", () => {
  const before = withMarks(gapRun(partlyNamed));
  for (const t of ROUTE_TIMES) assert.ok(namedAt(before, t).includes(3), `夹具：升卡前 ${t} 秒应看得到 3 号`);
  const { run: after, card } = promote(before, (m) => m.startTime < 5.5 && m.endTime > 3.5);
  assert.ok(!card.dancers.some((d) => d.id === 3), "夹具：卡上 3 号只能是匿名位");
  for (const t of ROUTE_TIMES) {
    const was = namedAt(before, t), now = namedAt(after, t);
    assert.ok(was.every((id) => now.includes(id)), `${t} 秒：升卡前 ${JSON.stringify(was)}，升卡后 ${JSON.stringify(now)}`);
  }
  // 经过新卡的两条边上，3 号仍有路线（缺测的地方可以是估算，但不能整条没有）。
  const routes = buildTrajectories(after, after.formations, null);
  for (const [from, to] of [["auto-a", card.formationId], [card.formationId, "auto-b"]]) {
    assert.ok(after.formationTransitions.some((e) => e.fromFormationId === from && e.toFormationId === to), `应有 ${from}→${to} 过渡`);
    assert.ok(routes.get(transitionKey(from, to))?.has(3), `${from}→${to} 上没有 3 号的路线`);
  }
});

/* ════════════ R4 慢速整体平移卡内不跟随：默认路径消失；升卡后仍需修 ════════════ */

test("R4 守护：不点标记时，慢速整体平移那段的跟看画面与没有标记字段时一致", () => {
  const plain = gapRun({ a: ROW4, b: DIAG4, middle: (s) => shifted(BOXED4, -60 + 120 * s) }); // 0.15 人高/秒
  const marked = withMarks(plain);
  assert.ok(marksOf(marked).length >= 1, "夹具：慢速平移那段应有标记");
  for (const t of [3.6, 4.5, 5.4]) {
    const look = (r: Run) => serial(stageAtTime(buildFormationTimeline(r.formations, r.segments), t,
      buildTrajectories(r, r.formations, null, { followVideo: true })));
    assert.equal(look(marked), look(plain), `${t} 秒`);
  }
});

test("R4 仍需修：升卡后，0.3 人高/秒的整体平移在卡内跟随视频，不冻在卡面上", () => {
  const { run, card } = promote(withMarks(bareRun(pan(3))));
  // 应走的舞台距离按卡面自身比例换算：画面上两人相距 140 像素，0.2→1.8 秒一起走了 16 帧 × 3 = 48 像素。
  // （不拿另一次识别的静止卡作对照：无标定时各次识别各自估地面，绝对 x 不可比。）
  const spacing = card.dancers.find((d) => d.id === 2)!.x - card.dancers.find((d) => d.id === 1)!.x;
  const expected = spacing * (48 / 140);
  assert.ok(expected > 1, `夹具：应走的舞台距离 ${expected}`);
  const [x0, x1, x2] = [0.2, 1, 1.8].map((t) => stageX(run, t, 1));
  assert.ok(x0 < x1 && x1 < x2, `卡内 1 号应一直往右：${[x0, x1, x2]}`);
  assert.ok(x2 - x0 >= 0.5 * expected, `0.2→1.8 秒只走了 ${x2 - x0}，应约 ${expected}`);
});

/* ════════════ R5 短暂离队被桥接：仍需修 ════════════ */

test("R5 仍需修：两人站齐，中间 1.7–1.9 秒 2 号看得见地离开 0.4 人高再归位——标记不跨过这三帧，升出的卡也不跨", () => {
  const frames = sample((i, t) => frame(t, [person(1, 100, 300), person(2, 240, i >= 17 && i <= 19 ? 340 : 300)]), 37);
  const run = withMarks(bareRun(frames));
  const marks = marksOf(run);
  assert.ok(marks.length >= 1, "两侧各 1.6 秒同形，至少应有一条标记");
  const crosses = (s: { startTime: number; endTime: number }) => s.startTime < 1.65 && s.endTime > 1.95;
  assert.ok(!marks.some(crosses), `标记跨过了离队：${JSON.stringify(spans(marks))}`);
  for (const m of marks) assert.ok(!m.sourceFrameTimestamps.some((t) => t >= 1.65 && t <= 1.95));
  for (const m of marks) {
    const { segment } = promote(run, (q) => q.hintId === m.hintId);
    assert.ok(!crosses(segment), `升出的卡跨过了离队：${segment.startTime}–${segment.endTime}`);
  }
});

/* ════════════ R6 无样本的删段仍合并两侧：仍需修 ════════════ */

test("R6 仍需修：用户删过的时段即使没有任何采样帧也是时间屏障——两侧同形片段各出一条标记，都不碰删段", () => {
  // 0–1.2 秒、2.2–3.4 秒两人同形站着；中间真实缺采（没有帧）；用户删过 1.4–2 秒（正好落在没帧的地方）。
  const frames = sample((_i, t) => frame(t, [person(1, 100, 300), person(2, 240, 300)]), 35)
    .filter((f) => f.timestamp <= 1.2 || f.timestamp >= 2.2);
  const removed = { start: 1.4, end: 2 };
  const run = withMarks(bareRun(frames, 2, { removedSpans: [removed] }));
  const touches = (s: { startTime: number; endTime: number }) => s.startTime < removed.end && s.endTime > removed.start;
  assert.ok(!marksOf(run).some(touches), JSON.stringify(spans(marksOf(run))));
  assert.deepEqual(spans(marksOf(run)), [[0, 1.2], [2.2, 3.4]], "两侧有效块各自保留");
  // 两条都点：两张卡，都不碰删段。
  const first = promote(run, (m) => m.startTime < 1);
  const second = promote(first.run, (m) => m.startTime > 2);
  assert.ok(![first.segment, second.segment].some(touches));
  assert.deepEqual(shapeIds(second.run.formations).length, 2);
});

/* ════════════ R4b / R5b：反向守护 ════════════ */

test("R4b：升卡后两人原地小幅晃动（净移不到 0.15 人高）不误判成卡内整体平移", () => {
  // 人高 100 像素；±6 像素来回晃（0.06 人高），2 秒。
  const sway = sample((i, t) => frame(t, [person(1, 100 + (i % 2 ? 6 : -6), 300), person(2, 240 + (i % 2 ? 6 : -6), 300)]));
  const { run, card } = promote(withMarks(bareRun(sway)));
  const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
  assert.equal(routes.holds?.get(card.formationId), undefined, "原地晃动不出卡内平移");
});

test("R5b：同一窗口是真缺采（这几帧没有框）时，仍按 0.5 秒内短桥接成一条标记", () => {
  const frames = sample((i, t) => frame(t, i >= 17 && i <= 19 ? [] : [person(1, 100, 300), person(2, 240, 300)]), 37);
  assert.deepEqual(spans(marksOf(bareRun(frames))), [[0, 3.6]]);
});

/* ════════════ 时间轴显示：被现有卡挡住的隐藏，最多 30 条按 confidence ════════════ */

test("时间轴标记：现有卡覆盖或离得不到 0.5 秒的不画（也不能升卡），超过 30 条按 confidence 从高到低截断后按时间排", () => {
  const run = bareRun(pan(3));
  const [hint] = marksOf(run);
  assert.ok(hint);
  const blocker = { formationId: "manual-1", videoTime: hint.endTime + 0.3, name: "队形 1", dancers: [] } as unknown as Formation;
  assert.deepEqual(visibleShapeHints([hint], [blocker]), [], "离标记不到 0.5 秒的手加卡挡住标记");
  assert.equal(promoteShapeHint(run, hint.hintId, null, { formations: [blocker], transitions: [] }), null, "挡住的标记不能升卡");
  const many = Array.from({ length: 40 }, (_, i) => ({ ...hint, hintId: `shape-hint-${i}`, startTime: i * 10, endTime: i * 10 + 2,
    representativeTime: i * 10 + 1, confidence: (i * 7919 % 40) / 40 }));
  const shown = visibleShapeHints(many, []);
  assert.equal(shown.length, 30);
  const floor = [...many].sort((a, b) => b.confidence - a.confidence)[29].confidence;
  assert.ok(shown.every((h) => h.confidence >= floor));
  assert.deepEqual(shown.map((h) => h.startTime), [...shown.map((h) => h.startTime)].sort((a, b) => a - b));
});

/* ════════════ 默认态 pipelineSnapshot 逐字节不变 ════════════ */

test("默认态：pipelineSnapshot.json 锁定（形状标记不进识别结果；pipelineSnapshot.test 照旧比对每一步输出）", () => {
  // 合入形状补丁前（D10r+D10p2）为 09971cc2…；D10u（frame.borrowedBoxes）为 6b27d99c…。
  // D10x 经主控确认将框来源迁至逐人字段 person.boxSource 并停用 frame.borrowedBoxes，
  // 6 份本地素材的 run / stored / swap 三步指纹随之变化；12 份素材 228 步剥离两字段后与 D10w 逐字节相同
  // D10x→D10y（S1：排除法补号补齐 boxSource="own"）：12 份素材 / 228 步剥离 borrowedBoxes 与 boxSource 后与 D10w 逐字节一致（.tmp-tests/round62/d10y-rework/snap-compare.log）。
  const bytes = fs.readFileSync(path.resolve(process.cwd(), "tests", "fixtures", "pipelineSnapshot.json"));
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), "1035c0b407963be11cad347d7b6a7d4edbc05cc9c1d8928b4a47a48442cf1abd");
});

/* ════════════ 升卡 / 撤销 / 重做 / 删卡 / 存档往返（reducer） ════════════ */

function stateOfRun(r: Run): ChoreographyState {
  return {
    ...initialChoreographyState,
    choreography: { ...initialChoreographyState.choreography, formations: r.formations },
    autoAnalysis: { ...r, applicationStatus: "applied" } as Run,
    formationTransitions: r.formationTransitions,
  };
}

test("PROMOTE_SHAPE_HINT：升一张待确认卡并选中、拆开夹着它的过渡；撤销原子还原、标记回来；重做再升；删卡后标记不复活；存档往返保留来源与原因", () => {
  const base = stateOfRun(gapRun(travelling4));
  const run0 = base.autoAnalysis!;
  const [hint] = marksOf(run0);
  assert.ok(hint, "夹具：空档里应有标记");
  const promoted = choreographyReducer(base, { type: "PROMOTE_SHAPE_HINT", payload: { hintId: hint.hintId } });
  assert.notEqual(promoted, base);
  const card = promoted.choreography.formations.find((f) => shapeIds([f]).length)!;
  assert.ok(card, "作品上多了一张 shape 卡");
  assert.equal(promoted.selectedFormationId, card.formationId);
  assert.equal(card.needsReview, true);
  assert.equal(card.isManuallyEdited, false);
  assert.deepEqual(card.reviewReasons?.find((r) => r.kind === "relative")?.dancerIds, [1, 2, 3, 4]);
  assert.deepEqual(promoted.choreography.formations.map((f) => f.formationId), ["auto-a", card.formationId, "auto-b"]);
  assert.ok(card.name.startsWith("队形 2 · "), card.name);
  assert.deepEqual(promoted.choreography.formations.filter((f) => !shapeIds([f]).length).map((f) => f.name), ["队形 1", "队形 2"], "已有卡名不顺延改写");
  const seg = promoted.autoAnalysis!.segments.find((s) => s.linkedFormationId === card.formationId)!;
  assert.deepEqual([seg.holdSource, seg.startTime, seg.endTime, seg.representativeTime], ["shape", hint.startTime, hint.endTime, hint.representativeTime]);
  assert.deepEqual(promoted.formationTransitions.map((t) => [t.fromFormationId, t.toFormationId]), [["auto-a", card.formationId], [card.formationId, "auto-b"]]);
  assert.deepEqual(promoted.autoAnalysis!.formationTransitions.map((t) => [t.fromFormationId, t.toFormationId]), [["auto-a", card.formationId], [card.formationId, "auto-b"]]);
  assert.equal(marksOf(promoted.autoAnalysis!).some((m) => m.hintId === hint.hintId), false, "升过的标记不再画");
  assert.equal(choreographyReducer(promoted, { type: "PROMOTE_SHAPE_HINT", payload: { hintId: hint.hintId } }), promoted, "不能重复升卡");

  const undone = choreographyReducer(promoted, { type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(undone.choreography.formations, base.choreography.formations);
  assert.deepEqual(undone.formationTransitions, base.formationTransitions);
  assert.deepEqual(undone.autoAnalysis, base.autoAnalysis);
  assert.deepEqual(marksOf(undone.autoAnalysis!).map((m) => m.hintId), marksOf(run0).map((m) => m.hintId), "撤销后标记回来");

  const redone = choreographyReducer(undone, { type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(redone.choreography.formations, promoted.choreography.formations);
  assert.deepEqual(redone.autoAnalysis, promoted.autoAnalysis);

  const deleted = choreographyReducer(redone, { type: "DELETE_FORMATION", payload: card.formationId });
  assert.deepEqual(shapeIds(deleted.choreography.formations), []);
  assert.ok(!deleted.autoAnalysis!.segments.some(isShape));
  assert.equal(marksOf(deleted.autoAnalysis!).filter((m) => m.startTime < seg.endTime && m.endTime > seg.startTime).length, 0, "删卡后标记不复活");

  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const back = importProjectJSON(exportProjectJSON({ ...promoted, autoAnalysis: promoted.autoAnalysis } as never, editor));
  assert.ok(back?.autoAnalysis);
  const reopenedCard = back!.formations.find((f) => f.formationId === card.formationId)!;
  assert.ok(reopenedCard, "重开仍有这张卡");
  assert.deepEqual(reopenedCard.reviewReasons?.map((r) => r.kind), card.reviewReasons?.map((r) => r.kind), "relative 原因存档往返");
  assert.equal(back!.autoAnalysis!.segments.find((s) => s.linkedFormationId === card.formationId)?.holdSource, "shape", "shape 来源存档往返");
  const shared = portableAnalysis(promoted.autoAnalysis!, promoted.choreography.formations);
  assert.equal(shared.segments.find((s) => s.linkedFormationId === card.formationId)?.holdSource, "shape", "分享副本保留 shape 段");
  assert.ok(!JSON.stringify(shared).includes("shapeHints"), "分享副本里没有标记字段");
});

test("PROMOTE_SHAPE_HINT 也能在预览里点：只改预览，作品不动，可撤销", () => {
  const run = gapRun(travelling4);
  const state = { ...stateOfRun(run), autoAnalysis: null, analysisPreview: { ...run, applicationStatus: "preview" } as Run,
    choreography: { ...initialChoreographyState.choreography, formations: [] }, formationTransitions: [] };
  const [hint] = marksOf(state.analysisPreview!);
  const next = choreographyReducer(state, { type: "PROMOTE_SHAPE_HINT", payload: { hintId: hint.hintId },
    target: { source: "preview", processedAt: run.processedAt } });
  assert.deepEqual(next.choreography.formations, []);
  assert.equal(shapeIds(next.analysisPreview!.formations).length, 1);
  assert.ok(next.analysisPreview!.segments.some(isShape));
  const undone = choreographyReducer(next, { type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(undone.analysisPreview, state.analysisPreview);
});

/* ════════════ R1 返工：按真实管线组帧（人的脚点 = groundPointOf(候选)，不等于候选的原始脚点） ════════════ */

/** 检测器给的候选：原始脚点在框底上方 6 像素，两只踝点更靠下；真实管线给人的脚点取较低的踝点（groundPointOf）。 */
/**
 * frame：帧号。真实检测器逐帧有亚像素抖动（同一个人连续两帧的框不会逐值相同）；借框才会逐值复制邻帧（D10t 审查 R1 的保守降级就靠这个）。
 */
function realDetection(x: number, footX = x, frame = 0) {
  const j = frame * 0.013;
  x += j; footX += j;
  return {
    bbox: { x1: x - 12, x2: x + 12, y1: 200, y2: 300 }, footPoint: { x: footX, y: 294 }, score: 0.99, hist: null, valid: null,
    keypoints: [
      { name: "left_ankle", x: footX - 3, y: 303, score: 0.9 },
      { name: "right_ankle", x: footX + 3, y: 301, score: 0.9 },
    ],
  };
}
function realDetectionRun(frameCount: number, labelOf: (pos: number) => Array<{ det: number; dancer: number }>, detectionsAt: (pos: number) => ReturnType<typeof realDetection>[]) {
  const detection = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: FPS, durationSeconds: frameCount / FPS,
    imageSize: { width: W, height: HGT },
    frames: Array.from({ length: frameCount }, (_, i) => ({ timestamp: i / FPS, detections: detectionsAt(i) })),
  } as unknown as VideoDetectionResult;
  const labels = detection.frames.flatMap((_f, pos) => labelOf(pos).map(({ det, dancer }) => ({ pos, det, dancer, source: "appearance" }))) as IdentityLabel[];
  const borrowed = new Set<NativePosePerson>();
  const frames = buildIdentityPoseFrames(detection, labels, 2, FPS, [], borrowed);
  return { frames, borrowed };
}

test("R1 返工：真实管线里人的脚点是 groundPointOf(候选)，与候选原始脚点不同——本人实框仍认作本人，两人都出实名", () => {
  const { frames, borrowed } = realDetectionRun(21, () => [{ det: 0, dancer: 1 }, { det: 1, dancer: 2 }],
    () => [realDetection(100), realDetection(240)]);
  assert.equal(borrowed.size, 0, "夹具：没有借框");
  const p = frames[0].persons.find((q) => q.targetDancerId === 1)!;
  const c = frames[0].detectionCandidates!.find((q) => q.bbox.x1 === p.bbox.x1)!;
  assert.notDeepEqual(p.footPoint, c.footPoint, "夹具：人的脚点与候选原始脚点不同（同真实管线）");
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  for (const [tag, target] of [["装配后", run], ["重开后", reopen(run)!.autoAnalysis!]] as const) {
    const marks = marksOf(target);
    assert.ok(marks.length >= 1, `${tag}：两人相对站位稳定 2 秒，应有标记`);
    assert.deepEqual(namedIds(marks[0]), [1, 2], `${tag}：本人实框都认作本人`);
  }
});

test("R1 返工：真实管线组帧下借框仍被排除（借来的框与本帧未绑定候选同 bbox，但踝点 / 脚点来自邻帧）", () => {
  // 2 号只在奇数帧和末帧有编号；偶数帧上游从邻帧借框。本帧那个没绑号的候选与借来的框同 bbox，踝点 x 不同（0 秒 240，其余 246）。
  const { frames, borrowed } = realDetectionRun(21,
    (pos) => [{ det: 0, dancer: 1 }, ...(pos % 2 === 1 || pos === 20 ? [{ det: 1, dancer: 2 }] : [])],
    (pos) => [realDetection(100), realDetection(240, pos === 0 ? 240 : 246)]);
  assert.ok(borrowed.size > 0, "夹具：上游应生成借框");
  const borrowedAt = (t: number, id: number) => {
    const f = frames.find((q) => Math.abs(q.timestamp - t) < 1e-6);
    const p = f?.persons.find((q) => q.targetDancerId === id);
    return !p || borrowed.has(p);
  };
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  for (const [tag, target] of [["装配后", run], ["重开后", reopen(run)!.autoAnalysis!]] as const) {
    const marks = marksOf(target);
    assert.ok(marks.length >= 1, `${tag}：应有标记`);
    for (const m of marks) {
      assert.ok(namedIds(m).includes(1), `${tag}：1 号每帧都是本人实框，应实名`);
      for (const id of namedIds(m)) assert.ok(!borrowedAt(m.representativeTime, id), `${tag}：标记 ${m.hintId} 的 ${id} 号在代表帧是借框`);
    }
    const { card } = promote(target);
    for (const d of card.dancers.filter((q) => !q.unidentified && q.id > 0)) {
      assert.ok(!borrowedAt(card.videoTime, d.id), `${tag}：卡上 ${d.id} 号在代表帧是借框`);
    }
  }
});

/* ════════════ D10t：审查 review-d10s-1 必须改 1–4 ════════════ */

test("D10t-1（R1）：静止的人框与脚点每帧都一样、借框占多数时，界面现算（不传借框集合）也不能把代表帧的借框显示成实名", () => {
  // 2 号候选每帧框和脚点都相同，只在每三帧中的一帧和末帧绑定；21 帧里 13 帧是上游借框。
  const detection = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: FPS, durationSeconds: 2.1,
    imageSize: { width: W, height: HGT },
    frames: Array.from({ length: 21 }, (_, i) => ({
      timestamp: i / FPS,
      detections: [person(1, 100, 300), person(2, 240, 300)]
        .map((p) => ({ bbox: p.bbox, footPoint: p.footPoint, score: p.confidence, hist: null, valid: null })),
    })),
  } as unknown as VideoDetectionResult;
  const labels = detection.frames.flatMap((_f, pos) => [
    { pos, det: 0, dancer: 1, source: "appearance" },
    ...(pos % 3 === 1 || pos === 20 ? [{ pos, det: 1, dancer: 2, source: "appearance" }] : []),
  ]) as IdentityLabel[];
  const borrowed = new Set<NativePosePerson>();
  const frames = buildIdentityPoseFrames(detection, labels, 2, FPS, [], borrowed);
  assert.ok(borrowed.size >= 13, `夹具：上游应生成借框（${borrowed.size}）`);
  const borrowedAt = (t: number, id: number) => {
    const f = frames.find((q) => Math.abs(q.timestamp - t) < 1e-6);
    const p = f?.persons.find((q) => q.targetDancerId === id);
    return !p || borrowed.has(p);
  };
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  for (const [tag, target] of [["装配后", run], ["重开后（界面）", reopen(run)!.autoAnalysis!]] as const) {
    const marks = marksOf(target);
    assert.ok(marks.length >= 1, `${tag}：应有标记`);
    for (const m of marks) for (const id of namedIds(m)) {
      assert.ok(!borrowedAt(m.representativeTime, id), `${tag}：标记 ${m.hintId} 的 ${id} 号在代表帧 ${m.representativeTime} 秒是借框`);
    }
    const { card } = promote(target);
    for (const d of card.dancers.filter((q) => !q.unidentified && q.id > 0)) {
      assert.ok(!borrowedAt(card.videoTime, d.id), `${tag}：卡上 ${d.id} 号（置信 ${d.identityConfidence}）在代表帧是借框`);
    }
  }
});

/** 卡面上从左到右的编号（匿名位记 0）。 */
const leftToRight = (dancers: Array<{ id: number; x: number; unidentified?: boolean }>) =>
  [...dancers].sort((a, b) => a.x - b.x).map((d) => (d.unidentified ? 0 : d.id));
/** 这一刻逐帧编号从左到右。 */
const framesLeftToRight = (r: Run, t: number) => {
  const f = r.frames.find((q) => Math.abs(q.timestamp - t) < 1e-6)!;
  return [...f.persons].sort((a, b) => a.footPoint.x - b.footPoint.x).map((p) => p.targetDancerId);
};

test("D10t-2（R2）：没手改过的升卡，在区间对调后按新编号刷新成员（卡、分析卡、分析段都跟着换），原测量时间不变、提示复核", () => {
  for (const [start, end] of [[0, 0.5], [0, 2]]) {
    const { run, card, segment } = promote(bareRun(pan(3)));
    const accepted = { ...run, formations: run.formations.map(confirmedFormation) } as Run;
    const out = swapKeepingEdits(accepted, null, current(accepted), start, 1, 2, undefined, { endTime: end })!;
    const tag = `${start}–${end}`;
    const want = framesLeftToRight(out.analysis, card.videoTime);
    assert.deepEqual(want, [2, 1], `${tag} 夹具：新逐帧编号左到右是 2、1`);
    const shown = out.formations.find((f) => f.formationId === card.formationId)!;
    assert.deepEqual(leftToRight(shown.dancers), want, `${tag} 作品卡`);
    assert.deepEqual(leftToRight(out.analysis.formations.find((f) => f.formationId === card.formationId)!.dancers), want, `${tag} 分析卡`);
    const seg = out.analysis.segments.find((s) => s.linkedFormationId === card.formationId)!;
    assert.deepEqual(leftToRight(seg.dancers), want, `${tag} 分析段`);
    assert.deepEqual([seg.startTime, seg.endTime, seg.representativeTime, shown.videoTime], [segment.startTime, segment.endTime, segment.representativeTime, card.videoTime]);
    assert.equal(shown.needsReview, true, `${tag} 提示复核`);
    assert.ok(shown.reviewReasons?.some((r) => r.kind === "renumbered"), `${tag} 说明编号改过`);
    assert.ok(!shown.confirmed, `${tag} 原来的确认不再算`);
  }
});

test("D10t-2（R2）：补点名重装配后，没手改过的升卡按新编号刷新成员；手摆过的照旧保留站位", () => {
  const { run, card } = promote(bareRun(pan(3)));
  const swapped = pan(3).map((f) => frame(f.timestamp, f.persons.map((p) => ({ ...p, targetDancerId: 3 - p.targetDancerId!, trackId: String(3 - p.targetDancerId!) }))));
  const rebuilt = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: swapped, expectedPeople: 2, targetPoints: [], identity: run.identity });
  const m = mergeRebuiltKeepingEdits(run, rebuilt, current(run), 0, { countChangedConfirmed: true });
  const shown = m.formations.find((f) => f.formationId === card.formationId)!;
  assert.deepEqual(leftToRight(shown.dancers), framesLeftToRight(m.analysis, card.videoTime));
  assert.deepEqual(leftToRight(shown.dancers), [2, 1]);
  assert.equal(shown.needsReview, true);
  // 手摆过的升卡：站位是人定的，不刷新。
  const hand = run.formations.map((f) => f.formationId === card.formationId
    ? { ...f, isManuallyEdited: true, positionEdited: true, dancers: f.dancers.map((d, i) => (i ? d : { ...d, x: 11 })) } as Formation : f);
  const kept = mergeRebuiltKeepingEdits(run, rebuilt, { formations: hand, transitions: run.formationTransitions }, 0, { countChangedConfirmed: true });
  assert.equal(kept.formations.find((f) => f.formationId === card.formationId)!.dancers[0].x, 11);
});

test("D10t-3（R3）：跨卡补回实名时取代卡上的匿名位，三人还是三人", () => {
  const { run } = promote(gapRun(partlyNamed), (m) => m.startTime < 5.5 && m.endTime > 3.5);
  const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
  const timeline = buildFormationTimeline(run.formations, run.segments);
  for (const t of ROUTE_TIMES) {
    const shown = stageAtTime(timeline, t, routes).dancers;
    assert.equal(shown.length, run.expectedPeople, `${t} 秒显示 ${JSON.stringify(shown.map((d) => d.id))}`);
    assert.ok(shown.some((d) => d.id === 3), `${t} 秒有 3 号`);
  }
});

test("D10t-4（R3）：镜像跟看照样有跨卡补回的实名，位置左右翻转", () => {
  const { run } = promote(gapRun(partlyNamed), (m) => m.startTime < 5.5 && m.endTime > 3.5);
  const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
  const timeline = buildFormationTimeline(run.formations, run.segments);
  const table = mirrorTimeline(timeline, true), paths = mirrorTrajectories(routes, true);
  for (const t of ROUTE_TIMES) {
    const plain = stageAtTime(timeline, t, routes).dancers, flipped = stageAtTime(table, t, paths).dancers;
    assert.deepEqual(flipped.map((d) => d.id).sort(), plain.map((d) => d.id).sort(), `${t} 秒镜像后人一样`);
    const a = plain.find((d) => d.id === 3)!, b = flipped.find((d) => d.id === 3)!;
    assert.ok(a && b, `${t} 秒两边都有 3 号`);
    assert.ok(Math.abs(b.x - (100 - a.x)) < 1e-6 && Math.abs(b.y - a.y) < 1e-6, `${t} 秒 3 号只翻 x`);
  }
});

/* ════════════ D10u：第 2 轮审查 review-d10s-2（M1、M2、S1） ════════════ */

test("D10u-S1：四种输入（静止 / 逐帧抖动 × 全帧本人 / 2 号偶数帧借框），界面不传借框集合时的实名与带集合时一致，借框从不实名", () => {
  for (const jitter of [false, true]) for (const mixed of [false, true]) {
    const tag = `${jitter ? "抖动" : "静止"}·${mixed ? "2 号有借框" : "全帧本人"}`;
    const { frames, borrowed } = realDetectionRun(21,
      (pos) => [{ det: 0, dancer: 1 }, ...(!mixed || pos % 2 || pos === 20 ? [{ det: 1, dancer: 2 }] : [])],
      (pos) => [realDetection(100, 100, jitter ? pos : 0), realDetection(240, mixed && pos ? 246 : 240, jitter ? pos : 0)]);
    assert.equal(borrowed.size > 0, mixed, `${tag} 夹具`);
    const borrowedAt = (t: number, id: number) => {
      const f = frames.find((q) => Math.abs(q.timestamp - t) < 1e-6);
      const p = f?.persons.find((q) => q.targetDancerId === id);
      return !p || borrowed.has(p);
    };
    const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
      minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
    const ui = marksOf(run);
    assert.ok(ui.length >= 1, `${tag} 有标记`);
    assert.ok(namedIds(ui[0]).includes(1), `${tag} 1 号每帧本人，应实名`);
    if (!mixed) assert.deepEqual(namedIds(ui[0]), [1, 2], `${tag} 两人都是本人，都实名`);
    for (const m of ui) for (const id of namedIds(m)) assert.ok(!borrowedAt(m.representativeTime, id), `${tag} ${id} 号在代表帧是借框`);
    // 存档再读回（界面重开）也一样。
    const back = reopen(run)!.autoAnalysis!;
    assert.deepEqual(namedIds(marksOf(back)[0]), namedIds(ui[0]), `${tag} 重开后一致`);
  }
});

test("D10u-S2：检测 30 Hz、按 10 Hz 取样，取到的 2 号全是借框时，界面现算也不实名", () => {
  const detection = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 30, durationSeconds: 2.1,
    imageSize: { width: W, height: HGT },
    frames: Array.from({ length: 63 }, (_, i) => ({ timestamp: i / 30, detections: [realDetection(100, 100, i), realDetection(240, 240, Math.floor(i / 3))] })),
  } as unknown as VideoDetectionResult;
  const labels = detection.frames.flatMap((_f, pos) => [{ pos, det: 0, dancer: 1, source: "appearance" },
    ...(pos % 3 === 1 ? [{ pos, det: 1, dancer: 2, source: "appearance" }] : [])]) as IdentityLabel[];
  const borrowed = new Set<NativePosePerson>();
  const frames = buildIdentityPoseFrames(detection, labels, 2, FPS, [], borrowed);
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  for (const [tag, target] of [["装配后", run], ["重开后", reopen(run)!.autoAnalysis!]] as const) {
    for (const m of marksOf(target)) assert.ok(!namedIds(m).includes(2), `${tag}：2 号全是借框`);
  }
  // 2 号没有一帧是本帧实框，可能整段凑不够两个可比的人而不出标记；出了标记，升出的卡上也不能有实名 2 号。
  if (marksOf(run).length) {
    const { card } = promote(run);
    assert.ok(!card.dancers.some((d) => d.id === 2 && !d.unidentified), "升卡也不实名 2 号");
  }
});

test("D10u-M1：补点名一侧缺证据（原 2 号没有可对上的实名框）时不写出同号；整张卡退回待核", () => {
  const { run, card } = promote(bareRun(pan(3)));
  const newFrames = pan(3).map((f) => frame(f.timestamp, [{ ...f.persons[0], targetDancerId: 2, trackId: "dancer-2" }], f.persons));
  const rebuilt = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: newFrames, expectedPeople: 2, targetPoints: [], identity: run.identity });
  const o = mergeRebuiltKeepingEdits(run, rebuilt, current(run), 0, { countChangedConfirmed: true });
  const ids = (list: Array<{ id: number; unidentified?: boolean }>) => list.filter((d) => !d.unidentified).map((d) => d.id);
  const shown = o.formations.find((f) => f.formationId === card.formationId)!;
  assert.equal(new Set(ids(shown.dancers)).size, ids(shown.dancers).length, `作品卡没有同号：${ids(shown.dancers)}`);
  assert.equal(shown.needsReview, true, "退回待核");
  const seg = o.analysis.segments.find((s) => s.linkedFormationId === card.formationId)!;
  assert.equal(new Set(ids(seg.dancers)).size, ids(seg.dancers).length, `分析段没有同号：${ids(seg.dancers)}`);
  const back = reopen({ ...o.analysis, formations: o.formations, formationTransitions: o.transitions } as Run)!;
  const again = back.formations.find((f) => f.formationId === card.formationId)!;
  assert.equal(new Set(ids(again.dancers)).size, ids(again.dancers).length, "重开也没有同号");
});

test("D10u-M1：三人版（排除法补号后重建只剩 2 号），同样不写出同号", () => {
  const { run, card } = promote(bareRun(pan(3, 3), 3));
  const frames = fillUnlabelledByElimination(pan(3, 3).map((f) => frame(f.timestamp, [{ ...f.persons[0], targetDancerId: 2, trackId: "dancer-2" }], f.persons)), 3, 10);
  const rebuilt = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 3, targetPoints: [], identity: run.identity });
  const o = mergeRebuiltKeepingEdits(run, rebuilt, current(run), 0, { countChangedConfirmed: true });
  const ids = (list: Array<{ id: number; unidentified?: boolean }>) => list.filter((d) => !d.unidentified).map((d) => d.id);
  for (const list of [o.formations.find((f) => f.formationId === card.formationId)!.dancers,
    o.analysis.segments.find((s) => s.linkedFormationId === card.formationId)!.dancers]) {
    assert.equal(new Set(ids(list)).size, ids(list).length, `没有同号：${ids(list)}`);
  }
});

test("D10u-M2：补回完全缺测的 3 号时，不抹掉属于 4 号（确有观测、只是没认准）的匿名位", () => {
  const a = gapRun({ ...travelling4, unsure: (id, t) => id === 4 && t > 3.75 && t <= 5.5 });
  for (const f of a.frames) if (f.timestamp > 3.2 && f.timestamp < 5.8) {
    f.persons.splice(2, 1); f.detectionCandidates!.splice(2, 1); f.detectionCount = f.rawDetectionCount = 3;
  }
  for (const f of a.frames) if (f.timestamp <= 2.5 || f.timestamp >= 6.5) {
    f.persons.pop(); f.detectionCandidates!.pop(); f.detectionCount = f.rawDetectionCount = 3;
  }
  for (const f of [...a.formations, ...a.segments] as Array<{ dancers: Formation["dancers"]; rawDancers?: Formation["dancers"] }>) {
    f.dancers = f.dancers.filter((d) => d.id !== 4);
    if (f.rawDancers) f.rawDancers = f.dancers;
  }
  const { run, card } = promote(a);
  assert.ok(card.dancers.some((d) => d.unidentified), "夹具：卡上有 4 号的匿名位");
  assert.ok(!card.dancers.some((d) => d.id === 3), "夹具：卡上没有 3 号");
  const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
  const shown = stageAtTime(buildFormationTimeline(run.formations, run.segments), 4.5, routes).dancers;
  assert.ok(shown.some((d) => d.id === 3), `补回 3 号：${JSON.stringify(shown.map((d) => d.id))}`);
  assert.ok(shown.some((d) => d.unidentified), `4 号的匿名位还在：${JSON.stringify(shown.map((d) => d.id))}`);
  assert.equal(shown.length, 4);
});

/* ════════════ D10v：第 3 轮审查 review-d10s-3 剩余 2 条必须改 ════════════ */

test("D10v-1：缺号者仅短暂出现（1 帧、代表帧单帧、或虽过半但不在代表帧附近）未贡献匿名位时，桥接补回不顶掉别人的匿名位", () => {
  const cases: Array<{ name: string; keep: (t: number) => boolean }> = [
    { name: "仅 5.2 秒一帧", keep: (t) => Math.abs(t - 5.2) < 1e-6 },
    { name: "仅代表帧 3.5 秒一帧", keep: (t) => Math.abs(t - 3.5) < 1e-6 },
    { name: "过半帧（4.4–5.5 秒共 12 帧）但全在代表帧窗口外", keep: (t) => t >= 4.4 - 1e-6 },
  ];
  for (const { name, keep } of cases) {
    const a = gapRun({ ...travelling4, unsure: (id, t) => id === 4 && t > 3.75 && t <= 5.5 });
    for (const f of a.frames) if (f.timestamp > 3.2 && f.timestamp < 5.8 && !keep(f.timestamp)) {
      f.persons.splice(2, 1); f.detectionCandidates!.splice(2, 1); f.detectionCount = f.rawDetectionCount = 3;
    }
    for (const f of a.frames) if (f.timestamp <= 2.5 || f.timestamp >= 6.5) {
      f.persons.pop(); f.detectionCandidates!.pop(); f.detectionCount = f.rawDetectionCount = 3;
    }
    for (const f of [...a.formations, ...a.segments] as Array<{ dancers: Formation["dancers"]; rawDancers?: Formation["dancers"] }>) {
      f.dancers = f.dancers.filter((d) => d.id !== 4);
      if (f.rawDancers) f.rawDancers = f.dancers;
    }
    const { run, card, segment } = promote(a);
    assert.ok(card.dancers.some((d) => d.unidentified), `${name} 夹具：卡上有 4 号的匿名位`);
    assert.ok(!card.dancers.some((d) => d.id === 3), `${name} 夹具：卡上没有 3 号（rep=${segment.representativeTime}）`);
    const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
    const shown = stageAtTime(buildFormationTimeline(run.formations, run.segments), 4.5, routes).dancers;
    assert.ok(shown.some((d) => d.id === 3 && !d.unidentified), `${name} 补回 3 号：${JSON.stringify(shown.map((d) => d.id))}`);
    assert.ok(shown.some((d) => d.unidentified), `${name} 4 号匿名位仍在：${JSON.stringify(shown.map((d) => d.id))}`);
    assert.equal(shown.length, 4, `${name} 保持 4 人：${JSON.stringify(shown.map((d) => d.id))}`);
  }
});

test("D10v-1：连续两张缺号 shape 卡逐卡核对——首卡 3 号稳定出现取代其匿名位（不超员），次卡 3 号仅闪现保留 4 号匿名位（不少员）", () => {
  const frames: Frame[] = [];
  for (let k = 0; k < 150; k += 1) {
    const t = Math.round(k * 10) / 100;
    let layout: Layout;
    if (t <= 2.5) layout = ROW4;
    else if (t < 3.5) layout = lerp(ROW4, shifted(BOXED4, -150), (t - 2.5) / 1);
    else if (t <= 5.5) layout = shifted(BOXED4, -150 + 300 * ((t - 3.5) / 2));
    else if (t < 7.5) layout = lerp(shifted(BOXED4, 150), shifted(DIAG4, -150), (t - 5.5) / 2);
    else if (t <= 9.5) layout = shifted(DIAG4, -150 + 300 * ((t - 7.5) / 2));
    else if (t < 11.5) layout = lerp(shifted(DIAG4, 150), ROW4, (t - 9.5) / 2);
    else layout = ROW4;
    const f = frameB(t, layout, (id) => (id === 3 && t > 3.75 && t <= 5.5) || (id === 4 && t > 7.75 && t <= 9.5));
    // 卡 A/B 与首卡时段仅 1、2、3；次卡时段 3 仅在 9.2 秒闪现 1 帧，4 在场但弱身份。
    if (t <= 6.2 || t >= 11.0) {
      f.persons.splice(3, 1); f.detectionCandidates!.splice(3, 1); f.detectionCount = f.rawDetectionCount = 3;
    } else if (t > 7.2 && t < 9.8 && Math.abs(t - 9.2) > 1e-6) {
      f.persons.splice(2, 1); f.detectionCandidates!.splice(2, 1); f.detectionCount = f.rawDetectionCount = 3;
    }
    frames.push(f);
  }
  const makeCard = (id: string, start: number, end: number, rep: number, layout: Layout, n: number): [Formation, AutoFormationSegment] => {
    const dancers = layout.slice(0, 3).map((p, i) => ({ id: i + 1, name: String(i + 1), x: p.x / WB * 100, y: p.y / HB * 100,
      trackId: `dancer-${i + 1}`, trackingState: "tracked" as const, identityConfidence: 1 }));
    return [
      { formationId: id, videoTime: rep, name: `队形 ${n}`, dancers, rawDancers: dancers,
        isAIGenerated: true, isManuallyEdited: false, needsReview: false } as Formation,
      { segmentId: `segment-${id}`, linkedFormationId: id, startTime: start, endTime: end, representativeTime: rep,
        confidence: 0.9, lowConfidence: false, needsReview: false, expectedPeople: 4, detectedPeople: 3,
        sourceFrameTimestamps: frames.filter((f) => f.timestamp >= start && f.timestamp <= end).map((f) => f.timestamp),
        dancers, holdSource: "core" } as AutoFormationSegment,
    ];
  };
  const [fa, sa] = makeCard("auto-a", 0, 2.5, 1.2, ROW4, 1);
  const [fb, sb] = makeCard("auto-b", 11.5, 14.9, 13.2, ROW4, 2);
  const base = {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: FPS, expectedPeople: 4,
    processedAt: "2026-12-31T00:00:00.000Z", applicationStatus: "preview", targetPoints: [],
    identity: { tracking: "auto" }, frames, segments: [sa, sb], formations: [fa, fb],
    formationTransitions: buildFormationTransitions([sa, sb]),
  } as unknown as Run;
  const p1 = promote(base, (m) => m.startTime < 5.5 && m.endTime > 3.5);
  const p2 = promote(p1.run, (m) => m.startTime < 9.5 && m.endTime > 7.5);
  assert.ok(p1.card.dancers.some((d) => d.unidentified) && !p1.card.dancers.some((d) => d.id === 3), "首卡 3 号为匿名位");
  assert.ok(p2.card.dancers.some((d) => d.unidentified) && !p2.card.dancers.some((d) => d.id === 3), "次卡 4 号为匿名位、缺 3 号");
  const routes = buildTrajectories(p2.run, p2.run.formations, null, { followVideo: true });
  const timeline = buildFormationTimeline(p2.run.formations, p2.run.segments);
  const at1 = stageAtTime(timeline, 4.5, routes).dancers;
  assert.equal(at1.length, 3, `首卡取代 3 号自身匿名位不超员：${JSON.stringify(at1.map((d) => d.id))}`);
  assert.ok(at1.some((d) => d.id === 3 && !d.unidentified) && !at1.some((d) => d.unidentified));
  const at2 = stageAtTime(timeline, 8.5, routes).dancers;
  assert.equal(at2.length, 4, `次卡补回 3 号并保留 4 号匿名位：${JSON.stringify(at2.map((d) => d.id))}`);
  assert.ok(at2.some((d) => d.id === 3 && !d.unidentified) && at2.some((d) => d.unidentified));
});

test("D10v-2：外部导入损坏的 frame.borrowedBoxes（含 null、零框、倒置框、非法值、非数组）按未知来源保守处理，借框绝不升为实名；正常记录与清洗照旧", () => {
  const { frames, borrowed } = realDetectionRun(21,
    (pos) => [{ det: 0, dancer: 1 }, ...(pos % 3 === 1 || pos === 20 ? [{ det: 1, dancer: 2 }] : [])],
    () => [realDetection(100), realDetection(240)]);
  assert.equal(borrowed.size, 13, "夹具：2 号 13 帧借框");
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const stateOf = (a: Run) => ({
    choreography: { title: "外导测试", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [], formations: a.formations },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: { ...a, applicationStatus: "applied" }, analysisPreview: null, reviewSource: "current", formationTransitions: a.formationTransitions,
  }) as never;
  const share = exportProjectJSON(stateOf(run), editor);

  // 正常路径：外部导入保留有效 person.boxSource，1 号实名、2 号借框不实名；旧 borrowedBoxes 与多余自由文本在导入时剥离。
  const cleanImport = importProjectJSON(share, "external");
  assert.ok(cleanImport && typeof cleanImport === "object" && cleanImport.autoAnalysis);
  const cleanRun = cleanImport.autoAnalysis!;
  assert.equal(cleanRun.frames[0].persons.find((p) => p.targetDancerId === 1)?.boxSource, "own", "正常导入保留 1 号 boxSource=own");
  assert.equal(cleanRun.frames[0].persons.find((p) => p.targetDancerId === 2)?.boxSource, "borrowed", "正常导入保留 2 号 boxSource=borrowed");
  assert.deepEqual(marksOf(cleanRun).map(namedIds), [[1]], "正常导入：仅 1 号实名，2 号借框不实名");
  const extraField = JSON.parse(share);
  for (const f of extraField.autoAnalysis.frames) {
    f.borrowedBoxes = [{ ...f.persons[1].bbox, secret: "SENTINEL_PRIVATE" }];
    f.persons[1].secret = "SENTINEL_PRIVATE";
  }
  const stripped = importProjectJSON(JSON.stringify(extraField), "external");
  assert.ok(stripped && typeof stripped === "object" && stripped.autoAnalysis);
  assert.ok(!exportProjectJSON(stateOf(stripped.autoAnalysis!), editor).includes("SENTINEL_PRIVATE"), "多余文本已清除");
  assert.deepEqual(marksOf(stripped.autoAnalysis!).map(namedIds), [[1]], "清除旧字段和多余文本后仍正确排除借框");

  // 损坏路径：旧 borrowedBoxes 各类坏值导入时直接丢弃（不论是否缺少 boxSource），借框绝不升为实名，也不泄露自由文本。
  const sampleValid = JSON.parse(share).autoAnalysis.frames[0].persons[1].bbox;
  const badVariants: Array<[string, unknown]> = [
    ["含 null", [null]],
    ["合法框混 null", [{ ...sampleValid, secret: "SENTINEL_PRIVATE" }, null]],
    ["零面积框", [{ x1: 0, y1: 0, x2: 0, y2: 0 }]],
    ["倒置框", [{ x1: 252, y1: 200, x2: 228, y2: 300 }]],
    ["字符串坐标", [{ x1: "228", y1: 200, x2: 252, y2: 300 }]],
    ["非数组", "bad"],
  ];
  for (const [label, badValue] of badVariants) {
    for (const dropSource of [false, true]) {
      const broken = JSON.parse(share);
      for (const f of broken.autoAnalysis.frames) {
        if (dropSource) for (const p of f.persons) delete p.boxSource;
        f.borrowedBoxes = badValue;
      }
      const imported = importProjectJSON(JSON.stringify(broken), "external");
      assert.ok(imported && typeof imported === "object" && imported.autoAnalysis, `${label} 可导入`);
      const badRun = imported.autoAnalysis!;
      assert.equal((badRun.frames[0] as { borrowedBoxes?: unknown }).borrowedBoxes, undefined, `${label} 丢弃旧 borrowedBoxes`);
      assert.ok(!exportProjectJSON(stateOf(badRun), editor).includes("SENTINEL_PRIVATE"), `${label} 不泄露自由文本`);
      for (const m of marksOf(badRun)) assert.ok(!namedIds(m).includes(2), `${label} 标记不能把 2 号借框升为实名`);
      if (marksOf(badRun).length) {
        const { card } = promote(badRun);
        assert.ok(!card.dancers.some((d) => d.id === 2 && !d.unidentified), `${label} 升卡不能把 2 号借框升为实名`);
      }
    }
  }

  // 直接传入未经归一化清洗的坏帧（非法 boxSource）也兜底不把借框升为实名。
  const directBad = JSON.parse(JSON.stringify(run)) as Run;
  for (const f of directBad.frames) {
    const p2 = f.persons.find((p) => p.targetDancerId === 2);
    if (p2 && p2.boxSource === "borrowed") (p2 as { boxSource?: unknown }).boxSource = "invalid";
  }
  for (const m of marksOf(directBad)) assert.ok(!namedIds(m).includes(2), "未清洗坏帧直接算标记也不把 2 号借框升为实名");
});

/* ════════════ D10x：来源随数据走（person.boxSource + FormationDancer.fromDancerId） ════════════ */

test("D10x-1（D10v 复验 1）：稳定弱框加 lost 或缺 targetDancerId 时，匿名位记录来源并被跨卡桥接精确顶掉，三人不画成四人", () => {
  for (const mode of ["lost", "unbound"] as const) {
    const a = gapRun(partlyNamed);
    for (const f of a.frames) {
      if (f.timestamp > 3.75 && f.timestamp <= 5.5) {
        const p = f.persons[2];
        if (mode === "lost") p.trackingState = "lost";
        if (mode === "unbound") delete p.targetDancerId;
      }
    }
    for (const [label, source] of [[mode, a], [`${mode}-重开前升卡再重开`, a], [`${mode}-先重开再升卡`, reopen(a)!.autoAnalysis!]] as const) {
      const { run: promoted, card } = promote(source, (m) => m.startTime < 5.5 && m.endTime > 3.5);
      const anon = card.dancers.filter((d) => d.unidentified);
      assert.equal(anon.length, 1, `${label}：卡上应有 1 个匿名位`);
      assert.equal((anon[0] as { fromDancerId?: number }).fromDancerId, 3, `${label}：匿名位记录来源 fromDancerId=3`);
      const checkRun = label.includes("再重开") ? reopen(promoted)!.autoAnalysis! : promoted;
      const checkAnon = checkRun.formations.find((f) => f.formationId === card.formationId)!.dancers.filter((d) => d.unidentified);
      assert.equal((checkAnon[0] as { fromDancerId?: number }).fromDancerId, 3, `${label}：存档往返保留 fromDancerId=3`);
      const routes = buildTrajectories(checkRun, checkRun.formations, null, { followVideo: true });
      const timeline = buildFormationTimeline(checkRun.formations, checkRun.segments);
      for (const t of [4.5, 5.7, 6]) {
        const shown = stageAtTime(timeline, t, routes).dancers;
        assert.equal(shown.length, 3, `${label} ${t} 秒保持 3 人不画成 4 人：${JSON.stringify(shown.map((d) => d.id))}`);
        assert.ok(shown.some((d) => d.id === 3 && !d.unidentified), `${label} ${t} 秒补回实名 3 号`);
        assert.ok(!shown.some((d) => d.unidentified), `${label} ${t} 秒不残留 3 号自身匿名位`);
      }
    }
  }
});

test("D10x-2（D10v 复验 2）：30 Hz 降采样外部档在合法 borrowedBoxes 后追加 null 或损坏 person.boxSource 时，借框绝不升为实名，且同帧实框不受连累", () => {
  const detection = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 30, durationSeconds: 2.1,
    imageSize: { width: W, height: HGT },
    frames: Array.from({ length: 63 }, (_, i) => ({
      timestamp: i / 30,
      detections: [realDetection(100, 100, i), realDetection(240, 240, Math.floor(i / 3))],
    })),
  } as unknown as VideoDetectionResult;
  const labels = detection.frames.flatMap((_f, pos) => [
    { pos, det: 0, dancer: 1, source: "appearance" },
    ...(pos % 3 === 1 ? [{ pos, det: 1, dancer: 2, source: "appearance" }] : []),
  ]) as IdentityLabel[];
  const borrowed = new Set<NativePosePerson>();
  const frames = buildIdentityPoseFrames(detection, labels, 2, FPS, [], borrowed);
  assert.equal(borrowed.size, 21, "夹具：采到的 21 帧 2 号全是借框");
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const stateOf = (a: Run) => ({
    choreography: { title: "30Hz外导", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [], formations: a.formations },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: { ...a, applicationStatus: "applied" }, analysisPreview: null, reviewSource: "current", formationTransitions: a.formationTransitions,
  }) as never;
  const share = exportProjectJSON(stateOf(run), editor);

  // 场景 A：合法 borrowedBoxes 末尾追加 null（D10v 复验触发输入），同时验证旧档缺 boxSource 时也不误升实名。
  for (const stripBoxSource of [false, true]) {
    const data = JSON.parse(share);
    for (const f of data.autoAnalysis.frames) {
      const p2 = f.persons.find((p: NativePosePerson) => p.targetDancerId === 2);
      if (stripBoxSource) for (const p of f.persons) delete p.boxSource;
      f.borrowedBoxes = [{ ...p2.bbox, secret: "SENTINEL_PRIVATE" }, null];
    }
    const imported = importProjectJSON(JSON.stringify(data), "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis, `stripBoxSource=${stripBoxSource} 可导入`);
    const loaded = imported.autoAnalysis!;
    assert.ok(!exportProjectJSON(stateOf(loaded!), editor).includes("SENTINEL_PRIVATE"), "不泄露旧字段中的自由文本");
    for (const m of marksOf(loaded!)) assert.ok(!namedIds(m).includes(2), `stripBoxSource=${stripBoxSource} 标记绝不把 2 号借框升为实名`);
    if (marksOf(loaded!).length) {
      const { card } = promote(loaded!);
      assert.ok(!card.dancers.some((d) => d.id === 2 && !d.unidentified), `stripBoxSource=${stripBoxSource} 升卡绝不把 2 号借框升为实名`);
    }
  }

  // 场景 B：损坏 2 号的 person.boxSource，1 号同帧仍为 own 不受影响；在静止 21 帧上仅损坏借框帧时 1 号照旧实名、2 号绝不实名，全帧损坏时同样绝不实名 2 号。
  const staticRun = (() => {
    const s = realDetectionRun(21,
      (pos) => [{ det: 0, dancer: 1 }, ...(pos % 3 === 1 || pos === 20 ? [{ det: 1, dancer: 2 }] : [])],
      () => [realDetection(100), realDetection(240)]);
    return assembleFormationRunFromFrames({ ...ASSEMBLE, frames: s.frames, expectedPeople: 2, targetPoints: [], borrowed: s.borrowed,
      minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  })();
  const staticShare = exportProjectJSON(stateOf(staticRun), editor);
  for (const bad of [null, "", "unknown", 123, { bad: true }, ["own"]]) {
    for (const allFrames of [false, true]) {
      const data = JSON.parse(staticShare);
      for (const f of data.autoAnalysis.frames) {
        const p2 = f.persons.find((p: NativePosePerson) => p.targetDancerId === 2);
        if (p2 && (allFrames || p2.boxSource === "borrowed")) p2.boxSource = bad;
      }
      const imported = importProjectJSON(JSON.stringify(data), "external");
      assert.ok(imported && typeof imported === "object" && imported.autoAnalysis, `非法值 ${JSON.stringify(bad)} 可导入`);
      const loaded = imported.autoAnalysis!;
      assert.equal((loaded.frames[0].persons.find((p) => p.targetDancerId === 1) as { boxSource?: unknown }).boxSource, "own", "同帧 1 号来源不受连累");
      assert.equal((loaded.frames[0].persons.find((p) => p.targetDancerId === 2) as { boxSource?: unknown }).boxSource, undefined, `非法值 ${JSON.stringify(bad)} 丢弃为缺失`);
      if (!allFrames) {
        assert.deepEqual(marksOf(loaded).map(namedIds), [[1]], `损坏借框帧 2 号 boxSource=${JSON.stringify(bad)} 时仅 1 号实名`);
      } else {
        for (const m of marksOf(loaded)) assert.ok(!namedIds(m).includes(2), `全帧损坏 2 号 boxSource=${JSON.stringify(bad)} 时绝不实名 2 号`);
      }
    }
  }
});

test("D10x-3：旧卡匿名位无 fromDancerId 且满员时保守不猜不追加（保持 3 人和问号）；对调同步更新 fromDancerId，半侧冲突退回待核", () => {
  // 1) 无 fromDancerId 的 3 人旧卡已满员：保守处理，桥接既不猜替换也不追加第 4 人，保持 3 人和问号。
  const { run, card } = promote(gapRun(partlyNamed), (m) => m.startTime < 5.5 && m.endTime > 3.5);
  const stripOrigin = (list: Formation["dancers"]) => list.map((d) => {
    const copy = { ...d } as Record<string, unknown>;
    delete copy.fromDancerId;
    return copy as unknown as Formation["dancers"][number];
  });
  const legacyRun: Run = {
    ...run,
    formations: run.formations.map((f) => f.formationId === card.formationId
      ? { ...f, dancers: stripOrigin(f.dancers), ...(f.rawDancers ? { rawDancers: stripOrigin(f.rawDancers) } : {}) } : f),
    segments: run.segments.map((s) => s.linkedFormationId === card.formationId ? { ...s, dancers: stripOrigin(s.dancers) } : s),
  };
  const legacyRoutes = buildTrajectories(legacyRun, legacyRun.formations, null, { followVideo: true });
  const legacyShown = stageAtTime(buildFormationTimeline(legacyRun.formations, legacyRun.segments), 4.5, legacyRoutes).dancers;
  assert.ok(!legacyShown.some((d) => d.id === 3 && !d.unidentified), "无来源旧卡满员时不猜也不追加 3 号");
  assert.ok(legacyShown.some((d) => d.unidentified), "无 fromDancerId 的旧卡保留问号");
  assert.equal(legacyShown.length, 3, `满员旧卡保持 3 人（不画成 4 人）：${JSON.stringify(legacyShown.map((d) => d.id))}`);

  // 2) 全区间对调 2 <-> 3：升卡上实名 2→3，匿名位 fromDancerId 同步 3→2；随后桥接 2 号精确顶掉该匿名位，仍是 3 人。
  const swapped = swapKeepingEdits(run, null, current(run), 0, 2, 3)!;
  const swappedCard = swapped.formations.find((f) => f.formationId === card.formationId)!;
  const swappedAnon = swappedCard.dancers.filter((d) => d.unidentified);
  assert.equal(swappedAnon.length, 1);
  assert.equal((swappedAnon[0] as { fromDancerId?: number }).fromDancerId, 2, "对调 2↔3 后匿名位 fromDancerId 同步更新为 2");
  const swappedRun = { ...swapped.analysis, formations: swapped.formations, formationTransitions: swapped.transitions } as Run;
  const swappedRoutes = buildTrajectories(swappedRun, swappedRun.formations, null, { followVideo: true });
  const swappedShown = stageAtTime(buildFormationTimeline(swappedRun.formations, swappedRun.segments), 4.5, swappedRoutes).dancers;
  assert.equal(swappedShown.length, 3, `对调后桥接 2 号精确顶掉匿名位，仍是 3 人：${JSON.stringify(swappedShown.map((d) => d.id))}`);
  assert.deepEqual(swappedShown.map((d) => d.id).sort((a, b) => a - b), [1, 2, 3]);

  // 3) 补点名半侧冲突（原 2 号变成 3 号，而原 3 号没对上、匿名位仍记 fromDancerId=3）：拒绝写入冲突，整张卡退回待核。
  const partialFrames = run.frames.map((f) => ({
    ...f,
    persons: f.persons.filter((p) => p.targetDancerId !== 3).map((p) => p.targetDancerId === 2 ? { ...p, targetDancerId: 3, trackId: "dancer-3" } : p),
  }));
  const partialRebuilt = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: partialFrames, expectedPeople: 3, targetPoints: [], identity: run.identity });
  const merged = mergeRebuiltKeepingEdits(run, partialRebuilt, current(run), 0, { countChangedConfirmed: true });
  const mergedCard = merged.formations.find((f) => f.formationId === card.formationId)!;
  assert.equal(mergedCard.needsReview, true, "半侧冲突时退回待核");
  const allClaimed = mergedCard.dancers.flatMap((d) => d.unidentified
    ? ((d as { fromDancerId?: number }).fromDancerId !== undefined ? [(d as { fromDancerId?: number }).fromDancerId!] : [])
    : [d.id]);
  assert.equal(new Set(allClaimed).size, allClaimed.length, `实名与匿名 fromDancerId 不碰撞：${JSON.stringify(allClaimed)}`);
});

test("D10x-4（1-S1）：无 identity 的旧分析删掉升出的形状卡后仍记下删段，原标记不再出现且重开保持抑制", () => {
  const raw = gapRun(travelling4);
  delete (raw as { identity?: unknown }).identity;
  const old = reopen(raw)!.autoAnalysis!;
  assert.equal(old.identity, undefined, "夹具：无 identity 旧档");
  const [hint] = marksOf(old);
  assert.ok(hint, "夹具：旧分析上有形状标记");
  const added = choreographyReducer(stateOfRun(old), { type: "PROMOTE_SHAPE_HINT", payload: { hintId: hint.hintId } });
  assert.equal(added.choreography.formations.length, 3, "升出第 3 张卡");
  const deleted = choreographyReducer(added, { type: "DELETE_FORMATION", payload: added.selectedFormationId! });
  assert.equal(deleted.choreography.formations.length, 2, "删回 2 张卡");
  assert.equal(deleted.autoAnalysis!.identity, undefined, "不伪造 identity 结构");
  const overlap = (r: Run) => marksOf(r).filter((m) => m.startTime < hint.endTime && m.endTime > hint.startTime);
  assert.deepEqual(overlap(deleted.autoAnalysis!), [], "删除后原时段标记不再出现");
  const afterReopen = reopen(deleted.autoAnalysis!)!.autoAnalysis!;
  assert.deepEqual(overlap(afterReopen), [], "存档重开后仍抑制原时段标记");
  const shared = portableAnalysis(deleted.autoAnalysis!, deleted.choreography.formations);
  assert.deepEqual(overlap(shared), [], "分享副本同样保留删段抑制");
});

test("D10x-5：缺失或非法 boxSource（旧档、外部档、损坏）仍作为匿名位参与形状几何，不出空列表且绝不当实名证据", () => {
  const { frames, borrowed } = realDetectionRun(21,
    (pos) => [{ det: 0, dancer: 1 }, ...(pos % 3 === 1 || pos === 20 ? [{ det: 1, dancer: 2 }] : [])],
    () => [realDetection(100), realDetection(240)]);
  const run = assembleFormationRunFromFrames({ ...ASSEMBLE, frames, expectedPeople: 2, targetPoints: [], borrowed,
    minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const stateOf = (a: Run) => ({
    choreography: { title: "旧档匿名几何", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [], formations: a.formations },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: { ...a, applicationStatus: "applied" }, analysisPreview: null, reviewSource: "current", formationTransitions: a.formationTransitions,
  }) as never;
  const share = exportProjectJSON(stateOf(run), editor);
  const roleOf = (list: Formation["dancers"]) => list.map((d) => (d.unidentified ? "?" : d.id));

  // 1) 无 boxSource 的旧档 / D10v 分享档：仍出 1 条全匿名标记（2 个问号），不出空列表，绝不实名任何人。
  for (const withLegacyBorrowed of [false, true]) {
    const data = JSON.parse(share);
    for (const f of data.autoAnalysis.frames) {
      for (const p of f.persons) delete p.boxSource;
      if (withLegacyBorrowed) f.borrowedBoxes = [f.persons[1].bbox];
    }
    const imported = importProjectJSON(JSON.stringify(data), "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
    const oldRun = imported.autoAnalysis!;
    const marks = marksOf(oldRun);
    assert.equal(marks.length, 1, `withLegacyBorrowed=${withLegacyBorrowed} 旧档应仍出 1 条形状标记（非空）`);
    assert.deepEqual(roleOf(marks[0].dancers), ["?", "?"], "无来源旧档标记全匿名");
    assert.deepEqual(namedIds(marks[0]), [], "无来源旧档绝不出实名");
    const { card } = promote(oldRun);
    assert.deepEqual(roleOf(card.dancers), ["?", "?"], "升卡全匿名");
    assert.ok(card.dancers.every((d) => d.unidentified && d.identityConfidence === 0), "升卡无人获实名置信度");
  }

  // 2) 全帧损坏 2 号的 boxSource（1 号仍为 own）：仍出 1 条标记，1 号实名、2 号以匿名位参与几何，绝不实名 2 号。
  for (const bad of [null, "bad", 123]) {
    const data = JSON.parse(share);
    for (const f of data.autoAnalysis.frames) {
      const p2 = f.persons.find((p: NativePosePerson) => p.targetDancerId === 2);
      if (p2) p2.boxSource = bad;
    }
    const imported = importProjectJSON(JSON.stringify(data), "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
    const badRun = imported.autoAnalysis!;
    const marks = marksOf(badRun);
    assert.equal(marks.length, 1, `全帧损坏 2 号 boxSource=${JSON.stringify(bad)} 仍出 1 条标记`);
    assert.deepEqual(roleOf(marks[0].dancers), [1, "?"], "1 号实名、2 号匿名占位");
    const { card } = promote(badRun);
    assert.deepEqual(roleOf(card.dancers), [1, "?"], "升卡 1 号实名、2 号匿名占位");
  }

  // 3) 全帧全员非法 boxSource（含未归一化直接传入）：仍出全匿名标记，绝不实名。
  const directInvalid = JSON.parse(JSON.stringify(run)) as Run;
  for (const f of directInvalid.frames) for (const p of f.persons) (p as { boxSource?: unknown }).boxSource = "corrupt";
  const directMarks = marksOf(directInvalid);
  assert.equal(directMarks.length, 1, "未归一化全员非法 boxSource 仍出 1 条标记");
  assert.deepEqual(roleOf(directMarks[0].dancers), ["?", "?"], "未归一化全员非法 boxSource 全匿名");
});

/* ════════════ D10y：D10x 第 1 轮审查返工（M1–M7、S1–S3） ════════════ */

const D10Y_EDITOR = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
  visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;

function anchoredTrio(weakTransition = false): Run {
  const base = gapRun(partlyNamed);
  const frames = base.frames.map((f) => ({
    timestamp: f.timestamp,
    detections: f.persons.map((p) => ({ bbox: p.bbox, footPoint: p.footPoint, score: p.confidence })),
  }));
  const labels: IdentityLabel[] = frames.flatMap(({ timestamp: t, detections }, pos) =>
    detections.map((_, det) => ({
      pos, det, dancer: det + 1, source: "appearance" as const,
      ...(det === 2 && ((t > 3.75 && t <= 5.5) || (weakTransition && Math.abs(t - 3.0) < 1e-6)) ? { mergeTime: 2.7 } : {}),
    })));
  const size = base.frames[0].imageSize;
  const points = frames[0].detections.map((d, i) => ({ dancer: i + 1, x: d.footPoint.x / size.width, y: d.footPoint.y / size.height }));
  return buildAnchoredAnalysisRun({
    detection: { source: "native", platform: "ios", engine: "coreml", model: "pose-960-coreml", frames, imageSize: size, durationSeconds: frames.length / FPS, detectionFps: FPS } as unknown as VideoDetectionResult,
    inputUri: "file:///synthetic.mov", expectedPeople: 3, labels, anchorTimes: [0], referenceTime: 0, usableClicks: [3],
    consistencyCuts: 0, precheck: { S: 1, C: 0, U: 0, X: 0, comparablePairs: 1 }, tier: "good", tracking: "auto",
    clicks: [{ pts: 0, points }], targetPoints: points.map(({ x, y }) => ({ x, y })), calibration: null,
  });
}

test("D10y-M1：过渡单帧弱号满员不追加第 4 人；损坏或越界 fromDancerId 导入时清洗且不造成重复画人", () => {
  // 1) 3.0s 过渡帧 3 个 own 框、3 号置信 0.8：已有完整 3 人，不额外追加成 4 人。
  const { run: weakRun } = promote(anchoredTrio(true));
  const weakRoutes = buildTrajectories(weakRun, weakRun.formations, null, { followVideo: true });
  const weakTimeline = buildFormationTimeline(weakRun.formations, weakRun.segments, 10);
  const at3 = stageAtTime(weakTimeline, 3.0, weakRoutes).dancers;
  assert.equal(at3.length, 3, `3.0s 满员过渡不画成 4 人：${JSON.stringify(at3.map((d) => d.unidentified ? "?" : d.id))}`);
  assert.ok(at3.some((d) => d.unidentified), "3.0s 不能确定归属时保留问号");

  // 2) 将三人档同一匿名位 fromDancerId 改为已占用的 2、越界的 4、null、字符串再导入：
  // 全部清洗为无来源且 4.5s 保持 3 人；合法 3 保留并精确替换为 3 人。
  const { run: cleanRun } = promote(anchoredTrio(false));
  const baseFile = JSON.parse(exportProjectJSON(stateOfRun(cleanRun), D10Y_EDITOR));
  for (const origin of [2, 4, null, "BAD_ORIGIN", 3] as unknown[]) {
    const input = structuredClone(baseFile);
    for (const ds of [input.formations[1].dancers, input.formations[1].rawDancers, input.autoAnalysis.formations[1].dancers, input.autoAnalysis.formations[1].rawDancers, input.autoAnalysis.segments[1].dancers]) {
      ds.find((d: { unidentified?: boolean }) => d.unidentified).fromDancerId = origin;
    }
    const imported = importProjectJSON(JSON.stringify(input), "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
    const cardAnon = imported.formations[1].dancers.find((d) => d.unidentified)!;
    assert.equal(cardAnon.fromDancerId, origin === 3 ? 3 : undefined, `origin=${JSON.stringify(origin)} 规范化结果`);
    const routes = buildTrajectories(imported.autoAnalysis!, imported.formations, null, { followVideo: true });
    const shown = stageAtTime(buildFormationTimeline(imported.formations, imported.autoAnalysis!.segments, 10), 4.5, routes).dancers;
    assert.equal(shown.length, 3, `origin=${JSON.stringify(origin)} 在 4.5s 保持 3 人`);
    if (origin === 3) assert.deepEqual(shown.map((d) => d.id).sort((a, b) => a - b), [1, 2, 3]);
    else assert.ok(shown.some((d) => d.unidentified), `origin=${JSON.stringify(origin)} 保留问号不猜人`);
  }
});

test("D10y-M2：手改后从此起对调不出现实名与匿名来源撞号；手动补加实名 3 时消掉匿名位来源 3", () => {
  const base = anchoredTrio(false);
  const [hint] = marksOf(base);
  const s0 = choreographyReducer(stateOfRun(base), { type: "PROMOTE_SHAPE_HINT", payload: { hintId: hint.hintId } });
  const cardId = s0.choreography.formations.find((f) => f.formationId.startsWith("auto-shape-"))!.formationId;
  const firstTime = s0.choreography.formations[0].videoTime;

  // 1) 拖动 1 号后，从首卡对调 2 <-> 3：实名与匿名来源绝不撞号，整卡标待核保留一致映射，4.5s 仍为 3 人。
  const card0 = s0.choreography.formations.find((f) => f.formationId === cardId)!;
  const dragged = choreographyReducer(s0, {
    type: "UPDATE_FORMATION_DANCERS",
    payload: { formationId: cardId, dancers: card0.dancers.map((d) => d.id === 1 ? { ...d, x: 11, y: 80 } : d) },
  });
  const swapped = choreographyReducer(dragged, { type: "SWAP_DANCERS_FROM", payload: { time: firstTime, a: 2, b: 3 } });
  const sc = swapped.choreography.formations.find((f) => f.formationId === cardId)!;
  const ac = swapped.autoAnalysis!.formations.find((f) => f.formationId === cardId)!;
  const seg = swapped.autoAnalysis!.segments.find((s) => s.linkedFormationId === cardId)!;
  for (const list of [sc.dancers, sc.rawDancers!, ac.dancers, ac.rawDancers!, seg.dancers]) {
    const claimed = list.flatMap((d) => d.unidentified ? (d.fromDancerId !== undefined ? [d.fromDancerId] : []) : [d.id]);
    assert.equal(new Set(claimed).size, claimed.length, `对调后绝不撞号：${JSON.stringify(claimed)}`);
  }
  assert.equal(sc.dancers.find((d) => d.id === 1)!.x, 11, "保留 1 号手摆位置");
  assert.equal(sc.needsReview, true, "无法同步改号的手改卡标为待核");
  const d2 = sc.dancers.find((d) => d.id === 2 && !d.unidentified);
  if (d2) assert.equal(d2.trackId, "dancer-2", "保留旧映射时 trackId 与实名号一致");
  const routes = buildTrajectories(swapped.autoAnalysis!, swapped.choreography.formations, null, { followVideo: true });
  const shown = stageAtTime(buildFormationTimeline(swapped.choreography.formations, swapped.autoAnalysis!.segments, 10), 4.5, routes).dancers;
  assert.equal(shown.length, 3, `手改对调后 4.5s 仍为 3 人：${JSON.stringify(shown.map((d) => d.id))}`);

  // 2) 手动在 [1, 2, ?3] 上补加实名 3：消掉旧匿名位的 fromDancerId=3，不出现 [1, 2, ?3, 3]。
  const added = choreographyReducer(s0, {
    type: "UPDATE_FORMATION_DANCERS",
    payload: { formationId: cardId, dancers: [...card0.dancers, { id: 3, name: "3", x: 11, y: 20 }] },
  });
  const afterAdd = added.choreography.formations.find((f) => f.formationId === cardId)!;
  const anonAfterAdd = afterAdd.dancers.find((d) => d.unidentified)!;
  assert.equal(anonAfterAdd.fromDancerId, undefined, "手动补加实名 3 后消掉原匿名位来源 3");
});

test("D10y-M3：补点名 shapeRenumbering 与过渡 measuredDancer 均要求有效 own 实名证据，借框与未知来源不改号、不串号", () => {
  // 1) 补点名：30 Hz -> 10 Hz，重算全借框或缺失 boxSource 时不得把 [1, 2] 改号成 [2, 1]；全 own 对照正常更新。
  const capture = (direct: boolean, reverse: boolean) => {
    const frames = Array.from({ length: 63 }, (_, pos) => ({
      timestamp: pos / 30,
      detections: [100, 300].map((x) => ({ bbox: { x1: x - 10, x2: x + 10, y1: 200, y2: 300 }, score: 0.9, footPoint: { x, y: 300 } })),
    }));
    const labels: IdentityLabel[] = frames.flatMap((_, pos) =>
      pos % 3 === (direct ? 0 : 1) ? [0, 1].map((det) => ({ pos, det, dancer: reverse ? 2 - det : det + 1, source: "appearance" as const })) : []);
    const borrowed = new Set<NativePosePerson>();
    const sampled = buildIdentityPoseFrames({ frames, imageSize: { width: 1000, height: 600 }, detectionFps: 30 } as unknown as VideoDetectionResult, labels, 2, 10, [], borrowed);
    return assembleFormationRunFromFrames({ ...ASSEMBLE, frames: sampled, expectedPeople: 2, targetPoints: [], borrowed, minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  };
  const { run: beforeRun, card: beforeCard } = promote(capture(true, false));
  for (const mode of ["borrowed", "unknown", "own"] as const) {
    const rebuilt = capture(mode !== "borrowed", true);
    if (mode === "unknown") for (const f of rebuilt.frames) for (const p of f.persons) delete (p as { boxSource?: unknown }).boxSource;
    const out = mergeRebuiltKeepingEdits(beforeRun, rebuilt, current(beforeRun), 0, { countChangedConfirmed: true });
    const afterCard = out.formations.find((f) => f.formationId === beforeCard.formationId)!;
    const gotIds = afterCard.dancers.map((d) => d.id);
    if (mode === "own") assert.deepEqual(gotIds, [2, 1], "全 own 实框对照正常换号");
    else assert.deepEqual(gotIds, [1, 2], `mode=${mode} 无 own 实名证据不得改号`);
  }

  // 2) 过渡 measuredDancer：30 Hz -> 10 Hz，仅 3.0s 借框或无来源把 1、2 互换时，3.0s 不得输出实名 [2, 1] 或写进 routeIds。
  const sourceFrames = anchoredTrio(false).frames;
  for (const mode of ["borrowed", "unknown"] as const) {
    const frames = Array.from({ length: 300 }, (_, i) => ({
      timestamp: i / 30,
      detections: sourceFrames[Math.floor(i / 3)].persons.map((p) => ({ bbox: p.bbox, score: p.confidence, footPoint: p.footPoint })),
    }));
    const labels: IdentityLabel[] = frames.flatMap((_, pos) => {
      const k = Math.floor(pos / 3), shifted = k === 30;
      return pos % 3 === (shifted ? 1 : 0) ? [0, 1, 2].map((det) => ({
        pos, det, dancer: shifted && det < 2 ? 2 - det : 1 + det, source: "appearance" as const,
        ...(det === 2 && k >= 38 && k <= 55 ? { mergeTime: 2.7 } : {}),
      })) : [];
    });
    const size = sourceFrames[0].imageSize;
    const points = frames[0].detections.map((d, i) => ({ dancer: i + 1, x: d.footPoint.x / size.width, y: d.footPoint.y / size.height }));
    const run30 = buildAnchoredAnalysisRun({
      detection: { source: "native", platform: "ios", engine: "coreml", model: "pose-960-coreml", frames, imageSize: size, durationSeconds: 10, detectionFps: 30 } as unknown as VideoDetectionResult,
      inputUri: "file:///synthetic.mov", expectedPeople: 3, labels, anchorTimes: [0], referenceTime: 0, usableClicks: [3],
      consistencyCuts: 0, precheck: { S: 1, C: 0, U: 0, X: 0, comparablePairs: 1 }, tier: "good", tracking: "auto",
      clicks: [{ pts: 0, points }], targetPoints: points.map(({ x, y }) => ({ x, y })), calibration: null,
    });
    if (mode === "unknown") for (const p of run30.frames[30].persons) delete (p as { boxSource?: unknown }).boxSource;
    const { run: promoted30 } = promote(run30);
    const routes30 = buildTrajectories(promoted30, promoted30.formations, null, { followVideo: true });
    const at3 = stageAtTime(buildFormationTimeline(promoted30.formations, promoted30.segments, 10), 3.0, routes30);
    assert.deepEqual(at3.observed?.routeIds ?? [], [], `mode=${mode} 3.0s 借框/未知来源不写入 routeIds`);
    assert.ok(at3.dancers.every((d) => d.unidentified || (d.identityConfidence ?? 0) < 1), `mode=${mode} 3.0s 不输出置信 1 的串号实名`);
    assert.equal(at3.dancers.length, 3, `mode=${mode} 3.0s 仍保持 3 人`);
  }
});

test("D10y-M4：损坏档缺测（零框原点脚点）或同帧重复框在读档时降级 boxSource，绝不出原点实名或重叠双实名", () => {
  const baseShare = exportProjectJSON(stateOfRun(anchoredTrio(false)), D10Y_EDITOR);
  for (const mode of ["absent", "duplicate"] as const) {
    const file = JSON.parse(baseShare);
    for (const f of file.autoAnalysis.frames.filter((fr: Frame) => fr.timestamp >= 3.4 && fr.timestamp <= 5.6)) {
      const p = f.persons[1];
      if (mode === "absent") {
        delete p.bbox; delete p.footPoint; delete p.keypoints;
        f.detectionCandidates.splice(1, 1); f.rawDetectionCount = f.detectionCount = 2;
      } else {
        p.bbox = { ...f.persons[0].bbox }; p.footPoint = { ...f.persons[0].footPoint };
      }
    }
    const imported = importProjectJSON(JSON.stringify(file), "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
    const r = imported.autoAnalysis!;
    assert.equal(r.frames[45].persons[1].boxSource, undefined, `mode=${mode} 读档剥离损坏人 boxSource`);
    const hints = marksOf(r);
    if (mode === "absent") {
      for (const h of hints) assert.ok(!h.dancers.some((d) => !d.unidentified && d.id === 2), "缺测 2 号不出原点实名");
    } else {
      for (const h of hints) assert.ok(!h.dancers.some((d) => !d.unidentified && (d.id === 1 || d.id === 2)), "同帧重复框不出双实名");
    }
  }
});

test("D10y-M5：removedSpans 与 vacated.before 逐字段重建，剥离格式外字段与非法来源并保留合法零时长删段", () => {
  const base = promote(anchoredTrio(false));
  const data = JSON.parse(exportProjectJSON(stateOfRun(base.run), D10Y_EDITOR));
  delete data.autoAnalysis.identity;
  data.autoAnalysis.removedSpans = [
    null, { start: 5, end: 4 }, { start: -1, end: 9 }, { start: 7, end: 7 },
    { start: 3.4, end: 5.6, debugUri: "file:///private/SENTINEL_LOCAL_PATH.mov", aux: { name: "SENTINEL_OLD_NAME" } },
  ];
  const c = data.formations[1];
  c.vacated = {
    before: [...structuredClone(c.dancers), { id: 4, x: 20, y: 20, name: "4", extraLeak: "SENTINEL_VACATED_EXTRA" }],
    after: c.dancers.map(({ id, x, y }: { id: number; x: number; y: number }) => ({ id, x, y })),
  };
  c.vacated.before.find((d: { unidentified?: boolean }) => d.unidentified).fromDancerId = "SENTINEL_BAD_ORIGIN";
  const imported = importProjectJSON(JSON.stringify(data), "external");
  assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
  assert.deepEqual(imported.autoAnalysis!.removedSpans, [{ start: 7, end: 7 }, { start: 3.4, end: 5.6 }]);
  const shareText = exportProjectJSON({
    ...stateOfRun(imported.autoAnalysis!),
    choreography: { ...stateOfRun(imported.autoAnalysis!).choreography, formations: imported.formations },
  }, D10Y_EDITOR);
  assert.ok(!shareText.includes("SENTINEL_LOCAL_PATH"), "分享不带 removedSpans.debugUri");
  assert.ok(!shareText.includes("SENTINEL_OLD_NAME"), "分享不带 removedSpans.aux");
  assert.ok(!shareText.includes("SENTINEL_BAD_ORIGIN"), "分享不带 vacated.before 非法 fromDancerId");
  assert.ok(!shareText.includes("SENTINEL_VACATED_EXTRA"), "分享不带 vacated.before 格式外字段");
});

test("D10y-M6：无 identity 删段后，realTrajectories 与 timelineSegments 统一识别顶层 removedSpans", () => {
  const base = anchoredTrio(false);
  delete (base as { identity?: unknown }).identity;
  const loaded = reopen(base)!.autoAnalysis!;
  const added = choreographyReducer(stateOfRun(loaded), { type: "PROMOTE_SHAPE_HINT", payload: { hintId: marksOf(loaded)[0].hintId } });
  const midId = added.choreography.formations.find((f) => f.formationId.startsWith("auto-shape-"))!.formationId;
  const deleted = choreographyReducer(added, { type: "DELETE_FORMATION", payload: midId });
  const run = deleted.autoAnalysis!;
  assert.equal(run.identity, undefined);
  assert.equal(run.removedSpans?.length, 1);
  // 真实路线不再在已删段处保留经过被删卡的实测过渡；时间条合并为整段 move。
  const timeline = buildFormationTimeline(deleted.choreography.formations, run.segments, 10, run.removedSpans);
  assert.equal(timeline[1].afterDeleted, true);
  const routes = buildTrajectories(run, deleted.choreography.formations, null, { followVideo: true });
  const pieces = timelineSegments(timeline, 10, routes).filter((p) => p.kind === "gap" || p.kind === "move").map((p) => [p.kind, p.start, p.end]);
  assert.deepEqual(pieces, [["move", 2.5, 6.5]], "无 identity 删段后走位与复核/同步一致为整段 move");
});

test("D10y-M7：不带 targetCoverage 的旧预览删掉最后一张卡真正生效、保留删段且可放回", () => {
  const { run } = promote(anchoredTrio(false));
  const shapeCard = run.formations.find((f) => f.formationId.startsWith("auto-shape-"))!;
  const shapeSeg = run.segments.find((s) => s.holdSource === "shape")!;
  const legacyPreview: Run = {
    ...run, applicationStatus: "preview", formations: [shapeCard], segments: [shapeSeg], formationTransitions: [],
  };
  delete (legacyPreview as { targetCoverage?: unknown }).targetCoverage;
  delete (legacyPreview as { identity?: unknown }).identity;
  const s0: ChoreographyState = {
    ...initialChoreographyState, autoAnalysis: null, analysisPreview: legacyPreview, reviewSource: "preview",
  };
  const cut = withoutFormation(legacyPreview, shapeCard.formationId);
  const after = choreographyReducer(s0, { type: "SET_AUTO_FORMATION_ANALYSIS", payload: cut });
  assert.notEqual(after, s0, "删除旧预览最后一张卡生效");
  assert.equal(after.analysisPreview!.formations.length, 0);
  assert.equal(after.analysisPreview!.removedSpans?.length, 1);
  const restored = choreographyReducer(after, { type: "SET_AUTO_FORMATION_ANALYSIS", payload: legacyPreview });
  assert.equal(restored.analysisPreview!.formations.length, 1, "放回旧预览可撤销");
});

test("D10y-S1/S2/S3：排除法补号写 boxSource=own 但置信 0.6 不作实名；对调同步段 identity 原因；bridges 去掉无用 through", () => {
  // S1: 排除法补号新建 person 写 boxSource="own"，identityConfidence=0.6（仍不当实名证据）
  const frames = Array.from({ length: 21 }, (_, i) => ({
    timestamp: i / 10,
    detections: [150, 300].map((x) => ({ score: 0.99, footPoint: { x, y: 300 }, bbox: { x1: x - 15, x2: x + 15, y1: 200, y2: 300 } })),
  }));
  const labels: IdentityLabel[] = frames.map((_, pos) => ({ pos, dancer: 1, det: 0, source: "appearance" as const }));
  const built = buildIdentityPoseFrames({ frames, imageSize: { width: 800, height: 600 }, detectionFps: 10 } as unknown as VideoDetectionResult, labels, 2, 10);
  const filled = fillUnlabelledByElimination(built, 2, 10);
  const extra = filled.flatMap((f) => f.persons.filter((p) => p.targetDancerId === 2));
  assert.equal(extra.length, 21, "排除法补出 21 帧 2 号");
  assert.ok(extra.every((p) => p.boxSource === "own" && p.identityConfidence === 0.6), "补号 person 写 own 且保持 0.6 置信");
  const runS1 = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: filled, expectedPeople: 2, targetPoints: [], minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  assert.deepEqual(marksOf(runS1), [], "全段 0.6 弱号虽为 own 仍不当实名证据");
  // 若首帧有确认号、其余 20 帧为 0.6 排除法补号，仍只实名 1 号、2 号出匿名位
  const seeded = filled.map((f, idx) => idx === 0
    ? { ...f, persons: f.persons.map((p) => p.targetDancerId === 2 ? { ...p, identityConfidence: 1 } : p) } : f);
  const runSeeded = assembleFormationRunFromFrames({ ...ASSEMBLE, frames: seeded, expectedPeople: 2, targetPoints: [], minStableSeconds: 8, identity: { tracking: "auto" } as unknown as Run["identity"] });
  assert.deepEqual(marksOf(runSeeded).map(namedIds), [[1]], "0.6 弱号虽为 own 仍不当实名证据（仅 1 号实名）");

  // S2: 复核对调 2 <-> 3 后，段上的 identity reviewReasons 与卡一致更新为 [2]
  const { run, card } = promote(anchoredTrio(false));
  const swapped = swapKeepingEdits(run, null, current(run), 0, 2, 3)!;
  const swappedCard = swapped.formations.find((f) => f.formationId === card.formationId)!;
  const swappedAnalysisCard = swapped.analysis.formations.find((f) => f.formationId === card.formationId)!;
  const swappedSeg = swapped.analysis.segments.find((s) => s.linkedFormationId === card.formationId)!;
  const idReason = (item: { reviewReasons?: Formation["reviewReasons"] }) => item.reviewReasons?.find((r) => r.kind === "identity")?.dancerIds;
  assert.deepEqual(idReason(swappedCard), [2]);
  assert.deepEqual(idReason(swappedAnalysisCard), [2]);
  assert.deepEqual(idReason(swappedSeg), [2], "S2：分析段 identity 原因同步改为 [2]");

  // S3: bridges 不再带无用的 through 字段
  const routes = buildTrajectories(run, run.formations, null, { followVideo: true });
  assert.ok(routes.bridges && routes.bridges.length > 0);
  assert.equal("through" in routes.bridges[0], false, "S3：清理不再被读取的 bridge.through 载荷");
});

/* ════════════ D10z：旧档照旧（整次运行无 boxSource 按 D10w）+ 形状卡内跟随收紧 ════════════ */

const withoutSources = (frames: Frame[]): Frame[] =>
  frames.map((f) => ({ ...f, persons: f.persons.map(({ boxSource: _s, ...p }) => p as NativePosePerson) }));

test("D10z-1：旧档 / 新档按整次运行判断，只认 slotOccupancy.measurementSourcePolicy 一个入口", () => {
  const frames = pan(3);
  assert.equal(measurementSourcePolicy(frames), "strict", "带 own 的新分析");
  const legacy = withoutSources(frames);
  assert.equal(measurementSourcePolicy(legacy), "legacy", "整次运行没有任何 boxSource");
  assert.equal(measurementSourcePolicy([]), "legacy");
  // 只要有一个人带了 boxSource（哪怕是非法值）就进严格模式，缺字段的人按来源不明处理。
  const one = legacy.map((f, i) => (i === 7 ? { ...f, persons: [{ ...f.persons[0], boxSource: "borrowed" as const }, f.persons[1]] } : f));
  assert.equal(measurementSourcePolicy(one), "strict");
  const odd = legacy.map((f, i) => (i === 3 ? { ...f, persons: [{ ...f.persons[0], boxSource: "SENTINEL" } as unknown as NativePosePerson, f.persons[1]] } : f));
  assert.equal(measurementSourcePolicy(odd), "strict");
  const p = legacy[5].persons[0];
  const legacyScope = observationScope({ frames: legacy }), strictScope = observationScope({ frames: one });
  assert.equal(observationFor(legacyScope, legacy[5], p).named, true, "旧档按 D10w 不查来源");
  assert.equal(observationFor(strictScope, legacy[5], p).named, false, "新档缺字段不能当实名证据");
  assert.equal(observationFor(SHAPE_SCOPE, legacy[5], p).named, false, "形状口径恒严格");
  // observedBoxes 在旧档口径下按 D10w 认出本人，在新档口径下缺字段不认。
  const cast = new Map([1, 2].map((id) => [id, { id, name: String(id), x: 0, y: 0, trackId: String(id) }]));
  const seen = (scope: typeof legacyScope) => observedBoxes(legacy[5], cast, routeGroundPointOf, scope).map((o) => o.dancer?.id ?? "?");
  assert.deepEqual(seen(legacyScope), [1, 2]);
  assert.deepEqual(seen(strictScope), ["?", "?"]);
});

test("D10z-2：形状卡不受旧档模式影响——整次运行去掉来源后升卡，卡内不跟随、过渡不认实名；own 对照照常", () => {
  // 卡内跟随（审查 M3 的全实名升卡路径）：own 时卡内整体平移跟随视频；整次运行去来源后不得用这些框生成卡内位移。
  const own = promote(withMarks(bareRun(pan(3))));
  const ownRoutes = buildTrajectories(own.run, own.run.formations, null, { followVideo: true });
  assert.ok(ownRoutes.holds?.has(own.card.formationId), "own 对照：形状卡内跟随");
  const stripped = { ...own.run, frames: withoutSources(own.run.frames) };
  assert.equal(measurementSourcePolicy(stripped.frames), "legacy");
  const strippedRoutes = buildTrajectories(stripped, stripped.formations, null, { followVideo: true });
  assert.equal(strippedRoutes.holds?.has(own.card.formationId) ?? false, false, "来源不明的框不得生成形状卡内位移");
  // 涉及形状卡的过渡：整次运行都没有来源（旧档）时，仍不得把 3.0s 的框认成实名或写进 routeIds。
  const { run } = promote(anchoredTrio(false));
  const legacyRun = { ...run, frames: withoutSources(run.frames) };
  const routes = buildTrajectories(legacyRun, legacyRun.formations, null, { followVideo: true });
  const edges = [...(routes.observed?.values() ?? [])];
  assert.ok(edges.length > 0, "夹具：形状卡两侧有跟视频过渡");
  for (const edge of edges) for (const s of edge.samples) {
    assert.deepEqual(s.routeIds, [], `${s.t}s 形状卡过渡在旧档上不写 routeIds`);
    assert.ok(s.dancers.every((d) => d.unidentified || d.identityConfidence !== 1), `${s.t}s 不以来源不明的框认实名`);
  }
});

/* ════════════ D11a：所有播放取点与删段只走 slotOccupancy 的入口（第 3 轮 R1–R5） ════════════ */

const originsOf = (card: Formation) => card.dancers.map((d) => (d.unidentified ? "?" + (d.fromDancerId ?? "-") : d.id));

test("D11a-R1：旧档升出的全匿名形状卡，从卡前整段对调 2、3 时匿名位来源跟着换；只盖住一部分且无实测时整卡待核、去掉涉及的来源", () => {
  const legacy = { ...anchoredTrio(false), frames: withoutSources(anchoredTrio(false).frames) } as Run;
  assert.equal(measurementSourcePolicy(legacy), "legacy", "夹具：整次运行无来源");
  const { run, card } = promote(legacy);
  const before = originsOf(card);
  assert.ok(before.includes("?2") && before.includes("?3"), `夹具：升卡带来源 ${before}`);
  const swapped = (id: string) => (id === "?2" ? "?3" : id === "?3" ? "?2" : id);
  const full = swapKeepingEdits(run, null, current(run), 0, 2, 3)!;
  const after = full.formations.find((f) => f.formationId === card.formationId)!;
  assert.deepEqual(originsOf(after), before.map((x) => swapped(String(x))), "作品卡来源随对调交换");
  assert.deepEqual(originsOf(full.analysis.formations.find((f) => f.formationId === card.formationId)!), before.map((x) => swapped(String(x))), "分析卡同换");
  const seg = full.analysis.segments.find((s) => s.linkedFormationId === card.formationId)!;
  assert.deepEqual(originsOf({ ...after, dancers: seg.dancers }), before.map((x) => swapped(String(x))), "分析段同换");
  // 对调从卡前开始、在卡中间结束，只盖住卡的一部分，旧档没有双边实测：整卡待核，不能留下 2、3 的来源。
  const hold = run.segments.find((s) => s.linkedFormationId === card.formationId)!;
  const part = swapKeepingEdits(run, null, current(run), 0, 2, 3, undefined, { endTime: hold.representativeTime + 0.3 })!;
  const half = part.formations.find((f) => f.formationId === card.formationId)!;
  assert.equal(half.needsReview, true, "局部覆盖整卡待核");
  assert.ok(!half.dancers.some((d) => d.unidentified && (d.fromDancerId === 2 || d.fromDancerId === 3)), `不留错的来源 ${originsOf(half)}`);
});

test("D11a-R2：原始文件出现过 boxSource（哪怕全是非法值）就是新档，读档清洗后不退回旧档；完全不带字段的旧档照旧", () => {
  const data = JSON.parse(exportProjectJSON(stateOfRun(anchoredTrio(false)), D10Y_EDITOR));
  for (const f of data.autoAnalysis.frames) for (const p of f.persons) p.boxSource = "invalid";
  const imported = importProjectJSON(JSON.stringify(data), "external");
  assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
  const run = imported.autoAnalysis!;
  assert.ok(run.frames.every((f) => f.persons.every((p) => p.boxSource === undefined)), "非法值照常清掉");
  assert.equal(run.boxSourceRecorded, true, "读档记下出现过来源字段");
  assert.equal(measurementSourcePolicy(run), "strict");
  assert.equal(observationScope(run).policy, "strict");
  const again = importProjectJSON(exportProjectJSON(stateOfRun(run), D10Y_EDITOR), "external");
  assert.ok(again && typeof again === "object" && again.autoAnalysis);
  assert.equal(again.autoAnalysis!.boxSourceRecorded, true, "分享再导入仍是新档");
  for (const f of data.autoAnalysis.frames) for (const p of f.persons) delete p.boxSource;
  const old = importProjectJSON(JSON.stringify(data), "external");
  assert.ok(old && typeof old === "object" && old.autoAnalysis);
  assert.equal(old.autoAnalysis!.boxSourceRecorded, undefined);
  assert.equal(measurementSourcePolicy(old.autoAnalysis!), "legacy", "真正不带字段的旧档照旧");
});

test("D11a-R3：取点口径按卡 / 过渡的每一边：形状卡（段标记或卡 ID）一律严格，借框与来源不明不当实测点、不当实名、不出建议", () => {
  const frames = pan(3);
  const legacy = withoutSources(frames);
  const run = { ...bareRun(legacy), segments: [{ linkedFormationId: "auto-shape-1000", holdSource: "core" }] } as unknown as Run;
  assert.equal(observationScope(run).policy, "legacy");
  assert.equal(observationScope(run, { formationId: "auto-form-1" }).policy, "legacy", "普通卡跟整次运行");
  assert.equal(observationScope(run, { formationId: "auto-shape-1000" }).policy, "strict", "形状卡 ID 即严格（R4：段标记被清也一样）");
  assert.equal(observationScope(run, { formationId: "auto-form-1" }, { holdSource: "shape" }).policy, "strict", "过渡任一边是形状段即严格");
  const p = legacy[4].persons[1];
  assert.deepEqual(observationFor(SHAPE_SCOPE, legacy[4], p), { seen: false, named: false, proposal: false });
  assert.deepEqual(observationFor(observationScope(run), legacy[4], p), { seen: true, named: true, proposal: true });
  // R3b：桥接取点在严格口径下不收借框 / 来源不明的点，旧档口径照旧。
  const mixed = frames.map((f, i) => (i === 10 ? { ...f, persons: [f.persons[0], { ...f.persons[1], boxSource: "borrowed" as const }] } : f));
  const times = (scope?: typeof SHAPE_SCOPE) => observationsOf(mixed, 2, 0, 2, scope).map((o) => o.t);
  assert.equal(times().length, 21, "不给口径时与旧版相同");
  assert.ok(!times(SHAPE_SCOPE).includes(mixed[10].timestamp), "严格口径不把借框当实测点");
  assert.equal(times(SHAPE_SCOPE).length, 20);
});

test("D11a-R4：形状卡来源时间戳残缺、读档清掉段标记后仍按形状卡走严格口径；卡内跟随不开", () => {
  const own = promote(withMarks(bareRun(pan(3))));
  const data = JSON.parse(exportProjectJSON(stateOfRun(own.run), D10Y_EDITOR));
  for (const f of data.autoAnalysis.frames) for (const p of f.persons) delete p.boxSource;
  const seg = data.autoAnalysis.segments.find((s: AutoFormationSegment) => s.linkedFormationId === own.card.formationId);
  seg.sourceFrameTimestamps = seg.sourceFrameTimestamps.slice(1);
  const imported = importProjectJSON(JSON.stringify(data), "external");
  assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
  const run = imported.autoAnalysis!;
  const kept = run.segments.find((s) => s.linkedFormationId === own.card.formationId)!;
  assert.ok(isShapeCard(kept) && isShapeCard({ formationId: own.card.formationId }), "仍认得出是形状卡");
  assert.equal(observationScope(run, { formationId: own.card.formationId }).policy, "strict");
  const routes = buildTrajectories(run, imported.formations, null, { followVideo: true });
  assert.equal(routes.holds?.has(own.card.formationId) ?? false, false, "来源不明不开卡内跟随");
});

test("D11a-R5：删段只有一个读写入口：两处记录合并去重、只写规范位置；接纳卡时两处都消掉；读档两处都认", () => {
  const base = anchoredTrio(false);
  const both = { ...base, removedSpans: [{ start: 0, end: 2.5 }], identity: { ...base.identity!, removedSpans: [{ start: 0, end: 2.5 }, { start: 5, end: 5 }] } } as Run;
  assert.deepEqual(resolveRemovedSpans(both), [{ start: 0, end: 2.5 }, { start: 5, end: 5 }], "合并去重");
  const canon = withRemovedSpans(both, resolveRemovedSpans(both));
  assert.equal(canon.removedSpans, undefined, "有 identity 时只写 identity");
  assert.deepEqual(canon.identity?.removedSpans, [{ start: 0, end: 2.5 }, { start: 5, end: 5 }]);
  const bare = withRemovedSpans({ ...base, identity: undefined } as unknown as Run, [{ start: 1, end: 2 }]);
  assert.deepEqual(bare.removedSpans, [{ start: 1, end: 2 }], "没有 identity 时写顶层");
  // R5a：接纳首卡后，两处存放的同一删段都消掉，独立删段保留。
  const first = both.formations[0], hold = both.segments[0];
  assert.ok(hold.startTime < 2.5 && hold.representativeTime <= 2.5, "夹具：首段落在删段里");
  const accepted = acceptRebuiltHolds(both, [{ ...first, isAIGenerated: true, isManuallyEdited: false }]);
  assert.deepEqual(resolveRemovedSpans(accepted), [{ start: 5, end: 5 }], `接纳后只剩独立删段 ${JSON.stringify(resolveRemovedSpans(accepted))}`);
  assert.equal(accepted.removedSpans, undefined);
  // 读档：顶层与 identity 混放的外部档合并到规范位置。
  const data = JSON.parse(exportProjectJSON(stateOfRun(base), D10Y_EDITOR));
  data.autoAnalysis.removedSpans = [{ start: 0, end: 2.5 }];
  data.autoAnalysis.identity.removedSpans = [{ start: 5, end: 5 }];
  const imported = importProjectJSON(JSON.stringify(data), "external");
  assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
  assert.equal(imported.autoAnalysis!.removedSpans, undefined);
  assert.deepEqual(imported.autoAnalysis!.identity?.removedSpans, [{ start: 5, end: 5 }, { start: 0, end: 2.5 }]);
  // R5b：同一删段只换存放位置，跟视频看的路线与舞台逐时点相同（真实整曲对照见 d11a-entries/r-checks 的 regions）。
  const cut = withoutFormation(base, base.formations[1].formationId);
  const spans = resolveRemovedSpans(cut);
  assert.equal(spans.length, 1, "夹具：删了一张卡");
  const inMeta = withRemovedSpans(cut, spans);
  const { identity: _i, ...noMeta } = inMeta;
  const atTop = { ...inMeta, identity: { ...inMeta.identity!, removedSpans: undefined }, removedSpans: spans } as Run;
  assert.equal(serial(buildTrajectories(inMeta, inMeta.formations, null, { followVideo: true })),
    serial(buildTrajectories(atTop, atTop.formations, null, { followVideo: true })), "两处存放路线一致");
  void noMeta;
});

/* ════════════ D11b：形状提示入口关闭（第 3 轮未通过的兜底） ════════════ */

function withHintsOff<T>(fn: () => T): T {
  setShapeHintsEnabledForTests(false);
  try { return fn(); } finally { setShapeHintsEnabledForTests(true); }
}

test("D11b-1：产品默认关闭形状提示入口；关闭时提示列表为空、升卡不可用，打开同一份输入能出提示和升卡", () => {
  assert.equal(SHAPE_HINTS_ENABLED, false, "集中常量默认关闭");
  const run = bareRun(pan(3));
  const on = marksOf(run);
  assert.ok(on.length >= 1, "打开时同一份输入有提示");
  const hintId = on[0].hintId;
  withHintsOff(() => {
    assert.deepEqual(detectShapeHints(run, null), [], "关闭时不计算提示");
    assert.deepEqual(marksOf(run), [], "关闭时不显示提示");
    assert.equal(promoteShapeHint(run, hintId, null), null, "关闭时不能升卡");
    const state = stateOfRun(run);
    const after = choreographyReducer(state, { type: "PROMOTE_SHAPE_HINT", payload: { hintId } });
    assert.equal(after, state, "关闭时 PROMOTE_SHAPE_HINT 原样返回");
  });
  assert.ok(promoteShapeHint(run, hintId, null), "打开后照常升卡");
});

test("D11b-2：关闭提示入口时，已有形状卡照常读入、显示、存回和跟视频播放，数据不丢、输出与打开时一致", () => {
  const { run, card } = promote(anchoredTrio(false));
  const file = exportProjectJSON(stateOfRun(run), D10Y_EDITOR);
  const look = (r: Run, formations: Formation[]) => serial([
    r.segments, formations,
    [2.9, 3, 3.1, 4.5, 6.1].map((t) => stageAtTime(buildFormationTimeline(formations, r.segments, 10), t,
      buildTrajectories(r, formations, null, { followVideo: true }))),
  ]);
  const read = () => {
    const imported = importProjectJSON(file, "external");
    assert.ok(imported && typeof imported === "object" && imported.autoAnalysis);
    return imported;
  };
  const opened = read();
  const offOpened = withHintsOff(read);
  assert.ok(offOpened.formations.some((f) => f.formationId === card.formationId), "关闭时形状卡仍在作品里");
  assert.ok(offOpened.autoAnalysis!.segments.some((s) => s.linkedFormationId === card.formationId && s.holdSource === "shape"), "形状段保留");
  assert.equal(withHintsOff(() => look(offOpened.autoAnalysis!, offOpened.formations)), look(opened.autoAnalysis!, opened.formations), "显示与播放一致");
  const again = withHintsOff(() => importProjectJSON(exportProjectJSON(stateOfRun(offOpened.autoAnalysis!), D10Y_EDITOR), "external"));
  assert.ok(again && typeof again === "object" && again.autoAnalysis);
  assert.ok(again.autoAnalysis!.formations.some((f) => f.formationId === card.formationId), "关闭时存回再读不丢卡");
});
