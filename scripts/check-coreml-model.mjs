import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const MODEL_DIR = "modules/choreo-pose/ios/Resources/pose-960.mlpackage";
export const STATUS_PATH = "docs/research/fixed-camera/STATUS.md";
export const ENGINE_VARIABLE = "EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE";

/** 从 STATUS.md 的「Core ML 导出（2026-11-08）」小节解析 `| 文件 | 字节 | SHA-256 |` 表。 */
export function parseStatusManifest(statusText) {
  const marker = "## Core ML 导出（2026-11-08，替换 10-24 版本）";
  const start = statusText.indexOf(marker);
  if (start < 0) {
    throw new Error(`STATUS.md 缺少「${marker}」小节`);
  }
  const after = statusText.slice(start + marker.length);
  const nextHeading = after.search(/^## /m);
  const section = nextHeading >= 0 ? after.slice(0, nextHeading) : after;
  const manifest = new Map();
  const pattern = /^\|\s*`([^`]+)`\s*\|\s*([\d,]+)\s*\|\s*`([0-9a-f]{64})`\s*\|$/gm;
  let match;
  while ((match = pattern.exec(section)) !== null) {
    manifest.set(match[1], {
      bytes: Number(match[2].replace(/,/g, "")),
      sha256: match[3],
    });
  }
  if (manifest.size === 0) {
    throw new Error(`STATUS.md 的「${marker}」小节没有可解析的文件表`);
  }
  return manifest;
}

/** 读取模型目录内全部文件（相对路径 -> 字节数 / SHA-256）。 */
export async function collectModelFiles(rootDir) {
  const base = join(rootDir, MODEL_DIR);
  const files = new Map();
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const data = await readFile(full);
        files.set(relative(base, full).split(sep).join("/"), {
          bytes: data.length,
          sha256: createHash("sha256").update(data).digest("hex"),
        });
      }
    }
  }
  await walk(base);
  return files;
}

/** 对照 STATUS 登记值检查模型目录；返回 { ok, files, problems }。 */
export async function checkCoremlModel(rootDir = ROOT) {
  const status = await readFile(join(rootDir, STATUS_PATH), "utf8");
  const expected = parseStatusManifest(status);
  const actual = await collectModelFiles(rootDir);
  const problems = [];

  for (const [path, wanted] of expected) {
    const found = actual.get(path);
    if (!found) {
      problems.push(`缺少文件：${path}`);
    } else if (found.sha256 !== wanted.sha256) {
      problems.push(`SHA-256 不符：${path}（期望 ${wanted.sha256}，实际 ${found.sha256}）`);
    } else if (found.bytes !== wanted.bytes) {
      problems.push(`字节数不符：${path}（期望 ${wanted.bytes}，实际 ${found.bytes}）`);
    }
  }
  for (const path of actual.keys()) {
    if (!expected.has(path)) {
      problems.push(`STATUS 未登记的文件：${path}`);
    }
  }

  return { ok: problems.length === 0, files: actual.size, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const engine = process.env[ENGINE_VARIABLE];
  if (engine !== "coreml") {
    console.log(`check-coreml-model: skipped（${ENGINE_VARIABLE}=${engine ?? "unset"}）`);
    process.exit(0);
  }
  try {
    const report = await checkCoremlModel();
    if (!report.ok) {
      console.error("check-coreml-model: 模型与 STATUS 登记不符");
      for (const problem of report.problems) {
        console.error(`  - ${problem}`);
      }
      process.exit(1);
    }
    console.log(`check-coreml-model: ok（${report.files} 个文件，SHA-256 与 STATUS 一致）`);
  } catch (error) {
    console.error(`check-coreml-model: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
