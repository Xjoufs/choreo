import assert from "node:assert/strict";
import test from "node:test";

import {
  easeOutCubic,
  hasDancerMovement,
  interpolateDancers,
  overlayDancerPositions,
} from "../src/components/motion/dancerTween";
import type { FormationDancer } from "../src/types/formation";

const dancer = (id: number, x: number, y: number, extra: Partial<FormationDancer> = {}): FormationDancer =>
  ({ id, name: String(id), x, y, ...extra }) as FormationDancer;

test("easing starts at 0, ends at 1 and clamps outside the range", () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.equal(easeOutCubic(-1), 0);
  assert.equal(easeOutCubic(2), 1);
  assert.ok(easeOutCubic(0.5) > 0.5, "ease-out moves fastest at the start");
});

test("shared dancers move between formations; new dancers appear at their target", () => {
  const from = [dancer(1, 10, 20), dancer(2, 50, 50)];
  const to = [dancer(1, 30, 60), dancer(3, 80, 80)];

  const halfway = interpolateDancers(from, to, 0.5);
  assert.deepEqual(halfway.map(d => [d.id, d.x, d.y]), [[1, 20, 40], [3, 80, 80]]);
  assert.equal(interpolateDancers(from, to, 1), to, "a finished tween returns the target unchanged");
  assert.deepEqual(interpolateDancers(from, to, 0).map(d => [d.x, d.y]), [[10, 20], [80, 80]]);
});

test("movement detection ignores identical positions, metadata and removed dancers", () => {
  const base = [dancer(1, 10, 20), dancer(2, 50, 50)];
  assert.equal(hasDancerMovement(base, base.map(d => ({ ...d }))), false);
  assert.equal(hasDancerMovement(base, [dancer(1, 10, 20, { color: "#EB5757" })]), false);
  assert.equal(hasDancerMovement(base, [dancer(1, 10, 20), dancer(2, 50, 50.5)]), true);
  assert.equal(hasDancerMovement([], base), false, "first render has nothing to animate from");
});

test("animated positions never hide a rename or color change made during the tween", () => {
  const target = [dancer(1, 30, 60, { name: "Ann", color: "#EB5757" }), dancer(2, 70, 40)];
  const frame = [dancer(1, 20, 40), dancer(2, 70, 40)];
  const shown = overlayDancerPositions(target, frame);
  assert.deepEqual(shown[0], { ...target[0], x: 20, y: 40 });
  assert.equal(shown[1], target[1], "unmoved dancers keep their object identity for memoized markers");
});
