/**
 * 基础修复派活单 B（修漏卡和误卡，.workflow/basic-fixes/30-backend-order-b.md）的行为测试。每条对应一处改动，撤掉改动会失败：
 * - B-2 大组个别人局部小动作不一票否决（robustWorstOf：core 段并段、排法站定通道单人残差）；
 * - B-3 排法站定通道半窗补检（2.5 秒左右的真站定两头被 ±1 秒窗口吃掉后不再整段丢）；
 * - B-4 一路纵队贴画面边 / 在横扫时不算纵队（离场卡、穿插卡）；
 * - B-5 6 人以上缺的人都刚露过面（≤ 3 秒）时多容 1 人顶旧位置，超过 3 秒的旧位置不用。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { buildAutoFormationAnalysisRun } from "../src/cv/autoFormationAnalysis";
import { robustWorstOf } from "../src/cv/groupLayout";
import {
  FRESH_HELD_SECONDS,
  frameMotionOf,
  maxFreshHeldDancersFor,
  maxHeldDancersFor,
  stackRunLeavingOrSweeping,
} from "../src/cv/holdSegmentation";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

interface SynthPerson {
  id: number;
  x: number;
  y: number;
  h: number;
}

function frameOf(timestamp: number, people: SynthPerson[], width = 2000): NativePoseFrameDetection {
  return {
    timestamp: Math.round(timestamp * 100) / 100,
    imageSize: { width, height: 720 },
    needsReview: false,
    persons: people.map((p) => ({
      trackId: `dancer-${p.id}`,
      targetDancerId: p.id,
      trackingState: "tracked",
      confidence: 0.98,
      identityConfidence: 1,
      bbox: { x1: p.x - p.h * 0.22, y1: p.y - p.h, x2: p.x + p.h * 0.22, y2: p.y },
      footPoint: { x: p.x, y: p.y },
      keypoints: [],
      needsReview: false,
    })),
  };
}

// ── B-4：离场 / 横穿不算一路纵队 ──

/** 4 人里只看得见 2 人、前后叠成一列站 2 秒（整段视频就这一列，前后都没人）。cx：列的位置；vx：列整体横移（像素 / 秒）。 */
function columnFrames(cx: number, vx = 0): NativePoseFrameDetection[] {
  return Array.from({ length: 21 }, (_, k) => {
    const t = k / 10;
    const x = cx + vx * t;
    return frameOf(t, [{ id: 1, x, y: 600, h: 240 }, { id: 2, x: x + 10, y: 560, h: 220 }], 1280);
  });
}

test("B-4 纵队：画面中间站着的一列仍是纵队；贴着画面左边（排队下场）、整列在横扫的不是", () => {
  const stackOf = (frames: NativePoseFrameDetection[]) => {
    const motion = frameMotionOf(frames, 4);
    return frames.every((frame) => motion.get(frame.timestamp)?.stack === true);
  };
  assert.equal(stackOf(columnFrames(640).slice(0, 7)), false);
  assert.equal(stackOf(columnFrames(640)), true, "台中一列");
  // 框左边出了画面（tippytoes 194.5 秒全员往左下场，可见框离画面边 0.0004 个人高）。
  assert.equal(stackOf(columnFrames(40)), false, "贴边的一列");
  // 整列每秒横移 0.6 个人高（aespa 48.8 秒四人穿插整簇 0.28、真纵队 ≤ 0.08）。
  assert.equal(stackOf(columnFrames(400, 240 * 0.6)), false, "横扫的一列");
  assert.equal(stackRunLeavingOrSweeping(columnFrames(640), true), false);
  assert.equal(stackRunLeavingOrSweeping(columnFrames(40), true), true);
  assert.equal(stackRunLeavingOrSweeping(columnFrames(400, 240 * 0.6), true), true);
  // 每秒 1 帧（一段只有一两帧）时不看横扫，只看贴边。
  assert.equal(stackRunLeavingOrSweeping(columnFrames(400, 240 * 0.6), false), false);
});

// ── B-5：大组短时缺人 ──

function sevenFrames(missing: (id: number, t: number) => boolean): NativePoseFrameDetection[] {
  return Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const people: SynthPerson[] = [];
    for (let id = 1; id <= 7; id += 1) if (!missing(id, t)) people.push({ id, x: 150 + id * 140, y: 600, h: 200 });
    return frameOf(t, people, 1280);
  });
}

const trackedRun = (frames: NativePoseFrameDetection[], expectedPeople: number) => buildAutoFormationAnalysisRun({
  frames, expectedPeople, sampleFps: 10, maxFormations: 10, minStableSeconds: 1.5, calibration: null,
  platform: "ios", model: "test", engine: "coreml", targetPoints: [], maxHeldDancers: maxHeldDancersFor(expectedPeople),
  clampToStage: true, frameMotion: () => ({ hold: 0, calmness: 0.1 }),
});

test("B-5 7 人缺 2 人：缺的人 3 秒内露过面就用待确认旧位置出卡，超过 3 秒的旧位置不用", () => {
  assert.equal(maxHeldDancersFor(7), 1);
  assert.equal(maxFreshHeldDancersFor(7), 2);
  assert.equal(maxFreshHeldDancersFor(12), 4);
  assert.equal(maxFreshHeldDancersFor(5), maxHeldDancersFor(5), "5 人以下不放宽");
  assert.equal(FRESH_HELD_SECONDS, 3);
  // 6、7 号从 1.0 秒起看不见（最后露面 0.9 秒）：3.9 秒还在 3 秒内，4.0 秒就旧了。
  const run = trackedRun(sevenFrames((id, t) => id >= 6 && t >= 1.0 - 1e-6), 7);
  assert.deepEqual(run.segments.map((s) => [s.startTime, s.endTime]), [[0, 3.9]]);
  assert.equal(run.segments[0].needsReview, true, "有人用旧位置顶着，要待确认");
  const identity = run.segments[0].reviewReasons?.find((reason) => reason.kind === "identity");
  assert.deepEqual(identity && "dancerIds" in identity ? identity.dancerIds : [], [6, 7]);
});

test("B-5 5 人缺 2 人不放宽：仍按 maxHeldDancersFor 只容 1 人，出不了卡", () => {
  const frames = Array.from({ length: 41 }, (_, k) => {
    const t = k / 10;
    const people: SynthPerson[] = [];
    for (let id = 1; id <= 5; id += 1) if (!(id >= 4 && t >= 1.0 - 1e-6)) people.push({ id, x: 150 + id * 180, y: 600, h: 200 });
    return frameOf(t, people, 1280);
  });
  assert.deepEqual(trackedRun(frames, 5).segments, []);
});

// ── B-2：大组个别人局部小动作 ──

test("B-2 robustWorstOf：7 人起局部动作至多 0.75 个人高，6 人保留原上限，5 人以下取最大值", () => {
  assert.equal(robustWorstOf([0.1, 0.1, 0.1, 0.1, 0.1, 0.8]), 0.1);
  assert.equal(robustWorstOf([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.8]), 0.8);
  assert.equal(robustWorstOf([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 1.2]), 1.2);
  assert.equal(robustWorstOf([0.1, 0.2, 0.3, 0.4, 0.8]), 0.8);
  assert.equal(robustWorstOf([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.65, 0.7]), 0.1, "12 人可去掉 2 个");
});

/** n 人一横排站 6 秒，最右那人 2.5 秒起 0.3 秒内往右挪 stepPx 像素后站住。 */
function stepFrames(n: number, stepPx: number): NativePoseFrameDetection[] {
  return Array.from({ length: 61 }, (_, k) => {
    const t = k / 10;
    const people: SynthPerson[] = [];
    for (let id = 1; id <= n; id += 1) {
      const step = id === n ? stepPx * Math.min(1, Math.max(0, (t - 2.5) / 0.3)) : 0;
      people.push({ id, x: 100 + id * 150 + step, y: 600, h: 240 });
    }
    return frameOf(t, people);
  });
}

const holdIdsOf = (frames: NativePoseFrameDetection[], n: number) => {
  const motion = frameMotionOf(frames, n);
  return new Set(frames.map((frame) => motion.get(frame.timestamp)?.hold).filter((hold) => hold !== null && hold !== undefined));
};

test("B-2 core 段：7 人里 1 人挪 0.75 个人高还是同一个队形；挪 1.25 个人高、或者 5 人里有人挪 0.75 都切开", () => {
  assert.equal(holdIdsOf(stepFrames(7, 180), 7).size, 1);
  assert.ok(holdIdsOf(stepFrames(7, 300), 7).size > 1, "走远了照样切开");
  assert.ok(holdIdsOf(stepFrames(5, 180), 5).size > 1, "5 人以下不放宽");
});

/** n 人一横排、全组左右摆 ±60 像素（1.2 秒一周，站定门限过不了，只能走排法站定通道），最右那人 4 秒起往右挪 stepPx 后站住。 */
function swayStepFrames(n: number, stepPx: number): NativePoseFrameDetection[] {
  return Array.from({ length: 81 }, (_, k) => {
    const t = k / 10;
    const sway = 60 * Math.sin((2 * Math.PI * t) / 1.2);
    const people: SynthPerson[] = [];
    for (let id = 1; id <= n; id += 1) {
      const step = id === n ? stepPx * Math.min(1, Math.max(0, (t - 4) / 0.3)) : 0;
      people.push({ id, x: 100 + id * 200 + sway + step, y: 600, h: 240 });
    }
    return frameOf(t, people);
  });
}

test("B-2 排法站定通道：7 人一起摆、其中 1 人挪 0.75 个人高，整段仍是一个排法站定段；5 人时被切开", () => {
  const seven = swayStepFrames(7, 180);
  const motion = frameMotionOf(seven, 7);
  const inside = seven.filter((frame) => frame.timestamp >= 0.5 && frame.timestamp <= 7.5);
  assert.ok(inside.every((frame) => motion.get(frame.timestamp)?.sway === true), "0.5–7.5 秒都应是排法站定");
  assert.equal(new Set(inside.map((frame) => motion.get(frame.timestamp)?.hold)).size, 1);
  assert.ok(holdIdsOf(swayStepFrames(5, 180), 5).size > 1);
});

// ── B-3：排法站定通道半窗补检 ──

/**
 * 5 人一边全组左右摆（±60 像素、1.2 秒一周）一边散开，3.0–5.5 秒站住（仍在摆），之后再收拢。
 * 前后各 1 秒比时，站住的 2.5 秒两头各被走位混进去，连起来不到 2 秒，原来整段丢掉。
 */
function shortHoldFrames(): NativePoseFrameDetection[] {
  return Array.from({ length: 91 }, (_, k) => {
    const t = k / 10;
    const sway = 60 * Math.sin((2 * Math.PI * t) / 1.2);
    const moveT = Math.min(t, 3) - Math.max(0, t - 5.5);
    const people: SynthPerson[] = [];
    for (let id = 1; id <= 5; id += 1) people.push({ id, x: 1200 + (id - 3) * 300 + (id - 3) * 120 * moveT + sway, y: 600, h: 240 });
    return frameOf(t, people, 2400);
  });
}

test("B-3 半窗补检：2.5 秒的真站定（3.0–5.5 秒）补成排法站定段，前后走位不收", () => {
  const frames = shortHoldFrames();
  const motion = frameMotionOf(frames, 5);
  const sway = frames.filter((frame) => motion.get(frame.timestamp)?.sway === true).map((frame) => frame.timestamp);
  assert.ok(sway.length > 0, "应补出排法站定段");
  assert.ok(sway[0] >= 2.8 && sway[sway.length - 1] <= 5.7, `${sway[0]}–${sway[sway.length - 1]}`);
  assert.ok(sway[sway.length - 1] - sway[0] >= 2, "至少 2 秒");
  assert.ok(frames.filter((frame) => frame.timestamp <= 2.5 || frame.timestamp >= 6.0)
    .every((frame) => motion.get(frame.timestamp)?.hold === null), "前后走位仍是过渡");
});

test("B-5 排法站定通道：7 人一起摆、2 人被挡（只剩 5 人）也照样比，补成排法站定段", () => {
  const frames = Array.from({ length: 81 }, (_, k) => {
    const t = k / 10;
    const sway = 60 * Math.sin((2 * Math.PI * t) / 1.2);
    const people: SynthPerson[] = [];
    for (let id = 1; id <= 7; id += 1) if (!(id >= 6 && t >= 2 - 1e-6)) people.push({ id, x: 100 + id * 200 + sway, y: 600, h: 240 });
    return frameOf(t, people);
  });
  const motion = frameMotionOf(frames, 7);
  const later = frames.filter((frame) => frame.timestamp >= 3 && frame.timestamp <= 7);
  assert.ok(later.every((frame) => motion.get(frame.timestamp)?.sway === true), "3–7 秒只剩 5 人，也应是排法站定");
});
