import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = JSON.parse(
  await readFile(
    new URL("../docs/native-pose-pre-evaluation-config.json", import.meta.url),
    "utf8",
  ),
);
const worklistText = await readFile(
  new URL("../docs/native-pose-pre-evaluation-worklist.csv", import.meta.url),
  "utf8",
);

assert.equal(config.schemaVersion, 1);
assert.equal(config.purpose, "preliminary-only");
assert.equal(config.assessmentBasis, "file-metadata-user-notes-and-local-contact-sheets");
assert.equal(config.assets.length, 8, "pre-evaluation batch must contain eight supplied clips");
assert.equal(new Set(config.assets.map((asset) => asset.assetId)).size, 8, "asset ids must be unique");
assert.equal(new Set(config.assets.map((asset) => asset.fileName)).size, 8, "video filenames must be unique");
assert.equal(config.officialAcceptanceGate.requiredCaseCount, 10);
assert.equal(config.officialAcceptanceGate.qualifyingCoreAssets, 5);
assert.equal(config.officialAcceptanceGate.productionDecisionAllowed, false);
assert.equal(JSON.stringify(config).includes("C:\\Users\\"), false, "manifest must not expose a local absolute path");

const coreAssets = config.assets.filter((asset) => asset.classification === "core-candidate");
const stressAssets = config.assets.filter((asset) => asset.classification === "stress-only");
assert.equal(coreAssets.length, 5, "five clips should remain inside the controlled preliminary scope");
assert.equal(stressAssets.length, 3, "three clips should be retained only as stress evidence");

for (const asset of config.assets) {
  assert.equal(asset.mediaLocation, "external");
  assert.equal(asset.annotationStatus, "awaiting-human-annotation");
  assert.equal(asset.visualReviewStatus, "contact-sheet-reviewed");
  assert.equal(asset.width, 1920);
  assert.equal(asset.height, 1080);
  assert.equal(asset.fps, 30);
  assert.equal(Number.isFinite(asset.durationSeconds) && asset.durationSeconds > 0, true);
  assert.equal(Number.isInteger(asset.expectedPeople) && asset.expectedPeople > 0, true);
  assert.equal(Array.isArray(asset.suggestedAnnotationTimestampsSeconds), true);
  assert.equal(asset.suggestedAnnotationTimestampsSeconds.length >= 3, true);
  assert.equal(
    asset.suggestedAnnotationTimestampsSeconds.every(
      (timestamp) =>
        Number.isFinite(timestamp) &&
        timestamp >= 0 &&
        timestamp <= asset.durationSeconds - 0.1,
    ),
    true,
    `${asset.assetId} annotation timestamps must stay at least 0.1 seconds before the source endpoint`,
  );
}

for (const asset of coreAssets) {
  assert.equal(asset.fixedCamera, true);
  assert.equal(asset.expectedPeople <= 15, true);
  assert.deepEqual(asset.exclusionReasons, []);
}

assert.deepEqual(
  new Set(stressAssets.flatMap((asset) => asset.exclusionReasons)),
  new Set([
    "edge-bystander-interference",
    "exceeds-eight-person-limit",
    "camera-motion-and-bystander-interference",
  ]),
);
assert.deepEqual(
  new Set(config.missingAcceptanceCoverage),
  new Set([
    "eight-person-fixed-camera",
    "clear-dancer-crossing",
    "short-occlusion",
    "temporary-exit-and-return",
  ]),
);

const [headerLine, ...dataLines] = worklistText.trim().split(/\r?\n/);
const headers = headerLine.split(",");
const rows = dataLines.map((line) =>
  Object.fromEntries(line.split(",").map((value, index) => [headers[index], value])),
);
assert.equal(rows.length, 8, "annotation worklist must have one row per supplied clip");
assert.deepEqual(
  new Set(rows.map((row) => row.asset_id)),
  new Set(config.assets.map((asset) => asset.assetId)),
);
assert.equal(rows.every((row) => row.annotation_status === "pending"), true);
assert.equal(rows.every((row) => row.visual_review === "contact-sheet-reviewed"), true);

for (const asset of config.assets) {
  const row = rows.find((candidate) => candidate.asset_id === asset.assetId);
  assert.ok(row, `missing worklist row for ${asset.assetId}`);
  assert.equal(row.file_name, asset.fileName);
  assert.equal(row.classification, asset.classification);
  assert.equal(Number(row.expected_people), asset.expectedPeople);
  assert.deepEqual(
    row.key_timestamps_seconds.split("|").map(Number),
    asset.suggestedAnnotationTimestampsSeconds,
  );
}
