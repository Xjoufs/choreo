import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODEL_PATH = "modules/choreo-pose/ios/Resources/pose_landmarker_lite.task";

function pass(id, label, detail) {
  return { id, label, ok: true, detail };
}

function fail(id, label, detail, fix) {
  return { id, label, ok: false, detail, fix };
}

async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function hasNonEmptyFile(path) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function stripSwiftComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

export async function createIosNativeReadinessReport(rootDir = ROOT) {
  const packageJson = await readJson(join(rootDir, "package.json"));
  const packageLock = await readJson(join(rootDir, "package-lock.json"));
  const appJson = await readJson(join(rootDir, "app.json"));
  const easJson = await readJson(join(rootDir, "eas.json"));
  const moduleConfig = await readJson(join(rootDir, "modules/choreo-pose/expo-module.config.json"));
  const swiftModule = await readText(join(rootDir, "modules/choreo-pose/ios/ChoreoPoseModule.swift"));
  const poseModels = await readText(join(rootDir, "modules/choreo-pose/ios/NativePoseModels.swift"));
  const identityTracker = await readText(join(rootDir, "modules/choreo-pose/ios/NativePoseIdentityTracker.swift"));
  const visionDetector = await readText(join(rootDir, "modules/choreo-pose/ios/VisionPoseDetector.swift"));
  const mediaPipeDetector = await readText(join(rootDir, "modules/choreo-pose/ios/MediaPipePoseDetector.swift"));
  const coremlDetector = await readText(join(rootDir, "modules/choreo-pose/ios/CoreMLPoseDetector.swift"));
  const podspec = await readText(join(rootDir, "modules/choreo-pose/ios/ChoreoPose.podspec"));
  const moduleIndex = await readText(join(rootDir, "modules/choreo-pose/src/index.ts"));
  const jsWrapper = await readText(join(rootDir, "src/native/ChoreoPose.ts"));
  const uncommentedSwiftModule = stripSwiftComments(swiftModule);
  const uncommentedMediaPipeDetector = stripSwiftComments(mediaPipeDetector);

  const checks = [];

  checks.push(
    packageJson?.scripts?.["check:ios-native"] === "node scripts/check-ios-native.mjs"
      ? pass("npm-script", "npm script", "`check:ios-native` is wired to the local readiness checker.")
      : fail(
          "npm-script",
          "npm script",
          "`check:ios-native` is missing or points to another command.",
          'Add `"check:ios-native": "node scripts/check-ios-native.mjs"` to package.json scripts.',
        ),
  );

  checks.push(
    packageJson?.dependencies?.["choreo-pose"] === "file:modules/choreo-pose"
      ? pass("package-dependency", "local package dependency", "`choreo-pose` is linked from modules/choreo-pose.")
      : fail(
          "package-dependency",
          "local package dependency",
          "`choreo-pose` is not listed as a local package dependency.",
          'Add `"choreo-pose": "file:modules/choreo-pose"` to package.json dependencies and run `npm.cmd install`.',
        ),
  );

  const lockPackages = packageLock?.packages ?? {};
  checks.push(
    lockPackages["node_modules/choreo-pose"]?.link === true &&
      lockPackages["modules/choreo-pose"] &&
      lockPackages[""]?.dependencies?.["choreo-pose"] === "file:modules/choreo-pose"
      ? pass("package-lock", "package lock link", "package-lock.json contains the local choreo-pose link.")
      : fail(
          "package-lock",
          "package lock link",
          "package-lock.json does not contain the local choreo-pose link.",
          "Run `npm.cmd install` from the project root.",
        ),
  );

  const previewRuntimeDependenciesReady =
    packageJson?.dependencies?.["expo-constants"] === "~18.0.13" &&
    packageJson?.devDependencies?.["babel-preset-expo"] === "~54.0.12" &&
    packageLock?.packages?.[""]?.dependencies?.["expo-constants"] === "~18.0.13" &&
    packageLock?.packages?.[""]?.devDependencies?.["babel-preset-expo"] === "~54.0.12";
  checks.push(
    previewRuntimeDependenciesReady
      ? pass(
          "preview-runtime-dependencies",
          "preview runtime dependencies",
          "expo-constants and the Expo SDK 54 Babel preset are declared in package.json and package-lock.json.",
        )
      : fail(
          "preview-runtime-dependencies",
          "preview runtime dependencies",
          "The preview runtime dependencies are missing or use incompatible root declarations.",
          "Run `npm.cmd install expo-constants@~18.0.13 --save` and `npm.cmd install babel-preset-expo@~54.0.12 --save-dev`.",
        ),
  );

  checks.push(
    (await hasNonEmptyFile(join(rootDir, MODEL_PATH)))
      ? pass("pose-model", "MediaPipe model", `${MODEL_PATH} exists and is non-empty.`)
      : fail(
          "pose-model",
          "MediaPipe model",
          `${MODEL_PATH} is missing or empty.`,
          `Place pose_landmarker_lite.task at ${MODEL_PATH}.`,
        ),
  );

  checks.push(
    coremlDetector.includes("pose-960") && coremlDetector.includes("mlmodelc")
      ? pass("coreml-detector", "Core ML detector", "CoreMLPoseDetector.swift loads the bundled pose-960.mlmodelc.")
      : fail(
          "coreml-detector",
          "Core ML detector",
          "CoreMLPoseDetector.swift is missing or does not load the bundled .mlmodelc.",
          "Add modules/choreo-pose/ios/CoreMLPoseDetector.swift that loads pose-960.mlmodelc from the ChoreoPose bundle and fails explicitly when it is missing.",
        ),
  );

  checks.push(
    !/scaleBy\(\s*x:\s*1(\.0)?\s*,\s*y:\s*-1(\.0)?\s*\)/.test(coremlDetector)
      ? pass("coreml-letterbox-orientation", "Core ML letterbox orientation", "CoreMLPoseDetector.swift draws the frame into the CVPixelBuffer without a vertical CTM flip.")
      : fail(
          "coreml-letterbox-orientation",
          "Core ML letterbox orientation",
          "CoreMLPoseDetector.swift flips the bitmap context vertically before drawing, which feeds the model an upside-down frame.",
          "Remove the scaleBy(x: 1, y: -1) flip and place the image at y = size - top - newHeight in the bottom-left-origin bitmap context.",
        ),
  );

  checks.push(
    /trackingConfidenceFloor\s*=\s*0\.1\b/.test(coremlDetector) &&
      (uncommentedSwiftModule.match(/rawCandidates\.filter\s*\{\s*\$0\.confidence\s*>=\s*detector\.trackingMinimumConfidence\s*\}/g) ?? []).length === 2
      ? pass("coreml-tracking-floor", "Core ML tracking floor", "Both analysis paths drop pose candidates below the desktop 0.1 floor before tracking and export.")
      : fail(
          "coreml-tracking-floor",
          "Core ML tracking floor",
          "Core ML candidates decoded at 0.001 reach the tracker or export without the desktop 0.1 confidence floor.",
          "Keep CoreMLPoseDetector.trackingConfidenceFloor = 0.1 and filter rawCandidates by detector.trackingMinimumConfidence in both ChoreoPoseModule analysis paths.",
        ),
  );

  checks.push(
    poseModels.includes('case coreml = "coreml"')
      ? pass("coreml-engine", "Core ML engine enum", 'NativePoseModels.swift declares case coreml = "coreml".')
      : fail(
          "coreml-engine",
          "Core ML engine enum",
          'NativePoseModels.swift is missing case coreml = "coreml".',
          'Add `case coreml = "coreml"` to enum NativePoseEngine.',
        ),
  );

  const coremlProfile = easJson?.build?.["development-coreml"];
  const preInstall = packageJson?.scripts?.["eas-build-pre-install"];
  checks.push(
    coremlProfile?.env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "coreml" &&
      typeof preInstall === "string" &&
      preInstall.includes("check-coreml-model.mjs")
      ? pass(
          "coreml-build-profile",
          "Core ML build profile",
          "development-coreml selects the coreml engine and the pre-install model hash gate.",
        )
      : fail(
          "coreml-build-profile",
          "Core ML build profile",
          "eas.json development-coreml profile or the eas-build-pre-install model gate is missing.",
          'Add a development-coreml profile with EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE=coreml and an eas-build-pre-install script that runs scripts/check-coreml-model.mjs.',
        ),
  );

  checks.push(
    moduleConfig?.platforms?.includes("ios") &&
      moduleConfig?.ios?.modules?.includes("ChoreoPoseModule")
      ? pass("expo-module-config", "Expo module config", "choreo-pose is configured for iOS autolinking.")
      : fail(
          "expo-module-config",
          "Expo module config",
          "expo-module.config.json does not expose ChoreoPoseModule for iOS.",
          'Set `platforms` to include `"ios"` and `ios.modules` to include `"ChoreoPoseModule"`.',
        ),
  );

  // 离线身份阶段的输入：全片 10 Hz 检测 + 颜色描述子，参数与冻结设计一致（min_score 0.3、clean_min_score 0.5）。
  const detectionExporter = stripSwiftComments(
    await readText(join(rootDir, "modules/choreo-pose/ios/VideoDetectionExporter.swift")),
  );
  const moduleForExport = stripSwiftComments(
    await readText(join(rootDir, "modules/choreo-pose/ios/ChoreoPoseModule.swift")),
  );
  checks.push(
    ['AsyncFunction("detectVideo")', 'AsyncFunction("extractVideoFrame")', 'Function("getDetectionProgress")', 'Function("cancelDetection")']
      .every((entry) => moduleForExport.includes(entry)) &&
      /static\s+let\s+detectionFps\s*=\s*10(?:\.0)?\b/.test(detectionExporter) &&
      /static\s+let\s+minimumScore\s*=\s*0\.3\b/.test(detectionExporter) &&
      /static\s+let\s+descriptorMinimumScore\s*=\s*0\.5\b/.test(detectionExporter)
      ? pass("detection-export", "10 Hz detection export", "ChoreoPose exposes detectVideo / extractVideoFrame and VideoDetectionExporter.swift keeps the frozen design's 10 Hz, 0.3 and 0.5 parameters.")
      : fail(
          "detection-export",
          "10 Hz detection export",
          "The detection export for the offline identity stage is missing or its parameters drifted.",
          "Keep AsyncFunction(\"detectVideo\") / AsyncFunction(\"extractVideoFrame\") / Function(\"getDetectionProgress\") / Function(\"cancelDetection\") in ChoreoPoseModule.swift and detectionFps = 10.0, minimumScore = 0.3, descriptorMinimumScore = 0.5 in VideoDetectionExporter.swift.",
        ),
  );

  checks.push(
    swiftModule.includes('Name("ChoreoPose")') && swiftModule.includes('AsyncFunction("analyzeVideo")')
      ? pass("swift-module", "Swift native module", "ChoreoPoseModule exposes ChoreoPose.analyzeVideo.")
      : fail(
          "swift-module",
          "Swift native module",
          "ChoreoPoseModule.swift does not expose ChoreoPose.analyzeVideo.",
          'Ensure modules/choreo-pose/ios/ChoreoPoseModule.swift defines `Name("ChoreoPose")` and `AsyncFunction("analyzeVideo")`.',
        ),
  );

  checks.push(
    swiftModule.includes('request["engine"]') &&
      swiftModule.includes("case .vision2D") &&
      swiftModule.includes("case .mediaPipe") &&
      visionDetector.includes("VNDetectHumanBodyPoseRequest") &&
      mediaPipeDetector.includes("PoseLandmarker")
      ? pass("dual-engine", "native pose engines", "Apple Vision 2D and MediaPipe share one engine-dispatched module.")
      : fail(
          "dual-engine",
          "native pose engines",
          "The native module does not expose both vision-2d and mediapipe detector paths.",
          "Keep both detector adapters and dispatch from request.engine in ChoreoPoseModule.swift.",
        ),
  );

  // Semantic guards only: the sample count must derive from the full duration, the
  // decoder may be AVAssetImageGenerator or AVAssetReader, and a failed frame must be
  // caught instead of aborting the run. Private helper names are not pinned.
  const samplesFullDuration = /ceil\(\s*durationSeconds\s*(?:\/\s*frameStep|\*\s*sampleFps)\s*\)/.test(uncommentedSwiftModule);
  const decodesFrames = /copyCGImage\b|AVAssetReader\b/.test(uncommentedSwiftModule);
  checks.push(
    samplesFullDuration &&
      !uncommentedSwiftModule.includes("maxFormations *") &&
      decodesFrames &&
      /\bcatch\b/.test(uncommentedSwiftModule)
      ? pass("full-video-sampling", "native frame sampling", "The native module samples the full duration without requesting the duration endpoint and skips isolated decode failures.")
      : fail(
          "full-video-sampling",
          "native frame sampling",
          "Native frame sampling is capped, can request the duration endpoint, or aborts on one failed frame.",
          "Derive the sample count from ceil(duration/frameStep) and continue after isolated frame decode failures.",
        ),
  );

  checks.push(
    identityTracker.includes("VNTrackObjectRequest") &&
      identityTracker.includes("VNSequenceRequestHandler") &&
      identityTracker.includes('reason: "reacquired"') &&
      identityTracker.includes('reason: "lost"')
      ? pass("native-tracking", "native identity tracking", "Vision object tracking emits explicit loss/reacquisition events.")
      : fail(
          "native-tracking",
          "native identity tracking",
          "Shared native identity tracking is missing required Vision tracking or break states.",
          "Track with VNTrackObjectRequest/VNSequenceRequestHandler and emit explicit lost/reacquired events.",
        ),
  );

  checks.push(
    /options\s*\.\s*numPoses\s*=\s*selectsTargets\s*\?\s*8\s*:\s*max\s*\(\s*1\s*,\s*min\s*\(\s*expectedPeople\s*\+\s*1\s*,\s*8\s*\)\s*\)/.test(uncommentedMediaPipeDetector) &&
      /targetPoints\s*==\s*nil\s*\?\s*Array\(detectionCandidates\.sorted\s*\{\s*\$0\.confidence\s*>\s*\$1\.confidence\s*\}\.prefix\(min\(expectedPeople\s*\+\s*1,\s*8\)\)\)\s*:\s*detectionCandidates[ \t]*(?:\r?\n|$)/.test(uncommentedSwiftModule)
      ? pass(
          "native-surplus-bound",
          "native surplus bound",
          "Selected mode requests up to 8 MediaPipe poses and retains all returned candidates; legacy mode keeps the sorted expectedPeople + 1 bound.",
        )
      : fail(
          "native-surplus-bound",
          "native surplus bound",
          "Native candidate collection does not preserve the selected/legacy mode boundary.",
          "Do not truncate selected targets by confidence; retain the bounded sorted legacy path.",
        ),
  );

  checks.push(
    poseModels.includes('"trackId"') &&
      poseModels.includes('"trackingState"') &&
      poseModels.includes('"identityConfidence"') &&
      poseModels.includes('"x1"') &&
      poseModels.includes('"y2"') &&
      poseModels.includes('"score"') &&
      poseModels.includes('"needsReview"')
      ? pass("native-contract", "native output contract", "Swift output uses the unified identity, bbox, keypoint score, and review fields.")
      : fail(
          "native-contract",
          "native output contract",
          "Swift output does not contain every required unified contract field.",
          "Update NativePoseModels.swift to emit trackId, trackingState, identityConfidence, x1/y1/x2/y2, score, and needsReview.",
        ),
  );

  checks.push(
    podspec.includes("MediaPipeTasksVision', '0.10.14'") &&
      podspec.includes("ExpoModulesCore") &&
      mediaPipeDetector.includes("options.baseOptions.modelAssetPath")
      ? pass("podspec", "iOS podspec", "ChoreoPose.podspec pins the official sample MediaPipe version and uses its BaseOptions API.")
      : fail(
          "podspec",
          "iOS podspec",
          "ChoreoPose.podspec is missing required iOS dependencies.",
          "Pin MediaPipeTasksVision 0.10.14 and set options.baseOptions.modelAssetPath as in the official iOS sample.",
        ),
  );

  checks.push(
    moduleIndex.includes('requireNativeModule("ChoreoPose")') &&
      jsWrapper.includes('requireNativeModule?.("ChoreoPose")')
      ? pass("js-bridge", "JS bridge", "Native module export and app wrapper both reference ChoreoPose.")
      : fail(
          "js-bridge",
          "JS bridge",
          "The JS bridge is not wired to ChoreoPose.",
          "Check modules/choreo-pose/src/index.ts and src/native/ChoreoPose.ts.",
        ),
  );

  checks.push(
    typeof appJson?.expo?.ios?.bundleIdentifier === "string" &&
      appJson.expo.ios.bundleIdentifier.length > 0
      ? pass("ios-bundle-id", "iOS bundle identifier", `bundleIdentifier is ${appJson.expo.ios.bundleIdentifier}.`)
      : fail(
          "ios-bundle-id",
          "iOS bundle identifier",
          "app.json is missing expo.ios.bundleIdentifier.",
          'Set `expo.ios.bundleIdentifier`, for example `"com.choreostage.app"`.',
        ),
  );

  checks.push(
    /name:\s*name\.rawValue\.rawValue\b/.test(visionDetector)
      ? pass("vision-joint-key", "Vision joint key conversion", "Vision joint keys are unwrapped to String for Xcode 26 SDK compatibility.")
      : fail(
          "vision-joint-key",
          "Vision joint key conversion",
          "VisionPoseDetector passes VNRecognizedPointKey where NativePoseKeypoint expects String.",
          "Use name.rawValue.rawValue when constructing NativePoseKeypoint.",
        ),
  );

  checks.push(
    podspec.includes("s.static_framework = true") &&
      podspec.includes("'DEFINES_MODULE' => 'YES'") &&
      podspec.includes("'**/*.{h,m,mm,swift}'") &&
      podspec.includes("['Resources/*']")
      ? pass("pod-swift-module", "Pod Swift module", "ChoreoPose exposes a Swift module and packages sources/resources from its pod root.")
      : fail(
          "pod-swift-module",
          "Pod Swift module",
          "ChoreoPose can be autolinked without producing the Swift module imported by ExpoModulesProvider.",
          "Keep ChoreoPose as a module-defining static framework with pod-root source and resource globs.",
        ),
  );

  checks.push(
    // 2026-11-18 起支持 iPad（原来是 iPhone-only 里程碑）：iPad 必须能分屏 / 侧拉，
    // 所以不能 requireFullScreen；Expo 据此给 iPad 写入四个方向（App Store 对多任务的要求）。iPhone 仍锁竖屏。
    appJson?.expo?.ios?.supportsTablet === true &&
      appJson?.expo?.ios?.requireFullScreen !== true &&
      appJson?.expo?.orientation === "portrait"
      ? pass("ipad-multitasking", "iPhone + iPad device targets", "supportsTablet is true without requireFullScreen (iPad Split View / Slide Over, all iPad orientations); iPhone stays portrait.")
      : fail(
          "ipad-multitasking",
          "iPhone + iPad device targets",
          "app.json does not target iPad with multitasking (needs supportsTablet true, requireFullScreen not true, orientation portrait for iPhone).",
          'Set expo.ios.supportsTablet to true, expo.ios.requireFullScreen to false and keep expo.orientation "portrait".',
        ),
  );

  const productPlatforms = appJson?.expo?.platforms;
  checks.push(
    Array.isArray(productPlatforms) &&
      productPlatforms.includes("ios") &&
      productPlatforms.includes("web") &&
      !productPlatforms.includes("android")
      ? pass("product-platforms", "Expo product platforms", "Expo targets iOS plus the Web layout preview, with Android excluded.")
      : fail(
          "product-platforms",
          "Expo product platforms",
          "app.json does not match the iOS product plus Web preview boundary.",
          'Set expo.platforms to ["ios", "web"].',
        ),
  );

  checks.push(
    appJson?.expo?.ios?.infoPlist?.ITSAppUsesNonExemptEncryption === false
      ? pass("encryption", "encryption export setting", "ITSAppUsesNonExemptEncryption is set to false.")
      : fail(
          "encryption",
          "encryption export setting",
          "The standard/exempt encryption flag is not set.",
          "Set `expo.ios.infoPlist.ITSAppUsesNonExemptEncryption` to false in app.json.",
        ),
  );

  checks.push(
    typeof appJson?.expo?.extra?.eas?.projectId === "string" &&
      appJson.expo.extra.eas.projectId.length > 0
      ? pass("eas-project", "EAS project id", "app.json contains expo.extra.eas.projectId.")
      : fail(
          "eas-project",
          "EAS project id",
          "app.json is not linked to an EAS project.",
          "Run `eas build --platform ios --profile development` and allow EAS to create/link the project.",
        ),
  );

  checks.push(
    easJson?.build?.development?.developmentClient === true &&
      easJson?.build?.development?.distribution === "internal" &&
      easJson?.build?.development?.ios?.simulator === false
      ? pass("eas-profile", "EAS development profile", "development profile is a Metro development client for internal iOS device builds.")
      : fail(
          "eas-profile",
          "EAS development profile",
          "eas.json is missing the expected iOS development build profile.",
          'Set `build.development.developmentClient` to true, `build.development.distribution` to `"internal"`, and `build.development.ios.simulator` to false.',
      ),
  );

  checks.push(
    easJson?.build?.preview?.distribution === "internal" &&
      easJson?.build?.preview?.developmentClient !== true &&
      easJson?.build?.preview?.ios?.simulator === false
      ? pass("eas-preview-profile", "EAS preview profile", "preview is a standalone internal physical-iPhone build.")
      : fail(
          "eas-preview-profile",
          "EAS preview profile",
          "preview is missing, targets a simulator, or enables the development client.",
          "Set build.preview.distribution to internal, omit developmentClient true, and set build.preview.ios.simulator to false.",
        ),
  );

  checks.push(
    easJson?.build?.preview?.env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "coreml"
      ? pass("eas-preview-coreml", "EAS preview Core ML engine", "preview embeds the explicit coreml engine selection.")
      : fail(
          "eas-preview-coreml",
          "EAS preview Core ML engine",
          "preview does not select coreml on the remote builder.",
          "Set build.preview.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to coreml.",
        ),
  );

  checks.push(
    easJson?.build?.production?.env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "coreml"
      ? pass("eas-production-coreml", "EAS production Core ML engine", "production embeds the explicit coreml engine selection for TestFlight.")
      : fail(
          "eas-production-coreml",
          "EAS production Core ML engine",
          "production does not select coreml on the remote builder.",
          "Set build.production.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to coreml.",
        ),
  );

  checks.push(
    easJson?.cli?.appVersionSource === "remote" &&
      easJson?.build?.production?.autoIncrement === true
      ? pass("eas-production-versioning", "EAS production versioning", "production auto-increments the remote iOS build number for TestFlight.")
      : fail(
          "eas-production-versioning",
          "EAS production versioning",
          "production can reuse an iOS build number and be rejected by TestFlight.",
          "Set cli.appVersionSource to remote and build.production.autoIncrement to true.",
        ),
  );

  checks.push(
    easJson?.build?.development?.env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "vision-2d"
      ? pass("eas-vision-engine", "EAS Vision engine", "development builds embed the explicit vision-2d engine selection.")
      : fail(
          "eas-vision-engine",
          "EAS Vision engine",
          "The default device build does not select vision-2d on the remote builder.",
          "Set build.development.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to vision-2d in eas.json.",
        ),
  );

  checks.push(
    easJson?.build?.["development-mediapipe"]?.extends === "development" &&
      easJson.build["development-mediapipe"].env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "mediapipe"
      ? pass("eas-mediapipe-engine", "EAS MediaPipe engine", "development-mediapipe builds embed the explicit mediapipe engine selection.")
      : fail(
          "eas-mediapipe-engine",
          "EAS MediaPipe engine",
          "The paired device build does not select mediapipe on the remote builder.",
          "Add a development-mediapipe profile extending development with the mediapipe engine in eas.json.",
        ),
  );

  checks.push(...(await createRuntimeIntegrityChecks(rootDir, { appJson, swiftModule: uncommentedSwiftModule })));

  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

// 任务 H：运行环境完整性检测的静态门槛。真机行为（clean/debugged/injected）只能在设备上验。
async function createRuntimeIntegrityChecks(rootDir, { appJson, swiftModule }) {
  const integrityPath = "modules/choreo-pose/ios/RuntimeIntegrity.swift";
  const source = stripSwiftComments(await readText(join(rootDir, integrityPath)));
  const snapshotScript = await readText(join(rootDir, "scripts/generate-prologue-snapshot.mjs"));
  const plugin = await readText(join(rootDir, "plugins/withIntegritySnapshot.js"));
  const checks = [];
  const item = (id, label, ok, okDetail, failDetail, fix) =>
    ok ? pass(id, label, okDetail) : fail(id, label, failDetail, fix);

  checks.push(
    item(
      "integrity-risk-level",
      "integrity RiskLevel",
      source !== "" && ["clean", "debugged", "injected", "tampered", "jailbroken"].every((name) => new RegExp(`case ${name}\\b`).test(source)),
      "RuntimeIntegrity.swift declares RiskLevel clean/debugged/injected/tampered/jailbroken.",
      `${integrityPath} is missing or does not declare all RiskLevel cases.`,
      `Add ${integrityPath} with enum RiskLevel { clean, jailbroken, tampered, debugged, injected }.`,
    ),
  );
  checks.push(
    item(
      "integrity-no-exit",
      "integrity never terminates",
      source !== "" && !/(^|[^_\w])(exit|abort)\s*\(/m.test(source) && !/fatalError\s*\(/.test(source),
      "No exit()/abort()/fatalError() in the integrity checks (only the fork probe child calls _exit).",
      "The integrity checks terminate the process instead of reporting a RiskLevel.",
      "Remove exit/abort/fatalError; return a RiskLevel and let the business layer degrade.",
    ),
  );
  checks.push(
    item(
      "integrity-debugger",
      "integrity debugger probe",
      /PT_DENY_ATTACH|ptDenyAttach/.test(source) &&
        /KERN_PROC/.test(source) &&
        /P_TRACED/.test(source) &&
        /traced == 0/.test(source) &&
        /evaluate\(denyAttach: Bool = false\)/.test(source),
      "sysctl KERN_PROC/P_TRACED probe; PT_DENY_ATTACH is opt-in (default off) and skipped when already traced.",
      "Debugger probe is missing sysctl P_TRACED or the already-traced guard, or PT_DENY_ATTACH is on by default.",
      "Check P_TRACED via sysctl; keep PT_DENY_ATTACH opt-in (evaluate(denyAttach: Bool = false)) and skip it when traced.",
    ),
  );
  const markers = ["fridagadget", "libcycript", "mobilesubstrate", "substitute", "libhooker"];
  checks.push(
    item(
      "integrity-injection",
      "integrity dylib scan",
      /_dyld_image_count\(\)/.test(source) && markers.every((marker) => source.includes(`"${marker}"`)),
      "_dyld_image_count scan covers FridaGadget/libcycript/MobileSubstrate/substitute/libhooker.",
      "The dyld image scan or one of the five injection markers is missing.",
      "Scan _dyld_image_count()/_dyld_get_image_name() for all five markers.",
    ),
  );
  const symbols = [...snapshotScript.matchAll(/"(_choreo_integrity_\w+)"/g)].map((match) => match[1]);
  const cdecls = [...source.matchAll(/@_cdecl\("(choreo_integrity_\w+)"\)/g)].map((match) => `_${match[1]}`);
  checks.push(
    item(
      "integrity-prologue",
      "integrity prologue snapshot",
      symbols.length > 0 &&
        symbols.every((symbol) => cdecls.includes(symbol) && source.includes(`"${symbol}"`)) &&
        plugin.includes("generate-prologue-snapshot.mjs") &&
        (appJson?.expo?.plugins ?? []).includes("./plugins/withIntegritySnapshot"),
      `Snapshot script covers ${symbols.length} @_cdecl functions and runs from the registered build-phase plugin.`,
      "Snapshot symbols, @_cdecl functions, the runtime table, or the app.json plugin registration disagree.",
      "Keep CRITICAL_SYMBOLS, @_cdecl names and criticalFunctionEntries() in sync; register ./plugins/withIntegritySnapshot.",
    ),
  );
  checks.push(
    item(
      "integrity-jailbreak",
      "integrity jailbreak threshold",
      /jailbreakPaths/.test(source) && /"fork"/.test(source) && /\/private\/choreo-integrity-/.test(source) && /signals\.count >= 2/.test(source),
      "Jailbreak verdict needs >= 2 of path / sandbox write / fork signals.",
      "Jailbreak heuristics are missing a signal or the >= 2 threshold.",
      "Combine path, out-of-sandbox write and fork signals; require at least two.",
    ),
  );
  checks.push(
    item(
      "integrity-bridge",
      "integrity JS bridge",
      /AsyncFunction\("checkRuntimeIntegrity"\)/.test(swiftModule),
      "ChoreoPose.checkRuntimeIntegrity exposes the RiskLevel report to the business layer.",
      "ChoreoPoseModule does not expose checkRuntimeIntegrity.",
      'Add AsyncFunction("checkRuntimeIntegrity") to ChoreoPoseModule.',
    ),
  );
  return checks;
}

export function formatIosNativeReadinessReport(report) {
  const lines = ["iOS native readiness check"];
  for (const check of report.checks) {
    lines.push(`${check.ok ? "OK" : "FAIL"} ${check.label}: ${check.detail}`);
    if (!check.ok && check.fix) {
      lines.push(`  fix: ${check.fix}`);
    }
  }
  lines.push(report.ok ? "Result: ready for EAS iOS build inputs." : "Result: fix the failed checks above before EAS iOS build.");
  return lines.join("\n");
}

async function main() {
  const report = await createIosNativeReadinessReport(ROOT);
  console.log(formatIosNativeReadinessReport(report));
  if (!report.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
