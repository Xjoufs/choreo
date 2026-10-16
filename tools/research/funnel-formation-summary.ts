import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { URL } from "node:url";
import { analyzeFormation, type FormationResearchOptions } from "./funnel-formation.ts";

type Json = Record<string, any>;
const ts = createRequire(import.meta.url)("typescript");
const ENTRY = "src/cv/autoFormationAnalysis.ts";

// Reuse the real projection and slot functions; do not approximate camera correction.
function loadProjection(archivePath: string, hashes: Record<string, string>) {
  const modules = new Map<string, { exports: Json }>();
  function load(file: string): Json {
    file = path.posix.normalize(file);
    assert.ok(Object.hasOwn(hashes, file), `Source is not in the verified whitelist: ${file}`);
    if (modules.has(file)) return modules.get(file)!.exports;
    const bytes = execFileSync("tar", ["-xOf", archivePath, file]);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hashes[file], `Source changed: ${file}`);
    const module = { exports: {} };
    modules.set(file, module);
    const source = bytes.toString("utf8") + (file === ENTRY ? "\nexport { nativePersonToStableDetection };" : "");
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    new Function("require", "module", "exports", output)((specifier: string) => {
      assert.ok(specifier.startsWith("."), `Unexpected external source import: ${specifier}`);
      return load(path.posix.join(path.posix.dirname(file), specifier) + ".ts");
    }, module, module.exports);
    return module.exports;
  }
  return { pipeline: load(ENTRY), camera: load("src/cv/localCameraMotion.ts"),
    slots: load("src/cv/stableDancerSlots.ts") };
}

function evidenceSource(person: Json | undefined) {
  if (typeof person?.source === "string" && person.source.length > 0) {
    return { source: person.source, diagnosticNormalization: false };
  }
  return person?.originalDetectorObserved === true
    ? { source: "observed", diagnosticNormalization: true }
    : { source: "unknown", diagnosticNormalization: false };
}

export async function summarizeFormation(options: FormationResearchOptions) {
  const config = JSON.parse(readFileSync(new URL("./funnel.config.json", import.meta.url), "utf8")).formation;
  // This is a frozen-source compatibility assertion, not a second tunable configuration.
  assert.deepEqual(config, { missingFraction: .2, identityConfidence: .55, footConfidence: .5,
    minDetectionConfidence: .5, layoutDistance: 9 }, "Formation configuration must match the frozen source.");
  const result = await analyzeFormation({ ...options, outDir: undefined });
  const { pipeline, camera, slots } = loadProjection(options.archivePath, result.sourceHashes);
  const original = Array.isArray(options.response) ? options.response : options.response.frames;
  const snapshot = JSON.stringify(original);
  const frames = camera.cameraReferenceFrames(original).sort((a: Json, b: Json) => a.timestamp - b.timestamp);
  const useNativeTargets = options.input.targetPoints !== undefined;
  const converted = frames.map((frame: Json) => ({ timestamp: frame.timestamp, detections: frame.persons
    .map((person: Json) => pipeline.nativePersonToStableDetection(person, frame,
      options.input.calibration ?? null, result.requireStrictEvidence)).filter(Boolean) }));
  const stable = slots.buildStableDancerFrames(converted, options.input.expectedPeople,
    options.input.sampleFps, useNativeTargets);
  const nativeConversionRejects: Json = {};
  const selectedTargetRejects: Json = {};
  for (const drop of result.gates.drops) {
    const counts = ["unselected-target", "duplicate-target"].includes(drop.reason)
      ? selectedTargetRejects : nativeConversionRejects;
    counts[drop.reason] = (counts[drop.reason] ?? 0) + 1;
  }
  const admittedSources = new Map<string, number>();
  const slotEvidence: Json[] = [];
  const spans: Json[] = [];
  const presenceFrames: Json[] = [];
  let active: Json | undefined;
  let placeholderSlots = 0;
  let diagnosticObservedNormalizations = 0;
  for (let index = 0; index < stable.length; index++) {
    const frame = stable[index];
    const admitted: Json[] = [];
    for (const slot of frame.slots) {
      const detection = slot.detection;
      const valid = detection && detection.trackingState !== "lost" &&
        Number.isFinite(detection.x) && Number.isFinite(detection.y) &&
        Number.isFinite(detection.confidence) && detection.confidence >= config.minDetectionConfidence &&
        Number.isFinite(detection.identityConfidence) && detection.identityConfidence >= config.identityConfidence &&
        !detection.needsReview;
      const matching = detection ? frames[index].persons.filter((person: Json) =>
        person.trackId === detection.trackId && person.targetDancerId === detection.targetDancerId) : [];
      const provenance = evidenceSource(matching.length === 1 ? matching[0] : undefined);
      if (!detection) placeholderSlots++;
      if (valid) {
        admitted.push({ dancerId: slot.dancerId, trackId: detection.trackId });
        admittedSources.set(provenance.source, (admittedSources.get(provenance.source) ?? 0) + 1);
        if (provenance.diagnosticNormalization) diagnosticObservedNormalizations++;
      }
      slotEvidence.push({ timestamp: frame.timestamp, dancerId: slot.dancerId,
        trackId: detection?.trackId ?? null, trackingState: detection?.trackingState ?? "lost",
        disposition: valid ? "admitted" : detection ? "rejected-evidence" : "placeholder/rejected",
        source: detection ? provenance.source : "placeholder/rejected",
        diagnosticNormalization: Boolean(detection && provenance.diagnosticNormalization),
        x: detection?.x ?? null, y: detection?.y ?? null,
        confidence: detection?.confidence ?? null, identityConfidence: detection?.identityConfidence ?? null });
    }
    const full = admitted.length === options.input.expectedPeople &&
      new Set(admitted.map((item) => item.dancerId)).size === options.input.expectedPeople &&
      new Set(admitted.map((item) => item.trackId)).size === options.input.expectedPeople &&
      admitted.every((item) => typeof item.trackId === "string" && item.trackId.length > 0);
    presenceFrames.push({ timestamp: frame.timestamp, admittedCount: admitted.length, fullAdmitted: full });
    if (!full || !Number.isFinite(frame.timestamp)) { active = undefined; continue; }
    if (active && frame.timestamp > active.endTime &&
      frame.timestamp - active.endTime <= 1.5 / options.input.sampleFps) {
      active.endTime = frame.timestamp; active.frameCount++; active.duration = active.endTime - active.startTime;
    } else {
      active = { startTime: frame.timestamp, endTime: frame.timestamp, frameCount: 1, duration: 0 };
      spans.push(active);
    }
  }
  const fullAdmittedFrames = presenceFrames.filter((frame) => frame.fullAdmitted).length;
  assert.equal(JSON.stringify(original), snapshot, "Summary mutated input frames.");
  const output = { ...result, research: { ...result.research,
    comparisonScope: "Compound missingness-plus-median sensitivity with identity/projection barriers and common-observed distances; not a one-variable production comparison.",
    singleVariableMissingToleranceComparison: false },
    summary: { identityReviewFreeFrames: result.baseline.fullPresenceFrames,
      nativeConversionRejects, selectedTargetRejects,
      presence: { definition: "Actual frozen-source projected and assigned slots, finite coordinates, confidence gates, unique dancer IDs and unique track IDs; not identity correctness or exclusively detector-observed coverage.",
        frameCount: stable.length, fullAdmittedFrames, fullAdmittedRate: stable.length ? fullAdmittedFrames / stable.length : null,
        longestFullAdmittedSeconds: Math.max(0, ...spans.map((span) => span.duration)), spans,
        frames: presenceFrames, identityCorrectnessVerified: false, includesReacquiredWhenProductionAdmits: true },
      evidenceSources: { admitted: Object.fromEntries(admittedSources), placeholderSlots,
        diagnosticObservedNormalizations,
        definition: "Inherit raw detection source; absent source plus originalDetectorObserved=true becomes observed with a diagnostic-normalization flag. No source evidence means unknown. Lost slots are not predictions." },
      slotEvidence } };
  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true });
    writeFileSync(path.join(options.outDir, "formation-summary.json"), JSON.stringify(output, null, 2) + "\n");
  }
  return output;
}
