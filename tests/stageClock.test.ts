import assert from "node:assert/strict";
import test from "node:test";

import { advanceStageClock } from "../src/utils/stageClock";

test("paused clock keeps previous time and updates lastTickMs", () => {
  assert.deepEqual(advanceStageClock(12.5, 1000, 3500, false, 60), {
    time: 12.5,
    lastTickMs: 3500,
  });
});

test("playing clock advances by elapsed seconds when within maxStepSec", () => {
  const next = advanceStageClock(10, 1000, 1040, true, 60);
  assert.ok(Math.abs(next.time - 10.04) < 1e-9);
  assert.equal(next.lastTickMs, 1040);
});

test("playing clock caps each step to maxStepSec (default 0.1s)", () => {
  const next = advanceStageClock(10, 1000, 15000, true, 60);
  assert.ok(Math.abs(next.time - 10.1) < 1e-9);
  assert.equal(next.lastTickMs, 15000);

  const custom = advanceStageClock(10, 1000, 15000, true, 60, 0.25);
  assert.ok(Math.abs(custom.time - 10.25) < 1e-9);
  assert.equal(custom.lastTickMs, 15000);
});

test("playing clock does not advance past duration", () => {
  assert.deepEqual(advanceStageClock(59.96, 1000, 1100, true, 60), {
    time: 60,
    lastTickMs: 1100,
  });
  assert.deepEqual(advanceStageClock(0, 1000, 1050, true, 0), {
    time: 0,
    lastTickMs: 1050,
  });
});

test("clock moving backwards (nowMs < lastTickMs) is treated as a 0-second step", () => {
  assert.deepEqual(advanceStageClock(8.2, 2000, 1500, true, 60), {
    time: 8.2,
    lastTickMs: 1500,
  });
});
