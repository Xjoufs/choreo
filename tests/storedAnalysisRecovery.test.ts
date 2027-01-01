import assert from "node:assert/strict";
import test from "node:test";
import { buildDancerReference } from "../src/cv/dancerReference";
import { buildFormationTimeline } from "../src/cv/formationTimeline";
import { identityDoubts, planMomentSave } from "../src/cv/runCorrections";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import { dancerMarkerLabel, dancerNames } from "../src/utils/dancerAppearance";

const dancers = [1, 2].map(id => ({ id, name: String(id), trackId: "d" + id, x: 30 * id, y: 70 }));
const formations = [0, 5].map(videoTime => ({ formationId: "f" + videoTime, name: "队形", videoTime, dancers }));
const segment = { linkedFormationId: "f0", startTime: 0, endTime: 1, representativeTime: 0, expectedPeople: 2,
  sourceFrameTimestamps: [0], dancers };
const identity = { anchorTimes: [0], corrections: [{ time: 4, a: 1, b: 2 }] };
const persons = dancers.map(({ trackId, id, x }) => ({ trackId, targetDancerId: id, confidence: 1, identityConfidence: 1,
  bbox: { x1: x - 10, x2: x + 10, y1: 10, y2: 70 } }));
const frame = { timestamp: 0, imageSize: { width: 100, height: 100 }, persons };
const run = { model: "legacy", sampleFps: 10, expectedPeople: 2, frames: [frame], identity,
  targetPoints: dancers.map(({ x }) => ({ x: x / 100, y: 0.7 })), segments: [segment], formations };
const file = { version: "1", project: { title: "旧作品" }, formations };

test("保留可核实的编号来源，损坏对调记录、失效区间和越界编号不能授权还原", () => {
  const edit = {time:0,a:1,b:2,endTime:1}, known = {labels:0,clicks:1};
  const load = (numberingBasis:unknown,corrections:unknown=[edit],scopedSwaps?:unknown) => {
    const analysis = {...run,identity:{...identity,corrections,scopedSwaps,numberingBasis}};
    const opened = importProjectJSON(JSON.stringify({...file,autoAnalysis:analysis}));
    assert.ok(opened?.autoAnalysis?.identity);
    return opened.autoAnalysis.identity.numberingBasis;
  };
  assert.deepEqual(load({...known,unknown:12}),known);
  assert.deepEqual(load({labels:0,clicks:0},[],[edit]),{labels:0,clicks:0});
  for (const bad of [null,{},true,"x",{labels:0,clicks:2},{labels:1,clicks:0},
    {labels:-1,clicks:0},{labels:0,clicks:.5}]) assert.equal(load(bad),undefined);
  for (const bad of [[null,edit],[{...edit,endTime:0}],[{...edit,b:3}]]) {
    assert.equal(load(known,bad),undefined);
    assert.equal(load(known,[edit],bad),undefined);
  }
});

test("走位线索只保留抽样时间、原框号和合法编号，三处读档都丢弃损坏或重复证据", () => {
  const one = {time:0,det:1,dancer:3};
  for (const routeEvidence of [[{...one,extraField:"unrelated"}], [null], {length:1}, [one,one],
    [{...one,time:.01}], [{...one,det:3}], [{...one,dancer:4}], [{...one,dancer:1.1}]]) {
    const analysis = {...run,expectedPeople:3,identity:{...identity,corrections:[],routeEvidence,reviewedExclusions:routeEvidence}};
    const opened = importProjectJSON(JSON.stringify({...file, autoAnalysis:analysis,analysisPreview:analysis,
      replacedWork:{formations,autoAnalysis:analysis}}));
    assert.ok(opened?.autoAnalysis && opened.analysisPreview && opened.replacedWork?.autoAnalysis);
    for(const r of [opened.autoAnalysis,opened.analysisPreview,opened.replacedWork.autoAnalysis]) {
      const valid=Array.isArray(routeEvidence) && routeEvidence[0] && "extraField" in routeEvidence[0];
      assert.deepEqual(r.identity?.routeEvidence,valid?[one]:undefined);
      assert.deepEqual(r.identity?.reviewedExclusions,valid?[one]:undefined);
    }
  }
});

function read(changes: Record<string, unknown>) {
  const opened = importProjectJSON(JSON.stringify({ ...file, autoAnalysis: { ...run, ...changes } }));
  assert.ok(opened?.autoAnalysis);
  assert.deepEqual(opened.formations[0].dancers, dancers);
  return opened.autoAnalysis;
}

test("复核旧档时，缺失或损坏的取帧列表不冒充第零帧，剩余帧仍可判断编号", () => {
  for (const sourceFrameTimestamps of [undefined, {}, "bad"]) {
    const loaded = read({ segments: [{ ...segment, sourceFrameTimestamps }] });
    assert.equal(identityDoubts(loaded).size, 0);
    assert.deepEqual(loaded.segments[0].sourceFrameTimestamps, []);
  }
  const loaded = read({ segments: [{ ...segment, sourceFrameTimestamps: [null, "0", -1, 0] }],
    frames: [null, { ...frame, persons: [persons[0], { ...persons[1], targetDancerId: null }] }] });
  assert.deepEqual(loaded.segments[0].sourceFrameTimestamps, [0]);
  assert.deepEqual(identityDoubts(loaded).get("f0"), [2]);
  assert.equal(loaded.frames[0].persons[1].targetDancerId, undefined);
  assert.deepEqual(planMomentSave(loaded, loaded.formations, null, 0, 0.5), { failure: "not-everyone-visible" });
});

test("播放仍标记已删除的时段，损坏条目不影响相邻队形", () => {
  const removed = { start: 2, end: 3 };
  const moment = { start: 0, end: 0 };
  for (const removedSpans of [{}, [null, { start: "1", end: 4 }, { start: 4, end: 2 }, moment, removed]]) {
    const loaded = read({ identity: { ...identity, removedSpans } });
    const timeline = buildFormationTimeline(loaded.formations, loaded.segments, 6, loaded.identity?.removedSpans);
    assert.equal(Boolean(timeline[1].afterDeleted), Array.isArray(removedSpans));
    assert.deepEqual(loaded.identity?.removedSpans, Array.isArray(removedSpans) ? [moment, removed] : undefined);
  }
});

test("点名时间损坏时不生成错号小图，正常旧档仍能看小图和保存这一刻", () => {
  const bad = read({ identity: { ...identity, anchorTimes: {} } });
  assert.equal(buildDancerReference(bad), null);
  const loaded = read({ identity: { ...identity, anchorTimes: [0, null, "4", -1] } });
  assert.deepEqual(loaded.identity?.anchorTimes, [0]);
  assert.deepEqual(loaded.identity?.corrections, identity.corrections);
  assert.ok(buildDancerReference(loaded));
  assert.ok("kind" in planMomentSave(loaded, loaded.formations, null, 0, 0.5));
});

test("坏点位整组停用，不能让后面的人顶替前面的编号", () => {
  for (const targetPoints of [{}, [null, run.targetPoints[1]]]) {
    const loaded = read({ targetPoints });
    assert.deepEqual(planMomentSave(loaded, loaded.formations, null, 0, 0.5), { failure: "not-identity" });
  }
});

test("人数损坏时不按坏值重算，保留已有队形", () => {
  for (const expectedPeople of ["bad", 0, 2.5, 16, 1e20]) {
    const loaded = read({ expectedPeople });
    assert.equal(loaded.expectedPeople, 0);
    assert.deepEqual(planMomentSave(loaded, loaded.formations, null, 0, 0.5), { failure: "not-identity" });
    assert.deepEqual(loaded.formations[0].dancers, dancers);
  }
});

test("导入后再分享，坏诊断路径不会挡住导出，显式帧号不被重算", () => {
  const loaded = read({ frames: [{ ...frame, frameIndex: 77 }], nativeDiagnostics: { source: "native", inputUri: null } });
  const json = exportProjectJSON({ choreography: { formations: loaded.formations }, autoAnalysis: loaded } as never, {} as never);
  const exported = JSON.parse(json).autoAnalysis;
  assert.equal(exported.nativeDiagnostics.inputUri, "[device-path-redacted]");
  assert.equal(exported.frames[0].frameIndex, 77);
  assert.deepEqual(importProjectJSON(json)?.autoAnalysis?.formations, loaded.formations);
});

test("坏段、空队形不拖垮预览或替换前的备份，旧匿名舞者与原站位同步恢复", () => {
  const people = [dancers[0], { ...dancers[1], unidentified: true }];
  const cards = [{ ...formations[0], dancers: people, rawDancers: people }];
  const analysis = { ...run, model: {}, segments: [null, { ...segment, dancers: [null, ...people] }],
    formations: [null, ...cards], formationTransitions: [null], identity: { ...identity, removedSpans: [null] } };
  const loaded = importProjectJSON(JSON.stringify({ ...file, analysisPreview: analysis,
    replacedWork: { formations: cards, autoAnalysis: analysis } }));
  assert.ok(loaded?.replacedWork);
  const recovered = importProjectJSON(JSON.stringify(loaded));
  assert.ok(recovered?.replacedWork);
  for (const restored of [recovered.analysisPreview, recovered.replacedWork.autoAnalysis]) {
    assert.ok(restored);
    const id = restored.formations[0].dancers[1].id;
    assert.ok(id < 0);
    assert.equal(restored.formations[0].rawDancers?.[1].id, id);
    assert.equal(restored.segments[0].dancers[1].id, id);
    assert.deepEqual(restored.formationTransitions, []);
    assert.equal(restored.identity?.removedSpans, undefined);
  }
  assert.equal(recovered.replacedWork.formations[0].dancers[1].id, recovered.replacedWork.autoAnalysis?.formations[0].dancers[1].id);
});

test("旧档舞者缺名或姓名不是字符串时，标记回退到编号，保留其他人的名字、坐标和原始站位", () => {
  for (const name of [{}, [null], undefined, null, 9]) {
    const people = [{ ...dancers[0], name }, { ...dancers[1], name: "小舟" }];
    const cards = [{ ...formations[0], dancers: people, rawDancers: people }];
    const analysis = { ...run, formations: cards, segments: [{ ...segment, dancers: people }] };
    const opened = importProjectJSON(JSON.stringify({ ...file, formations: cards, autoAnalysis: analysis,
      analysisPreview: analysis, replacedWork: { formations: cards, autoAnalysis: analysis } }));
    assert.ok(opened?.autoAnalysis && opened.analysisPreview && opened.replacedWork?.autoAnalysis);
    const copies = [opened.autoAnalysis, opened.analysisPreview, opened.replacedWork.autoAnalysis];
    for (const card of [opened.formations[0], opened.replacedWork.formations[0], ...copies.map(r => r.formations[0])]) {
      assert.deepEqual(dancerNames([card]), new Map([[2, "小舟"]]));
      for (const positions of [card.dancers, card.rawDancers!]) {
        assert.deepEqual(positions.map(p => dancerMarkerLabel(p).inside), ["1", "2"]);
        assert.deepEqual(positions, [{ ...dancers[0], name: "1" }, people[1]]);
      }
    }
    for (const copy of copies) assert.deepEqual(copy.segments[0].dancers, opened.formations[0].dancers);
  }
});
