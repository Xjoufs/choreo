import assert from "node:assert/strict";
import test from "node:test";

import { phoneReviewHeights, screenLayout, tabletReviewVideoHeight } from "../src/utils/screenLayout";

// 各种窗口（单位：点）。iPad 的数字是全屏时的窗口大小；分屏是 13 英寸横屏时的大致宽度。
const IPHONE = [390, 844] as const;
const IPAD_MINI_PORTRAIT = [744, 1133] as const;
const IPAD_MINI_LANDSCAPE = [1133, 744] as const;
const IPAD_11_PORTRAIT = [834, 1194] as const;
const IPAD_11_LANDSCAPE = [1194, 834] as const;
const IPAD_13_LANDSCAPE = [1366, 1024] as const;
const SPLIT_TWO_THIRDS_13 = [981, 1024] as const;
const SPLIT_HALF_13 = [678, 1024] as const;
const SLIDE_OVER = [320, 980] as const;
const IPHONE_LANDSCAPE = [932, 430] as const;
// iPhone Duo（折叠屏）。合上是外屏；打开后内屏可竖可横；侧边竖排工具栏约占 84 点。
// 内屏尺寸是第三方按像素推算的，有 669×951 和 626×890 两种说法，两种都要排对。
const DUO_CLOSED = [466, 678] as const;
const DUO_CLOSED_WITH_RAIL = [382, 678] as const;
const DUO_OPEN_PORTRAIT = [669, 951] as const;
const DUO_OPEN_PORTRAIT_SMALL = [626, 890] as const;
const DUO_OPEN_LANDSCAPE = [951, 669] as const;
const DUO_OPEN_LANDSCAPE_WITH_RAIL = [867, 669] as const;
const DUO_OPEN_LANDSCAPE_SMALL_WITH_RAIL = [806, 626] as const;
const DUO_OPEN_SPLIT_VIEW = [469, 669] as const;

const layout = ([width, height]: readonly [number, number]) => screenLayout(width, height);

test("phones and narrow iPad windows keep the phone layout", () => {
  for (const size of [IPHONE, SLIDE_OVER]) {
    assert.equal(layout(size).regular, false, `${size}`);
    assert.equal(layout(size).sideBySide, false, `${size}`);
  }
});

test("full-screen iPads widen the content; only landscape puts video and formations side by side", () => {
  for (const size of [IPAD_MINI_PORTRAIT, IPAD_11_PORTRAIT]) {
    assert.equal(layout(size).regular, true, `${size}`);
    assert.equal(layout(size).sideBySide, false, `portrait ${size} stays stacked`);
  }
  for (const size of [IPAD_MINI_LANDSCAPE, IPAD_11_LANDSCAPE, IPAD_13_LANDSCAPE]) {
    assert.equal(layout(size).regular, true, `${size}`);
    assert.equal(layout(size).sideBySide, true, `landscape ${size} goes side by side`);
  }
});

test("a nearly square or tall split-view window stays stacked, and odd sizes never claim a wide layout", () => {
  for (const size of [SPLIT_TWO_THIRDS_13, SPLIT_HALF_13]) {
    assert.equal(layout(size).regular, true, `${size}`);
    assert.equal(layout(size).sideBySide, false, `${size}`);
  }
  assert.equal(layout(IPHONE_LANDSCAPE).sideBySide, false, "a phone on its side is too short for two columns");
  assert.deepEqual(screenLayout(Number.NaN, 800), { width: 0, height: 800, regular: false, sideBySide: false });
  assert.equal(screenLayout(1200, 0).sideBySide, false, "unknown height is not landscape");
});

test("iPhone Duo: closed is a phone, open upright is a wide single column, open sideways goes side by side", () => {
  for (const size of [DUO_CLOSED, DUO_CLOSED_WITH_RAIL, DUO_OPEN_SPLIT_VIEW]) {
    assert.equal(layout(size).regular, false, `closed or half of a split ${size}`);
    assert.equal(layout(size).sideBySide, false, `${size}`);
  }
  for (const size of [DUO_OPEN_PORTRAIT, DUO_OPEN_PORTRAIT_SMALL]) {
    assert.equal(layout(size).regular, true, `open, held upright ${size}`);
    assert.equal(layout(size).sideBySide, false, `${size} stays stacked`);
  }
  for (const size of [DUO_OPEN_LANDSCAPE, DUO_OPEN_LANDSCAPE_WITH_RAIL, DUO_OPEN_LANDSCAPE_SMALL_WITH_RAIL]) {
    assert.equal(layout(size).sideBySide, true, `open, held sideways ${size}`);
  }
});

// 盲审第十轮 1.5：检查页上「正确」一直亮着，站位图却被底部那一排挡掉一大半。
// 高度是标题栏以下、扣掉安全区以后的那一块；视频按 16:9 铺满屏宽。
test("phone review: video and the whole stage fit above the pinned buttons without scrolling", () => {
  const fixed = 240; // 播放条、队形名、两行说明、底部按钮和间距：在网页版里量的
  const phones = [["iPhone SE", 375, 587], ["iPhone SE（网页）", 375, 607], ["iPhone 13 mini", 375, 682], ["iPhone 393", 393, 699], ["iPhone 430", 430, 779]] as const;
  for (const [name, width, height] of phones) {
    const videoMax = Math.min(Math.round(width / (16 / 9)), Math.round(height * 0.42));
    for (const extraRows of [0, 52]) {
      const { video, stage, titleRow } = phoneReviewHeights({ height, videoMax, stageMax: width - 146, extraRows });
      assert.ok(video + stage + fixed + extraRows + (titleRow ? 26 : 0) <= height, `${name} ${extraRows}: ${video} + ${stage}`);
      assert.ok(stage >= 180 && video >= 115, `${name} ${extraRows}: ${video} / ${stage}`);
    }
  }
});

test("phone review: a bigger phone keeps its title row, its full-width video and a stage no smaller than before", () => {
  assert.deepEqual(phoneReviewHeights({ height: 699, videoMax: 221, stageMax: 247 }), { video: 221, stage: 212, titleRow: true });
  // 上面多一排「现在的 / 新识别的」时：标题让掉，视频让十来点，站位图仍有 200。
  assert.deepEqual(phoneReviewHeights({ height: 700, videoMax: 219, stageMax: 247, extraRows: 52 }), { video: 208, stage: 200, titleRow: false });
  // 小屏：标题那一行先让掉，视频让一点，站位图不低于 180。
  assert.deepEqual(phoneReviewHeights({ height: 587, videoMax: 211, stageMax: 229 }), { video: 167, stage: 180, titleRow: false });
  // 上面多出两排时到了底线就不再缩：宁可滚，也不给一张看不清的图。
  assert.deepEqual(phoneReviewHeights({ height: 587, videoMax: 211, stageMax: 229, extraRows: 128 }), { video: 115, stage: 180, titleRow: false });
});

// 盲审第十轮 2.15：竖着的 iPad 上视频照屏宽排满，要人判断的站位图只剩约 200 点宽。
test("portrait iPad review: the video leaves the stage as much height as it takes itself", () => {
  const height = 1134, videoMax = 454;
  const video = tabletReviewVideoHeight(height, videoMax);
  assert.equal(video, 342);
  assert.equal(height - 450 - video, video, "what is left for the stage");
  assert.equal(tabletReviewVideoHeight(2000, videoMax), videoMax, "never taller than the picture is at full width");
  assert.equal(tabletReviewVideoHeight(300, videoMax), 0);
});
