// 行为基准：整条识别管线（点名时刻 → 认人 → 站位段 → 队形 → 时间线、路线、过渡说明、增减人重排、对调）
// 在真实素材上每一步的输出，和 tests/fixtures/pipelineSnapshot.json 里记下的指纹比。
// 重构算法时这条测试不变，说明每一步的输出没有变；有意改了行为，就看清楚差在哪一步，再刷新指纹：
//
//   npm run build:tests
//   node --test .tmp-tests/build/tests/pipelineSnapshot.test.js                        # 比
//   UPDATE_PIPELINE_SNAPSHOT=1 node --test .tmp-tests/build/tests/pipelineSnapshot.test.js   # 刷新（PowerShell：$env:UPDATE_PIPELINE_SNAPSHOT=1）
//
// 素材两种：
// - tests/fixtures/itzy5-*.json.gz：仓库里自带（已认好人的逐帧结果），哪里都会跑，CI 也跑。
// - .tmp-tests/identity-port/fixtures/*.json + *.hist.bin：原始检测加点名，只在主人电脑上有（77 MB，不进 git），
//   没有就跳过并说明。认人内核这一段只有它们守得住，所以动 src/cv/identity 或认人前后的代码要在有素材的机器上跑。
//
// 对不上时，每一步的完整输出写到 .tmp-tests/pipeline-snapshot/<素材>.<步骤>.json，两份代码各跑一遍就能逐行比。
// 数字保留 12 位有效数字：不同机器、不同 Node 版本的数学函数末位可能差一点，这不算行为变化。
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";

import { labelCoverage, pickAnchorBatch, pickNextAnchorChoice } from "../src/cv/anchorChoice";
import { rearrangeOptions, refitAfterAdd, refitAfterRemove } from "../src/cv/formationRefit";
import { buildFormationTimeline, stageAtTime, timelineSegments } from "../src/cv/formationTimeline";
import { identityPrecheck, prepareIdentityVideo, runIdentity, selectAnchorTimes } from "../src/cv/identity/index";
import { assembleFormationRunFromFrames, assembleFormationRunStages, buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { fillUnlabelledByElimination } from "../src/cv/identityFrames";
import { deriveIdentityPrecheckTier } from "../src/cv/precheckVerdict";
import { buildTrajectories } from "../src/cv/realTrajectories";
import { identityDoubts, nextConfirmationTime, rebuildWithSwap } from "../src/cv/runCorrections";
import { summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import { normalizeNativePoseAnalysisResponse } from "../src/services/storedAnalysisNormalization";
import { displayFormationName } from "../src/text/displayNames";
import { transitionLine } from "../src/text/transitionText";
import type { StageCalibration } from "../src/types";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";
import { HIST_BINS, HIST_REGIONS, type VideoDetectionResult } from "../src/types/videoDetection";
import { loadRealFixture } from "./fixtures/realFixtures";

const SNAPSHOT_FILE = path.resolve(process.cwd(), "tests", "fixtures", "pipelineSnapshot.json");
const DUMP_DIR = path.resolve(process.cwd(), ".tmp-tests", "pipeline-snapshot");
const LOCAL_FIXTURES = path.resolve(process.cwd(), ".tmp-tests", "identity-port", "fixtures");
const UPDATE = process.env.UPDATE_PIPELINE_SNAPSHOT === "1";

const IN_REPO = ["itzy5-0-17", "itzy5-26-44", "itzy5-84-102", "itzy5-140-160", "itzy5-168-196", "itzy5-t08-t15"];
const LOCAL_ONLY = ["case1", "case3", "studio-05", "studio-06", "studio-08", "studio-10"];

type Stages = Record<string, unknown>;
type Snapshot = Record<string, Record<string, string>>;

/** 写成稳定的文字：时间戳去掉，Map / Set / 类型数组展开，数字保留 12 位有效数字。 */
function canonical(value: unknown): string {
  return JSON.stringify(value, (key, item) => {
    if (key === "processedAt" || key === "generatedAt") return undefined;
    if (item instanceof Map) return { __map: [...item] };
    if (item instanceof Set) return { __set: [...item] };
    if (ArrayBuffer.isView(item)) return { __array: Array.from(item as unknown as ArrayLike<number>) };
    if (typeof item === "number") return Number.isFinite(item) ? Number(item.toPrecision(12)) : String(item);
    return item;
  }) ?? "undefined";
}

const fingerprint = (text: string) => `${crypto.createHash("sha1").update(text).digest("hex").slice(0, 12)}:${text.length}`;

/** 从一份识别结果往后的每一步：时间线、路线、任意时刻的舞台、过渡说明、增减人重排、待确认、对调、存盘再读。 */
function downstream(stages: Stages, run: AutoFormationAnalysisRun, duration: number, calibration: StageCalibration | null): void {
  stages.run = run;
  const timeline = buildFormationTimeline(run.formations, run.segments);
  stages.timeline = timeline;
  const trajectories = buildTrajectories(run, run.formations, calibration);
  stages.trajectories = trajectories;
  stages.segments = timelineSegments(timeline, duration, trajectories);
  const moments: unknown[] = [];
  for (let time = 0; time < duration; time += 0.37) moments.push(stageAtTime(timeline, time, trajectories));
  stages.stage = moments;
  stages.summaries = run.formations.slice(1).map((formation, index) => {
    const before = run.formations[index].dancers;
    const after = formation.dancers;
    return [summarizeTransition(before, after), transitionLine(before, after), after.map((dancer) => summarizeDancerMove(before, after, dancer.id))];
  });
  stages.rearrange = run.formations.slice(0, 6).map((formation) => rearrangeOptions(formation.dancers));
  stages.refit = run.formations.slice(0, 4).filter((formation) => formation.dancers.length > 0).map((formation) => [
    refitAfterRemove(formation.dancers, [formation.dancers[0].id]),
    refitAfterAdd(formation.dancers, { id: 99, name: "x", color: "#fff" }),
  ]);
  stages.doubts = identityDoubts(run);
  stages.names = run.formations.map((formation) => displayFormationName(formation.name));
  if (run.identity && run.expectedPeople > 1) {
    stages.swap = rebuildWithSwap(run, calibration, duration / 2, 1, 2);
    stages.nextConfirmation = nextConfirmationTime(run, duration / 2, 1, 2);
  }
  stages.stored = normalizeNativePoseAnalysisResponse(JSON.parse(JSON.stringify(run)), "coreml");
}

/** 仓库自带的片段：逐帧结果已经带编号，从「补号」开始跑到底。 */
function runLabelledFixture(name: string): Stages {
  const fixture = loadRealFixture(`${name}.json.gz`);
  const stages: Stages = {};
  const frames = fillUnlabelledByElimination(fixture.frames, fixture.expectedPeople, fixture.sampleFps);
  stages.filled = frames;
  const input = {
    unidentifiedHolds: true, frames, expectedPeople: fixture.expectedPeople, calibration: fixture.calibration,
    sampleFps: fixture.sampleFps, maxFormations: 80, platform: "ios", model: "m", engine: "coreml" as const, targetPoints: [],
  };
  for (const [key, value] of Object.entries(assembleFormationRunStages(input))) stages[`assemble.${key}`] = value;
  downstream(stages, assembleFormationRunFromFrames(input), fixture.frames[fixture.frames.length - 1].timestamp + 0.1, fixture.calibration);
  return stages;
}

interface LocalFixture {
  K: number;
  hz: number;
  image_size: [number, number];
  clicks: Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }>;
  frames: Array<{ frame_index: number; pts: number; dets: Array<{ bbox: [number, number, number, number]; score: number; h: number }> }>;
}

/** 主人电脑上的素材：原始检测加点名，从挑点名时刻、认人一路跑到底。 */
function runDetectionFixture(name: string): Stages {
  const fixture = JSON.parse(fs.readFileSync(path.join(LOCAL_FIXTURES, `${name}.json`), "utf8")) as LocalFixture;
  const bytes = fs.readFileSync(path.join(LOCAL_FIXTURES, `${name}.hist.bin`));
  const rows = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const width = HIST_REGIONS + HIST_REGIONS * HIST_BINS;
  const raw = fixture.frames.map((frame) => ({
    frameIndex: frame.frame_index,
    pts: frame.pts,
    detections: frame.dets.map((det) => {
      if (det.h < 0) return { bbox: det.bbox, score: det.score, hist: null, valid: null };
      const row = rows.subarray(det.h * width, (det.h + 1) * width);
      return { bbox: det.bbox, score: det.score, hist: row.slice(HIST_REGIONS), valid: [row[0] > 0, row[1] > 0, row[2] > 0] as [boolean, boolean, boolean] };
    }),
  }));
  const imageSize = { width: fixture.image_size[0], height: fixture.image_size[1] };
  const people = fixture.K;
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "dev", model: "fixture", detectionFps: fixture.hz,
    durationSeconds: raw[raw.length - 1].pts + 1 / fixture.hz, imageSize,
    frames: raw.map((frame) => ({ timestamp: frame.pts, detections: frame.detections.map((det) => ({
      bbox: { x1: det.bbox[0], y1: det.bbox[1], x2: det.bbox[2], y2: det.bbox[3] }, score: det.score,
      footPoint: { x: (det.bbox[0] + det.bbox[2]) / 2, y: det.bbox[3] }, hist: det.hist, valid: det.valid,
    })) })),
  };
  const stages: Stages = {};
  const main = prepareIdentityVideo(raw, imageSize, { hz: fixture.hz, colourCues: false, tracking: "auto" });
  const colour = prepareIdentityVideo(raw, imageSize, { hz: fixture.hz });

  // 点名前：一个一个挑时刻、一次挑一批、内核自己的挑法。
  const picked: number[] = [];
  stages.anchorPicks = Array.from({ length: 4 }, () => {
    const choice = pickNextAnchorChoice(main, people, picked, [], null);
    if (choice) picked.push(choice.time);
    return choice;
  });
  stages.anchorBatch = pickAnchorBatch(main, people, 4);
  stages.anchorTimes = selectAnchorTimes(main, people);

  // 点名后：预检、认人（App 的做法是主模型加颜色兜底；只用主模型的也记一份）。
  const precheck = identityPrecheck(colour, people, fixture.clicks);
  stages.precheck = precheck;
  const tier = deriveIdentityPrecheckTier(people, precheck, { colourCues: true });
  stages.tier = tier;
  const identity = runIdentity(main, people, fixture.clicks, { colourFallback: colour });
  stages.identity = identity;
  stages.identityMainOnly = runIdentity(main, people, fixture.clicks);
  stages.coverage = labelCoverage(identity.labels, main.frameCount, people);
  stages.extraNaming = pickNextAnchorChoice(main, people, fixture.clicks.map((click) => click.pts), [], identity.labels,
    { conflictEvents: identity.conflictEvents ?? [] });

  const targetPoints = Array.from({ length: people }, (_, index) => {
    const point = fixture.clicks.flatMap((click) => click.points).find((item) => item.dancer === index + 1);
    return point ? { x: point.x, y: point.y } : { x: 0.5, y: 0.5 };
  });
  const run = buildAnchoredAnalysisRun({
    mergeEvents: identity.mergeEvents, routeEvidence: identity.routeEvidence,
    mirrorExclusion: null, detection, inputUri: name, expectedPeople: people, labels: identity.labels,
    excludedDetections: identity.excludedDetections, anchorTimes: identity.anchorFrameTimes, usableClicks: identity.usableClicks,
    consistencyCuts: identity.cuts, precheck, tier: tier.tier, colourCues: true, tracking: "auto",
    referenceTime: fixture.clicks[0].pts, targetPoints, calibration: null, clicks: fixture.clicks,
  });
  downstream(stages, run, detection.durationSeconds, null);
  return stages;
}

function check(name: string, stages: Stages): void {
  const texts = Object.fromEntries(Object.entries(stages).map(([stage, value]) => [stage, canonical(value)]));
  const actual = Object.fromEntries(Object.entries(texts).map(([stage, text]) => [stage, fingerprint(text)]));
  const snapshot: Snapshot = fs.existsSync(SNAPSHOT_FILE) ? JSON.parse(fs.readFileSync(SNAPSHOT_FILE, "utf8")) : {};
  if (UPDATE) {
    snapshot[name] = actual;
    const sorted = Object.fromEntries(Object.keys(snapshot).sort().map((key) => [key, snapshot[key]]));
    fs.writeFileSync(SNAPSHOT_FILE, `${JSON.stringify(sorted, null, 1)}\n`);
    return;
  }
  const expected = snapshot[name];
  assert.ok(expected, `${name} 还没有记过指纹：确认输出是对的以后，带 UPDATE_PIPELINE_SNAPSHOT=1 跑一次`);
  const changed = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter((stage) => expected[stage] !== actual[stage]);
  if (changed.length > 0) {
    fs.mkdirSync(DUMP_DIR, { recursive: true });
    for (const stage of changed) if (texts[stage] !== undefined) fs.writeFileSync(path.join(DUMP_DIR, `${name}.${stage}.json`), texts[stage]);
  }
  assert.deepEqual(changed, [], `${name}：这些步骤的输出变了（完整输出在 .tmp-tests/pipeline-snapshot/，换一份代码再跑一遍就能逐行比）`);
}

for (const name of IN_REPO) {
  test(`pipeline output is unchanged on ${name}`, () => check(name, runLabelledFixture(name)));
}

for (const name of LOCAL_ONLY) {
  test(`pipeline output from raw detections is unchanged on ${name}`, (t) => {
    if (!fs.existsSync(path.join(LOCAL_FIXTURES, `${name}.json`))) {
      t.skip(`${name} 的素材不在 .tmp-tests/identity-port/fixtures（只在主人电脑上有）；认人内核这一段这次没有比`);
      return;
    }
    check(name, runDetectionFixture(name));
  });
}
