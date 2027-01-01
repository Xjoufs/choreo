// 2026-11-30：认人第 1 步（点名挑时刻 + 颜色纠错 + 排除法收紧）行为测试
import assert from "node:assert/strict";
import test from "node:test";

import {
  ANCHOR_CHOICE_MIN_GAP_S,
  MAX_ANCHORS,
  initialAnchorCount,
  nearestClickableTime,
  pickNextAnchorChoice,
  pickNextAnchorTime,
  pickNextAnchorTimeLegacy,
} from "../src/cv/anchorChoice";
import {
  COLOUR_CORRECTION_DEFAULTS,
  mergeColourFallback,
  prepareIdentityVideo,
  runIdentity,
  type AnchorClicks,
  type IdentityLabel,
  type IdentityRawFrame,
  type IdentityResult,
} from "../src/cv/identity";
import { runFrozen } from "../src/cv/identity/pipeline";
import { reconcileFrameLabels, unassignedRouteEvidence } from "../src/cv/identity/frameConflicts";
import {
  GUESSED_IDENTITY_CONFIDENCE,
  fillUnlabelledByElimination,
} from "../src/cv/identityFrames";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { HIST_BINS, HIST_REGIONS } from "../src/types/videoDetection";

const SIZE = { width: 1000, height: 500 };

function makeHist(bin: number): Float32Array {
  const h = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
  return h;
}

// ---------------------------------------------------------------------------
// B. 点名挑时刻（initialAnchorCount / MAX_ANCHORS / nearestClickableTime / pickNextAnchorChoice）
// ---------------------------------------------------------------------------

test("initialAnchorCount clamps ceil(durationS / 45) to [3, 5] and MAX_ANCHORS is 8", () => {
  assert.equal(MAX_ANCHORS, 8);
  assert.equal(ANCHOR_CHOICE_MIN_GAP_S, 10);
  assert.equal(initialAnchorCount(0), 3);
  assert.equal(initialAnchorCount(30), 3);
  assert.equal(initialAnchorCount(90), 3);
  assert.equal(initialAnchorCount(135), 3);
  assert.equal(initialAnchorCount(136), 4);
  assert.equal(initialAnchorCount(180), 4);
  assert.equal(initialAnchorCount(181), 5);
  assert.equal(initialAnchorCount(208.7), 5);
  assert.equal(initialAnchorCount(600), 5);
});

test("nearestClickableTime snaps occluded/overlapping moments to the closest clear frame within +-windowS", () => {
  // 2 个人，0..10s @ 10Hz：4.0..5.2s 两人完全重叠（不可点），其余时刻分开在 x=200 与 x=800。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 100; i += 1) {
    const pts = Math.round(i * 100) / 1000;
    const overlapping = pts >= 4.0 && pts <= 5.2;
    frames.push({
      frameIndex: i,
      pts,
      detections: overlapping
        ? [
          { bbox: [450, 100, 550, 400], score: 0.9, hist: null, valid: null },
          { bbox: [460, 100, 560, 400], score: 0.9, hist: null, valid: null },
        ]
        : [
          { bbox: [150, 100, 250, 400], score: 0.9, hist: null, valid: null },
          { bbox: [750, 100, 850, 400], score: 0.9, hist: null, valid: null },
        ],
    });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  // 本身可点的时刻直接返回该时刻
  assert.equal(nearestClickableTime(video, 2, 2.0, 3), 2.0);
  // 4.2s 不可点，向前 0.3s（3.9s）比向后 1.1s（5.3s）近，应挪到 3.9s
  assert.equal(nearestClickableTime(video, 2, 4.2, 3), 3.9);
  // 5.0s 不可点，向后 0.3s（5.3s）比向前 1.1s（3.9s）近，应挪到 5.3s
  assert.equal(nearestClickableTime(video, 2, 5.0, 3), 5.3);
  // 窗口缩到 0.2s 时 4.5s 周围没有可点帧 -> null
  assert.equal(nearestClickableTime(video, 2, 4.5, 0.2), null);
});

test("pickNextAnchorChoice targets after-crossing, after-missing, and gap moments and keeps legacy compatibility", () => {
  // 60 秒、2 人：0..60s 平时分开；27..29s 两人交叉互换左右；其余时刻平稳。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 600; i += 1) {
    const pts = Math.round(i * 100) / 1000;
    const t = Math.max(0, Math.min(1, (pts - 27) / 2));
    const x1 = 200 + 600 * t;
    const x2 = 800 - 600 * t;
    frames.push({
      frameIndex: i,
      pts,
      detections: [
        { bbox: [x1 - 40, 100, x1 + 40, 400], score: 0.9, hist: null, valid: null },
        { bbox: [x2 - 40, 100, x2 + 40, 400], score: 0.9, hist: null, valid: null },
      ],
    });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false });
  const allLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    allLabels.push({ pos, det: 0, dancer: 1, source: "hard" });
    allLabels.push({ pos, det: 1, dancer: 2, source: "hard" });
  }

  const first = pickNextAnchorChoice(video, 2, [], [], null);
  assert.ok(first);
  assert.deepEqual(first.reason, { kind: "first" });
  assert.equal(pickNextAnchorTime(video, 2, [], [], null), first.time);
  assert.equal(pickNextAnchorTimeLegacy(video, 2, [], [], null), first.time);
  assert.deepEqual(pickNextAnchorTime(video, 2, [], [], null, { withReason: true }), first);

  // 第 2 次：已有锚点 [0]，27..29s 有明显交叉 -> 挑交叉结束后的 30s，原因为 after-crossing 且包含 1、2 号
  const second = pickNextAnchorChoice(video, 2, [0], [], allLabels);
  assert.ok(second);
  assert.equal(second.time, 30);
  assert.equal(second.reason.kind, "after-crossing");
  if (second.reason.kind === "after-crossing") {
    assert.deepEqual(second.reason.dancers, [1, 2]);
  }

  // 第 3 次：已有锚点 [0, 30]，27..29s 已被 30s 确认不再重复触发 -> 挑离已有点名最远的 60s（gap）
  const third = pickNextAnchorChoice(video, 2, [0, 30], [], allLabels);
  assert.ok(third);
  assert.equal(third.time, 60);
  assert.equal(third.reason.kind, "gap");

  // 缺号情形：42..44s 2 号没有编号 -> 挑 45s，原因为 after-missing
  const withMissing = allLabels.filter((l) => !(l.dancer === 2 && video.pts[l.pos] >= 42 && video.pts[l.pos] <= 44));
  const afterMissing = pickNextAnchorChoice(video, 2, [0, 30], [], withMissing);
  assert.ok(afterMissing);
  assert.equal(afterMissing.time, 45);
  assert.equal(afterMissing.reason.kind, "after-missing");
});

// ---------------------------------------------------------------------------
// C.1 颜色纠错（切开主模型矛盾段、双方互换解死锁、点名硬约束、弱颜色不乱改）
// ---------------------------------------------------------------------------

test("mergeColourFallback cuts contradicted main segments and resolves a 2-way swap while protecting anchor clicks", () => {
  // 2 个人（颜色 bin 10 vs bin 70），10 秒 @ 10Hz，中间 4.0..5.4s 空档；0s 处点名。
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 100; i += 1) {
    const hidden = i >= 40 && i < 55;
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: hidden
        ? []
        : [
          { bbox: [100, 100, 200, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
          { bbox: [700, 100, 800, 400], score: 0.9, hist: makeHist(70), valid: [true, true, true] },
        ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }] }];
  const colour = runFrozen(colourVideo, 2, clicks);

  // 构造主模型在 5.5s 之后把 1、2 号完全互换（1->2、2->1）的错误结果，0..3.9s 正确
  const wrongMainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < 100; pos += 1) {
    if (pos >= 40 && pos < 55) continue;
    const swapped = pos >= 55;
    wrongMainLabels.push({ pos, det: 0, dancer: swapped ? 2 : 1, source: swapped ? "rule1" : "hard" });
    wrongMainLabels.push({ pos, det: 1, dancer: swapped ? 1 : 2, source: swapped ? "rule1" : "hard" });
  }
  const main: IdentityResult = {
    labels: wrongMainLabels,
    anchorFrameTimes: [0],
    usableClicks: [2],
    cuts: 0,
    stats: {},
  };

  const merged = mergeColourFallback(main, colourVideo, colour);
  assert.ok(merged.corrected >= 80, `expected >= 80 corrected detections, got ${merged.corrected}`);
  assert.ok(merged.cutMainSegments >= 2, `expected >= 2 cut segments, got ${merged.cutMainSegments}`);
  // 5.5s 之后全部被颜色纠回 det 0 -> 1、det 1 -> 2，且每帧每个编号只出现一次
  const afterLabels = merged.labels.filter((l) => l.pos >= 55);
  assert.equal(afterLabels.length, 90);
  for (const l of afterLabels) {
    assert.equal(l.dancer, l.det + 1);
    assert.equal(l.source, "appearance");
  }
  // 0s 的点名硬约束始终保持原编号
  const at0 = merged.labels.filter((l) => l.pos === 0);
  assert.deepEqual(at0.map((l) => [l.det, l.dancer]), [[0, 1], [1, 2]]);
});

test("原号被遮挡而缺少颜色样本时，另一框的颜色不能单方面推翻未经过并框的点名轨迹", () => {
  const frames: IdentityRawFrame[] = Array.from({ length:80 }, (_,i) => ({
    frameIndex:i, pts:i/10, detections:i >= 20 && i < 35 ? [] : [
      { bbox:[100,100,200,400], score:.95, hist:makeHist(10), valid:[true,true,true] },
      { bbox:[700,100,800,400], score:.95, hist:makeHist(70), valid:[true,true,true] },
    ],
  }));
  for (const f of frames.slice(35)) {
    f.detections.push({ bbox:[580,100,680,400], score:.95, hist:null, valid:null });
  }
  const video = prepareIdentityVideo(frames,SIZE,{ hz:10 });
  const colour = runFrozen(video,2,[{ pts:0,points:[{ dancer:1,x:.15,y:.5 },{ dancer:2,x:.75,y:.5 }] }]);
  const merge = (source: IdentityLabel["source"], mergeTime?: number) => {
    const labels: IdentityLabel[] = [];
    for (let pos = 0; pos < frames.length; pos++) {
      if (!frames[pos].detections.length) continue;
      labels.push({ pos,det:1,dancer:2,source:"hard" },pos < 20 ? { pos,det:0,dancer:1,source:"hard" } :
        { pos,det:2,dancer:1,source,mergeTime });
    }
    const main: IdentityResult = { labels,anchorFrameTimes:[0],usableClicks:[2],cuts:0,stats:{} };
    return mergeColourFallback(main,video,colour).labels.filter(p => p.pos >= 35);
  };
  for (const [source,time,expected] of [["hard",undefined,2],["rule2",undefined,0],["hard",0,0]] as const) {
    const labels = merge(source,time);
    assert.equal(labels.length,90);
    for (let pos=35;pos<80;pos++) {
      const row = labels.filter(p => p.pos === pos);
      assert.deepEqual(row.filter(p => p.dancer === 1).map(p => p.det),[expected],source+" "+time);
      assert.deepEqual(row.filter(p => p.dancer === 2).map(p => p.det),[1]);
    }
  }
});

test("主轨迹错接又没有外观时，另一支从同一次点名连到的实框仍可纠正原号", () => {
  const frames: IdentityRawFrame[] = Array.from({ length: 46 }, (_, pos) => ({
    frameIndex: pos, pts: pos / 10,
    detections: [
      { bbox: [100, 100, 200, 400], score: .95, hist: makeHist(10), valid: [true, true, true] },
      { bbox: [700, 100, 800, 400], score: .95, hist: makeHist(70), valid: [true, true, true] },
      { bbox: [300, 100, 400, 400], score: .95, hist: null, valid: null },
    ],
  }));
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const colour = runFrozen(video, 2, [{ pts: 0, points: [
    { dancer: 1, x: .15, y: .5 }, { dancer: 2, x: .75, y: .5 },
  ] }]);
  for (const id of [1, 2]) {
    const labels: IdentityLabel[] = [];
    for (let pos = 0; pos < frames.length; pos++) {
      for (const dancer of [1, 2]) {
        const det = pos >= 20 && pos < 26 && dancer === id ? 2 : dancer - 1;
        labels.push({ pos, det, dancer, source: "hard" });
      }
    }
    const main: IdentityResult = { labels, anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {} };
    const merged = mergeColourFallback(main, video, colour);
    assert.equal(merged.labels.length, labels.length);
    for (const label of merged.labels) {
      assert.equal(label.det, label.dancer - 1, `frame ${label.pos}, dancer ${label.dancer}`);
    }
  }
});

test("同色旁人从遮挡中出现时，另一路从点名接到旁人的轨迹不能仅凭颜色抢号", () => {
  const size = { width: 1200, height: 500 };
  function person(x: number, bin: number, visible = true): IdentityRawFrame["detections"][number] {
    return {
      bbox: [x - 50, 100, x + 50, 400], score: .95,
      hist: visible ? makeHist(bin) : null, valid: visible ? [true, true, true] : null,
    };
  }
  for (const step of [16, 24, 32]) {
    const frames = Array.from({ length: 41 }, (_, i) => {
      const dx = step * Math.max(-6, Math.min(i - 20, 6));
      const detections = [person(420 + dx, 10, i <= 20), person(1050, 70)];
      if (i > 20) detections.push(person(420 - dx, 10));
      return { frameIndex: i, pts: i / 10, detections };
    });
    const clicks = [{ pts: 0, points: [
      { dancer: 1, x: (420 - step * 6) / size.width, y: .5 }, { dancer: 2, x: 1050 / size.width, y: .5 },
    ] }];
    const motion = prepareIdentityVideo(frames, size, { hz: 10, colourCues: false, tracking: "auto" });
    const colourFallback = prepareIdentityVideo(frames, size, { hz: 10 });
    const result = runIdentity(motion, 2, clicks, { colourFallback });
    // 对照：旁人还被主支误标为 2。能否决旁人是 2，不能证明旁人就是 1。
    const mistaken = runIdentity(motion, 2, clicks);
    const displaced = mistaken.labels.map(l => l.pos > 20 && l.dancer === 2
      ? { ...l, det: 2, source: "rule1" as const } : l);
    const fixed = mergeColourFallback({ ...mistaken, labels: displaced }, colourFallback, runFrozen(colourFallback, 2, clicks));
    for (let pos = 21; pos <= 40; pos++) {
      const row = result.labels.filter(l => l.pos === pos);
      assert.deepEqual(row.map(l => [l.det, l.dancer]), [[0, 1], [1, 2]], `step ${step} frame ${pos}`);
      assert.deepEqual(fixed.labels.filter(l => l.pos === pos).map(l => [l.det, l.dancer]), [[0, 1], [1, 2]],
        `displaced step ${step} frame ${pos}`);
    }
    // 弱号只剩一个样本时，不能从时间不相邻或空间上已是另一人的占号框拼出纠错依据。
    if (step === 24) {
      for (const [gap, distant] of [[true, false], [false, true]] as const) {
        const raw = frames.map(f => ({ ...f, detections: distant && f.frameIndex > 20
          ? [...f.detections, person(790, 70)] : f.detections }));
        const labels = displaced.filter(l => !gap || l.dancer !== 2 || l.pos <= 21 || l.pos >= 33)
          .map(l => distant && l.dancer === 2 && l.pos === 21 ? { ...l, det: 3 } : l);
        const video = prepareIdentityVideo(raw, size, { hz: 10 });
        const merged = mergeColourFallback({ ...mistaken, labels }, video, runFrozen(video, 2, clicks));
        assert.deepEqual(merged.labels.filter(l => l.pos === 21 && l.dancer === 2).map(l => l.det),
          [distant ? 3 : 2], gap ? "separated in time" : "separated in space");
      }
    }
  }
});

test("交叉后两条点名轨迹均保持正确时，一侧缺色、另一侧变色不能造成错换或丢号", () => {
  const size = { width: 1200, height: 500 };
  for (const step of [16, 24, 32]) {
    const frames: IdentityRawFrame[] = [];
    for (let i = 0; i <= 40; i++) {
      const dx = step * Math.max(-6, Math.min(i - 20, 6));
      const person = (x: number, bin: number | null): IdentityRawFrame["detections"][number] => ({
        bbox: [x - 50, 100, x + 50, 400], score: .95,
        hist: bin === null ? null : makeHist(bin), valid: bin === null ? null : [true, true, true],
      });
      const detections = [person(420 + (i === 20 ? -.3 * step : dx), i <= 20 ? 10 : null), person(1050, 70)];
      if (i !== 20) detections.push(person(420 - dx, i <= 20 ? 30 : 10));
      frames.push({ frameIndex: i, pts: i / 10, detections });
    }
    const clicks = [{ pts: 0, points: [
      { dancer: 1, x: (420 - 6 * step) / size.width, y: .5 }, { dancer: 2, x: 1050 / size.width, y: .5 },
      { dancer: 3, x: (420 + 6 * step) / size.width, y: .5 },
    ] }];
    const motion = prepareIdentityVideo(frames, size, { hz: 10, colourCues: false, tracking: "auto" });
    const colourFallback = prepareIdentityVideo(frames, size, { hz: 10 });
    const merged = runIdentity(motion, 3, clicks, { colourFallback });
    for (let pos = 21; pos <= 40; pos++) {
      const row = merged.labels.filter(l => l.pos === pos);
      assert.deepEqual(row.map(l => [l.det, l.dancer]), [[0, 1], [1, 2], [2, 3]], `step ${step} frame ${pos}`);
    }
  }
});

test("走位线索须来自独立外观判定，另一人占号、运动冲突、负证据与点名均不使用", () => {
  for (const k of [3,5,8]) {
    const frames: IdentityRawFrame[] = Array.from({length:12}, (_,pos) => ({
      frameIndex:pos, pts:pos/10, detections:Array.from({length:k},(_,i) => ({
        bbox:[20+i*120,100,100+i*120,400],score:.98,hist:makeHist(i*5),valid:[true,true,true],
      })),
    }));
    const clicks = [{pts:.4,points:Array.from({length:k},(_,i)=>({dancer:i+1,x:(60+i*120)/1000,y:.5}))}];
    const prepare = (colourCues:boolean) => {
      const video=prepareIdentityVideo(frames,SIZE,{hz:10,tracking:"auto",colourCues});
      return {video,run:runFrozen(video,k,clicks)};
    };
    const main=prepare(false), colour=prepare(true);
    const labels:IdentityLabel[]=Array.from({length:k-1},(_,i)=>({pos:8,det:i,dancer:i+1,source:"hard"}));
    const solve=()=>unassignedRouteEvidence({labels},main,colour,k);
    const ma=main.run.final, ca=colour.run.final;
    const g=main.video.frameStart[8]+k-1;
    const m=ma.pieces.pidOfDet[g], c=ca.pieces.pidOfDet[g];
    assert.ok(m>=0&&c>=0);
    ma.labels.delete(m);
    assert.deepEqual(solve(),[]);
    ca.source.set(c,"appearance");
    assert.deepEqual(solve(),[{pos:8,det:k-1,dancer:k}]);
    assert.deepEqual(unassignedRouteEvidence({labels,excludedDetections:[{pos:8,det:k-1}]},main,colour,k),[]);
    assert.deepEqual(unassignedRouteEvidence({labels:labels.map(p=>({...p,pos:4}))},main,colour,k),[]);
    ca.labels.set(c,1);
    assert.deepEqual(solve(),[]);
    ca.labels.set(c,k);
    ma.labels.set(m,1);
    assert.deepEqual(solve(),[]);
    ma.labels.delete(m);
    ca.labels.set(ca.pieces.pidOfDet[g-1],1);
    assert.deepEqual(solve(),[]);
  }
});

test("单帧争号优先保留双方直接点中的框，同轨双证据仅限当前帧", () => {
  const frames: IdentityRawFrame[] = Array.from({ length: 12 }, (_, pos) => ({
    frameIndex: pos, pts: pos / 10, detections: [100, 400, 700].map((x, i) => ({
      bbox: [x, 100, x + 100, 400], score: .95, hist: makeHist(i * 20), valid: [true, true, true],
    })),
  }));
  const clicks = [{ pts: .4, points: [{ dancer: 1, x: .15, y: .5 }, { dancer: 2, x: .75, y: .5 }] }];
  const prepare = (colourCues: boolean) => {
    const video = prepareIdentityVideo(frames, SIZE, { hz: 10, tracking: "auto", colourCues });
    return { video, run: runFrozen(video, 2, clicks) };
  };
  const main = prepare(false), colour = prepare(true);
  const won: IdentityLabel = { pos: 4, det: 0, dancer: 1, source: "hard" };
  const lost: IdentityLabel = { pos: 4, det: 1, dancer: 1, source: "rule1" };
  const labels = [won, lost];
  const solve = (list = labels) => reconcileFrameLabels({ labels: list }, main, colour, COLOUR_CORRECTION_DEFAULTS);
  assert.deepEqual(solve(), [{ ...won, frameOnly: true }]);
  assert.deepEqual(solve([lost, won]), solve());
  assert.equal(won.frameOnly, undefined);
  const sameTrack: IdentityLabel[] = [{ ...won, pos: 8 }, { ...lost, pos: 8, source: "rule2" }];
  assert.deepEqual(solve(sameTrack), [{ ...sameTrack[0], frameOnly: true }]);
  for (const list of [[won], [won, { ...lost, source: "hard" as const }], [won, { ...lost, frameOnly: true as const }],
    [{ ...won, mergeTime: 0 }, lost], [won, lost, { ...lost, det: 2 }]]) {
    assert.equal(solve(list), list);
  }
  // 同帧点名了两个人，第二个点中的框被排除法误分给第一个编号。
  const wrong: IdentityLabel = { ...lost, source: "rule2", det: 2, mergeTime: .2 };
  const clicked = [won, wrong];
  const restored = [{ ...won, frameOnly: true }, { pos: 4, det: 2, dancer: 2, source: "hard", frameOnly: true }];
  assert.deepEqual(solve(clicked), restored);
  assert.deepEqual(solve([...clicked].reverse()).reverse(), restored);
  assert.equal(wrong.dancer, 1);
  assert.equal(reconcileFrameLabels({ labels: clicked, excludedDetections: [wrong] }, main, colour, COLOUR_CORRECTION_DEFAULTS), clicked);
  const occupied = [...clicked, { ...lost, dancer: 2 }];
  assert.equal(solve(occupied), occupied);
  // 只点了 2，规则却把 1、2 互换。没有同号冲突，仍必须保护被点中的框。
  const partial = [{ pts: .4, points: [clicks[0].points[1]] }];
  const m = { video: main.video, run: runFrozen(main.video, 2, partial) };
  const c = { video: colour.video, run: runFrozen(colour.video, 2, partial) };
  const swapped = [wrong, { ...lost, dancer: 2 }];
  const correct = (list: IdentityLabel[]) => reconcileFrameLabels({ labels: list }, m, c, COLOUR_CORRECTION_DEFAULTS);
  assert.deepEqual(correct(swapped), [restored[1]]);
  assert.deepEqual(correct([wrong]), [restored[1]]);
  assert.deepEqual(correct([...swapped].reverse()), [restored[1]]);
  assert.equal(swapped[0].dancer, 1);
  for (const keep of [
    [{ ...wrong, pos: 3 }, { ...swapped[1], pos: 3 }],
    [wrong, { ...swapped[1], source: "hard" as const }],
    [{ ...wrong, source: "appearance" as const }, swapped[1]],
    [wrong, { ...swapped[1], frameOnly: true as const }],
    [wrong, { ...swapped[1], det: wrong.det }],
  ]) assert.equal(correct(keep), keep);
  assert.equal(reconcileFrameLabels({ labels: swapped, excludedDetections: [lost] }, m, c, COLOUR_CORRECTION_DEFAULTS), swapped);
  // 同一页重复提交不能让整片保护失效；矛盾点击不能当作唯一证据。
  c.run.anchors.push(c.run.anchors[0]);
  m.run.anchors.push(m.run.anchors[0]);
  assert.deepEqual(correct(swapped), [restored[1]]);
  const conflict: [number, number] = [m.video.frameStart[4] + 1, 2];
  m.run.anchors[0].labels.push(conflict);
  c.run.anchors[0].labels.push(conflict);
  assert.equal(correct(swapped), swapped);
  const missing = colour.run.anchors[0].labels.pop()!;
  assert.equal(solve(clicked), clicked);
  colour.run.anchors[0].labels.push(missing);
  assert.equal(reconcileFrameLabels({ labels, excludedDetections: [won] }, main, colour, COLOUR_CORRECTION_DEFAULTS), labels);
  const saved = colour.run.anchors[0].labels.pop()!;
  assert.equal(solve(), labels);
  colour.run.anchors[0].labels.push(saved);
  const pid = colour.run.final.pieces.pidOfDet[colour.video.frameStart[8]];
  colour.run.final.source.delete(pid);
  assert.equal(solve(sameTrack), sameTrack);
  assert.deepEqual(solve(), [{ ...won, frameOnly: true }]);
  colour.video.bbox[0]++;
  assert.equal(solve(), labels);
});

test("同轨两路都硬也可能串人，争号处外观明确指向同轮另一人时不裁决", () => {
  const frames: IdentityRawFrame[] = Array.from({ length: 36 }, (_, pos) => ({
    frameIndex: pos, pts: pos / 10, detections: [100, 400, 700].map((x, i) => ({
      bbox: [x, 100, x + 100, 400], score: .95, hist: makeHist(i * 20), valid: [true, true, true],
    })),
  }));
  const clicks = [{ pts: .4, points: [{ dancer: 1, x: .15, y: .5 }, { dancer: 2, x: .75, y: .5 }] }];
  const v = prepareIdentityVideo(frames, SIZE, { colourCues: false, tracking: "auto" });
  const w = prepareIdentityVideo(frames, SIZE);
  const main = { video: v, run: runFrozen(v, 2, clicks) };
  const colour = { video: w, run: runFrozen(w, 2, clicks) };
  const labels: IdentityLabel[] = [
    { pos: 30, det: 0, dancer: 1, source: "hard" }, { pos: 30, det: 1, dancer: 1, source: "rule2" },
  ];
  const won = reconcileFrameLabels({ labels }, main, colour, COLOUR_CORRECTION_DEFAULTS);
  assert.deepEqual(won, [{ ...labels[0], frameOnly: true }]);
  // 冻结两支已做出的轨迹判断，只替换争号附近实框的颜色。不能让污染后的整段图库自证。
  const changed = prepareIdentityVideo(frames.map(f => f.pts < 2 ? f : { ...f, detections: f.detections.map((p, i) =>
    i === 0 ? { ...p, hist: makeHist(40) } : p) }), SIZE);
  assert.equal(reconcileFrameLabels({ labels }, main, { video: changed, run: colour.run }, COLOUR_CORRECTION_DEFAULTS), labels);
  // 点名附近若有一帧混入当前错跟对象的颜色，取最相似样本就会错信这条轨迹。
  for (const dirty of [3, 5, 29, 31]) {
    const noisy = prepareIdentityVideo(frames.map((f, j) => ({ ...f, detections: f.detections.map((p, i) =>
      i === 0 && ((j >= 20) !== (j === dirty)) ? { ...p, hist: makeHist(40) } : p) })), SIZE);
    const video = { ...noisy, calibration: { ...noisy.calibration, neg: .55, pos: .85 } };
    assert.equal(reconcileFrameLabels({ labels }, main, { video, run: colour.run }, COLOUR_CORRECTION_DEFAULTS), labels);
  }
});

test("排除法错借整段时，仅复核未被颜色定号、实框对齐、另一编号空闲的连续段", () => {
  const frames: IdentityRawFrame[] = Array.from({ length: 80 }, (_, pos) => ({
    frameIndex: pos, pts: pos / 10, detections: pos >= 20 && pos < 45 ? [] : [
      { bbox: [100, 100, 200, 400], score: .95, hist: makeHist(10), valid: [true, true, true] },
      { bbox: [700, 100, 800, 400], score: .95, hist: makeHist(70), valid: [true, true, true] },
    ],
  }));
  const clicks = [{ pts: 0, points: [{ dancer: 1, x: .15, y: .5 }, { dancer: 2, x: .75, y: .5 }] }];
  frames[57].detections.push({ bbox: [400, 100, 500, 400], score: .95, hist: null, valid: null });
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  const c = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const run = runFrozen(video, 2, clicks), colour = runFrozen(c, 2, clicks);
  // 保留真实的点名、分段和颜色库，仅在合并前模拟错接和颜色漏认。
  const pid = run.final.pieces.pidOfDet[video.frameStart[45]];
  const missing = colour.final.pieces.pidOfDet[c.frameStart[45]];
  run.final.labels.set(pid, 2);
  run.final.source.set(pid, "rule2");
  colour.final.labels.delete(missing);
  colour.final.source.delete(missing);
  const labels: IdentityLabel[] = [];
  for (let pos = 0; pos < 20; pos++) {
    labels.push({ pos, det: 0, dancer: 1, source: "hard" }, { pos, det: 1, dancer: 2, source: "hard" });
  }
  for (let pos = 45; pos < 80; pos++) labels.push({ pos, det: 0, dancer: 2, source: "rule2" });
  const main: IdentityResult = { labels, anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {} };
  const baseline = mergeColourFallback(main, c, colour);
  assert.equal(baseline.labels.filter(l => l.pos >= 45 && l.dancer === 1).length, 0);
  const fixed = mergeColourFallback(main, c, colour, undefined, { video, run });
  assert.deepEqual(fixed.labels.filter(l => l.pos < 45), labels.filter(l => l.pos < 45));
  for (let pos = 45; pos < 80; pos++) {
    const row = fixed.labels.filter(l => l.pos === pos);
    assert.deepEqual(row.map(l => [l.det, l.dancer]), [[0, 1], [1, 2]]);
    assert.equal(row[0].frameOnly, true);
    assert.equal(row[0].mergeTime, 4.5);
    assert.equal(row[1].exclusionCore,undefined);
    if (pos === 60) assert.equal(row[0].exclusionCore,true);
  }
  const shifted = { ...video, bbox: video.bbox.slice() };
  shifted.bbox[video.frameStart[50] * 4] += 1;
  assert.deepEqual(mergeColourFallback(main, c, colour, undefined, { video: shifted, run }), baseline);
  const occupied: IdentityResult = { ...main, labels: [...labels, { pos: 57, det: 2, dancer: 1, source: "hard" }] };
  assert.deepEqual(mergeColourFallback(occupied, c, colour, undefined, { video, run }),
    mergeColourFallback(occupied, c, colour));
  run.final.source.set(pid, "rule1");
  assert.deepEqual(mergeColourFallback(main, c, colour, undefined, { video, run }), baseline);
});

// 模拟整段被长前缀的颜色覆盖。真实取样、两套原轨、点名、打分和合并，只构造两支分歧的分段。
function overlapReview(reverse = false, first = 1, fault = "") {
  const other = 4 - first, ids = [first, 2, other], xs = [150, 500, 850];
  const at = (i: number) => reverse ? 79 - i : i;
  const frames: IdentityRawFrame[] = Array.from({ length: 80 }, (_, pos) => {
    const i = at(pos), visible = i >= 44 || (fault === "extra" && i === 41) ? 3 : 2;
    return {
      frameIndex: pos, pts: pos / 10, detections: xs.slice(0, visible).map((x, j) => ({
        bbox: [x - 50, 100, x + 50, 400], score: .97, valid: [true, true, true],
        hist: makeHist(j === 0 ? i < 40 || fault === "wrong" ? 70 : 10 : j === 1 ? fault === "tie" ? 10 : 40 : 70),
      })),
    };
  });
  if (fault === "intruder") frames[at(41)].detections[0].hist = makeHist(90);
  if (fault === "blank") frames[at(41)].detections[0].valid = [false, false, false];
  const click = { pts: at(65) / 10, points: xs.map((x, j) => ({ x: x / 1000, y: .5, dancer: ids[j] })) };
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  const c = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const run = runFrozen(video, 3, [click]), colour = runFrozen(c, 3, [click]);
  const index = (i: number) => c.frameStart[at(i)];
  const labels: IdentityLabel[] = [];
  const override = c.detectionCount + 1;
  colour.final.labels.set(override, other);
  colour.final.source.set(override, "appearance");
  for (let pos = 0; pos < frames.length; pos++) {
    frames[pos].detections.forEach((_, det) => labels.push({ pos, det, dancer: ids[det], source: "hard" }));
    if (at(pos) < 44) colour.final.pieces.pidOfDet[c.frameStart[pos]] = override;
  }
  // 各号使用独立点名段，不让争议框进入自己的参照。
  colour.final.seeds.clear();
  ids.forEach((id, j) => colour.final.seeds.set(id, [Int32Array.from({ length: 15 }, (_, i) => index(55 + i) + j)]));
  if (fault !== "clear") video.clean[index(39)] = c.clean[index(39)] = 0;
  if (fault !== "weak") video.overlapped[index(39)] = c.overlapped[index(39)] = 1;
  if (fault === "fallback") c.calibration = { ...c.calibration, pos: .7, source: "fallback" };
  if (fault === "intruder") c.calibration = { ...c.calibration, neg: .1 };
  if (fault === "flat") c.calibration = { ...c.calibration, pos: .41, neg: .4 };
  if (fault === "third") {
    const rival = override + 1;
    colour.final.pieces.pidOfDet[index(49) + 2] = rival;
    colour.final.labels.set(rival, 2);
    colour.final.source.set(rival, "hard");
  }
  if (fault === "edge") colour.final.pieces.pidOfDet[index(39)] = -1;
  if (fault === "split") colour.final.pieces.pidOfDet[index(42)] = -1;
  if (fault === "one") video.clean[index(39)] = 1;
  if (fault === "short") video.clean[index(41)] = c.clean[index(41)] = 0;
  if (fault === "self") colour.final.seeds.get(first)![0][0] = index(41);
  if (fault === "gap") c.pts[at(50)] = video.pts[at(50)] += .1;
  if (fault === "cut") video.trackletOf[index(49)] = -1;
  if (fault === "lost") video.trackletOf[index(48) + 2] = -1;
  if (fault === "uncertain") labels.find(l => l.pos === at(41) && !l.det)!.mergeTime = 4;
  if (fault === "mismatch") run.anchors[0].labels.pop();
  if (fault === "missing") labels.find(l => l.pos === at(42) && l.det === 1)!.dancer = first;
  if (fault === "shift") video.pts[0] += .01;
  const main = { labels, anchorFrameTimes: [click.pts], usableClicks: [3], cuts: 0, stats: {} };
  const old = mergeColourFallback(main, c, colour);
  const result = mergeColourFallback(main, c, colour, undefined, { video, run });
  return { at, first, other, old, result };
}

test("遮挡后外观换人，只恢复能连续追到点名的末段，时间和编号对调不改变裁决", () => {
  for (const reverse of [false, true]) for (const first of [1, 3]) {
    const { at, other, old, result } = overlapReview(reverse, first);
    const tail = [40, 41, 42, 43].map(at);
    const changed = (p: IdentityLabel) => p.det === 0 && tail.includes(p.pos);
    assert.equal(old.labels.filter(p => changed(p) && p.dancer === other).length, 4);
    assert.equal(result.corrected, old.corrected - 4);
    assert.deepEqual(result.labels.filter(p => !changed(p)), old.labels.filter(p => !changed(p)));
    assert.deepEqual(result.labels.filter(changed), tail.sort((a,b) => a-b).map(pos => ({
      pos, det: 0, dancer: first, source: "hard", frameOnly: true, mergeTime: tail[0] / 10, displacedDancer: other,
    })));
  }
});

test("遮挡后服色有歧义、点名断开、占号或证据不独立时，保留原来的纠错", () => {
  for (const fault of ["clear", "one", "short", "wrong", "tie", "self", "gap", "cut", "lost", "uncertain",
    "mismatch", "shift", "missing", "extra", "weak", "fallback", "edge", "split", "intruder", "blank", "third", "flat"]) {
    const { old, result } = overlapReview(false, 1, fault);
    assert.deepEqual(result, old, fault);
  }
});

test("排除法改号不能靠编号顺序打破同色平局，外观可分时仍可认回原人", () => {
  for (const same of [false, true]) for (const first of [1, 3]) {
    const size = { width: 1200, height: 500 };
    const frames: IdentityRawFrame[] = Array.from({ length: 80 }, (_, i) => ({
      frameIndex: i, pts: i / 10, detections: i >= 20 && i < 45 ? [] :
        [150, 750, 1040].slice(0, i < 20 ? 3 : 2).map((x, j) => ({
          bbox: [x - 50, 100, x + 50, 400], score: .95,
          hist: makeHist([10, 70, same ? 10 : 40][j]), valid: [true, true, true],
        })),
    }));
    const clicks = [{ pts: 0, points: [150, 750, 1040].map((x, j) => ({
      dancer: [first, 2, 4 - first][j], x: x / size.width, y: .5,
    })) }];
    const video = prepareIdentityVideo(frames, size, { hz: 10, colourCues: false, tracking: "auto" });
    const c = prepareIdentityVideo(frames, size, { hz: 10 });
    const run = runFrozen(video, 3, clicks), colour = runFrozen(c, 3, clicks);
    const labels: IdentityLabel[] = [];
    for (let pos = 0; pos < 20; pos++) {
      clicks[0].points.forEach(({ dancer }, det) => labels.push({ pos, det, dancer, source: "hard" }));
    }
    for (let pos = 45; pos < 80; pos++) labels.push({ pos, det: 0, dancer: 2, source: "rule2" });
    const pid = run.final.pieces.pidOfDet[video.frameStart[45]];
    run.final.labels.set(pid, 2);
    run.final.source.set(pid, "rule2");
    const missing = colour.final.pieces.pidOfDet[c.frameStart[45]];
    colour.final.labels.delete(missing);
    colour.final.source.delete(missing);
    const main = { labels, anchorFrameTimes: [0], usableClicks: [3], cuts: 0, stats: {} };
    const actual = mergeColourFallback(main, c, colour, undefined, { video, run });
    if (same) assert.deepEqual(actual, mergeColourFallback(main, c, colour));
    else assert.equal(actual.labels.filter(l => l.pos >= 45 && l.det === 0 && l.dancer === first).length, 35);
  }
});

test("mergeColourFallback does not override main when dancers wear identical clothing", () => {
  // 两人穿一模一样的颜色（同 bin 10）：calibration 无法区分，颜色不得覆盖主模型
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 60; i += 1) {
    frames.push({
      frameIndex: i,
      pts: Math.round(i * 100) / 1000,
      detections: [
        { bbox: [100, 100, 200, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
        { bbox: [700, 100, 800, 400], score: 0.9, hist: makeHist(10), valid: [true, true, true] },
      ],
    });
  }
  const colourVideo = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.15, y: 0.5 }, { dancer: 2, x: 0.75, y: 0.5 }] }];
  const colour = runFrozen(colourVideo, 2, clicks);
  const mainLabels: IdentityLabel[] = [];
  for (let pos = 0; pos < 60; pos += 1) {
    const flipped = pos >= 30;
    mainLabels.push({ pos, det: 0, dancer: flipped ? 2 : 1, source: "rule1" });
    mainLabels.push({ pos, det: 1, dancer: flipped ? 1 : 2, source: "rule1" });
  }
  const merged = mergeColourFallback(
    { labels: mainLabels, anchorFrameTimes: [0], usableClicks: [2], cuts: 0, stats: {} },
    colourVideo,
    colour,
  );
  assert.equal(merged.corrected, 0);
  assert.equal(merged.cutMainSegments, 0);
});

// ---------------------------------------------------------------------------
// C.2 排除法收紧（只补缺 1 人 + 前后 1s 合理步速 + 不级联传播）
// ---------------------------------------------------------------------------

function makePoseFrame(
  timestamp: number,
  persons: Array<{ id: number; x: number; conf?: number }>,
  candidates: Array<{ x: number; score?: number }>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: SIZE,
    detectionCount: candidates.length,
    rawDetectionCount: candidates.length,
    detectionCandidates: candidates.map((c) => ({
      confidence: c.score ?? 0.9,
      keypoints: [],
      bbox: { x1: c.x - 40, y1: 100, x2: c.x + 40, y2: 400 },
      footPoint: { x: c.x, y: 400 },
    })),
    persons: persons.map((p) => ({
      targetDancerId: p.id,
      trackId: `dancer-${p.id}`,
      trackingState: "tracked",
      identityConfidence: p.conf ?? 1,
      confidence: 0.9,
      keypoints: [],
      bbox: { x1: p.x - 40, y1: 100, x2: p.x + 40, y2: 400 },
      footPoint: { x: p.x, y: 400 },
      needsReview: false,
    })),
    needsReview: persons.length < 3,
  };
}

test("fillUnlabelledByElimination fills a single missing dancer unless a real known place contradicts it, and never uses a guess as known", () => {
  // 3 个人（人高 300px）。审查第 1 轮必须改 2 起：一条补号链至少 5 帧；首尾矛盾不再只看前后 1 秒。
  // t=0.0：全员已知（1@200, 2@500, 3@800）
  // t=0.5–1.4：缺 2 号，空框一直在 x=550（链首离 t=0.0 的 2 号 50px）-> 整条补上（包括离真实编号超过 1 秒的帧）
  // t=3.0–3.4：缺 2 号，空框在 x=920（链尾离 t=3.5 的 2 号 x=200 达 720px > (0.5+2.5×0.1)×300=225px）-> 走不过去，整条不补
  //   （0.5–1.4 补的不当已知位置：不拿它去判 3.0 那一条）
  // t=3.5：全员已知（1@450, 2@200, 3@800）
  // t=4.5–4.7：缺 2 号，空框在 x=210，只有 3 帧 -> 成不了链，不补
  // t=5.0：缺 2、3 两人 -> 缺 >= 2 人，不应补
  const all = (t: number, two: number) => makePoseFrame(t, [{ id: 1, x: t < 3.45 ? 200 : 450 }, { id: 2, x: two }, { id: 3, x: 800 }],
    [{ x: t < 3.45 ? 200 : 450 }, { x: two }, { x: 800 }]);
  const missing2 = (t: number, box: number) => makePoseFrame(t, [{ id: 1, x: t < 3.45 ? 200 : 450 }, { id: 3, x: 800 }],
    [{ x: t < 3.45 ? 200 : 450 }, { x: box }, { x: 800 }]);
  const range = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 10) + 1 }, (_, k) => Math.round((from + k / 10) * 10) / 10);
  const frames: NativePoseFrameDetection[] = [
    all(0.0, 500),
    ...range(0.5, 1.4).map((t) => missing2(t, 550)),
    ...range(3.0, 3.4).map((t) => missing2(t, 920)),
    all(3.5, 200),
    ...range(4.5, 4.7).map((t) => missing2(t, 210)),
    makePoseFrame(5.0, [{ id: 1, x: 450 }], [{ x: 450 }, { x: 200 }, { x: 800 }]),
  ];
  // 帧是每秒 10 帧抽的、中间有空档：传 sampleFps = 10（审查第 2 轮 S3 起采样间隔按 1 / sampleFps 算；不传时按总时长 ÷ (帧数 − 1)
  // 估成 0.25 秒，最少帧数就成了 3）。
  const out = fillUnlabelledByElimination(frames, 3, 10);
  const at = (t: number) => out.find((frame) => Math.abs(frame.timestamp - t) < 1e-6)!;
  const two = (t: number) => at(t).persons.find((p) => p.targetDancerId === 2);
  const f05 = two(0.5);
  assert.ok(f05, "t=0.5 should be filled");
  assert.equal(f05.identityConfidence, GUESSED_IDENTITY_CONFIDENCE);
  assert.equal(f05.footPoint.x, 550);
  assert.equal(two(1.4)?.identityConfidence, GUESSED_IDENTITY_CONFIDENCE, "t=1.4 is filled: the whole chain, more than 1 s after the last real label");
  for (const t of range(3.0, 3.4)) assert.equal(two(t), undefined, `t=${t}: the chain cannot reach 2's next real place`);
  for (const t of range(4.5, 4.7)) assert.equal(two(t), undefined, `t=${t}: 3 frames are too short to be a chain`);
  assert.equal(at(5.0).persons.length, 1, "t=5.0 missing 2 dancers must not be filled");
});
