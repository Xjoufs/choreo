import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = JSON.parse(
  await readFile(new URL("../docs/native-pose-evaluation-config.json", import.meta.url), "utf8"),
);
const results = JSON.parse(
  await readFile(new URL("../docs/native-pose-evaluation-results.json", import.meta.url), "utf8"),
);

assert.equal(config.cases.length, 10, "native evaluation must contain exactly ten fixed cases");
assert.equal(new Set(config.cases.map((item) => item.caseId)).size, 10, "case ids must be unique");
assert.equal(
  config.cases.every((item) =>
    item.fixedCamera === true &&
    item.mediaLocation === "external" &&
    item.status === "awaiting-external-assets" &&
    item.expectedPeople >= 1 &&
    item.expectedPeople <= 8,
  ),
  true,
  "cases must keep media external and respect the eight-person acceptance limit",
);

const scenarios = new Set(config.cases.flatMap((item) => item.coverage));
for (const required of [
  "stable-formation",
  "lateral-motion",
  "dancer-crossing",
  "short-occlusion",
  "out-of-frame",
  "count-variation",
  "scale-variation",
]) {
  assert.equal(scenarios.has(required), true, `missing required coverage: ${required}`);
}

assert.equal(results.runs.length, 0, "repository must not ship fabricated engine runs");
assert.equal(results.decision.status, "insufficient-evidence", "empty evidence cannot select an engine");
