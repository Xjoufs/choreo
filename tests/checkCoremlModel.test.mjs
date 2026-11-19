import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

import {
  MANIFEST_PATH,
  MODEL_DIR,
  checkCoremlModel,
  parseModelManifest,
} from "../scripts/check-coreml-model.mjs";

const FILES = {
  "Manifest.json": "manifest-body",
  "Data/com.apple.CoreML/model.mlmodel": "model-body",
};

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function manifestJson(entries) {
  return JSON.stringify({
    model: "pose-960.mlpackage",
    files: entries.map(([path, body]) => ({ path, bytes: Buffer.byteLength(body), sha256: sha256(body) })),
  });
}

async function createRoot(entries = Object.entries(FILES)) {
  const root = mkdtempSync(join(tmpdir(), "choreo-coreml-"));
  await mkdir(join(root, MODEL_DIR), { recursive: true });
  for (const [path, body] of entries) {
    const full = join(root, MODEL_DIR, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, body, "utf8");
  }
  await writeFile(join(root, MANIFEST_PATH), manifestJson(entries), "utf8");
  return root;
}

const parsed = parseModelManifest(manifestJson(Object.entries(FILES)));
assert.equal(parsed.size, 2, "清单应解析出两个文件");
assert.equal(parsed.get("Manifest.json").sha256, sha256(FILES["Manifest.json"]), "解析出的哈希应匹配");

const okRoot = await createRoot();
const okReport = await checkCoremlModel(okRoot);
assert.equal(okReport.ok, true, `完整模型应通过：${okReport.problems.join("; ")}`);
assert.equal(okReport.files, 2, "应检查到两个文件");

const tampered = await createRoot();
await writeFile(join(tampered, MODEL_DIR, "Manifest.json"), "tampered", "utf8");
const tamperedReport = await checkCoremlModel(tampered);
assert.equal(tamperedReport.ok, false, "文件被改后应失败");
assert.equal(
  tamperedReport.problems.some((problem) => problem.includes("SHA-256 不符")),
  true,
  "应报告哈希不符",
);

const extra = await createRoot();
await writeFile(join(extra, MODEL_DIR, "extra.bin"), "extra", "utf8");
const extraReport = await checkCoremlModel(extra);
assert.equal(extraReport.ok, false, "清单未登记的文件应失败");
assert.equal(
  extraReport.problems.some((problem) => problem.includes("未登记")),
  true,
  "应报告未登记文件",
);

const missing = await createRoot();
await rm(join(missing, MODEL_DIR, "Manifest.json"));
const missingReport = await checkCoremlModel(missing);
assert.equal(missingReport.ok, false, "缺文件应失败");
assert.equal(
  missingReport.problems.some((problem) => problem.includes("缺少文件")),
  true,
  "应报告缺少文件",
);

const emptyRoot = mkdtempSync(join(tmpdir(), "choreo-coreml-empty-"));
await mkdir(join(emptyRoot, MODEL_DIR), { recursive: true });
await writeFile(join(emptyRoot, MANIFEST_PATH), JSON.stringify({ files: [] }), "utf8");
await assert.rejects(() => checkCoremlModel(emptyRoot), /没有登记任何文件/, "空清单应报错");
await writeFile(join(emptyRoot, MANIFEST_PATH), "# 不是 JSON", "utf8");
await assert.rejects(() => checkCoremlModel(emptyRoot), /不是合法 JSON/, "坏清单应报错");
await writeFile(join(emptyRoot, MANIFEST_PATH), JSON.stringify({ files: [{ path: "a", bytes: 1, sha256: "x" }] }), "utf8");
await assert.rejects(() => checkCoremlModel(emptyRoot), /格式不对/, "哈希格式不对应报错");

// 仓库里的真实清单能解析，登记的就是 pose-960.mlpackage 的三个文件。
const repoManifest = parseModelManifest(readFileSync(MANIFEST_PATH, "utf8"));
assert.deepEqual([...repoManifest.keys()].sort(), [
  "Data/com.apple.CoreML/model.mlmodel",
  "Data/com.apple.CoreML/weights/weight.bin",
  "Manifest.json",
]);

console.log("check-coreml-model tests passed");
