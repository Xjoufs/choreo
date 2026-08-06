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
];

const FOCUSED_VIDEO_REFERENCES = [
  "/focus-video",
  "choreo-video-focus",
  "ChoreoVideoFocus",
  "features/videoFocus",
];

export async function checkProductBoundary(root) {
  const issues = [];
  const packagePath = join(root, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  const dependencies = packageJson.dependencies ?? {};

  if (!("choreo-pose" in dependencies)) {
    issues.push("Required dependency is missing: choreo-pose");
  }
  if ("choreo-video-focus" in dependencies) {
    issues.push("Retired dependency exists: choreo-video-focus");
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
