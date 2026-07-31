import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createVideoFocusNativeReadinessReport,
  evaluateVideoFocusNativeReadiness,
} from "../scripts/check-video-focus-native.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const report = await createVideoFocusNativeReadinessReport();
const requiredCheckIds = [
  "expo-module-config",
  "swift-module",
  "focus-models",
  "vision-detector",
  "analysis-generator",
  "analysis-selection",
  "request-number-safety",
  "actual-media-duration",
  "manifest-checkpoint",
  "cancellation",
  "single-flight-io",
  "analysis-bridge",
  "scope-boundary",
  "task6-crop-planner",
  "task6-frame-compositor",
  "shared-frame-privacy-guard",
  "task6-preview-bridge",
  "task6-preview-wrapper",
  "task7-native-export",
  "task7-request-guards",
  "task7-output-sizing",
  "task7-media-integrity",
  "task7-video-pipeline",
  "task7-audio-coordination",
  "task7-nonblocking-media-pump",
  "task7-frame-privacy",
  "task7-cancellation",
  "task7-finalization",
  "task7-cancellable-finalization",
  "task7-owned-deletion",
  "task7-pending-deletion",
  "task7-export-bridge",
  "task7-output-no-upscale",
  "task7-audio-pts-order",
  "task7-media-progress",
  "task7-wait-terminal-states",
  "task7-partial-defer",
  "task7-manifest-media-match",
  "task7-delete-manifest-source",
  "task7-final-replace",
  "task7-target-face-uniqueness",
  "task7-target-mask-provenance",
  "task7-result-dimension-types",
  "task7-export-path-ownership",
  "task7-source-frame-timing",
  "task7-historical-mask-timeline",
  "task7-render-timeline",
  "task7-unresolved-review-guard",
  "task7-manifest-job-guard",
  "task7-analysis-uri-guard",
  "task7-positive-even-output",
  "task7-preferred-transform-scope",
  "podspec",
  "js-bridge",
  "package-dependency",
];

for (const id of requiredCheckIds) {
  assert.equal(
    report.checks.some((check) => check.id === id),
    true,
    `readiness checker must verify ${id}`,
  );
}

for (const id of [
  "focus-models",
  "analysis-bridge",
  "task6-crop-planner",
  "task6-frame-compositor",
  "task6-preview-bridge",
  "task6-preview-wrapper",
]) {
  assert.equal(
    report.checks.find((check) => check.id === id)?.ok,
    true,
    `Approved Task 4/6 readiness check ${id} must remain green while adding export readiness.`,
  );
}

assert.equal(
  report.checks.find((check) => check.id === "shared-frame-privacy-guard")?.ok,
  true,
  "Preview and export must share one per-frame Vision privacy guard that rejects empty historical and detection evidence.",
);

assert.equal(
  report.checks.find((check) => check.id === "task7-target-mask-provenance")?.ok,
  true,
  "Historical masks must remain mosaic while only the exact unambiguous Vision target rectangle may be safe.",
);

assert.equal(
  report.checks.find((check) => check.id === "task7-target-face-uniqueness")?.ok,
  true,
  "Only one detected face unambiguously inside the target upper 45 percent may remain clear.",
);

assert.equal(
  report.checks.find((check) => check.id === "task7-output-sizing")?.ok,
  true,
  "Task 7 output sizing must produce exact even 9:16 dimensions and pass the requested aspect directly to frame rendering.",
);

assert.equal(
  report.checks.find((check) => check.id === "task7-native-export")?.ok,
  true,
  "Task 7 native export readiness must cover renderer, audio, Vision face safety, atomic output, containment-safe deletion, and Expo bridge exposure.",
);

assert.equal(report.ok, true, "ChoreoVideoFocus native readiness should pass for this project.");

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

const input = {
  packageJson: await readJson(join(ROOT, "package.json")),
  modulePackageJson: await readJson(join(ROOT, "modules/choreo-video-focus/package.json")),
  moduleConfig: await readJson(join(ROOT, "modules/choreo-video-focus/expo-module.config.json")),
  swiftModule: await readText(join(ROOT, "modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift")),
  focusModels: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusModels.swift")),
  focusVisionDetector: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusVisionDetector.swift")),
  focusManifestStore: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusManifestStore.swift")),
  focusJobRegistry: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusJobRegistry.swift")),
  focusAnalyzer: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusAnalyzer.swift")),
  focusTargetTracker: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusTargetTracker.swift")),
  focusFacePrivacyTracker: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusFacePrivacyTracker.swift")),
  focusReviewBuilder: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusReviewBuilder.swift")),
  focusCropPlanner: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusCropPlanner.swift")),
  focusFrameCompositor: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusFrameCompositor.swift")),
  focusRenderer: await readText(join(ROOT, "modules/choreo-video-focus/ios/FocusRenderer.swift")),
  podspec: await readFile(join(ROOT, "modules/choreo-video-focus/ios/ChoreoVideoFocus.podspec"), "utf8"),
  moduleIndex: await readFile(join(ROOT, "modules/choreo-video-focus/src/index.ts"), "utf8"),
  wrapperSource: await readText(join(ROOT, "src/native/ChoreoVideoFocus.ts")),
};

assert.match(
  input.focusAnalyzer,
  /if\s+times\.last\s*!=\s*boundary\s*\{\s*times\.append\(boundary\)/,
  "Bidirectional sampling must include its requested in-range boundary and zero even within one sample step.",
);

assert.match(
  input.focusModels,
  /durationValue\.isFinite,[\s\S]*durationValue\s*>\s*0\.0,[\s\S]*durationValue\s*<=\s*600_000\.0,[\s\S]*timestampValue\.isFinite,[\s\S]*timestampValue\s*>=\s*0\.0,[\s\S]*timestampValue\s*<=\s*600_000\.0[\s\S]*Int\(durationValue\.rounded\(\)\)/,
  "Bridge numbers must be inside the business millisecond domain before Int conversion.",
);

assert.match(
  input.focusAnalyzer,
  /requestedRequest\.targetTimestampMs\s*<\s*actualDurationMs[\s\S]*let\s+lastSampleTimeMs\s*=\s*max\(0,\s*actualDurationMs\s*-\s*1\)[\s\S]*through:\s*lastSampleTimeMs/,
  "Decode scheduling must be end-exclusive while preserving the final in-range millisecond.",
);

assert.doesNotMatch(
  `${input.focusModels}\n${input.focusAnalyzer}`,
  /Double\s*\(\s*Int\.(?:min|max)\s*\)/,
  "Task 4 numeric conversion guards must use bounded business/media domains only.",
);

assert.match(
  input.focusAnalyzer,
  /let\s+analysisURL\s*=\s*try\s+writeCheckpoint[\s\S]*progress\s*\(\s*FocusProgressEvent\s*\([\s\S]*processedFrames\s*:\s*totalFrames[\s\S]*durationMs\s*:\s*request\.durationMs/,
  "Successful analysis must emit explicit completion progress with canonical duration.",
);

function assertFixtureCheckFails(overrides, checkId, message) {
  const fixtureReport = evaluateVideoFocusNativeReadiness({ ...input, ...overrides });
  const check = fixtureReport.checks.find((candidate) => candidate.id === checkId);
  assert.equal(check.ok, false, message);
  return check;
}

function assertSwiftFixtureFails(swiftModule, message) {
  assertFixtureCheckFails({ swiftModule }, "swift-module", message);
}

function assertTask4FixtureFails(overrides, checkId, message) {
  assertFixtureCheckFails(overrides, checkId, message);
}

function replaceRequired(source, needle, replacement) {
  const normalizedSource = source.replaceAll("\r\n", "\n");
  const normalizedNeedle = needle.replaceAll("\r\n", "\n");
  const normalizedReplacement = replacement.replaceAll("\r\n", "\n");
  assert.equal(normalizedSource.includes(normalizedNeedle), true, `fixture must replace existing source: ${needle}`);
  return normalizedSource.replace(normalizedNeedle, normalizedReplacement);
}

function replaceAllRequired(source, needle, replacement) {
  const normalizedSource = source.replaceAll("\r\n", "\n");
  const normalizedNeedle = needle.replaceAll("\r\n", "\n");
  const normalizedReplacement = replacement.replaceAll("\r\n", "\n");
  assert.equal(normalizedSource.includes(normalizedNeedle), true, `fixture must replace existing source: ${needle}`);
  return normalizedSource.replaceAll(normalizedNeedle, normalizedReplacement);
}

const currentSwiftModule = input.swiftModule;

const extraModuleCheck = assertFixtureCheckFails(
  {
    moduleConfig: {
      ...input.moduleConfig,
      ios: {
        ...input.moduleConfig.ios,
        modules: ["ChoreoVideoFocusModule", "UnexpectedVideoFocusModule"],
      },
    },
  },
  "expo-module-config",
  "Extra iOS modules must not satisfy the Expo module config check.",
);
assert.match(extraModuleCheck.detail, /UnexpectedVideoFocusModule/);

const extraDependencyCheck = assertFixtureCheckFails(
  {
    podspec: `${input.podspec}\ns.dependency 'UnexpectedVideoFocusDependency'\n`,
  },
  "podspec",
  "Extra podspec dependencies must not satisfy the iOS podspec check.",
);
assert.match(extraDependencyCheck.detail, /UnexpectedVideoFocusDependency/);

// ── App wrapper mutation coverage ─────────────────────────

assertFixtureCheckFails(
  { wrapperSource: "" },
  "js-bridge",
  "A missing app wrapper must fail the js-bridge check.",
);

assertFixtureCheckFails(
  {
    wrapperSource:
      input.wrapperSource.replaceAll("ChoreoVideoFocus", "WrongVideoFocus"),
  },
  "js-bridge",
  "An app wrapper referencing the wrong module must fail the js-bridge check.",
);

assertFixtureCheckFails(
  {
    wrapperSource:
      input.wrapperSource.replace(
        'requireNativeModule?.("ChoreoVideoFocus")',
        'requireNativeModule?.("ChoreoPose")',
      ),
  },
  "js-bridge",
  "An app wrapper referencing ChoreoPose instead of ChoreoVideoFocus must fail the js-bridge check.",
);

// ── Wrapper operation mutation coverage ──────────────────

for (const [operation, id, description] of [
  ["getCapabilities", "removedOp1", "Removing getCapabilities"],
  ["analyzeVideo", "removedOp2", "Removing analyzeVideo"],
  ["applyTargetCorrection", "removedOp3", "Removing applyTargetCorrection"],
  ["cancelJob", "removedOp4", "Removing cancelJob"],
  ["onProgress", "removedOp5", "Removing onProgress"],
]) {
  const mutation = input.wrapperSource.replace(
    new RegExp(`(export (async )?function )${operation}\\b`, ""),
    `$1${id}`,
  );
  assertFixtureCheckFails(
    { wrapperSource: mutation },
    "js-bridge",
    `${description} from the wrapper must fail the js-bridge check.`,
  );
}

// ──────────────────────────────────────────────────────────

assertSwiftFixtureFails(
  currentSwiftModule
    .split("\n")
    .map((line) => `// ${line}`)
    .join("\n"),
  "Swift tokens in comments must not satisfy the capability module check.",
);

assertSwiftFixtureFails(
  `/*
${currentSwiftModule}
*/`,
  "Swift tokens in block comments must not satisfy the capability module check.",
);

assertSwiftFixtureFails(
  `let ignoredCapabilities = """
${currentSwiftModule}
"""
`,
  "Standalone string constants must not satisfy the capability module check.",
);

assertSwiftFixtureFails(
  `import ExpoModulesCore

public class ChoreoVideoFocusModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoVideoFocus")
  }
}

func misplacedCapabilities() {
  AsyncFunction("getCapabilities") { () -> [String: Any] in
    [
      "platform": "ios",
      "engine": "apple-vision-2d",
      "maxDurationSeconds": 600,
      "maxInputLongEdge": 4096,
      "maxOutputLongEdge": 2560,
      "aspectRatios": ["source", "9:16"],
      "processingLocation": "on-device"
    ]
  }
}
`,
  "getCapabilities outside ChoreoVideoFocusModule.definition must not satisfy the check.",
);

assertSwiftFixtureFails(
  currentSwiftModule.replace('Name("ChoreoVideoFocus")', 'Name("WrongModule")'),
  "A wrong native module Name must not satisfy the capability module check.",
);

assertSwiftFixtureFails(
  currentSwiftModule.replace("ChoreoVideoFocusModule", "WrongVideoFocusModule"),
  "A wrong Swift Module class name must not satisfy the capability module check.",
);

assertSwiftFixtureFails(
  `import ExpoModulesCore

public class ChoreoVideoFocusModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoVideoFocus")
  }

  func misplacedCapabilities() {
    AsyncFunction("getCapabilities") { () -> [String: Any] in
      [
        "platform": "ios",
        "engine": "apple-vision-2d",
        "maxDurationSeconds": 600,
        "maxInputLongEdge": 4096,
        "maxOutputLongEdge": 2560,
        "aspectRatios": ["source", "9:16"],
        "processingLocation": "on-device"
      ]
    }
  }
}
`,
  "getCapabilities inside the Module class but outside definition must not satisfy the check.",
);

assertTask4FixtureFails(
  { focusModels: replaceRequired(input.focusModels, "struct FocusManifest: Codable", "struct WrongManifest: Codable") },
  "focus-models",
  "The native models check must require the versioned FocusManifest contract.",
);

for (const [needle, replacement, message] of [
  ["VNDetectHumanBodyPoseRequest()", "VNDetectHumanBodyPoseRequest /* missing call */", "Body pose request construction is required."],
  ["VNDetectFaceRectanglesRequest()", "VNDetectFaceRectanglesRequest /* missing call */", "Face request construction is required."],
  ["point.confidence >= 0.2", "point.confidence >= 0.1", "Body joints below 0.2 must not define a body box."],
  ["guard usablePoints.count >= 6", "guard usablePoints.count >= 5", "Bodies with fewer than six usable joints must be rejected."],
  ["observation.confidence > 0.1", "observation.confidence > 0.0", "Every face above the 0.1 threshold must be returned."],
  ["1.0 - rectangle.maxY", "rectangle.minY", "Vision rectangles must be converted to top-left coordinates at the detector boundary."],
]) {
  assertTask4FixtureFails(
    { focusVisionDetector: replaceRequired(input.focusVisionDetector, needle, replacement) },
    "vision-detector",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["AVAssetImageGenerator(asset: asset)", "AVAssetImageGenerator /* missing construction */", "Analysis must use AVAssetImageGenerator."],
  ["generator.maximumSize = CGSize(width: 1280, height: 720)", "generator.maximumSize = .zero", "Analysis frames must be capped at 1280x720."],
  ["generator.appliesPreferredTrackTransform = true", "generator.appliesPreferredTrackTransform = false", "Analysis must apply the preferred track transform."],
  ["requestedTimeToleranceBefore", "missingTimeToleranceBefore", "Analysis must set the requested tolerance before each frame."],
  ["requestedTimeToleranceAfter", "missingTimeToleranceAfter", "Analysis must set the requested tolerance after each frame."],
]) {
  assertTask4FixtureFails(
    { focusAnalyzer: replaceRequired(input.focusAnalyzer, needle, replacement) },
    "analysis-generator",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["targetImage = try copyImage(generator: generator, timeMs: request.targetTimestampMs)", "targetImage = try copyImage(generator: generator, timeMs: request.selectionTimestampMs)", "Initial selection must use targetTimestampMs."],
  [".filter { $0.bbox.contains(request.targetPoint) }", ".filter { _ in true }", "Initial selection must only consider bodies containing the target point."],
  [".max { $0.confidence < $1.confidence }", ".first", "Initial selection must choose the highest-confidence containing body."],
  ["FocusAnalyzerError.targetNotFound", "FocusAnalyzerError.invalidRequest", "Missing initial targets must report target_not_found."],
  ["forwardTimes", "onlyTimes", "Analysis must sample forward from the selected frame."],
  ["backwardTimes", "onlyTimes", "Analysis must sample backward from the selected frame."],
  ["processedFrames: processedFrameCount", "processedFrames: simulatedPercent", "Progress must derive from the actual processed sample count."],
]) {
  assertTask4FixtureFails(
    { focusAnalyzer: replaceRequired(input.focusAnalyzer, needle, replacement) },
    "analysis-selection",
    message,
  );
}

assertTask4FixtureFails(
  {
    focusModels: replaceRequired(
      input.focusModels,
      "min(max(requestedSampleFps, 5.0), 10.0)",
      "requestedSampleFps",
    ),
  },
  "analysis-selection",
  "Native sample FPS must clamp to 5-10 like the TypeScript contract.",
);

for (const [needle, replacement, message] of [
  ["JSONEncoder()", "JSONEncoder /* missing call */", "Manifest persistence must encode JSON."],
  ["analysis.next.json", "analysis.tmp.json", "Manifest persistence must use analysis.next.json."],
  ["replaceItemAt", "moveItem", "Manifest persistence must atomically replace a prior checkpoint."],
  ["processedFrameCount % 50 == 0", "processedFrameCount % 25 == 0", "Analysis must checkpoint every 50 processed frames."],
  ["metadata.matches(request)", "true", "Resume must match every checkpoint request field."],
]) {
  const key = needle === "processedFrameCount % 50 == 0" || needle === "metadata.matches(request)"
    ? "focusAnalyzer"
    : "focusManifestStore";
  assertTask4FixtureFails(
    { [key]: replaceRequired(input[key], needle, replacement) },
    "manifest-checkpoint",
    message,
  );
}

assertTask4FixtureFails(
  {
    focusManifestStore: replaceRequired(
      input.focusManifestStore,
      "func jobDirectory(jobId: String) throws -> URL",
      "private func jobDirectory(jobId: String) throws -> URL",
    ),
  },
  "manifest-checkpoint",
  "The manifest job directory must remain module-internal for cross-file preview access.",
);

for (const [key, needle, replacement, message] of [
  ["focusJobRegistry", "NSLock()", "NSLock /* missing call */", "The cancellation registry must be lock-protected."],
  ["focusAnalyzer", "checkCancellationBeforeDecode", "skipCancellationBeforeDecode", "Cancellation must be checked before frame decode."],
  ["focusAnalyzer", "checkCancellationBeforeCheckpoint", "skipCancellationBeforeCheckpoint", "Cancellation must be checked before checkpoint writes."],
  ["focusManifestStore", "removeTransientOutputs", "keepTransientOutputs", "Cancellation must remove preview and partial output only."],
]) {
  assertTask4FixtureFails(
    { [key]: replaceAllRequired(input[key], needle, replacement) },
    "cancellation",
    message,
  );
}

for (const [key, needle, replacement, checkId, message, replaceAll] of [
  ["focusRenderer", "let scale = min(1.0, Double(maxLongEdge) / Double(sourceLongEdge))", "let scale = 1.0", "task7-output-no-upscale", "Source-ratio output must never upscale."],
  ["focusRenderer", "maximumUnit = min(sourceWidth / 9, sourceHeight / 16", "maximumUnit = max(sourceWidth / 9, sourceHeight / 16", "task7-output-no-upscale", "9:16 output must stay within source bounds."],
  ["focusRenderer", "videoWriterInput.isReadyForMoreMediaData", "true", "task7-audio-pts-order", "Video appends must respect writer readiness without blocking audio progress."],
  ["focusRenderer", "audioWriterInput.append(audioSampleBuffer)", "audioWriterInput.append(CMSampleBuffer())", "task7-audio-pts-order", "Audio append must preserve the original sample buffer timestamps."],
  ["focusRenderer", "processedMs - lastProgressMs >= 250", "processedMs - lastProgressMs >= 1", "task7-media-progress", "Progress cadence must use a 250ms media-time delta."],
  ["focusRenderer", "let processedMs = min(timestampMs, durationMs)", "let processedMs = processedFrameCount", "task7-media-progress", "Progress must derive from media time, not a frame count."],
  ["focusRenderer", "reader.status != .failed, reader.status != .cancelled", "true", "task7-wait-terminal-states", "Backpressure waiting must reject reader failed and cancelled states.", true],
  ["focusRenderer", "writer.status != .failed, writer.status != .cancelled", "true", "task7-wait-terminal-states", "Backpressure waiting must reject writer failed and cancelled states.", true],
  ["focusRenderer", "var madeProgress = false", "let madeProgress = true", "task7-nonblocking-media-pump", "The media pump must detect when neither writer input can advance."],
  ["focusRenderer", "finishSemaphore.wait(timeout:", "finishSemaphore.wait(", "task7-cancellable-finalization", "Writer finalization must use bounded waits so cancellation remains observable."],
  ["focusRenderer", "if !completed, fileManager.fileExists(atPath: partialURL.path)", "if completed, fileManager.fileExists(atPath: partialURL.path)", "task7-partial-defer", "Failure defer must clean the partial URL only when completion did not occur."],
  ["focusRenderer", "try? fileManager.removeItem(at: partialURL)", "try? fileManager.removeItem(at: finalURL)", "task7-partial-defer", "Failure defer must remove the exact partial output."],
  ["focusRenderer", "durationMs == manifest.durationMs", "true", "task7-manifest-media-match", "Actual duration must match the manifest."],
  ["focusRenderer", "actualWidth == manifest.sourceWidth", "true", "task7-manifest-media-match", "Actual oriented width must match the manifest."],
  ["focusRenderer", "actualHeight == manifest.sourceHeight", "true", "task7-manifest-media-match", "Actual oriented height must match the manifest."],
  ["focusManifestStore", "guard let manifest = try loadCheckpoint(jobId: jobId) else", "if let manifest = try loadCheckpoint(jobId: jobId)", "task7-delete-manifest-source", "Deletion must reject a missing manifest."],
  ["focusManifestStore", "!isContained(sourceURL, in: jobDirectoryURL), sourceURL != finalURL", "true", "task7-delete-manifest-source", "Deletion must reject a source contained by the job tree or equal to final output."],
  ["focusRenderer", "replaceItemAt(finalURL, withItemAt: partialURL)", "moveItem(at: partialURL, to: finalURL)", "task7-final-replace", "Existing final output must use the atomic replacement branch."],
  ["focusFrameCompositor", "* 0.45", "* 1.0", "task7-target-face-uniqueness", "Only the upper 45 percent of the target body may qualify."],
  ["focusFrameCompositor", "!mandatoryReviewOverlaps", "true", "task7-target-face-uniqueness", "Mandatory review overlap must prevent clear-face output."],
  ["focusFrameCompositor", "targetCandidateIndexes.count == 1", "targetCandidateIndexes.count >= 1", "task7-target-face-uniqueness", "Multiple qualifying faces must remain mosaic-masked."],
]) {
  assertTask7FixtureFails(
    { [key]: replaceAll ? replaceAllRequired(input[key], needle, replacement) : replaceRequired(input[key], needle, replacement) },
    checkId,
    message,
  );
}

function assertTask7FixtureFails(overrides, checkId, message) {
  assertFixtureCheckFails(overrides, checkId, message);
}

for (const [key, needle, replacement, message] of [
  [
    "focusFrameCompositor",
    "guard !historicalMasks.isEmpty || !observations.isEmpty else",
    "guard true else",
    "A frame without fresh historical masks or Vision detections must fail closed.",
  ],
  [
    "focusFrameCompositor",
    "targetCandidateIndexes.count == 1",
    "targetCandidateIndexes.count >= 1",
    "More than one face in the target upper region must keep every face masked.",
  ],
  [
    "focusFrameCompositor",
    "!mandatoryReviewOverlaps",
    "true",
    "Mandatory-review overlap must prevent a detected target face from remaining clear.",
  ],
  [
    "focusFrameCompositor",
    "targetSafe: false\n      )",
    "targetSafe: mask.targetSafe\n      )",
    "Historical masks must always remain conservative and never carry target-safe provenance.",
  ],
  [
    "focusRenderer",
    "let faceMaskRects = try privacyGuard.masks(",
    "let faceMaskRects = existingMasks\n    _ = try privacyGuard.masks(",
    "Export must consume the shared per-frame privacy decision.",
  ],
  [
    "swiftModule",
    "let faceMaskInputs = try self.privacyGuard.masks(",
    "let faceMaskInputs = historicalMasks\n      _ = try self.privacyGuard.masks(",
    "Preview must consume the same per-frame privacy decision as export.",
  ],
]) {
  assertFixtureCheckFails(
    { [key]: replaceRequired(input[key], needle, replacement) },
    "shared-frame-privacy-guard",
    message,
  );
}

assertTask7FixtureFails(
  {
    focusRenderer: replaceRequired(
      input.focusRenderer,
      "width: Int(outputSize.width),\n      height: Int(outputSize.height)",
      "width: outputSize.width,\n      height: outputSize.height",
    ),
  },
  "task7-result-dimension-types",
  "FocusExportResult must receive explicit Int dimensions instead of CGFloat values.",
);

for (const [needle, replacement, message] of [
  [
    "let partialURL = try manifestStore.validateOwnedURL(partialCandidateURL, jobId: request.jobId)",
    "let partialURL = partialCandidateURL",
    "Export must validate the actual partial URL before file operations.",
  ],
  [
    "let finalURL = try manifestStore.validateOwnedURL(finalCandidateURL, jobId: request.jobId)",
    "let finalURL = finalCandidateURL",
    "Export must validate the actual final URL before file operations.",
  ],
  [
    "partialURL != resolvedSourceURL, finalURL != resolvedSourceURL",
    "true",
    "Resolved export outputs must never alias the source URL.",
  ],
  [
    'partialURL.lastPathComponent == "\\(request.jobId).partial.mp4"',
    "true",
    "The partial output must retain the exact job-scoped partial filename.",
  ],
  [
    'finalURL.lastPathComponent == "\\(request.jobId).mp4"',
    "true",
    "The final output must retain the exact job-scoped filename.",
  ],
]) {
  assertTask7FixtureFails(
    { focusRenderer: replaceRequired(input.focusRenderer, needle, replacement) },
    "task7-export-path-ownership",
    message,
  );
}

assertTask7FixtureFails(
  {
    focusManifestStore: replaceRequired(
      input.focusManifestStore,
      '.appendingPathComponent("\\(jobId).partial.mp4", isDirectory: false)',
      '.appendingPathComponent("\\(jobId).mp4", isDirectory: false)',
    ),
  },
  "task7-export-path-ownership",
  "The manifest store must derive the exact partial filename.",
);

assertTask7FixtureFails(
  {
    focusRenderer: `${replaceRequired(
      input.focusRenderer,
      "let partialURL = try manifestStore.validateOwnedURL(partialCandidateURL, jobId: request.jobId)",
      "let partialURL = partialCandidateURL",
    )}
private func exportOwnershipDecoy() {
  _ = try? manifestStore.validateOwnedURL(partialCandidateURL, jobId: request.jobId)
}`,
  },
  "task7-export-path-ownership",
  "A validateOwnedURL call outside exportOwned must not satisfy export path ownership.",
);

for (const [needle, replacement, checkId, message] of [
  [
    "composition.sourceTrackIDForFrameTiming = track.trackID",
    "composition.frameDuration = CMTime(value: 1, timescale: 1)",
    "task7-source-frame-timing",
    "Video composition timing must derive from the source track, not a fixed 1fps frame duration.",
  ],
  [
    "composition.sourceTrackIDForFrameTiming = track.trackID",
    `composition.sourceTrackIDForFrameTiming = track.trackID
    composition.frameDuration = CMTime(value: 1, timescale: max(Int32(track.nominalFrameRate.rounded()), 1))`,
    "task7-source-frame-timing",
    "Rounded nominal frame rate must not resample VFR or 29.97fps input.",
  ],
  [
    "layerInstruction.setTransform(track.preferredTransform, at: .zero)",
    "layerInstruction.setTransform(.identity, at: .zero)",
    "task7-preferred-transform-scope",
    "Preferred transform must be applied inside makeVideoComposition.",
  ],
]) {
  const mutation = replaceRequired(input.focusRenderer, needle, replacement);
  assertTask7FixtureFails(
    {
      focusRenderer: checkId === "task7-preferred-transform-scope"
        ? `${mutation}
private func preferredTransformDecoy(track: AVAssetTrack, layerInstruction: AVMutableVideoCompositionLayerInstruction) {
  layerInstruction.setTransform(track.preferredTransform, at: .zero)
}`
        : mutation,
    },
    checkId,
    message,
  );
}

for (const [needle, replacement, message] of [
  [
    "guard let group = nearestFaceGroup(at: timestampMs) else { return [] }",
    "guard let group = faceGroups.first(where: { $0.timeMs == timestampMs }) else { return [] }",
    "Historical masks must use a bounded nearest time group instead of exact millisecond equality.",
  ],
  [
    "guard abs(timestampMs - group.timeMs) <= maxFaceSampleDistanceMs else { return [] }",
    "guard true else { return [] }",
    "Nearest historical masks must stay within the two-sampling-interval bound.",
  ],
  [
    ".filter { !$0.targetAssociation }",
    ".filter { _ in true }",
    "Historical target-associated masks must not be sent to the compositor.",
  ],
  [
    ".filter { !$0.targetAssociation }",
    ".filter { _ in false }",
    "Historical non-target and uncertain masks must not be discarded.",
  ],
]) {
  assertTask7FixtureFails(
    { focusRenderer: replaceRequired(input.focusRenderer, needle, replacement) },
    "task7-historical-mask-timeline",
    message,
  );
}

for (const [needle, replacement, message] of [
  [
    "let plannedCrops = try FocusCropPlanner.plan(",
    "let plannedCrops = try skippedCropPlanner(",
    "All target crops must be planned once before export begins.",
  ],
  [
    "let normalizedCrop = timeline.interpolatedCrop(at: timestampMs)",
    "let normalizedCrop = timeline.crop(at: timestampMs)",
    "Per-frame crop lookup must interpolate adjacent planned crops.",
  ],
  [
    "if targetSamples[lowerIndex].state == .lost {",
    "if false {",
    "Lost target intervals must hold the last safe crop.",
  ],
]) {
  assertTask7FixtureFails(
    { focusRenderer: replaceRequired(input.focusRenderer, needle, replacement) },
    "task7-render-timeline",
    message,
  );
}

assertTask7FixtureFails(
  {
    focusRenderer: replaceRequired(
      input.focusRenderer,
      "    let orientedImage = CIImage(cvPixelBuffer: imageBuffer)",
      `    let orientedImage = CIImage(cvPixelBuffer: imageBuffer)
    _ = timeline.targetSamples.filter { $0.timeMs <= timestampMs }.sorted { $0.timeMs < $1.timeMs }
    _ = try FocusCropPlanner.plan(targetSamples: timeline.targetSamples, sourceWidth: 1, sourceHeight: 1, aspectRatio: "source")`,
    ),
  },
  "task7-render-timeline",
  "renderFrame must not filter, sort, or re-plan the full manifest timeline per frame.",
);

for (const [needle, replacement, checkId, message] of [
  [
    "guard !manifest.reviewIntervals.contains { !$0.resolved && $0.mandatory } else",
    "guard true else",
    "task7-unresolved-review-guard",
    "Unresolved mandatory review must block export.",
  ],
  [
    "guard manifest.jobId == request.jobId else",
    "guard true else",
    "task7-manifest-job-guard",
    "The loaded manifest must belong to the requested job.",
  ],
  [
    "analysisURL.resolvingSymlinksInPath().standardizedFileURL == expectedURL.resolvingSymlinksInPath().standardizedFileURL",
    "analysisURL.standardizedFileURL == expectedURL.standardizedFileURL",
    "task7-analysis-uri-guard",
    "Analysis URI equality must compare resolved canonical file URLs.",
  ],
  [
    "guard width > 0, height > 0, width % 2 == 0, height % 2 == 0 else",
    "guard width > 0, height > 0 else",
    "task7-positive-even-output",
    "Every returned output branch must require positive even dimensions.",
  ],
]) {
  const mutation = replaceRequired(input.focusRenderer, needle, replacement);
  assertTask7FixtureFails(
    {
      focusRenderer: `${mutation}
private let task7GuardDecoy = """
${needle}
"""`,
    },
    checkId,
    message,
  );
}

for (const [key, needle, replacement, message, replaceAll] of [
  ["focusRenderer", "preserveAudio == true", "preserveAudio == false", "Export must require original audio preservation."],
  ["focusRenderer", "rounded(.down)", "rounded()", "Output sizing must round dimensions down before enforcing even values.", true],
  ["focusRenderer", "AVAssetReaderVideoCompositionOutput", "WrongVideoOutput", "Export must use an oriented video composition reader output."],
  ["focusRenderer", "AVAssetReaderTrackOutput", "WrongAudioOutput", "Export must preserve the source audio timeline with a reader track output.", true],
  ["focusFrameCompositor", "VNDetectFaceRectanglesRequest", "WrongFaceRequest", "Every export frame needs a Vision face safety pass."],
  ["focusRenderer", "jobRegistry.isCancelled(jobId: request.jobId)", "false", "Cancellation must be checked before export appends and final rename.", true],
  ["focusRenderer", "moveItem(at: partialURL, to: finalURL)", "moveItem(at: finalURL, to: partialURL)", "Completed export must atomically move partial output to the final path."],
  ["focusManifestStore", "func validateOwnedURL", "func wrongOwnedURL", "Deletion must validate standardized owned URLs."],
  ["swiftModule", 'AsyncFunction("exportVideo")', 'AsyncFunction("wrongExport")', "The Expo bridge must expose exportVideo."],
  ["swiftModule", 'AsyncFunction("deleteJob")', 'AsyncFunction("wrongDelete")', "The Expo bridge must expose deleteJob."],
]) {
  assertTask7FixtureFails(
    { [key]: replaceAll ? replaceAllRequired(input[key], needle, replacement) : replaceRequired(input[key], needle, replacement) },
    "task7-native-export",
    message,
  );
}

for (const [key, needle, replacement, checkId, message, replaceAll] of [
  ["focusRenderer", "let portraitUnit = maximumUnit - maximumUnit % 2", "let portraitUnit = maximumUnit", "task7-output-sizing", "9:16 dimensions must be built from an even shared unit."],
  ["focusRenderer", "      aspectRatio: request.aspectRatio\n    )", "      aspectRatio: \"source\"\n    )", "task7-output-sizing", "The renderer must use the request aspect instead of inferring it from rounded dimensions."],
  ["focusRenderer", "guard normalizedRequest == normalizedManifest else", "guard true else", "task7-media-integrity", "Export must reject a request source that differs from the manifest source."],
  ["focusRenderer", "max(actualWidth, actualHeight) <= 4096", "true", "task7-media-integrity", "Export must reject actual sources above the 4096 long-edge limit."],
  ["focusRenderer", "layerInstruction.setTransform(track.preferredTransform, at: .zero)", "layerInstruction.setTransform(.identity, at: .zero)", "task7-preferred-transform-scope", "The reader composition must apply the preferred track transform."],
  ["focusRenderer", "withPresentationTime: timestamp", "withPresentationTime: .zero", "task7-video-pipeline", "Video frames must preserve source presentation timestamps."],
  ["focusRenderer", "let rendered = try renderFrame", "let rendered = try skippedRenderFrame", "task7-frame-privacy", "Each exported video frame must render through the shared compositor."],
  ["focusRenderer", "let faceMaskRects = try privacyGuard.masks", "let faceMaskRects = existingMasks", "task7-frame-privacy", "Each exported frame must execute the Vision face safety pass."],
  ["focusRenderer", "writer.cancelWriting()", "writer.finishWriting {}", "task7-cancellable-finalization", "Cancellation or timeout must stop writer finalization."],
  ["focusManifestStore", "guard isContained(resolvedJobDirectory, in: resolvedRoot) else", "guard true else", "task7-owned-deletion", "A resolved job-directory symlink must remain contained by the resolved feature root."],
  ["focusManifestStore", "guard isContained(resolvedFinalURL, in: resolvedRoot) else", "guard true else", "task7-owned-deletion", "A resolved final-output symlink must remain contained by the resolved feature root."],
  ["focusManifestStore", "if try loadCheckpoint(jobId: jobId) != nil", "if false", "task7-pending-deletion", "Pending cleanup must delegate to manifest-aware deletion when a checkpoint already exists."],
  ["focusRenderer", "try manifestStore.deletePendingJobArtifacts(jobId: jobId)", "try manifestStore.removeTransientOutputs(jobId: jobId)", "task7-pending-deletion", "A missing analysis URI must use the job-scoped pending cleanup path."],
  ["swiftModule", 'AsyncFunction("exportVideo")', 'AsyncFunction("wrongExport")', "task7-export-bridge", "The native bridge must expose exportVideo."],
]) {
  assertTask7FixtureFails(
    { [key]: replaceAll ? replaceAllRequired(input[key], needle, replacement) : replaceRequired(input[key], needle, replacement) },
    checkId,
    message,
  );
}

assertTask7FixtureFails(
  {
    focusRenderer: `${replaceRequired(
      input.focusRenderer,
      "layerInstruction.setTransform(track.preferredTransform, at: .zero)",
      "layerInstruction.setTransform(.identity, at: .zero)",
    )}\n// layerInstruction.setTransform(track.preferredTransform, at: .zero)\nlet task7Decoy = \"withPresentationTime: timestamp\"`,
  },
  "task7-preferred-transform-scope",
  "Task 7 video checks must ignore preferred-transform and PTS decoys in comments or strings.",
);

for (const [key, needle, replacement, checkId, message] of [
  [
    "focusFrameCompositor",
    "      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)",
    `      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)
      if targetSafe, !masks.isEmpty {
        masks[0] = (masks[0].trackId, masks[0].normalizedRect, true)
      }`,
    "task7-target-mask-provenance",
    "An existing non-target mask must never be promoted to target-safe.",
  ],
  [
    "focusFrameCompositor",
    'masks.append(("frame-face-\\(index)", rect, targetSafe: targetSafe))',
    'masks.append(("frame-face-\\(index)", masks.first?.normalizedRect ?? rect, targetSafe: targetSafe))',
    "task7-target-mask-provenance",
    "A safe target candidate must use the exact expanded Vision rectangle.",
  ],
]) {
  assertTask7FixtureFails(
    { [key]: replaceRequired(input[key], needle, replacement) },
    checkId,
    message,
  );
}

assertTask7FixtureFails(
  {
    focusFrameCompositor: replaceRequired(
      input.focusFrameCompositor,
      "      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)",
      `      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)
      if targetSafe, let overwideIndex = masks.firstIndex(where: {
        $0.normalizedRect.contains(CGPoint(x: rect.midX, y: rect.midY))
      }) {
        masks[overwideIndex] = (
          masks[overwideIndex].trackId,
          masks[overwideIndex].normalizedRect,
          true
        )
      }`,
    ),
  },
  "task7-target-mask-provenance",
  "An overwide historical target-associated rectangle must remain mosaic-masked.",
);

assertTask7FixtureFails(
  {
    focusFrameCompositor: replaceRequired(
      input.focusFrameCompositor,
      "      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)",
      `      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)
      if targetSafe, let overlapIndex = masks.firstIndex(where: {
        $0.normalizedRect.intersects(rect)
      }) {
        masks.remove(at: overlapIndex)
      }`,
    ),
  },
  "task7-target-mask-provenance",
  "An overlapping historical target-associated rectangle must not be removed wholesale.",
);

for (const [key, needle, replacement, checkId, message] of [
  ["focusRenderer", "let scale = min(1.0, Double(maxLongEdge) / Double(sourceLongEdge))", "let scale = 1.0", "task7-output-no-upscale", "No-upscale checks must ignore multiline-string decoys."],
  ["focusRenderer", "videoWriterInput.isReadyForMoreMediaData", "true", "task7-audio-pts-order", "Media readiness checks must ignore multiline-string decoys."],
  ["focusRenderer", "processedMs - lastProgressMs >= 250", "processedMs - lastProgressMs >= 1", "task7-media-progress", "Progress checks must ignore multiline-string decoys."],
  ["focusRenderer", "reader.status != .failed, reader.status != .cancelled", "true", "task7-wait-terminal-states", "Wait-state checks must ignore multiline-string decoys."],
  ["focusRenderer", "if !completed, fileManager.fileExists(atPath: partialURL.path)", "if completed, fileManager.fileExists(atPath: partialURL.path)", "task7-partial-defer", "Partial cleanup checks must ignore multiline-string decoys."],
  ["focusRenderer", "durationMs == manifest.durationMs", "true", "task7-manifest-media-match", "Manifest checks must ignore multiline-string decoys."],
  ["focusRenderer", "replaceItemAt(finalURL, withItemAt: partialURL)", "moveItem(at: partialURL, to: finalURL)", "task7-final-replace", "Finalization checks must ignore multiline-string decoys."],
  ["focusManifestStore", "guard isContained(resolvedJobDirectory, in: resolvedRoot) else", "guard true else", "task7-owned-deletion", "Containment checks must ignore multiline-string decoys."],
]) {
  assertTask7FixtureFails(
    { [key]: `${replaceAllRequired(input[key], needle, replacement)}\nlet multilineDecoy = \"\"\"${needle}\"\"\"` },
    checkId,
    message,
  );
}

assertTask7FixtureFails(
  {
    focusRenderer: `${replaceRequired(input.focusRenderer, "preserveAudio == true", "preserveAudio == false")}\nlet requestDecoy = \"preserveAudio == true aspectRatio == 9:16\"`,
  },
  "task7-request-guards",
  "Request guard checks must be scoped to FocusExportRequest.init.",
);

assertTask7FixtureFails(
  {
    focusRenderer: replaceRequired(
      replaceRequired(
        input.focusRenderer,
        'aspectRatio == "source"',
        'aspectRatio == "wrong-source"',
      ),
      "    self.preserveAudio = preserveAudio",
      `    let requestInitDecoy = """
    aspectRatio == "source"
    aspectRatio == "9:16"
    maxLongEdge == 2560
    anonymization == "mosaic"
    preserveAudio == true
    """
    _ = requestInitDecoy
    self.preserveAudio = preserveAudio`,
    ),
  },
  "task7-request-guards",
  "A multiline string inside FocusExportRequest.init must not replace a broken real request guard.",
);

assertTask7FixtureFails(
  {
    swiftModule: `${replaceRequired(input.swiftModule, 'AsyncFunction("exportVideo")', 'AsyncFunction("wrongExport")')}\nlet bridgeDecoy = \"AsyncFunction(\\\"exportVideo\\\") self.renderer.export\"`,
  },
  "task7-export-bridge",
  "Bridge checks must be scoped to ChoreoVideoFocusModule.definition.",
);

assertTask7FixtureFails(
  {
    swiftModule: replaceRequired(
      replaceRequired(
        input.swiftModule,
        'AsyncFunction("exportVideo")',
        'AsyncFunction("wrongExport")',
      ),
      "  public func definition() -> ModuleDefinition {",
      `  public func definition() -> ModuleDefinition {
    let definitionDecoy = """
    AsyncFunction("exportVideo") {
      self.renderer.export
    }
    AsyncFunction("deleteJob") {
      self.renderer.deleteJob
    }
    """
    _ = definitionDecoy`,
    ),
  },
  "task7-export-bridge",
  "A multiline string inside ChoreoVideoFocusModule.definition must not replace a broken real Expo API.",
);

assertTask7FixtureFails(
  {
    focusFrameCompositor: `${replaceRequired(
      input.focusFrameCompositor,
      "targetCandidateIndexes.count == 1",
      "targetCandidateIndexes.count >= 1",
    )}\n// targetCandidateIndexes.count == 1\nlet privacyDecoy = \"* 0.45\"`,
  },
  "task7-target-face-uniqueness",
  "Target-face privacy checks must ignore comments and string decoys.",
);

assertTask7FixtureFails(
  {
    focusManifestStore: `${replaceRequired(
      input.focusManifestStore,
      "guard isContained(resolvedJobDirectory, in: resolvedRoot) else",
      "guard true else",
    )}\n// guard isContained(resolvedJobDirectory, in: resolvedRoot) else\nlet containmentDecoy = \"sourceURL != finalURL\"`,
  },
  "task7-owned-deletion",
  "Containment checks must ignore comments and string decoys.",
);

for (const [key, needle, replacement, message] of [
  ["focusRenderer", "maxLongEdge == 2560", "maxLongEdge <= 2560", "Export must require the exact 2560 long-edge contract."],
  ["focusRenderer", "AVAssetWriterInputPixelBufferAdaptor", "WrongPixelBufferAdaptor", "H.264 export must use the pixel-buffer adaptor."],
  ["focusRenderer", "AVVideoCodecType.h264", "AVVideoCodecType.hevc", "Export must encode H.264."],
  ["focusRenderer", "processedMs - lastProgressMs >= 250", "processedMs - lastProgressMs >= 0", "Export progress must advance by at least 250ms."],
  ["focusRenderer", "writer.status == .completed", "writer.status == .writing", "finishWriting must verify writer completion."],
  ["focusRenderer", "jobRegistry.withJobIOLock(jobId: request.jobId)", "jobRegistry.withoutJobIOLock(jobId: request.jobId)", "Export must remain single-flight under the job I/O lock."],
]) {
  assertTask7FixtureFails(
    { [key]: replaceRequired(input[key], needle, replacement) },
    "task7-native-export",
    message,
  );
}

for (const [sourceKey, checkId] of [
  ["focusCropPlanner", "task6-crop-planner"],
  ["focusFrameCompositor", "task6-frame-compositor"],
  ["swiftModule", "task6-preview-bridge"],
  ["wrapperSource", "task6-preview-wrapper"],
]) {
  assertFixtureCheckFails(
    {
      [sourceKey]: input[sourceKey]
        .split(/\r?\n/)
        .map((line) => `// ${line}`)
        .join("\n"),
    },
    checkId,
    `Comments must not satisfy ${checkId}.`,
  );
}

for (const [needle, replacement, message] of [
  ["static let headMargin = 0.20", "static let headMargin = 0.10", "Crop constants must be exact."],
  ["return pixelRatio * sourceHeight / sourceWidth", "return pixelRatio", "Crop aspect conversion must include source dimensions."],
  ["let shiftDx: Double = x1 < 0 ? -x1 : (x2 > 1.0 ? 1.0 - x2 : 0)", "let shiftDx: Double = 0", "Smoothed crops must shift into bounds."],
  ["throw FocusCropPlannerError.firstSampleLost", "return [] // first lost", "The first lost sample must fail closed."],
  ["normalizedCrop: prev.normalizedCrop", "normalizedCrop: .zero", "Lost samples must hold the previous crop exactly."],
]) {
  assertFixtureCheckFails(
    { focusCropPlanner: replaceRequired(input.focusCropPlanner, needle, replacement) },
    "task6-crop-planner",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["input.outputWidth > 0, input.outputHeight > 0", "input.outputWidth >= 0, input.outputHeight >= 0", "Output dimensions must be positive."],
  ["let y = imageHeight * (1.0 - normalized.origin.y - normalized.height)", "let y = imageHeight * normalized.origin.y", "Mask coordinates must convert from top-left to Core Image."],
  ['CIFilter(name: "CIPixellate")', 'CIFilter(name: "CIGaussianBlur")', "Privacy rendering must use pixelation."],
  ["normalizedMinDim * imageLongEdge / 7.0", "normalizedMinDim / 7.0", "Pixelation scale must normalize against the image."],
  ["translationX: -cropPixelRect.origin.x, y: -cropPixelRect.origin.y", "translationX: cropPixelRect.origin.x, y: cropPixelRect.origin.y", "The final crop must translate to the origin."],
]) {
  assertFixtureCheckFails(
    { focusFrameCompositor: replaceRequired(input.focusFrameCompositor, needle, replacement) },
    "task6-frame-compositor",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["guard normalizedSource == manifestSourceURL else", "guard normalizedSource != manifestSourceURL else", "Preview source identity must match the manifest."],
  [".rounded(.toNearestOrAwayFromZero)", ".rounded(.down)", "Preview time conversion must be deterministic."],
  ["actualTimeSeconds.isFinite", "true", "Actual preview time must be finite."],
  ["abs(actualTimeMs - nearestTime) <= maxMaskDistanceMs", "true", "Stale privacy masks must fail closed."],
  ["let maxLongEdge = 720", "let maxLongEdge = 1080", "Preview output must remain bounded to 720."],
  ["FileManager.default.replaceItemAt(previewURL, withItemAt: tmpURL)", "FileManager.default.removeItem(at: previewURL)", "Existing previews must be atomically replaced."],
  ['"timeMs": actualTimeMs', '"timeMs": timeMs', "Preview results must return the decoded time."],
]) {
  assertFixtureCheckFails(
    { swiftModule: replaceRequired(input.swiftModule, needle, replacement) },
    "task6-preview-bridge",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["validatePreviewRequest(request);", "const prematureMod = loadChoreoVideoFocus();\n  validatePreviewRequest(request);", "Request validation must precede native loading."],
  ["!JOB_ID_PATTERN.test(request.jobId)", "false", "Preview job IDs must be checked."],
  ['!request.uri.startsWith("file://")', '!request.analysisUri.startsWith("file://")', "The source URI must be validated independently."],
  ['!request.analysisUri.startsWith("file://")', '!request.uri.startsWith("file://")', "The analysis URI must be a file URL."],
  ["request.timeMs < 0", "request.timeMs <= 0", "Zero is a valid preview time."],
  ["!VALID_ASPECT_RATIOS.has(request.aspectRatio)", "false", "Preview aspect ratios must be allowlisted."],
  ['!uri.startsWith("file://")', '!request.uri.startsWith("file://")', "Native result URIs must be validated."],
  ["width <= 0 || !Number.isInteger(width)", "!Number.isInteger(width)", "Result width must be positive."],
  ["timeMs < 0 || timeMs > 600_000", "timeMs <= 0 || timeMs >= 600_000", "Result time bounds must preserve valid endpoints."],
]) {
  assertFixtureCheckFails(
    { wrapperSource: replaceRequired(input.wrapperSource, needle, replacement) },
    "task6-preview-wrapper",
    message,
  );
}

// Task 6 Revision 05: each previously missing condition gets its own mutation.
for (const [needle, replacement, message] of [
  ["static let footMargin = 0.08", "static let footMargin = 0.07", "Crop footMargin must retain its accepted value."],
  ["static let sideMargin = 0.35", "static let sideMargin = 0.30", "Crop sideMargin must retain its accepted value."],
  ["static let maxCenterMovementPerSecond = 0.12", "static let maxCenterMovementPerSecond = 0.20", "Crop center movement must retain its accepted limit."],
  ["static let maxScaleChangePerSecond = 0.18", "static let maxScaleChangePerSecond = 0.25", "Crop scale movement must retain its accepted limit."],
  ["let dx: Double = x1 < 0 ? -x1 : (x2 > 1.0 ? 1.0 - x2 : 0)", "let dx: Double = 0", "Expanded crops must shift horizontally without truncating width."],
  ["let dy: Double = y1 < 0 ? -y1 : (y2 > 1.0 ? 1.0 - y2 : 0)", "let dy: Double = 0", "Expanded crops must shift vertically without truncating height."],
  ["let shiftDy: Double = y1 < 0 ? -y1 : (y2 > 1.0 ? 1.0 - y2 : 0)", "let shiftDy: Double = 0", "Smoothed crops must shift vertically without truncating height."],
  ["throw FocusCropPlannerError.invalidTimeMs(index: index, timeMs: sample.timeMs)", "throw FocusCropPlannerError.invalidBBox(index: index, timeMs: sample.timeMs)", "Negative sample times must use the invalid-time rejection branch."],
  ["throw FocusCropPlannerError.invalidBBox(index: index, timeMs: sample.timeMs)", "throw FocusCropPlannerError.invalidTimeMs(index: index, timeMs: sample.timeMs)", "Malformed boxes must use the invalid-bbox rejection branch."],
  ["throw FocusCropPlannerError.duplicateOrOutOfOrderTime(index: index, timeMs: sample.timeMs)", "throw FocusCropPlannerError.invalidTimeMs(index: index, timeMs: sample.timeMs)", "Duplicate or out-of-order samples must use their dedicated rejection branch."],
  [
    "crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: prev.normalizedCrop))",
    "_ = expandAndFit(bbox: sample.bbox, aspectRatio: aspectRatio, sourceWidth: sourceWidth, sourceHeight: sourceHeight)\n        crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: prev.normalizedCrop))",
    "A lost sample must not calculate a new expanded crop before holding the previous crop.",
  ],
  [
    "crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: prev.normalizedCrop))",
    "_ = CGRect(x: 0, y: 0, width: 1, height: 1)\n        crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: prev.normalizedCrop))",
    "A lost sample must not create a full-frame fallback before holding the previous crop.",
  ],
]) {
  assertFixtureCheckFails(
    { focusCropPlanner: replaceRequired(input.focusCropPlanner, needle, replacement) },
    "task6-crop-planner",
    message,
  );
}

for (const [needle, replacement, message] of [
  ["try validateNormalizedRect(input.normalizedCropRect, label: \"crop\")", "_ = input.normalizedCropRect", "The normalized crop must be validated before rendering."],
  ["try validateNormalizedRect(mask.normalizedRect, label: \"face mask (\\(mask.trackId))\")", "_ = mask.normalizedRect", "Every face mask must be validated inside the mask loop."],
  ["workingImage = cropped.composited(over: workingImage)", "workingImage = cropped", "Each pixelated mask crop must be composited before the final crop."],
  ["throw FocusFrameCompositorError.malformedMaskRect", "throw FocusFrameCompositorError.malformedCropRect", "Malformed mask intersections must use the mask error path."],
  ["throw FocusFrameCompositorError.malformedCropRect", "throw FocusFrameCompositorError.malformedMaskRect", "Malformed crop intersections must use the crop error path."],
  ["throw FocusFrameCompositorError.malformedOutputDimensions", "throw FocusFrameCompositorError.malformedCropRect", "Malformed output dimensions must use the output-dimension error path."],
]) {
  assertFixtureCheckFails(
    { focusFrameCompositor: replaceRequired(input.focusFrameCompositor, needle, replacement) },
    "task6-frame-compositor",
    message,
  );
}

for (const [needle, replacement, message] of [
  [
    "FocusAnalysisRequest.isValidJobId(jobId),\r\n        let uri",
    "true,\r\n        let uri",
    "Native preview job IDs must be validated.",
  ],
  ["let expectedAnalysisURL = try self.manifestStore.manifestURL(jobId: jobId)", "let expectedAnalysisURL = analysisURL", "Native preview must derive the canonical analysis path from the manifest store."],
  ["analysisURL.standardizedFileURL == expectedAnalysisURL.standardizedFileURL", "analysisURL.standardizedFileURL == analysisURL.standardizedFileURL", "Native preview must compare the supplied analysis path with the canonical path."],
  ["manifest.jobId == jobId", "manifest.jobId == manifest.jobId", "Native preview must verify manifest job identity."],
  ["let normalizedSource = sourceURL.resolvingSymlinksInPath().standardizedFileURL", "let normalizedSource = sourceURL.standardizedFileURL", "Native preview must resolve source symlinks before identity comparison."],
  ["return u.resolvingSymlinksInPath().standardizedFileURL", "return u.standardizedFileURL", "Native preview must normalize a file-URL manifest source."],
  ["return URL(fileURLWithPath: manifest.sourceUri).resolvingSymlinksInPath().standardizedFileURL", "return URL(fileURLWithPath: manifest.sourceUri).standardizedFileURL", "Native preview must normalize a path manifest source."],
  ["actualTimeSeconds >= 0.0", "actualTimeSeconds >= -1.0", "Native preview must reject negative decoded time."],
  ["actualTimeSeconds <= 600.0", "actualTimeSeconds <= 601.0", "Native preview must reject decoded time above 600 seconds."],
  ["if let nearestTime, abs(actualTimeMs - nearestTime) <= maxMaskDistanceMs {", "if let nearestTime, abs(timeMs - nearestTime) <= maxMaskDistanceMs {", "Mask staleness must be calculated from actual decoded time."],
  ["if let nearestTime, abs(actualTimeMs - nearestTime) <= maxMaskDistanceMs {", "if let nearestTime, abs(actualTimeMs - nearestTime) >= maxMaskDistanceMs {", "Mask staleness must retain the maximum-distance comparison."],
  ["boundedFaceSamples = []", "throw FocusAnalyzerError.invalidRequest", "Missing or stale historical masks must fall through to per-frame Vision instead of bypassing the shared guard."],
  ["let pixelCropW = crop.normalizedCrop.width * sourceWidth", "let pixelCropW = crop.normalizedCrop.width", "Preview width must be derived in source pixel space."],
  ["let pixelCropH = crop.normalizedCrop.height * sourceHeight", "let pixelCropH = crop.normalizedCrop.height", "Preview height must be derived in source pixel space."],
  [
    "if FileManager.default.fileExists(atPath: previewURL.path) {",
    "if FileManager.default.fileExists(atPath: previewURL.path) {\n        try FileManager.default.removeItem(at: previewURL)",
    "Atomic preview replacement must not remove the existing output first.",
  ],
  ['AsyncFunction("renderPreviewFrame")', 'AsyncFunction("wrongPreviewFrame")', "The native module must expose renderPreviewFrame."],
  ["import AVFoundation", "import WrongAVFoundation", "Preview bridge must import AVFoundation."],
  ["import CoreGraphics", "import WrongCoreGraphics", "Preview bridge must import CoreGraphics."],
  ["import CoreImage", "import WrongCoreImage", "Preview bridge must import CoreImage."],
  ["import ExpoModulesCore", "import WrongExpoModulesCore", "Preview bridge must import ExpoModulesCore."],
  ["import Foundation", "import WrongFoundation", "Preview bridge must import Foundation."],
  ["import ImageIO", "import WrongImageIO", "Preview bridge must import ImageIO."],
  ["let context = CIContext()", "let context = CIContext()!", "Preview bridge must not introduce force unwraps."],
]) {
  assertFixtureCheckFails(
    { swiftModule: replaceRequired(input.swiftModule, needle, replacement) },
    "task6-preview-bridge",
    message,
  );
}

const previewBridgeFiniteDecoy = replaceRequired(
  replaceRequired(
    input.swiftModule,
    "actualTimeSeconds.isFinite,",
    "true,",
  ),
  "let actualTimeSeconds = CMTimeGetSeconds(actualTime)",
  `let actualTimeSeconds = CMTimeGetSeconds(actualTime)
      func unrelatedActualTimeValidation() -> Bool {
        return actualTimeSeconds.isFinite
      }`,
);

assertFixtureCheckFails(
  { swiftModule: previewBridgeFiniteDecoy },
  "task6-preview-bridge",
  "A nested unrelated actualTimeSeconds.isFinite token must not replace the real decoded-time guard term.",
);

for (const [needle, replacement, message] of [
  ["const JOB_ID_PATTERN = /^[A-Za-z0-9_-]+$/;", "const JOB_ID_PATTERN = /.+/;", "The wrapper must retain the exact job-ID regex."],
  ["!Number.isFinite(request.timeMs)", "false", "Preview request time must be finite."],
  ["request.timeMs > 600_000", "request.timeMs > 700_000", "Preview request time must not exceed 600000 ms."],
  ["height <= 0 || !Number.isInteger(height)", "!Number.isInteger(height)", "Result height must be positive."],
  [
    "const timeMs = requiredFiniteNumber(result.timeMs, \"preview.timeMs\");",
    "const timeMs = Number(result.timeMs);",
    "Preview result time must be normalized as a finite number.",
  ],
  ["timeMs < 0 || timeMs > 600_000", "timeMs <= 0 || timeMs > 600_000", "Zero must remain a valid preview result time."],
  ["timeMs < 0 || timeMs > 600_000", "timeMs < 0 || timeMs > 700_000", "Preview result time must not exceed 600000 ms."],
  ["export async function renderPreviewFrame(", "async function renderPreviewFrame(", "The preview wrapper must remain publicly exported."],
  ["mod.renderPreviewFrame(request)", "mod.analyzeVideo(request)", "The preview wrapper must call the native renderPreviewFrame operation."],
]) {
  assertFixtureCheckFails(
    { wrapperSource: replaceRequired(input.wrapperSource, needle, replacement) },
    "task6-preview-wrapper",
    message,
  );
}

assertFixtureCheckFails(
  {
    wrapperSource: `${replaceRequired(
      input.wrapperSource,
      "!Number.isFinite(request.timeMs)",
      "false",
    )}\nfunction unrelatedFiniteCheck(request: FocusPreviewRequest) {\n  return Number.isFinite(request.timeMs);\n}\n`,
  },
  "task6-preview-wrapper",
  "Request-time finiteness tokens outside validatePreviewRequest must not satisfy the wrapper check.",
);

assertFixtureCheckFails(
  {
    wrapperSource: `${replaceRequired(
      input.wrapperSource,
      "width <= 0 || !Number.isInteger(width)",
      "!Number.isInteger(width)",
    )}\nfunction unrelatedWidthCheck(width: number) {\n  return width <= 0 || !Number.isInteger(width);\n}\n`,
  },
  "task6-preview-wrapper",
  "Width validation tokens outside normalizePreviewResult must not satisfy the wrapper check.",
);

function stripSwiftComments(source) {
  let output = "";
  let index = 0;
  let blockDepth = 0;
  let inLineComment = false;
  let inString = false;
  let escaped = false;

  while (index < source.length) {
    const current = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (current === "\n") {
        inLineComment = false;
        output += current;
      }
      index += 1;
      continue;
    }

    if (blockDepth > 0) {
      if (current === "/" && next === "*") {
        blockDepth += 1;
        index += 2;
      } else if (current === "*" && next === "/") {
        blockDepth -= 1;
        index += 2;
      } else {
        if (current === "\n") output += current;
        index += 1;
      }
      continue;
    }

    if (inString) {
      output += current;
      if (escaped) {
        escaped = false;
      } else if (current === "\\") {
        escaped = true;
      } else if (current === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }

    if (current === "/" && next === "/") {
      inLineComment = true;
      index += 2;
    } else if (current === "/" && next === "*") {
      blockDepth = 1;
      index += 2;
    } else {
      output += current;
      if (current === '"') inString = true;
      index += 1;
    }
  }

  return output;
}

function extractSwiftFunctionSource(source, functionName) {
  const signature = new RegExp(`\\bfunc\\s+${functionName}\\b`).exec(source);
  if (!signature) return "";
  const openingBrace = source.indexOf("{", signature.index);
  if (openingBrace < 0) return "";
  let depth = 0;
  for (let index = openingBrace; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(signature.index, index + 1);
    }
  }
  return "";
}

function evaluateTask5Sources(sourceInput) {
  const targetTracker = stripSwiftComments(sourceInput.focusTargetTracker);
  const faceTracker = stripSwiftComments(sourceInput.focusFacePrivacyTracker);
  const reviewBuilder = stripSwiftComments(sourceInput.focusReviewBuilder);
  const analyzer = stripSwiftComments(sourceInput.focusAnalyzer);
  const swiftModule = stripSwiftComments(sourceInput.swiftModule);
  const correction = extractSwiftFunctionSource(analyzer, "applyTargetCorrection");
  const identityClosure = extractSwiftFunctionSource(analyzer, "identityReviewClosure");
  const targetTrack = extractSwiftFunctionSource(targetTracker, "track");
  const targetRestore = extractSwiftFunctionSource(targetTracker, "restore");
  const lostResult = extractSwiftFunctionSource(targetTracker, "lostResult");
  const visionPrediction = extractSwiftFunctionSource(targetTracker, "visionPrediction");
  const reacquisitionRestart = extractSwiftFunctionSource(
    targetTracker,
    "restartTrackingForReacquisition",
  );
  const trackingRequestProperties = targetTracker.match(
    /private\s+var\s+trackingRequest\s*:\s*VNTrackObjectRequest/g,
  ) ?? [];
  const trackingRequestInitializations = targetTracker.match(
    /trackingRequest\s*=\s*Self\.makeTrackingRequest\s*\(/g,
  ) ?? [];
  const syntheticObservationConstructions = targetTracker.match(
    /VNDetectedObjectObservation\s*\(\s*boundingBox:/g,
  ) ?? [];
  const reacquisitionRestartCalls = targetTrack.match(
    /restartTrackingForReacquisition\s*\(/g,
  ) ?? [];
  const plausibleCandidatesIndex = targetTrack.indexOf("let plausibleCandidates");
  const firstClassificationReturnIndex = targetTrack.indexOf("return lostResult");
  const bestIndex = targetTrack.indexOf("let best = plausibleCandidates[0]");
  const secondBestScoreIndex = targetTrack.indexOf("let secondBestScore");
  const ambiguityGuardIndex = targetTrack.indexOf("best.totalScore - secondBestScore >= ambiguityMargin");

  return [
    {
      id: "target-tracker-lifecycle",
      ok:
        trackingRequestProperties.length === 1 &&
        trackingRequestInitializations.length === 1 &&
        /private\s+let\s+sequenceHandler\s*=\s*VNSequenceRequestHandler\s*\(\s*\)/.test(targetTracker) &&
        /VNTrackObjectRequest\s*\(\s*detectedObjectObservation:/.test(targetTracker) &&
        /perform\s*\(\s*\[trackingRequest\]\s*,\s*on:\s*image\s*\)/.test(targetTracker) &&
        /private\s+struct\s+VisionPrediction\s*\{[\s\S]*let\s+observation\s*:\s*VNDetectedObjectObservation[\s\S]*let\s+bbox\s*:\s*FocusBBox/.test(targetTracker) &&
        /return\s+VisionPrediction\s*\(\s*observation:\s*observation\s*,\s*bbox:/.test(visionPrediction) &&
        /trackingRequest\.inputObservation\s*=\s*prediction\.observation/.test(targetTrack) &&
        syntheticObservationConstructions.length === 2 &&
        reacquisitionRestartCalls.length === 1 &&
        /VNDetectedObjectObservation\s*\(\s*boundingBox:/.test(reacquisitionRestart) &&
        !/VNDetectedObjectObservation\s*\(\s*boundingBox:/.test(targetTrack) &&
        !/inputObservation|restartTrackingForReacquisition/.test(lostResult) &&
        !/inputObservation|restartTrackingForReacquisition/.test(targetRestore) &&
        /if\s+requiresReacquisition\s*\{[\s\S]*restartTrackingForReacquisition\s*\(\s*from:\s*lastStableBBox\s*\)[\s\S]*state:\s*\.reacquired/.test(targetTrack) &&
        !/resetVisionTracking/.test(targetTracker) &&
        /x:\s*CGFloat\s*\(\s*bbox\.x1\s*\)/.test(targetTracker) &&
        /y:\s*CGFloat\s*\(\s*1\.0\s*-\s*bbox\.y2\s*\)/.test(targetTracker),
    },
    {
      id: "target-continuity-gates",
      ok:
        /let\s+minimumIoU\s*=\s*0\.05\b/.test(targetTracker) &&
        /let\s+maximumNormalizedCenterDistance\s*=\s*0\.18\b/.test(targetTracker) &&
        /let\s+minimumTotalScore\s*=\s*0\.45\b/.test(targetTracker) &&
        /let\s+ambiguityMargin\s*=\s*0\.08\b/.test(targetTracker) &&
        /let\s+predictionIsContinuous\s*=\s*prediction\.map\s*\{\s*isContinuous\s*\(\s*\$0\.bbox\s*,\s*with:\s*lastStableBBox\s*\)\s*\}\s*\?\?\s*false/.test(targetTracker) &&
        /let\s+safePredictedBBox\s*=\s*predictionIsContinuous\s*\?\s*prediction\?\.bbox\s*:\s*nil/.test(targetTracker) &&
        !/guard\s+predictionIsContinuous\s+else/.test(targetTrack) &&
        plausibleCandidatesIndex >= 0 &&
        firstClassificationReturnIndex > plausibleCandidatesIndex &&
        /score\s*\(\s*\$0\s*,\s*against:\s*lastStableBBox\s*,\s*supportedBy:\s*safePredictedBBox\s*\)/.test(targetTracker) &&
        /filter\s*\{\s*isContinuous\s*\(\s*\$0\.observation\.bbox\s*,\s*with:\s*lastStableBBox\s*\)\s*\}/.test(targetTracker) &&
        /guard\s*!plausibleCandidates\.isEmpty\s+else\s*\{[\s\S]*reason:\s*\.targetLost/.test(targetTrack) &&
        !/guard\s+plausibleCandidates\.count\s*==\s*1\s+else/.test(targetTrack) &&
        bestIndex >= 0 &&
        secondBestScoreIndex >= 0 &&
        ambiguityGuardIndex >= 0 &&
        bestIndex < secondBestScoreIndex &&
        secondBestScoreIndex < ambiguityGuardIndex &&
        /let\s+best\s*=\s*plausibleCandidates\[0\]/.test(targetTrack) &&
        /let\s+secondBestScore\s*=\s*plausibleCandidates\s*\.dropFirst\(\s*\)\s*\.first\?\.totalScore\s*\?\?\s*0\.0/.test(targetTrack) &&
        /best\.iou\s*>=\s*minimumIoU\s*\|\|\s*best\.centerDistance\s*<=\s*maximumNormalizedCenterDistance/.test(targetTracker) &&
        /best\.totalScore\s*>=\s*minimumTotalScore/.test(targetTracker) &&
        /best\.totalScore\s*-\s*secondBestScore\s*>=\s*ambiguityMargin/.test(targetTracker) &&
        /let\s+requiresReacquisition\s*=\s*targetWasLost\s*\|\|\s*!predictionIsContinuous/.test(targetTrack) &&
        !/anchorBBox\s*=\s*predictedBBox/.test(targetTracker) &&
        !/\bbodies\.max\b/.test(targetTracker),
    },
    {
      id: "lost-target-classification",
      ok:
        /private\s+func\s+lostResult[\s\S]*bbox:\s*lastStableBBox[\s\S]*confidence:\s*0\.0[\s\S]*state:\s*\.lost/.test(targetTracker) &&
        /state:\s*\.reacquired[\s\S]*reviewReasons:\s*\[\.identityUncertain\]/.test(targetTracker) &&
        /guard\s*!plausibleCandidates\.isEmpty\s+else\s*\{[\s\S]*reason:\s*\.targetLost/.test(targetTracker) &&
        /reason:\s*\.identityUncertain/.test(targetTracker),
    },
    {
      id: "direction-reset",
      ok:
        /var\s+forwardTracker\s*=\s*FocusTargetTracker\s*\(\s*initialBBox:\s*initialBody\.bbox\s*\)/.test(analyzer) &&
        /var\s+backwardTracker\s*=\s*FocusTargetTracker\s*\(\s*initialBBox:\s*initialBody\.bbox\s*\)/.test(analyzer) &&
        /times:\s*forwardTimes[\s\S]*targetTracker:\s*&forwardTracker/.test(analyzer) &&
        /times:\s*backwardTimes[\s\S]*targetTracker:\s*&backwardTracker/.test(analyzer),
    },
    {
      id: "privacy-association",
      ok:
        /let\s+targetFaceVerticalFraction\s*=\s*0\.45\b/.test(faceTracker) &&
        /let\s+minimumFaceBodyWidthRatio\s*=\s*0\.08\b/.test(faceTracker) &&
        /let\s+maximumFaceBodyWidthRatio\s*=\s*0\.75\b/.test(faceTracker) &&
        /faceCenter\.y\s*<=\s*body\.bbox\.y1\s*\+\s*bodyHeight\s*\*\s*targetFaceVerticalFraction/.test(faceTracker) &&
        /compatibleBodies\.count\s*==\s*1/.test(faceTracker) &&
        /targetCandidates\.count\s*==\s*1/.test(faceTracker) &&
        /let\s+targetIdentityIsStable\s*=\s*targetSample\.state\s*==\s*\.new\s*\|\|\s*targetSample\.state\s*==\s*\.tracked/.test(faceTracker) &&
        /return\s+targetIdentityIsStable\s*&&/.test(faceTracker) &&
        /componentsMatch\s*\(\s*compatibleBodies\[0\]\.bbox\s*,\s*targetSample\.bbox\s*\)/.test(faceTracker) &&
        !/compatibleBodies\[0\]\.bbox\s*==\s*targetSample\.bbox/.test(faceTracker),
    },
    {
      id: "privacy-track-continuity",
      ok:
        /let\s+faceTrackAmbiguityMargin\s*=\s*0\.08\b/.test(faceTracker) &&
        /unambiguousTrackAssignments/.test(faceTracker) &&
        /hasAmbiguityMargin\s*\(\s*candidate\s*,\s*among:\s*faceCandidates\s*\)/.test(faceTracker) &&
        /hasAmbiguityMargin\s*\(\s*candidate\s*,\s*among:\s*trackCandidates\s*\)/.test(faceTracker) &&
        /matchedFaceIndexes/.test(faceTracker) &&
        /matchedTrackIds/.test(faceTracker) &&
        /let\s+unmatchedTrackIds\s*=\s*activeTracks\.keys\.filter/.test(faceTracker) &&
        /guard\s+let\s+track\s*=\s*activeTracks\[trackId\]/.test(faceTracker) &&
        !/activeTracks\.removeValue\s*\(/.test(faceTracker) &&
        /reviewReasons\.append\s*\(\s*\.faceTrackGap\s*\)/.test(faceTracker),
    },
    {
      id: "privacy-mask-coverage",
      ok:
        /let\s+horizontalExpansion\s*=\s*0\.30\b/.test(faceTracker) &&
        /let\s+verticalExpansion\s*=\s*0\.40\b/.test(faceTracker) &&
        /width\s*\*\s*horizontalExpansion/.test(faceTracker) &&
        /height\s*\*\s*verticalExpansion/.test(faceTracker) &&
        /max\s*\(\s*0\.0\s*,/.test(faceTracker) &&
        /min\s*\(\s*1\.0\s*,/.test(faceTracker) &&
        /let\s+smoothedBBox\s*=\s*smoothedBBox\s*\(\s*previous:\s*track\.associationBBox\s*,\s*current:\s*expandedBBox\s*\)/.test(faceTracker) &&
        /let\s+emittedBBox\s*=\s*clampedUnion\s*\(\s*smoothedBBox\s*,\s*expandedBBox\s*\)/.test(faceTracker) &&
        /associationBBox:\s*expandedBBox[\s\S]*maskBBox:\s*emittedBBox/.test(faceTracker) &&
        /createTrack\s*\(\s*bbox:\s*expandedBBox/.test(faceTracker),
    },
    {
      id: "mandatory-review-builder",
      ok:
        /gap\s*<=\s*sampleIntervalMs/.test(reviewBuilder) &&
        /mandatory:\s*currentInterval\.mandatory\s*\|\|\s*interval\.mandatory/.test(reviewBuilder) &&
        /resolved:\s*currentInterval\.resolved\s*&&\s*interval\.resolved/.test(reviewBuilder) &&
        /resolved:\s*false[\s\S]*mandatory:\s*true/.test(reviewBuilder) &&
        [/\.targetLost\b/, /\.identityUncertain\b/, /\.targetFaceUncertain\b/, /\.faceTrackGap\b/]
          .every((pattern) => pattern.test(`${targetTracker}\n${faceTracker}`)),
    },
    {
      id: "tracker-integration",
      ok:
        /FocusFacePrivacyTracker\s*\(/.test(analyzer) &&
        /FocusReviewBuilder\s*\(/.test(analyzer) &&
        /targetTracker\.track\s*\(\s*image:\s*image\s*,\s*bodies:\s*observations\.bodies/.test(analyzer) &&
        /reviewBuilder\.append\s*\(\s*reasons:\s*trackingResult\.reviewReasons/.test(analyzer),
    },
    {
      id: "correction-selection",
      ok:
        /let\s+containingBodies\s*=\s*correctionObservations\.bodies[\s\S]*\.filter\s*\{\s*\$0\.bbox\.contains\s*\(\s*correction\.point\s*\)\s*\}/.test(correction) &&
        /guard\s*!containingBodies\.isEmpty\s+else\s*\{[\s\S]*FocusAnalyzerError\.targetNotFound/.test(correction) &&
        /guard\s+containingBodies\.count\s*==\s*1\s+else\s*\{[\s\S]*FocusCorrectionError\.targetSelectionAmbiguous/.test(correction) &&
        /let\s+correctedBody\s*=\s*containingBodies\[0\]/.test(correction) &&
        /target_selection_ambiguous/.test(analyzer) &&
        !/containingBodies\.max\b/.test(correction),
    },
    {
      id: "correction-window",
      ok:
        /let\s+identityClosure\s*=\s*identityReviewClosure\s*\(/.test(correction) &&
        /var\s+closureStartMs/.test(identityClosure) &&
        /var\s+closureEndMs/.test(identityClosure) &&
        /repeat\s*\{/.test(identityClosure) &&
        /interval\.startMs\s*<=\s*closureEndMs[\s\S]*interval\.endMs\s*>=\s*closureStartMs/.test(identityClosure) &&
        /while\s+expanded/.test(identityClosure) &&
        /\$0\.state\s*==\s*\.tracked/.test(correction) &&
        !/\$0\.state\s*!=\s*\.lost/.test(correction) &&
        /interval\.startMs\s*>=\s*windowStartMs[\s\S]*interval\.endMs\s*<=\s*windowEndMs/.test(correction) &&
        /correction\.timeMs\s*>=\s*interval\.startMs[\s\S]*correction\.timeMs\s*<=\s*interval\.endMs/.test(correction) &&
        /deduplicatedTargetSamples/.test(correction) &&
        /deduplicatedFaceSamples/.test(correction) &&
        /appendCorrectionReviewsPreservingOutside/.test(correction) &&
        !/reviewBuilder\.merge\s*\(\s*manifest\.reviewIntervals\s*\+\s*reviewBuilder\.intervals\s*\(\s*\)\s*\)/.test(correction) &&
        /preservedTargetSamples/.test(correction) &&
        /preservedFaceSamples/.test(correction),
    },
    {
      id: "correction-face-boundary",
      ok:
        /let\s+preWindowFaceSamples\s*=\s*latestFaceSamples\s*\(\s*before:\s*windowStartMs/.test(correction) &&
        /privacyTracker\.restore\s*\(\s*from:\s*preWindowFaceSamples\s*\)/.test(correction) &&
        /rebuildPrivacySamples\s*\(/.test(correction) &&
        /let\s+boundaryReconciliation\s*=\s*privacyTracker\.reconcileRightBoundary\s*\(/.test(correction) &&
        /reviewBuilder\.append\s*\(\s*reasons:\s*boundaryReconciliation\.reviewReasons\s*,\s*timeMs:\s*windowEndMs\s*\)/.test(correction) &&
        /remapFaceTrackIds/.test(correction) &&
        /func\s+reconcileRightBoundary/.test(faceTracker) &&
        /trackIdMap/.test(faceTracker) &&
        /private\s+var\s+seededTrackIds\s*=\s*Set<String>\s*\(\s*\)/.test(faceTracker) &&
        /!seededTrackIds\.contains\s*\(\s*track\.id\s*\)\s*\|\|\s*track\.id\s*==\s*sample\.trackId/.test(faceTracker),
    },
    {
      id: "local-correction-coordination",
      ok:
        /func\s+applyTargetCorrection\s*\(\s*dictionary:/.test(analyzer) &&
        /try\s+jobRegistry\.begin\s*\(\s*jobId:\s*correction\.jobId\s*\)/.test(analyzer) &&
        /defer\s*\{\s*jobRegistry\.finish\s*\(\s*jobId:\s*correction\.jobId\s*\)\s*\}/.test(analyzer) &&
        /jobRegistry\.withJobIOLock\s*\(\s*jobId:\s*correction\.jobId\s*\)/.test(analyzer) &&
        /expectedAnalysisURL\s*=\s*try\s+manifestStore\.manifestURL\s*\(\s*jobId:\s*correction\.jobId\s*\)/.test(analyzer) &&
        /correction\.analysisURL\.standardizedFileURL\s*==\s*expectedAnalysisURL\.standardizedFileURL/.test(analyzer) &&
        /try\s+manifestStore\.writeCheckpoint\s*\(\s*manifest\s*\)/.test(analyzer) &&
        /reason\s*==\s*\.targetLost\s*\|\|\s*reason\s*==\s*\.identityUncertain/.test(analyzer) &&
        /AsyncFunction\s*\(\s*"applyTargetCorrection"\s*\)/.test(swiftModule) &&
        /analyzer\.applyTargetCorrection\s*\(\s*dictionary:\s*request\s*\)/.test(swiftModule),
    },
  ];
}

const task5Checks = evaluateTask5Sources(input);
for (const check of task5Checks) {
  assert.equal(check.ok, true, `Task 5 native source check must pass: ${check.id}`);
}

function assertTask5FixtureFails(overrides, checkId, message) {
  const checks = evaluateTask5Sources({ ...input, ...overrides });
  const check = checks.find((candidate) => candidate.id === checkId);
  assert.equal(check.ok, false, message);
}

assertTask5FixtureFails(
  {
    focusTargetTracker: input.focusTargetTracker
      .split("\n")
      .map((line) => `// ${line}`)
      .join("\n"),
  },
  "target-tracker-lifecycle",
  "Target tracker tokens in comments must not satisfy the Vision tracker check.",
);

for (const [needle, replacement, message] of [
  ["let minimumIoU = 0.05", "let minimumIoU = 0.04", "Target reacquisition must retain the exact IoU threshold."],
  ["let maximumNormalizedCenterDistance = 0.18", "let maximumNormalizedCenterDistance = 0.20", "Target reacquisition must retain the exact center-distance threshold."],
  ["let minimumTotalScore = 0.45", "let minimumTotalScore = 0.40", "Target reacquisition must retain the exact total-score threshold."],
  ["let ambiguityMargin = 0.08", "let ambiguityMargin = 0.05", "Target reacquisition must retain the exact ambiguity margin."],
]) {
  assertTask5FixtureFails(
    { focusTargetTracker: replaceRequired(input.focusTargetTracker, needle, replacement) },
    "target-continuity-gates",
    message,
  );
}

assertTask5FixtureFails(
  { focusTargetTracker: `${input.focusTargetTracker}\nlet silentFallback = bodies.max { $0.confidence < $1.confidence }\n` },
  "target-continuity-gates",
  "An unconditional largest or nearest body fallback must fail the target gate check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "bbox: lastStableBBox",
      "bbox: predictedBBox",
    ),
  },
  "lost-target-classification",
  "A lost target sample must copy lastStableBBox exactly.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: `${input.focusTargetTracker}\nfunc forbiddenPerSampleReset() {\n  trackingRequest = Self.makeTrackingRequest(bbox: lastStableBBox)\n}\n`,
  },
  "target-tracker-lifecycle",
  "Each direction must keep one Vision sequence handler and tracking request for its lifetime.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "trackingRequest.inputObservation = prediction.observation",
      "trackingRequest.inputObservation = VNDetectedObjectObservation(\n        boundingBox: Self.visionRectangle(from: lastStableBBox)\n      )",
    ),
  },
  "target-tracker-lifecycle",
  "Normal Vision sequence continuation must feed the returned observation back into the request.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "targetWasLost = true\n    return FocusTargetTrackingResult(",
      "targetWasLost = true\n    restartTrackingForReacquisition(from: lastStableBBox)\n    return FocusTargetTrackingResult(",
    ),
  },
  "target-tracker-lifecycle",
  "A normal lost path must not synthetically re-anchor the Vision request.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "    return FocusTargetTrackingResult(\n      sample: FocusTargetSample(\n        timeMs: timeMs,\n        bbox: best.observation.bbox,\n        confidence: best.observation.confidence,\n        state: .tracked",
      "    restartTrackingForReacquisition(from: lastStableBBox)\n    return FocusTargetTrackingResult(\n      sample: FocusTargetSample(\n        timeMs: timeMs,\n        bbox: best.observation.bbox,\n        confidence: best.observation.confidence,\n        state: .tracked",
    ),
  },
  "target-tracker-lifecycle",
  "A normal tracked path must not synthetically re-anchor the Vision request.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "let safePredictedBBox = predictionIsContinuous ? prediction?.bbox : nil",
      "let safePredictedBBox = predictionIsContinuous ? prediction?.bbox : nil\n    guard predictionIsContinuous else {\n      return lostResult(timeMs: timeMs, reason: .identityUncertain)\n    }",
    ),
  },
  "target-continuity-gates",
  "A discontinuous Vision prediction must not bypass fresh-body continuity classification.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "let best = plausibleCandidates[0]",
      "guard plausibleCandidates.count == 1 else { return lostResult(timeMs: timeMs, reason: .identityUncertain) }\n    let best = plausibleCandidates[0]",
    ),
  },
  "target-continuity-gates",
  "Re-inserting a count==1 early return before best must fail the continuity-gates check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "plausibleCandidates.dropFirst().first?.totalScore ?? 0.0",
      "0.0",
    ),
  },
  "target-continuity-gates",
  "Hardcoding secondBestScore to zero must fail the continuity-gates check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "plausibleCandidates.dropFirst().first?.totalScore ?? 0.0",
      "plausibleCandidates[0].totalScore",
    ),
  },
  "target-continuity-gates",
  "Reading the first candidate instead of the second must fail the continuity-gates check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "best.totalScore - secondBestScore >= ambiguityMargin",
      "secondBestScore - best.totalScore >= ambiguityMargin",
    ),
  },
  "target-continuity-gates",
  "Reversing the score subtraction must fail the continuity-gates check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "best.totalScore - secondBestScore >= ambiguityMargin",
      "best.totalScore >= minimumTotalScore",
    ),
  },
  "target-continuity-gates",
  "Removing the ambiguity margin gate must not satisfy the continuity-gates check.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      "let requiresReacquisition = targetWasLost || !predictionIsContinuous",
      "let requiresReacquisition = targetWasLost",
    ),
  },
  "target-continuity-gates",
  "A single safe body after an unsafe or absent prediction must be mandatory-review reacquisition.",
);

assertTask5FixtureFails(
  {
    focusTargetTracker: replaceRequired(
      input.focusTargetTracker,
      ".filter { isContinuous($0.observation.bbox, with: lastStableBBox) }",
      ".filter { _ in true }",
    ),
  },
  "target-continuity-gates",
  "Every accepted body candidate must remain continuous with lastStableBBox.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "var backwardTracker = FocusTargetTracker(initialBBox: initialBody.bbox)",
      "var backwardTracker = forwardTracker",
    ),
  },
  "direction-reset",
  "Backward traversal must reset from the selected target instead of reusing forward tracker state.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "let horizontalExpansion = 0.30",
      "let horizontalExpansion = 0.10",
    ),
  },
  "privacy-mask-coverage",
  "Privacy masks must keep 30 percent horizontal expansion.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "let targetIdentityIsStable = targetSample.state == .new || targetSample.state == .tracked",
      "let targetIdentityIsStable = targetSample.state != .lost",
    ),
  },
  "privacy-association",
  "A reacquired identity must stay masked until its mandatory review is corrected.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "guard let track = activeTracks[trackId] else { continue }",
      "guard let track = activeTracks.removeValue(forKey: trackId) else { continue }",
    ),
  },
  "privacy-track-continuity",
  "A missing non-target face track must remain active and emit a held mask on every missing sample.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "let emittedBBox = clampedUnion(smoothedBBox, expandedBBox)",
      "let emittedBBox = smoothedBBox",
    ),
  },
  "privacy-mask-coverage",
  "A smoothed mask must still cover the complete current expanded face box.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "let faceTrackAmbiguityMargin = 0.08",
      "let faceTrackAmbiguityMargin = 0.0",
    ),
  },
  "privacy-track-continuity",
  "Face track reuse must retain an ambiguity margin.",
);

assertTask5FixtureFails(
  {
    focusReviewBuilder: replaceRequired(
      input.focusReviewBuilder,
      "mandatory: currentInterval.mandatory || interval.mandatory",
      "mandatory: currentInterval.mandatory && interval.mandatory",
    ),
  },
  "mandatory-review-builder",
  "Merged native reviews must preserve mandatory through OR.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "let correctedBody = containingBodies[0]",
      "let correctedBody = containingBodies.max { $0.confidence < $1.confidence }!",
    ),
  },
  "correction-selection",
  "Correction must reject multiple tapped bodies instead of selecting maximum confidence.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "let identityClosure = identityReviewClosure(",
      "let identityClosure = manifest.reviewIntervals.first(",
    ),
  },
  "correction-window",
  "Correction replay must use the overlapping identity interval closure, not the first interval.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceAllRequired(
      input.focusAnalyzer,
      "$0.state == .tracked",
      "$0.state != .lost",
    ),
  },
  "correction-window",
  "Reacquired samples must not count as stable correction boundaries.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "appendCorrectionReviewsPreservingOutside(\n        existing: manifest.reviewIntervals,\n        generated: reviewBuilder.intervals()\n      )",
      "reviewBuilder.merge(\n        manifest.reviewIntervals + reviewBuilder.intervals()\n      )",
    ),
  },
  "correction-window",
  "Correction must not globally merge and rewrite unrelated outside review intervals.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "let boundaryReconciliation = privacyTracker.reconcileRightBoundary(",
      "let boundaryReconciliation = FocusFaceBoundaryReconciliation(",
    ),
  },
  "correction-face-boundary",
  "Correction must reconcile face track continuity at the right replay boundary.",
);

assertTask5FixtureFails(
  {
    focusFacePrivacyTracker: replaceRequired(
      input.focusFacePrivacyTracker,
      "guard !seededTrackIds.contains(track.id) || track.id == sample.trackId else { return nil }",
      "guard true else { return nil }",
    ),
  },
  "correction-face-boundary",
  "A track ID inherited from the left boundary must not be silently renamed at the right boundary.",
);

assertTask5FixtureFails(
  {
    focusAnalyzer: replaceRequired(
      input.focusAnalyzer,
      "jobRegistry.withJobIOLock(jobId: correction.jobId)",
      "jobRegistry.withoutJobIOLock(jobId: correction.jobId)",
    ),
  },
  "local-correction-coordination",
  "Correction manifest I/O must share the same-job lock.",
);

assertTask5FixtureFails(
  {
    swiftModule: replaceRequired(
      input.swiftModule,
      'AsyncFunction("applyTargetCorrection")',
      'AsyncFunction("wrongCorrection")',
    ),
  },
  "local-correction-coordination",
  "The native module must expose applyTargetCorrection.",
);

for (const [needle, replacement, message] of [
  ['AsyncFunction("analyzeVideo")', 'AsyncFunction("wrongAnalyze")', "The Expo bridge must expose analyzeVideo."],
  ['AsyncFunction("cancelJob")', 'AsyncFunction("wrongCancel")', "The Expo bridge must expose cancelJob."],
  ['Events("onProgress")', 'Events("wrongProgress")', "The Expo bridge must declare onProgress."],
  ['sendEvent("onProgress"', 'sendEvent("wrongProgress"', "The analyzer must emit onProgress through the module bridge."],
]) {
  assertTask4FixtureFails(
    { swiftModule: replaceRequired(input.swiftModule, needle, replacement) },
    "analysis-bridge",
    message,
  );
}

const task4SwiftSources = {
  focusModels: input.focusModels,
  focusVisionDetector: input.focusVisionDetector,
  focusManifestStore: input.focusManifestStore,
  focusJobRegistry: input.focusJobRegistry,
  focusAnalyzer: input.focusAnalyzer,
  swiftModule: input.swiftModule,
};

for (const checkId of [
  "focus-models",
  "vision-detector",
  "analysis-generator",
  "analysis-selection",
  "manifest-checkpoint",
  "cancellation",
  "analysis-bridge",
]) {
  const commentedSources = Object.fromEntries(
    Object.entries(task4SwiftSources).map(([key, source]) => [
      key,
      source.split("\n").map((line) => `// ${line}`).join("\n"),
    ]),
  );
  assertTask4FixtureFails(
    commentedSources,
    checkId,
    `Swift tokens in comments must not satisfy ${checkId}.`,
  );
}

for (const forbiddenToken of [
  "VNDetectHumanBodyPose3DRequest",
  "Vision 3D",
  "MediaPipe",
  "cloud",
  "Python",
  "Docker",
  "face recognition",
  "Formation",
  "ChoreoPose",
  ".dance",
]) {
  assertTask4FixtureFails(
    { focusAnalyzer: `${input.focusAnalyzer}\nlet forbidden = ${JSON.stringify(forbiddenToken)}\n` },
    "scope-boundary",
    `Task 4 Swift must not include ${forbiddenToken}.`,
  );
}

for (const [needle, replacement, message] of [
  ["durationValue.isFinite", "true", "Duration must be finite before Int conversion."],
  ["timestampValue.isFinite", "true", "Target timestamp must be finite before Int conversion."],
  ["durationValue > 0.0", "true", "Duration must be positive before Int conversion."],
  ["durationValue <= 600_000.0", "true", "Huge duration values must be rejected by the business bound before Int conversion."],
  ["timestampValue >= 0.0", "true", "Negative target timestamps must be rejected before Int conversion."],
  ["timestampValue <= 600_000.0", "true", "Huge target timestamps must be rejected by the business bound before Int conversion."],
]) {
  assertTask4FixtureFails(
    { focusModels: replaceRequired(input.focusModels, needle, replacement) },
    "request-number-safety",
    message,
  );
}

assertTask4FixtureFails(
  {
    focusModels: replaceRequired(
      input.focusModels,
      "durationValue > 0.0",
      "(Double(Int.min)...Double(Int.max)).contains(durationValue)",
    ),
  },
  "request-number-safety",
  "Unsafe Double(Int.max) conversion guards must fail the number-safety check.",
);

for (const [needle, replacement, message] of [
  ["let durationSeconds = CMTimeGetSeconds(asset.duration)", "let durationSeconds = Double(requestedRequest.durationMs) / 1_000.0", "Actual AVURLAsset duration must be read."],
  ["durationSeconds.isFinite", "true", "Nonfinite actual media duration must be rejected."],
  ["durationSeconds > 0.0", "true", "Zero actual media duration must be rejected."],
  ["durationSeconds <= 600.0", "true", "Actual media duration above 600 seconds must be rejected."],
  ["rounded(.toNearestOrAwayFromZero)", "rounded()", "Actual duration conversion must be deterministic."],
  ["durationMilliseconds <= 600_000.0", "true", "Actual duration milliseconds must remain business-domain bounded before Int conversion."],
  ["requestedRequest.targetTimestampMs < actualDurationMs", "true", "Target timestamp must be strictly inside actual media duration."],
  ["let request = requestedRequest.withActualDurationMs(actualDurationMs)", "let request = requestedRequest", "Actual duration must become the canonical analysis duration."],
  ["let lastSampleTimeMs = max(0, actualDurationMs - 1)", "let lastSampleTimeMs = actualDurationMs", "The last scheduled frame must be inside the end-exclusive timeline."],
  ["through: lastSampleTimeMs", "through: request.durationMs", "Forward sampling must stop at the final in-range millisecond."],
  ["processedFrames: totalFrames", "processedFrames: max(0, totalFrames - 1)", "Final progress must report complete processed-frame coverage."],
]) {
  assertTask4FixtureFails(
    { focusAnalyzer: replaceRequired(input.focusAnalyzer, needle, replacement) },
    "actual-media-duration",
    message,
  );
}

for (const [key, needle, replacement, message] of [
  ["focusJobRegistry", "private var activeJobIds = Set<String>()", "private var activeJobIds = [String]()", "Active jobs must be lock-protected as a set."],
  ["focusJobRegistry", "FocusAnalyzerError.jobAlreadyRunning", "FocusAnalyzerError.invalidRequest", "A duplicate begin must fail with job_already_running."],
  ["focusJobRegistry", "guard !activeJobIds.contains(jobId) else", "if !activeJobIds.contains(jobId)", "A duplicate begin must not consume the active operation's cancellation marker."],
  ["focusJobRegistry", "guard cancelledJobIds.remove(jobId) == nil else", "if cancelledJobIds.remove(jobId) == nil", "A cancellation that arrives before native begin must prevent the operation from starting."],
  ["focusAnalyzer", "defer { jobRegistry.finish(jobId: requestedRequest.jobId) }", "jobRegistry.finish(jobId: requestedRequest.jobId)", "Active state must be released with defer on every analysis exit."],
  ["focusJobRegistry", "func withJobIOLock<T>", "func withoutJobIOLock<T>", "The registry must provide a per-job I/O critical section."],
  ["focusAnalyzer", "jobRegistry.withJobIOLock(jobId: jobId)", "operation()", "Checkpoint writes must use the per-job I/O lock."],
  ["swiftModule", "jobRegistry.withJobIOLock(jobId: jobId)", "operation()", "Cancel cleanup must share the per-job I/O lock."],
  ["focusAnalyzer", "try checkCancellationBeforeCheckpoint(jobId: jobId)", "try checkCancellationBeforeDecode(jobId: jobId)", "Cancellation must be rechecked inside the write critical section."],
  ["focusManifestStore", 'let transientNames = [\n      "analysis.next.json",', 'let transientNames = [\n      "analysis.next.json",\n      "analysis.json",', "Cancel must preserve analysis.json."],
  ["focusManifestStore", "let transientNames = [", "let sourceUri = jobId\n    let transientNames = [", "Cancel cleanup must not reference or delete the source URI."],
]) {
  assertTask4FixtureFails(
    { [key]: replaceRequired(input[key], needle, replacement) },
    "single-flight-io",
    message,
  );
}
