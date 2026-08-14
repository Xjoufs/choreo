import assert from "node:assert/strict";
import test from "node:test";

import { toggleExpandedPreviewFormation } from "../src/components/workflow/reviewPresentation";

test("preview disclosure expands, collapses, and moves between formations", () => {
  assert.equal(toggleExpandedPreviewFormation(null, "formation-1"), "formation-1");
  assert.equal(toggleExpandedPreviewFormation("formation-1", "formation-1"), null);
  assert.equal(
    toggleExpandedPreviewFormation("formation-1", "formation-2"),
    "formation-2",
  );
});
