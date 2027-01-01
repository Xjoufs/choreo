/**
 * 派活单 B 单元测试：
 * - B1：判「像不像」时每排可以整体倾斜、同排前后偏差扣掉半个排距（只在前后来自深度、排结构被分排器确认时）；
 *   一排模板排名也可以倾斜；同排前后差硬拒按本段实测排距放大；深度分母改髋到踝 × 2.1 的开关（默认关）。
 * - B2：队形站位左右用髋中点（髋不可信用两踝中点），切段、合并仍用脚点。
 * - B3：有条件放宽 rms 门槛的开关（默认关）。
 * - B4：靠旧位置顶上超过 1 秒的人不参与配对，放进离他旧位置最近的空槽位，队形标待确认（occluded）。
 * - C1：整段排除法补号（含回放路径）。
 * - D1：一列的领头人约束、露面推断不收借来 / 重叠的框、框底差 3% 框高内算平手、有人是推出来的就标待确认。
 * 每条都实测过「撤掉修正，测试会失败」（撤法见 .workflow/formation-quality/31-backend-result-b.md「测试」）。
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import {
  buildAutoFormationAnalysisRun, mergeReviewReasons, mergeSimilarNeighbours, mergedSegmentReasons, sameArrangementThrough, stagePositionX,
} from "../src/cv/autoFormationAnalysis";
import { measuredRowGap, regularizeFormation, sameRowDepthLimitFor, SAME_ROW_DEPTH_LIMIT } from "../src/cv/formationShape";
import {
  B4_MIN_SURE_KEPT,
  RELAX_TAU_FOR_CONFIRMED_ROWS,
  TAU_RMS,
  TAU_RMS_ROW_CONFIRMED,
  generateTemplate,
  matchTemplate,
  setRelaxTauForConfirmedRows,
} from "../src/cv/formationTemplates";
import {
  COLUMN_TIE_HEIGHT_SHARE,
  DEPTH_NORM_BY_BODY_LENGTH,
  columnFeetDetail,
  columnOrderOf,
  inColumnEmergeWindow,
  isBorrowedBox,
  relativeDepths,
  setDepthNormByBodyLength,
} from "../src/cv/holdSegmentation";
import {
  LOST_EXCLUDE_SECONDS, MAX_FORMATIONS, assembleFormationRunStages, withBodyLateralPositions, withOccludedReason, withRegularShapes,
} from "../src/cv/identityAnalysis";
import { describeReviewReason } from "../src/components/workflow/reviewReasonText";
import {
  ELIMINATION_TRACK_MIN_FRAMES,
  GUESSED_IDENTITY_CONFIDENCE,
  eliminationMinFrames,
  fillUnlabelledByElimination,
  samplingStepOf,
} from "../src/cv/identityFrames";
import type { FrameMotion } from "../src/cv/holdSegmentation";
import type { FormationDancer } from "../src/types/formation";
import { planMomentSave, withFormationDancers } from "../src/cv/runCorrections";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
  NativePoseKeypoint,
  NativePosePerson,
} from "../src/types/nativePose";
import {
  isOldEliminationFill,
  oldFillSummaryOf,
  refillEliminationForReplay,
  replayDanceFile,
  replayRunOf,
  stripOldEliminationFills,
} from "../tools/replay/replayDance";
import { fixtureAsDanceFile, removeFixtureDanceFile, skipMissing } from "./fixtures/realFixtures";

const SIZE = { width: 1920, height: 1080 };

interface Box { x: number; bottom: number; h?: number; score?: number }

/** 一个人：脚底中心 (x, bottom)，框高 h（缺省 300），框宽 0.4 h。 */
function bboxOf(b: Box) {
  const h = b.h ?? 300;
  return { x1: b.x - 0.2 * h, y1: b.bottom - h, x2: b.x + 0.2 * h, y2: b.bottom };
}

function personOf(id: number, b: Box, extra: Partial<NativePosePerson> = {}): NativePosePerson {
  return {
    targetDancerId: id,
    trackId: `dancer-${id}`,
    trackingState: "tracked",
    identityConfidence: 1,
    confidence: b.score ?? 0.95,
    keypoints: [],
    bbox: bboxOf(b),
    footPoint: { x: b.x, y: b.bottom },
    needsReview: false,
    ...extra,
  };
}

/** 一帧：labelled 是有编号的人，boxes 是这一帧全部候选框（缺省 = 有编号的人的框）。 */
function frameOf(timestamp: number, labelled: Array<[number, Box]>, boxes?: Box[]): NativePoseFrameDetection {
  const all = boxes ?? labelled.map(([, b]) => b);
  return {
    timestamp,
    imageSize: SIZE,
    detectionCount: all.length,
    rawDetectionCount: all.length,
    detectionCandidates: all.map((b) => ({ confidence: b.score ?? 0.95, keypoints: [], bbox: bboxOf(b), footPoint: { x: b.x, y: b.bottom } })),
    persons: labelled.map(([id, b]) => personOf(id, b)),
    needsReview: false,
  };
}

const kp = (name: string, x: number, y: number, score = 0.9): NativePoseKeypoint => ({ name, x, y, score });
const at = (frames: NativePoseFrameDetection[], t: number) => frames.find((frame) => Math.abs(frame.timestamp - t) < 0.02)!;
const guessed = (frame: NativePoseFrameDetection, id: number) =>
  frame.persons.find((person) => person.targetDancerId === id && person.identityConfidence === GUESSED_IDENTITY_CONFIDENCE);

// ── B1 ─────────────────────────────────────────────────────────────

test("B1 倾斜：一排斜着站，判像不像的偏差扣掉整排倾斜（只在前后来自深度、排结构被确认时）", () => {
  // 一排 5 人，每往右 20 格前后差 0.14 × 20 = 2.8 格（整排斜 0.14，在 ±0.15 以内）。
  const slanted = [10, 30, 50, 70, 90].map((x) => ({ x, y: 50 + 0.14 * (x - 50) }));
  const lenient = matchTemplate(slanted, { rowPriors: [[5]], lenientDepthJudgment: true, templateIds: ["row-5"] });
  const strict = matchTemplate(slanted, { rowPriors: [[5]], templateIds: ["row-5"] });
  assert.ok(lenient.judgedRms < 0.005, `倾斜后判像不像的 rms ${lenient.judgedRms}`);
  assert.ok(strict.judgedRms > 0.03 && strict.rms > 0.03, `不按深度放宽时照旧计入：${strict.judgedRms}`);
});

test("B1 一排排名也倾斜：斜着站的一排，按深度放宽时排名用的偏差也扣掉整排倾斜", () => {
  // 4 人一排，整排斜 0.15，两端各往前 2 格。
  const pts = [36, 43.5, 51, 58.5].map((x, i) => ({ x, y: 38 + 0.15 * (x - 47) + (i === 0 || i === 3 ? 2 : 0) }));
  const lenient = matchTemplate(pts, { rowPriors: [[4]], lenientDepthJudgment: true });
  const strict = matchTemplate(pts, { rowPriors: [[4]] });
  assert.equal(lenient.templateId, "row-4");
  assert.equal(strict.templateId, "row-4");
  assert.ok(lenient.rms < strict.rms - 0.02, `排名用的 rms：倾斜 ${lenient.rms}，不倾斜 ${strict.rms}`);
});

test("B1 同排扣半个排距：后排中间那人往前站三分之一排距、前排一人稍靠后，仍判前 2 后 3（卡 20 的机理）", () => {
  const pts = [{ x: 38, y: 68 }, { x: 62, y: 60 }, { x: 26, y: 32 }, { x: 50, y: 44 }, { x: 74, y: 32 }];
  const lenient = matchTemplate(pts, { rowPriors: [[2, 3]], lenientDepthJudgment: true });
  assert.equal(lenient.templateId, "rows-2-3");
  assert.equal(lenient.confident, true);
  assert.ok(lenient.judgedRms < 0.01, `同排前后偏差都在半个排距以内，判像不像的 rms ${lenient.judgedRms}`);
  // 排名照旧按完整偏差（rms 不变），不放宽时判不像。
  const strict = matchTemplate(pts, { rowPriors: [[2, 3]] });
  assert.equal(strict.templateId, "rows-2-3");
  assert.equal(strict.confident, false);
  assert.ok(Math.abs(strict.rms - lenient.rms) < 1e-9 && strict.rms > TAU_RMS);
});

test("B1 放宽只影响判像不像，不影响排名：2-1-2 中间那人站在两排正中时仍是 2-1-2，V 字仍是 V 字", () => {
  // 未命名编舞(5) 183.0 秒（卡 19）的配准坐标：4 号在前后两排正中。
  const card19 = [{ x: 43, y: 31.1 }, { x: 66.8, y: 60.9 }, { x: 38.1, y: 60.5 }, { x: 53, y: 50 }, { x: 58.1, y: 35.5 }];
  const out19 = matchTemplate(card19, { weights: [1, 1, 1, 1, 0.6], rowPriors: [[3, 2]], rowVariants: [[2, 1, 2], [5], [2, 3]], lenientDepthJudgment: true });
  assert.equal(out19.templateId, "rows-2-1-2-outer");
});

test("B1 同排前后差硬拒按本段实测排距放大（不小于 12 格）", () => {
  assert.equal(sameRowDepthLimitFor(0), SAME_ROW_DEPTH_LIMIT);
  assert.equal(sameRowDepthLimitFor(10), SAME_ROW_DEPTH_LIMIT);
  assert.ok(Math.abs(sameRowDepthLimitFor(40) - 24) < 1e-9);
  assert.ok(Math.abs(measuredRowGap([[0, 1], [2, 3], [4]], [70, 70, 50, 50, 30]) - 20) < 1e-9);
  // 两排隔得很开（按深度约 35 格），前排一人比同排靠后 14 格：原来超过 12 格就不许同排，前 3 后 2 被拒；现在门槛 0.6 × 35 ≈ 21 格。
  const pts = [1, 2, 3, 4, 5].map((id) => ({ id, x: [20, 50, 80, 35, 65][id - 1], y: 50 }));
  const depth = new Map([[1, 1.915], [2, 1.915], [3, 1.84], [4, 1.70], [5, 1.70]]);
  const out = regularizeFormation(pts, undefined, (p) => depth.get(p.id));
  assert.equal(out.templateId, "rows-3-2");
});

test("B1 深度分母开关：默认用人框高；打开后用髋到踝 × 2.1，举手撑大的框高不再把深度压小", () => {
  const raised = (id: number, x: number, bottom: number): NativePosePerson => ({
    ...personOf(id, { x, bottom, h: 360 }),
    // 髋到踝 150 像素（× 2.1 = 315），框高 360（举手撑大）。
    keypoints: [kp("left_hip", x - 10, bottom - 150), kp("right_hip", x + 10, bottom - 150), kp("left_ankle", x - 10, bottom), kp("right_ankle", x + 10, bottom)],
  });
  const frame: NativePoseFrameDetection = { timestamp: 0, imageSize: SIZE, persons: [raised(1, 500, 630), raised(2, 900, 630)], needsReview: false };
  assert.equal(DEPTH_NORM_BY_BODY_LENGTH, false);
  assert.ok(Math.abs(relativeDepths([frame], [0]).get(1)! - 630 / 360) < 1e-9);
  const previous = setDepthNormByBodyLength(true);
  try {
    assert.ok(Math.abs(relativeDepths([frame], [0]).get(1)! - 630 / 315) < 1e-6);
  } finally {
    setDepthNormByBodyLength(previous);
  }
});

// ── B2 ─────────────────────────────────────────────────────────────

test("B2 stagePositionX：两髋中点；髋不可信用两踝中点；都不可信时交给脚点", () => {
  assert.equal(stagePositionX({ keypoints: [kp("left_hip", 100, 0), kp("right_hip", 140, 0), kp("left_ankle", 60, 0), kp("right_ankle", 200, 0)] }), 120);
  assert.equal(stagePositionX({ keypoints: [kp("left_hip", 100, 0, 0.1), kp("right_hip", 140, 0), kp("left_ankle", 60, 0), kp("right_ankle", 200, 0)] }), 130);
  assert.equal(stagePositionX({ keypoints: [kp("left_ankle", 60, 0)] }), undefined);
  assert.equal(stagePositionX({ keypoints: [] }), undefined);
});

/** 5 人一排站 3 秒，每人支撑脚偏离髋中点 ±60 像素（宽步律动，左右各不相同）。 */
function wideStanceFrames(): NativePoseFrameDetection[] {
  const hips = [400, 700, 1000, 1300, 1600];
  const offsets = [60, -60, 60, -60, 60];
  return Array.from({ length: 31 }, (_, k) => ({
    timestamp: k / 10,
    imageSize: SIZE,
    persons: hips.map((x, i) => ({
      ...personOf(i + 1, { x: x + offsets[i], bottom: 900 }),
      keypoints: [kp("left_hip", x - 20, 700), kp("right_hip", x + 20, 700), kp("left_ankle", x - 60, 900), kp("right_ankle", x + 60, 899)],
    })),
    needsReview: false,
  }));
}

const runOf = (frames: NativePoseFrameDetection[], stageLateral: "body" | "foot", expectedPeople = 5) => buildAutoFormationAnalysisRun({
  frames, expectedPeople, sampleFps: 10, maxFormations: 10, minStableSeconds: 1.5, calibration: null,
  platform: "ios", model: "test", engine: "coreml", targetPoints: [], maxHeldDancers: 1, clampToStage: true,
  frameMotion: () => ({ hold: 0, calmness: 0.1 }), stageLateral,
});

// 固定焦距、身高相同，每向后半个身高横移 0.4 个身高。透视投影后的横向间距会逐人缩小。
function projectedLine(count: number, across: number, offset = 0) {
  const frames = Array.from({ length: 21 }, (_, i) => {
    const frame = frameOf(i / 10, Array.from({ length: count }, (_, j) => {
      const h = 0.8 * SIZE.width / (3 + j / 2);
      return [j + 1, { h, x: SIZE.width / 2 + (offset + j * across) * h, bottom: 195 + 1.2 * h }];
    }));
    frame.persons.forEach((p, j) => {
      const { x, y } = p.footPoint, h = p.bbox.y2 - p.bbox.y1;
      p.keypoints = frame.detectionCandidates![j].keypoints = ["left", "right"].flatMap((side, k) =>
        [kp(side + "_hip", x + (k - .5) * .16 * h, y - .47 * h), kp(side + "_ankle", x + (k - .5) * .16 * h, y - .07 * h)]);
    });
    return frame;
  });
  return runOf(frames, "body", count);
}

test("透视斜排：持续可见的斜线不能因按身高换算的纵深过大被吸成一列", () => {
  for (const count of [4, 5]) for (const side of [-1, 1]) {
    const raw = projectedLine(count, side * .4);
    const original = structuredClone(raw);
    const out = withRegularShapes(raw, undefined, null);
    const f = out.formations[0];
    assert.equal(f.shape, "diagonal");
    assert.deepEqual(f.rawDancers, raw.formations[0].dancers);
    assert.deepEqual(f.dancers, out.segments[0].dancers);
    assert.deepEqual(f.dancers.map(p => p.id), f.rawDancers!.map(p => p.id));
    assert.ok(f.dancers.slice(1).every((p,i) => side * (p.x - f.dancers[i].x) > 0 && p.y < f.dancers[i].y));
    assert.deepEqual(raw, original);
    assert.equal(withRegularShapes(raw, undefined, null, { strict: true }).formations[0].shape, "column");
  }
});

test("透视斜排：偏离画面中线的真纵队保留，不能凭缺帧、错号或少数帧拆列", () => {
  for (const offset of [-1, 1]) {
    assert.equal(withRegularShapes(projectedLine(5, 0, offset), undefined, null).formations[0].shape, "column");
    // 按未取整的像素，交点在画面外不到 2 px。半像素测量误差就可能回到画内。
    assert.equal(withRegularShapes(projectedLine(5, offset * .3131), undefined, null).formations[0].shape, "column");
  }
  const guards: Record<string, (r: AutoFormationAnalysisRun, f: NativePoseFrameDetection) => void> = {
    missing: (_, f) => { f.detectionCandidates!.pop(); },
    noFoot: (_, f) => { Reflect.deleteProperty(f.detectionCandidates![0], "footPoint"); },
    noPose: (_, f) => { Reflect.deleteProperty(f.detectionCandidates![0], "keypoints"); },
    extra: (_, f) => { f.rawDetectionCount = 6; },
    swap: (_, f) => { f.persons[1].targetDancerId = 1; },
    weak: (_, f) => { f.persons[0].identityConfidence = .8; },
    level: (_, f) => {
      // 倾斜画面中的等高横排也会有脚点高低差。让首尾框等高，不能再据此把人认成斜排。
      const h = f.persons[4].bbox.y2 - f.persons[4].bbox.y1;
      for (const p of [f.persons[0], f.detectionCandidates![0]]) p.bbox.y1 = p.bbox.y2 - h;
    },
    minority: r => { for (const f of r.frames.slice(-11)) f.detectionCandidates = []; },
    duplicate: (r, f) => { r.frames[r.frames.indexOf(f) - 1].timestamp = f.timestamp; },
    edited: r => { r.formations[0].isManuallyEdited = true; },
  };
  for (const [name, mutate] of Object.entries(guards)) {
    const raw = projectedLine(5, .4);
    mutate(raw, at(raw.frames, raw.formations[0].videoTime!));
    assert.equal(withRegularShapes(raw, undefined, null).formations[0].shape, "column", name);
  }
});

test("存此刻替换斜排：用真实前后帧核对，但不能借用原卡位置或复制帧作证", () => {
  const run = withRegularShapes(projectedLine(5, .4), undefined, null);
  run.identity = {
    method: "anchored-offline-colour-v1", detectionSource: "mock", detectionFps: 10,
    anchorTimes: [0], usableClicks: [5], labelsBySource: {}, consistencyCuts: 0, corrections: [],
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0, tier: "good" },
  };
  const f = run.formations[0];
  const t = f.videoTime + .1;
  const before = structuredClone(run);
  const shapeAfter = (r: AutoFormationAnalysisRun) => {
    const plan = planMomentSave(r, r.formations, null, t, .5);
    assert.ok("kind" in plan && plan.kind === "replace");
    return withFormationDancers(r, plan.target.formationId, plan.dancers).formations[0].shape;
  };
  assert.equal(shapeAfter(run), "diagonal");
  assert.deepEqual(run, before);
  const shifted = structuredClone(run);
  const here = at(shifted.frames, t);
  for (const box of [...here.persons, ...here.detectionCandidates!]) {
    box.bbox.x1 += 40;
    box.bbox.x2 += 40;
    box.footPoint.x += 40;
    box.keypoints = box.keypoints.map(p => ({ ...p, x: p.x + 40 }));
  }
  const saved = (r: AutoFormationAnalysisRun) => {
    const plan = planMomentSave(r, r.formations, null, t, .5);
    assert.ok("kind" in plan && plan.kind === "replace");
    return plan.dancers.map(p => p.x);
  };
  const x = saved(run);
  assert.equal(shapeAfter(shifted), "diagonal");
  assert.ok(saved(shifted).every((v, i) => v > x[i]));
  const weak = structuredClone(run);
  at(weak.frames, t + .1).detectionCandidates = [];
  assert.equal(shapeAfter(weak), "column");
  const outside = structuredClone(run);
  outside.segments[0].sourceFrameTimestamps = [t];
  assert.equal(shapeAfter(outside), "column");
  const hidden = structuredClone(run);
  hidden.segments[0].stacked = true;
  assert.equal(shapeAfter(hidden), "column");
});

test("B2 队形站位左右用髋中点，切段不变；合并后的站位换成髋中点那一份", () => {
  const frames = wideStanceFrames();
  const foot = runOf(frames, "foot");
  const body = runOf(frames, "body");
  assert.deepEqual(body.segments.map((s) => [s.startTime, s.endTime, s.representativeTime]),
    foot.segments.map((s) => [s.startTime, s.endTime, s.representativeTime]), "切段、代表时刻和脚点那一份一样");
  const gaps = (run: AutoFormationAnalysisRun) => {
    const xs = [...run.segments[0].dancers].sort((a, b) => a.id - b.id).map((d) => d.x);
    return xs.slice(1).map((x, i) => x - xs[i]);
  };
  // 髋中点等距；脚点一宽一窄。
  const bodyGaps = gaps(body);
  assert.ok(Math.max(...bodyGaps) - Math.min(...bodyGaps) < 0.5, `髋中点间距 ${bodyGaps}`);
  const footGaps = gaps(foot);
  assert.ok(Math.max(...footGaps) - Math.min(...footGaps) > 3, `脚点间距 ${footGaps}`);
  const swapped = withBodyLateralPositions(foot, body);
  assert.deepEqual(swapped.segments[0].dancers, body.segments[0].dancers);
  assert.deepEqual(swapped.formations[0].dancers, body.segments[0].dancers);
});

// ── B3 ─────────────────────────────────────────────────────────────

test("B3 有条件放宽门槛：开关默认关；打开后排结构被分排器确认的模板 rms ≤ 0.12 算像", () => {
  assert.equal(RELAX_TAU_FOR_CONFIRMED_ROWS, false);
  assert.equal(TAU_RMS_ROW_CONFIRMED, 0.12);
  // 一排 5 人前后锯齿 ±9 格：rms 0.110，在 0.10 和 0.12 之间。
  const zigzag = [10, 30, 50, 70, 90].map((x, i) => ({ x, y: 50 + (i % 2 ? -9 : 9) }));
  const options = { rowPriors: [[5]], lenientDepthJudgment: true, templateIds: ["row-5"] };
  assert.equal(matchTemplate(zigzag, options).confident, false);
  const previous = setRelaxTauForConfirmedRows(true);
  try {
    const relaxed = matchTemplate(zigzag, options);
    assert.ok(relaxed.judgedRms > TAU_RMS && relaxed.judgedRms <= TAU_RMS_ROW_CONFIRMED);
    assert.equal(relaxed.confident, true);
    assert.equal(matchTemplate(zigzag, { ...options, rowPriors: [] }).confident, false, "排结构没被确认时不放宽");
  } finally {
    setRelaxTauForConfirmedRows(previous);
  }
});

// ── B4 ─────────────────────────────────────────────────────────────

test("B4 不参与配对的人：其余人配出前 3 后 2，他放进剩下的空槽位，旧位置不再把整组拖得不像", () => {
  // 前排 1、3、4，后排 5、2；4 号靠旧位置顶上，旧点落在右边两排之间（68, 40）。
  // 返工 1 以后被排除的人仍要保住和有把握的人原来的左右顺序，所以旧点不能放在 1 和 3 中间（那是卡 5 改前的样子，
  // 卡 5 现在靠 C1 补上了 4 号的号，不再走这里）。
  const pts = [{ x: 30, y: 70 }, { x: 60, y: 30 }, { x: 50, y: 70 }, { x: 68, y: 40 }, { x: 40, y: 30 }];
  const weights = [1, 1, 1, 0.25, 1];
  const excluded = matchTemplate(pts, { weights, rowPriors: [[3, 2]], excluded: [3], templateIds: ["rows-3-2"] });
  const slotX = (match: ReturnType<typeof matchTemplate>, i: number) => [26, 50, 74, 38, 62][match.assignment[i]];
  assert.equal(excluded.confident, true);
  assert.deepEqual([0, 2, 3].map((i) => slotX(excluded, i)), [26, 50, 74], "1、3 在前排左、中，4 号补右边的空位");
  // 不排除时旧点（权重 0.25）照样参与配准，把整组拖得 rms 0.102，判不像。
  const included = matchTemplate(pts, { weights, rowPriors: [[3, 2]], templateIds: ["rows-3-2"] });
  assert.equal(included.confident, false);
});

test("B4 返工 1：排除后有把握的人不到 4 个就不排除、判像不像也不放宽（studio-01 12.0–14.1 回到自由队形，15.8–27.0 仍是一排）", () => {
  assert.equal(B4_MIN_SURE_KEPT, 4);
  // studio-01 13.1 秒的配准坐标：1 号靠旧位置顶上，2、3、4 号有把握。排除 1 号只剩 3 人，三点一配就是斜线（改前的错）。
  const s12 = [{ x: 31.9, y: 31.3 }, { x: 47, y: 44.4 }, { x: 57, y: 30.9 }, { x: 51.6, y: 36.7 }];
  const out12 = matchTemplate(s12, { weights: [0.25, 1, 1, 1], rowPriors: [[1, 3]], rowVariants: [[4]], lenientDepthJudgment: true, excluded: [0] });
  assert.equal(out12.confident, false);
  assert.notEqual(out12.templateId, "diagonal-l-4");
  // studio-01 22.5 秒：2 号靠旧位置顶上，剩下 3 个有把握的人。不排除，仍是一排，2 号仍在最左。
  const s15 = [{ x: 43.6, y: 36.9 }, { x: 36.5, y: 38.1 }, { x: 51.6, y: 37.4 }, { x: 58.4, y: 41.2 }];
  const out15 = matchTemplate(s15, { weights: [1, 0.25, 0.6, 1], rowPriors: [[4]], lenientDepthJudgment: true, excluded: [1] });
  assert.equal(out15.templateId, "row-4");
  assert.equal(out15.confident, true);
  assert.deepEqual(out15.assignment, [1, 0, 2, 3]);
});

test("B4 返工 1：被排除的人放进空槽位时保住他和有把握的人原来的左右顺序（未命名编舞 151.9–156.7：4、3、1、2、5）", () => {
  // 2 号靠旧位置顶上（x 63.3，在 1 号 48.3 和 5 号 75.7 之间）。
  const order = (out: ReturnType<typeof matchTemplate>) => {
    const slots = generateTemplate(out.templateId, 5)!;
    return [0, 1, 2, 3, 4].sort((a, b) => slots[out.assignment[a]].x - slots[out.assignment[b]].x).map((i) => i + 1);
  };
  const rowOptions = { weights: [1, 0.25, 1, 1, 1], rowPriors: [[1, 3, 1]], rowVariants: [[1, 1, 2, 1], [1, 4], [1, 2, 2]], excluded: [1] };
  // 按深度配准那一遍：只按「其余人偏差最小 + 离旧位置最近」时，其余人连着占前四格、2 号被放到 5 号右边（改前的错）。
  const byDepth = [{ x: 48.3, y: 68.1 }, { x: 63.3, y: 73.6 }, { x: 34.8, y: 82.1 }, { x: 18.5, y: 108.5 }, { x: 75.7, y: 50.8 }];
  const depthMatch = matchTemplate(byDepth, { ...rowOptions, lenientDepthJudgment: true });
  assert.equal(depthMatch.templateId, "diagonal-l-5");
  assert.deepEqual(order(depthMatch), [4, 3, 1, 2, 5]);
  // 舞台坐标配准那一遍（这一段最后用的是它）。
  const byStage = [{ x: 48.3, y: 71.8 }, { x: 63.3, y: 74.4 }, { x: 34.8, y: 82.8 }, { x: 18.5, y: 99.7 }, { x: 75.7, y: 55.3 }];
  const stageMatch = matchTemplate(byStage, rowOptions);
  assert.equal(stageMatch.confident, true);
  assert.deepEqual(order(stageMatch), [4, 3, 1, 2, 5]);
});

test("B4 只排除一个人时逐个试他占哪一格：其余人整组能平移时空位不落错边（一排 5 人，2 号旧位置在最左）", () => {
  const pts = [{ x: 43.6, y: 36.9 }, { x: 36.5, y: 38.1 }, { x: 51.6, y: 37.4 }, { x: 58.4, y: 41.2 }, { x: 65.6, y: 39 }];
  const out = matchTemplate(pts, { weights: [1, 0.25, 1, 1, 1], rowPriors: [[5]], lenientDepthJudgment: true, excluded: [1] });
  assert.equal(out.templateId, "row-5");
  assert.deepEqual(out.assignment, [1, 0, 2, 3, 4]);
});

test("B4 返工 1 真实数据回归：未命名编舞 151.9–156.7 斜线是 4、3、1、2、5；studio-01 12.0–14.1 是自由队形、15.8–27.0 仍是一排", (t) => {
  const phone7 = path.join(os.homedir(), "Downloads", "未命名编舞.dance");
  const studio01 = path.resolve(process.cwd(), ".workflow/formation-quality/work-b/studio-01.dance");
  if (!fs.existsSync(phone7) || !fs.existsSync(studio01)) {
    skipMissing(t, `${phone7} / ${studio01}`, "没有对应片段");
    return;
  }
  const leftToRight = (seg: { dancers: Array<{ id: number; x: number }> }) => [...seg.dancers].sort((a, b) => a.x - b.x).map((d) => d.id);
  const seg152 = replayDanceFile(phone7).segments.find((s) => Math.abs(s.startTime - 151.9) <= 0.3 && Math.abs(s.endTime - 156.7) <= 0.3)!;
  assert.equal(seg152.templateId, "diagonal-l-5");
  assert.deepEqual(leftToRight(seg152), [4, 3, 1, 2, 5]);
  const s01 = replayDanceFile(studio01).segments;
  assert.equal(s01.find((s) => Math.abs(s.startTime - 12.0) <= 0.3 && Math.abs(s.endTime - 14.1) <= 0.3)?.templateId, "free");
  const row = s01.find((s) => Math.abs(s.startTime - 15.8) <= 0.3 && Math.abs(s.endTime - 27.0) <= 0.3)!;
  assert.equal(row.templateId, "row-4");
  assert.deepEqual(leftToRight(row), [2, 1, 3, 4]);
});

test("B4 withRegularShapes：靠旧位置顶上超过 1 秒的人不参与配对，队形标待确认（occluded）", () => {
  assert.equal(LOST_EXCLUDE_SECONDS, 1);
  const xs = [500, 800, 1100, 1400, 1700];
  // 0–1.9 秒在走（不算站定），4 号只在 0–0.5 秒有编号；2.0–5.0 秒站定，4 号一直靠 0.5 秒的旧位置顶上（> 1 秒）。
  const frames = Array.from({ length: 51 }, (_, k) => {
    const t = k / 10;
    const ids = t < 0.55 ? [1, 2, 3, 4, 5] : [1, 2, 3, 5];
    return frameOf(t, ids.map((id) => [id, { x: xs[id - 1], bottom: id % 2 ? 900 : 760 }] as [number, Box]));
  });
  const raw = buildAutoFormationAnalysisRun({
    frames, expectedPeople: 5, sampleFps: 10, maxFormations: 10, minStableSeconds: 1.5, calibration: null,
    platform: "ios", model: "test", engine: "coreml", targetPoints: [], maxHeldDancers: 1, clampToStage: true,
    frameMotion: (t) => ({ hold: t < 1.95 ? null : 0, calmness: 0.1 }),
  });
  assert.equal(raw.segments.length, 1);
  assert.equal(raw.formations[0].dancers.find((d) => d.id === 4)?.trackingState, "lost");
  const run = withRegularShapes(raw, undefined, null);
  const formation = run.formations[0];
  assert.equal(formation.needsReview, true);
  assert.deepEqual(formation.reviewReasons?.find((reason) => reason.kind === "occluded")?.dancerIds, [4]);
  assert.equal(run.segments[0].reviewReasons?.some((reason) => reason.kind === "occluded" && reason.dancerIds.includes(4)), true);
});

// ── C1 ─────────────────────────────────────────────────────────────

/** 3 人，2 号在 1.0–4.0 秒没编号；他的框一直在（x 从 800 慢慢走到 900）。extra(t) 给某些帧加别的框。 */
function eliminationScene(options: {
  box2?: (t: number) => Box | null;
  extra?: (t: number) => Box[];
  missing3?: (t: number) => boolean;
  labelled2After?: number;
} = {}): NativePoseFrameDetection[] {
  const box2 = options.box2 ?? ((t: number) => ({ x: 800 + 25 * t, bottom: 900 }));
  return Array.from({ length: 51 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 400, bottom: 900 };
    const three: Box = { x: 1300, bottom: 900 };
    const two = box2(t);
    const labelledTwo = t < 0.95 || t > (options.labelled2After ?? 4.05);
    const labelled: Array<[number, Box]> = [[1, one]];
    if (labelledTwo && two) labelled.push([2, two]);
    if (!options.missing3?.(t)) labelled.push([3, three]);
    const boxes = [one, three, ...(two ? [two] : []), ...(options.extra?.(t) ?? [])];
    return frameOf(t, labelled, boxes);
  });
}

test("C1 整段排除法：恰好缺 1 号、恰好 1 个没编号的强框、逐帧接得上，整条补上（不再只补 1 秒）", () => {
  const out = fillUnlabelledByElimination(eliminationScene(), 3);
  for (const t of [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]) assert.ok(guessed(at(out, t), 2), `${t} 秒应补上 2 号`);
  assert.equal(guessed(at(out, 2.5), 2)!.bbox.x1, bboxOf({ x: 800 + 25 * 2.5, bottom: 900 }).x1);
  assert.equal(at(out, 2.5).needsReview, false);
});

test("C1 截断：缺 2 人、多出第二个没编号的框处不补；分数不够、框太小、和别人叠着的帧不补", () => {
  const twoMissing = fillUnlabelledByElimination(eliminationScene({ missing3: (t) => t >= 2.0 && t <= 2.2 }), 3);
  assert.equal(guessed(at(twoMissing, 2.1), 2), undefined, "缺 2 人");
  assert.ok(guessed(at(twoMissing, 1.5), 2) && guessed(at(twoMissing, 3.0), 2));
  const extraBox = fillUnlabelledByElimination(eliminationScene({ extra: (t) => (t >= 2.0 && t <= 2.2 ? [{ x: 1700, bottom: 880 }] : []) }), 3);
  assert.equal(guessed(at(extraBox, 2.1), 2), undefined, "多出第二个没编号的框");
  const weak = fillUnlabelledByElimination(eliminationScene({ box2: (t) => ({ x: 800, bottom: 900, score: t >= 2 && t <= 2.2 ? 0.7 : 0.95 }) }), 3);
  assert.equal(guessed(at(weak, 2.1), 2), undefined, "分数 < 0.8");
  const small = fillUnlabelledByElimination(eliminationScene({ box2: (t) => ({ x: 800, bottom: 900, h: t >= 2 && t <= 2.2 ? 150 : 300 }) }), 3);
  assert.equal(guessed(at(small, 2.1), 2), undefined, "框高不到中位框高的 0.7 倍");
  const overlap = fillUnlabelledByElimination(eliminationScene({ box2: (t) => ({ x: t >= 2 && t <= 2.2 ? 450 : 800, bottom: 900 }) }), 3);
  assert.equal(guessed(at(overlap, 2.1), 2), undefined, "和 1 号的框 IoU > 0.3");
});

test("C1 中断超过 0.3 秒另起一条；某一条的头尾 1 秒内有他的真实编号、却远到走不过去，这一条整条不补", () => {
  // 2 号真实编号到 0.9 秒（x 800）；1.0–1.5 秒没编号的框在 800（接得上）；1.6–1.9 秒框没了（中断 0.4 秒）；
  // 2.0–2.5 秒又有一个没编号的框在 800，可 3.0 秒起 2 号真实编号在 1800（0.5 秒走 1000 像素，走不过去）。
  const frames = Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 400, bottom: 900 };
    const three: Box = { x: 1300, bottom: 900 };
    const labelled: Array<[number, Box]> = [[1, one], [3, three]];
    const boxes = [one, three];
    if (t < 0.95) labelled.push([2, { x: 800, bottom: 900 }]);
    if (t > 2.95) labelled.push([2, { x: 1800, bottom: 900 }]);
    if (t < 0.95 || (t > 0.95 && t < 1.55) || (t > 1.95 && t < 2.55) || t > 2.95) boxes.push({ x: t > 2.95 ? 1800 : 800, bottom: 900 });
    return frameOf(t, labelled, boxes);
  });
  const out = fillUnlabelledByElimination(frames, 3);
  assert.ok(guessed(at(out, 1.0), 2) && guessed(at(out, 1.5), 2), "前一条接得上 0.9 秒的真实位置");
  assert.equal(guessed(at(out, 2.0), 2), undefined, "后一条和 3.0 秒的真实位置矛盾，整条不补");
  assert.equal(guessed(at(out, 2.5), 2), undefined);
});

test("审查 1-必须改 2：框数不等于人数的帧不补——号借了旧框的人，他没编号的真框不会被补给被挡住的人", () => {
  // 3 人。2 号 0.0 秒以后被挡（没有框），3.5 秒回来。3 号 1.0–2.0 秒往右跑（每秒 600 像素 = 2 人高），这段他的号借的是
  // 0.2 秒前的旧框，自己的真框没编号：这几帧只有 2 个框（1 号、3 号真框），3 号真框是唯一没编号的框。
  // 旧做法（去掉了「框数 = 人数」）会把 1.2–2.0 秒 3 号的真框整条补成 2 号（2 号离上次真实编号已超过 1 秒，首尾也不查）。
  const x3 = (t: number) => (t < 1 ? 1000 : t <= 2 ? 1000 + 600 * (t - 1) : 1600);
  const frames = Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 400, bottom: 900 };
    const three: Box = { x: x3(t), bottom: 900 };
    const twoBack = t < 0.05 || t > 3.45;
    const labelled: Array<[number, Box]> = [[1, one], [3, t > 0.95 && t < 2.05 ? { x: x3(t - 0.2), bottom: 900 } : three]];
    if (twoBack) labelled.push([2, { x: 900, bottom: 900 }]);
    return frameOf(t, labelled, [one, three, ...(twoBack ? [{ x: 900, bottom: 900 }] : [])]);
  });
  const out = fillUnlabelledByElimination(frames, 3);
  for (const t of [1.2, 1.5, 2.0]) assert.equal(guessed(at(out, t), 2), undefined, `${t} 秒：3 号的真框不补给 2 号`);
});

test("审查 1-必须改 2：远处的单帧误检不补；连成一条但离他上次真实编号（超过 1 秒前）远到走不过去，也不补", () => {
  // 3 人（人高 300 像素）。2 号真实编号到 0.0 秒（x 300，最左），之后被挡；3.5 秒回到 x 300。
  // flash(t) 给那几帧一个没编号的强框（框数仍 = 人数）。
  const sceneWith = (flash: (t: number) => Box | null) => Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 700, bottom: 900 };
    const three: Box = { x: 1300, bottom: 900 };
    const labelled: Array<[number, Box]> = [[1, one], [3, three]];
    const boxes = [one, three];
    if (t < 0.05 || t > 3.45) {
      labelled.push([2, { x: 300, bottom: 900 }]);
      boxes.push({ x: 300, bottom: 900 });
    } else {
      const extra = flash(t);
      if (extra) boxes.push(extra);
    }
    return frameOf(t, labelled, boxes);
  });
  // 1.1 秒最右 x 1800 闪出 1 帧（分数 0.9）：离上次真实编号 1.1 秒、5 个人高。旧做法只查前后 1 秒，照补。
  const single = fillUnlabelledByElimination(sceneWith((t) => (Math.abs(t - 1.1) < 0.02 ? { x: 1800, bottom: 900, score: 0.9 } : null)), 3);
  assert.equal(guessed(at(single, 1.1), 2), undefined, "单帧成不了链");
  // 1.1–1.5 秒最右连着 5 帧：链首离 0.0 秒的真实编号 1500 像素 > (0.5 + 2.5 × 1.1) × 300 = 975 像素，走不过去。
  const far = fillUnlabelledByElimination(sceneWith((t) => (t > 1.05 && t < 1.55 ? { x: 1800, bottom: 900 } : null)), 3);
  for (const t of [1.1, 1.3, 1.5]) assert.equal(guessed(at(far, t), 2), undefined, `${t} 秒：走不过去，整条不补`);
  // 对照：同样 5 帧在 x 600（离上次真实编号 300 像素）就补上。
  const close = fillUnlabelledByElimination(sceneWith((t) => (t > 1.05 && t < 1.55 ? { x: 600, bottom: 900 } : null)), 3);
  for (const t of [1.1, 1.3, 1.5]) assert.ok(guessed(at(close, t), 2), `${t} 秒：走得到，补上`);
  // 只有 4 帧（1.1–1.4）：不够 5 帧，不补。
  const short = fillUnlabelledByElimination(sceneWith((t) => (t > 1.05 && t < 1.45 ? { x: 600, bottom: 900 } : null)), 3);
  assert.equal(guessed(at(short, 1.2), 2), undefined, "4 帧不够一条");
});

test("C1 回放路径也重跑整段排除法：未命名编舞(5) 4 号在 27.5–33.2、35.3–41.8 秒都补上了号", (t) => {
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "卡 5 补号由片段测试（realDataFixtures.test.ts）守着");
    return;
  }
  const raw = JSON.parse(fs.readFileSync(dancePath, "utf8"));
  const frames: NativePoseFrameDetection[] = [...raw.autoAnalysis.frames].sort((a, b) => a.timestamp - b.timestamp);
  const has4 = (list: NativePoseFrameDetection[], from: number, to: number) => list
    .filter((frame) => frame.timestamp >= from - 1e-6 && frame.timestamp <= to + 1e-6)
    .every((frame) => frame.persons.some((person) => person.targetDancerId === 4));
  assert.equal(has4(frames, 27.5, 33.2), false, "存着的帧里 27.5 秒以后 4 号没编号");
  const refilled = refillEliminationForReplay(frames, raw.autoAnalysis.expectedPeople);
  // 26.5–27.4 秒是文件里原有的 1 秒版补号；27.6 秒一帧和 33.3–35.2 秒 4 号的框和别人叠着（IoU 0.30–0.50）、
  // 42.1 秒起缺 2 人，按规矩不补。审查第 1 轮必须改 2 恢复「框数 = 人数」后：41.9–42.0 秒只有 4 个框
  // （5 号的号借的是 41.8 秒的旧框），这两帧也不补。
  const share = (list: NativePoseFrameDetection[], from: number, to: number) => {
    const sel = list.filter((frame) => frame.timestamp >= from - 1e-6 && frame.timestamp <= to + 1e-6);
    return sel.filter((frame) => frame.persons.some((person) => person.targetDancerId === 4)).length / sel.length;
  };
  assert.ok(share(refilled, 27.5, 33.2) > 0.95, `27.5–33.2：${share(refilled, 27.5, 33.2)}`);
  assert.equal(has4(refilled, 35.3, 41.8), true);
  assert.equal(has4(refilled, 41.9, 41.9) || has4(refilled, 42.0, 42.0), false, "41.9–42.0 秒框数不等于人数，不补");
  assert.equal(has4(refilled, 33.4, 33.4), false);
  assert.ok(guessed(at(refilled, 38.0), 4), "补出来的号用 GUESSED 可信度");
});

// ── D1 ─────────────────────────────────────────────────────────────

/** 一路纵队 0–3 秒（纵队线 x = 960），3 秒后散开。twoBottom：2 号散开后第一次露面的框底（缺省 905）。 */
function columnScene(twoBottom = 905): NativePoseFrameDetection[] {
  return Array.from({ length: 61 }, (_, k) => {
    const t = k / 10;
    const labelled: Array<[number, Box]> = [];
    if (t <= 3) {
      labelled.push([3, { x: 960, bottom: 900, h: 400 }]); // 领头人，一直看得见
      if (t >= 1 && t < 2.2) labelled.push([1, { x: 990, bottom: 880, h: 400 }]); // 探身 1.2 秒（40%）
    } else {
      labelled.push([3, { x: 960, bottom: 900, h: 400 }]);
      labelled.push([1, { x: 700, bottom: 880, h: 400 }]);
      // 2 号散开时第一次露面就在纵队线附近、框底比领头人还低 5 像素（量偏了，或者套在了别人身上）。
      labelled.push([2, { x: 1100, bottom: twoBottom, h: 400 }]);
    }
    return frameOf(t, labelled);
  });
}

test("D1 领头人约束：一直看得见、框底最低的人排最前，推出来的人不许排到他前面（审查第 2 轮 S17：只有领头人约束排得出 [3, 2, 1]）", () => {
  // 2 号散开后第一次露面框底 930，比领头人 3 号（900）低 30 像素，超出平手容差（3% × 中位框高 400 = 12）：
  // 平手规则管不到，只按框底排是 [2, 3, 1]；只有领头人约束能把推出来的 2 号挪到 3 号后面。
  // （原来用的框底 905 只差 5 像素，平手规则就把 3 号换到前面，撤掉领头人约束照样通过。）
  const frames = columnScene(930);
  const detail = columnFeetDetail(frames, 0, 3, [1, 2, 3]);
  assert.equal(detail.entries.get(2)?.feet, 930);
  assert.equal(detail.entries.get(2)?.inferred, true);
  assert.ok(930 - 900 >= COLUMN_TIE_HEIGHT_SHARE * detail.height, `框底差 30 超出平手容差 ${COLUMN_TIE_HEIGHT_SHARE * detail.height}`);
  const order = columnOrderOf(frames, 0, 3, [1, 2, 3]);
  assert.equal(order.leader, 3);
  assert.deepEqual(order.order, [3, 2, 1]);
  assert.deepEqual(order.inferred, [2]);
  assert.deepEqual(order.unknown, []);
});

test("D1 平手：框底差不到 3% 中位框高算平手，纵队期间看得见的帧多的排前面", () => {
  assert.equal(COLUMN_TIE_HEIGHT_SHARE, 0.03);
  const frames = Array.from({ length: 31 }, (_, k) => {
    const t = k / 10;
    const labelled: Array<[number, Box]> = [[1, { x: 960, bottom: 900, h: 400 }]];
    if (t < 1.2) labelled.push([2, { x: 1000, bottom: 908, h: 400 }]); // 只露 40%，框底低 8 像素（< 12 = 3% × 400）
    labelled.push([3, { x: 940, bottom: 800, h: 400 }]);
    return frameOf(t, labelled);
  });
  assert.deepEqual(columnOrderOf(frames, 0, 3, [1, 2, 3]).order, [1, 2, 3]);
});

test("D1 露面推断不收借来的框、不收和别的已编号人 IoU > 0.5 的框", () => {
  const base = columnScene();
  // 3.1 秒：2 号的框是借来的（候选框里没有它），框底 950；3.2–3.4 秒：2 号的框和 3 号几乎重合（一人两个号），框底 960；
  // 3.5 秒起才是 2 号自己的框（框底 905）。
  const frames = base.map((frame) => {
    if (Math.abs(frame.timestamp - 3.1) < 0.02) {
      const persons = frame.persons.map((p) => p.targetDancerId === 2 ? personOf(2, { x: 1100, bottom: 950, h: 400 }) : p);
      return { ...frame, persons, detectionCandidates: frame.detectionCandidates!.filter((c) => Math.abs(c.bbox.y2 - 905) > 1) };
    }
    if (frame.timestamp > 3.15 && frame.timestamp < 3.45) {
      return { ...frame, persons: frame.persons.map((p) => p.targetDancerId === 2 ? personOf(2, { x: 965, bottom: 960, h: 400 }) : p),
        detectionCandidates: [...frame.detectionCandidates!, { confidence: 0.9, keypoints: [], bbox: bboxOf({ x: 965, bottom: 960, h: 400 }), footPoint: { x: 965, y: 960 } }] };
    }
    return frame;
  });
  const borrowedFrame = at(frames, 3.1);
  assert.equal(isBorrowedBox(borrowedFrame.persons.find((p) => p.targetDancerId === 2)!, borrowedFrame), true);
  assert.equal(isBorrowedBox(at(frames, 3.5).persons.find((p) => p.targetDancerId === 2)!, at(frames, 3.5)), false);
  // 推断只用 3.5 秒起 2 号自己的框（框底 905），不是借来的 950、也不是套在 3 号身上的 960。
  const entry = columnFeetDetail(frames, 0, 3, [1, 2, 3]).entries.get(2)!;
  assert.equal(entry.inferred, true);
  assert.equal(entry.feet, 905);
  assert.deepEqual(columnOrderOf(frames, 0, 3, [1, 2, 3]).order, [3, 2, 1]);
});

/**
 * 审查第 2 轮 B1（S7）：一路纵队从真实流水线出发（assembleFormationRunStages：frameMotionOf 自己判纵队 →
 * buildAutoFormationAnalysisRun → 合并 → withRegularShapes）。4 人：0–2.9 秒一字排开；3.0–6.0 秒一路纵队，1 号在最前一直看得见，
 * lean(t) 是这一帧探身露面的人；6.1–9.0 秒散开到 after 的位置。
 */
function columnPipelineScene(
  lean: (t: number) => [number, Box] | null,
  after: Record<number, number> = { 1: 500, 2: 800, 3: 1100, 4: 1400 },
): NativePoseFrameDetection[] {
  return Array.from({ length: 91 }, (_, k) => {
    const t = k / 10;
    if (t < 2.95) return frameOf(t, [1, 2, 3, 4].map((id): [number, Box] => [id, { x: [500, 800, 1100, 1400][id - 1], bottom: 900 }]));
    if (t > 6.05) return frameOf(t, [1, 2, 3, 4].map((id): [number, Box] => [id, { x: after[id], bottom: 900 }]));
    const out = lean(t);
    return frameOf(t, [[1, { x: 960, bottom: 950 }], ...(out ? [out] : [])]);
  });
}
const columnPipelineRun = (frames: NativePoseFrameDetection[]) => assembleFormationRunStages({
  frames, expectedPeople: 4, sampleFps: 10, maxFormations: MAX_FORMATIONS, minStableSeconds: 1.5, calibration: null,
  platform: "ios", model: "test", engine: "coreml", targetPoints: [],
});
/** 2、3、4 号轮流探身各露 1 秒：纵队里人人看得见。 */
const everyoneLeans = (t: number): [number, Box] =>
  t < 3.95 ? [2, { x: 1010, bottom: 900 }] : t < 4.95 ? [3, { x: 1010, bottom: 860 }] : [4, { x: 1010, bottom: 820 }];
/** 只有 2、3 号探身：4 号纵队里一直看不见。 */
const fourStaysHidden = (t: number): [number, Box] => t < 4.45 ? [2, { x: 1010, bottom: 900 }] : [3, { x: 1010, bottom: 860 }];
const columnOf = (run: AutoFormationAnalysisRun) => {
  const segment = run.segments.find((item) => item.stacked)!;
  return { segment, formation: run.formations.find((item) => item.formationId === segment.linkedFormationId)! };
};

test("审查 2-B1（S7）：真实流水线生成的一路纵队，人人看得见就不待确认（纵队段原有的待确认恒为真，一列不再和它取或）", () => {
  const { mergedRun, run } = columnPipelineRun(columnPipelineScene(everyoneLeans));
  // 合并后的纵队段 needsReview 恒为 true（groupToSegment 里 stacked、纵队里有人看不见 heldDancers > 0）：取或就成了恒真。
  assert.equal(mergedRun.segments.find((item) => item.stacked)?.needsReview, true);
  const { segment, formation } = columnOf(run);
  assert.equal(formation.templateId, "column-4");
  const column = columnOrderOf(run.frames, segment.startTime, segment.endTime, [1, 2, 3, 4], run.sampleFps);
  assert.deepEqual([column.inferred, column.unknown], [[], []]);
  assert.equal(formation.needsReview, false);
  assert.equal(formation.reviewReasons, undefined);
  assert.equal(segment.needsReview, false);
  assert.equal(segment.reviewReasons, undefined);
});

test("审查 2-B1（S7）：一列里有人是推出来的 → 待确认，原因 occluded 写他；推不出来的人记 whole（复核页说「一直被挡住」）", () => {
  // 4 号纵队里一直看不见，散开后第一次露面就在纵队线附近（x 1100）：推出来的。
  const inferred = columnOf(columnPipelineRun(columnPipelineScene(fourStaysHidden, { 1: 500, 2: 800, 3: 1400, 4: 1100 })).run);
  assert.equal(inferred.formation.templateId, "column-4");
  assert.equal(inferred.formation.needsReview, true);
  assert.deepEqual(inferred.formation.reviewReasons, [{ kind: "occluded", dancerIds: [4] }]);
  assert.equal(describeReviewReason(inferred.formation.reviewReasons), "4 号当时被挡住了，位置是按相邻时刻补的，请核对一下。");
  assert.equal(inferred.segment.needsReview, true);
  assert.deepEqual(inferred.segment.reviewReasons, inferred.formation.reviewReasons);
  // 4 号前后露面都离纵队线很远（x 1400）：推不出来，排在最后。
  const unknown = columnOf(columnPipelineRun(columnPipelineScene(fourStaysHidden)).run);
  assert.equal(unknown.formation.needsReview, true);
  assert.deepEqual(unknown.formation.reviewReasons, [{ kind: "occluded", dancerIds: [4], whole: true, wholeDancerIds: [4] }]);
  assert.equal(describeReviewReason(unknown.formation.reviewReasons), "4 号一直被挡住，站位可能不准，请核对一下。");
  assert.equal([...unknown.formation.dancers].sort((a, b) => b.y - a.y).slice(-1)[0]?.id, 4);
});

test("审查 2-B1（S7）+ 审查 1-必须改 3：一列以外的原因（排除法补号）照样待确认、原因写得出来，不被「纵队里都看得见」洗掉", () => {
  const frames = columnPipelineScene(everyoneLeans).map((frame) => frame.timestamp > 2.95 && frame.timestamp < 6.05
    ? { ...frame, persons: frame.persons.map((p) => p.targetDancerId === 2 ? { ...p, identityConfidence: GUESSED_IDENTITY_CONFIDENCE } : p) }
    : frame);
  const { segment, formation } = columnOf(columnPipelineRun(frames).run);
  assert.equal(formation.templateId, "column-4");
  assert.equal(formation.needsReview, true);
  assert.deepEqual(formation.reviewReasons, [{ kind: "identity", dancerIds: [2] }]);
  assert.equal(describeReviewReason(formation.reviewReasons), "2 号当时没认准，编号或站位是推断的，请核对一下。");
  assert.equal(segment.needsReview, true);
  assert.deepEqual(segment.reviewReasons, formation.reviewReasons);
});

test("审查 1-建议 5：columnFeetDetail 不收 lost 的人和没有框的人（旧格式帧没有候选框，借框判不出来）", () => {
  // 不带候选框的旧格式：2 号 0–3 秒一直是 lost（沿用旧框，框底 990，比领头人还低）；3 号 1–2 秒有一帧没有框。
  const frames = columnScene().map((frame) => {
    const { detectionCandidates: _dropped, ...old } = frame;
    const persons = old.persons.map((p) => p.targetDancerId === 2 && frame.timestamp <= 3
      ? personOf(2, { x: 970, bottom: 990, h: 400 }, { trackingState: "lost" }) : p);
    if (frame.timestamp <= 3 && !persons.some((p) => p.targetDancerId === 2)) persons.push(personOf(2, { x: 970, bottom: 990, h: 400 }, { trackingState: "lost" }));
    if (Math.abs(frame.timestamp - 1.5) < 0.02) persons.push({ ...personOf(3, { x: 960, bottom: 900, h: 400 }), bbox: undefined } as unknown as NativePosePerson);
    return { ...old, persons };
  });
  const detail = columnFeetDetail(frames, 0, 3, [1, 2, 3]);
  // lost 的 2 号不算纵队里露面；他靠散开后露面推出来（框底 905），不会因为 990 的旧框排到最前。
  assert.equal(detail.entries.get(2)?.inferred, true);
  assert.equal(detail.entries.get(2)?.feet, 905);
  assert.equal(detail.entries.get(3)?.feet, 900, "没有框的那一条不进中位数");
  assert.equal(columnOrderOf(frames, 0, 3, [1, 2, 3]).order[0], 3);
});

test("D1 真实数据回归：未命名编舞(5) 卡 3（10.3–13.0 一列）3 号在最前，标待确认、有原因（审查第 2 轮 B1）", (t) => {
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "卡 3 一列由片段测试（realDataFixtures.test.ts）守着");
    return;
  }
  const report = replayDanceFile(dancePath);
  const column = report.segments.find((s) => Math.abs(s.startTime - 10.3) <= 0.3 && Math.abs(s.endTime - 13.0) <= 0.3)!;
  assert.equal(column.templateId, "column-5");
  const front = [...(column.dancers ?? [])].sort((a, b) => b.y - a.y)[0];
  assert.equal(front.id, 3);
  assert.equal(column.needsReview, true);
  // 2、4、5 号纵队里没露面、位置是推出来的：原因 occluded 写他们（复核页「多名舞者当时被挡住了」）。
  assert.deepEqual(column.reviewReasons, [{ kind: "occluded", dancerIds: [2, 4, 5] }]);
});

// ── 真实数据：派活单 B 验收 1 ─────────────────────────────────────────

test("B 单真实数据回归：未命名编舞(5) 卡 5 / 9+10 / 15+16 是前三后二、卡 20 是前二后三，卡 19 仍是 2-1-2 outer", (t) => {
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    // 审查第 2 轮 C4：9+10、15+16、卡 19、卡 20 也有片段了。
    skipMissing(t, dancePath, "卡 5、9+10、15+16、卡 19、卡 20 由片段测试（realDataFixtures.test.ts）守着" +
      "（卡 20 在片段上靠片段自己估的地面，和整曲一致但对裁剪窗口敏感）；认可卡 4（19.4–24.8 前二后三）、卡 11（115.0–117.1 V 字）只有整曲文件才守");
    return;
  }
  const report = replayDanceFile(dancePath);
  const find = (start: number, end: number) => report.segments.find((s) => Math.abs(s.startTime - start) <= 0.3 && Math.abs(s.endTime - end) <= 0.3);
  const card5 = report.segments.find((s) => s.startTime <= 37.6 && s.endTime >= 41.4);
  assert.equal(card5?.templateId, "rows-3-2", "原卡 5");
  // 前排 1、3、4，后排 5、2（画面核对：.workflow/formation-quality/research-rootcause.json 卡 5）。
  // 整队跟随视频，可以两排都站在舞台后半边。
  // D10m 改（清单 #5，A 类）：旧期望按 d.y 完全相等分组得 [[1, 3, 4], [2, 5]]（模板拉平同排 y）。
  // 与主人原则冲突：排内整理保留同排适度起伏，不再把同排人的 y 拉成完全相等。
  // 新期望：templateId 仍 rows-3-2，成员仍 1–5，前排 1、3、4 每人 y 都严格大于后排 2、5 每人 y。
  const dancers = card5!.dancers!;
  assert.deepEqual(dancers.map(d => d.id).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  const frontY = [1, 3, 4].map(id => dancers.find(d => d.id === id)!.y);
  const backY = [2, 5].map(id => dancers.find(d => d.id === id)!.y);
  assert.ok(Math.min(...frontY) > Math.max(...backY), `前排 [1,3,4] y=${JSON.stringify(frontY)} 应全部大于后排 [2,5] y=${JSON.stringify(backY)}`);
  assert.equal(card5!.dancers!.find((d) => d.id === 4)?.trackingState !== "lost", true, "4 号有编号，不是旧位置");
  assert.equal(find(92.3, 99.0)?.templateId, "rows-3-2", "原卡 9+10");
  assert.equal(find(146.6, 156.6)?.templateId, "rows-3-2", "原卡 15+16");
  assert.equal(find(187.5, 189.5)?.templateId, "rows-2-3", "原卡 20");
  assert.equal(find(179.1, 186.1)?.templateId, "rows-2-1-2-outer", "原卡 19");
  assert.equal(find(19.4, 24.8)?.templateId, "rows-2-3", "认可卡 4 仍是前 2 后 3");
  assert.equal(find(115.0, 117.1)?.templateId, "v-5", "认可卡 11 仍是 V 字");
});

test("派活单 A 看图认可的结果不退回：未命名编舞(4)、未命名编舞(3)（合并挑代表段仍用严格口径认形状）", (t) => {
  const downloads = path.join(os.homedir(), "Downloads");
  const file4 = process.env.ITZY4_DANCE ?? path.join(downloads, "未命名编舞(4).dance");
  const file3 = process.env.DITTO3_DANCE ?? path.join(downloads, "未命名编舞(3).dance");
  if (!fs.existsSync(file4) || !fs.existsSync(file3)) {
    skipMissing(t, `${file4} / ${file3}`, "没有对应片段");
    return;
  }
  const check = (file: string, expected: Array<[number, number, number, string]>) => {
    const segs = replayDanceFile(file).segments;
    for (const [start, end, rep, templateId] of expected) {
      const hit = segs.find((s) => Math.abs(s.startTime - start) <= 0.3 && Math.abs(s.endTime - end) <= 0.3);
      assert.ok(hit, `${path.basename(file)} ${start}–${end} 不见了`);
      assert.equal(hit!.templateId, templateId, `${path.basename(file)} ${start}–${end}`);
      assert.ok(Math.abs(hit!.representativeTime - rep) < 0.05, `${path.basename(file)} ${start}–${end} 代表时刻 ${hit!.representativeTime}`);
    }
  };
  check(file4, [[26.5, 30.6, 28.8, "inverted-v-5"], [66.8, 70.0, 69.4, "rows-2-3"], [166.3, 177.9, 167.3, "rows-2-3"]]);
  // 40.1–49.4：放宽口径下 40.1–45.9 那一截（42.2 秒）也认得出前 2 后 3，挑段会换成它，2-1-2 就没了。
  check(file3, [[15.1, 20.5, 16.3, "rows-2-1-2-outer"], [40.1, 49.4, 46.8, "rows-2-1-2-outer"], [94.4, 99.4, 94.9, "rows-1-2-2"], [100.5, 106.2, 101.7, "diagonal-l-5"]]);
});

// ── 审查第 2 轮 B 块（认人和分段）──────────────────────────────────────

test("审查 2-B3（S8）：段上的待确认都写得出原因——靠旧位置顶上、排除法补号、超过一半的帧编号是推断的，记成 identity；纵队里看不见的人不记", () => {
  const xs = [500, 800, 1100, 1400, 1700];
  const build = (edit: (t: number, persons: NativePosePerson[]) => NativePosePerson[], motion: Partial<FrameMotion> = {}) => {
    const frames = Array.from({ length: 41 }, (_, k) => {
      const t = k / 10;
      const frame = frameOf(t, [1, 2, 3, 4, 5].map((id): [number, Box] => [id, { x: xs[id - 1], bottom: id % 2 ? 900 : 760 }]));
      return { ...frame, persons: edit(t, frame.persons) };
    });
    return buildAutoFormationAnalysisRun({
      frames, expectedPeople: 5, sampleFps: 10, maxFormations: 10, minStableSeconds: 1.5, calibration: null,
      platform: "ios", model: "test", engine: "coreml", targetPoints: [], maxHeldDancers: 1, clampToStage: true,
      frameMotion: () => ({ hold: 0, calmness: 0.1, ...motion }),
    });
  };
  const only = (run: AutoFormationAnalysisRun) => {
    assert.equal(run.segments.length, 1);
    assert.deepEqual(run.formations[0].reviewReasons, run.segments[0].reviewReasons);
    return run.segments[0];
  };
  // 4 号 1.0–1.4 秒没编号，靠旧位置顶上。
  const held = only(build((t, persons) => (t >= 1.0 && t <= 1.4 ? persons.filter((p) => p.targetDancerId !== 4) : persons)));
  assert.equal(held.needsReview, true);
  assert.deepEqual(held.reviewReasons, [{ kind: "identity", dancerIds: [4] }]);
  // 2 号 2.0–2.4 秒是排除法补的。
  const guessedRun = only(build((t, persons) => persons.map((p) =>
    p.targetDancerId === 2 && t >= 2.0 && t <= 2.4 ? { ...p, identityConfidence: GUESSED_IDENTITY_CONFIDENCE } : p)));
  assert.deepEqual(guessedRun.reviewReasons, [{ kind: "identity", dancerIds: [2] }]);
  assert.equal(describeReviewReason(guessedRun.reviewReasons), "2 号当时没认准，编号或站位是推断的，请核对一下。");
  // 3 号 1.5–4.0 秒（26 / 41 帧，超过一半）是挤成一团后推断的 0.8；只有 3.0–4.0 秒（11 帧）时不待确认、没有原因。
  const doubt = only(build((t, persons) => persons.map((p) => (p.targetDancerId === 3 && t >= 1.45 ? { ...p, identityConfidence: 0.8 } : p))));
  assert.equal(doubt.needsReview, true);
  assert.deepEqual(doubt.reviewReasons, [{ kind: "identity", dancerIds: [3] }]);
  const fewDoubt = only(build((t, persons) => persons.map((p) => (p.targetDancerId === 3 && t >= 2.95 ? { ...p, identityConfidence: 0.8 } : p))));
  assert.equal(fewDoubt.needsReview, false);
  assert.equal(fewDoubt.reviewReasons, undefined);
  // 一路纵队里 4 号看不见（顶上旧位置）：是被前面的人挡住，一列归整时另记 occluded，这里不记 identity。
  const stacked = only(build((t, persons) => (t >= 0.5 ? persons.filter((p) => p.targetDancerId !== 4) : persons), { stack: true }));
  assert.equal(stacked.stacked, true);
  assert.equal(stacked.reviewReasons, undefined);
});

test("审查 2-B3（S8）mergeReviewReasons：按 kind 合并编号，whole / wholeDancerIds 一起合并，renumbered 取早的时刻，shape 排最后", () => {
  assert.deepEqual(mergeReviewReasons(undefined, undefined), []);
  assert.deepEqual(mergeReviewReasons(
    [{ kind: "shape", dancerIds: [1, 2, 3] }, { kind: "occluded", dancerIds: [2] }, { kind: "renumbered", dancerIds: [1], time: 9 }],
    [{ kind: "occluded", dancerIds: [4, 2], whole: true, wholeDancerIds: [4] }, { kind: "posture", dancerIds: [5], whole: true },
      { kind: "renumbered", dancerIds: [3], time: 4 }, { kind: "identity", dancerIds: [1] }],
  ), [
    { kind: "occluded", dancerIds: [2, 4], whole: true, wholeDancerIds: [4] },
    { kind: "renumbered", dancerIds: [1, 3], time: 4 },
    { kind: "posture", dancerIds: [5], whole: true },
    { kind: "identity", dancerIds: [1] },
    { kind: "shape", dancerIds: [1, 2, 3] },
  ]);
});

/**
 * 同一站位的几段（每段 2.5 秒、间隔 1 秒）组成的合并前结果：第一段有 ±2 像素抖动，其余不抖；calmness 按段给。
 * reasons[i] 有值的段标待确认、带这些原因。
 */
function sameSpotRun(reasons: Array<AutoFormationSegment["reviewReasons"] | undefined>, calmness: number[]) {
  const xs = [400, 700, 1000, 1300, 1600];
  const last = 3.5 * reasons.length - 1;
  const frames = Array.from({ length: Math.round(last * 10) + 1 }, (_, k) => {
    const t = k / 10;
    const jitter = t <= 2.5 ? (k % 2 ? 2 : -2) : 0;
    return frameOf(t, [1, 2, 3, 4, 5].map((id): [number, Box] => [id, { x: xs[id - 1] + jitter, bottom: 860 }]));
  });
  const dancers: FormationDancer[] = [20, 35, 50, 65, 80].map((x, index) => ({
    id: index + 1, name: String(index + 1), x, y: 50, trackingState: "tracked" as const,
  }));
  const segments = reasons.map((list, index): AutoFormationSegment => {
    const start = 3.5 * index;
    const end = start + 2.5;
    return {
      segmentId: `auto-segment-${index + 1}`, linkedFormationId: `auto-form-${index + 1}`, startTime: start, endTime: end,
      representativeTime: Math.round((start + 1.2) * 10) / 10, holdSource: "core", confidence: 0.9, lowConfidence: Boolean(list),
      needsReview: Boolean(list), ...(list ? { reviewReasons: list } : {}), expectedPeople: 5, detectedPeople: 5,
      sourceFrameTimestamps: frames.filter((f) => f.timestamp >= start - 1e-6 && f.timestamp <= end + 1e-6).map((f) => f.timestamp),
      positionFrameTimestamps: frames.filter((f) => Math.abs(f.timestamp - (start + 1.2)) <= 0.5 + 1e-6).map((f) => f.timestamp),
      dancers,
    };
  });
  const run = {
    engine: "coreml", platform: "ios", model: "test", sampleFps: 10, expectedPeople: 5, processedAt: "2026-12-14T00:00:00.000Z",
    applicationStatus: "preview", frames, segments,
    formations: segments.map((seg, index) => ({
      formationId: seg.linkedFormationId, name: `Formation ${index + 1}`, videoTime: seg.representativeTime, dancers: seg.dancers,
      isAIGenerated: true, isManuallyEdited: false, needsReview: seg.needsReview, ...(seg.reviewReasons ? { reviewReasons: seg.reviewReasons } : {}),
    })),
    formationTransitions: [],
  } as unknown as AutoFormationAnalysisRun;
  const motion = new Map<number, FrameMotion>(frames.map((f) => {
    const index = Math.min(reasons.length - 1, Math.floor((f.timestamp + 0.5) / 3.5));
    return [f.timestamp, { hold: index, calmness: calmness[index] } as FrameMotion];
  }));
  return mergeSimilarNeighbours(run, frames, { motion });
}

test("审查 2-B3（S8）：三段连着合并，原因跟着合并（败者的也带上）；挑胜者仍只看胜者自己的原因，干净的第一段一直是胜者", () => {
  // 三段同一站位：0–2.5 秒干净（不待确认）；3.5–6.0 秒 2 号被挡；7.0–9.5 秒 4 号蹲下、而且最静。
  // 第二次比较时如果拿合并后的原因（已经带上 2 号被挡）去挑，第一段就和第三段同档，第三段更静会顶掉它。
  const merged = sameSpotRun([undefined, [{ kind: "occluded", dancerIds: [2] }], [{ kind: "posture", dancerIds: [4] }]], [0.08, 0.05, 0.01]);
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].representativeTime, 1.2, "干净的第一段一直是胜者");
  assert.equal(merged.segments[0].needsReview, true);
  // 收尾 F4：显示的是第一段（胜者，2、4 号都没问题），败者的被挡 / 蹲下记成 nearby，不再原样记 occluded / posture。
  const reasons = [{ kind: "nearby", dancerIds: [2, 4] }];
  assert.deepEqual(merged.segments[0].reviewReasons, reasons);
  assert.deepEqual(merged.formations[0].reviewReasons, reasons);
});

test("审查 2-B3（S8）：identity（认人没把握）只写原因、不算异常人数，合并挑胜者和原来一样", () => {
  // 两段都待确认：第一段 2 号编号是推断的（identity），第二段 4 号蹲下、更静。原来第一段没有原因（异常 0 人），胜过第二段（1 人）；
  // identity 算进异常人数的话两段同为 1 人，第二段更静就顶掉第一段。
  const merged = sameSpotRun([[{ kind: "identity", dancerIds: [2] }], [{ kind: "posture", dancerIds: [4] }]], [0.08, 0.01]);
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].representativeTime, 1.2);
  assert.deepEqual(merged.segments[0].reviewReasons, [{ kind: "identity", dancerIds: [2] }, { kind: "nearby", dancerIds: [4] }]);
});

test("收尾 F4 mergedSegmentReasons：被挡 / 蹲下只留胜者自己的；败者的、胜者那一刻没问题的人记 nearby；identity / shape / renumbered 照旧合并", () => {
  // 胜者 3 号被挡；败者 3 号蹲下、5 号整段被挡、2 号认人没把握、形状待确认。
  const winner = [{ kind: "occluded" as const, dancerIds: [3] }];
  const members = mergeReviewReasons(winner, [
    { kind: "posture", dancerIds: [3] }, { kind: "occluded", dancerIds: [5], whole: true, wholeDancerIds: [5] },
    { kind: "identity", dancerIds: [2] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] }, { kind: "renumbered", dancerIds: [1, 4], time: 7 },
  ]);
  assert.deepEqual(mergedSegmentReasons(winner, members), [
    { kind: "occluded", dancerIds: [3] }, { kind: "identity", dancerIds: [2] }, { kind: "renumbered", dancerIds: [1, 4], time: 7 },
    { kind: "nearby", dancerIds: [5] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] },
  ], "3 号胜者那一刻已经被挡（不另记蹲下）；5 号只在败者里被挡 → nearby，不带 whole");
  // 胜者干净：败者的全记 nearby；都没有原因：空。
  assert.deepEqual(mergedSegmentReasons(undefined, [{ kind: "posture", dancerIds: [1, 2, 3, 4, 5], whole: true }]), [{ kind: "nearby", dancerIds: [1, 2, 3, 4, 5] }]);
  assert.deepEqual(mergedSegmentReasons(undefined, undefined), []);
  // 胜者自己的原因原样（含 whole）。
  assert.deepEqual(mergedSegmentReasons([{ kind: "posture", dancerIds: [4], whole: true, wholeDancerIds: [4] }], [{ kind: "posture", dancerIds: [4] }]),
    [{ kind: "posture", dancerIds: [4], whole: true, wholeDancerIds: [4] }]);
});

test("收尾 F4：nearby 不算异常人数（和 identity 一样），合并挑胜者不受它影响；归整时又记成被挡的人从 nearby 里拿掉", () => {
  // 第一段只带 nearby:2（并进来的段里 2 号被挡过），第二段 4 号蹲下、更静。nearby 算进异常人数的话两段同为 1 人，第二段更静就顶掉第一段。
  const merged = sameSpotRun([[{ kind: "nearby", dancerIds: [2] }], [{ kind: "posture", dancerIds: [4] }]], [0.08, 0.01]);
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].representativeTime, 1.2);
  assert.deepEqual(merged.segments[0].reviewReasons, [{ kind: "nearby", dancerIds: [2, 4] }]);
  // withOccludedReason（一列里推出来的人、B4 排除的人）：这些人显示的这一刻就被挡，不再同时说「在前后几秒里被挡住或蹲下过」。
  assert.deepEqual(withOccludedReason([{ kind: "nearby", dancerIds: [3, 5] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] }], [3]),
    [{ kind: "occluded", dancerIds: [3] }, { kind: "nearby", dancerIds: [5] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] }]);
  assert.deepEqual(withOccludedReason([{ kind: "nearby", dancerIds: [3] }], [3], [3]), [{ kind: "occluded", dancerIds: [3], whole: true, wholeDancerIds: [3] }]);
});

test("收尾 F4：两段合并，段上的被挡 / 蹲下只有胜者的（withRegularShapes 配准降权只看这两种），败者那几个人记 nearby、复核页不说「当时」", () => {
  // 第一段 3 号被挡、最静（胜者）；第二段 3 号蹲下、5 号整段被挡。
  const merged = sameSpotRun([[{ kind: "occluded", dancerIds: [3] }], [{ kind: "posture", dancerIds: [3, 5], whole: true, wholeDancerIds: [5] }]], [0.01, 0.08]);
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].representativeTime, 1.2, "第一段是胜者");
  assert.equal(merged.segments[0].needsReview, true);
  const reasons = [{ kind: "occluded", dancerIds: [3] }, { kind: "nearby", dancerIds: [5] }];
  assert.deepEqual(merged.segments[0].reviewReasons, reasons);
  assert.deepEqual(merged.formations[0].reviewReasons, reasons);
  const weighted = (merged.segments[0].reviewReasons ?? []).filter((r) => r.kind === "occluded" || r.kind === "posture").flatMap((r) => r.dancerIds);
  assert.deepEqual(weighted, [3], "降权的只有胜者那一刻的 3 号（原来 5 号也按整段被挡降到 0.25）");
  assert.equal(describeReviewReason(merged.formations[0].reviewReasons), "3 号当时被挡住了，位置是按相邻时刻补的，请核对一下。");
  // 只有败者有原因：复核页那一行不指具体时刻。
  const clean = sameSpotRun([undefined, [{ kind: "posture", dancerIds: [5] }]], [0.08, 0.01]);
  assert.equal(describeReviewReason(clean.formations[0].reviewReasons), "5 号在前后几秒里被挡住或在画面里明显变矮过，这里显示的是看得清的那一刻，请核对一下。");
});

test("审查 2-B3（S8）：8 个手机文件里没有「需确认却没有原因」的队形", (t) => {
  const downloads = path.join(os.homedir(), "Downloads");
  const files = ["未命名编舞(4).dance", "未命名编舞(5).dance", "Contemporary Piece(1).dance", "未命名编舞(1).dance",
    "未命名编舞(3).dance", "choreostage-1794412222701.dance", "未命名编舞.dance", "未命名编舞(2).dance"].map((name) => path.join(downloads, name));
  const missing = files.filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    skipMissing(t, missing.join(" / "), "片段上的同一检查在 realDataFixtures.test.ts");
    return;
  }
  for (const file of files) {
    const bad = replayDanceFile(file).segments.filter((s) => s.needsReview && !(s.reviewReasons && s.reviewReasons.length > 0));
    assert.deepEqual(bad.map((s) => `${s.startTime}-${s.endTime} ${s.name}`), [], path.basename(file));
  }
});

/**
 * 原生抽帧规则（VideoDetectionExporter.swift、buildIdentityPoseFrames）：源视频 sourceFps 按 10 Hz 抽，前 count 个抽样帧的时刻。
 * 25 帧 / 秒的源抽出来是 0、0.12、0.2、0.32、0.4……，相邻间隔 0.12 / 0.08 交替。
 */
function nativeSampleTimes(sourceFps: number, count: number, sampleFps = 10): number[] {
  const out: number[] = [];
  let next = -Infinity;
  for (let k = 0; out.length < count; k += 1) {
    const t = k / sourceFps;
    if (t + 1e-6 < next) continue;
    next = (Math.floor(t * sampleFps + 1e-6) + 1) / sampleFps;
    out.push(Math.round(t * 1e6) / 1e6);
  }
  return out;
}

/** 3 人，2 号在抽样帧 [from, from + 40) 里没编号，其中前 run 帧有他自己的框（没编号的强框），其余帧框也没有。 */
function eliminationRunScene(times: number[], from: number, run: number): NativePoseFrameDetection[] {
  return times.map((t, index) => {
    const one: Box = { x: 400, bottom: 900 };
    const two: Box = { x: 800, bottom: 900 };
    const three: Box = { x: 1300, bottom: 900 };
    const hidden = index >= from && index < from + 40;
    const boxVisible = !hidden || index < from + run;
    return frameOf(t, hidden ? [[1, one], [3, three]] : [[1, one], [2, two], [3, three]], boxVisible ? [one, two, three] : [one, three]);
  });
}
const filledCount = (frames: NativePoseFrameDetection[]) => frames.filter((frame) => guessed(frame, 2)).length;

test("审查 2-B4（S3、S19）：排除法的采样间隔按 sampleFps 算，不取帧间隔中位数；拿不到时用总时长 ÷ (帧数 − 1)", () => {
  assert.equal(samplingStepOf([], 10), 0.1);
  assert.equal(samplingStepOf([], 1), 1);
  assert.equal(samplingStepOf([]), 0.1);
  // 25 帧 / 秒的源按 10 Hz 抽：600 帧时相邻间隔 0.12 有 300 个、0.08 有 299 个，中位数是 0.12；总时长 ÷ (帧数 − 1) 都约是 0.1。
  for (const count of [600, 601]) {
    const times = nativeSampleTimes(25, count);
    assert.ok(Math.abs(samplingStepOf(times.map((timestamp) => ({ timestamp }))) - 0.1) < 1e-3, `${count} 帧`);
  }
  assert.equal(ELIMINATION_TRACK_MIN_FRAMES, 5);
  assert.deepEqual([10, 5, 1, 30, 25].map((fps) => eliminationMinFrames(1 / fps)), [5, 3, 2, 13, 11]);
});

test("审查 2-B4（S3）：25 帧 / 秒源视频（0.12 / 0.08 交替间隔），帧数奇偶两种都是 4 帧不补、5 帧补；传不传 sampleFps 一样", () => {
  for (const count of [600, 601]) {
    const times = nativeSampleTimes(25, count);
    for (const sampleFps of [10, undefined]) {
      const label = `${count} 帧，sampleFps ${sampleFps ?? "不传"}`;
      assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(times, 100, 4), 3, sampleFps)), 0, `${label}：4 帧不补`);
      assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(times, 100, 5), 3, sampleFps)), 5, `${label}：5 帧补上`);
    }
  }
});

test("审查 2-B4（S19）：5 帧 / 秒时 3 帧（0.4 秒）补、2 帧不补；30 帧 / 秒时按时长要 13 帧（0.4 秒），12 帧不补", () => {
  const uniform = (fps: number, count: number) => Array.from({ length: count }, (_, k) => Math.round((k / fps) * 1e6) / 1e6);
  const five = uniform(5, 120);
  assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(five, 30, 2), 3, 5)), 0);
  assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(five, 30, 3), 3, 5)), 3);
  const thirty = uniform(30, 300);
  assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(thirty, 100, 12), 3, 30)), 0, "12 帧只跨 0.37 秒");
  assert.equal(filledCount(fillUnlabelledByElimination(eliminationRunScene(thirty, 100, 13), 3, 30)), 13);
});

test("审查 2-B5（S6）：框数凑巧对上、但有人的号借的是旧框——他自己的真框不补给缺的人；借了旧框但没走远（IoU > 0.5）照常补", () => {
  // 3 人（人高 300）。2 号一直没编号，框站在 1 号身后（和 1 号的框 IoU 0.71，不算没编号的框）。
  // 3 号 1.0–2.5 秒以 2.4 人高 / 秒往右跑，这段他的号借的是 0.2 秒前的旧框，自己的真框没编号：
  // 这几帧强框 3 个 = 人数、已编号 2 个 = 人数 − 1、没编号的框只有 3 号的真框，几个前提都凑上了。
  const x3 = (t: number) => (t < 1 ? 1000 : t <= 2.5 ? 1000 + 720 * (t - 1) : 2080);
  const borrowedScene = Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 400, bottom: 900 };
    const two: Box = { x: 420, bottom: 900 };
    const three: Box = { x: x3(t), bottom: 900 };
    const label3: Box = t >= 0.95 && t <= 2.55 ? { x: x3(t - 0.2), bottom: 900 } : three;
    return frameOf(t, [[1, one], [3, label3]], [one, two, three]);
  });
  const out = fillUnlabelledByElimination(borrowedScene, 3, 10);
  assert.equal(filledCount(out), 0, "3 号的真框不补成 2 号");
  // 对照：2 号站在一边（x 1700），3 号慢慢走（借来的旧框和真框 IoU > 0.5，配得上）——2 号照常补上。
  const slowScene = Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const one: Box = { x: 400, bottom: 900 };
    const two: Box = { x: 1700, bottom: 900 };
    const three: Box = { x: 1000 + 30 * t, bottom: 900 };
    return frameOf(t, [[1, one], [3, { x: 1000 + 30 * Math.max(0, t - 0.2), bottom: 900 }]], [one, two, three]);
  });
  assert.equal(filledCount(fillUnlabelledByElimination(slowScene, 3, 10)), 41);
});

test("审查 2-B6（S9）：纵队窗口按 ±半个采样间隔对齐帧——每秒 1 帧、帧时间 7.007，段起止 round2 成 7.01 也取得到这一帧", () => {
  // 每秒 1 帧，帧时间 k + 0.007（旧文件的三位小数）。7.007 秒一路纵队，只有 3 号露面（框底 950）；
  // 前后两秒 1、2 号就站在纵队线附近（框底 880、920），3 号也在。
  const frames = Array.from({ length: 13 }, (_, k) => {
    const t = Math.round((k + 0.007) * 1000) / 1000;
    if (k === 7) return frameOf(t, [[3, { x: 960, bottom: 950, h: 400 }]]);
    return frameOf(t, [[1, { x: 900, bottom: 880, h: 400 }], [2, { x: 1020, bottom: 920, h: 400 }], [3, { x: 960, bottom: 950, h: 400 }]]);
  });
  for (const sampleFps of [1, undefined]) {
    const detail = columnFeetDetail(frames, 7.01, 7.01, [1, 2, 3], sampleFps);
    assert.equal(detail.columnFrames, 1, `sampleFps ${sampleFps ?? "不传"}`);
    const order = columnOrderOf(frames, 7.01, 7.01, [1, 2, 3], sampleFps);
    assert.deepEqual(order.order, [3, 2, 1], "按框底排，不是按编号");
    assert.deepEqual([order.inferred, order.unknown], [[1, 2], []]);
  }
  // 每秒 10 帧：半个间隔 0.05 秒，不会把纵队前后的邻帧算进来。
  const tenFps = Array.from({ length: 41 }, (_, k) => frameOf(k / 10, [[1, { x: 960, bottom: 900, h: 400 }]]));
  assert.equal(columnFeetDetail(tenFps, 1.0, 2.0, [1], 10).columnFrames, 11);
});

test("收尾 F3（审查 2-B6）：纵队前后的露面窗口从纵队窗口（±半个采样间隔）以外算起——每秒 1 帧时纵队那一帧不落进「纵队前露面」窗口，往外 3 秒也从这条边算", () => {
  // 每秒 1 帧（半个间隔 0.5 秒），纵队那一帧 7.007，段起止 round2 成 7.01。
  const half = 0.5;
  assert.equal(inColumnEmergeWindow(7.007, 7.01, 7.01, half, false), false, "纵队那一帧不在「纵队前露面」窗口里");
  assert.equal(inColumnEmergeWindow(7.007, 7.01, 7.01, half, true), false);
  assert.equal(inColumnEmergeWindow(6.007, 7.01, 7.01, half, false), true);
  assert.equal(inColumnEmergeWindow(4.007, 7.01, 7.01, half, false), true, "往外 3 秒从纵队窗口的边 6.51 算起，到 3.51");
  assert.equal(inColumnEmergeWindow(3.007, 7.01, 7.01, half, false), false);
  assert.equal(inColumnEmergeWindow(8.007, 7.01, 7.01, half, true), true);
  assert.equal(inColumnEmergeWindow(10.007, 7.01, 7.01, half, true), true, "到 7.51 + 3 = 10.51");
  assert.equal(inColumnEmergeWindow(11.007, 7.01, 7.01, half, true), false);
  // 行为：1 号纵队前只在 4.007 秒露过面（就在纵队线上），纵队后再没露面——推得出来（窗口从 7.01 往前数 3 秒就漏掉了）。
  const frames = Array.from({ length: 13 }, (_, k) => {
    const t = Math.round((k + 0.007) * 1000) / 1000;
    const people: Array<[number, Box]> = [];
    if (k === 4) people.push([1, { x: 900, bottom: 880, h: 400 }]);
    if (k === 6 || k === 8) people.push([2, { x: 1020, bottom: 920, h: 400 }]);
    people.push([3, { x: 960, bottom: 950, h: 400 }]);
    return frameOf(t, k === 7 ? people.filter(([id]) => id === 3) : people);
  });
  const detail = columnFeetDetail(frames, 7.01, 7.01, [1, 2, 3], 1);
  assert.equal(detail.columnFrames, 1);
  assert.deepEqual(detail.entries.get(1), { feet: 880, visibleFrames: 0, inferred: true });
  assert.deepEqual(detail.entries.get(2), { feet: 920, visibleFrames: 0, inferred: true });
});

test("收尾 F6：排法不变就合并时，中间只有同一个人短暂认不出来（≤ 3 个窗口、其余人顺序不变）也算排法没变；缺得久、两人同时缺、其余人换了顺序都不算", () => {
  // 5 人一排、从左到右 1–5 号，10 帧 / 秒，0–12 秒；a 段 0–3 秒（代表 1.5），b 段 8–12 秒（代表 10）。
  const xs = [400, 700, 1000, 1300, 1600];
  const scene = (gone: (t: number) => number[], swapped: (t: number) => boolean = () => false) => Array.from({ length: 121 }, (_, k) => {
    const t = k / 10;
    const x = (id: number) => xs[(swapped(t) && id === 3 ? 4 : swapped(t) && id === 4 ? 3 : id) - 1];
    return frameOf(t, [1, 2, 3, 4, 5].filter((id) => !gone(t).includes(id)).map((id): [number, Box] => [id, { x: x(id), bottom: 900 }]));
  });
  const a = { representativeTime: 1.5, endTime: 3 };
  const b = { representativeTime: 10, startTime: 8 };
  const between = (from: number, to: number, ids: number[]) => (t: number) => (t >= from - 1e-6 && t <= to + 1e-6 ? ids : []);
  assert.equal(sameArrangementThrough(a, b, scene(() => []), 5), true, "对照：一路都认得出");
  // 1 号 4.5–5.7 秒认不出（1.2 秒，Ditto 未命名编舞(1) 76.0–77.2 那样：站在 5 号身后，框分数不到 0.8，排除法不补）。
  assert.equal(sameArrangementThrough(a, b, scene(between(4.5, 5.7, [1])), 5), true, "短的认人空档不拆段");
  assert.equal(sameArrangementThrough(a, b, scene(between(4.5, 7.5, [1])), 5), false, "认不出 3 秒：不算排法没变");
  assert.equal(sameArrangementThrough(a, b, scene(between(4.5, 5.7, [1, 2])), 5), false, "两人同时认不出：不算");
  assert.equal(sameArrangementThrough(a, b, scene(between(4.5, 5.7, [1]), (t) => t >= 4.5 && t <= 5.7), 5), false,
    "1 号认不出的时候 3、4 号换了位置：不算");
  // 两头本来就少人（基准只有 4 人）时，空档里再少一个不算。
  const four = (t: number) => [5, ...between(4.5, 5.7, [1])(t)];
  assert.equal(sameArrangementThrough(a, b, scene(four), 5), false);
});

test("收尾 F6：Ditto 未命名编舞(1) 72.4–84.8 在缺省做法（去掉旧补号后重补）下仍是一段前 3 后 2（不再拆成两张一样的）", (t) => {
  const file = path.join(os.homedir(), "Downloads", "未命名编舞(1).dance");
  if (!fs.existsSync(file)) {
    skipMissing(t, file, "排法判据的单元测试在上一条");
    return;
  }
  for (const oldFills of ["auto", "strip", "keep"] as const) {
    const segs = replayDanceFile(file, undefined, { oldFills }).segments.filter((s) => s.endTime > 72 && s.startTime < 85);
    assert.deepEqual(segs.map((s) => [s.startTime, s.endTime, s.templateId]), [[72.41, 84.84, "rows-3-2"]], oldFills);
  }
});

test("收尾 F3（审查 2-B4）：回放（replayRunOf）把 .dance 里的 sampleFps 传给排除法——帧有空档时，传与不传结果不同", () => {
  // 3 人，10 帧 / 秒，0–2.9 秒和 9.0–11.9 秒两段（中间 6 秒没帧）。2 号 1.0 秒起没编号，只有 1.0–1.3 秒 4 帧有他自己的框。
  // 传 sampleFps = 10：间隔 0.1 秒，一条至少 5 帧，4 帧不补。不传：按总时长 ÷ (帧数 − 1) 估成 0.2 秒，至少 3 帧，4 帧补上。
  const times = [...Array.from({ length: 30 }, (_, k) => k / 10), ...Array.from({ length: 30 }, (_, k) => 9 + k / 10)].map((t) => Math.round(t * 1e6) / 1e6);
  const frames = eliminationRunScene(times, 10, 4);
  assert.equal(filledCount(fillUnlabelledByElimination(frames, 3, 10)), 0, "前提：传了不补");
  assert.equal(filledCount(fillUnlabelledByElimination(frames, 3)), 4, "前提：不传就补");
  const file = fixtureAsDanceFile({ calibration: null, sampleFps: 10, expectedPeople: 3, frames } as never, "gap-sample-fps");
  try {
    assert.equal(filledCount(replayRunOf(file).frames), 0, "回放按文件里的 sampleFps（10）补");
  } finally {
    removeFixtureDanceFile(file);
  }
});

test("审查 2-B7（S4）：回放可以先去掉旧版 App 的补号（身份置信度 0.6）再按现在的规则补；文件里有一帧补 ≥ 2 人的（11 月更早那版），auto 照旧留着", () => {
  // 2 号 1.0–4.0 秒没编号、框一直在（现在的规则整段补上）；另外旧版 App 在 0.5 秒把场边一个框补成了 3 号（单帧，现在的规则补不出来）。
  const base = eliminationScene();
  const oldFill = (frame: NativePoseFrameDetection, id: number, box: Box): NativePoseFrameDetection => ({
    ...frame, persons: [...frame.persons.filter((p) => p.targetDancerId !== id), personOf(id, box, { identityConfidence: GUESSED_IDENTITY_CONFIDENCE })],
  });
  const single = base.map((frame) => (Math.abs(frame.timestamp - 0.5) < 0.02 ? oldFill(frame, 3, { x: 1700, bottom: 900 }) : frame));
  assert.equal(isOldEliminationFill(at(single, 0.5).persons.find((p) => p.targetDancerId === 3)!), true);
  assert.equal(isOldEliminationFill(personOf(1, { x: 0, bottom: 0 }, { identityConfidence: 0.8 })), false);
  assert.deepEqual(oldFillSummaryOf(single, "auto"), { mode: "strip", persons: 1, frames: 1, multiFrames: 0 });
  const stripped = stripOldEliminationFills(single, 3);
  assert.equal(at(stripped, 0.5).persons.some((p) => p.targetDancerId === 3), false);
  const three = (frames: NativePoseFrameDetection[]) => at(frames, 0.5).persons.find((p) => p.targetDancerId === 3);
  assert.equal(three(refillEliminationForReplay(single, 3, { sampleFps: 10 })), undefined, "auto = strip：单帧旧补号去掉，现在的规则不补");
  assert.equal(three(refillEliminationForReplay(single, 3, { sampleFps: 10, oldFills: "keep" }))?.identityConfidence, GUESSED_IDENTITY_CONFIDENCE);
  assert.ok(guessed(at(refillEliminationForReplay(single, 3, { sampleFps: 10 }), 2.0), 2), "现在的规则照样整段补 2 号");
  // 一帧补 2 人（0.3 秒把 2、3 号都补了）：auto 落到 keep。
  const multi = single.map((frame) => (Math.abs(frame.timestamp - 0.3) < 0.02
    ? oldFill(oldFill(frame, 2, { x: 1500, bottom: 900 }), 3, { x: 1750, bottom: 900 }) : frame));
  assert.deepEqual(oldFillSummaryOf(multi, "auto"), { mode: "keep", persons: 3, frames: 2, multiFrames: 1 });
  assert.equal(oldFillSummaryOf(multi, "strip").mode, "strip");
  assert.ok(three(refillEliminationForReplay(multi, 3, { sampleFps: 10 })), "auto = keep：旧补号留着");
  // replayRunOf 照 --old-fills 走。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "choreo-oldfills-"));
  try {
    const file = path.join(dir, "single.dance");
    fs.writeFileSync(file, JSON.stringify({ calibration: null, autoAnalysis: { engine: "coreml", platform: "ios", model: "test", sampleFps: 10,
      expectedPeople: 3, targetPoints: [], frames: single } }));
    assert.equal(replayRunOf(file).oldFills.mode, "strip");
    assert.equal(three(replayRunOf(file).frames), undefined);
    assert.equal(replayRunOf(file, { oldFills: "keep" }).oldFills.mode, "keep");
    assert.ok(three(replayRunOf(file, { oldFills: "keep" }).frames));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
