// 2026-11-30：认人第 1 步（点名挑时刻 + 颜色纠错 + 排除法收紧）行为测试
import assert from "node:assert/strict";
import test from "node:test";

import {
  ANCHOR_CHOICE_MIN_GAP_S,
  MAX_ANCHORS,
  initialAnchorCount,
  nearestClickableTime,
  pickNextAnchorChoice,
  pickNextAnchorTime,
  pickNextAnchorTimeLegacy,
} from "../src/cv/anchorChoice";
import {
  mergeColourFallback,
  prepareIdentityVideo,
  type AnchorClicks,
  type IdentityLabel,
  type IdentityRawFrame,
  type IdentityResult,
} from "../src/cv/identity";
import { runFrozen } from "../src/cv/identity/pipeline";
import {
  GUESSED_IDENTITY_CONFIDENCE,
  fillUnlabelledByElimination,
} from "../src/cv/identityFrames";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { HIST_BINS, HIST_REGIONS } from "../src/types/videoDetection";

const SIZE = { width: 1000, height: 500 };

function makeHist(bin: number): Float32Array {
  const h = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
  return h;
}

// ---------------------------------------------------------------------------
// B. 点名挑时刻（initialAnchorCount / MAX_ANCHORS / nearestClickableTime / pickNextAnchorChoice）
// ---------------------------------------------------------------------------

test("initialAnchorCount clamps ceil(durationS / 45) to [3, 5] and MAX_ANCHORS is 8", () => {
  assert.equal(MAX_ANCHORS, 8);
  assert.equal(ANCHOR_CHOICE_MIN_GAP_S, 10);
  assert.equal(initialAnchorCount(0), 3);
  assert.equal(initialAnchorCount(30), 3);
  assert.equal(initialAnchorCount(90), 3);
  assert.equal(initialAnchorCount(135), 3);
  assert.equal(initialAnchorCount(136), 4);
  assert.equal(initialAnchorCount(180), 4);
  assert.equal(initialAnchorCount(181), 5);
  assert.equal(initialAnchorCount(208.7), 5);
  assert.equal(initialAnchorCount(600), 5);
});

test("nearestClickableTime snaps occluded/overlapping moments to the closest clear frame within +-windowS", () => {
  // 2 个人，0..10s @ 10Hz：4.0..5.2s 两人完全重叠（不可点），其余时刻分开在 x=200 与 x=800。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 100; i += 1) {
    const pts = Math.round(i * 100) / 1000;
    const overlapping = pts >= 4.0 && pts <= 5.2;
    frames.push({
      frameIndex: i,
      pts,
      detections: overlapping
        ? [
          { bbox: [450, 100, 550, 400], score: 0.9, hist: null, valid: null },
          { bbox: [460, 100, 560, 400], score: 0.9, hist: null, valid: null },
        ]
        : [
          { bbox: [150, 100, 250, 400], score: 0.9, hist: null, valid: null },
          { bbox: [750, 100, 850, 400], score: 0.9, hist: null, valid: null },
        ],
    });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  // 本身可点的时刻直接返回该时刻
  assert.equal(nearestClickableTime(video, 2, 2.0, 3), 2.0);
  // 4.2s 不可点，向前 0.3s（3.9s）比向后 1.1s（5.3s）近，应挪到 3.9s
  assert.equal(nearestClickableTime(video, 2, 4.2, 3), 3.9);
  // 5.0s 不可点，向后 0.3s（5.3s）比向前 1.1s（3.9s）近，应挪到 5.3s
  assert.equal(nearestClickableTime(video, 2, 5.0, 3), 5.3);
  // 窗口缩到 0.2s 时 4.5s 周围没有可点帧 -> null
  assert.equal(nearestClickableTime(video, 2, 4.5, 0.2), null);
});

test("pickNextAnchorChoice targets after-crossing, after-missing, and gap moments and keeps legacy compatibility", () => {
  // 60 秒、2 人：0..60s 平时分开；27..29s 两人交叉互换左右；其余时刻平稳。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 600; i += 1) {
    const pts = Math.round(i * 100) / 1000;
    const t = Math.max(0, Math.min(1, (pts - 27) / 2));
    const x1 = 200 + 600 * t;
    const x2 = 800 - 600 * t;
    frames.push({
      frameIndex: i,
      pts,
      detections: [
        { bbox: [x1 - 40, 100, x1 + 40, 400], score: 0.9, hist: null, valid: null },
        { bbox: [x2 - 40, 100, x2 + 40, 400], score: 0.9, hist: null, valid: null },
      ],
    });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  const allLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    allLabels.push({ pos, det: 0, dancer: 1, source: "hard" });
    allLabels.push({ pos, det: 1, dancer: 2, source: "hard" });
  }

  const first = pickNextAnchorChoice(video, 2, [], [], null);
  assert.ok(first);
  assert.deepEqual(first.reason, { kind: "first" });
  assert.equal(pickNextAnchorTime(video, 2, [], [], null), first.time);
  assert.equal(pickNextAnchorTimeLegacy(video, 2, [], [], null), first.time);
  assert.deepEqual(pickNextAnchorTime(video, 2, [], [], null, { withReason: true }), first);

  // 第 2 次：已有锚点 [0]，27..29s 有明显交叉 -> 挑交叉结束后的 30s，原因为 after-crossing 且包含 1、2 号
  const second = pickNextAnchorChoice(video, 2, [0], [], allLabels);
  assert.ok(second);
  assert.equal(second.time, 30);
  assert.equal(second.reason.kind, "after-crossing");
  if (second.reason.kind === "after-crossing") {
    assert.deepEqual(second.reason.dancers, [1, 2]);
  }

  // 第 3 次：已有锚点 [0, 30]，27..29s 已被 30s 确认不再重复触发 -> 挑离已有点名最远的 60s（gap）
  const third = pickNextAnchorChoice(video, 2, [0, 30], [], allLabels);
  assert.ok(third);
  assert.equal(third.time, 60);
  assert.equal(third.reason.kind, "gap");

  // 缺号情形：42..44s 2 号没有编号 -> 挑 45s，原因为 after-missing
  const withMissing = allLabels.filter((l) => !(l.dancer === 2 && video.pts[l.pos] >= 42 && video.pts[l.pos] <= 44));
  const afterMissing = pickNextAnchorChoice(video, 2, [0, 30], [], withMissing);
  assert.ok(afterMissing);
  assert.equal(afterMissing.time, 45);
  assert.equal(afterMissing.reason.kind, "after-missing");
});

// ---------------------------------------------------------------------------
// C.1 颜色纠错（切开主模型矛盾段、双方互换解死锁、点名硬约束、弱颜色不乱改）
// ---------------------------------------------------------------------------

test("mergeColourFallback cuts contradicted main segments and resolves a 2-way swap while protecting anchor clicks", () => {
  // 2 个人（颜色 bin 10 vs bin 70），10 秒 @ 10Hz，中间 4.0..5.4s 空档；0s 处点名。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 100; i += 1) {
    const hidden = i >= 40 && i < 55;
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: hidden
        ? []
        : [
          { bbox: [100, 100, 200, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
          { bbox: [700, 100, 800, 400], score: 0.9, hist: makeHist(70), valid: [true, true, true] },
        ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }] }];
  const colour = runFrozen(colourVideo, 2, clicks);

  // 构造主模型在 5.5s 之后把 1、2 号完全互换（1->2、2->1）的错误结果，0..3.9s 正确
  const wrongMainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < 100; pos += 1) {
    if (pos >= 40 && pos < 55) continue;
    const swapped = pos >= 55;
    wrongMainLabels.push({ pos, det: 0, dancer: swapped ? 2 : 1, source: swapped ? "rule1" : "hard" });
    wrongMainLabels.push({ pos, det: 1, dancer: swapped ? 1 : 2, source: swapped ? "rule1" : "hard" });
  }
  const main: IdentityResult = {
    labels: wrongMainLabels,
    anchorFrameTimes: [0],
    usableClicks: [2],
    cuts: 0,
    stats: {},
  };

  const merged = mergeColourFallback(main, colourVideo, colour);
  assert.ok(merged.corrected >= 80, `expected >= 80 corrected detections, got ${merged.corrected}`);
  assert.ok(merged.cutMainSegments >= 2, `expected >= 2 cut segments, got ${merged.cutMainSegments}`);
  // 5.5s 之后全部被颜色纠回 det 0 -> 1、det 1 -> 2，且每帧每个编号只出现一次
  const afterLabels = merged.labels.filter((l) => l.pos >= 55);
  assert.equal(afterLabels.length, 90);
  for (const l of afterLabels) {
    assert.equal(l.dancer, l.det + 1);
    assert.equal(l.source, "appearance");
  }
  // 0s 的点名硬约束始终保持原编号
  const at0 = merged.labels.filter((l) => l.pos === 0);
  assert.deepEqual(at0.map((l) => [l.det, l.dancer]), [[0, 1], [1, 2]]);
});

test("mergeColourFallback does not override main when dancers wear identical clothing", () => {
  // 两人穿一模一样的颜色（同 bin 10）：calibration 无法区分，颜色不得覆盖主模型
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 60; i += 1) {
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: [
        { bbox: [100, 100, 200, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
        { bbox: [700, 100, 800, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
      ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }] }];
  const colour = runFrozen(colourVideo, 2, clicks);
  const mainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < 60; pos += 1) {
    const flipped = pos >= 30;
    mainLabels.push({ pos, det: 0, dancer: flipped ? 2 : 1, source: "rule1" });
    mainLabels.push({ pos, det: 1, dancer: flipped ? 1 : 2, source: "rule1" });
  }
  const merged = mergeColourFallback(
    { labels: mainLabels, anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {} },
    colourVideo,
    colour,
  );
  assert.equal(merged.corrected, 0);
  assert.equal(merged.cutMainSegments, 0);
});

// ---------------------------------------------------------------------------
// C.2 排除法收紧（只补缺 1 人 + 前后 1s 合理步速 + 不级联传播）
// ---------------------------------------------------------------------------

function makePoseFrame(
  timestamp: number,
  persons: Array<{ id: number; x: number; conf?: number }>,
  candidates: Array<{ x: number; score?: number }>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: SIZE,
    detectionCount: candidates.length,
    rawDetectionCount: candidates.length,
    detectionCandidates: candidates.map((c) => ({
      confidence: c.score ?? 0.9,
      keypoints: [],
      bbox: { x1: c.x - 40, y1: 100, x2: c.x + 40, y2: 400 },
      footPoint: { x: c.x, y: 400 },
    })),
    persons: persons.map((p) => ({
      targetDancerId: p.id,
      trackId: `dancer-${p.id}`,
      trackingState: "tracked",
      identityConfidence: p.conf ?? 1,
      confidence: 0.9,
      keypoints: [],
      bbox: { x1: p.x - 40, y1: 100, x2: p.x + 40, y2: 400 },
      footPoint: { x: p.x, y: 400 },
      needsReview: false,
    })),
    needsReview: persons.length < 3,
  };
}

test("fillUnlabelledByElimination fills a single missing dancer unless a real known place contradicts it, and never uses a guess as known", () => {
  // 3 个人（人高 300px）。审查第 1 轮必须改 2 起：一条补号链至少 5 帧；首尾矛盾不再只看前后 1 秒。
  // t=0.0：全员已知（1@200, 2@500, 3@800）
  // t=0.5–1.4：缺 2 号，空框一直在 x=550（链首离 t=0.0 的 2 号 50px）-> 整条补上（包括离真实编号超过 1 秒的帧）
  // t=3.0–3.4：缺 2 号，空框在 x=920（链尾离 t=3.5 的 2 号 x=200 达 720px > (0.5+2.5×0.1)×300=225px）-> 走不过去，整条不补
  //   （0.5–1.4 补的不当已知位置：不拿它去判 3.0 那一条）
  // t=3.5：全员已知（1@450, 2@200, 3@800）
  // t=4.5–4.7：缺 2 号，空框在 x=210，只有 3 帧 -> 成不了链，不补
  // t=5.0：缺 2、3 两人 -> 缺 >= 2 人，不应补
  const all = (t: number, two: number) => makePoseFrame(t, [{ id: 1, x: t < 3.45 ? 200 : 450 }, { id: 2, x: two }, { id: 3, x: 800 }],
    [{ x: t < 3.45 ? 200 : 450 }, { x: two }, { x: 800 }]);
  const missing2 = (t: number, box: number) => makePoseFrame(t, [{ id: 1, x: t < 3.45 ? 200 : 450 }, { id: 3, x: 800 }],
    [{ x: t < 3.45 ? 200 : 450 }, { x: box }, { x: 800 }]);
  const range = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 10) + 1 }, (_, k) => Math.round((from + k / 10) * 10) / 10);
  const frames: NativePoseFrameDetection[] = [
    all(0.0, 500),
    ...range(0.5, 1.4).map((t) => missing2(t, 550)),
    ...range(3.0, 3.4).map((t) => missing2(t, 920)),
    all(3.5, 200),
    ...range(4.5, 4.7).map((t) => missing2(t, 210)),
    makePoseFrame(5.0, [{ id: 1, x: 450 }], [{ x: 450 }, { x: 200 }, { x: 800 }]),
  ];
  // 帧是每秒 10 帧抽的、中间有空档：传 sampleFps = 10（审查第 2 轮 S3 起采样间隔按 1 / sampleFps 算；不传时按总时长 ÷ (帧数 − 1)
  // 估成 0.25 秒，最少帧数就成了 3）。
  const out = fillUnlabelledByElimination(frames, 3, 10);
  const at = (t: number) => out.find((frame) => Math.abs(frame.timestamp - t) < 1e-6)!;
  const two = (t: number) => at(t).persons.find((p) => p.targetDancerId === 2);
  const f05 = two(0.5);
  assert.ok(f05, "t=0.5 should be filled");
  assert.equal(f05.identityConfidence, GUESSED_IDENTITY_CONFIDENCE);
  assert.equal(f05.footPoint.x, 550);
  assert.equal(two(1.4)?.identityConfidence, GUESSED_IDENTITY_CONFIDENCE, "t=1.4 is filled: the whole chain, more than 1 s after the last real label");
  for (const t of range(3.0, 3.4)) assert.equal(two(t), undefined, `t=${t}: the chain cannot reach 2's next real place`);
  for (const t of range(4.5, 4.7)) assert.equal(two(t), undefined, `t=${t}: 3 frames are too short to be a chain`);
  assert.equal(at(5.0).persons.length, 1, "t=5.0 missing 2 dancers must not be filled");
});
