// 2026-11-18：分析入口的测试开关「用服装颜色辅助认人」。关掉时颜色描述子在推断前全部丢掉，
// 推断走原有的「没有颜色」路径（只按位置和动作接续），预检不再按服装相近分档，结果里记下这次没用颜色。
import assert from "node:assert/strict";
import test from "node:test";

import {
  HIST_BINS,
  HIST_REGIONS,
  identityPrecheck,
  prepareIdentityVideo,
  runIdentity,
  withoutColour,
  type AnchorClicks,
  type IdentityRawFrame,
} from "../src/cv/identity";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { COLOUR_OFF_REASON, deriveIdentityPrecheckTier } from "../src/cv/precheckVerdict";
import type { VideoDetectionResult } from "../src/native/videoDetection";

const hist = (bin: number): Float32Array => {
  const h = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
  return h;
};

/** 两个人、衣服颜色不同，10 Hz 走 8 秒，各自慢慢横移。 */
function twoColouredPeople(): IdentityRawFrame[] {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 80; i += 1) {
    const dx = i * 2;
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: [
        { bbox: [100 + dx, 100, 200 + dx, 400], score: 0.9, hist: hist(10), valid: [true, true, true] },
        { bbox: [700 - dx, 100, 800 - dx, 400], score: 0.9, hist: hist(70), valid: [true, true, true] },
      ],
    });
  }
  return frames;
}

const SIZE = { width: 1000, height: 500 };
const CLICKS: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }] }];

test("withoutColour drops every descriptor and keeps boxes, scores and the input untouched", () => {
  const frames = twoColouredPeople();
  const stripped = withoutColour(frames);
  assert.equal(stripped.length, frames.length);
  for (let i = 0; i < frames.length; i += 1) {
    assert.equal(stripped[i].pts, frames[i].pts);
    stripped[i].detections.forEach((d, n) => {
      assert.equal(d.hist, null);
      assert.equal(d.valid, null);
      assert.deepEqual(d.bbox, frames[i].detections[n].bbox);
      assert.equal(d.score, frames[i].detections[n].score);
    });
  }
  assert.ok(frames[0].detections[0].hist, "the caller's frames (detection cache) are not modified");
});

test("colour cues off: no detection carries colour, calibration falls back, S is not computable", () => {
  const frames = twoColouredPeople();
  const on = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const off = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  assert.ok(on.hasColour.some((v) => v === 1));
  assert.ok(off.hasColour.every((v) => v === 0));
  assert.equal(off.calibration.source, "fallback");
  assert.equal(off.detectionCount, on.detectionCount, "the boxes are the same");
  assert.equal(off.tracklets.length, on.tracklets.length, "tracklets come from boxes only");
  const precheck = identityPrecheck(off, 2, CLICKS);
  assert.equal(precheck.S, null);
  assert.equal(precheck.comparablePairs, 0);
});

test("colour cues off: the frozen pipeline still runs and labels everyone without any appearance step", () => {
  const frames = twoColouredPeople();
  const off = runIdentity(prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false }), 2, CLICKS);
  const on = runIdentity(prepareIdentityVideo(frames, SIZE, { hz: 10 }), 2, CLICKS);
  assert.equal(off.stats.appearanceLinks, 0);
  assert.equal(off.stats.labelledAppearance, 0);
  assert.ok(off.labels.every((label) => label.source !== "appearance"));
  // 两个人从头到尾没断过，有没有颜色都应该全部标对
  assert.equal(off.labels.length, 160);
  for (const label of off.labels) assert.equal(label.dancer, label.det + 1);
  assert.deepEqual(off.labels.map((l) => [l.pos, l.det, l.dancer]), on.labels.map((l) => [l.pos, l.det, l.dancer]));
});

test("precheck tier with colour cues off ignores clothing separability", () => {
  const base = { C: 0, U: 0, X: 0, comparablePairs: 10 };
  // 颜色打开时服装相近（S 很低）会判「差」
  assert.equal(deriveIdentityPrecheckTier(3, { ...base, S: -1 }).tier, "poor");
  assert.deepEqual(deriveIdentityPrecheckTier(3, { ...base, S: -1 }, { colourCues: false }), { tier: "fair", reason: COLOUR_OFF_REASON });
  assert.deepEqual(deriveIdentityPrecheckTier(3, { ...base, S: null, comparablePairs: 0 }, { colourCues: false }),
    { tier: "fair", reason: COLOUR_OFF_REASON });
  // 遮挡仍然判「差」
  assert.equal(deriveIdentityPrecheckTier(3, { ...base, C: 0.9, S: null }, { colourCues: false }).tier, "poor");
  // 不传选项时行为不变
  assert.deepEqual(deriveIdentityPrecheckTier(3, { ...base, S: null, comparablePairs: 0 }),
    { tier: "fair", reason: "可比较的样本太少，无法预估" });
});

test("the analysis run records whether colour cues were used (absent = used, as before)", () => {
  const frames = [];
  for (let step = 0; step < 300; step += 1) {
    frames.push({
      timestamp: step / 10,
      detections: [200, 800].map((x) => ({
        bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null,
      })),
    });
  }
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: 30, imageSize: { width: 1000, height: 500 }, frames,
  };
  const labels = [];
  for (let pos = 0; pos < 300; pos += 1) {
    labels.push({ pos, det: 0, dancer: 1, source: "hard" as const }, { pos, det: 1, dancer: 2, source: "hard" as const });
  }
  const input = {
    detection, inputUri: "file:///dance.mov", expectedPeople: 2, labels, anchorTimes: [0], usableClicks: [2],
    consistencyCuts: 0, precheck: { C: 0, U: 0, X: 0, S: null, comparablePairs: 0 }, tier: "fair" as const,
    targetPoints: [{ x: 0.2, y: 0.8 }, { x: 0.8, y: 0.8 }], calibration: null,
  };
  assert.equal(buildAnchoredAnalysisRun({ ...input, colourCues: false }).identity?.colourCues, false);
  assert.equal(buildAnchoredAnalysisRun({ ...input, colourCues: true }).identity?.colourCues, true);
  assert.equal(buildAnchoredAnalysisRun(input).identity?.colourCues, true);
});

// ---- 2026-11-18 Winter：主模型优先，颜色只给主模型认不出来的地方补号 ----
import { mergeColourFallback, type IdentityResult } from "../src/cv/identity";
import { runFrozen } from "../src/cv/identity/pipeline";

/** 两个人，中间有 1.5 秒谁都没有框（超过只靠动作能接上的 0.3 秒），之后各自回到原处。 */
function twoPeopleWithGap(): IdentityRawFrame[] {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 100; i += 1) {
    const hidden = i >= 40 && i < 55;
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: hidden ? [] : [
        { bbox: [100, 100, 200, 400], score: 0.9, hist: hist(10), valid: [true, true, true] },
        { bbox: [700, 100, 800, 400], score: 0.9, hist: hist(70), valid: [true, true, true] },
      ],
    });
  }
  return frames;
}

test("colour fallback fills only what the main model left unlabelled, and keeps every main label", () => {
  const frames = twoPeopleWithGap();
  const mainVideo = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const main = runIdentity(mainVideo, 2, CLICKS);
  const merged = runIdentity(mainVideo, 2, CLICKS, { colourFallback: colourVideo });
  assert.ok(main.labels.length < 170, `main alone should not bridge the gap (${main.labels.length})`);
  const key = (l: { pos: number; det: number }) => `${l.pos}:${l.det}`;
  const mergedOf = new Map(merged.labels.map((l) => [key(l), l]));
  for (const label of main.labels) {
    const m = mergedOf.get(key(label));
    assert.ok(m, "every main label survives");
    assert.equal(m.dancer, label.dancer);
    assert.equal(m.source, label.source);
  }
  assert.equal(merged.labels.length, 170, "after the gap colour gives everyone their number back");
  for (const label of merged.labels) assert.equal(label.dancer, label.det + 1);
  assert.equal(merged.stats.labelledAppearance, 170 - main.labels.length);
  assert.equal(merged.stats.labelledDetections, 170);
});

test("a colour piece that contradicts the main model anywhere is dropped as a whole", () => {
  const frames = twoPeopleWithGap();
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const colour = runFrozen(colourVideo, 2, CLICKS);
  // 假的主模型结果：只在空档之后左边那个人的第一帧把他标成 2 号（与颜色相反），别处都没标
  const after = runIdentity(colourVideo, 2, CLICKS).labels.find((l) => l.det === 0 && colourVideo.pts[l.pos] > 5.4);
  assert.ok(after, "colour labels the left person after the gap");
  const main: IdentityResult = {
    labels: [{ pos: after.pos, det: 0, dancer: 2, source: "rule1" }],
    anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {},
  };
  const merged = mergeColourFallback(main, colourVideo, colour);
  assert.ok(merged.rejectedPieces >= 1);
  assert.deepEqual(merged.labels.filter((l) => l.pos === after.pos && l.det === 0), [main.labels[0]], "the main label wins");
  // 那一段颜色编号整段不用：左边那个人在那一帧之后没有颜色补的号；2 号也不会在同一帧再给右边的人
  assert.ok(merged.labels.every((l) => !(l.pos >= after.pos && l.det === 0 && l.source === "appearance")));
  assert.ok(merged.labels.every((l) => !(l.pos === after.pos && l.det === 1 && l.dancer === 2)));
  // 右边那个人与主模型不冲突，照常补
  assert.ok(merged.labels.some((l) => l.det === 1 && l.dancer === 2 && l.source === "appearance"));
});

// ---- 2026-11-18 Winter：主模型的跟踪方式让用户选（自动 / 积极 / 保守） ----
import { IDENTITY_DEFAULTS, mainModelParams } from "../src/cv/identity";
import { prepareFrames } from "../src/cv/identity/prepare";
import { TRACKER_DEFAULTS, trackDetections } from "../src/cv/identity/tracker";

const box = (cx: number, score = 0.9) => ({ bbox: [cx - 50, 100, cx + 50, 400] as [number, number, number, number], score, hist: null, valid: null });

test("tracking modes: conservative is the frozen design, the others add the tracker", () => {
  assert.equal(mainModelParams("conservative"), IDENTITY_DEFAULTS);
  assert.equal(mainModelParams("tracker").tracker?.crowdMinIou, undefined);
  assert.equal(mainModelParams("auto").tracker?.crowdMinIou, 0.4);
  // 用颜色的那份不受跟踪方式影响
  const frames = twoColouredPeople();
  const a = prepareIdentityVideo(frames, SIZE, { hz: 10, tracking: "tracker" });
  const b = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  assert.equal(a.params, b.params);
});

test("the tracker bridges a short gap of one moving dancer that the frozen linker leaves broken", () => {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 30; i += 1) {
    // 0.2 秒没有框
    frames.push({ frameIndex: i, pts: i / 10, detections: i === 10 || i === 11 ? [] : [box(100 + i * 8)] });
  }
  const prepared = prepareFrames(frames, IDENTITY_DEFAULTS);
  assert.equal(trackDetections(prepared, TRACKER_DEFAULTS).tracklets.length, 1);
  const frozen = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, tracking: "conservative" });
  assert.equal(frozen.tracklets.length, 2);
});

test("the tracker never hands one dancer's track to the other when they cross; it breaks instead", () => {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 40; i += 1) {
    // 两个人相向走过、在中间相遇
    frames.push({ frameIndex: i, pts: i / 10, detections: [box(200 + i * 15), box(800 - i * 15)] });
  }
  const prepared = prepareFrames(frames, IDENTITY_DEFAULTS);
  for (const T of [TRACKER_DEFAULTS, mainModelParams("auto").tracker!]) {
    const { tracklets } = trackDetections(prepared, T);
    for (const refs of tracklets) {
      // 同一条轨迹里，人框的横向位置只能朝一个方向走（不会从一个人跳到另一个人身上）
      const xs = Array.from(refs, (g) => prepared.bbox[g * 4]);
      const dirs = new Set(xs.slice(1).map((x, k) => Math.sign(x - xs[k])).filter((d) => d !== 0));
      assert.ok(dirs.size <= 1, `track jumps between dancers: ${xs.join(",")}`);
    }
  }
});

test("the analysis run records the tracking mode", () => {
  const frames = [];
  for (let step = 0; step < 50; step += 1) {
    frames.push({ timestamp: step / 10, detections: [{ bbox: { x1: 160, y1: 100, x2: 240, y2: 400 }, score: 0.9, footPoint: { x: 200, y: 400 }, hist: null, valid: null }] });
  }
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: 5, imageSize: { width: 1000, height: 500 }, frames,
  };
  const labels = Array.from({ length: 50 }, (_, pos) => ({ pos, det: 0, dancer: 1, source: "hard" as const }));
  const input = {
    detection, inputUri: "file:///dance.mov", expectedPeople: 1, labels, anchorTimes: [0], usableClicks: [1],
    consistencyCuts: 0, precheck: { C: 0, U: 0, X: 0, S: null, comparablePairs: 0 }, tier: "fair" as const,
    targetPoints: [{ x: 0.2, y: 0.8 }], calibration: null,
  };
  assert.equal(buildAnchoredAnalysisRun({ ...input, tracking: "auto" }).identity?.tracking, "auto");
  assert.equal(buildAnchoredAnalysisRun(input).identity?.tracking, undefined);
});

import { labelCoverage } from "../src/cv/anchorChoice";

test("label coverage counts at most K numbered people per frame", () => {
  const labels = [
    { pos: 0, dancer: 1 }, { pos: 0, dancer: 2 },
    { pos: 1, dancer: 1 }, { pos: 1, dancer: 1 },
  ];
  assert.equal(labelCoverage(labels, 4, 2), 3 / 8);
  assert.equal(labelCoverage([], 4, 2), 0);
  assert.equal(labelCoverage(labels, 0, 2), 0);
});

// 2026-11-22 真机反馈：没开颜色时点完 3 次名又被要求再点 3 次（到了第 6/6 次），而这段视频里五个人的衣服明明分得开。
// 点名不够时，如果服装分得开、而且让颜色补空确实能补上一截，就把「用服装颜色补空」作为不用再点名的另一条路摆出来。
import { extraNamingChoice } from "../src/cv/precheckVerdict";

test("when three namings leave gaps, colour gap-filling is offered instead of more namings only if clothing tells the dancers apart and it really fills", () => {
  const separable = { S: 0.6, comparablePairs: 10 };
  assert.equal(extraNamingChoice(0.82, null), "enough", "coverage is fine: nothing to ask");
  assert.equal(extraNamingChoice(0.7, { ...separable, coverage: 0.95 }), "enough");
  assert.equal(extraNamingChoice(0.45, null), "more-namings", "colour not measured: only more namings can help");
  assert.equal(extraNamingChoice(0.45, { ...separable, coverage: 0.88 }), "colour-or-namings");
  assert.equal(extraNamingChoice(0.45, { S: 0.1, comparablePairs: 10, coverage: 0.88 }), "more-namings",
    "similar clothing: colour would mislabel, so it is not suggested");
  assert.equal(extraNamingChoice(0.45, { S: null, comparablePairs: 0, coverage: 0.88 }), "more-namings");
  assert.equal(extraNamingChoice(0.45, { S: 0.6, comparablePairs: 3, coverage: 0.88 }), "more-namings", "too few samples to trust S");
  assert.equal(extraNamingChoice(0.45, { ...separable, coverage: 0.5 }), "more-namings", "colour fills almost nothing here");
});
