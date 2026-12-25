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

// ---- 盲审第八轮 1.16：换位时编号牌在头顶和脚下之间跳 ----
import { loadRealFixture } from "./fixtures/realFixtures";

test("while playing, a tag stays on the side it is on until it would land on somebody else", () => {
  const rect = { renderedW: 390, renderedH: 220, offsetX: 0, offsetY: 0 };
  const front = { trackId: "front", normalizedX: 0.5, normalizedY: 0.4, normalizedFootY: 0.9, normalizedHalfWidth: 0.06 };
  const back = (x: number) => ({ trackId: "back", normalizedX: x, normalizedY: 0.2, normalizedFootY: 0.62, normalizedHalfWidth: 0.05 });
  const sides = new Map();
  const overHead = (x: number, kept?: Map<string, "feet" | "head">) => reviewTagPositions([front, back(x)], rect, kept)[1].top < 0.2 * rect.renderedH;
  assert.equal(overHead(0.52, sides), true, "starts hidden behind the front dancer: above the head");
  assert.equal(overHead(0.72), false, "fixture: looked at on its own, out here the tag would be at the feet");
  assert.equal(overHead(0.72, sides), true, "walking out from behind: the tag comes along on the same side");
  assert.equal(overHead(0.72, new Map()), false, "after a jump it is picked afresh");
  // 头顶真的落到更后面的人身上了，才换到脚下；之后也不马上换回来。
  const behind = { trackId: "last", normalizedX: 0.72, normalizedY: 0, normalizedFootY: 0.5, normalizedHalfWidth: 0.05 };
  const moved = reviewTagPositions([front, back(0.72), behind], rect, sides)[1];
  assert.ok(moved.top >= 0.62 * rect.renderedH, "not left sitting on the person further back");
  assert.equal(overHead(0.72, sides), false);
});

test("on real footage of five dancers the tags change sides a few times in twenty seconds, not twice a second", () => {
  const { frames, sampleFps, expectedPeople } = loadRealFixture("itzy5-140-160.json.gz");
  const people = Array.from({ length: expectedPeople }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 50, y: 50, trackId: `dancer-${i + 1}` }));
  const rect = { renderedW: 393, renderedH: 221, offsetX: 0, offsetY: 0 };
  const changes = (sides?: Map<string, "feet" | "head">) => {
    const last = new Map<string, boolean>();
    let count = 0;
    for (const item of frames) {
      const labels = buildReviewVideoLabels({ frames: [item], dancers: people, currentTime: item.timestamp, sampleFps });
      reviewTagPositions(labels, rect, sides).forEach((spot, i) => {
        const head = spot.top + REVIEW_TAG_SIZE / 2 < (labels[i].normalizedY + labels[i].normalizedFootY) / 2 * rect.renderedH;
        if (last.has(labels[i].trackId) && last.get(labels[i].trackId) !== head) count += 1;
        last.set(labels[i].trackId, head);
      });
    }
    return count;
  };
  assert.ok(changes() > 40, `fixture: each picture on its own changes sides all the time, got ${changes()}`);
  assert.ok(changes(new Map()) <= 6, `got ${changes(new Map())}`);
});
