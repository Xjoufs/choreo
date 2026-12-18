/**
 * 从手机导出的 ITZY 文件（未命名编舞(5).dance，约 30 MB，不进仓库）裁出真实数据回归要用的关键片段（审查第 1 轮建议 4）。
 * 只留帧、人、候选框，关键点只留用得上的两髋两踝，数字取 1 位小数（分数 3 位），gzip 存。
 *
 * 用法（仓库根目录，先 npm run build:tests）：
 *   node tests/fixtures/make-real-fixtures.mjs ["C:/Users/<你>/Downloads/未命名编舞(5).dance"] [--only 文件名,文件名]
 * --only 只重写列出的几个（审查第 2 轮 C4 加新片段时用它，没动已有的三个）；只写原始帧片段时不需要 build。
 *
 * 生成：
 * - itzy5-0-17.json.gz：0–17 秒原始帧（卡 2 过渡、卡 3 一列），回放时照常重跑排除法补号；
 * - itzy5-26-44.json.gz：26–44 秒原始帧（卡 5 前后 4 号被挡、整段排除法补号）；
 * - itzy5-t08-t15.json.gz：T08（68.8–85.1）、T15（139.7–146.6）两段过渡连同前后站定段的帧（已补号），
 *   加上整曲回放归整后的这几个队形和站定段、整曲估出来的地面：走位线直接用它们算，不在片段上重新切段、重估地面。
 * 审查第 2 轮 C4（S16）：主人点名改好的卡，原始帧片段，回放时照常重跑补号、切段、合并、归整：
 * - itzy5-84-102.json.gz：卡 9+10 合成 92.3–99.0 一段前三后二。90–100 秒太窄（92.3–93.8 / 93.9–99.1 合不起来），要留前后文；
 * - itzy5-140-160.json.gz：卡 15 并进 16，146.6–156.6 一段前三后二，代表时刻不在 151.6–153.8 的原地大动作里；
 * - itzy5-168-196.json.gz：卡 19 179.1–186.1 前宽后窄的 2-1-2（前后错开）、卡 20 187.5–189.5 前二后三。
 *   卡 20 靠地面：这份文件没校准，站位按片段里的帧估的地面换算。从 172 秒以前起裁和整曲一致；174 秒以后起裁，地面估得不同，
 *   卡 20 变成前窄后宽的 2-1-2（地面换成整曲估的，哪个窗口都是前二后三）。所以从 168 秒起裁，带上卡 18 的大半段。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? new Set((args[onlyAt + 1] ?? "").split(",").filter(Boolean)) : null;
if (onlyAt >= 0) args.splice(onlyAt, 2);
const wanted = (name) => !only || only.has(name);

const source = args[0] ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
const KEYPOINTS = ["left_hip", "right_hip", "left_ankle", "right_ankle"];
const STATES = ["tracked", "lost", "predicted", "occluded"];
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;

const packKeypoints = (list) => KEYPOINTS.map((name) => {
  const hit = (list ?? []).filter((k) => k.name === name).sort((a, b) => b.score - a.score)[0];
  return hit ? [r1(hit.x), r1(hit.y), r3(hit.score)] : 0;
});
const packBox = (b) => [r1(b.x1), r1(b.y1), r1(b.x2), r1(b.y2)];
const packPerson = (p) => {
  const state = STATES.indexOf(p.trackingState);
  if (state < 0) throw new Error(`unknown trackingState ${p.trackingState}`);
  return [p.targetDancerId ?? -1, state, r3(p.identityConfidence), r3(p.confidence), ...packBox(p.bbox),
    r1(p.footPoint.x), r1(p.footPoint.y), p.needsReview ? 1 : 0, packKeypoints(p.keypoints)];
};
const packCandidate = (c) => [r3(c.confidence), ...(c.bbox ? packBox(c.bbox) : [0, 0, 0, 0]),
  c.footPoint ? r1(c.footPoint.x) : 0, c.footPoint ? r1(c.footPoint.y) : 0, packKeypoints(c.keypoints)];
const packFrame = (f) => [r3(f.timestamp), f.needsReview ? 1 : 0, f.persons.map(packPerson),
  Array.isArray(f.detectionCandidates) ? f.detectionCandidates.map(packCandidate) : null];

function write(name, body) {
  const file = path.join(root, "tests", "fixtures", name);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(body)), { level: 9 });
  fs.writeFileSync(file, gz);
  console.log(`${name}: ${body.frames.length} frames, ${(gz.length / 1024).toFixed(1)} KB`);
}

const raw = JSON.parse(fs.readFileSync(source, "utf8"));
const auto = raw.autoAnalysis;
const frames = [...auto.frames].sort((a, b) => a.timestamp - b.timestamp);
const meta = {
  source: path.basename(source), expectedPeople: auto.expectedPeople, sampleFps: auto.sampleFps || 10,
  imageSize: frames[0].imageSize, calibration: raw.calibration ?? null, keypoints: KEYPOINTS, states: STATES,
  person: "[targetDancerId, state, identityConfidence, confidence, x1, y1, x2, y2, footX, footY, needsReview, keypoints]",
  candidate: "[confidence, x1, y1, x2, y2, footX, footY, keypoints]",
  frame: "[timestamp, needsReview, persons, detectionCandidates]",
};
const within = (list, from, to) => list.filter((f) => f.timestamp >= from - 1e-6 && f.timestamp <= to + 1e-6);

const rawSlices = [
  ["itzy5-0-17.json.gz", 0, 17],
  ["itzy5-26-44.json.gz", 26, 44],
  // 审查第 2 轮 C4：主人点名改好的卡 9+10、15+16、19 / 20（见文件头）。
  ["itzy5-84-102.json.gz", 84, 102],
  ["itzy5-140-160.json.gz", 140, 160],
  ["itzy5-168-196.json.gz", 168, 196],
];
for (const [name, from, to] of rawSlices) {
  if (wanted(name)) write(name, { ...meta, from, to, frames: within(frames, from, to).map(packFrame) });
}
if (!wanted("itzy5-t08-t15.json.gz")) process.exit(0);
const { replayRunOf } = require(path.join(root, ".tmp-tests/build/tools/replay/replayDance.js"));
const { estimateGroundPlane } = require(path.join(root, ".tmp-tests/build/src/cv/groundPlane.js"));

// 走位线：整曲回放（补号、切段、归整）以后的帧和队形，截 T08、T15 两段过渡和前后站定段。
const replayed = replayRunOf(source);
const formations = [...replayed.regularizedRun.formations].sort((a, b) => a.videoTime - b.videoTime);
const spanOf = new Map(replayed.regularizedRun.segments.map((s) => [s.linkedFormationId, s]));
const transitionAt = (time) => {
  for (let i = 1; i < formations.length; i += 1) {
    const a = spanOf.get(formations[i - 1].formationId);
    const b = spanOf.get(formations[i].formationId);
    if (a && b && a.endTime <= time && time <= b.startTime) return [formations[i - 1], formations[i], a, b];
  }
  throw new Error(`no transition at ${time}`);
};
const picked = [transitionAt(75), transitionAt(145)];
const keepFormations = picked.flatMap(([f, g]) => [f, g]);
const keepSegments = picked.flatMap(([, , a, b]) => [a, b]);
const windows = picked.map(([, , a, b]) => [a.startTime, b.endTime]);
const routeFrames = replayed.frames.filter((f) => windows.some(([from, to]) => f.timestamp >= from - 1e-6 && f.timestamp <= to + 1e-6));
const slim = (formation) => ({
  formationId: formation.formationId, name: formation.name, videoTime: formation.videoTime,
  isAIGenerated: true, isManuallyEdited: false,
  dancers: formation.dancers.map((d) => ({ id: d.id, name: d.name, x: d.x, y: d.y })),
  ...(formation.rawDancers ? { rawDancers: formation.rawDancers.map((d) => ({ id: d.id, name: d.name, x: d.x, y: d.y })) } : {}),
});
write("itzy5-t08-t15.json.gz", {
  ...meta, windows,
  ground: replayed.calibration?.calibrated ? null : estimateGroundPlane(replayed.frames),
  formations: keepFormations.map(slim),
  segments: keepSegments.map((s) => ({ linkedFormationId: s.linkedFormationId, startTime: s.startTime, endTime: s.endTime })),
  // 走位线只用人（不用候选框），省一半体积。
  frames: routeFrames.map((f) => { const packed = packFrame(f); packed[3] = null; return packed; }),
});
