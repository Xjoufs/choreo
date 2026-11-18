import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

import {
  MODEL_DIR,
  STATUS_PATH,
  checkCoremlModel,
  parseStatusManifest,
} from "../scripts/check-coreml-model.mjs";

const FILES = {
  "Manifest.json": "manifest-body",
  "Data/com.apple.CoreML/model.mlmodel": "model-body",
};

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function statusTable(entries) {
  const rows = entries
    .map(([path, body]) => `| \`${path}\` | ${Buffer.byteLength(body)} | \`${sha256(body)}\` |`)
    .join("\n");
  return `# 状态\n\n## Core ML 导出（2026-11-08，替换 10-24 版本）（fixture）\n\n| 文件 | 字节 | SHA-256 |\n| --- | ---: | --- |\n${rows}\n`;
}

async function createRoot(entries = Object.entries(FILES)) {
  const root = mkdtempSync(join(tmpdir(), "choreo-coreml-"));
  await mkdir(join(root, MODEL_DIR), { recursive: true });
  await mkdir(join(root, "docs/research/fixed-camera"), { recursive: true });
  for (const [path, body] of entries) {
    const full = join(root, MODEL_DIR, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, body, "utf8");
  }
  await writeFile(join(root, STATUS_PATH), statusTable(entries), "utf8");
  return root;
}

const parsed = parseStatusManifest(statusTable(Object.entries(FILES)));
assert.equal(parsed.size, 2, "STATUS 表应解析出两个文件");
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
assert.equal(extraReport.ok, false, "STATUS 未登记的文件应失败");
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

const noSectionRoot = mkdtempSync(join(tmpdir(), "choreo-coreml-empty-"));
await mkdir(join(noSectionRoot, "docs/research/fixed-camera"), { recursive: true });
await writeFile(join(noSectionRoot, STATUS_PATH), "# 状态\n\n没有小节\n", "utf8");
await assert.rejects(() => checkCoremlModel(noSectionRoot), /Core ML 导出/, "缺小节应报错");

console.log("check-coreml-model tests passed");
