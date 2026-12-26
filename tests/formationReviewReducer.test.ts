import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { importProjectJSON } from "../src/services/projectStorage";
import { choreographyReducer, type ChoreographyState } from "../src/state/ChoreographyContext";
import type { Formation } from "../src/types/formation";

const pendingFormation: Formation = {
  formationId: "f-1",
  name: "Formation 1",
  videoTime: 2,
  dancers: [
    {
      id: 1,
      name: "Alice",
      x: 30,
      y: 80,
      depthLayer: "front",
      depthUncertain: false,
      trackId: "track-a",
      trackingState: "tracked",
      identityConfidence: 0.8,
    },
    {
      id: 2,
      name: "Bob",
      x: 70,
      y: 60,
      depthLayer: "back",
      depthUncertain: true,
      trackId: "track-b",
      trackingState: "reacquired",
      identityConfidence: 0.48,
    },
  ],
  isAIGenerated: true,
  isManuallyEdited: false,
  needsReview: true,
};

function createState(): ChoreographyState {
  const segment = {
    segmentId: "segment-1",
    startTime: 1,
    endTime: 3,
    representativeTime: 2,
    confidence: 0.6,
    lowConfidence: true,
    needsReview: true,
    identityBreaks: [],
    expectedPeople: 2,
    detectedPeople: 2,
    sourceFrameTimestamps: [1, 2, 3],
    dancers: pendingFormation.dancers,
    linkedFormationId: "f-1",
  };

  return {
    projectId: "test-project",
    projectCreatedAt: "2026-09-08T00:00:00Z",
    revision: 0,
    savedRevision: 0,
    sourceRevision: 0,
    activeAnalysisRequestId: null,
    analysisPreview: null,
    reviewSource: "current",
    choreography: {
      title: "Test",
      formations: [pendingFormation],
    },
    videoInfo: null,
    videoStatus: "none",
    videoError: undefined,
    calibration: null,
    selectedFormationId: "f-1",
    autoAnalysis: {
      engine: "coreml",
      platform: "ios",
      model: "test",
      sampleFps: 1,
      expectedPeople: 2,
      processedAt: "2026-08-08T00:00:00.000Z",
      applicationStatus: "applied",
      frames: [],
      segments: [segment],
      formations: [pendingFormation],
      formationTransitions: [],
    },
    formationTransitions: [],
    formationEditHistoryPast: [],
    formationEditHistoryFuture: [],
  };
}

test("dancer color updates every linked surface in one undoable edit", () => {
  const state = createState();

  const updated = choreographyReducer(state, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 1, color: "#00a6a6" },
  });

  assert.equal(updated.choreography.formations[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.autoAnalysis?.formations[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.autoAnalysis?.segments[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.formationEditHistoryPast.length, 1);

  const undone = choreographyReducer(updated, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].dancers[0].color, undefined);
  assert.equal(undone.autoAnalysis?.formations[0].dancers[0].color, undefined);
  assert.equal(undone.autoAnalysis?.segments[0].dancers[0].color, undefined);

  const invalid = choreographyReducer(state, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 1, color: "blue" },
  });
  assert.equal(invalid, state);

  const missing = choreographyReducer({ ...state, autoAnalysis: null }, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 99, color: "#00A6A6" },
  });
  assert.equal(missing.formationEditHistoryPast.length, 0);
  assert.equal(missing.choreography.formations, state.choreography.formations);
});

test("empty auto analysis is a reference-preserving no-op", () => {
  const state = createState();
  const emptyAnalysis = {
    ...state.autoAnalysis!,
    applicationStatus: "preview" as const,
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  };

  assert.equal(choreographyReducer(state, {
    type: "APPLY_AUTO_FORMATION_ANALYSIS",
    payload: emptyAnalysis,
  }), state);
  assert.equal(choreographyReducer(state, {
    type: "APPLY_AUTO_FORMATION_ANALYSIS",
    payload: emptyAnalysis,
    replaceExisting: true,
  }), state);
});

test("confirming a formation clears its flag on every linked surface ", () => {
  const state = createState();
  const confirmed = choreographyReducer(state, {
    type: "CONFIRM_FORMATION_REVIEW",
    payload: "f-1",
  });

  assert.equal(confirmed.choreography.formations[0].needsReview, false);
  assert.equal(confirmed.autoAnalysis?.formations[0].needsReview, false);
  assert.equal(confirmed.autoAnalysis?.segments[0].needsReview, false);
  // 确认不挪人；只是「位置没把握」的圈跟着去掉（主人 2026-12-25，见下面那条测试）。
  assert.deepEqual(confirmed.choreography.formations[0].dancers,
    state.choreography.formations[0].dancers.map((dancer) => ({ ...dancer, depthUncertain: false })));
  const undone = choreographyReducer(confirmed, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].needsReview, true);
  assert.equal(undone.autoAnalysis?.segments[0].needsReview, true);
});

// 2026-11-19：原来导入时会给「待确认、但没有复核问题」的队形补一个 legacy 问题（复核页显示「标记：legacy」）。
test("an imported pending formation keeps its plain flag, and retired issue fields are dropped", () => {
  const stored = {
    version: "0.1.0",
    project: { title: "Pending", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
    formations: [{ ...pendingFormation, reviewIssues: [], unassignedTracks: [] }],
    formationMarkers: [],
    autoAnalysis: {
      ...createState().autoAnalysis!,
      segments: [{ ...createState().autoAnalysis!.segments[0], reviewIssues: [{ issueId: "old", reason: "legacy", status: "open" }] }],
      formations: [{ ...pendingFormation, reviewIssues: [], unassignedTracks: [] }],
    },
  };
  const imported = importProjectJSON(JSON.stringify(stored));
  assert.ok(imported);
  for (const item of [imported.formations[0], imported.autoAnalysis!.formations[0], imported.autoAnalysis!.segments[0]]) {
    assert.equal(item.needsReview, true);
    assert.equal("reviewIssues" in item, false);
    assert.equal("unassignedTracks" in item, false);
    assert.equal("identityBreaks" in item, false);
  }
  const confirmedFormation = { ...pendingFormation, needsReview: false };
  const roundTrip = importProjectJSON(JSON.stringify({ ...stored, formations: [confirmedFormation] }));
  assert.equal(roundTrip?.formations[0].needsReview, false, "a confirmed formation stays confirmed");
});

test("guided confirmation clears a pending formation and a pending transition", () => {
  const state = createState();
  state.choreography.formations = [{
    ...state.choreography.formations[0],
    needsReview: true,
  }];
  state.formationTransitions = [{
    transitionId: "transition-1",
    fromFormationId: "f-1",
    toFormationId: "f-2",
    startTime: 2,
    endTime: 4,
    duration: 2,
    confidence: 0.5,
    needsReview: true,
  }];

  const formationConfirmed = choreographyReducer(state, {
    type: "CONFIRM_FORMATION_REVIEW",
    payload: "f-1",
  });
  const transitionConfirmed = choreographyReducer(formationConfirmed, {
    type: "CONFIRM_TRANSITION_REVIEW",
    payload: "transition-1",
  });

  assert.equal(formationConfirmed.choreography.formations[0].needsReview, false);
  assert.equal(transitionConfirmed.formationTransitions[0].needsReview, false);
  const guided = readFileSync(
    path.resolve(process.cwd(), "src/screens/GuidedProjectEditor.tsx"),
    "utf8",
  );
  assert.match(guided, /type: "CONFIRM_FORMATION_REVIEW"/);
  assert.match(guided, /type: "CONFIRM_TRANSITION_REVIEW"/);
});

// 主人 2026-12-25 分两次定（盲审第五轮 4.6；第六轮 1.3、4.11）：确认过的队形不再标「位置没把握」。
// 先定的是「人摆过并确认之后去掉这个圈」；当天又定：只点了「正确」、没动手摆过的队形，圈也全部去掉。
// 没变的一条：只摆过、没确认的，圈还在（亲手改过不算确认）。
test("位置没把握的圈：队形点过「正确」就全部去掉；只摆过没确认的还在", () => {
  const base = createState();
  // 这个队形存着两份站位（标准队形、原始站位），两份里 2 号都带着圈；1 号也带一个，他没被人摆过。
  const ringed: Formation = {
    ...pendingFormation,
    dancers: pendingFormation.dancers.map((dancer) => ({ ...dancer, depthUncertain: true })),
    rawDancers: pendingFormation.dancers.map((dancer) => ({ ...dancer, x: dancer.x + 3, depthUncertain: true })),
  };
  const state: ChoreographyState = {
    ...base,
    choreography: { ...base.choreography, formations: [ringed] },
    autoAnalysis: { ...base.autoAnalysis!, formations: [ringed] },
  };
  const rings = (formation: Formation) => [
    formation.dancers.filter((d) => d.depthUncertain).map((d) => d.id),
    (formation.rawDancers ?? []).filter((d) => d.depthUncertain).map((d) => d.id),
  ];
  const shown = (next: ChoreographyState) => rings(next.choreography.formations[0]);
  const drag = (from: ChoreographyState, id: number, x: number, y: number) => choreographyReducer(from, { type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId: "f-1", dancers: from.choreography.formations[0].dancers.map((d) => d.id === id ? { ...d, x, y } : d) } });
  const confirm = (from: ChoreographyState) => choreographyReducer(from, { type: "CONFIRM_FORMATION_REVIEW", payload: "f-1" });
  assert.deepEqual(shown(state), [[1, 2], [1, 2]], "fixture: 两个人都带着圈，队形待确认");

  // 只点「正确」、谁也没摆过：圈全部去掉，标准队形和原始站位两种看法里都没有。
  const settled = confirm(state);
  assert.deepEqual(shown(settled), [[], []]);
  assert.equal(settled.choreography.formations[0].needsReview, false);
  assert.deepEqual(rings(settled.autoAnalysis!.formations[0]), [[], []], "识别结果里的那一份一样（预览里看的就是它）");
  // 位置一个都没动。
  assert.deepEqual(settled.choreography.formations[0].dancers.map((d) => [d.x, d.y]), ringed.dancers.map((d) => [d.x, d.y]));
  // 只摆过、没确认：圈还在（亲手改过不算确认）。
  const dragged = drag(state, 2, 64, 52);
  assert.deepEqual(shown(dragged)[0], [1, 2]);
  assert.equal(dragged.choreography.formations[0].needsReview, true);
  // 摆过再确认：也是全部去掉。
  assert.deepEqual(shown(confirm(dragged)), [[], []]);
  // 撤销确认：圈回来。
  assert.deepEqual(shown(choreographyReducer(settled, { type: "UNDO_FORMATION_EDIT" })), [[1, 2], [1, 2]]);

  // 还没采用的识别结果（预览）里点「正确」：看的是预览那一份，圈同样去掉；作品里的不受影响。
  const previewing: ChoreographyState = {
    ...state, reviewSource: "preview",
    analysisPreview: { ...base.autoAnalysis!, applicationStatus: "preview", formations: [ringed] },
  };
  const inPreview = choreographyReducer(previewing, { type: "CONFIRM_FORMATION_REVIEW", payload: "f-1", target: { source: "preview" } });
  assert.deepEqual(rings(inPreview.analysisPreview!.formations[0]), [[], []]);
  assert.equal(inPreview.analysisPreview!.formations[0].needsReview, false);
  assert.deepEqual(shown(inPreview), [[1, 2], [1, 2]]);
});

// 不用确认的队形（识别时就没标待确认）里的圈不归上面这条管：照旧，人去挪了谁，谁的圈去掉。
test("位置没把握的圈：不用确认的队形里，挪了谁就去掉谁的", () => {
  const base = createState();
  const settled: Formation = { ...pendingFormation, needsReview: false,
    dancers: pendingFormation.dancers.map((dancer) => ({ ...dancer, depthUncertain: true })) };
  const state: ChoreographyState = { ...base, choreography: { ...base.choreography, formations: [settled] } };
  const moved = choreographyReducer(state, { type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId: "f-1", dancers: settled.dancers.map((d) => d.id === 2 ? { ...d, x: 64, y: 52 } : d) } });
  assert.deepEqual(moved.choreography.formations[0].dancers.map((d) => [d.id, d.depthUncertain]), [[1, true], [2, false]]);
});

// 盲审第六轮 3.3：「整支舞都去掉」1 号以后，检查页的黄字还写「1、6 号当时在画面里明显变矮…」。
// 人离开队形以后，这个队形的待确认原因里不再点他的名；点了名的原因，人都不在了就整条去掉。
test("去掉人以后，待确认原因里不再提他", () => {
  const base = createState();
  const formation: Formation = {
    ...pendingFormation,
    dancers: [...pendingFormation.dancers, { id: 3, name: "3", x: 50, y: 40 }],
    reviewReasons: [
      { kind: "posture", dancerIds: [1, 3] },
      { kind: "occluded", dancerIds: [1], wholeDancerIds: [1], whole: true },
      { kind: "shape", dancerIds: [] },
    ],
  };
  const state: ChoreographyState = { ...base, choreography: { ...base.choreography, formations: [formation] } };
  const without = (from: ChoreographyState, id: number, type: "REFIT_FORMATIONS" | "UPDATE_FORMATION_DANCERS") => {
    const dancers = from.choreography.formations[0].dancers.filter((dancer) => dancer.id !== id);
    return choreographyReducer(from, type === "REFIT_FORMATIONS"
      ? { type, payload: { patches: [{ formationId: "f-1", dancers }] } }
      : { type, payload: { formationId: "f-1", dancers } });
  };
  const reasons = (next: ChoreographyState) => next.choreography.formations[0].reviewReasons;

  for (const type of ["REFIT_FORMATIONS", "UPDATE_FORMATION_DANCERS"] as const) {
    const removed = without(state, 1, type);
    assert.deepEqual(reasons(removed), [{ kind: "posture", dancerIds: [3] }, { kind: "shape", dancerIds: [] }],
      `${type}: 1 号的名字去掉；只说他一个人的那条整条去掉；不点名的那条不动`);
    assert.equal(removed.choreography.formations[0].needsReview, true, "还是待确认：别的原因还在");
    assert.deepEqual(reasons(choreographyReducer(removed, { type: "UNDO_FORMATION_EDIT" })), formation.reviewReasons, "撤销：原因回来");
  }
  // 只是挪了人、没人离开：原因原样（同一个数组）。
  const moved = choreographyReducer(state, { type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId: "f-1", dancers: formation.dancers.map((dancer) => dancer.id === 1 ? { ...dancer, x: 35 } : dancer) } });
  assert.equal(reasons(moved), formation.reviewReasons);
});


// 盲审第十轮 4.2：没人点过「正确」的队形也写着绿色「已确认」。有没有人点过，只看 confirmed 这一项。
test("只有点了「正确」才记成有人确认过：能撤销重做，存盘和 .dance 带着走，旧作品分不出来就不写", () => {
  const state = createState();
  const confirmed = choreographyReducer(state, { type: "CONFIRM_FORMATION_REVIEW", payload: "f-1" });
  assert.equal(confirmed.choreography.formations[0].confirmed, true);
  assert.equal(confirmed.autoAnalysis?.formations[0].confirmed, true, "识别结果那一份也记：还没采用时页面看的是它");
  const undone = choreographyReducer(confirmed, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].confirmed, undefined);
  assert.equal(choreographyReducer(undone, { type: "REDO_FORMATION_EDIT" }).choreography.formations[0].confirmed, true);

  const reopen = (formation: object) => importProjectJSON(JSON.stringify({
    version: "0.1.0", project: { title: "Seen", bpm: 120, timeSignature: "4/4", dancerCount: 2 }, formations: [formation], formationMarkers: [],
  }))!.formations[0];
  assert.equal(reopen(confirmed.choreography.formations[0]).confirmed, true);
  assert.equal("confirmed" in reopen({ ...pendingFormation, needsReview: false }), false, "旧作品：不待确认，但分不出有没有人点过");
  assert.equal("confirmed" in reopen({ ...pendingFormation, needsReview: true, confirmed: true }), false, "待确认的不会同时是确认过的");
  assert.equal("confirmed" in reopen({ ...pendingFormation, needsReview: false, confirmed: "yes" }), false);
});

test("点过「正确」以后：自己拖一下还算；软件重新排的站位（增减人、换摆法、用此刻替换）不再算，也不标待确认", () => {
  const confirmed = choreographyReducer(createState(), { type: "CONFIRM_FORMATION_REVIEW", payload: "f-1" });
  const dancers = confirmed.choreography.formations[0].dancers.map((dancer) => dancer.id === 1 ? { ...dancer, x: 35 } : dancer);
  const dragged = choreographyReducer(confirmed, { type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f-1", dancers } });
  assert.equal(dragged.choreography.formations[0].confirmed, true);
  const refitted = choreographyReducer(confirmed, { type: "REFIT_FORMATIONS", payload: { patches: [{ formationId: "f-1", dancers: [...dancers, { id: 3, name: "3", x: 50, y: 40 }] }] } });
  assert.equal(refitted.choreography.formations[0].confirmed, undefined);
  assert.equal(refitted.choreography.formations[0].needsReview, false);
  assert.equal(choreographyReducer(refitted, { type: "UNDO_FORMATION_EDIT" }).choreography.formations[0].confirmed, true);
});
