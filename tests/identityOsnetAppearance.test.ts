// 2026-12-16 派活单 D：外观特征向量（电脑端 OSNet）+ 余弦相似度，和颜色直方图并存。
// 检测带 embedding 时自动用 osnet 模式；不带时一切照旧（identityPort 的逐位对拍守着颜色那条路）。
import assert from "node:assert/strict";
import test from "node:test";

import {
  prepareIdentityVideo,
  runIdentity,
  withoutColour,
  type AnchorClicks,
  type IdentityRawFrame,
  type IdentityVideo,
} from "../src/cv/identity";
import { calibrate, makeSamples, zScore, type AppearanceContext } from "../src/cv/identity/appearance";
import { normalizedEmbedding, prepareFrames, IDENTITY_DEFAULTS } from "../src/cv/identity/prepare";
import { toIdentityFrames } from "../src/cv/identityFrames";
import { HIST_BINS, HIST_REGIONS, type VideoDetectionResult } from "../src/types/videoDetection";
import { attachEmbeddings, decodeSidecar } from "../tools/pose-eval/osnetSidecar";

const DIM = 24;
const SIZE = { width: 1000, height: 500 };

const hist = (bin: number): Float32Array => {
  const h = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
  return h;
};

/** 确定性的伪随机（LCG），让每帧特征带一点噪声。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

/** 三个人的"身份"方向：各占三分之一维度，加噪声（同人余弦约 0.9，异人约 0.1）。 */
function embeddingOf(person: number, noise: () => number): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM; i += 1) {
    const base = Math.floor((i * 3) / DIM) === person ? 1 : 0;
    v[i] = base + 0.25 * noise();
  }
  return v;
}

/** 每帧每个原始框是谁（0 = A / 1 号，1 = B / 2 号，2 = C / 3 号，-1 = 两人并成的框）。 */
const WHO = new Map<string, number>();

/**
 * 三个人衣服颜色完全一样（颜色直方图分不开），10 Hz 走 12 秒：A 从左走到右、B 从右走到左，5.5–6.5 秒交叉时
 * 检测只出一个低分并框（两人分不开，像真实的遮挡）；C 一直站在右边。框按 x 从左到右排（检测器的常见顺序，
 * 所以交叉后 A 变成第 2 个框）。withEmbedding = true 时每个单人框带外观特征（三人方向不同）。
 */
function crossingSameColour(withEmbedding: boolean): IdentityRawFrame[] {
  const noise = rng(7);
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 120; i += 1) {
    const t = i / 10;
    const ax = 100 + 50 * t;
    const bx = 700 - 50 * t;
    const det = (x: number, person: number, score = 0.9) => ({
      bbox: [x, 100, x + 100, 400] as [number, number, number, number],
      score,
      hist: hist(10),
      valid: [true, true, true] as [boolean, boolean, boolean],
      ...(withEmbedding && person >= 0 ? { embedding: embeddingOf(person, noise) } : {}),
      person,
    });
    const people = t >= 5.5 && t < 6.5 ? [det((ax + bx) / 2, -1, 0.4)] : [det(ax, 0), det(bx, 1)];
    people.push(det(880, 2));
    people.sort((p, q) => p.bbox[0] - q.bbox[0]);
    const pts = Math.round(i * 100) / 1000;
    people.forEach((p, n) => WHO.set(`${i}|${n}`, p.person));
    frames.push({ frameIndex: i, pts, detections: people.map(({ person: _p, ...d }) => d) });
  }
  return frames;
}

const CLICKS: AnchorClicks[] = [{ pts: 0, points: [
  { dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }, { dancer: 3, x: 0.93, y: 0.5 },
] }];

/** 每个标签对不对（并框不计）。返回对、错、交叉后（7 秒起）A / B 标对的个数。 */
function score(video: IdentityVideo, labels: { pos: number; det: number; dancer: number }[]): { right: number; wrong: number; rightAfter: number } {
  let right = 0;
  let wrong = 0;
  let rightAfter = 0;
  for (const l of labels) {
    const who = WHO.get(`${video.frameIndex[l.pos]}|${l.det}`) as number;
    if (who < 0) continue;
    const ok = l.dancer === who + 1;
    if (ok) right += 1;
    else wrong += 1;
    if (ok && who < 2 && video.pts[l.pos] > 7) rightAfter += 1;
  }
  return { right, wrong, rightAfter };
}

test("no embedding: prepareFrames adds no appearance fields (colour mode exactly as before)", () => {
  const prepared = prepareFrames(crossingSameColour(false), IDENTITY_DEFAULTS);
  for (const key of ["appearanceMode", "hasEmbedding", "embedding", "hasAppearance"]) {
    assert.equal(key in prepared, false, `${key} must not exist without embeddings`);
  }
  const video = prepareIdentityVideo(crossingSameColour(false), SIZE, { hz: 10 });
  assert.equal(video.appearanceMode, undefined);
  assert.equal(video.calibration.mode, undefined);
});

test("embedding present: mode is picked automatically, vectors are L2-normalised", () => {
  const video = prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10 });
  assert.equal(video.appearanceMode, "osnet");
  assert.equal(video.hasEmbedding?.filter((v) => v === 1).length, video.detectionCount - 10, "every single-person box has one, the 10 merged boxes do not");
  const e = video.embedding?.[0] as Float32Array;
  let n = 0;
  for (const x of e) n += x * x;
  assert.ok(Math.abs(Math.sqrt(n) - 1) < 1e-5);
  assert.equal(video.calibration.mode, "osnet");
  assert.equal(video.calibration.source, "video");
  assert.ok(video.calibration.pos > video.calibration.neg + 0.3, "same person ≫ other person in cosine");
  assert.equal(prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10, appearance: "colour" }).appearanceMode, undefined,
    "appearance: colour forces the colour path even with embeddings");
  assert.equal(normalizedEmbedding([0, 0, 0], 3), null);
  assert.equal(normalizedEmbedding([1, 2], 3), null, "wrong length = no embedding");
  assert.deepEqual(Array.from(normalizedEmbedding([3, 4], 2) ?? []).map((v) => Math.round(v * 100) / 100), [0.6, 0.8]);
});

test("osnet z separates two people the colour histogram cannot", () => {
  const colourVideo = prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10, appearance: "colour" }) as AppearanceContext & IdentityVideo;
  const osnetVideo = prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10 }) as AppearanceContext & IdentityVideo;
  const pick = (v: IdentityVideo, det: number, lo: number, hi: number) => {
    const refs: number[] = [];
    for (let pos = lo; pos < hi; pos += 1) refs.push(v.frameStart[pos] + det);
    return makeSamples(v, refs, 20);
  };
  // 前 3 秒做库，3–5 秒做查询（都在交叉前，框顺序 A、B、C 不变）
  const zc = (v: AppearanceContext & IdentityVideo, q: number, g: number) => zScore(v, pick(v, q, 30, 50), pick(v, g, 0, 30)) as number;
  assert.equal(zc(colourVideo, 0, 0), zc(colourVideo, 0, 1), "colour: self and other look the same");
  assert.ok(zc(osnetVideo, 0, 0) > 0.8 && zc(osnetVideo, 0, 1) < 0.2, `osnet: ${zc(osnetVideo, 0, 0)} vs ${zc(osnetVideo, 0, 1)}`);
});

test("fused z = alpha · z(osnet) + (1 − alpha) · z(colour), each with its own calibration", () => {
  const frames = crossingSameColour(true);
  // 颜色要有点区别才看得出加权：B 换一种颜色
  for (const f of frames) f.detections[1].hist = hist(70);
  const fused = prepareIdentityVideo(frames, SIZE, { hz: 10, appearance: "fused" }) as AppearanceContext & IdentityVideo;
  const osnet = prepareIdentityVideo(frames, SIZE, { hz: 10, appearance: "osnet" }) as AppearanceContext & IdentityVideo;
  const colour = prepareIdentityVideo(frames, SIZE, { hz: 10, appearance: "colour" }) as AppearanceContext & IdentityVideo;
  assert.equal(fused.appearanceMode, "fused");
  assert.ok(fused.calibration.colourPart, "fused keeps the colour calibration too");
  assert.equal(fused.calibration.pos, osnet.calibration.pos);
  assert.equal(fused.calibration.colourPart?.pos, colour.calibration.pos);
  const refs = (det: number, lo: number, hi: number) => Array.from({ length: hi - lo }, (_, k) => fused.frameStart[lo + k] + det);
  for (const [q, g] of [[0, 0], [0, 1], [1, 0]]) {
    const a = makeSamples(fused, refs(q, 30, 50), 20);
    const b = makeSamples(fused, refs(g, 0, 30), 20);
    const zf = zScore(fused, a, b) as number;
    const zo = zScore(osnet, a, b) as number;
    const zcol = zScore(colour, a, b) as number;
    assert.ok(Math.abs(zf - (0.5 * zo + 0.5 * zcol)) < 1e-9, `${zf} vs ${zo} / ${zcol}`);
  }
  const alpha = prepareIdentityVideo(frames, SIZE, { hz: 10, params: { ...IDENTITY_DEFAULTS, appearance: "fused", fusedAlpha: 1 } }) as AppearanceContext & IdentityVideo;
  const a = makeSamples(alpha, refs(0, 30, 50), 20);
  const b = makeSamples(alpha, refs(1, 0, 30), 20);
  assert.ok(Math.abs((zScore(alpha, a, b) as number) - (zScore(osnet, a, b) as number)) < 1e-9, "fusedAlpha 1 = osnet only");
  // calibrate 本身也按模式走
  assert.equal(calibrate(osnet, osnet.tracklets, osnet.params).mode, "osnet");
  assert.equal(calibrate(colour, colour.tracklets, colour.params).mode, undefined);
});

test("same-colour crossing: osnet keeps both numbers after the crossing, colour cannot tell them apart", () => {
  const osnetVideo = prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10 });
  const colourVideo = prepareIdentityVideo(crossingSameColour(true), SIZE, { hz: 10, appearance: "colour" });
  const o = score(osnetVideo, runIdentity(osnetVideo, 3, CLICKS).labels);
  const c = score(colourVideo, runIdentity(colourVideo, 3, CLICKS).labels);
  assert.equal(o.wrong, 0, `osnet: no wrong number (${JSON.stringify(o)})`);
  assert.ok(o.rightAfter >= 80, `osnet labels both people after the crossing (${o.rightAfter} / 100)`);
  assert.ok(c.wrong > 0 || c.rightAfter < o.rightAfter, `colour is worse after the crossing (${JSON.stringify(c)})`);
});

test("main model (colourCues: false) drops embeddings too; toIdentityFrames passes them through", () => {
  const frames = crossingSameColour(true);
  const stripped = withoutColour(frames);
  assert.ok(stripped.every((f) => f.detections.every((d) => !("embedding" in d))));
  assert.ok(frames[0].detections[0].embedding, "input untouched");
  assert.equal(prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, appearance: "osnet" }).appearanceMode, undefined);

  const emb = new Float32Array([0.6, 0.8]);
  const result: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "ios", model: "m", detectionFps: 10, durationSeconds: 1,
    imageSize: SIZE,
    frames: [{ timestamp: 0, detections: [
      { bbox: { x1: 0, y1: 0, x2: 10, y2: 20 }, score: 0.9, footPoint: { x: 5, y: 20 }, hist: null, valid: null, embedding: emb },
      { bbox: { x1: 20, y1: 0, x2: 30, y2: 20 }, score: 0.9, footPoint: { x: 25, y: 20 }, hist: null, valid: null },
    ] }],
  };
  const out = toIdentityFrames(result);
  assert.equal(out[0].detections[0].embedding, emb);
  assert.equal("embedding" in out[0].detections[1], false);
});

test("OSNet sidecar: decodes uint16, aligns by frame time + box even when rows are dropped / frames reordered", () => {
  const q = (v: number) => Math.round(((v + 1) / 2) * 65535);
  const values = [1, 0, 0, 1, -1, 0.5];
  const bin = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    bin[2 * i] = q(v) & 255;
    bin[2 * i + 1] = q(v) >> 8;
  });
  const rawFrames = [
    { t: 0.1, d: [[10, 0, 20, 30, 0.9], [0, 0, 0, 0, 0.9], [40, 0, 50, 30, 0.4]] },
    { t: 0.0, d: [[1, 2, 3, 4, 0.9]] },
  ];
  const sidecar = decodeSidecar({ dim: 2, count: 3, frames: [{ t: 0.1, e: [0, 1, -1] }, { t: 0.0, e: [2] }] }, bin);
  assert.ok(Math.abs(sidecar.vectors[5] - 0.5) < 1e-4);
  // normalize 之后：坏行（x2 = x1）被丢、帧按时间排序
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "pc", model: "m", detectionFps: 10, durationSeconds: 0.1, imageSize: SIZE,
    frames: [
      { timestamp: 0.0, detections: [{ bbox: { x1: 1, y1: 2, x2: 3, y2: 4 }, score: 0.9, footPoint: { x: 2, y: 4 }, hist: null, valid: null }] },
      { timestamp: 0.1, detections: [
        { bbox: { x1: 10, y1: 0, x2: 20, y2: 30 }, score: 0.9, footPoint: { x: 15, y: 30 }, hist: null, valid: null },
        { bbox: { x1: 40, y1: 0, x2: 50, y2: 30 }, score: 0.4, footPoint: { x: 45, y: 30 }, hist: null, valid: null },
      ] },
    ],
  };
  const r = attachEmbeddings(detection, rawFrames, sidecar);
  assert.deepEqual(r, { attached: 2, withFeature: 3 });
  assert.deepEqual(Array.from(detection.frames[1].detections[0].embedding ?? []).map((v) => Math.round(v * 1000) / 1000), [1, 0]);
  assert.ok(Math.abs((detection.frames[0].detections[0].embedding ?? [])[0] + 1) < 1e-4);
  assert.equal(detection.frames[1].detections[1].embedding, undefined, "score < 0.5: no feature");
  assert.throws(() => attachEmbeddings(detection, [rawFrames[0]], sidecar), /帧数/);
  assert.throws(() => decodeSidecar({ dim: 2, count: 4, frames: [] }, bin), /长度/);
});
