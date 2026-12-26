// 标准队形 + 真实走位（2026-11-30，设计稿第四节）：原始站位视图、轨迹分段、点舞台选人、改名改色带上原始站位、形状待确认文案。
import assert from "node:assert/strict";
import test from "node:test";

import { backToFront, dancerAtPoint, editedAt, formationsForView, handPlacedAt, handPlacedFormations, rawDiffers, stagePointAt, trajectoryRuns, withPositionDoubts } from "../src/cv/viewOptions";
import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { MOTION_STAGE_INSET, cardZoom, thumbnailZoom, viewerInset, wingWidth, zoomedSpots } from "../src/components/stageMarks";
import { generateTemplate, matchTemplate, templateInfo } from "../src/cv/formationTemplates";
import { withShapeOfDancers } from "../src/cv/formationShape";
import { describeReviewReason } from "../src/components/workflow/reviewReasonText";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";
import { applyDancerColor } from "../src/utils/dancerAppearance";
import type { Formation, FormationReviewReason } from "../src/types/formation";

const formation = (id: string, extra: Partial<Formation> = {}): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: 1, isAIGenerated: true, isManuallyEdited: false,
  dancers: [{ id: 1, name: "1", x: 40, y: 60 }, { id: 2, name: "2", x: 60, y: 60 }],
  ...extra,
} as Formation);

// 盲审第十轮 1.2：开着「原始站位」去改队形，回来图没变、名字却变了。规则从「手改过的也显示识别到的」（第七轮 3.8）换成下面这条，
// 那一轮担心的「以为视频里就这么站」由舞台角上的牌子和联动条说清（见 formationSyncScreen.test.mjs）。
test("原始站位视图：没改过站位的显示识别到的位置，改过的照改的画；没有原始站位的保持原样；关着时一个不动", () => {
  const raw = [{ id: 1, name: "1", x: 37, y: 63 }, { id: 2, name: "2", x: 66, y: 58 }];
  const found = ["a", "b", "c", "d", "e"].map((id) => formation(id, id === "c" ? {} : { rawDancers: raw }));
  const [a, b, c, d, e] = found;
  const list = [a, { ...b, isManuallyEdited: true, dancers: [{ ...b.dancers[0], x: 10 }, b.dancers[1]] }, c,
    { ...d, isManuallyEdited: true, name: "开场", startTime: 0, endTime: 3 }, { ...e, isManuallyEdited: true, dancers: raw }];
  const placed = handPlacedFormations(list, found);
  assert.deepEqual([...placed], ["b"], "只改名字、时间的不算；点过「恢复原始站位」、人都回到识别到的地方的也不算");
  assert.equal(formationsForView(list, false, placed), list);
  const shown = formationsForView(list, true, placed);
  assert.deepEqual(shown[0].dancers, raw);
  assert.equal(shown[1], list[1], "挪过人的：图上就是挪完的样子");
  assert.equal(shown[2], list[2], "没有原始站位（手工 / 旧项目）照旧");
  assert.deepEqual(shown[3].dancers, raw, "只改了名字和时间：站位还是识别到的");
  assert.equal(shown[3].name, "开场");
  assert.deepEqual(shown[4].dancers, raw);
  assert.notEqual(list[0].dancers, raw, "不改存着的队形");
  // 「标准队形 | 原始站位」切了会不会变，也按同一份看。
  assert.deepEqual([a, c, list[4]].map(rawDiffers), [true, false, false]);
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

// 盲审第十轮 3.2：重叠时总是大号盖住小号，和视频里谁挡住谁相反。
test("靠近观众的画在上面，指明的人最上面；一样近的照原来的先后，原来的名单不动", () => {
  const dancers = [{ id: 5, x: 50, y: 70 }, { id: 3, x: 52, y: 60 }, { id: 6, x: 54, y: 70 }, { id: 1, x: 56, y: 90 }];
  const ids = (list: Array<{ id: number }>) => list.map((dancer) => dancer.id);
  assert.deepEqual(ids(backToFront(dancers)), [3, 5, 6, 1]);
  assert.deepEqual(ids(backToFront(dancers, (dancer) => dancer.id === 3)), [5, 6, 1, 3]);
  assert.deepEqual(ids(dancers), [5, 3, 6, 1]);
  // 走位线、空心圈按要去的地方排。
  assert.deepEqual(ids(backToFront([{ id: 1, to: { y: 80 } }, { id: 2, to: { y: 20 } }])), [2, 1]);
});

test("几个人叠着时，点到的是看得见的那个；露出来的那一边还点得到后面的人", () => {
  const drawn = backToFront([{ id: 5, x: 50, y: 56 }, { id: 6, x: 53, y: 50 }]);
  // (51.7, 52.9) 在两个圆点里，离 6 号的圆心近一点，画在上面的是 5 号。
  assert.equal(dancerAtPoint(drawn, 51.7, 52.9, 300, 4), 5);
  assert.equal(dancerAtPoint(drawn, 55, 48, 300, 4), 6);
  assert.equal(dancerAtPoint(backToFront(drawn, (dancer) => dancer.id === 6), 51.7, 52.9, 300, 4), 6, "只看 6 号时他在上面");
  assert.equal(dancerAtPoint(drawn, 60, 47, 300, 4), 6, "没点在圆点上：离得最近的");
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
// 盲审第十轮 1.4 / 3.12：检查页、跟视频看、改队形页都用 withPositionDoubts，圈同一批人。
test("the dancers ringed for a position-doubt hint are the ones the sentence is about", () => {
  const people = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: String(id), x: id * 10, y: 50 }));
  const ringed = (reviewReasons: FormationReviewReason[] | undefined, extra: Partial<Formation> = {}) =>
    withPositionDoubts(formation("a", { needsReview: true, reviewReasons, dancers: people, ...extra })).dancers.filter((d) => d.depthUncertain).map((d) => d.id);
  assert.deepEqual(ringed(undefined), []);
  assert.deepEqual(ringed([{ kind: "posture", dancerIds: [6, 1, 6] }]), [1, 6]);
  assert.match(describeReviewReason([{ kind: "posture", dancerIds: [6, 1, 6] }]) ?? "", /^1、6 号/);
  // 三个人以上句子只说「多名舞者」，图上照样一个个圈出来。
  assert.deepEqual(ringed([{ kind: "posture", dancerIds: [1, 2, 3] }]), [1, 2, 3]);
  assert.match(describeReviewReason([{ kind: "posture", dancerIds: [1, 2, 3] }]) ?? "", /^多名舞者/);
  // 被挡住排在变矮前面；有人整段被挡时句子只说那几位。
  assert.deepEqual(ringed([{ kind: "posture", dancerIds: [2] }, { kind: "occluded", dancerIds: [4, 5] }]), [4, 5]);
  assert.deepEqual(ringed([{ kind: "occluded", dancerIds: [4, 5], wholeDancerIds: [5] }]), [5]);
  assert.match(describeReviewReason([{ kind: "occluded", dancerIds: [4, 5], wholeDancerIds: [5] }]) ?? "", /^5 号一直被挡住/);
  // 编号改过时句子说的是编号，不是站位：不画圈。
  assert.deepEqual(ringed([{ kind: "renumbered", dancerIds: [3] }, { kind: "posture", dancerIds: [1] }]), []);
  // 识别时就标了的人照样圈着，两边合在一起；没认出来的「?」不圈。
  const marked = people.map((d) => d.id === 1 ? { ...d, depthUncertain: true } : d.id === 6 ? { ...d, unidentified: true } : d);
  assert.deepEqual(ringed([{ kind: "posture", dancerIds: [2, 6] }], { dancers: marked }), [1, 2]);
});

test("rings: only while the formation still waits to be confirmed, and never written into what is stored", () => {
  const f = formation("a", { needsReview: true, reviewReasons: [{ kind: "posture", dancerIds: [2] }] });
  const shown = withPositionDoubts(f);
  assert.equal(shown.dancers[1].depthUncertain, true);
  assert.equal(shown.dancers[0], f.dancers[0], "people without a doubt stay the same object");
  assert.equal(f.dancers[1].depthUncertain, undefined, "the stored formation is not touched");
  // 点过「正确」：不再待确认、原因清空，圈也没了。
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [f] } };
  const [confirmed] = choreographyReducer(state, { type: "CONFIRM_FORMATION_REVIEW", payload: "a" }).choreography.formations;
  assert.equal(withPositionDoubts(confirmed), confirmed);
  assert.equal(confirmed.dancers.some((d) => d.depthUncertain), false);
  assert.equal(withPositionDoubts({ ...f, needsReview: false }).dancers[1].depthUncertain, undefined, "not waiting to be confirmed: no sentence, no ring");
});

// ---- 盲审第九轮 1.15、3.13：视频上的人和图上的圆点对不上时，要说清楚是因为你改过 ----
test("只有人站的地方真的改过才算「你改过」：改名、确认、从此起对调编号不算，挪人、仅此队形交换、加人、去掉人、自己加的队形算", () => {
  const people = [{ id: 1, name: "1", x: 40, y: 60, trackId: "dancer-1" }, { id: 2, name: "2", x: 60, y: 60, trackId: "dancer-2" }];
  const found = ["a", "b", "c"].map((id, i) => formation(id, { videoTime: i * 8, startTime: i * 8, endTime: i * 8 + 4, dancers: people }));
  const run = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: found } };
  const after = (...actions: Array<Parameters<typeof choreographyReducer>[1]>) =>
    [...handPlacedFormations(actions.reduce(choreographyReducer, run).choreography.formations, found)];
  assert.deepEqual(after(), []);
  assert.deepEqual(after({ type: "RENAME_FORMATION", payload: { formationId: "b", name: "开场" } }), [], "only the name");
  assert.deepEqual(after({ type: "SWAP_DANCERS_FROM", payload: { time: 8, a: 1, b: 2 } }), [], "numbers corrected from here on");
  assert.deepEqual(after({ type: "SWAP_DANCERS_FROM", payload: { time: 8, a: 1, b: 2, formationId: "b" } }), ["b"], "changed places in this formation only");
  const edited = (dancers: Formation["dancers"]) => [...handPlacedFormations([formation("a", { isManuallyEdited: true, dancers })], [formation("a", { dancers: people })])];
  assert.deepEqual(edited([{ ...people[0], x: 43 }, people[1]]), ["a"], "moved");
  assert.deepEqual(edited([{ ...people[0], x: 40.2 }, people[1]]), [], "a hair's breadth is not a move");
  assert.deepEqual(edited([{ ...people[1], id: 1 }, { ...people[0], id: 2 }]), [], "numbers corrected: the tags on the video follow");
  assert.deepEqual(edited([people[0]]), ["a"], "somebody taken out");
  assert.deepEqual(edited([...people, { id: 3, name: "3", x: 50, y: 30 }]), ["a"], "somebody added");
  assert.deepEqual([...handPlacedFormations([formation("new", { isManuallyEdited: true })], found)], ["new"], "a formation the user added");
});

test("「你改过」说的是此刻：站定、走进、走出改过的队形都算，别的队形不算，改长了的那几秒算", () => {
  const holds = [{ linkedFormationId: "a", startTime: 0, endTime: 4 }, { linkedFormationId: "b", startTime: 10, endTime: 14 }, { linkedFormationId: "c", startTime: 20, endTime: 24 }];
  const list = (extra: Partial<Formation> = {}) => ["a", "b", "c"].map((id, i) => formation(id, { videoTime: i * 10 + 1, dancers: [{ id: 1, name: "1", x: 30 + i * 10, y: 50 }], ...(id === "b" ? extra : {}) }));
  const at = (formations: Formation[], placed: string[], time: number) => editedAt(stageAtTime(buildFormationTimeline(formations, holds, 30), time), time, new Set(placed), holds);
  const times = [2, 9, 12, 19, 22];
  assert.deepEqual(times.map((t) => at(list(), [], t)), [false, false, false, false, false]);
  assert.deepEqual(times.map((t) => at(list(), ["b"], t)), [false, true, true, true, false]);
  const longer = list({ startTime: 10, endTime: 17, isManuallyEdited: true });
  assert.deepEqual([12, 16, 19, 22].map((t) => at(longer, [], t)), [false, true, true, false], "the video has left the formation, the stage has not");
  assert.equal(editedAt({ phase: "before", dancers: [], block: null, next: null, progress: 0, moves: [] } as never, 0, new Set(["a"]), holds), false);
  // 舞台角上「你摆的站位」只看站位：改长了时间的不算；开场前先摆着的就是第一个队形，算（盲审第十轮 1.2）。
  const drawn = (formations: Formation[], placed: string[], time: number) => handPlacedAt(stageAtTime(buildFormationTimeline(formations, holds, 30), time), new Set(placed));
  assert.deepEqual([...times, 26].map((t) => drawn(list(), ["b"], t)), [false, true, true, true, false, false]);
  assert.equal(drawn(longer, [], 16), false);
  const later = buildFormationTimeline(list(), holds.map((hold) => ({ ...hold, startTime: hold.startTime + 2 })), 30);
  assert.equal(stageAtTime(later, 0.5).phase, "before");
  assert.deepEqual([["a"], ["b"]].map((placed) => handPlacedAt(stageAtTime(later, 0.5), new Set(placed))), [true, false]);
});

// ---- 盲审第九轮 2.13：站到侧幕、台口的人被切掉一块 ----
test("站在最边上的人整个在舞台框里，点他还点得中；侧幕和改队形页一样宽", () => {
  for (const [side, inset, dot] of [[340, MOTION_STAGE_INSET, 0.04 * 340 * 1.3], [340, viewerInset(340), 0.05 * 340], [140, viewerInset(140), 0.05 * 140]] as const) {
    const at = (value: number) => ((inset + value * (100 - 2 * inset) / 100) / 100) * side;
    assert.ok(at(0) >= dot && at(100) <= side - dot, `the dot and its ring at the very edge fit, side ${side}`);
    for (const spot of [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 55 }, { x: 37, y: 81 }]) {
      const back = stagePointAt(at(spot.x), at(spot.y), side, inset);
      assert.ok(Math.abs(back.x - spot.x) < 1e-9 && Math.abs(back.y - spot.y) < 1e-9, "a tap lands where the dot is drawn");
      const people = [{ id: 1, ...spot }, { id: 2, x: 50, y: 50 }];
      assert.equal(dancerAtPoint(people, back.x, back.y, side, 4), 1);
    }
  }
  assert.ok(viewerInset(340) < 10 && MOTION_STAGE_INSET < 7, "and the stage does not get visibly smaller");
  assert.equal(wingWidth(), 10, "one square of the editor's floor");
  assert.ok(wingWidth(MOTION_STAGE_INSET) > MOTION_STAGE_INSET, "the margin around the stage belongs to the wings");
  assert.equal(wingWidth(0, 2), 0, "enlarged pictures leave the wings outside");
});

// ---- 盲审第九轮 2.3：改一个队形，没动过的小图也跟着变挤 ----
test("小图的倍数只看站得多挤，取成几档；放不下时每张自己缩", () => {
  const row = (gap: number, n = 5) => Array.from({ length: n }, (_, i) => ({ x: 50 + (i - (n - 1) / 2) * gap, y: 50 }));
  const work = [row(9), row(9.5), row(10), row(8.5), row(9)];
  const zoom = thumbnailZoom(work);
  assert.ok(zoom > 1);
  for (const [i] of work.entries()) {
    const edited = work.map((spots, k) => k === i ? spots.map((spot, j) => j === 0 ? { x: 0, y: 100 } : spot) : spots);
    assert.equal(thumbnailZoom(edited), zoom, "dragging one person to the edge of one formation");
    assert.equal(cardZoom(edited[(i + 1) % 5], zoom), cardZoom(work[(i + 1) % 5], zoom), "leaves the others as they were");
  }
  // 合并后复查：三个一样的五人一排，把一个从间隔 10 拉宽到 15，小图要看得出它宽；只有两个队形时，另一个不能跟着缩。
  const width = (spots: Array<{ x: number; y: number }>, all: Array<typeof spots>) => {
    const xs = zoomedSpots(spots, cardZoom(spots, thumbnailZoom(all))).map((spot) => spot.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  const [same, wide] = [row(10), row(15)];
  assert.ok(width(wide, [same, same, wide]) > width(same, [same, same, wide]) * 1.3, "a wider row looks wider");
  for (const changed of [wide, row(11), row(20)]) assert.equal(width(same, [same, changed]), width(same, [same, same]), "two formations: the untouched one keeps its size");
  const steps = new Set(Array.from({ length: 60 }, (_, k) => thumbnailZoom([row(3 + k * 0.5)])));
  assert.ok(steps.size <= 4, `a few steps, not a sliding scale: ${[...steps]}`);
  const sorted = [...steps].sort((a, b) => a - b);
  sorted.slice(1).forEach((step, i) => assert.ok(step / sorted[i] >= 1.35, "far enough apart to stay put"));
  for (const spots of [[{ x: 0, y: 0 }, { x: 100, y: 100 }], row(4), row(24)]) {
    for (const spot of zoomedSpots(spots, cardZoom(spots, 2.8))) assert.ok(Math.min(spot.x, spot.y) >= 6 && Math.max(spot.x, spot.y) <= 94, "whole dots, always");
  }
});
