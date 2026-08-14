import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_DANCER_COLOR,
  applyDancerColor,
  dancerDisplayColor,
} from "../src/utils/dancerAppearance";
import type { Formation } from "../src/types/formation";

function formation(id: string, colors: Array<string | undefined>): Formation {
  return {
    formationId: id,
    name: id,
    videoTime: 0,
    dancers: colors.map((color, index) => ({
      id: index + 1,
      name: String(index + 1),
      x: 20 + index * 20,
      y: 50,
      color,
    })),
    isAIGenerated: false,
    isManuallyEdited: false,
  };
}

test("missing, blank, and invalid colors use one default blue", () => {
  for (const color of [undefined, "", "blue", "#123", "#GG0000"]) {
    assert.equal(
      dancerDisplayColor({ id: 1, name: "1", x: 50, y: 50, color }),
      DEFAULT_DANCER_COLOR,
    );
  }
  assert.equal(DEFAULT_DANCER_COLOR, "#2F80ED");
});

test("valid six-digit colors are normalized and retained", () => {
  assert.equal(
    dancerDisplayColor({ id: 1, name: "1", x: 50, y: 50, color: "#00a6a6" }),
    "#00A6A6",
  );
});

test("one dancer color applies across formations without replacing unrelated objects", () => {
  const first = formation("f-1", [undefined, undefined]);
  const second = formation("f-2", [undefined, "#EB5757"]);
  const formations = [first, second];

  const updated = applyDancerColor(formations, 1, "#00a6a6");

  assert.notEqual(updated, formations);
  assert.equal(updated[0].dancers[0].color, "#00A6A6");
  assert.equal(updated[1].dancers[0].color, "#00A6A6");
  assert.equal(updated[0].dancers[1], first.dancers[1]);
  assert.equal(updated[1].dancers[1], second.dancers[1]);
  assert.equal(applyDancerColor(updated, 1, "#00A6A6"), updated);
  assert.equal(applyDancerColor(formations, 1, "not-a-color"), formations);
  assert.equal(applyDancerColor(formations, 99, "#00A6A6"), formations);
});
