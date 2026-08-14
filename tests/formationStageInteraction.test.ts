import assert from "node:assert/strict";
import test from "node:test";

import { nativePagePointToNormalizedStage } from "../src/utils/stageCoords";

const layout = { x: 100, y: 150, width: 200, height: 400 };

test("an iOS-shaped center touch resolves without client coordinates", () => {
  assert.deepEqual(
    nativePagePointToNormalizedStage(200, 350, layout),
    { x: 0.5, y: 0.5 },
  );
});

test("native touches outside the measured stage are rejected", () => {
  assert.equal(nativePagePointToNormalizedStage(99, 350, layout), null);
  assert.equal(nativePagePointToNormalizedStage(200, 551, layout), null);
  assert.equal(
    nativePagePointToNormalizedStage(200, 350, { ...layout, width: 0 }),
    null,
  );
});
