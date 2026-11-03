import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";

import { createIosNativeReadinessReport } from "../scripts/check-ios-native.mjs";

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function createProject(options = {}) {
  const root = mkdtempSync(join(tmpdir(), "choreo-ios-check-"));
  await mkdir(join(root, "modules/choreo-pose/ios/Resources"), { recursive: true });
  await mkdir(join(root, "modules/choreo-pose/src"), { recursive: true });
  await mkdir(join(root, "src/native"), { recursive: true });

  await writeJson(join(root, "package.json"), {
    scripts: {
      "check:ios-native": "node scripts/check-ios-native.mjs",
      "eas-build-pre-install": "node scripts/check-coreml-model.mjs",
    },
    dependencies: {
      "choreo-pose": "file:modules/choreo-pose",
      ...(options.omitPackageExpoConstants ? {} : { "expo-constants": "~18.0.13" }),
    },
    devDependencies: {
      ...(options.omitPackageBabelPreset ? {} : { "babel-preset-expo": "~54.0.12" }),
    },
  });
  await writeJson(join(root, "package-lock.json"), {
    packages: {
      "": {
        dependencies: {
          "choreo-pose": "file:modules/choreo-pose",
          ...(options.omitLockExpoConstants ? {} : { "expo-constants": "~18.0.13" }),
        },
        devDependencies: {
          ...(options.omitLockBabelPreset ? {} : { "babel-preset-expo": "~54.0.12" }),
        },
      },
      "modules/choreo-pose": {
        version: "0.1.0",
      },
      "node_modules/choreo-pose": {
        resolved: "modules/choreo-pose",
        link: true,
      },
    },
  });
  await writeJson(join(root, "app.json"), {
    expo: {
      platforms: ["ios", "web"],
      ios: {
        supportsTablet: false,
        bundleIdentifier: "com.choreostage.app",
        infoPlist: {
          ITSAppUsesNonExemptEncryption: false,
        },
      },
      extra: {
        eas: {
          projectId: "00000000-0000-4000-8000-000000000000",
        },
      },
    },
  });
  await writeJson(join(root, "eas.json"), {
    cli: {
      appVersionSource: options.appVersionSource ?? "remote",
    },
    build: {
      development: {
        developmentClient: Object.hasOwn(options, "developmentClient") ? options.developmentClient : true,
        distribution: "internal",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "vision-2d",
        },
        ios: {
          simulator: false,
        },
      },
      preview: {
        distribution: options.previewDistribution ?? "internal",
        developmentClient: options.previewDevelopmentClient,
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.previewEngine ?? "vision-2d",
        },
        ios: {
          simulator: options.previewSimulator ?? false,
        },
      },
      "development-mediapipe": {
        extends: "development",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "mediapipe",
        },
      },
      "development-yolo": {
        extends: "development",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "yolo",
        },
      },
      production: {
        autoIncrement: options.productionAutoIncrement ?? true,
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.productionEngine ?? "vision-2d",
        },
      },
    },
  });

  await writeFile(
    join(root, "modules/choreo-pose/expo-module.config.json"),
    JSON.stringify({ platforms: ["ios"], ios: { modules: ["ChoreoPoseModule"] } }),
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/ChoreoPoseModule.swift"),
    `Name("ChoreoPose")
AsyncFunction("analyzeVideo")
request["engine"]
case .vision2D
case .mediaPipe
${options.frameSampling ?? "Int(ceil(durationSeconds / frameStep))\ncgImage = try generator.copyCGImage\ncatch {"}
${options.candidateFloor ?? "let detectionCandidates = rawCandidates.filter { $0.confidence >= detector.trackingMinimumConfidence }\nlet detectionCandidates = rawCandidates.filter { $0.confidence >= detector.trackingMinimumConfidence }"}
${options.observationCap ?? "let observations = targetPoints == nil ? Array(detectionCandidates.sorted { $0.confidence > $1.confidence }.prefix(min(expectedPeople + 1, 8))) : detectionCandidates"}
`,
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/NativePoseModels.swift"),
    "\"trackId\" \"trackingState\" \"identityConfidence\" \"x1\" \"y2\" \"score\" \"needsReview\"\ncase yolo = \"yolo\"\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/YoloPoseDetector.swift"),
    `mlmodelc yolo26s-pose-960 MLModel(contentsOf:)\n${options.yoloFloor ?? "static let trackingConfidenceFloor = 0.1"}\n${options.yoloFlip ? "context.scaleBy(x: 1, y: -1)\n" : ""}`,
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/NativePoseIdentityTracker.swift"),
    "VNTrackObjectRequest VNSequenceRequestHandler reason: \"reacquired\" reason: \"lost\"\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/VisionPoseDetector.swift"),
    options.legacyVisionJointName
      ? "VNDetectHumanBodyPoseRequest\nname: name.rawValue\n"
      : "VNDetectHumanBodyPoseRequest\nname: name.rawValue.rawValue\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/MediaPipePoseDetector.swift"),
    `PoseLandmarker options.baseOptions.modelAssetPath\n${options.numPoses ?? "options.numPoses = selectsTargets ? 8 : max(1, min(expectedPeople + 1, 8))"}\n`,
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/ChoreoPose.podspec"),
    "s.static_framework = true\ns.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }\ns.source_files = '**/*.{h,m,mm,swift}'\ns.resource_bundles = { 'ChoreoPose' => ['Resources/*'] }\ns.dependency 'ExpoModulesCore'\ns.dependency 'MediaPipeTasksVision', '0.10.14'\n",
    "utf8",
  );
  await writeFile(join(root, "modules/choreo-pose/src/index.ts"), "requireNativeModule(\"ChoreoPose\")\n", "utf8");
  await writeFile(join(root, "src/native/ChoreoPose.ts"), "requireNativeModule?.(\"ChoreoPose\")\n", "utf8");

  if (!options.missingModel) {
    await writeFile(
      join(root, "modules/choreo-pose/ios/Resources/pose_landmarker_lite.task"),
      "model",
      "utf8",
    );
  }

  return root;
}

const readyRoot = await createProject();
const ready = await createIosNativeReadinessReport(readyRoot);
assert.equal(ready.ok, true, "complete fixture should be ready");
assert.equal(
  ready.checks.every((check) => check.ok),
  true,
  "complete fixture should pass every readiness check",
);
assert.equal(
  ready.checks.some((check) => check.id === "iphone-only" && check.ok),
  true,
  "readiness must enforce the iPhone-only device target",
);
assert.equal(
  ready.checks.some((check) => check.id === "product-platforms" && check.ok),
  true,
  "readiness must exclude Android while retaining the Web layout preview",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-vision-engine" && check.ok),
  true,
  "the default device build must select Vision explicitly",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-mediapipe-engine" && check.ok),
  true,
  "the paired MediaPipe device build must select MediaPipe explicitly",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-profile" && check.ok),
  true,
  "preview must be an internal standalone physical-iPhone build",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-vision" && check.ok),
  true,
  "preview must embed the Vision engine explicitly",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-production-vision" && check.ok),
  true,
  "TestFlight production must embed the Vision engine explicitly",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-production-versioning" && check.ok),
  true,
  "TestFlight production must auto-increment the remote iOS build number",
);
assert.equal(
  ready.checks.some((check) => check.id === "preview-runtime-dependencies" && check.ok),
  true,
  "preview must declare its Expo runtime dependencies at the project root",
);

for (const dependencyCase of [
  { options: { omitPackageExpoConstants: true }, name: "package.json expo-constants" },
  { options: { omitLockExpoConstants: true }, name: "package-lock.json expo-constants" },
  { options: { omitPackageBabelPreset: true }, name: "package.json babel-preset-expo" },
  { options: { omitLockBabelPreset: true }, name: "package-lock.json babel-preset-expo" },
]) {
  const root = await createProject(dependencyCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "preview-runtime-dependencies" && !check.ok),
    true,
    `preview readiness must reject a missing ${dependencyCase.name} declaration`,
  );
}

for (const developmentClientCase of [
  { options: { developmentClient: false }, name: "developmentClient false" },
  { options: { developmentClient: undefined }, name: "developmentClient missing" },
]) {
  const root = await createProject(developmentClientCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "eas-profile" && !check.ok),
    true,
    `development profile must reject ${developmentClientCase.name}`,
  );
}

const devClientPreviewRoot = await createProject({ previewDevelopmentClient: true });
const devClientPreview = await createIosNativeReadinessReport(devClientPreviewRoot);
assert.equal(
  devClientPreview.checks.some((check) => check.id === "eas-preview-profile" && !check.ok),
  true,
  "preview must reject developmentClient true",
);

for (const previewProfileCase of [
  { options: { previewDistribution: "store" }, name: "a non-internal distribution" },
  { options: { previewSimulator: true }, name: "a simulator target" },
]) {
  const root = await createProject(previewProfileCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "eas-preview-profile" && !check.ok),
    true,
    `preview must reject ${previewProfileCase.name}`,
  );
}

const wrongPreviewEngineRoot = await createProject({ previewEngine: "mediapipe" });
const wrongPreviewEngine = await createIosNativeReadinessReport(wrongPreviewEngineRoot);
assert.equal(
  wrongPreviewEngine.checks.some((check) => check.id === "eas-preview-vision" && !check.ok),
  true,
  "preview must reject a non-Vision engine",
);

const wrongProductionEngineRoot = await createProject({ productionEngine: "mediapipe" });
const wrongProductionEngine = await createIosNativeReadinessReport(wrongProductionEngineRoot);
assert.equal(
  wrongProductionEngine.checks.some(
    (check) => check.id === "eas-production-vision" && !check.ok,
  ),
  true,
  "TestFlight production must reject a non-Vision engine",
);

for (const productionVersionCase of [
  { options: { appVersionSource: "local" }, name: "a local app version source" },
  { options: { productionAutoIncrement: false }, name: "disabled build number incrementing" },
]) {
  const root = await createProject(productionVersionCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some(
      (check) => check.id === "eas-production-versioning" && !check.ok,
    ),
    true,
    `TestFlight production must reject ${productionVersionCase.name}`,
  );
}
assert.equal(
  ready.checks.some((check) => check.id === "pod-swift-module" && check.ok),
  true,
  "the local Pod must expose the Swift module imported by ExpoModulesProvider",
);
assert.equal(
  ready.checks.some((check) => check.id === "vision-joint-key" && check.ok),
  true,
  "readiness must verify the Xcode 26 Vision joint key is converted to String",
);
assert.equal(
  ready.checks.some((check) => check.id === "full-video-sampling" && check.ok),
  true,
  "readiness accepts AVAssetImageGenerator full-duration sampling",
);

for (const samplingCase of [
  {
    options: { frameSampling: "let maxFrames = max(Int(ceil(durationSeconds / frameStep)), 1)\nlet reader = try AVAssetReader(asset: asset)\n} catch {" },
    name: "AVAssetReader-based full-duration sampling",
    ok: true,
  },
  {
    options: { frameSampling: "Int(ceil(durationSeconds / frameStep))\ncgImage = try generator.copyCGImage" },
    name: "frame decoding without a catch clause",
    ok: false,
  },
  {
    options: { frameSampling: "min(maxFormations * 4, Int(ceil(durationSeconds / frameStep)))\ncgImage = try generator.copyCGImage\ncatch {" },
    name: "a maxFormations-capped sample count",
    ok: false,
  },
  {
    options: { frameSampling: "// Int(ceil(durationSeconds / frameStep))\nlet maxFrames = 64\ncgImage = try generator.copyCGImage\ncatch {" },
    name: "a fixed sample count with a compliant comment",
    ok: false,
  },
]) {
  const root = await createProject(samplingCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "full-video-sampling" && check.ok),
    samplingCase.ok,
    `readiness must ${samplingCase.ok ? "accept" : "reject"} ${samplingCase.name}`,
  );
}

assert.equal(
  ready.checks.some((check) => check.id === "native-surplus-bound" && check.ok),
  true,
  "readiness must preserve all selected candidates and the sorted legacy bound",
);

for (const surplusCase of [
  {
    options: { observationCap: "let observations = targetPoints == nil ? Array(detectionCandidates.sorted { $0.confidence > $1.confidence }.prefix(min(expectedPeople + 1, 8))) : detectionCandidates.prefix(3)" },
    name: "selected targets truncated before matching",
  },
  {
    options: {
      observationCap: "let acceptedObservations = observations.prefix(min(expectedPeople + 1, 8)).sorted { $0.confidence > $1.confidence }",
    },
    name: "a prefix that occurs before confidence sorting",
  },
  {
    options: {
      numPoses: "// expectedPeople + 1\noptions.numPoses = max(1, min(expectedPeople + 2, 8))",
    },
    name: "an expectedPeople + 2 detector request with a compliant comment",
  },
  {
    options: {
      observationCap: "let acceptedObservations = observations.sorted { $0.confidence < $1.confidence }.prefix(min(expectedPeople + 1, 8))",
    },
    name: "an ascending confidence sort",
  },
  {
    options: {
      observationCap: "// observations.sorted { $0.confidence > $1.confidence }.prefix(min(expectedPeople + 1, 8))\nlet acceptedObservations = observations.prefix(8)",
    },
    name: "an unsorted prefix(8) observation cap with a compliant comment",
  },
]) {
  const root = await createProject(surplusCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "native-surplus-bound" && !check.ok),
    true,
    `readiness must reject ${surplusCase.name}`,
  );
}

const yoloFlipRoot = await createProject({ yoloFlip: true });
const yoloFlip = await createIosNativeReadinessReport(yoloFlipRoot);
assert.equal(yoloFlip.ok, false, "a vertically flipped YOLO letterbox context should fail readiness");
assert.equal(
  yoloFlip.checks.some((check) => check.id === "yolo-letterbox-orientation" && !check.ok),
  true,
  "readiness must reject drawing the YOLO input upside down",
);

const yoloUnfilteredRoot = await createProject({
  candidateFloor: "let detectionCandidates = rawCandidates.filter { $0.confidence >= detector.trackingMinimumConfidence }",
});
const yoloUnfiltered = await createIosNativeReadinessReport(yoloUnfilteredRoot);
assert.equal(
  yoloUnfiltered.checks.some((check) => check.id === "yolo-tracking-floor" && !check.ok),
  true,
  "readiness must reject an analysis path that feeds unfiltered YOLO candidates to the tracker",
);

const yoloNoFloorRoot = await createProject({ yoloFloor: "static let confidenceThreshold = 0.001" });
const yoloNoFloor = await createIosNativeReadinessReport(yoloNoFloorRoot);
assert.equal(
  yoloNoFloor.checks.some((check) => check.id === "yolo-tracking-floor" && !check.ok),
  true,
  "readiness must reject a YOLO detector without the 0.1 tracking floor",
);

const legacyVisionKeyRoot = await createProject({ legacyVisionJointName: true });
const legacyVisionKey = await createIosNativeReadinessReport(legacyVisionKeyRoot);
assert.equal(legacyVisionKey.ok, false, "legacy Vision joint key conversion should fail readiness");
assert.equal(
  legacyVisionKey.checks.some((check) => check.id === "vision-joint-key" && !check.ok),
  true,
  "readiness must reject passing VNRecognizedPointKey where NativePoseKeypoint expects String",
);

const missingModelRoot = await createProject({ missingModel: true });
const missingModel = await createIosNativeReadinessReport(missingModelRoot);
assert.equal(missingModel.ok, false, "missing model should fail readiness");
assert.equal(
  missingModel.checks.some(
    (check) =>
      !check.ok &&
      check.id === "pose-model" &&
      check.fix.includes("modules/choreo-pose/ios/Resources/pose_landmarker_lite.task"),
  ),
  true,
  "missing model failure should include the target model path",
);
