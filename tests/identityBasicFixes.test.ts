// 派活单 A（basic-fixes 第 1 步）认人修复的行为回归测试：
// 1. toIdentityFrames 透传 keypoints，使 bodyLength 生效；
// 2. mergeColourFallback 按视频可分度 S 设门禁，且非 appearance 来源（rule1/rule2）同样受余量检查；
// 3. tracker.ts 交叉歧义检查纳入近期丢失轨迹与低分框，避免活跃轨迹抢框互换；
// 4. fillUnlabelledByElimination 防固化对调护栏（同伴为推断号或同伴刚在空框处跳走时不盲补）。
import assert from "node:assert/strict";
import test from "node:test";

import { EXTRA_NAMING_EDGE_GAP_S, shouldSuggestExtraNaming } from "../src/cv/anchorChoice";
import {
  HIST_BINS,
  HIST_REGIONS,
  mergeColourFallback,
  prepareIdentityVideo,
  type AnchorClicks,
  type IdentityLabel,
  type IdentityRawFrame,
  type IdentityResult,
} from "../src/cv/identity";
import { runFrozen } from "../src/cv/identity/pipeline";
import { mainModelParams, prepareFrames } from "../src/cv/identity/prepare";
import { trackDetections } from "../src/cv/identity/tracker";
import {
  GUESSED_IDENTITY_CONFIDENCE,
  INFERRED_IDENTITY_CONFIDENCE,
  fillUnlabelledByElimination,
} from "../src/cv/identityFrames";
import { toIdentityFrames, type VideoDetectionResult } from "../src/native/videoDetection";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

const SIZE = { width: 1920, height: 1080 };

function makeHist(weights: Array<[number, number]>): Float32Array {
  const h = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r += 1) {
    for (const [bin, w] of weights) h[r * HIST_BINS + bin] = w;
  }
  return h;
}

// ---------------------------------------------------------------------------
// 1. toIdentityFrames 透传 keypoints
// ---------------------------------------------------------------------------

test("1. toIdentityFrames forwards keypoints so prepareIdentityVideo computes finite bodyLength", () => {
  const detection: VideoDetectionResult = {
    source: "native",
    engine: "coreml",
    platform: "ios",
    model: "rtmo-l",
    detectionFps: 10,
    durationSeconds: 0.2,
    imageSize: SIZE,
    frames: [
      {
        timestamp: 0,
        detections: [
          {
            bbox: { x1: 400, y1: 200, x2: 520, y2: 600 },
            score: 0.95,
            footPoint: { x: 460, y: 600 },
            hist: null,
            valid: null,
            keypoints: [
              { name: "left_hip", x: 450, y: 380, score: 0.9 },
              { name: "right_hip", x: 470, y: 380, score: 0.9 },
              { name: "left_ankle", x: 450, y: 580, score: 0.9 },
              { name: "right_ankle", x: 470, y: 580, score: 0.9 },
            ],
          },
        ],
      },
    ],
  };
  const rawFrames = toIdentityFrames(detection);
  assert.equal(rawFrames[0].detections[0].keypoints?.length, 4);
  const video = prepareIdentityVideo(rawFrames, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  assert.ok(Number.isFinite(video.bodyLength[0]), `expected finite bodyLength, got ${video.bodyLength[0]}`);
  assert.ok(Math.abs(video.bodyLength[0] - 200) < 1e-6, `expected hip-to-ankle length 200, got ${video.bodyLength[0]}`);
});

// ---------------------------------------------------------------------------
// 2. mergeColourFallback：低可分度 S 门禁 + 非 appearance 来源余量检查
// ---------------------------------------------------------------------------

test("2a. mergeColourFallback disables main overrides when clothing separability S is low", () => {
  // 3 人，4 个点名锚点（0s、5s、10s、15s，comparablePairs = 12 >= 4）：
  // 0s 时 1、2 号颜色因强光倒挂（10% 分位可分度 S < 0），5/10/15s 与 18..22s 一致；
  // 使颜色分支在 18..22s 自信地标出 det0=1、det1=2（zCol - zMain >= 0.50），旧代码不查 S 会直接切开主模型。
  const hA = makeHist([[10, 1.0]]);
  const hB = makeHist([[20, 1.0]]);
  const hC = makeHist([[60, 1.0]]);
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 230; i += 1) {
    const t = Math.round(i * 100) / 1000;
    if ((i >= 25 && i < 30) || (i >= 75 && i < 80) || (i >= 125 && i < 130) || (i >= 170 && i < 180)) {
      frames.push({ frameIndex: i, pts: t, detections: [] });
      continue;
    }
    const flippedAtFirst = t < 2.5;
    const hist0 = flippedAtFirst ? hB : hA;
    const hist1 = flippedAtFirst ? hA : hB;
    frames.push({
      frameIndex: i,
      pts: t,
      detections: [
        { bbox: [200, 200, 320, 600], score: 0.95, hist: hist0, valid: [true, true, true] },
        { bbox: [900, 200, 1020, 600], score: 0.95, hist: hist1, valid: [true, true, true] },
        { bbox: [1500, 200, 1620, 600], score: 0.95, hist: hC, valid: [true, true, true] },
      ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  assert.equal(colourVideo.calibration.source, "video", "fixture precondition: video-level calibration");
  const clicks: AnchorClicks[] = [0, 5, 10, 15].map((pts) => ({
    pts,
    points: [
      { dancer: 1, x: 260 / SIZE.width, y: 400 / SIZE.height },
      { dancer: 2, x: 960 / SIZE.width, y: 400 / SIZE.height },
      { dancer: 3, x: 1560 / SIZE.width, y: 400 / SIZE.height },
    ],
  }));
  const colour = runFrozen(colourVideo, 3, clicks);
  const gAfter = colourVideo.frameStart[180];
  const pidAfter = colour.final.pieces.pidOfDet[gAfter];
  assert.equal(colour.final.labels.get(pidAfter), 1, "fixture precondition: colour branch labels det0=1 after 18s");
  // 主模型在 18..22.9s 给 det0=2、det1=1（与颜色库 3/4 锚点相反）；由于 S < 0，颜色不得切开主模型
  const mainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < frames.length; pos += 1) {
    if (frames[pos].detections.length === 0) continue;
    const after = pos >= 180;
    mainLabels.push({ pos, det: 0, dancer: after ? 2 : 1, source: "hard" });
    mainLabels.push({ pos, det: 1, dancer: after ? 1 : 2, source: "hard" });
    mainLabels.push({ pos, det: 2, dancer: 3, source: "hard" });
  }
  const merged = mergeColourFallback(
    { labels: mainLabels, anchorFrameTimes: [0, 5, 10, 15], usableClicks: [3, 3, 3, 3], cuts: 0, stats: {} },
    colourVideo,
    colour,
  );
  assert.equal(merged.cutMainSegments, 0, "low separability S must block colour from cutting main model");
  assert.equal(merged.corrected, 0, "low separability S must not override main labels");
});

test("2b. mergeColourFallback checks colour margin on non-appearance (rule2) fallback pieces too", () => {
  // 2 人穿可区分的衣服（d1=h1, d2=h2），0s 点名；4.0..5.4s 空档后，
  // 颜色支路靠 rule2 给 det0 猜了 d1（但 det0 实际穿着 h2，外观明显更像 d2），且 det1 未被标 d1（无同帧冲突）。
  const h1 = makeHist([[10, 1.0]]);
  const h2 = makeHist([[70, 1.0]]);
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 100; i += 1) {
    const t = Math.round(i * 100) / 1000;
    if (i >= 40 && i < 55) {
      frames.push({ frameIndex: i, pts: t, detections: [] });
      continue;
    }
    frames.push({
      frameIndex: i,
      pts: t,
      detections: [
        { bbox: [200, 200, 320, 600], score: 0.95, hist: i >= 55 ? h2 : h1, valid: [true, true, true] },
        { bbox: [1200, 200, 1320, 600], score: 0.95, hist: i >= 55 ? h1 : h2, valid: [true, true, true] },
      ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const clicks: AnchorClicks[] = [{
    pts: 0,
    points: [
      { dancer: 1, x: 260 / SIZE.width, y: 400 / SIZE.height },
      { dancer: 2, x: 1260 / SIZE.width, y: 400 / SIZE.height },
    ],
  }];
  const colour = runFrozen(colourVideo, 2, clicks);
  const g0 = colourVideo.frameStart[55];
  const g1 = g0 + 1;
  const pid0 = colour.final.pieces.pidOfDet[g0];
  const pid1 = colour.final.pieces.pidOfDet[g1];
  assert.ok(pid0 >= 0 && pid1 >= 0 && pid0 !== pid1);
  // 模拟颜色支路用 rule2 把穿 h2 的 det0 错猜成 d1、穿 h1 的 det1 错猜成 d2
  const patchedSource = new Map(colour.final.source);
  const patchedLabels = new Map(colour.final.labels);
  patchedSource.set(pid0, "rule2");
  patchedLabels.set(pid0, 1);
  patchedSource.set(pid1, "rule2");
  patchedLabels.set(pid1, 2);
  const patchedColour = {
    ...colour,
    final: { ...colour.final, source: patchedSource, labels: patchedLabels },
  };
  // 主模型只标了 0..3.9s，5.5s 后全空
  const mainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < 40; pos += 1) {
    mainLabels.push({ pos, det: 0, dancer: 1, source: "hard" });
    mainLabels.push({ pos, det: 1, dancer: 2, source: "hard" });
  }
  const merged = mergeColourFallback(
    { labels: mainLabels, anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {} },
    colourVideo,
    patchedColour,
  );
  const badFill = merged.labels.filter((l) => l.pos >= 55 && l.det === 0 && l.dancer === 1);
  assert.equal(badFill.length, 0, "rule2 fallback piece whose colour strongly matches another dancer must be rejected");
});

// ---------------------------------------------------------------------------
// 3. tracker.ts：交叉时低分框与刚丢轨迹参与歧义判断
// ---------------------------------------------------------------------------

test("3a. tracker blocks ambiguity when a low-score competing box overlaps during a crossing (aespa 104.44s pattern)", () => {
  // 复现 aespa 104.0–104.6s 实测交叉模式：
  // 前景舞者 F（宽 ~310 高 ~625）交叉前有轻微右摆（1227->1266）再向左经过背景舞者 B（宽 ~205 高 ~515）；
  // 在交叉帧 t=0.4s，F 的框为高分 0.98，B 的框因短暂遮挡掉到低分 0.46 (< highScore 0.50)。
  // 旧逻辑中第一轮只看高分框，B 看不到自己的低分框从而抢走 F 的框，第二轮 F 被迫接走 B 的低分框，整条轨迹互换！
  const seq: Array<{ t: number; f: [number, number, number, number, number]; b: [number, number, number, number, number] }> = [
    { t: 0.0, f: [1070, 273, 1384, 898, 0.98], b: [975, 295, 1185, 822, 0.98] },
    { t: 0.1, f: [1109, 277, 1423, 889, 0.98], b: [983, 283, 1193, 821, 0.98] },
    { t: 0.2, f: [1045, 306, 1404, 935, 0.98], b: [997, 314, 1214, 818, 0.92] },
    { t: 0.3, f: [1030, 311, 1347, 939, 0.99], b: [995, 313, 1202, 825, 0.54] },
    { t: 0.4, f: [954, 310, 1243, 932, 0.98], b: [1063, 284, 1254, 836, 0.46] },
    { t: 0.5, f: [924, 278, 1221, 943, 0.96], b: [1139, 300, 1268, 839, 0.91] },
    { t: 0.6, f: [900, 278, 1195, 943, 0.97], b: [1170, 300, 1305, 839, 0.94] },
  ];
  const frames: IdentityRawFrame[] = seq.map((row, frameIndex) => ({
    frameIndex,
    pts: row.t,
    detections: [
      { bbox: [row.f[0], row.f[1], row.f[2], row.f[3]], score: row.f[4], hist: null, valid: null },
      { bbox: [row.b[0], row.b[1], row.b[2], row.b[3]], score: row.b[4], hist: null, valid: null },
    ],
  }));
  const params = mainModelParams("auto");
  const prepared = prepareFrames(frames, params);
  const { trackletOf } = trackDetections(prepared, params.tracker!);
  const detAt = (pos: number, rawIdx: number) => {
    for (let g = prepared.frameStart[pos]; g < prepared.frameStart[pos + 1]; g += 1) {
      if (prepared.detRawIndex[g] === rawIdx) return g;
    }
    return -1;
  };
  const fBefore = trackletOf[detAt(1, 0)];
  const bBefore = trackletOf[detAt(1, 1)];
  const fAfter = trackletOf[detAt(5, 0)];
  const bAfter = trackletOf[detAt(5, 1)];
  assert.notEqual(fAfter, bBefore, "background dancer's track must not steal foreground dancer's box");
  assert.notEqual(bAfter, fBefore, "foreground dancer's track must not swap onto background dancer's box");
});

test("3b. tracker includes recently lost tracks in active-round ambiguity rival check", () => {
  // 舞者 A（高 320）从 x=400 静止站立，0.3s 处短暂消失（丢 1 帧，进入 lostRows）；
  // 舞者 B（高 320）从左向右走近（0.0..0.3s: x=260, 290, 320, 340），0.4s 时 B 被挡住消失，只剩 A 重新出现在 x=385。
  // 活跃轨迹 B 离 x=385 距离较近，而刚丢 1 帧的 A 预测位置就在 x=400（更近！）。
  // 旧逻辑中 activeRows 看不到 lostRows，B 会在无 rival 阻拦下直接抢走 A 的框。
  const box = (cx: number): [number, number, number, number] => [cx - 60, 300, cx + 60, 620];
  const det = (cx: number) => ({ bbox: box(cx), score: 0.95, hist: null, valid: null });
  const frames: IdentityRawFrame[] = [
    { frameIndex: 0, pts: 0.0, detections: [det(260), det(400)] },
    { frameIndex: 1, pts: 0.1, detections: [det(290), det(400)] },
    { frameIndex: 2, pts: 0.2, detections: [det(320), det(400)] },
    // 0.3s：A(400) 漏检 1 帧，B 走到 345
    { frameIndex: 3, pts: 0.3, detections: [det(345)] },
    // 0.4s：B 被挡消失，A 重新出现在 390（距 B 的预测 370 很近，但 A 刚丢 1 帧预测就在 400）
    { frameIndex: 4, pts: 0.4, detections: [det(390)] },
    { frameIndex: 5, pts: 0.5, detections: [det(395)] },
  ];
  const params = mainModelParams("auto");
  const prepared = prepareFrames(frames, params);
  const { trackletOf } = trackDetections(prepared, params.tracker!);
  const bStart = trackletOf[prepared.frameStart[0] + 0];
  const aAt4 = trackletOf[prepared.frameStart[4] + 0];
  assert.notEqual(aAt4, bStart, "active track B must not silently steal recently-lost track A's reappearing box");
});

// ---------------------------------------------------------------------------
// 4. fillUnlabelledByElimination：防固化对调护栏
// ---------------------------------------------------------------------------

function makeElimFrame(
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
      confidence: c.score ?? 0.95,
      keypoints: [],
      bbox: { x1: c.x - 50, y1: 300, x2: c.x + 50, y2: 650 },
      footPoint: { x: c.x, y: 650 },
    })),
    persons: persons.map((p) => ({
      targetDancerId: p.id,
      trackId: `dancer-${p.id}`,
      trackingState: "tracked",
      identityConfidence: p.conf ?? 1,
      confidence: 0.95,
      keypoints: [],
      bbox: { x1: p.x - 50, y1: 300, x2: p.x + 50, y2: 650 },
      footPoint: { x: p.x, y: 650 },
      needsReview: false,
    })),
    needsReview: persons.length < 3,
  };
}

test("4a. fillUnlabelledByElimination refuses to fill when any labelled peer is an inferred (0.8) label", () => {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 20; i += 1) {
    const t = Math.round(i * 100) / 1000;
    if (i < 5 || i > 15) {
      frames.push(makeElimFrame(t, [{ id: 1, x: 400 }, { id: 2, x: 800 }, { id: 3, x: 1200 }], [{ x: 400 }, { x: 800 }, { x: 1200 }]));
    } else {
      // 同伴 1 号是并框后推断号（0.8），不能拿“1、3 号一定对”做前提把空框补给 2 号
      frames.push(makeElimFrame(
        t,
        [{ id: 1, x: 400, conf: INFERRED_IDENTITY_CONFIDENCE }, { id: 3, x: 1200, conf: 1 }],
        [{ x: 400 }, { x: 800 }, { x: 1200 }],
      ));
    }
  }
  const out = fillUnlabelledByElimination(frames, 3, 10);
  const filled = out.filter((f) => f.persons.some((p) => p.targetDancerId === 2 && p.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6));
  assert.equal(filled.length, 0, "must not run elimination when a peer on the frame has identityConfidence < 1");
});

test("4b. fillUnlabelledByElimination refuses to cement an upstream swap when another dancer just occupied the unlabelled box", () => {
  // 0.0..0.9s: d1@400, d2@800, d3@1200；
  // 1.0..1.9s: 上游错号把 d1 贴到了 x=800（实为 d2），x=400 留空、缺 d2；
  // 2.0..2.9s: 恢复 d1@400, d2@800, d3@1200（但即便 2.0s 缺失/远离，1.0s 的边界就能看出 x=400 刚才是 d1！）
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 19; i += 1) {
    const t = Math.round(i * 100) / 1000;
    if (i < 10) {
      frames.push(makeElimFrame(t, [{ id: 1, x: 400 }, { id: 2, x: 800 }, { id: 3, x: 1200 }], [{ x: 400 }, { x: 800 }, { x: 1200 }]));
    } else {
      // 1.0..1.9s：d1 跳到 800，400 留空，缺 d2；注意如果 d2 在 0.9s 就在 800（距 400 = 400px > 0.75*350=262px），
      // 换成 d2 最后一次已知在 0.0s（距 1.0s 有 1.0s，允许 (0.5+2.5*1)*350=1050px，旧首尾检查抓不到！）
      frames.push(makeElimFrame(t, [{ id: 1, x: 800 }, { id: 3, x: 1200 }], [{ x: 400 }, { x: 800 }, { x: 1200 }]));
    }
  }
  // 清除 0.1..0.9s 的 d2，让 d2 自己的首尾检查因间隔 1.0s 放宽而失效，只剩“d1 在 0.9s 刚站在这个空框上”的线索
  for (let i = 1; i < 10; i += 1) {
    frames[i] = { ...frames[i], persons: frames[i].persons.filter((p) => p.targetDancerId !== 2) };
  }
  const out = fillUnlabelledByElimination(frames, 3, 10);
  const filled = out.filter((f) => f.timestamp >= 0.95 && f.persons.some((p) => p.targetDancerId === 2 && p.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6));
  assert.equal(filled.length, 0, "must not stamp missing dancer onto a box that another dancer just occupied right before the chain");
});

// ---------------------------------------------------------------------------
// 5. shouldSuggestExtraNaming：补点名不只看 85% 覆盖率
// ---------------------------------------------------------------------------

test("5. shouldSuggestExtraNaming triggers on unresolved conflicts or long clickable head/tail gaps even above 85% coverage", () => {
  // 120 秒、2 人全程清晰可点
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 120; i += 1) {
    frames.push({
      frameIndex: i,
      pts: i,
      detections: [
        { bbox: [200, 200, 320, 600], score: 0.95, hist: null, valid: null },
        { bbox: [1200, 200, 1320, 600], score: 0.95, hist: null, valid: null },
      ],
    });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 1, colourCues: false });
  assert.equal(EXTRA_NAMING_EDGE_GAP_S, 40);

  // 覆盖率 90%、锚点均匀分布在 20/60/100s（头尾空窗均 20s <= 40s）、无冲突 -> 不提示补点
  const ok = shouldSuggestExtraNaming(video, 2, [20, 60, 100], 0.90);
  assert.equal(ok.suggest, false);
  assert.equal(ok.reason, null);

  // 覆盖率 90%，但 42s 处存在未解决的 conflictEvent（42..57s 无锚点）-> 提示补点
  const conflict = shouldSuggestExtraNaming(video, 2, [20, 60, 100], 0.90, {
    conflictEvents: [{ time: 42 }],
  });
  assert.equal(conflict.suggest, true);
  assert.equal(conflict.reason, "conflict");
  assert.equal(conflict.unresolvedConflicts, 1);

  // 若 50s 处已有锚点覆盖了 42s 的冲突（在 +15s 内）-> 不再提示
  const conflictCovered = shouldSuggestExtraNaming(video, 2, [20, 50, 100], 0.90, {
    conflictEvents: [{ time: 42 }],
  });
  assert.equal(conflictCovered.suggest, false);

  // 覆盖率 90%，但锚点都在前半段 [15, 45, 70]（片尾空窗 50s > 40s 且有可点帧）-> 提示补点
  const tailGap = shouldSuggestExtraNaming(video, 2, [15, 45, 70], 0.90);
  assert.equal(tailGap.suggest, true);
  assert.equal(tailGap.reason, "edge-gap");
  assert.equal(tailGap.unanchoredTailS, 50);

  // 若片尾 70..120s 全部无人（无任何可点帧），即使空窗 50s 也不空问用户
  const emptyTailFrames = frames.map((f) => (f.pts > 72 ? { ...f, detections: [] } : f));
  const emptyTailVideo = prepareIdentityVideo(emptyTailFrames, SIZE, { hz: 1, colourCues: false });
  const noClickableTail = shouldSuggestExtraNaming(emptyTailVideo, 2, [15, 45, 70], 0.90);
  assert.equal(noClickableTail.suggest, false);
});
