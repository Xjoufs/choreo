import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const repoFile = (path) => readFileSync(join(REPO_ROOT, path), "utf8");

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
      ...(options.omitModelGate ? {} : { "eas-build-pre-install": "node scripts/check-coreml-model.mjs" }),
    },
    dependencies: {
      "choreo-pose": "file:modules/choreo-pose",
      ...(options.omitPackageExpoConstants ? {} : { "expo-constants": "~58.0.16" }),
    },
    devDependencies: {
      ...(options.omitPackageBabelPreset ? {} : { "babel-preset-expo": "~58.0.26" }),
    },
  });
  await writeJson(join(root, "package-lock.json"), {
    packages: {
      "": {
        dependencies: {
          "choreo-pose": "file:modules/choreo-pose",
          ...(options.omitLockExpoConstants ? {} : { "expo-constants": "~58.0.16" }),
        },
        devDependencies: {
          ...(options.omitLockBabelPreset ? {} : { "babel-preset-expo": "~58.0.26" }),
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
      orientation: "portrait",
      ios: {
        supportsTablet: options.iphoneOnly ? false : true,
        requireFullScreen: false,
        bundleIdentifier: "com.choreostage.app",
        infoPlist: {
          ITSAppUsesNonExemptEncryption: false,
        },
      },
      plugins: options.omitIntegrityPlugin ? [] : ["./plugins/withIntegritySnapshot"],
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
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.previewEngine ?? "coreml",
        },
        ios: {
          simulator: options.previewSimulator ?? false,
        },
      },
      ...(options.extraProfiles ?? {}),
      "development-coreml": {
        extends: "development",
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "coreml",
        },
      },
      production: {
        autoIncrement: options.productionAutoIncrement ?? true,
        env: {
          EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.productionEngine ?? "coreml",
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
${options.legacyAnalysis ?? "// 2026-11：旧的 AsyncFunction(\"analyzeVideo\") 已删除。"}
request["engine"]
case .vision2D
case .coreml
${options.extraEngineCase ?? ""}
AsyncFunction("checkRuntimeIntegrity")
${options.detectionExport ?? 'AsyncFunction("detectVideo")\nAsyncFunction("extractVideoFrame")\nFunction("getDetectionProgress")\nFunction("cancelDetection")'}
`,
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/NativePoseModels.swift"),
    "\"x1\" \"y2\" \"score\"\ncase vision2D = \"vision-2d\"\ncase coreml = \"coreml\"\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/CoreMLPoseDetector.swift"),
    `mlmodelc pose-960 MLModel(contentsOf:)\n${options.coremlFlip ? "context.scaleBy(x: 1, y: -1)\n" : ""}`,
    "utf8",
  );
  if (!options.omitDetectionExporter) {
    await writeFile(
      join(root, "modules/choreo-pose/ios/VideoDetectionExporter.swift"),
      options.detectionExporter ??
        "static let detectionFps = 10.0\nstatic let minimumScore = 0.3\nstatic let descriptorMinimumScore = 0.5\n",
      "utf8",
    );
  }
  await writeFile(
    join(root, "modules/choreo-pose/ios/VisionPoseDetector.swift"),
    options.legacyVisionJointName
      ? "VNDetectHumanBodyPoseRequest\nname: name.rawValue\n"
      : "VNDetectHumanBodyPoseRequest\nname: name.rawValue.rawValue\n",
    "utf8",
  );
  await writeFile(
    join(root, "modules/choreo-pose/ios/ChoreoPose.podspec"),
    `s.static_framework = true\ns.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }\ns.source_files = '**/*.{h,m,mm,swift}'\ns.resource_bundles = { 'ChoreoPose' => ['Resources/*'] }\ns.dependency 'ExpoModulesCore'\n${options.podspecExtra ?? ""}`,
    "utf8",
  );
  await writeFile(join(root, "modules/choreo-pose/src/index.ts"), "requireNativeModule(\"ChoreoPose\")\n", "utf8");
  await writeFile(join(root, "src/native/ChoreoPose.ts"), "requireNativeModule?.(\"ChoreoPose\")\n", "utf8");

  await mkdir(join(root, "scripts"), { recursive: true });
  await mkdir(join(root, "plugins"), { recursive: true });
  const integritySource = repoFile("modules/choreo-pose/ios/RuntimeIntegrity.swift");
  await writeFile(
    join(root, "modules/choreo-pose/ios/RuntimeIntegrity.swift"),
    options.mutateIntegrity ? options.mutateIntegrity(integritySource) : integritySource,
    "utf8",
  );
  await writeFile(join(root, "scripts/generate-prologue-snapshot.mjs"), repoFile("scripts/generate-prologue-snapshot.mjs"), "utf8");
  await writeFile(join(root, "plugins/withIntegritySnapshot.js"), repoFile("plugins/withIntegritySnapshot.js"), "utf8");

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
  ready.checks.some((check) => check.id === "ipad-multitasking" && check.ok),
  true,
  "readiness must enforce the iPhone + iPad (multitasking) device targets",
);
const iphoneOnly = await createIosNativeReadinessReport(await createProject({ iphoneOnly: true }));
assert.equal(
  iphoneOnly.checks.find((check) => check.id === "ipad-multitasking")?.ok,
  false,
  "an iPhone-only app.json no longer passes now that iPad is a target",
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
  ready.checks.some((check) => check.id === "eas-engine-values" && check.ok),
  true,
  "every EAS engine selection must be coreml or vision-2d",
);
const staleProfile = await createIosNativeReadinessReport(await createProject({
  extraProfiles: { "development-mediapipe": { extends: "development", env: { EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: "mediapipe" } } },
}));
assert.equal(
  staleProfile.checks.find((check) => check.id === "eas-engine-values")?.ok,
  false,
  "a profile that still selects mediapipe must fail readiness",
);
for (const engineCase of [
  { options: { extraEngineCase: "case .mediaPipe" }, name: "a module that still dispatches MediaPipe", id: "pose-engines" },
  { options: { podspecExtra: "s.dependency 'MediaPipeTasksVision', '0.10.14'\n" }, name: "a podspec that still pulls in MediaPipe", id: "podspec" },
]) {
  const report = await createIosNativeReadinessReport(await createProject(engineCase.options));
  assert.equal(
    report.checks.find((check) => check.id === engineCase.id)?.ok,
    false,
    `readiness must reject ${engineCase.name}`,
  );
}
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-profile" && check.ok),
  true,
  "preview must be an internal standalone physical-iPhone build",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-coreml" && check.ok),
  true,
  "preview must embed the Vision engine explicitly",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-production-coreml" && check.ok),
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

const wrongPreviewEngineRoot = await createProject({ previewEngine: "vision-2d" });
const wrongPreviewEngine = await createIosNativeReadinessReport(wrongPreviewEngineRoot);
assert.equal(
  wrongPreviewEngine.checks.some((check) => check.id === "eas-preview-coreml" && !check.ok),
  true,
  "preview must reject a non-Core ML engine",
);

const wrongProductionEngineRoot = await createProject({ productionEngine: "vision-2d" });
const wrongProductionEngine = await createIosNativeReadinessReport(wrongProductionEngineRoot);
assert.equal(
  wrongProductionEngine.checks.some(
    (check) => check.id === "eas-production-coreml" && !check.ok,
  ),
  true,
  "TestFlight production must reject a non-Core ML engine",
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
  ready.checks.some((check) => check.id === "swift-module" && check.ok),
  true,
  "readiness accepts a module that only mentions the retired analyzeVideo in a comment",
);
const legacyAnalysis = await createIosNativeReadinessReport(await createProject({ legacyAnalysis: 'AsyncFunction("analyzeVideo")' }));
assert.equal(
  legacyAnalysis.checks.some((check) => check.id === "swift-module" && !check.ok),
  true,
  "readiness must reject bringing back the retired analyzeVideo path",
);

assert.equal(
  ready.checks.some((check) => check.id === "detection-export" && check.ok),
  true,
  "readiness must see the 10 Hz detection export used by the offline identity stage",
);

for (const exportCase of [
  { options: { detectionExport: 'AsyncFunction("extractVideoFrame")' }, name: "a module without detectVideo" },
  { options: { detectionExport: 'AsyncFunction("detectVideo")' }, name: "a module without extractVideoFrame" },
  { options: { omitDetectionExporter: true }, name: "a missing VideoDetectionExporter.swift" },
  { options: { detectionExporter: "static let detectionFps = 1.0\nstatic let minimumScore = 0.3\nstatic let descriptorMinimumScore = 0.5\n" }, name: "detection below the research 10 Hz" },
  { options: { detectionExporter: "static let detectionFps = 10.0\nstatic let minimumScore = 0.5\nstatic let descriptorMinimumScore = 0.5\n" }, name: "a detection floor above the frozen design's 0.3" },
  { options: { detectionExporter: "// static let detectionFps = 10.0\n// static let minimumScore = 0.3\n// static let descriptorMinimumScore = 0.5\n" }, name: "parameters that only appear in comments" },
]) {
  const root = await createProject(exportCase.options);
  const report = await createIosNativeReadinessReport(root);
  assert.equal(
    report.checks.some((check) => check.id === "detection-export" && !check.ok),
    true,
    `readiness must reject ${exportCase.name}`,
  );
}

const coremlFlipRoot = await createProject({ coremlFlip: true });
const coremlFlip = await createIosNativeReadinessReport(coremlFlipRoot);
assert.equal(coremlFlip.ok, false, "a vertically flipped Core ML letterbox context should fail readiness");
assert.equal(
  coremlFlip.checks.some((check) => check.id === "coreml-letterbox-orientation" && !check.ok),
  true,
  "readiness must reject drawing the Core ML input upside down",
);

const legacyVisionKeyRoot = await createProject({ legacyVisionJointName: true });
const legacyVisionKey = await createIosNativeReadinessReport(legacyVisionKeyRoot);
assert.equal(legacyVisionKey.ok, false, "legacy Vision joint key conversion should fail readiness");
assert.equal(
  legacyVisionKey.checks.some((check) => check.id === "vision-joint-key" && !check.ok),
  true,
  "readiness must reject passing VNRecognizedPointKey where NativePoseKeypoint expects String",
);

const noModelGate = await createIosNativeReadinessReport(await createProject({ omitModelGate: true }));
assert.equal(noModelGate.ok, false, "a build without the Core ML model gate should fail readiness");
assert.equal(
  noModelGate.checks.some((check) => !check.ok && check.id === "pose-model" && check.fix.includes("check-coreml-model.mjs")),
  true,
  "the model gate failure should name the pre-install script",
);

const exitRoot = await createProject({
  mutateIntegrity: (source) => source.replace("let level: RiskLevel", "exit(0); let level: RiskLevel"),
});
const exitReport = await createIosNativeReadinessReport(exitRoot);
assert.equal(
  exitReport.checks.some((check) => check.id === "integrity-no-exit" && !check.ok),
  true,
  "integrity checks must not terminate the process",
);

const lowThresholdRoot = await createProject({
  mutateIntegrity: (source) => source.replace("signals.count >= 2", "signals.count >= 1"),
});
const lowThreshold = await createIosNativeReadinessReport(lowThresholdRoot);
assert.equal(
  lowThreshold.checks.some((check) => check.id === "integrity-jailbreak" && !check.ok),
  true,
  "a single jailbreak signal must not be enough",
);

const noPluginRoot = await createProject({ omitIntegrityPlugin: true });
const noPlugin = await createIosNativeReadinessReport(noPluginRoot);
assert.equal(
  noPlugin.checks.some((check) => check.id === "integrity-prologue" && !check.ok),
  true,
  "the prologue snapshot build phase must be registered in app.json",
);
