import assert from "node:assert/strict";
import test from "node:test";
import { deriveGuidedProjectPhase } from "../src/workflow/guidedProjectFlow";

test("a project without a playable video stays on Video", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: false,
      analysisStatus: "idle",
      hasAnalysis: false,
    }),
    "video",
  );
});

test("a running analysis owns the full Analysis screen", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: true,
      analysisStatus: "running",
      hasAnalysis: false,
    }),
    "analysis",
  );
});

test("a completed or restored analysis opens Review", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: true,
      analysisStatus: "idle",
      hasAnalysis: true,
    }),
    "review",
  );
});

test("a failed analysis returns to Video with recovery actions", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: true,
      analysisStatus: "failed",
      hasAnalysis: false,
    }),
    "video",
  );
});
