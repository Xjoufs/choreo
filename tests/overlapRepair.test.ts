import assert from "node:assert/strict";
import test from "node:test";

import { alignToAnchors, enoughCleanSamples, pickRepairSamples } from "../src/cv/overlapRepair";

type Sample = { id: string; time: number; overlap: number; uprightRatio: number };
const sample = (id: string, time: number, overlap = 0, uprightRatio = 1): Sample => ({ id, time, overlap, uprightRatio });
const pick = (samples: Sample[], limit = 5) => pickRepairSamples(samples, limit, 10, (item) => item).map((item) => item.id);

test("two clean samples are enough; one only counts when there are at most two in total", () => {
  assert.deepEqual([[0, 0], [0, 2], [1, 1], [1, 2], [1, 3], [2, 9]].map(([clean, total]) => enoughCleanSamples(clean, total)),
    [false, false, true, true, false, true]);
});

test("fewer than three candidates are not used for a repair", () => {
  assert.deepEqual(pick([sample("a", 10), sample("b", 11)]), []);
  assert.deepEqual(pick([sample("a", 10), sample("b", 11), sample("c", 12)]), ["a", "b", "c"]);
});

test("upright frames are used alone only when there are three of them", () => {
  const bent = sample("bent", 10, 0, 0.84);
  assert.deepEqual(pick([bent, sample("a", 11, 0.1, 0.85), sample("b", 12, 0.1), sample("c", 13, 0.1)]), ["a", "b", "c"]);
  assert.deepEqual(pick([bent, sample("a", 11, 0.1), sample("b", 12, 0.1)]), ["bent", "a", "b"]);
});

test("less overlap wins, then the time nearest to the representative moment, up to the limit", () => {
  const samples = [sample("late", 14, 0.1), sample("near", 9, 0.1), sample("clear", 20, 0), sample("covered", 10, 0.2)];
  assert.deepEqual(pick(samples), ["clear", "near", "late", "covered"]);
  assert.deepEqual(pick(samples, 2), ["clear", "near"]);
});

test("a value from another moment is shifted by the median move of the anchors seen then", () => {
  const anchors = new Map([[1, 50], [2, 60], [3, 70]]);
  const then = new Map([[1, 48], [3, 60]]);
  assert.equal(alignToAnchors(30, anchors, (id) => then.get(id)), 36);
  assert.equal(alignToAnchors(30, anchors, () => undefined), 30);
});
