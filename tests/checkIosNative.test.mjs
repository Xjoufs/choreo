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
    },
    dependencies: {
      "choreo-pose": "file:modules/choreo-pose",
      ...(options.omitExpoConstants ? {} : { "expo-constants": "~18.0.13" }),
    },
    devDependencies: {
      ...(options.omitBabelPreset ? {} : { "babel-preset-expo": "~54.0.12" }),
    },
  });
  await writeJson(join(root, "package-lock.json"), {
    packages: {
      "": {
        dependencies: {
          "choreo-pose": "file:modules/choreo-pose",
          ...(options.omitExpoConstants ? {} : { "expo-constants": "~18.0.13" }),
        },
        devDependencies: {
          ...(options.omitBabelPreset ? {} : { "babel-preset-expo": "~54.0.12" }),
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
    build: {
      development: {
        distribution: "internal",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "vision-2d",
        },
        ios: {
          simulator: false,
        },
      },
      preview: {
        distribution: "internal",
        developmentClient: options.previewDevelopmentClient,
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.previewEngine ?? "vision-2d",
        },
        ios: {
          simulator: false,
        },
      },
      "development-mediapipe": {
        extends: "development",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "mediapipe",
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
    "Name(\"ChoreoPose\")\nAsyncFunction(\"analyzeVideo\")\nrequest[\"engine\"]\ncase .vision2D\ncase .mediaPipe\nInt(ceil(durationSeconds / frameStep))\ncgImage = try generator.copyCGImage\ncatch {\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/NativePoseModels.swift"),
    "\"trackId\" \"trackingState\" \"identityConfidence\" \"x1\" \"y2\" \"score\" \"needsReview\"\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/NativePoseIdentityTracker.swift"),
    "VNTrackObjectRequest VNSequenceRequestHandler maximumWeightAssignment ambiguityMargin reason: \"reacquired\" reason: \"lost\"\n",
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
    "PoseLandmarker options.baseOptions.modelAssetPath\n",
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
  ready.checks.some((check) => check.id === "preview-runtime-dependencies" && check.ok),
  true,
  "preview must declare its Expo runtime dependencies at the project root",
);

const missingExpoConstantsRoot = await createProject({ omitExpoConstants: true });
const missingExpoConstants = await createIosNativeReadinessReport(missingExpoConstantsRoot);
assert.equal(
  missingExpoConstants.checks.some((check) => check.id === "preview-runtime-dependencies" && !check.ok),
  true,
  "preview readiness must reject a missing expo-constants declaration",
);

const missingBabelPresetRoot = await createProject({ omitBabelPreset: true });
const missingBabelPreset = await createIosNativeReadinessReport(missingBabelPresetRoot);
assert.equal(
  missingBabelPreset.checks.some((check) => check.id === "preview-runtime-dependencies" && !check.ok),
  true,
  "preview readiness must reject a missing babel-preset-expo declaration",
);

const devClientPreviewRoot = await createProject({ previewDevelopmentClient: true });
const devClientPreview = await createIosNativeReadinessReport(devClientPreviewRoot);
assert.equal(
  devClientPreview.checks.some((check) => check.id === "eas-preview-profile" && !check.ok),
  true,
  "preview must reject developmentClient true",
);

const wrongPreviewEngineRoot = await createProject({ previewEngine: "mediapipe" });
const wrongPreviewEngine = await createIosNativeReadinessReport(wrongPreviewEngineRoot);
assert.equal(
  wrongPreviewEngine.checks.some((check) => check.id === "eas-preview-vision" && !check.ok),
  true,
  "preview must reject a non-Vision engine",
);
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
