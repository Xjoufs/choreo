// 「加一个队形」只有一套规则（src/utils/addFormation.ts）：编辑器的「添加队形」和检查页的「加队形」都走它。
import assert from "node:assert/strict";
import test from "node:test";

import type { Formation } from "../src/types/formation";
import { FORMATION_MIN_GAP, planAddedFormation } from "../src/utils/addFormation";

const formation = (formationId: string, videoTime: number, ids: number[] = [1, 2]): Formation => ({
  formationId, name: formationId, videoTime, isAIGenerated: false, isManuallyEdited: true,
  dancers: ids.map((id) => ({ id, name: String(id), x: 10 * id + videoTime, y: 50 })),
});

test("a project without a video appends after the last formation instead of asking to move a video that is not there", () => {
  // 2026-12-23 盲审：手工项目点「加队形」被拦在「请先把视频拖到别的时刻」，可项目没有视频。
  const formations = [formation("a", 0), formation("b", 4, [1, 2, 3])];
  const plan = planAddedFormation({ formations, videoUri: null, videoTime: 0, formationId: "new" });
  assert.equal(plan.kind, "add");
  if (plan.kind !== "add") return;
  assert.equal(plan.placement, "append");
  assert.equal(plan.formation.videoTime, 8, "four seconds after the last one");
  assert.equal(plan.formation.name, "队形 3");
  assert.deepEqual(plan.formation.dancers, formations[1].dancers, "positions come from the formation nearest in time: the last one");
  assert.notEqual(plan.formation.dancers[0], formations[1].dancers[0], "copied, not shared");
  assert.equal(plan.formation.isManuallyEdited, true);
});

test("a mock video address counts as no video, and a known length caps where the new formation lands", () => {
  const plan = planAddedFormation({ formations: [formation("a", 9)], videoUri: "mock://demo", videoTime: 3, videoDuration: 10, formationId: "new" });
  assert.equal(plan.kind === "add" && plan.formation.videoTime, 9.5, "halfway to the end when four seconds do not fit");
  assert.deepEqual(planAddedFormation({ formations: [formation("a", 10)], videoTime: 0, videoDuration: 10, formationId: "new" }), { kind: "at-end" });
});

test("with a video the new formation goes to the moment the video shows, named after that moment", () => {
  const formations = [formation("a", 0), formation("b", 20, [1, 2, 3])];
  const plan = planAddedFormation({ formations, videoUri: "file:///v.mov", videoTime: 14.504, videoDuration: 60, formationId: "new" });
  assert.equal(plan.kind, "add");
  if (plan.kind !== "add") return;
  assert.equal(plan.placement, "insert");
  assert.equal(plan.formation.videoTime, 14.5);
  assert.equal(plan.formation.name, "新队形 0:14.5");
  assert.deepEqual(plan.formation.dancers, formations[1].dancers, "nearest in time is the one at 20 s");
  const fromCurrent = planAddedFormation({ formations, videoUri: "file:///v.mov", videoTime: 14.5, copyFrom: formations[0], formationId: "new" });
  assert.deepEqual(fromCurrent.kind === "add" && fromCurrent.formation.dancers, formations[0].dancers, "the editor copies the formation being edited");
});

test("with a video, a moment that already has a formation or lies outside the video is refused with the reason", () => {
  const formations = [formation("a", 5)];
  const base = { formations, videoUri: "file:///v.mov", videoDuration: 30, formationId: "new" };
  const clash = planAddedFormation({ ...base, videoTime: 5 + FORMATION_MIN_GAP - 0.01 });
  assert.equal(clash.kind, "clash");
  assert.equal(clash.kind === "clash" && clash.clash, formations[0]);
  assert.equal(planAddedFormation({ ...base, videoTime: 5 + FORMATION_MIN_GAP }).kind, "add");
  assert.deepEqual(planAddedFormation({ ...base, videoTime: 31 }), { kind: "out-of-range" });
  assert.deepEqual(planAddedFormation({ ...base, videoTime: Number.NaN }), { kind: "out-of-range" });
});

test("a video played to its very end still takes a formation there", () => {
  // 视频播到头，时刻正好等于长度；长度取整后变大的那些（183.467 → 183.47）以前被说成「不在视频范围内」。
  for (const duration of [183.467, 12.3456, 60.005, 183.462]) {
    for (const formations of [[], [formation("a", 5)]]) {
      const plan = planAddedFormation({ formations, videoUri: "file:///v.mov", videoTime: duration, videoDuration: duration, formationId: "new" });
      assert.equal(plan.kind, "add", `duration ${duration}`);
      assert.ok(plan.kind === "add" && plan.formation.videoTime <= duration, "never later than the video, or the reducer refuses it");
      assert.ok(plan.kind === "add" && duration - plan.formation.videoTime < 0.01);
    }
  }
  assert.deepEqual(planAddedFormation({ formations: [], videoUri: "file:///v.mov", videoTime: 183.468, videoDuration: 183.467, formationId: "new" }),
    { kind: "out-of-range" });
});

test("the first formation of an empty project is 队形 1 with nobody on stage", () => {
  const withVideo = planAddedFormation({ formations: [], videoUri: "file:///v.mov", videoTime: 12, formationId: "new" });
  assert.deepEqual(withVideo, { kind: "add", placement: "append", formation: {
    formationId: "new", name: "队形 1", videoTime: 12, dancers: [], isAIGenerated: false, isManuallyEdited: true } });
  const manual = planAddedFormation({ formations: [], videoTime: 7, formationId: "new" });
  assert.equal(manual.kind === "add" && manual.formation.videoTime, 0);
});
