import assert from "node:assert/strict";
import test from "node:test";

import { screenLayout } from "../src/utils/screenLayout";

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
