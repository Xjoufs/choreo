import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);

function read(path) {
  return readFileSync(path, "utf8");
}

function loadAnalysisStepExports() {
  const filename = ".tmp-tests/guided-workflow/src/components/workflow/AnalysisStep.js";
  const module = { exports: {} };
  const stubs = {
    "@expo/vector-icons": { Feather: () => null },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "react-native": {
      ActivityIndicator: () => null,
      Pressable: () => null,
      StyleSheet: { create: (styles) => styles },
      Text: () => null,
      View: () => null,
    },
    "../../constants/theme": {
      STUDIO_COLORS: {},
      STUDIO_RADIUS: {},
      STUDIO_SPACE: {},
    },
    "../../state/useChoreography": {
      useChoreography: () => ({ state: { videoInfo: null } }),
    },
  };
  vm.runInNewContext(read(filename), {
    exports: module.exports,
    module,
    require: (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      throw new Error(`Unexpected AnalysisStep dependency: ${specifier}`);
    },
  }, { filename });
  return module.exports;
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

test("review acceptance resolves non-identity issues without a dancer payload", () => {
  const { resolveReviewIssue } = require(
    "../.tmp-tests/guided-workflow/src/state/formationReview.js",
  );

  for (const reason of ["low-confidence", "missing-dancer"]) {
    const item = {
      dancers: [{ id: 1, name: "1", x: 20, y: 30 }],
      needsReview: true,
      reviewIssues: [{
        issueId: `issue-${reason}`,
        dancerId: 1,
        startTime: 1,
        endTime: 2,
        reason,
        confidence: 0.3,
        sourceTrackIds: [],
        status: "open",
      }],
    };
    const resolved = resolveReviewIssue(item, { issueId: `issue-${reason}` });
    assert.equal(resolved.reviewIssues[0].status, "resolved");
    assert.equal(resolved.needsReview, false);
    assert.deepEqual(resolved.dancers, item.dancers);
  }
});

test("identity correction passes only a valid candidate dancer payload", () => {
  const { resolveReviewIssue } = require(
    "../.tmp-tests/guided-workflow/src/state/formationReview.js",
  );
  const item = {
    dancers: [
      { id: 1, name: "1", x: 20, y: 30 },
      { id: 2, name: "2", x: 80, y: 70 },
    ],
    needsReview: true,
    isManuallyEdited: false,
    reviewIssues: [{
      issueId: "identity-issue",
      dancerId: 1,
      startTime: 1,
      endTime: 2,
      reason: "identity-ambiguous",
      confidence: 0.4,
      candidateDancerIds: [1, 2],
      sourceTrackIds: [],
      status: "open",
    }],
  };

  const corrected = resolveReviewIssue(item, {
    issueId: "identity-issue",
    dancerId: 2,
  });
  assert.equal(corrected.reviewIssues[0].status, "resolved");
  assert.deepEqual(
    corrected.dancers.map(({ id, x, y }) => ({ id, x, y })),
    [{ id: 1, x: 80, y: 70 }, { id: 2, x: 20, y: 30 }],
  );
});

test("review buttons keep acceptance payload-free and candidates explicit", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");

  assert.match(source, /accessibilityLabel="接受当前判断"[\s\S]*?onPress=\{\(\) => onResolve\(\)\}/);
  assert.match(source, /accessibilityLabel=\{`更正为舞者 \$\{candidate\}`\}[\s\S]*?onPress=\{\(\) => onResolve\(candidate\)\}/);
});

test("analysis progress does not present a fabricated completion percentage", () => {
  const source = read("src/components/workflow/AnalysisStep.tsx");

  assert.match(source, /accessibilityRole="progressbar"/);
  assert.doesNotMatch(source, /width:\s*"\d+%"/);
});

test("running analysis metrics never reuse a stored analysis result", () => {
  const { deriveRunningAnalysisMetrics } = loadAnalysisStepExports();
  const metrics = deriveRunningAnalysisMetrics({
    sampledFrames: 240,
    expectedPeople: 8,
  });

  assert.deepEqual(
    { ...metrics },
    {
      sampledFrames: "分析完成后显示",
      detectedSlots: "分析完成后显示",
    },
  );
  const guided = read("src/screens/GuidedProjectEditor.tsx");
  assert.doesNotMatch(guided, /autoAnalysis\?\.frames\.length/);
  assert.doesNotMatch(guided, /autoAnalysis\?\.expectedPeople/);
});

test("video relink commits only a successful picker result", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const relinkStart = source.indexOf("const relinkVideo");
  const relinkEnd = source.indexOf("const handleCalibrationPoint", relinkStart);
  const relink = source.slice(relinkStart, relinkEnd);

  assert.ok(relinkStart >= 0 && relinkEnd > relinkStart);
  assert.match(relink, /const result = await pickVideo\(\);\s*if \(result\.status !== "success"\) return;/);
  const beforeSuccessGuard = relink.slice(0, relink.indexOf("if (result.status"));
  assert.doesNotMatch(beforeSuccessGuard, /choreoDispatch/);
  assert.ok(relink.indexOf("result.status") < relink.indexOf("SET_VIDEO_INFO"));
  assert.ok(relink.indexOf("SET_VIDEO_INFO") < relink.indexOf("SET_VIDEO_STATUS"));
  assert.ok(relink.indexOf("SET_VIDEO_STATUS") < relink.indexOf("SET_VIDEO_ERROR"));
});

test("manual creation delegates the single selection and navigation sequence", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const openStart = source.indexOf("const openFormation");
  const createStart = source.indexOf("const createManualFormation");
  const createEnd = source.indexOf("const relinkVideo", createStart);
  const open = source.slice(openStart, createStart);
  const creation = source.slice(createStart, createEnd);

  assert.ok(openStart >= 0 && createStart > openStart && createEnd > createStart);
  assert.ok(open.indexOf("SET_SELECTED_FORMATION_ID") < open.indexOf("router.push"));
  assert.match(creation, /isManuallyEdited:\s*true/);
  assert.doesNotMatch(creation, /SET_SELECTED_FORMATION_ID/);
  assert.ok(creation.indexOf("ADD_FORMATION") < creation.indexOf("openFormation"));
});

test("formation timeline navigates only from normal card press", () => {
  const source = read("src/components/FormationTimeline.tsx");
  const handlerStart = source.indexOf("const handleCardPress");
  const handlerEnd = source.indexOf("const handleLongPress", handlerStart);
  const handler = source.slice(handlerStart, handlerEnd);
  const multiSelectBranch = handler.slice(0, handler.indexOf("} else {"));

  assert.match(source, /onFormationPress\?:\s*\(formationId: string\) => void/);
  assert.doesNotMatch(multiSelectBranch, /onFormationPress/);
  assert.match(handler, /else \{[\s\S]*?SET_SELECTED_FORMATION_ID[\s\S]*?onFormationPress\?\.\(formationId\)/);
  assert.doesNotMatch(source, /handleLongPress[\s\S]{0,350}onFormationPress/);
});
