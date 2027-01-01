import assert from "node:assert/strict";
import test from "node:test";

import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import type { FormationDancer } from "../src/types/formation";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

const dancers: FormationDancer[] = [{
  id: 1,
  name: "1",
  x: 50,
  y: 50,
  trackId: "track-1",
}];

function frame(
  timestamp = 10,
  trackId = "track-1",
  bbox = { x1: 400, y1: 200, x2: 600, y2: 800 },
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: [{
      trackId,
      trackingState: "tracked",
      identityConfidence: 0.9,
      confidence: 0.9,
      keypoints: [],
      footPoint: { x: 500, y: 800 },
      bbox,
      needsReview: false,
    }],
    needsReview: false,
  };
}

test("a matching analyzed box produces one normalized label", () => {
  assert.deepEqual(
    buildReviewVideoLabels({
      frames: [frame()],
      dancers,
      currentTime: 10,
      sampleFps: 1,
    }),
    [{
      dancerId: 1,
      trackId: "track-1",
      normalizedX: 0.5,
      normalizedY: 0.2,
      normalizedFootY: 0.8,
      normalizedHalfWidth: 0.1,
    }],
  );
});

test("video labels fail closed when time, dimensions, boxes, or tracks are unreliable", () => {
  const cases: Array<{ name: string; input: Parameters<typeof buildReviewVideoLabels>[0] }> = [
    {
      name: "stale frame",
      input: { frames: [frame(9.4)], dancers, currentTime: 10, sampleFps: 1 },
    },
    {
      name: "non-finite time",
      input: { frames: [frame()], dancers, currentTime: Number.NaN, sampleFps: 1 },
    },
    {
      name: "zero image size",
      input: {
        frames: [{ ...frame(), imageSize: { width: 0, height: 1000 } }],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "inverted box",
      input: {
        frames: [frame(10, "track-1", { x1: 600, y1: 800, x2: 400, y2: 200 })],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "out of bounds box",
      input: {
        frames: [frame(10, "track-1", { x1: -1, y1: 200, x2: 600, y2: 800 })],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "unknown track",
      input: { frames: [frame(10, "other-track")], dancers, currentTime: 10, sampleFps: 1 },
    },
  ];

  for (const item of cases) {
    assert.deepEqual(buildReviewVideoLabels(item.input), [], item.name);
  }
});

// ---- 2026-11-14：编号牌不挡脸 ----
import { REVIEW_TAG_SIZE, reviewTagPosition } from "../src/components/workflow/reviewVideoOverlay";

test("the number tag sits under the dancer's feet, clear of the whole body", () => {
  const [label] = buildReviewVideoLabels({ frames: [frame()], dancers, currentTime: 10, sampleFps: 1 });
  const rect = { renderedW: 400, renderedH: 400, offsetX: 10, offsetY: 30 };
  const tag = reviewTagPosition(label, rect);
  const bodyTop = rect.offsetY + 0.2 * rect.renderedH;
  const bodyBottom = rect.offsetY + 0.8 * rect.renderedH;
  assert.ok(tag.top >= bodyBottom, `tag top ${tag.top} must be below the feet at ${bodyBottom}`);
  assert.ok(tag.top > bodyTop + 100, "nowhere near the head");
  assert.equal(tag.left + REVIEW_TAG_SIZE / 2, rect.offsetX + 0.5 * rect.renderedW, "centred under the person");
});

test("with no room under the feet the tag stays at the dancer's own feet and never leaves the picture", () => {
  const rect = { renderedW: 400, renderedH: 400, offsetX: 0, offsetY: 0 };
  // 脚贴着画面底边：压在底边以内，仍在自己脚边；不挪到头顶（头顶是后排的人）。
  const low = reviewTagPosition({ normalizedX: 0.5, normalizedFootY: 0.99 }, rect);
  assert.equal(low.top, 400 - REVIEW_TAG_SIZE);
  assert.ok(low.top > 0.4 * 400, "below the head, on the dancer's own legs");
  // 人占满整个画面高度：同样压在画面底边以内。
  const full = reviewTagPosition({ normalizedX: 0.999, normalizedFootY: 1 }, rect);
  assert.equal(full.top, 400 - REVIEW_TAG_SIZE);
  assert.ok(full.left + REVIEW_TAG_SIZE <= 400);
});

// ---- 2026-12-23：前后站的时候，前排的牌子不能贴到后排的人身上 ----
import { reviewTagPositions } from "../src/components/workflow/reviewVideoOverlay";

test("a front dancer's tag stays on the front dancer when someone stands right behind", () => {
  const rect = { renderedW: 390, renderedH: 220, offsetX: 0, offsetY: 0 };
  // 前排：脚在画面底边；后排：正后方，头在前排头顶上方、脚在前排腰的位置。
  const front = { normalizedX: 0.5, normalizedY: 0.45, normalizedFootY: 0.99 };
  const back = { normalizedX: 0.5, normalizedY: 0.2, normalizedFootY: 0.7 };
  const [frontTag, backTag] = reviewTagPositions([front, back], rect);
  const backBody = { top: back.normalizedY * rect.renderedH, bottom: back.normalizedFootY * rect.renderedH };
  assert.ok(frontTag.top >= backBody.bottom, "front tag is below the back dancer's feet, not on their body");
  assert.ok(frontTag.top + REVIEW_TAG_SIZE <= rect.renderedH);
  assert.ok(backTag.top >= backBody.bottom, "back tag sits at the back dancer's own feet");
  assert.ok(backTag.top + REVIEW_TAG_SIZE <= frontTag.top, "the two tags do not overlap");
});

// 2026-12-23 盲审：后排的人脚被前排挡住时，脚下的牌子正好压在前排的人胸口，看起来像认错了人。
test("a back dancer hidden behind the front row gets the tag above their own head; the front row keeps theirs at the feet", () => {
  const rect = { renderedW: 390, renderedH: 220, offsetX: 0, offsetY: 0 };
  const front = { normalizedX: 0.5, normalizedY: 0.4, normalizedFootY: 0.9, normalizedHalfWidth: 0.06 };
  const back = { normalizedX: 0.52, normalizedY: 0.2, normalizedFootY: 0.62, normalizedHalfWidth: 0.05 };
  const [frontTag, backTag] = reviewTagPositions([front, back], rect);
  assert.ok(frontTag.top >= front.normalizedFootY * rect.renderedH, "front tag under the front dancer's feet");
  assert.ok(backTag.top + REVIEW_TAG_SIZE <= back.normalizedY * rect.renderedH, "back tag above the back dancer's head");
  assert.ok(backTag.top >= 0, "and still inside the picture");
  assert.deepEqual(reviewTagPositions([back, front], rect), [backTag, frontTag], "whatever order they arrive in");

  // 后排的人站在前排两人之间的空当里，脚露在外面：牌子照旧在脚下。
  const gapBack = { normalizedX: 0.7, normalizedY: 0.2, normalizedFootY: 0.62, normalizedHalfWidth: 0.05 };
  const [, gapTag] = reviewTagPositions([front, gapBack], rect);
  assert.ok(gapTag.top >= gapBack.normalizedFootY * rect.renderedH, "feet in the open: tag stays at the feet");

  // 三排：中间的人脚被前排挡住，头顶又是最后一排的人。两头都不干净，留在脚下，不挪到更后面的人身上。
  const last = { normalizedX: 0.52, normalizedY: 0.02, normalizedFootY: 0.45, normalizedHalfWidth: 0.05 };
  const [, middleTag] = reviewTagPositions([front, back, last], rect);
  assert.ok(middleTag.top >= back.normalizedFootY * rect.renderedH, "the middle dancer's tag stays at their own feet");
});

test("tags that would overlap move aside, keep to their own side, and stay inside the picture", () => {
  const rect = { renderedW: 300, renderedH: 200, offsetX: 10, offsetY: 5 };
  const boxes = (positions: Array<{ left: number; top: number }>) => positions.map((p) => ({ ...p, right: p.left + REVIEW_TAG_SIZE, bottom: p.top + REVIEW_TAG_SIZE }));
  const disjoint = (positions: Array<{ left: number; top: number }>) => boxes(positions).every((a, i, all) =>
    all.every((b, j) => i === j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  // 两个人肩并肩，脚一样低，中心只差 6 像素。
  const pair = [{ normalizedX: 0.5, normalizedFootY: 0.8 }, { normalizedX: 0.52, normalizedFootY: 0.8 }];
  const [left, right] = reviewTagPositions(pair, rect);
  assert.ok(disjoint([left, right]));
  assert.ok(left.left < right.left, "each tag stays on its own dancer's side");
  assert.equal(left.top, right.top, "side by side, not stacked");
  // 输入顺序反过来，结果一样。
  assert.deepEqual(reviewTagPositions([pair[1], pair[0]], rect), [right, left]);
  // 六个人挤在右下角：全部不重叠、不出画面。
  const crowd = Array.from({ length: 6 }, (_, i) => ({ normalizedX: 0.97 + i * 0.005, normalizedFootY: 0.99 }));
  const placed = reviewTagPositions(crowd, rect);
  assert.ok(disjoint(placed), JSON.stringify(placed));
  for (const tag of boxes(placed)) {
    assert.ok(tag.left >= rect.offsetX && tag.right <= rect.offsetX + rect.renderedW, JSON.stringify(tag));
    assert.ok(tag.top >= rect.offsetY && tag.bottom <= rect.offsetY + rect.renderedH, JSON.stringify(tag));
  }
});

// ---- 2026-11-22：编辑页视频参考「对准舞者」——全景里人只占中间一小块，手机上看不清 ----
import { dancerFocusRegion, focusTransform, FOCUS_MAX_ZOOM } from "../src/components/video/videoFocus";

function crowd(timestamp: number, boxes: Array<[number, number, number, number]>, lost: number[] = []): NativePoseFrameDetection {
  return { timestamp, imageSize: { width: 1920, height: 1080 }, needsReview: false,
    persons: boxes.map(([x1, y1, x2, y2], index) => ({ targetDancerId: index + 1, trackId: `t${index}`,
      trackingState: lost.includes(index) ? "lost" as const : "tracked" as const, identityConfidence: 1, confidence: 0.9,
      keypoints: [], footPoint: { x: (x1 + x2) / 2, y: y2 }, bbox: { x1, y1, x2, y2 }, needsReview: false })) };
}
// 真机第二次反馈那段视频的样子：5 个人挤在画面中间，约占宽的 27%、高的 30%。
const WIDE_SHOT = crowd(13.6, [[700, 420, 800, 720], [800, 440, 900, 740], [900, 430, 1000, 730], [1000, 440, 1100, 740], [1120, 420, 1220, 730]]);

test("the focus region is the box around everyone recognised at that moment, with room for heads and the floor", () => {
  const region = dancerFocusRegion([crowd(13.5, [[0, 0, 1920, 1080]]), WIDE_SHOT], 13.62, 10)!;
  assert.ok(region, "13.62s is within half a sample of the 13.6s frame");
  const [left, top, right, bottom] = [region.x * 1920, region.y * 1080, (region.x + region.width) * 1920, (region.y + region.height) * 1080];
  assert.ok(left < 700 && left > 500 && right > 1220 && right < 1420, `sides ${left}–${right}`);
  assert.ok(top < 420 && top >= 340 && bottom > 740 && bottom <= 800, `head room and floor ${top}–${bottom}`);

  // 这一刻没有识别结果（离最近的抽样帧超过半个间隔）、没有人、数据不全：不放大。
  assert.equal(dancerFocusRegion([WIDE_SHOT], 13.7, 10), null);
  assert.equal(dancerFocusRegion([crowd(13.6, [])], 13.6, 10), null);
  assert.equal(dancerFocusRegion([], 13.6, 10), null);
  assert.equal(dancerFocusRegion(undefined, 13.6, 10), null);
  assert.equal(dancerFocusRegion([WIDE_SHOT], 13.6, 0), null);
  // 跟丢的人（框是旧位置）不算；人贴着画面边时不会算到画面外面去。
  const withLost = dancerFocusRegion([crowd(1, [[700, 420, 800, 720], [10, 10, 60, 100]], [1])], 1, 10)!;
  assert.ok(withLost.x * 1920 > 500, "the lost dancer's stale box does not widen the region");
  const edge = dancerFocusRegion([crowd(1, [[0, 0, 300, 1080]])], 1, 10)!;
  assert.ok(edge.x === 0 && edge.y === 0 && edge.x + edge.width <= 1 && edge.y + edge.height === 1);
});

test("zooming fills the phone's video strip with the dancers: bigger people, nobody cut off, no black bars pulled in", () => {
  const region = dancerFocusRegion([WIDE_SHOT], 13.6, 10)!;
  const video = { width: 1920, height: 1080 };
  for (const container of [{ width: 440, height: 153 }, { width: 390, height: 108 }, { width: 440, height: 248 }, { width: 382, height: 215 }]) {
    const label = `${container.width}x${container.height}`;
    const zoom = focusTransform(container, video, region)!;
    assert.ok(zoom, label);
    assert.ok(zoom.scale >= 1.5 && zoom.scale <= FOCUS_MAX_ZOOM, `${label}: scale ${zoom.scale}`);
    // 画面按 contain 放在视图里，再以视图中心为原点放大、平移：算出人群那一块落在视图的哪里。
    const fit = Math.min(container.width / video.width, container.height / video.height);
    const [renderedW, renderedH] = [video.width * fit, video.height * fit];
    const screenX = (nx: number) => container.width / 2 + ((nx - 0.5) * renderedW) * zoom.scale + zoom.translateX;
    const screenY = (ny: number) => container.height / 2 + ((ny - 0.5) * renderedH) * zoom.scale + zoom.translateY;
    assert.ok(screenX(region.x) >= -0.6 && screenX(region.x + region.width) <= container.width + 0.6, `${label}: everyone is inside left–right`);
    assert.ok(screenY(region.y) >= -0.6 && screenY(region.y + region.height) <= container.height + 0.6, `${label}: heads and feet are inside`);
    // 放大后的画面盖住整个视图的方向上，不会把画面边缘拉进来露出黑边。
    if (renderedW * zoom.scale >= container.width) assert.ok(screenX(0) <= 0.6 && screenX(1) >= container.width - 0.6, `${label}: no bar at the sides`);
    if (renderedH * zoom.scale >= container.height) assert.ok(screenY(0) <= 0.6 && screenY(1) >= container.height - 0.6, `${label}: no bar above or below`);
  }
  // 以前手机上是 96 点高的全景：每个人约 27 点高。现在标准档（153 点）对准后每个人约是原来的三倍。
  const before = 300 / 1080 * 96;
  const now = 300 / 1080 * 153 * focusTransform({ width: 440, height: 153 }, video, region)!.scale;
  assert.ok(now / before > 2.5, `a dancer is ${(now / before).toFixed(1)}× as tall as before`);
});

test("when the dancers already fill the frame, or sizes are unknown, the video stays a plain full view", () => {
  const video = { width: 1920, height: 1080 };
  const spread = dancerFocusRegion([crowd(2, [[60, 100, 300, 1000], [1600, 120, 1880, 1040]])], 2, 10)!;
  assert.equal(focusTransform({ width: 440, height: 248 }, video, spread), null, "zooming 1.0x is not worth cropping the edges");
  assert.equal(focusTransform({ width: 0, height: 0 }, video, spread), null);
  assert.equal(focusTransform({ width: 440, height: 153 }, video, null), null);
  // 人在画面一角：放大后贴着那个角，平移不超过画面边。
  const corner = dancerFocusRegion([crowd(2, [[40, 600, 140, 900], [160, 620, 260, 930]])], 2, 10)!;
  const zoom = focusTransform({ width: 440, height: 153 }, video, corner)!;
  const renderedW = 1920 * (153 / 1080);
  assert.ok(Math.abs(zoom.translateX) <= (renderedW * zoom.scale - 440) / 2 + 0.01 || renderedW * zoom.scale <= 440);
});

// ---- 盲审第八轮 1.16、第九轮 3.15：换位时编号牌在头顶和脚下之间跳 ----
import { planTagSides } from "../src/components/workflow/reviewVideoOverlay";
import { loadRealFixture } from "./fixtures/realFixtures";

const stageRect = { renderedW: 390, renderedH: 220, offsetX: 0, offsetY: 0 };
const actor = (id: number, x: number, bottom = 800) => ({
  ...frame(0, "dancer-" + id, { x1: x - 90, y1: 200, x2: x + 90, y2: bottom }).persons[0],
  targetDancerId: id, identityConfidence: 1,
});
const group = [1, 2, 3, 4].map(id => ({ id, name: String(id), trackId: "dancer-" + id, x: 10 * id, y: 60 }));
const seenFrame = (timestamp: number, seen: ReturnType<typeof actor>[], borrowed: ReturnType<typeof actor>[] = []): NativePoseFrameDetection =>
  ({ ...frame(timestamp), persons: [...seen, ...borrowed], detectionCandidates: seen,
    rawDetectionCount: seen.length, detectionCount: seen.length });
const labelsAt = (frames: NativePoseFrameDetection[], currentTime: number, dancers = group) =>
  buildReviewVideoLabels({ frames, dancers, currentTime, sampleFps: 10 }).map(label => label.dancerId);

test("借来的框压在另一个人身上时不贴号，孤立的短时估位、零秒和旧档照常", () => {
  const a = actor(1, 400), b = actor(2, 410), c = actor(3, 850), back = actor(4, 415, 630);
  const f = seenFrame(1, [a], [b, c, back]);
  const input = structuredClone(f);
  assert.deepEqual(labelsAt([f], 1), [1, 3]);
  assert.deepEqual([...planTagSides([f], stageRect)(1).keys()].sort(), ["dancer-1", "dancer-3"]);
  assert.deepEqual(labelsAt([seenFrame(1, [c], [a, b])], 1), [3]);
  assert.deepEqual(labelsAt([seenFrame(1, [a, b], [c])], 1), [1, 2, 3], "挨着的两个真人都有本帧实框");
  assert.deepEqual(labelsAt([seenFrame(0, [], [a, c])], 0), [1, 3]);
  assert.deepEqual(labelsAt([seenFrame(1, [], [a, c])], 1), []);
  assert.deepEqual(labelsAt([{ ...f, detectionCandidates: undefined }], 1), [1, 2, 3, 4]);
  assert.deepEqual(labelsAt([f], 1, [{ ...group[0], id: 4, name: "小琪" }]), [4], "按用户配给轨迹的号贴");
  assert.deepEqual(f, input);
});

test("过场只剩一个实框，前后各借了一个异号抢占它，两侧都没有本号实测支持才拒贴", () => {
  const prior = actor(3, 492), current = actor(2, 500), next = actor(1, 518);
  const left = seenFrame(.9, [prior, actor(2, 650)]);
  const crossing = seenFrame(1, [current], [prior, next]);
  const right = seenFrame(1.1, [next]);
  const frames = [left, crossing, right];
  assert.deepEqual(labelsAt(frames, 1), []);
  assert.equal(planTagSides(frames, stageRect)(1).size, 0);
  assert.deepEqual(labelsAt(frames, 1.1), [1]);
  assert.deepEqual(labelsAt([seenFrame(.9, [prior, actor(2, 510)]), crossing, right], 1), [2]);
  assert.deepEqual(labelsAt([left, crossing, { ...right, timestamp: 2 }], 1), [2], "缺帧不凭远处号码排除");
  assert.deepEqual(labelsAt([left, seenFrame(1, [current, prior, next]), right], 1), [1, 2, 3]);
  assert.deepEqual(labelsAt([left, seenFrame(1, [current], [prior]), right], 1), [2]);
  assert.deepEqual(labelsAt(frames, 1, [{ ...group[1], id: 4, name: "小琪" }]), [4], "当前实框已经由用户单独改号");
  const uncertain = seenFrame(1.1, [{ ...next, needsReview: true }]);
  assert.deepEqual(labelsAt([left, crossing, uncertain], 1), [2], "待复核邻帧不能推翻实框");
});

/** 一段画面：每 0.1 秒一帧，people(t) 给出这时每个人的框（占画面的比例）。 */
const clip = (seconds: number, people: (t: number) => Record<string, { x: number; top: number; foot: number; half?: number } | null>): NativePoseFrameDetection[] =>
  Array.from({ length: Math.round(seconds * 10) + 1 }, (_, k) => k / 10).map((t) => ({
    timestamp: t, imageSize: { width: 1000, height: 1000 }, needsReview: false,
    persons: Object.entries(people(t)).flatMap(([trackId, at]) => at === null ? [] : [{
      trackId, trackingState: "tracked" as const, identityConfidence: 1, confidence: 1, keypoints: [], needsReview: false,
      bbox: { x1: (at.x - (at.half ?? 0.05)) * 1000, x2: (at.x + (at.half ?? 0.05)) * 1000, y1: at.top * 1000, y2: at.foot * 1000 },
      footPoint: { x: at.x * 1000, y: at.foot * 1000 },
    }]),
  }));
const front = { x: 0.5, top: 0.4, foot: 0.9, half: 0.06 };
const behindFront = (x: number) => ({ x, top: 0.2, foot: 0.62 });

test("two people brushing past each other: the tag stays where it is", () => {
  // 后排的人从左走到右，在前排的人身后只有 0.3 秒左右。
  const sides = planTagSides(clip(4, (t) => ({ front, back: behindFront(Math.min(0.94, 0.1 + t * 0.6)) })), stageRect);
  const seen = new Set(Array.from({ length: 41 }, (_, k) => sides(k / 10).get("back")));
  assert.deepEqual([...seen], ["feet"], "no jump up and back down");
});

test("somebody who stays hidden gets the tag above the head from the moment they are hidden, once, and keeps it after coming out", () => {
  // 1 秒起走到前排的人身后，3 秒起走出来。
  const x = (t: number) => (t < 1 ? 0.2 : t < 3 ? 0.51 : 0.8);
  const sides = planTagSides(clip(5, (t) => ({ front, back: behindFront(x(t)) })), stageRect);
  const at = (t: number) => sides(t).get("back");
  assert.equal(at(0.9), "feet");
  assert.equal(at(1), "head", "at once: while it waits, the tag would sit on the person in front and be read as their number");
  assert.equal(at(4.5), "head", "nobody is in the way of the head: no reason to go back");
  assert.equal(sides(2).get("front"), "feet", "the one in front never moves the tag");
  // 看的是时刻，不是怎么来的：播到这里、从后面拖回来，结果一样。
  assert.deepEqual([4.5, 2, 0.5, 2, 4.5].map(at), ["head", "head", "feet", "head", "head"]);
});

test("after changing sides a tag stays at least a second", () => {
  // 脚下被挡 0.6 秒，接着头顶落到更后面的人身上、脚下空出来。
  const sides = planTagSides(clip(6, (t) => ({
    front: { ...front, x: t < 1.6 ? 0.5 : 0.9 }, back: behindFront(0.51), last: { x: t < 1.6 ? 0.1 : 0.51, top: 0, foot: 0.5 },
  })), stageRect);
  const when = Array.from({ length: 61 }, (_, k) => k / 10).filter((t, k, all) => k > 0 && sides(t).get("back") !== sides(all[k - 1]).get("back"));
  assert.ok(when.length >= 1);
  when.forEach((t, i) => { if (i > 0) assert.ok(t - when[i - 1] >= 1 - 1e-9, `changed at ${when}`); });
  assert.equal(sides(5).get("back"), "feet", "and then it does come down: above the head it sits on somebody for good");
});

test("stopped to look: a tag that sits on somebody at this very moment moves to the clear side", () => {
  const sides = planTagSides(clip(4, (t) => ({ front, back: behindFront(Math.min(0.94, 0.1 + t * 0.6)) })), stageRect);
  assert.equal(sides(0.7).get("back"), "feet", "playing: stays through the crossing");
  assert.equal(sides(0.7, true).get("back"), "head", "paused in the middle of it: who is who has to be readable");
  assert.equal(sides(0.2, true).get("back"), "feet", "nothing in the way: nothing changes");
});

test("a tag is placed on the side it is given, and says how far the other side is", () => {
  const back = { trackId: "back", normalizedX: 0.8, normalizedY: 0.2, normalizedFootY: 0.62, normalizedHalfWidth: 0.05 };
  const [feet] = reviewTagPositions([back], stageRect);
  const [head] = reviewTagPositions([back], stageRect, new Map([["back", "head" as const]]));
  assert.deepEqual([feet.side, head.side], ["feet", "head"]);
  assert.ok(head.top + REVIEW_TAG_SIZE <= 0.2 * stageRect.renderedH);
  assert.equal(feet.top - head.top, head.travel, "so it can slide along the person instead of jumping");
});

test("on real footage of five dancers the tags change sides a few times in twenty seconds, not twice a second, and hardly ever sit on somebody", () => {
  const { frames, sampleFps, expectedPeople } = loadRealFixture("itzy5-140-160.json.gz");
  const people = Array.from({ length: expectedPeople }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 50, y: 50, trackId: `dancer-${i + 1}` }));
  const rect = { renderedW: 393, renderedH: 221, offsetX: 0, offsetY: 0 };
  const sides = planTagSides(frames, rect);
  const run = (planned: boolean) => {
    const last = new Map<string, string>();
    let changes = 0;
    let onSomebody = 0;
    let tags = 0;
    for (const item of frames) {
      const labels = buildReviewVideoLabels({ frames: [item], dancers: people, currentTime: item.timestamp, sampleFps });
      reviewTagPositions(labels, rect, planned ? sides(item.timestamp) : undefined).forEach((spot, i) => {
        const { trackId } = labels[i];
        if (last.has(trackId) && last.get(trackId) !== spot.side) changes += 1;
        last.set(trackId, spot.side);
        tags += 1;
        const x = spot.left + REVIEW_TAG_SIZE / 2, y = spot.top + REVIEW_TAG_SIZE / 2;
        if (labels.some((other, j) => j !== i && Math.abs(x - other.normalizedX * rect.renderedW) < (other.normalizedHalfWidth ?? 0) * rect.renderedW &&
          y > (other.normalizedY ?? 0) * rect.renderedH && y < other.normalizedFootY * rect.renderedH)) onSomebody += 1;
      });
    }
    return { changes, share: onSomebody / tags };
  };
  assert.ok(run(false).changes > 40, `fixture: each picture on its own changes sides all the time, got ${run(false).changes}`);
  assert.ok(run(true).changes <= 6, `got ${run(true).changes}`);
  assert.ok(run(true).share < 0.05, `on somebody in ${(run(true).share * 100).toFixed(1)}% of the pictures`);
});
