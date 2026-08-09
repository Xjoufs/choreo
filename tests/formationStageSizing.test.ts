import assert from "node:assert/strict";

import { getFormationStageSize } from "../src/components/formationStageSizing";

assert.equal(getFormationStageSize(390, 844), 366);
assert.equal(getFormationStageSize(1280, 720), 518.4);
assert.equal(getFormationStageSize(1934, 1216), 760);
assert.equal(getFormationStageSize(10, 844), 0);

console.log("formation stage sizing tests passed");
