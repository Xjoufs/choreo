// 标准队形 + 真实走位（2026-11-30，设计稿第四节）：原始站位视图、轨迹分段、点舞台选人、改名改色带上原始站位、形状待确认文案。
import assert from "node:assert/strict";
import test from "node:test";

import { dancerAtPoint, formationsForView, trajectoryRuns } from "../src/cv/viewOptions";
import { generateTemplate, matchTemplate, templateInfo } from "../src/cv/formationTemplates";
import { withShapeOfDancers } from "../src/cv/formationShape";
import { describeReviewReason, positionDoubtDancerIds } from "../src/components/workflow/reviewReasonText";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";
import { applyDancerColor } from "../src/utils/dancerAppearance";
import type { Formation } from "../src/types/formation";

const formation = (id: string, extra: Partial<Formation> = {}): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: 1, isAIGenerated: true, isManuallyEdited: false,
  dancers: [{ id: 1, name: "1", x: 40, y: 60 }, { id: 2, name: "2", x: 60, y: 60 }],
  ...extra,
} as Formation);

test("原始站位视图：有原始站位的都显示识别到的位置，手动改过的也一样；没有原始站位的保持原样；关着时一个不动", () => {
  const raw = [{ id: 1, name: "1", x: 37, y: 63 }, { id: 2, name: "2", x: 66, y: 58 }];
  const list = [formation("a", { rawDancers: raw }), formation("b", { rawDancers: raw, isManuallyEdited: true }), formation("c")];
  assert.equal(formationsForView(list, false), list);
  const shown = formationsForView(list, true);
  assert.deepEqual(shown[0].dancers, raw);
  assert.deepEqual(shown[1].dancers, raw, "手动改过的也显示识别到的位置（盲审第七轮 3.8）");
  assert.equal(shown[2], list[2], "没有原始站位（手工 / 旧项目）照旧");
  assert.notEqual(list[0].dancers, raw, "不改存着的队形");
  // 去掉过人、加过人的队形：去掉的不回来；后来加的人没有识别到的位置，留在现在的位置。
  const recast = formation("d", { rawDancers: raw, isManuallyEdited: true,
    dancers: [{ id: 1, name: "1", x: 40, y: 60 }, { id: 7, name: "7", x: 60, y: 60 }] });
  assert.deepEqual(formationsForView([recast], true)[0].dancers.map((d) => [d.id, d.x, d.y]), [[1, 37, 63], [7, 60, 60]]);
});

test("轨迹分段：看到的段实线、补的 / 可疑的段虚线，交界点两段共用，线不断开", () => {
  const p = (t: number, kind: "seen" | "filled" | "suspect") => ({ t, x: t, y: 50, kind });
  const runs = trajectoryRuns([p(0, "seen"), p(1, "seen"), p(2, "filled"), p(3, "suspect"), p(4, "seen"), p(5, "seen")]);
  assert.deepEqual(runs, [
    { seen: true, points: "0,50 1,50" },
    { seen: false, points: "1,50 2,50 3,50" },
    { seen: true, points: "3,50 4,50 5,50" },
  ]);
  assert.deepEqual(trajectoryRuns([]), []);
});

test("点舞台选人：离点最近、在命中范围内的人；点空白是 null；命中范围至少 44 点", () => {
  const dancers = [{ id: 1, x: 30, y: 50 }, { id: 2, x: 70, y: 50 }];
  assert.equal(dancerAtPoint(dancers, 33, 51, 300, 4), 1);
  assert.equal(dancerAtPoint(dancers, 50, 50, 300, 4), null, "两人中间的空白");
  // 舞台 200 点宽时 44 点 = 22 格：圆点半径 4 + 半个 44 点（11 格）= 15 格以内都算点中。
  assert.equal(dancerAtPoint(dancers, 44, 50, 200, 4), 1);
  assert.equal(dancerAtPoint(dancers, 46, 50, 200, 4), null);
});

test("改名、改颜色时原始站位里的同一个人一起改（看「原始站位」时名字颜色一致）", () => {
  const raw = [{ id: 1, name: "1", x: 37, y: 63 }, { id: 2, name: "2", x: 66, y: 58 }];
  const colored = applyDancerColor([formation("a", { rawDancers: raw })], 2, "#FF6B6B");
  assert.equal(colored[0].rawDancers?.[1].color, "#FF6B6B");
  assert.equal(colored[0].rawDancers?.[0].color, undefined);
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [formation("a", { rawDancers: raw })] } };
  const renamed = choreographyReducer(state, { type: "RENAME_DANCER", payload: { dancerId: 1, name: "小红" } });
  assert.equal(renamed.choreography.formations[0].dancers[0].name, "小红");
  assert.equal(renamed.choreography.formations[0].rawDancers?.[0].name, "小红");
});

test("形状待确认的原因：最低优先，只在没有编号、被挡、蹲下原因时显示", () => {
  assert.equal(describeReviewReason([{ kind: "shape", dancerIds: [] }]), "站位不太像常见队形，按原样显示，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "shape", dancerIds: [] }, { kind: "posture", dancerIds: [3] }]),
    "3 号当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
});

test("吸附不把左右明显分开、前后差不多的两个人叠进同一列，也不把压扁的一排当成圆（test2-b 队形 10）", () => {
  // test2-b 75.1 秒：前面四人一排拉开、白衣 4 号稍靠后。以前吸成圆形，把两头的人拉到后半场。
  const points = [{ x: 15.6, y: 77.5 }, { x: 36.2, y: 80.4 }, { x: 49.9, y: 63.7 }, { x: 67.3, y: 87.7 }, { x: 81.1, y: 74.9 }];
  const match = matchTemplate(points);
  assert.ok(!match.templateId.startsWith("circle"), `不是圆形，得到 ${match.templateId}`);
  assert.notEqual(match.templateId, "rows-2-2-1", "最左两人不能被排成一前一后");
});

// 审查 2026-11-30 第 1 轮。
test("编辑器里「从此起对调编号」时原始站位一起对调，之后「恢复原始站位」不会撤掉这次对调（必须改 1）；「交换位置」不改原始站位", () => {
  const raw = [{ id: 1, name: "1", x: 30, y: 50 }, { id: 2, name: "2", x: 70, y: 50 }];
  const f = formation("a", { dancers: [{ id: 1, name: "1", x: 36, y: 50 }, { id: 2, name: "2", x: 64, y: 50 }], rawDancers: raw });
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [f] } };
  const swapped = choreographyReducer(state, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 2 } });
  const after = swapped.choreography.formations[0];
  assert.deepEqual(after.dancers.map((d) => [d.id, d.x]), [[1, 64], [2, 36]]);
  assert.deepEqual(after.rawDancers?.map((d) => [d.id, d.x]), [[1, 70], [2, 30]], "原始站位里 1 号也到了右边");
  // 「交换位置（仅此队形）」：编号没认错，是人想让他俩换个位置，视频里站的还是原来那样（盲审第七轮 3.8）。
  const moved = choreographyReducer(state, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 2, formationId: "a" } }).choreography.formations[0];
  assert.deepEqual(moved.dancers.map((d) => [d.id, d.x]), [[1, 64], [2, 36]]);
  assert.deepEqual(moved.rawDancers, raw);
});

// 第八轮推送前的复查：「交换位置（仅此队形）」以前连 trackId 一起换，视频上这两个人的号在这个队形里贴反。
test("「交换位置」以后，视频里谁是几号不变；「从此起对调编号」以后跟着换", () => {
  const f = formation("a", { dancers: [{ id: 1, name: "1", x: 36, y: 50, trackId: "dancer-1" }, { id: 2, name: "2", x: 64, y: 50, trackId: "dancer-2" }] });
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [f] } };
  const tracks = (payload: { time: number; a: number; b: number; formationId?: string }) =>
    choreographyReducer(state, { type: "SWAP_DANCERS_FROM", payload }).choreography.formations[0].dancers.map((d) => [d.id, d.x, d.trackId]);
  assert.deepEqual(tracks({ time: 0, a: 1, b: 2, formationId: "a" }), [[1, 64, "dancer-1"], [2, 36, "dancer-2"]]);
  assert.deepEqual(tracks({ time: 0, a: 1, b: 2 }), [[1, 64, "dancer-2"], [2, 36, "dancer-1"]]);
  // 「从此起」带反了后面这个队形，再用「交换位置」单把它换回来：位置和号都回到原样。
  const crossed = choreographyReducer(state, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 2 } });
  const back = choreographyReducer(crossed, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 2, formationId: "a" } });
  assert.deepEqual(back.choreography.formations[0].dancers.map((d) => [d.id, d.x, d.trackId]), [[1, 36, "dancer-1"], [2, 64, "dancer-2"]]);
});

test("改到能认出标准队形后「形状待确认」原因去掉；导入文件里人数离谱的模板编号不认", () => {
  const f = formation("a", { shape: "free", templateId: "free", needsReview: true, reviewReasons: [{ kind: "shape", dancerIds: [] }] });
  const tidy = withShapeOfDancers(f, [{ id: 1, name: "1", x: 36, y: 50 }, { id: 2, name: "2", x: 64, y: 50 }]);
  assert.equal(tidy.reviewReasons?.some((reason) => reason.kind === "shape") ?? false, false);
  assert.equal(generateTemplate("row-100000000", 5), null);
  assert.equal(generateTemplate("grid-100000x100000", 5), null);
  assert.equal(templateInfo("row-100000000"), null);
});

// 2026-12-24 盲审第三轮 1.20：句子点到谁，队形图上就给谁画圈。选哪一条原因要和句子一致。
test("the dancers ringed for a position-doubt hint are the ones the sentence is about", () => {
  assert.deepEqual(positionDoubtDancerIds(undefined), []);
  assert.deepEqual(positionDoubtDancerIds([{ kind: "posture", dancerIds: [6, 1, 6] }]), [6, 1]);
  assert.match(describeReviewReason([{ kind: "posture", dancerIds: [6, 1, 6] }]) ?? "", /^1、6 号/);
  // 三个人以上句子只说「多名舞者」，图上照样一个个圈出来。
  assert.deepEqual(positionDoubtDancerIds([{ kind: "posture", dancerIds: [1, 2, 3] }]), [1, 2, 3]);
  assert.match(describeReviewReason([{ kind: "posture", dancerIds: [1, 2, 3] }]) ?? "", /^多名舞者/);
  // 被挡住排在变矮前面；有人整段被挡时句子只说那几位。
  assert.deepEqual(positionDoubtDancerIds([{ kind: "posture", dancerIds: [2] }, { kind: "occluded", dancerIds: [4, 5] }]), [4, 5]);
  assert.deepEqual(positionDoubtDancerIds([{ kind: "occluded", dancerIds: [4, 5], wholeDancerIds: [5] }]), [5]);
  assert.match(describeReviewReason([{ kind: "occluded", dancerIds: [4, 5], wholeDancerIds: [5] }]) ?? "", /^5 号一直被挡住/);
  // 编号改过时句子说的是编号，不是站位：不画圈。
  assert.deepEqual(positionDoubtDancerIds([{ kind: "renumbered", dancerIds: [3] }, { kind: "posture", dancerIds: [1] }]), []);
});
