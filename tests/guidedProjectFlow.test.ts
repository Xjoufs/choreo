import assert from "node:assert/strict";
import test from "node:test";
import { deriveGuidedProjectPhase } from "../src/workflow/guidedProjectFlow";

test("a project without a playable video stays on Video", () => {
  for (const input of [
    { analysisStatus: "idle", hasAnalysis: false },
    { analysisStatus: "running", hasAnalysis: false },
    { analysisStatus: "success", hasAnalysis: false },
    { analysisStatus: "idle", hasAnalysis: true },
  ] as const) {
    assert.equal(
      deriveGuidedProjectPhase({ hasVideo: false, ...input }),
      "video",
    );
  }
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

test("a running analysis takes precedence over stored analysis", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: true,
      analysisStatus: "running",
      hasAnalysis: true,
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

test("a successful analysis opens Review before it is stored", () => {
  assert.equal(
    deriveGuidedProjectPhase({
      hasVideo: true,
      analysisStatus: "success",
      hasAnalysis: false,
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
