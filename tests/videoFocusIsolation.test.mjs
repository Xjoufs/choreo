import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const featureRoot = join(root, "src", "features", "videoFocus");
const routeFile = join(root, "app", "focus-video.tsx");
const nativeRoot = join(root, "modules", "choreo-video-focus");
const homeFile = join(root, "app", "index.tsx");

const forbidden = [
  "ChoreographyContext",
  "useChoreography",
  "FormationMarker",
  "projectStorage",
  "saveProject",
  "loadProject",
  ".dance",
  "ChoreoPose",
  "MediaPipe",
];

function sourceFiles(path) {
  if (!existsSync(path)) {
    assert.fail(`Required video-focus path is missing: ${relative(root, path)}`);
  }
  if (statSync(path).isFile()) {
    return [path];
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    return entry.isDirectory() ? sourceFiles(child) : [child];
  });
}

const isolatedFiles = [
  ...sourceFiles(featureRoot),
  ...sourceFiles(routeFile),
  ...sourceFiles(nativeRoot),
];

for (const file of isolatedFiles) {
  const source = readFileSync(file, "utf8");
  for (const token of forbidden) {
    assert.equal(
      source.includes(token),
      false,
      `${relative(root, file)} must not contain ${token}`,
    );
  }
}

const homeSource = readFileSync(homeFile, "utf8");
assert.match(
  homeSource,
  /router\.push\(\s*["']\/focus-video["']\s*\)/,
  "Home must provide an isolated /focus-video entry.",
);
assert.match(
  homeSource,
  /router\.push\((?:\s*["']\/editor["']|\s*\{\s*pathname:\s*["']\/editor["'])/,
  "The existing formation action must keep linking to /editor.",
);

console.log("videoFocusIsolation.test.mjs: all tests passed");
