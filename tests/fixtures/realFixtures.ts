/**
 * 真实数据关键片段（审查第 1 轮建议 4）：tests/fixtures/*.json.gz，由 make-real-fixtures.mjs 从手机导出的 ITZY 文件裁出。
 * 不依赖「下载」目录里的大文件，干净工作区里也守得住卡 2、卡 3 一列、卡 5 补号、T08 / T15 走动段，
 * 以及（审查第 2 轮 C4）主人点名改好的卡 9+10、15+16、19、20。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import type { GroundPlane } from "../../src/cv/groundPlane";
import type { StageCalibration } from "../../src/types";
import type { Formation } from "../../src/types/formation";
import type {
  AutoFormationAnalysisRun, NativePoseFrameDetection, NativePoseKeypoint, NativePosePerson,
} from "../../src/types/nativePose";

type PackedKeypoints = Array<[number, number, number] | 0>;
type PackedPerson = [number, number, number, number, number, number, number, number, number, number, number, PackedKeypoints];
type PackedCandidate = [number, number, number, number, number, number, number, PackedKeypoints];
type PackedFrame = [number, number, PackedPerson[], PackedCandidate[] | null];

interface PackedFixture {
  source: string;
  expectedPeople: number;
  sampleFps: number;
  imageSize: { width: number; height: number };
  calibration: StageCalibration | null;
  keypoints: string[];
  states: string[];
  frames: PackedFrame[];
  formations?: Formation[];
  segments?: AutoFormationAnalysisRun["segments"];
  ground?: GroundPlane | null;
}

export interface RealFixture {
  source: string;
  expectedPeople: number;
  sampleFps: number;
  calibration: StageCalibration | null;
  frames: NativePoseFrameDetection[];
  formations?: Formation[];
  segments?: AutoFormationAnalysisRun["segments"];
  ground?: GroundPlane | null;
}

export function fixturePath(name: string): string {
  return path.resolve(process.cwd(), "tests", "fixtures", name);
}

export function loadRealFixture(name: string): RealFixture {
  const packed = JSON.parse(zlib.gunzipSync(fs.readFileSync(fixturePath(name))).toString("utf8")) as PackedFixture;
  const keypoints = (list: PackedKeypoints): NativePoseKeypoint[] => list.flatMap((item, index) =>
    item === 0 ? [] : [{ name: packed.keypoints[index], x: item[0], y: item[1], score: item[2] }]);
  const box = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2 });
  const frames = packed.frames.map(([timestamp, needsReview, persons, candidates]): NativePoseFrameDetection => ({
    timestamp,
    imageSize: { ...packed.imageSize },
    persons: persons.map(([id, state, identityConfidence, confidence, x1, y1, x2, y2, fx, fy, review, kps]): NativePosePerson => ({
      ...(id >= 0 ? { targetDancerId: id } : {}),
      trackId: id >= 0 ? `dancer-${id}` : "unlabelled",
      trackingState: packed.states[state] as NativePosePerson["trackingState"],
      identityConfidence, confidence, keypoints: keypoints(kps),
      bbox: box(x1, y1, x2, y2), footPoint: { x: fx, y: fy }, needsReview: review === 1,
    } as NativePosePerson)),
    ...(candidates ? {
      detectionCount: candidates.length,
      rawDetectionCount: candidates.length,
      detectionCandidates: candidates.map(([confidence, x1, y1, x2, y2, fx, fy, kps]) => ({
        confidence, bbox: box(x1, y1, x2, y2), footPoint: { x: fx, y: fy }, keypoints: keypoints(kps),
      })),
    } : {}),
    needsReview: needsReview === 1,
  }));
  return {
    source: packed.source, expectedPeople: packed.expectedPeople, sampleFps: packed.sampleFps, calibration: packed.calibration,
    frames,
    ...(packed.formations ? { formations: packed.formations } : {}),
    ...(packed.segments ? { segments: packed.segments } : {}),
    ...(packed.ground !== undefined ? { ground: packed.ground } : {}),
  };
}

/** 把片段写成一个临时 .dance（回放工具只读文件），回放完由调用方删掉。 */
export function fixtureAsDanceFile(fixture: RealFixture, tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "choreo-fixture-"));
  const file = path.join(dir, `${tag}.dance`);
  fs.writeFileSync(file, JSON.stringify({
    calibration: fixture.calibration,
    autoAnalysis: {
      engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: fixture.sampleFps,
      expectedPeople: fixture.expectedPeople, targetPoints: [], frames: fixture.frames,
    },
  }));
  return file;
}

export function removeFixtureDanceFile(file: string): void {
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
}

/** 依赖「下载」目录大文件的测试跳过时，说清楚缺什么、关键片段由哪条测试守着。 */
export function skipMissing(t: { skip: (message?: string) => void }, file: string, coveredBy: string): void {
  const message = `跳过：缺少 ${file}（真实数据整曲回归；${coveredBy}）`;
  console.warn(`[skip] ${message}`);
  t.skip(message);
}
