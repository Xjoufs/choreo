import assert from "node:assert/strict";
import test from "node:test";

import { describeAddNaming } from "../src/components/workflow/addNamingText";
import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import { describeUnidentified, unidentifiedCountOf } from "../src/components/workflow/unidentifiedText";
import { unidentifiedHitAt } from "../src/cv/viewOptions";
import type { FormationDancer } from "../src/types/formation";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { dancerDisplayColor, dancerMarkerLabel, UNIDENTIFIED_DANCER_COLOR } from "../src/utils/dancerAppearance";

// cards-snap 设计稿第六节："?"位（没认出来的人）的界面规则。

const known: FormationDancer = { id: 1, name: "1", x: 30, y: 50, color: "#FF0000" };
const unknown: FormationDancer = { id: 4, name: "?", x: 70, y: 50, unidentified: true, color: "#00FF00" };

test('"?"位圆点写"?"、用灰色，不露出占位编号和颜色', () => {
  assert.deepEqual(dancerMarkerLabel(unknown), { inside: "?", below: null });
  assert.deepEqual(dancerMarkerLabel({ ...unknown, name: "Lily" }), { inside: "?", below: null });
  assert.equal(dancerDisplayColor(unknown), UNIDENTIFIED_DANCER_COLOR);
  assert.equal(dancerMarkerLabel(known).inside, "1");
  assert.equal(dancerDisplayColor(known), "#FF0000");
});

test('"?"说明按场景给，没有"?"时不说', () => {
  const card = { dancers: [known, unknown], isManuallyEdited: false };
  assert.equal(unidentifiedCountOf(card), 1);
  assert.equal(describeUnidentified({ dancers: [known], isManuallyEdited: false }, "review"), null);
  assert.match(describeUnidentified(card, "review")!, /^1 人没认出来.*点"\?"补点名/);
  assert.match(describeUnidentified({ dancers: [unknown, { ...unknown, id: 5 }], isManuallyEdited: false }, "review")!, /^这时都没认出来/);
  assert.match(describeUnidentified(card, "no-video")!, /重新选原视频/);
  assert.match(describeUnidentified(card, "limit")!, /已满 8 次/);
  assert.match(describeUnidentified(card, "editor")!, /回到检查编号那一步/);
  assert.match(describeUnidentified({ ...card, isManuallyEdited: true }, "review")!, /你改过这个队形/);
  // 编辑页、满 8 次、没视频时不能承诺"点'?'补点名"。
  for (const context of ["editor", "limit", "no-video"] as const) {
    assert.doesNotMatch(describeUnidentified(card, context)!, /点"\?"补点名/);
  }
});

test("点名满 8 次的提示不再说只能对调", () => {
  const text = describeAddNaming(10, { kind: "limit" })!;
  assert.doesNotMatch(text, /只能用对调/);
  assert.match(text, /不能再补/);
});

test('复核舞台只有点到"?"位才算，点到有编号的人不算', () => {
  const side = 300, inset = 6, scale = (100 - 2 * inset) / 100;
  const at = (d: FormationDancer) => [((d.x * scale) + inset) / 100 * side, ((d.y * scale) + inset) / 100 * side] as const;
  assert.equal(unidentifiedHitAt([known, unknown], ...at(unknown), side, inset), true);
  assert.equal(unidentifiedHitAt([known, unknown], ...at(known), side, inset), false);
  assert.equal(unidentifiedHitAt([known, unknown], 2, 2, side, inset), false);
  assert.equal(unidentifiedHitAt([known, unknown], ...at(unknown), 0, inset), false);
});

test('视频脚下不给"?"位贴占位编号', () => {
  const frame: NativePoseFrameDetection = {
    timestamp: 10, imageSize: { width: 1000, height: 1000 },
    persons: [{ trackId: "t-4", bbox: { x1: 400, y1: 200, x2: 600, y2: 800 }, confidence: 0.9, identityConfidence: 0.9, trackingState: "tracked" }],
  } as unknown as NativePoseFrameDetection;
  const labels = buildReviewVideoLabels({ frames: [frame], dancers: [{ ...unknown, trackId: "t-4" }], currentTime: 10, sampleFps: 10 });
  assert.deepEqual(labels, []);
  const named = buildReviewVideoLabels({ frames: [frame], dancers: [{ ...unknown, unidentified: false, trackId: "t-4" }], currentTime: 10, sampleFps: 10 });
  assert.equal(named.length, 1);
});

// 审查第 1 轮必须改 3：给真舞者改名、换色，不能写进别张卡上同号的"?"位（旧数据里"?"可能借用了真编号）。
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";
import { applyDancerColor } from "../src/utils/dancerAppearance";
import type { Formation } from "../src/types/formation";

const card = (id: string, dancers: FormationDancer[]): Formation => ({
  formationId: id, name: id, videoTime: 0, dancers, rawDancers: dancers.map((d) => ({ ...d })), isAIGenerated: true, isManuallyEdited: false,
});

test('改名不改到别张卡同号的"?"位', () => {
  const real = card("a", [{ id: 2, name: "2", x: 10, y: 10 }]);
  const anon = card("b", [{ id: 2, name: "?", x: 20, y: 20, unidentified: true }]);
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [real, anon] } };
  const next = choreographyReducer(state, { type: "RENAME_DANCER", payload: { dancerId: 2, name: "小红" } });
  assert.equal(next.choreography.formations[0].dancers[0].name, "小红");
  assert.equal(next.choreography.formations[1].dancers[0].name, "?");
  assert.equal(next.choreography.formations[1].rawDancers?.[0].name, "?");
});

test('换色不改到别张卡同号的"?"位', () => {
  const real = card("a", [{ id: 2, name: "2", x: 10, y: 10 }]);
  const anon = card("b", [{ id: 2, name: "?", x: 20, y: 20, unidentified: true }]);
  const [a, b] = applyDancerColor([real, anon], 2, "#FF0000");
  assert.equal(a.dancers[0].color, "#FF0000");
  assert.equal(b.dancers[0].color, undefined);
  assert.equal(b.rawDancers?.[0].color, undefined);
});

// 新视频适配第二批：9 人以上点名上限 12 次，满额提示按实际上限说（主人 2026-12-19「放宽到12次」）。
test("满额提示按这支舞的点名上限说", () => {
  assert.match(describeAddNaming(10, { kind: "limit" }, 12)!, /点名已满 12 次/);
  assert.match(describeAddNaming(10, { kind: "limit" })!, /点名已满 8 次/);
  const card = { dancers: [{ id: -1, name: "?", x: 1, y: 1, unidentified: true }], isManuallyEdited: false };
  assert.match(describeUnidentified(card, "limit", 12)!, /已满 12 次/);
});

// 新视频适配第二批：镜子那一侧的灰色区域（界面用）。
import { mirrorSidePolygon } from "../src/components/workflow/mirrorShadeGeometry";
test("镜子侧多边形覆盖线外那一侧，任意角度都行", () => {
  const left = mirrorSidePolygon({ a: { x: 0.2, y: 0 }, b: { x: 0.2, y: 1 }, sidePoint: { x: 0, y: 0.5 } });
  assert.ok(left.length >= 3);
  assert.ok(left.every((p) => p.x <= 0.2 + 1e-9));
  const top = mirrorSidePolygon({ a: { x: 0, y: 0.3 }, b: { x: 1, y: 0.35 }, sidePoint: { x: 0.5, y: 0 } });
  assert.ok(top.every((p) => p.y <= 0.35 + 1e-9));
});
