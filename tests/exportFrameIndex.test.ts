import * as fs from "node:fs";

import { exportProjectJSON, importProjectJSON, serializeProjectRecord, stateToProjectFile, withExplicitFrameIndices } from "../src/services/projectStorage";
import { fixturePath, loadRealFixture } from "./fixtures/realFixtures";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function frame(timestamp: number, frameIndex?: number) {
  return {
    timestamp,
    ...(frameIndex === undefined ? {} : { frameIndex }),
    imageSize: { width: 1920, height: 1080 },
    persons: [],
    needsReview: false,
  };
}

const run = {
  engine: "coreml",
  platform: "ios",
  model: "pose-960-coreml",
  sampleFps: 10,
  expectedPeople: 1,
  processedAt: "2026-10-25T00:00:00.000Z",
  applicationStatus: "applied",
  frames: [frame(0), frame(1), frame(2.5), frame(3, 77)],
  segments: [],
  formations: [],
  formationMarkers: [],
  formationTransitions: [],
} as unknown as AutoFormationAnalysisRun;

const withIndices = withExplicitFrameIndices(run);
assertEqual(withIndices.fps, 10, "导出写出顶层 fps");
assertEqual(withIndices.frames[0].frameIndex, 0, "frameIndex 由 timestamp × fps 得到（0）");
assertEqual(withIndices.frames[1].frameIndex, 10, "frameIndex 由 timestamp × fps 得到（10）");
assertEqual(withIndices.frames[2].frameIndex, 25, "frameIndex 由 timestamp × fps 得到（25）");
assertEqual(withIndices.frames[3].frameIndex, 77, "已有 frameIndex 不被覆盖");

const noFpsRun = {
  ...run,
  sampleFps: 0,
  frames: [frame(0), frame(1)],
} as unknown as AutoFormationAnalysisRun;
const noFpsOut = withExplicitFrameIndices(noFpsRun);
assertEqual(noFpsOut.fps, undefined, "fps 无效时不写顶层 fps");
assertEqual(noFpsOut.frames[0].frameIndex, undefined, "fps 无效时不写 frameIndex（不拿数组下标兜底）");
assertEqual(noFpsOut.frames[1].frameIndex, undefined, "fps 无效时每帧都不写 frameIndex");

const state = {
  choreography: {
    title: "Export frame index",
    bpm: 120,
    timeSignature: "4/4",
    dancers: [],
    beatMarkers: [],
    waveform: [],
    formations: [],
    formationMarkers: [],
  },
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  videoInfo: null,
  calibration: null,
  autoAnalysis: run,
  formationTransitions: [],
} as never;

const editor = {
  beat: 0,
  segment: "Video",
  selectedId: 1,
  editMode: "Select",
  pathStrength: 50,
  visible: true,
  solo: false,
  currentTime: 0,
  playbackSpeed: 1,
} as never;

const exported = JSON.parse(exportProjectJSON(state, editor));
assertEqual(exported.autoAnalysis.fps, 10, "导出 JSON 顶层带 fps");
assertEqual(exported.autoAnalysis.frames[1].frameIndex, 10, "导出 JSON 每帧带 frameIndex");
assertEqual(exported.autoAnalysis.frames[2].frameIndex, 25, "导出 JSON 的 frameIndex 按 sampleFps 换算");
assertEqual(exported.autoAnalysis.frames[3].frameIndex, 77, "导出 JSON 保留已有 frameIndex");

const nanRun = {
  ...run,
  frames: [frame(Number.NaN), frame(1)],
} as unknown as AutoFormationAnalysisRun;
const nanOut = JSON.parse(JSON.stringify(withExplicitFrameIndices(nanRun)));
assertEqual("frameIndex" in nanOut.frames[0], false, "timestamp 非有限时不写 frameIndex（否则序列化成 null）");
assertEqual(nanOut.frames[1].frameIndex, 10, "其余帧照常写 frameIndex");

// KW-3 / smooth-1：保存时把记住的帧文本拼进去，写下去的字节必须和整份直接 JSON.stringify 一模一样，
// 现在的读取器读出来也一样。真实手机片段（带关键点、候选框）逐个核对，本机存档和分享副本两种写法都核对。
// 两次序列化之间时钟可能跳 1 毫秒：修改时间总是「现在」，创建时间在没存过的项目上也是「现在」，比较前都抹掉。
const withoutClock = (json: string) => json.replace(/"(createdAt|modifiedAt)":"[^"]*"/g, '"$1":""');
const realFixtureNames = fs.readdirSync(fixturePath(".")).filter((name) => name.endsWith(".json.gz"));
assertEqual(realFixtureNames.length > 0, true, "真实片段在仓库里");
for (const name of realFixtureNames) {
  const fixture = loadRealFixture(name);
  const realRun = {
    ...run,
    sampleFps: fixture.sampleFps,
    frames: fixture.frames,
    segments: fixture.segments ?? [],
    formations: fixture.formations ?? [],
    nativeDiagnostics: { source: "native", inputUri: "file:///private/var/mobile/video.mov" },
  } as unknown as AutoFormationAnalysisRun;
  const previewRun = { ...realRun, applicationStatus: "preview", frames: fixture.frames.slice(0, 40) } as AutoFormationAnalysisRun;
  const realState = {
    ...(state as object),
    projectId: "real",
    projectCreatedAt: "2026-01-02T03:04:05.000Z",
    choreography: { ...(state as { choreography: object }).choreography, title: `真实片段 "${name}" \\ choreo-frames:` , formations: fixture.formations ?? [] },
    autoAnalysis: realRun,
    analysisPreview: previewRun,
    reviewSource: "preview",
  } as never;
  for (const portable of [false, true]) {
    // 连存两次：第二次用的是记住的帧文本。
    serializeProjectRecord(realState, editor, { portable });
    const record = serializeProjectRecord(realState, editor, { portable });
    const plain = JSON.stringify(stateToProjectFile(realState, editor, { portable }));
    assertEqual(withoutClock(record.json) === withoutClock(plain), true, `${name} portable=${portable}：存档字节与直接序列化相同`);
    assertEqual(JSON.stringify(importProjectJSON(withoutClock(record.json))) === JSON.stringify(importProjectJSON(withoutClock(plain))), true, `${name}：读取器读出来相同`);
    assertEqual(record.outline.autoAnalysis?.frames.length, 0, "去帧副本不带逐帧数据");
    assertEqual(record.outline.analysisPreview?.frames.length, 0, "去帧副本的预览也不带逐帧数据");
    assertEqual(JSON.stringify({ ...record.outline, modifiedAt: "", autoAnalysis: null, analysisPreview: null }),
      JSON.stringify({ ...JSON.parse(plain), modifiedAt: "", autoAnalysis: null, analysisPreview: null }), "去帧副本其余内容相同");
  }
}
// 帧率变了（帧号跟着变）时不拿旧文本充数。
const refps = { ...(state as object), autoAnalysis: { ...run, sampleFps: 20 } } as never;
serializeProjectRecord(state, editor);
assertEqual(JSON.parse(serializeProjectRecord(refps, editor).json).autoAnalysis.frames[1].frameIndex, 20, "同一份帧换了帧率要重新写帧号");
assertEqual(JSON.parse(serializeProjectRecord(state, editor).json).autoAnalysis.frames[1].frameIndex, 10, "换回来也对");

// KW-8 / smooth-8：分享出去的 .dance 不带缩进（带缩进时文件大一倍多）；带缩进的旧文件照常读。
const shared = exportProjectJSON(state, editor);
assertEqual(shared, JSON.stringify(JSON.parse(shared)), "分享文件是紧凑 JSON");
assertEqual(/\n/.test(shared), false, "分享文件里没有换行");
assertEqual(JSON.stringify(importProjectJSON(JSON.stringify(JSON.parse(shared), null, 2))), JSON.stringify(importProjectJSON(shared)),
  "带缩进的旧分享文件和紧凑的新文件读出来一样");
assertEqual(withoutClock(shared), withoutClock(JSON.stringify(stateToProjectFile(state, editor, { portable: true }))), "分享文件的内容没变");
