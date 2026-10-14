import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const ENTRY = "src/cv/autoFormationAnalysis.ts";
const SOURCE_LOCK: Record<string, string> = {
  [ENTRY]: "4160d38d39d1117ec87b6083be7bc000a9876cb5dcfa1b9f9ae0aec60e764898",
  "src/utils/depthUncertainty.ts": "be290f56dedc5de2a1f87fd84ea9739d7bb4f5abbdc7c345c475be374a5b2497",
  "src/utils/stageCoords.ts": "b16740821ee0a1f62eb76c225306c27338d5219783faf3432b109e3d59ec2c10",
  "src/cv/localCameraMotion.ts": "d8f95d6098041df3c483aca0a42dd1a258fdb83486a6985a26047cfa1a39ffcf",
  "src/cv/formationReviewIssues.ts": "5980cdd4be70c4076ee0acad30708591dd8471b746988b553294044e9efb7570",
  "src/cv/stableDancerSlots.ts": "c6ce56a58aa1eeaadad330a4b898fa2b2c91d5eab5cdcf575f3dc5cad9f074bd",
};
type Json = Record<string, any>;

export interface FormationResearchOptions {
  archivePath: string;
  response: Json | Json[];
  input: Json;
  outDir?: string;
}

function loadFrozenSource(archivePath: string) {
  const modules = new Map<string, { exports: Json }>();
  const hashes: Record<string, string> = {};
  function load(file: string): Json {
    file = path.posix.normalize(file);
    if (!file.startsWith("src/") || file.includes("..")) throw new Error(`Unexpected source dependency: ${file}`);
    const cached = modules.get(file);
    if (cached) return cached.exports;
    const bytes = execFileSync("tar", ["-xOf", archivePath, file]);
    hashes[file] = createHash("sha256").update(bytes).digest("hex");
    assert.equal(hashes[file], SOURCE_LOCK[file], `Frozen source mismatch: ${file}`);
    const module = { exports: {} };
    modules.set(file, module);
    const instrumentation = file === ENTRY
      ? "\nexport { nativePersonToStableDetection, buildTrackedFrames, layoutDistance };"
      : "";
    const output = ts.transpileModule(bytes.toString("utf8") + instrumentation, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    new Function("require", "module", "exports", output)((specifier: string) => {
      if (!specifier.startsWith(".")) throw new Error(`Unexpected external dependency: ${specifier}`);
      return load(path.posix.join(path.posix.dirname(file), specifier) + ".ts");
    }, module, module.exports);
    return module.exports;
  }
  const pipeline = load(ENTRY);
  const camera = load("src/cv/localCameraMotion.ts");
  return { pipeline, camera, hashes };
}

function stageDrop(person: Json, frame: Json, strict: boolean): string | null {
  const finitePoint = (point: Json | undefined) => point && Number.isFinite(point.x) && Number.isFinite(point.y);
  const finiteBBox = (bbox: Json | undefined) => bbox && [bbox.x1, bbox.y1, bbox.x2, bbox.y2].every(Number.isFinite);
  if (person.trackingState === "lost") return "lost";
  if (person.footPointSource === "bbox") return "bbox-foot-source";
  if (person.footPointConfidence !== undefined && (!Number.isFinite(person.footPointConfidence) || person.footPointConfidence < 0.5)) return "foot-confidence";
  if (!finitePoint(person.footPoint) && !finiteBBox(person.bbox) && !(person.keypoints ?? []).some(finitePoint)) return "no-candidate-point";
  if (frame.imageSize.width <= 0 || frame.imageSize.height <= 0) return "invalid-image-size";
  if (!finiteBBox(person.bbox)) return "invalid-bbox";
  if (strict && person.needsReview) return "person-review";
  if (strict && person.confidence < 0.5) return "detection-confidence";
  if (strict && person.identityConfidence < 0.55) return "identity-confidence";
  return null;
}

function medianSimulation(tracked: Json[], sourceFrames: Json[], input: Json) {
  const groups: Json[][] = [];
  const barriers: Json[] = [];
  let current: Json[] = [];
  const close = () => { if (current.length) groups.push(current); current = []; };
  const observed = (frame: Json) => frame.dancers.filter((dancer: Json) => dancer.trackingState !== "lost" &&
    dancer.identityConfidence >= .55 && Number.isFinite(dancer.x) && Number.isFinite(dancer.y));
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  function compatible(a: Json, b: Json) {
    const pairs = observed(a).flatMap((first: Json) => {
      const second = observed(b).find((item: Json) => item.id === first.id);
      return second ? [[first, second]] : [];
    });
    if (pairs.some(([first, second]: Json[]) => first.trackId !== second.trackId)) return false;
    return !pairs.length || pairs.reduce((sum: number, [first, second]: Json[]) =>
      sum + Math.hypot(first.x - second.x, first.y - second.y), 0) / pairs.length <= 9;
  }
  for (let index = 0; index < tracked.length; index++) {
    const frame = tracked[index];
    const raw = sourceFrames[index];
    const seen = observed(frame);
    const duplicateTrack = raw.persons.some((person: Json, i: number) => raw.persons.some((other: Json, j: number) =>
      i !== j && person.trackId === other.trackId && person.trackingState !== "lost" && other.trackingState !== "lost"));
    if (raw.identityBreaks.length || duplicateTrack ||
      (frame.identityNeedsReview && seen.length === input.expectedPeople) || seen.some((person: Json) => person.trackingState === "reacquired")) {
      close(); barriers.push({ timestamp: frame.timestamp, reason: "identity-conflict-or-review" }); continue;
    }
    const prior = current[current.length - 1];
    if (prior && (frame.timestamp <= prior.timestamp || frame.timestamp - prior.timestamp > 1.5 / input.sampleFps ||
      frame.projectionUncertain !== prior.projectionUncertain || !current.every((item) => compatible(item, frame)))) close();
    current.push(frame);
  }
  close();
  const rejected: Json[] = [];
  const segments: Json[] = [];
  for (const group of groups) {
    const duration = group[group.length - 1].timestamp - group[0].timestamp;
    const fullFrames = group.filter((frame) => observed(frame).length === input.expectedPeople).length;
    const samples = Array.from({ length: input.expectedPeople }, (_, i) => group.flatMap((frame) =>
      observed(frame).filter((person: Json) => person.id === i + 1)));
    const missingFraction = 1 - fullFrames / group.length;
    const supports = samples.map((people) => people.length / group.length);
    const reason = duration + 1e-9 < input.minStableSeconds ? "short-duration"
      : missingFraction > .2 + 1e-9 ? "over-20-percent-incomplete-frames"
      : supports.some((support) => support < .8 - 1e-9) ? "under-80-percent-per-dancer-support" : null;
    const evidence = { startTime: group[0].timestamp, endTime: group[group.length - 1].timestamp,
      duration, frameCount: group.length, fullFrames, missingFraction, perDancerSupport: supports };
    if (reason) { rejected.push({ ...evidence, reason }); continue; }
    segments.push({ ...evidence, researchOnly: true, needsReview: true, projectionUncertain: group[0].projectionUncertain,
      dancers: samples.map((people, index) => ({ id: index + 1, trackId: people[0].trackId,
        x: median(people.map((person: Json) => person.x)), y: median(people.map((person: Json) => person.y)),
        observedFrames: people.length, imputedFrames: 0 })) });
  }
  return { researchOnly: true, needsReview: true, productApplied: false, missingTolerance: .2, statistic: "coordinate-median",
    scope: "Deterministic grouping sensitivity only. Missing means unobserved slots, never an identity repair or imputed track.",
    constraints: "Same admitted identity; <=20% incomplete frames; >=80% support per dancer; all-pair common-observed layout distance <=9; original minimum duration; no sample gaps, identity conflicts, reacquisition, or projection-mode crossing.",
    candidateCountBeforeCap: segments.length, segments: segments.slice(0, input.maxFormations), rejected, barriers };
}

export async function analyzeFormation({ archivePath, response, input, outDir }: FormationResearchOptions) {
  const { pipeline, camera, hashes } = loadFrozenSource(archivePath);
  const frames = Array.isArray(response) ? response : response.frames;
  assert.ok(Array.isArray(frames), "response.frames is required");
  assert.ok(Number.isInteger(input.expectedPeople) && input.expectedPeople >= 1 && input.expectedPeople <= 8, "expectedPeople must be 1..8");
  assert.ok(Number.isFinite(input.sampleFps) && input.sampleFps > 0, "positive sampleFps required");
  assert.ok(Number.isFinite(input.minStableSeconds) && input.minStableSeconds >= 0, "minStableSeconds required");
  assert.ok(Number.isFinite(input.maxFormations) && input.maxFormations >= 1, "maxFormations required");
  const snapshot = JSON.stringify(frames);
  const options = { ...input, frames, calibration: input.calibration ?? null,
    engine: input.engine, model: input.model ?? "offline-replay", platform: input.platform ?? "offline-source-replay",
    nativeDiagnostics: Array.isArray(response) ? undefined : response.diagnostics };
  const strict = input.targetPoints !== undefined || frames.some((frame: Json) => frame.cameraMotion !== undefined);
  const cameraFrames = camera.cameraReferenceFrames(frames).sort((a: Json, b: Json) => a.timestamp - b.timestamp);
  const tracked = pipeline.buildTrackedFrames({ frames: cameraFrames, expectedPeople: input.expectedPeople,
    sampleFps: input.sampleFps, calibration: options.calibration, useNativeTargets: input.targetPoints !== undefined,
    requireStrictEvidence: strict, honorFrameReview: input.engine === "yolo26-pose" || strict });
  const counts: Record<string, number> = {};
  const drops: Json[] = [];
  for (const frame of cameraFrames) for (const person of frame.persons) {
    const accepted = pipeline.nativePersonToStableDetection(person, frame, options.calibration, strict);
    let reason = accepted ? null : stageDrop(person, frame, strict) ?? "camera-reference-point";
    if (accepted && input.targetPoints !== undefined) {
      if (!Number.isInteger(person.targetDancerId) || person.targetDancerId < 1 || person.targetDancerId > input.expectedPeople) reason = "unselected-target";
      else {
        const matches = frame.persons.filter((other: Json) => other.targetDancerId === person.targetDancerId &&
          pipeline.nativePersonToStableDetection(other, frame, options.calibration, strict));
        if (matches.length !== 1) reason = "duplicate-target";
      }
    }
    const key = reason ?? "admitted";
    counts[key] = (counts[key] ?? 0) + 1;
    if (reason) drops.push({ timestamp: frame.timestamp, trackId: person.trackId, targetDancerId: person.targetDancerId, reason });
  }
  const run = pipeline.buildAutoFormationAnalysisRun(options);
  const spans: Json[] = [];
  let activeSpan: Json | undefined;
  for (const frame of tracked) {
    if (frame.identityNeedsReview) { activeSpan = undefined; continue; }
    if (activeSpan && frame.timestamp - activeSpan.endTime <= 1.5 / input.sampleFps) {
      activeSpan.endTime = frame.timestamp; activeSpan.frameCount++; activeSpan.duration = activeSpan.endTime - activeSpan.startTime;
    } else {
      activeSpan = { startTime: frame.timestamp, endTime: frame.timestamp, duration: 0, frameCount: 1 };
      spans.push(activeSpan);
    }
  }
  const result = {
    evidenceScope: "Offline TypeScript formation replay; not detector execution, Swift compilation, or iPhone acceptance.",
    archivePath: path.resolve(archivePath),
    archiveSHA256: createHash("sha256").update(readFileSync(archivePath)).digest("hex"),
    sourceHashes: hashes, requireStrictEvidence: strict,
    baseline: { frameCount: tracked.length, fullPresenceFrames: tracked.filter((frame: Json) => !frame.identityNeedsReview).length,
      fullyObservedSlotFrames: tracked.filter((frame: Json) => frame.dancers.every((dancer: Json) => dancer.trackingState !== "lost")).length,
      perDancerObservedFrames: Array.from({ length: input.expectedPeople }, (_, index) => ({ dancerId: index + 1,
        observedFrames: tracked.filter((frame: Json) => frame.dancers.some((dancer: Json) => dancer.id === index + 1 && dancer.trackingState !== "lost")).length })),
      projectionUncertainFrames: tracked.filter((frame: Json) => frame.projectionUncertain).length,
      fullPresenceSpans: spans, longestFullPresenceSeconds: Math.max(0, ...spans.map((span) => span.duration)),
      targetCoverage: run.targetCoverage ?? null, formationCount: run.formations.length, segmentCount: run.segments.length,
      transitionCount: run.formationTransitions.length, formations: run.formations, segments: run.segments },
    gates: { precedence: "first source-stage rejection per person; selected-slot rejection follows projection", counts, drops },
    research: medianSimulation(tracked, cameraFrames, input),
  };
  assert.equal(JSON.stringify(frames), snapshot, "Formation audit mutated input frames");
  if (outDir) { mkdirSync(outDir, { recursive: true }); writeFileSync(path.join(outDir, "formation-analysis.json"), JSON.stringify(result, null, 2) + "\n"); }
  return result;
}

export async function selfTestFormation(archivePath: string) {
  const person = (id: number, x: number): Json => ({ targetDancerId: id, trackId: `target-${id}`, confidence: .95,
    identityConfidence: .95, trackingState: "tracked", needsReview: false, keypoints: [],
    footPoint: { x, y: 80 }, footPointSource: "ankles", footPointConfidence: .95,
    bbox: { x1: x - 5, x2: x + 5, y1: 30, y2: 80 } });
  const frames = Array.from({ length: 10 }, (_, i) => ({ timestamp: i * .5,
    imageSize: { width: 100, height: 100 }, persons: [person(1, 20), person(2, 50), person(3, 80)],
    identityBreaks: [], identityNeedsReview: false, needsReview: false }));
  const input = { expectedPeople: 3, sampleFps: 2, maxFormations: 16, minStableSeconds: 1.5, engine: "yolo26-pose",
    targetPoints: [{ x: .2, y: .8 }, { x: .5, y: .8 }, { x: .8, y: .8 }] };
  const full = await analyzeFormation({ archivePath, response: { frames }, input });
  assert.equal(full.baseline.formationCount, 1);
  for (const index of [3, 7]) frames[index].persons[0].trackingState = "lost";
  const missing = await analyzeFormation({ archivePath, response: { frames }, input });
  assert.equal(missing.baseline.formationCount, 0);
  assert.equal(missing.baseline.fullPresenceFrames, 8);
  assert.equal(missing.research.segments.length, 1, "80% observed static segment should be a research candidate");
  assert.equal(missing.research.segments[0].dancers[0].x, 20);
  frames[0].persons[0].footPoint.x = 28;
  const outlier = await analyzeFormation({ archivePath, response: { frames }, input });
  assert.equal(outlier.research.segments[0].dancers[0].x, 20, "Use coordinate median, not mean or held positions");
  assert.equal(outlier.research.segments[0].dancers[0].observedFrames, 8);
  assert.equal(outlier.research.segments[0].dancers[0].imputedFrames, 0);
  frames[5].persons[0].trackingState = "lost";
  const excessive = await analyzeFormation({ archivePath, response: { frames }, input });
  assert.equal(excessive.research.segments.length, 0, "30% missing must remain rejected");
  return { pass: true, baseline: full.baseline.formationCount, missingBaseline: missing.baseline.formationCount,
    researchCandidates: missing.research.segments.length };
}
