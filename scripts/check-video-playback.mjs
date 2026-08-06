import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RETIRED_PLAYERS = [
  "src/components/video/NativeVideoPlayer.tsx",
  "src/components/video/WebVideoPlayer.tsx",
];

export async function checkVideoPlaybackBoundary(root) {
  const issues = [];
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const dependencies = packageJson.dependencies ?? {};

  if (!("expo-video" in dependencies)) {
    issues.push("Required playback dependency is missing: expo-video");
  }
  if ("expo-av" in dependencies) {
    issues.push("Retired playback dependency exists: expo-av");
  }

  for (const path of RETIRED_PLAYERS) {
    if (existsSync(join(root, path))) {
      issues.push(`Retired platform player exists: ${path}`);
    }
  }

  const sourceRoot = join(root, "src");
  if (existsSync(sourceRoot)) {
    for (const path of await listSourceFiles(sourceRoot)) {
      if ((await readFile(path, "utf8")).includes("expo-av")) {
        issues.push(`Retired expo-av reference exists: ${slash(relative(root, path))}`);
      }
    }
  }

  const videoPlayerPath = join(root, "src", "components", "video", "VideoPlayer.tsx");
  if (!existsSync(videoPlayerPath)) {
    issues.push("Required playback adapter is missing: src/components/video/VideoPlayer.tsx");
  } else if (!(await readFile(videoPlayerPath, "utf8")).includes("expo-video")) {
    issues.push("Playback adapter does not use expo-video: src/components/video/VideoPlayer.tsx");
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
  const issues = await checkVideoPlaybackBoundary(root);
  if (issues.length > 0) {
    console.error("Video playback boundary check failed:");
    for (const issue of issues) console.error(`- ${issue}`);
    process.exitCode = 1;
  } else {
    console.log("Video playback boundary check passed.");
  }
}
