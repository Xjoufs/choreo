import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const MODEL_DIR = "modules/choreo-pose/ios/Resources/pose-960.mlpackage";
export const MANIFEST_PATH = "modules/choreo-pose/ios/pose-960.manifest.json";
export const ENGINE_VARIABLE = "EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE";

/**
 * 解析模型清单（文件 -> 字节数 / SHA-256）。
 * 2026-11-19 以前清单写在 docs/research/fixed-camera/STATUS.md 的「Core ML 导出（2026-11-08）」表里；
 * 研究文档归档到 tag research-archive-2026-11-19 后改为这个 JSON。
 */
export function parseModelManifest(manifestText) {
  let parsed;
  try {
    parsed = JSON.parse(manifestText);
  } catch (error) {
    throw new Error(`模型清单不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  const files = Array.isArray(parsed?.files) ? parsed.files : [];
  const manifest = new Map();
  for (const file of files) {
    if (typeof file?.path !== "string" || !Number.isInteger(file?.bytes) || !/^[0-9a-f]{64}$/.test(file?.sha256 ?? "")) {
      throw new Error(`模型清单里有一项格式不对：${JSON.stringify(file)}`);
    }
    manifest.set(file.path, { bytes: file.bytes, sha256: file.sha256 });
  }
  if (manifest.size === 0) {
    throw new Error("模型清单没有登记任何文件");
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

/** 对照清单检查模型目录；返回 { ok, files, problems }。 */
export async function checkCoremlModel(rootDir = ROOT) {
  const expected = parseModelManifest(await readFile(join(rootDir, MANIFEST_PATH), "utf8"));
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
      problems.push(`清单未登记的文件：${path}`);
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
      console.error("check-coreml-model: 模型与清单不符");
      for (const problem of report.problems) {
        console.error(`  - ${problem}`);
      }
      process.exit(1);
    }
    console.log(`check-coreml-model: ok（${report.files} 个文件，SHA-256 与清单一致）`);
  } catch (error) {
    console.error(`check-coreml-model: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
