import assert from "node:assert/strict";
import test from "node:test";
import { deriveGuidedProjectPhase, deriveGuidedProjectStep } from "../src/workflow/guidedProjectFlow";

test("an empty project without a playable video stays on Video", () => {
  for (const input of [
    { analysisStatus: "idle", hasAnalysis: false },
    { analysisStatus: "success", hasAnalysis: false },
    { analysisStatus: "failed", hasAnalysis: false },
  ] as const) {
    assert.equal(
      deriveGuidedProjectPhase({ hasVideo: false, ...input }),
      "video",
    );
  }
});

test("manual formations remain reachable after reopening without analysis", () => {
  for (const hasVideo of [true, false]) {
    for (const analysisStatus of ["idle", "failed"] as const) {
      const input = { hasVideo, hasFormations: true, hasAnalysis: false, analysisStatus };
      assert.equal(deriveGuidedProjectPhase(input), "review");
    }
  }
});

test("stored analysis remains reachable while its video is missing or loading", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: false,
    hasAnalysis: true,
    analysisStatus: "idle",
  }), "review");
});

test("running analysis keeps its screen even when playback stops being ready", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: false,
    hasAnalysis: true,
    analysisStatus: "running",
  }), "analysis");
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

// 2026-12 盲审 2.10 / 3.7 / 4.1：识别停下来等用户（填人数、点名之间的提示）时状态是 idle，
// 但这一次识别还没结束：页面和步骤条都留在「识别」，不退回视频页，也不跳到检查页。
test("a recognition waiting for the user stays on Analysis, with or without earlier results", () => {
  for (const stored of [false, true]) {
    for (const analysisStatus of ["idle", "success"] as const) {
      const input = { hasVideo: true, analysisStatus, recognitionInFlight: true, hasAnalysis: stored, hasFormations: stored };
      assert.equal(deriveGuidedProjectPhase(input), "analysis");
      assert.equal(deriveGuidedProjectStep(input), "analysis");
    }
  }
});

test("naming borrows the Video page while the step stays on Analysis", () => {
  const input = { hasVideo: true, analysisStatus: "idle", recognitionInFlight: true, hasAnalysis: false } as const;
  assert.equal(deriveGuidedProjectPhase({ ...input, isPreparingVideo: true }), "video");
  assert.equal(deriveGuidedProjectStep(input), "analysis");
});

test("once the recognition ends the step follows what the project has", () => {
  const ended = { hasVideo: true, recognitionInFlight: false } as const;
  assert.equal(deriveGuidedProjectStep({ ...ended, analysisStatus: "idle", hasAnalysis: false }), "video", "cancelled before any result");
  assert.equal(deriveGuidedProjectStep({ ...ended, analysisStatus: "failed", hasAnalysis: false }), "video", "failed before any result");
  assert.equal(deriveGuidedProjectStep({ ...ended, analysisStatus: "idle", hasAnalysis: false, hasFormations: true }), "review", "cancelled a re-run");
  assert.equal(deriveGuidedProjectStep({ ...ended, analysisStatus: "success", hasAnalysis: true }), "review");
});

// 盲审 2.8：已经有队形的项目回「视频与识别」页，页面是视频页，进度仍是项目真实走到的第 3 步。
test("visiting the Video page of a project with results does not reset its step", () => {
  const input = { hasVideo: true, analysisStatus: "success", hasAnalysis: true, hasFormations: true } as const;
  assert.equal(deriveGuidedProjectPhase({ ...input, isPreparingVideo: true }), "video");
  assert.equal(deriveGuidedProjectStep(input), "review");
  assert.equal(deriveGuidedProjectStep({ hasVideo: true, analysisStatus: "idle", hasAnalysis: false }), "video", "a new project is at step 1");
});
