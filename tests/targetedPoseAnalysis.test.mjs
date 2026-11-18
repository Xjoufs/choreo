import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");
const cache = new Map();
function load(file) {
  const filename = path.resolve(root, file);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function("require", "module", "exports", output)((specifier) => {
    if (!specifier.startsWith(".")) return require(specifier);
    const base = path.resolve(path.dirname(filename), specifier);
    return load([base + ".ts", path.join(base, "index.ts")].find(existsSync));
  }, module, module.exports);
  return module.exports;
}
const { buildAutoFormationAnalysisRun: analyze } = load("src/cv/autoFormationAnalysis.ts");
const { normalizeNativePoseAnalysisResponse: normalize, runNativeAutoFormationAnalysis: run } = load("src/native/ChoreoPose.ts");
const points = [{ x: .2, y: .5 }, { x: .5, y: .5 }, { x: .8, y: .5 }];
const person = (id, x, state = "tracked") => ({
  targetDancerId: id, trackId: `target-${id}`, confidence: .95, identityConfidence: .95,
  trackingState: state, needsReview: state === "lost", keypoints: [],
  footPoint: { x, y: 80 }, bbox: { x1: x - 5, x2: x + 5, y1: 30, y2: 80 },
});
const frame = (timestamp, persons) => ({ timestamp, imageSize: { width: 100, height: 100 }, persons, identityBreaks: [], needsReview: false });
const options = (frames) => ({ frames, expectedPeople: 3, sampleFps: 1, maxFormations: 16,
  minStableSeconds: 1.5, calibration: null, platform: "ios", model: "contract-test",
  engine: "vision-2d", targetPoints: points });
const stableFrames = () => [0, 1, 2].map((t) => frame(t, [person(1, 80), person(2, 50), person(3, 20)]));
const request = { uri: "file:///real-input.mov", engine: "vision-2d", expectedPeople: 3,
  sampleFps: 1, maxFormations: 16, minStableSeconds: 1.5, targetPoints: points };

test("continuous tracking counters and first loss survive normalization and project export", () => {
  const tracking = { mode: "continuous-video-frames", decodedFrameCount: 1966, visionRequestFrameCount: 8,
    processedFrameCount: 1965, skippedTimestampCount: 1, maximumFrameGapSeconds: .033367,
    firstLosses: [{ trackId: "target-2", timestamp: .233567, reason: "low-confidence" }] };
  const diagnostics = { source: "native", decodedFrameCount: 66, attemptedFrameCount: 66,
    frameExtractionFailureCount: 0, durationSeconds: 65.5655, tracking };
  const normalized = normalize({ frames: stableFrames(), diagnostics }, "vision-2d");
  assert.deepEqual(normalized.diagnostics.tracking, tracking);
  assert.equal(normalized.diagnostics.decodedFrameCount, 66, "sample count must not become the tracking frame count");
  const analysis = analyze({ ...options(normalized.frames), nativeDiagnostics: normalized.diagnostics });
  const { importProjectJSON } = load("src/services/projectStorage.ts");
  const restored = importProjectJSON(JSON.stringify({ version: "1.0", project: { id: "cadence", title: "cadence", formations: [] }, editor: {}, analysisPreview: analysis }));
  assert.deepEqual(restored.analysisPreview.nativeDiagnostics.tracking, tracking);
});

test("legacy exports never acquire invented continuous tracking evidence", () => {
  assert.equal(normalize({ diagnostics: { source: "native" } }, "vision-2d").diagnostics.tracking, undefined);
  assert.equal(normalize({ diagnostics: { source: "native", tracking: { mode: "unknown" } } }, "vision-2d").diagnostics.tracking, undefined);
});

test("invalid continuous tracking counters and loss timestamps are sanitized", () => {
  const tracking = normalize({ diagnostics: { source: "native", tracking: {
    mode: "continuous-video-frames", decodedFrameCount: -3, processedFrameCount: Infinity,
    skippedTimestampCount: -1, maximumFrameGapSeconds: NaN,
    firstLosses: [{ trackId: "target-1", timestamp: -1, reason: "lost" }, null,
      { trackId: "target-2", timestamp: .4, reason: "low-confidence" }],
  } } }, "vision-2d").diagnostics.tracking;
  assert.deepEqual(tracking, { mode: "continuous-video-frames", decodedFrameCount: 0, visionRequestFrameCount: 0,
    processedFrameCount: 0, skippedTimestampCount: 0, maximumFrameGapSeconds: 0,
    firstLosses: [{ trackId: "target-2", timestamp: .4, reason: "low-confidence" }] });
});

test("native source boundary: selected targets detect at 10 Hz on sequential frames, output at sampleFps", () => {
  const source = readFileSync(path.join(root, "modules/choreo-pose/ios/ChoreoPoseModule.swift"), "utf8");
  assert.match(source, /AVAssetReaderTrackOutput/);
  assert.match(source, /copyNextSampleBuffer\(\)/);
  assert.match(source, /preferredTransform/);
  assert.match(source, /autoreleasepool/);
  assert.match(source, /SelectedTargetTracker\.detectionFps/);
  const selectedLoop = source.slice(source.indexOf("private static func analyzeSelectedVideo"), source.indexOf("private static func makeDetector"));
  assert.match(selectedLoop, /let shouldDetect = shouldSample \|\| timestamp \+ 0\.000001 >= nextDetectionTime/);
  const detectAt = selectedLoop.indexOf("let rawCandidates = try detector.detect");
  const associateAt = selectedLoop.indexOf("tracker.associate(");
  const updateAt = selectedLoop.indexOf("tracker.update(");
  assert.ok(detectAt >= 0 && detectAt < associateAt && associateAt < updateAt,
    "every 10 Hz step detects, intermediate steps associate, output steps update");
  assert.doesNotMatch(selectedLoop, /tracker\.advance/);
  assert.equal((source.match(/private static func analyzeSelectedVideo\(/g) ?? []).length, 1);
  assert.equal((source.match(/private final class NativePoseFrameReader/g) ?? []).length, 1);
  assert.match(source, /"mode": "continuous-video-frames"/);
});

// Selected targets follow the research chain (prepare_pilot.py BoxMOT ByteTrack): 10 Hz,
// track_thresh 0.45, min_conf 0.1, match_thresh 0.8 (IoU >= 0.2), track_buffer 30, no appearance.
test("native source boundary: selected-target association mirrors the research ByteTrack settings", () => {
  const source = readFileSync(path.join(root, "modules/choreo-pose/ios/SelectedTargetTracker.swift"), "utf8");
  assert.match(source, /static let detectionFps = 10\.0/);
  assert.match(source, /static let highScoreThreshold = 0\.45/);
  assert.match(source, /static let lowScoreThreshold = 0\.1/);
  assert.match(source, /static let firstStageMinimumIoU = 0\.2/);
  assert.match(source, /static let secondStageMinimumIoU = 0\.5/);
  assert.match(source, /static let trackBufferSteps = 30/);
  assert.match(source, /static let reviewIdentityConfidence = 0\.55/);
  assert.doesNotMatch(source, /VNTrackObjectRequest|VNSequenceRequestHandler/, "no appearance tracking");
  assert.doesNotMatch(source, /trackId: "track-/, "no new identities are born");
  assert.match(source, /reason: "lost"/);
  assert.match(source, /reason: "reacquired"/);
});

test("recorded iPhone failure replays without inventing tracks or formations", {
  skip: !process.env.CHOREO_REAL_EXPORT,
}, (t) => {
  const bytes = readFileSync(process.env.CHOREO_REAL_EXPORT);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "08eebaccb5476c3d4697a7713255f9fc6e10ad4b559aba9ca87bf3b4fc0b8edb");
  const original = JSON.parse(bytes).analysisPreview;
  assert.equal(original.nativeDiagnostics.source, "native");
  assert.equal(original.nativeDiagnostics.decodedFrameCount, 66);
  assert.equal(original.nativeDiagnostics.frameExtractionFailureCount, 0);
  assert.equal(original.frames[0].persons.filter((p) => p.trackingState === "new").length, 3);
  assert.equal(original.frames[1].timestamp, 0.9843166666666666);
  assert.equal(original.frames.slice(1).flatMap((f) => f.persons).filter((p) => p.trackingState === "lost").length, 195);
  assert.equal(original.frames.flatMap((f) => f.matchingDiagnostics).filter((m) => m.reason === "target-already-lost").length, 192);
  const inputSnapshot = JSON.stringify(original);
  const replay = analyze({ ...original, calibration: null, maxFormations: 16, minStableSeconds: 1.5 });
  assert.deepEqual(replay.targetCoverage, original.targetCoverage);
  assert.deepEqual(replay.formations, []);
  assert.deepEqual(replay.formationTransitions, []);
  assert.deepEqual(replay.frames, original.frames);
  assert.equal(JSON.stringify(original), inputSnapshot);
  t.diagnostic("Recorded native input: 66 decoded, 1 usable, first loss 0.9843166667s, 0 formations. This is replay, not a new Vision run.");
});

test("normalizer retains native target IDs and pre-cap detector evidence", () => {
  const candidate = { confidence: .9, keypoints: [], bbox: person(1, 20).bbox, footPoint: { x: 20, y: 80 } };
  const normalized = normalize({ frames: [{ ...stableFrames()[0], rawDetectionCount: 5, detectionCandidates: [candidate] }] }, "vision-2d");
  assert.equal(normalized.frames[0].persons[0].targetDancerId, 1);
  assert.equal(normalized.frames[0].rawDetectionCount, 5);
  assert.deepEqual(normalized.frames[0].detectionCandidates, [candidate]);
});

test("selected dancer numbers survive left/right crossing; no second JS reassignment", () => {
  const result = analyze(options(stableFrames()));
  assert.equal(result.formations.length, 1);
  assert.deepEqual(result.formations[0].dancers.map((d) => [d.id, d.x]), [[1, 80], [2, 50], [3, 20]]);
  assert.deepEqual(result.targetPoints, points);
});

test("a bystander cannot fill a missing selected dancer slot", () => {
  const frames = stableFrames().map((f) => ({ ...f, persons: [person(2, 50), person(3, 20), { ...person(undefined, 80), trackId: "spectator" }] }));
  assert.equal(analyze(options(frames)).formations.length, 0);
});

test("held lost positions and short valid snippets never become stable formations", () => {
  const frames = [stableFrames()[0], ...[1, 2, 3, 4].map((t) => frame(t, [person(1, 80, "lost"), person(2, 50), person(3, 20)]))];
  assert.equal(analyze(options(frames)).formations.length, 0);
});

test("duplicate IDs and ambiguous target evidence cannot produce trusted formations", () => {
  for (const corrupt of [
    (persons) => persons.map((p, i) => i === 2 ? { ...p, targetDancerId: 2 } : p),
    (persons) => persons.map((p, i) => i === 0 ? { ...p, needsReview: true } : p),
    (persons) => persons.map((p, i) => i === 0 ? { ...p, identityConfidence: .1 } : p),
  ]) {
    assert.equal(analyze(options(stableFrames().map((f) => ({ ...f, persons: corrupt(f.persons) })))).formations.length, 0);
  }
});

test("missing-frame gaps neither merge stable intervals nor create trusted transitions", () => {
  const frames = [...stableFrames(), frame(3, [person(1, 80, "lost"), person(2, 50), person(3, 20)]),
    ...stableFrames().map((f) => ({ ...f, timestamp: f.timestamp + 4 }))];
  const result = analyze(options(frames));
  assert.equal(result.formations.length, 2);
  assert.equal(result.formationTransitions.length, 0);
});

test("selected request refuses an old native module that does not return target IDs", async () => {
  const frames = stableFrames().map((f) => ({ ...f, persons: f.persons.map(({ targetDancerId, ...p }) => p) }));
  await assert.rejects(run(request, { calibration: null, nativeModule: { analyzeVideo: async () => ({ frames }) } }), /target|选择|选人/i);
});

test("decoded-frame gaps cannot be merged back into a stable formation", () => {
  const frames = [...stableFrames(), ...stableFrames().map((f) => ({ ...f, timestamp: f.timestamp + 8 }))];
  const result = analyze(options(frames));
  assert.equal(result.formations.length, 2);
  assert.equal(result.formationTransitions.length, 0);
  assert.equal(result.targetCoverage.firstRejectedTime, 3);
  assert.equal(result.targetCoverage.totalFrameCount, 11);
});

test("invalid selection fails before entering native code", async () => {
  let calls = 0;
  for (const targetPoints of [[], points.slice(0, 2), [{ x: NaN, y: .5 }, ...points.slice(1)], [{ x: 2, y: .5 }, ...points.slice(1)], [points[0], points[0], points[2]]]) {
    await assert.rejects(run({ ...request, targetPoints }, { calibration: null, nativeModule: { analyzeVideo: async () => { calls++; return { frames: stableFrames() }; } } }), /target|选择|选人/i);
  }
  assert.equal(calls, 0);
});

test("project import retains selected targets, empty result coverage and rejection evidence", () => {
  const { importProjectJSON } = load("src/services/projectStorage.ts");
  const raw = { ...stableFrames()[0], persons: [person(1, 80, "lost"), person(2, 50), person(3, 20)],
    rawDetectionCount: 5, detectionCandidates: [],
    identityBreaks: [{ trackId: "target-1", timestamp: 0, reason: "ambiguous-match" }],
    matchingDiagnostics: [{ trackId: "target-1", targetDancerId: 1, predictionConfidence: .8,
      predictionBBox: person(1, 80).bbox, acceptedDetectionIndex: -1, reason: "ambiguous-match",
      candidates: [{ detectionIndex: 2, score: .4, reason: "insufficient-overlap" }] }] };
  const analysis = analyze(options(normalize({ frames: [raw] }, "vision-2d").frames));
  const restored = importProjectJSON(JSON.stringify({ version: "1.0", project: { id: "contract", title: "contract", formations: [] }, editor: {}, analysisPreview: analysis }));
  assert.ok(restored);
  assert.deepEqual(restored.analysisPreview.targetPoints, points);
  assert.deepEqual(restored.analysisPreview.targetCoverage, { usableFrameCount: 0, totalFrameCount: 1, firstRejectedTime: 0 });
  assert.equal(restored.analysisPreview.formations.length, 0);
  assert.equal(restored.analysisPreview.frames[0].identityBreaks[0].reason, "ambiguous-match");
  assert.deepEqual(restored.analysisPreview.frames[0].matchingDiagnostics, raw.matchingDiagnostics);
});
