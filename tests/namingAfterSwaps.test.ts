/** 换过号以后又补点名：点名、对调怎么合到一起重新认人（src/cv/namingAfterSwaps.ts）。认人用假的：点名说什么，人没动过就一直是什么。 */
import assert from "node:assert/strict";
import test from "node:test";
import { briefAddNaming, describeAddNaming } from "../src/components/workflow/addNamingText";
import type { IdentityLabel, IdentityResult } from "../src/cv/identity/index";
import { namingsAsShown, recogniseAgain, type NamingClicks } from "../src/cv/namingAfterSwaps";
import { swapDancersFrom, withCorrection } from "../src/cv/runCorrections";
import type { AutoFormationAnalysisRun, IdentityMergeEventRecord } from "../src/types/nativePose";
import type { VideoDetectionResult } from "../src/types/videoDetection";

const SPOTS = [200, 500, 800, 1100];
const SIZE = { width: 1300, height: 1000 };
const box = (x: number) => ({ x1: x - 40, x2: x + 40, y1: 300, y2: 700 });
const detection: VideoDetectionResult = {
  source: "native", engine: "coreml", platform: "test", model: "fake", detectionFps: 10, durationSeconds: 40, imageSize: SIZE,
  frames: Array.from({ length: 400 }, (_, pos) => ({
    timestamp: pos / 10, detections: SPOTS.map((x) => ({ bbox: box(x), score: 0.9, footPoint: { x, y: 700 }, hist: null, valid: null })),
  })),
};
/** 按站的位置从左到右各点几号。 */
const naming = (pts: number, numbers = [1, 2, 3, 4]): NamingClicks => ({
  pts, points: numbers.map((dancer, spot) => ({ dancer, x: SPOTS[spot] / SIZE.width, y: 0.5 })).sort((p, q) => p.dancer - q.dancer),
});
const numbersOf = (clicks: NamingClicks) => SPOTS.map((x) => clicks.points.find((point) => Math.abs(point.x * SIZE.width - x) < 1)?.dancer);

/** 对调过的识别结果：corrections 按顺序做。 */
function runWith(swaps: Array<[time: number, a: number, b: number, end?: number]>, mergeEvents: IdentityMergeEventRecord[] = []): AutoFormationAnalysisRun {
  const start = {
    engine: "coreml", platform: "test", model: "fake", sampleFps: 10, expectedPeople: 4, segments: [], formations: [], formationTransitions: [],
    frames: detection.frames.map((frame) => ({
      timestamp: frame.timestamp, imageSize: SIZE, detectionCount: 4, rawDetectionCount: 4, needsReview: false,
      persons: SPOTS.map((x, spot) => ({ targetDancerId: spot + 1, trackId: `dancer-${spot + 1}`, trackingState: "tracked", confidence: 0.9, keypoints: [], bbox: box(x), footPoint: { x, y: 700 }, needsReview: false })),
    })),
    identity: { corrections: [], clicks: [naming(0), naming(30)], anchorTimes: [0, 30], mergeEvents },
  } as unknown as AutoFormationAnalysisRun;
  return swaps.reduce((run, [time, a, b, end]) => ({
    ...run, frames: swapDancersFrom(run.frames, time, a, b, end), identity: withCorrection(run.identity!, time, a, b, end),
  }), start);
}

/** 假的认人：同一个人被点成两个不同的号，这个人两次点名之间就没有号（真的认人也是这样去掉的）。 */
function solve(clicks: NamingClicks[]): IdentityResult {
  const labels: IdentityLabel[] = [];
  SPOTS.forEach((x, det) => {
    const said = clicks.flatMap((click) => click.points.filter((point) => Math.abs(point.x * SIZE.width - x) < 1).map((point) => ({ at: click.pts, dancer: point.dancer }))).sort((p, q) => p.at - q.at);
    detection.frames.forEach((frame, pos) => {
      const before = [...said].reverse().find((item) => item.at <= frame.timestamp + 1e-6);
      const after = said.find((item) => item.at >= frame.timestamp - 1e-6);
      if (before && after && before.dancer !== after.dancer) return;
      const dancer = (before ?? after)?.dancer;
      if (dancer !== undefined) labels.push({ pos, det, dancer, source: "hard" } as IdentityLabel);
    });
  });
  return { labels, anchorFrameTimes: clicks.map((click) => click.pts), usableClicks: [], cuts: 0 } as unknown as IdentityResult;
}

async function again(run: AutoFormationAnalysisRun, added: NamingClicks | null) {
  let solves = 0;
  const done = await recogniseAgain({
    run, clicks: namingsAsShown(run, run.identity!.clicks!), added, detection, clean: (clicks) => clicks,
    solve: async (clicks) => { solves += 1; return solve(clicks); },
  });
  assert.ok(done);
  const at = (time: number) => SPOTS.map((_, det) => done.result.labels.find((label) => label.pos === Math.round(time * 10) && label.det === det)?.dancer);
  return { ...done, solves, at };
}

test("对调盖住了旧点名，补的点名和眼下一致：编号都不变，没有人丢号", async () => {
  const run = runWith([[10, 2, 3]]);
  const done = await again(run, naming(5));
  assert.deepEqual([5, 9, 11, 35].map(done.at), [[1, 2, 3, 4], [1, 2, 3, 4], [1, 3, 2, 4], [1, 3, 2, 4]]);
  assert.deepEqual(done.corrections, [{ time: 10, a: 2, b: 3 }]);
  assert.deepEqual(done.clicks.map(numbersOf), [[1, 2, 3, 4], [1, 2, 3, 4], [1, 3, 2, 4]], "存下来的点名都是用户眼下看到的号");
  assert.deepEqual(done.withdrawn, []);
  assert.equal(done.solves, 1, "第一种认法就和眼下一样，不再多等一次");
  assert.equal(done.sourceLabels?.find(p => p.pos===110 && p.det===1)?.dancer,2);
  assert.equal(done.result.labels.find(p => p.pos===110 && p.det===1)?.dancer,3);
});

test("补的点名正好把对调的两个人换回来：那次对调撤回，旧点名也读回原来的号", async () => {
  const run = runWith([[10, 2, 3], [15, 1, 4]]);
  const done = await again(run, naming(20, [4, 2, 3, 1]));
  assert.deepEqual([5, 12, 35].map(done.at), [[1, 2, 3, 4], [1, 2, 3, 4], [4, 2, 3, 1]], "2、3 号换回来；1、4 号的对调没人改口");
  assert.deepEqual(done.corrections, [{ time: 15, a: 1, b: 4 }]);
  assert.deepEqual(done.withdrawn, [{ a: 2, b: 3 }]);
  assert.deepEqual(numbersOf(done.clicks.find((click) => click.pts === 30)!), [4, 2, 3, 1]);
});

test("「一直改到结尾」分两条记的，一起撤回", async () => {
  const done = await again(runWith([[10, 2, 3, 20], [20, 2, 3]]), naming(25));
  assert.deepEqual([12, 35].map(done.at), [[1, 2, 3, 4], [1, 2, 3, 4]]);
  assert.deepEqual(done.corrections, []);
});

test("对调开始以后这两人又和别人挤到一起过：只撤回挤过以后的那一段，前面的不动，也说清楚", async () => {
  const done = await again(runWith([[10, 2, 3]], [{ time: 18, dancers: [3, 4] }]), naming(25));
  assert.deepEqual(done.corrections, [{ time: 10, a: 2, b: 3, endTime: 18 }]);
  assert.deepEqual([12, 25, 35].map(done.at), [[1, 3, 2, 4], [1, 2, 3, 4], [1, 2, 3, 4]]);
  assert.deepEqual(done.withdrawn, [{ a: 2, b: 3, from: 18 }]);
  const said = { kind: "done", time: 25, moved: false, keptManual: 0 } as const;
  assert.match(describeAddNaming(25, { ...said, withdrawnSwaps: done.withdrawn })!, /对调（2 ↔ 3）.*0:18 以后的已撤回，前面的没动/);
  assert.match(describeAddNaming(25, { ...said, withdrawnSwaps: [{ a: 2, b: 3 }] })!, /对调（2 ↔ 3）.*已撤回。$/);
  // 手机上队形图上面只写短句：撤回了他自己做的对调，就在那一句里说；为什么撤回写在下面。
  assert.equal(briefAddNaming(25, { ...said, withdrawnSwaps: [{ a: 2, b: 3 }] }).brief, "已重新认人，撤回了 2 ↔ 3 的对调");
  assert.equal(briefAddNaming(25, { ...said, withdrawnSwaps: done.withdrawn }).brief, "已重新认人，0:18 后撤回 2 ↔ 3 的对调");
  assert.equal(briefAddNaming(25, { ...said, withdrawnSwaps: [{ a: 2, b: 3 }, { a: 1, b: 4 }] }).brief, "已重新认人，撤回了 2 次对调");
  assert.match(briefAddNaming(25, { ...said, withdrawnSwaps: [{ a: 2, b: 3 }] }).extra!, /对调（2 ↔ 3）.*已撤回。$/);
  assert.doesNotMatch(describeAddNaming(25, said)!, /撤回/);
});

test("补过一次以后再补一次：存下来的点名已经是换过的号，不会再换一遍", async () => {
  const run = runWith([[10, 2, 3]]);
  const first = await again(run, naming(5));
  const stored = { ...run, identity: { ...run.identity!, clicks: first.clicks, corrections: first.corrections } };
  const second = await again(stored, naming(20, [1, 3, 2, 4]));
  assert.deepEqual([5, 11, 35].map(second.at), [[1, 2, 3, 4], [1, 3, 2, 4], [1, 3, 2, 4]]);
  assert.deepEqual(second.clicks.map(numbersOf), [[1, 2, 3, 4], [1, 2, 3, 4], [1, 3, 2, 4], [1, 3, 2, 4]]);
});

test("补点名只按同帧实框核对，邻帧借框或左上角相似的框不触发换一套认法", async () => {
  for (const kind of ["borrowed","corner","score","joints"]) {
    const run = runWith([[10,2,3,28]]);
    for (const frame of run.frames.slice(100,200)) {
      const p = frame.persons[3];
      if (kind === "borrowed") p.bbox = box(1250);
      if (kind === "corner") p.bbox = {...box(1100),x1:box(200).x1};
      if (kind === "score") p.confidence = .64;
      if (kind === "joints") p.keypoints = [{name:"left_hip",x:1100,y:400,score:.9}];
    }
    const before = structuredClone(run);
    const done = await again(run,naming(5));
    assert.equal(done.solves,1,kind);
    assert.deepEqual(done.at(18),[1,3,2,4]);
    assert.deepEqual(run,before);
  }
});

test("对调在改认错的人：把对调也当成点名认得更好时用那一种", async () => {
  const run = runWith([[10, 2, 3, 28]]);
  // 当成没换过去认，2、3 号全丢了；当成点名认就都有。
  let asks = 0;
  const done = await recogniseAgain({
    run, clicks: namingsAsShown(run, run.identity!.clicks!), added: naming(5), detection, clean: (clicks) => clicks,
    solve: async (clicks) => {
      asks += 1;
      const result = solve(clicks);
      return clicks.some((click) => click.points.length === 2) ? result : { ...result, labels: result.labels.filter((label) => label.dancer === 1) };
    },
  });
  assert.equal(asks, 2);
  assert.equal(done?.sourceLabels,undefined,"已把对调当作点名，不再二次换号");
  assert.ok(done!.asked.some((click) => click.points.length === 2), "用的是带着对调的那一种");
  assert.ok(done!.clicks.every((click) => click.points.length === 4), "对调换算出来的点名不存进结果");
});

test("只换镜子线（没有新点名）：对调照旧；没有对调过的，点名原样", async () => {
  const kept = await again(runWith([[10, 2, 3]]), null);
  assert.deepEqual([5, 35].map(kept.at), [[1, 2, 3, 4], [1, 3, 2, 4]]);
  const plain = runWith([]);
  assert.deepEqual(namingsAsShown(plain, plain.identity!.clicks!), plain.identity!.clicks);
});
