import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RETIRED_PATHS = [
  ["app/focus-video.tsx", "Retired route exists"],
  ["src/features/videoFocus", "Retired runtime root exists"],
  ["src/native/ChoreoVideoFocus.ts", "Retired runtime file exists"],
  ["modules/choreo-video-focus", "Retired runtime root exists"],
  ["scripts/check-video-focus-native.mjs", "Retired runtime file exists"],
  ["agent_workspace", "Retired workflow root exists"],
  ["handoffs", "Retired workflow root exists"],
  [".reasonix/skills", "Retired workflow root exists"],
  ["STATE.md", "Retired status file exists"],
  ["PROJECTS.md", "Retired status file exists"],
  ["src/screens/StudioEditor.web.tsx", "Retired Web runtime file exists"],
  ["services/recognition-service", "Retired Web runtime root exists"],
  ["src/components/AIAssistPanel.tsx", "Retired Web runtime file exists"],
  ["src/components/RecognitionDebugPanel.tsx", "Retired Web runtime file exists"],
  ["src/components/RecognitionProgress.tsx", "Retired Web runtime file exists"],
  ["src/components/RecognitionSourceSwitch.tsx", "Retired Web runtime file exists"],
  ["src/state/AICandidateContext.tsx", "Retired Web runtime file exists"],
  ["src/cv/CVPipelineSource.ts", "Retired Web runtime file exists"],
  ["src/cv/dockerRecognitionAdapter.ts", "Retired Web runtime file exists"],
  ["src/cv/markerFrameRecognition.ts", "Retired Web runtime file exists"],
  ["src/cv/frameExtraction.ts", "Retired Web runtime file exists"],
  ["src/cv/PoseDetector.ts", "Retired Web runtime file exists"],
  ["src/cv/VideoFrameExtractor.ts", "Retired Web runtime file exists"],
  ["src/cv/MultiPersonTracker.ts", "Retired Web runtime file exists"],
  ["src/cv/ResultAssembler.ts", "Retired Web runtime file exists"],
  ["src/cv/tracking.ts", "Retired Web runtime file exists"],
  ["src/cv/demo", "Retired Web runtime root exists"],
];

const FOCUSED_VIDEO_REFERENCES = [
  "/focus-video",
  "choreo-video-focus",
  "ChoreoVideoFocus",
  "features/videoFocus",
];

const ALLOWED_APP_ROUTES = new Set([
  "_layout.tsx",
  "editor.tsx",
  "formation-viewer.tsx",
  // 同步播放 + 队形一览（2026-11-12 用户要求）。
  "formation-sync.tsx",
  "index.tsx",
  "settings.tsx",
]);

const ALLOWED_NESTED_APP_ROUTES = new Set([
  "formation/[formationId].tsx",
]);

const RETIRED_WEB_DEPENDENCIES = [
  "@mediapipe/tasks-vision",
  "react-native-webview",
];

const RETIRED_WEB_REFERENCES = [
  "AICandidateContext",
  "CVPipelineSource",
  "MediaPipeWebDirect",
  "dockerRecognitionAdapter",
  "markerFrameRecognition",
  "@mediapipe/tasks-vision",
  "react-native-webview",
];

export async function checkProductBoundary(root) {
  const issues = [];
  const packagePath = join(root, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  const dependencies = packageJson.dependencies ?? {};
  const lockPath = join(root, "package-lock.json");

  if (!("choreo-pose" in dependencies)) {
    issues.push("Required dependency is missing: choreo-pose");
  }
  if ("choreo-video-focus" in dependencies) {
    issues.push("Retired dependency exists: choreo-video-focus");
  }
  if (existsSync(lockPath)) {
    const packageLock = JSON.parse(await readFile(lockPath, "utf8"));
    const lockedPackages = packageLock.packages ?? {};
    const lockedDependencies = packageLock.dependencies ?? {};
    if (
      "modules/choreo-video-focus" in lockedPackages ||
      "node_modules/choreo-video-focus" in lockedPackages ||
      "choreo-video-focus" in lockedDependencies
    ) {
      issues.push("Retired lockfile dependency exists: choreo-video-focus");
    }
  }
  for (const dependency of RETIRED_WEB_DEPENDENCIES) {
    if (dependency in dependencies) {
      issues.push(`Retired Web dependency exists: ${dependency}`);
    }
  }

  const appRoot = join(root, "app");
  for (const entry of await listAppEntries(appRoot)) {
    if (entry.isDirectory) {
      if (entry.relativePath !== "formation") {
        issues.push(`Unexpected app route directory exists: app/${entry.relativePath}`);
      }
      continue;
    }

    if (entry.relativePath.includes("/")) {
      if (!ALLOWED_NESTED_APP_ROUTES.has(entry.relativePath)) {
        issues.push(`Unexpected app route exists: app/${entry.relativePath}`);
      }
    } else if (extname(entry.relativePath) === ".tsx" && !ALLOWED_APP_ROUTES.has(entry.relativePath)) {
      issues.push(`Unexpected app route exists: app/${entry.relativePath}`);
    }
  }

  const formationRoutePath = join(appRoot, "formation", "[formationId].tsx");
  if (!existsSync(formationRoutePath)) {
    issues.push("Required app route is missing: app/formation/[formationId].tsx");
  } else {
    const formationRoute = await readFile(formationRoutePath, "utf8");
    const normalizedFormationRoute = formationRoute.replace(/\s+/g, " ").trim();
    const expectedFormationRoute = [
      'import FormationEditorScreen from "../../src/screens/FormationEditorScreen";',
      "export default function FormationRoute() {",
      "return <FormationEditorScreen />;",
      "}",
    ].join(" ");
    if (normalizedFormationRoute !== expectedFormationRoute) {
      issues.push(
        "Nested formation route must render FormationEditorScreen only: app/formation/[formationId].tsx",
      );
    }
  }

  for (const [path, label] of RETIRED_PATHS) {
    if (existsSync(join(root, path))) {
      issues.push(`${label}: ${path}`);
    }
  }

  for (const sourceRoot of ["app", "src"]) {
    const absoluteRoot = join(root, sourceRoot);
    if (!existsSync(absoluteRoot)) continue;
    for (const path of await listSourceFiles(absoluteRoot)) {
      const contents = await readFile(path, "utf8");
      if (FOCUSED_VIDEO_REFERENCES.some((reference) => contents.includes(reference))) {
        issues.push(`Retired focused-video reference exists: ${slash(relative(root, path))}`);
      }
      if (RETIRED_WEB_REFERENCES.some((reference) => contents.includes(reference))) {
        issues.push(`Retired Web recognition reference exists: ${slash(relative(root, path))}`);
      }
    }
  }

  return issues.sort();
}

async function listSourceFiles(root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listSourceFiles(path));
    } else if ([".js", ".jsx", ".ts", ".tsx"].includes(extname(entry.name))) {
      files.push(path);
    }
  }
  return files;
}

async function listAppEntries(root, relativeRoot = "") {
  const entries = [];
  for (const entry of await readdir(join(root, relativeRoot), { withFileTypes: true })) {
    const relativePath = slash(join(relativeRoot, entry.name));
    entries.push({ relativePath, isDirectory: entry.isDirectory() });
    if (entry.isDirectory()) {
      entries.push(...await listAppEntries(root, relativePath));
    }
  }
  return entries;
}

function slash(path) {
  return path.replaceAll("\\", "/");
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (entryPath && pathToFileURL(entryPath).href === import.meta.url) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const issues = await checkProductBoundary(root);
  if (issues.length > 0) {
    console.error("Product boundary check failed:");
    for (const issue of issues) console.error(`- ${issue}`);
    process.exitCode = 1;
  } else {
    console.log("Product boundary check passed.");
  }
}
