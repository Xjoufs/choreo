import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(path, "utf8");
}

test("guided project screen composes exactly one phase-specific surface", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");

  assert.match(source, /deriveGuidedProjectPhase/);
  assert.equal(source.match(/<VideoStep\b/g)?.length, 1);
  assert.equal(source.match(/<AnalysisStep\b/g)?.length, 1);
  assert.equal(source.match(/<ReviewStep\b/g)?.length, 1);
  assert.match(source, /phase === "video"[\s\S]*?<VideoStep/);
  assert.match(source, /phase === "analysis"[\s\S]*?<AnalysisStep/);
  assert.match(source, /phase === "review"[\s\S]*?<ReviewStep/);
  assert.doesNotMatch(source, /<FormationEditor\b/);
});

test("workflow step components and project menu exist", () => {
  for (const name of [
    "VideoStep",
    "AnalysisStep",
    "ReviewStep",
    "WorkflowProgress",
    "ProjectOverflowMenu",
  ]) {
    assert.equal(existsSync(`src/components/workflow/${name}.tsx`), true);
  }
});

test("workflow progress and project menu expose accessible compact controls", () => {
  const progress = read("src/components/workflow/WorkflowProgress.tsx");
  const menu = read("src/components/workflow/ProjectOverflowMenu.tsx");

  assert.match(progress, /accessibilityRole="progressbar"/);
  assert.match(progress, /accessibilityValue=/);
  assert.match(menu, /name="more-horizontal"/);
  assert.match(menu, /accessibilityState=\{\{ expanded \}\}/);
  assert.match(menu, /minWidth:\s*44/);
  assert.match(menu, /minHeight:\s*44/);
});

test("review primary UI is bounded to review issues rather than raw tracks", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");

  assert.doesNotMatch(source, /identityBreaks\.map/);
  assert.doesNotMatch(source, /unassignedTracks\.map/);
  assert.doesNotMatch(source, /trackId/);
  assert.doesNotMatch(source, /未绑定轨迹/);
  assert.match(source, /reviewIssues/);
  assert.match(source, /issue\.status === "open"/);
});

test("preview review remains read-only until explicit application", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");

  assert.match(source, /pendingApplication\s*\?\s*\(/);
  assert.match(source, /使用这些队形/);
  assert.match(source, /onPress=\{onApplyAnalysis\}/);
  assert.match(source, /:\s*\([\s\S]*?<FormationTimeline/);
});

test("analysis progress does not present a fabricated completion percentage", () => {
  const source = read("src/components/workflow/AnalysisStep.tsx");

  assert.match(source, /accessibilityRole="progressbar"/);
  assert.doesNotMatch(source, /width:\s*"\d+%"/);
});

test("video relink commits only a successful picker result", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const relinkStart = source.indexOf("const relinkVideo");
  const relinkEnd = source.indexOf("const handleCalibrationPoint", relinkStart);
  const relink = source.slice(relinkStart, relinkEnd);

  assert.ok(relinkStart >= 0 && relinkEnd > relinkStart);
  assert.match(relink, /result\.status !== "success"/);
  assert.ok(relink.indexOf("result.status") < relink.indexOf("SET_VIDEO_INFO"));
  assert.ok(relink.indexOf("SET_VIDEO_INFO") < relink.indexOf("SET_VIDEO_STATUS"));
  assert.ok(relink.indexOf("SET_VIDEO_STATUS") < relink.indexOf("SET_VIDEO_ERROR"));
});

test("manual creation selects one formation before immediate navigation", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const createStart = source.indexOf("const createManualFormation");
  const createEnd = source.indexOf("const relinkVideo", createStart);
  const creation = source.slice(createStart, createEnd);

  assert.ok(createStart >= 0 && createEnd > createStart);
  assert.match(creation, /isManuallyEdited:\s*true/);
  assert.ok(creation.indexOf("ADD_FORMATION") < creation.indexOf("SET_SELECTED_FORMATION_ID"));
  assert.ok(creation.indexOf("SET_SELECTED_FORMATION_ID") < creation.indexOf("openFormation"));
});

test("formation timeline navigates only from normal card press", () => {
  const source = read("src/components/FormationTimeline.tsx");

  assert.match(source, /onFormationPress\?:\s*\(formationId: string\) => void/);
  assert.match(source, /if \(isMultiSelectMode\)[\s\S]*?else \{[\s\S]*?SET_SELECTED_FORMATION_ID[\s\S]*?onFormationPress\?\.\(formationId\)/);
  assert.doesNotMatch(source, /handleLongPress[\s\S]{0,350}onFormationPress/);
});
