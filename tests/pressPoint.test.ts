// 点在一块东西里的哪儿：真机读 locationX / locationY，网页上要用 clientX / clientY 减去这一块的左上角。
// 2026-12-24 盲审第三轮 1.11、4.3：网页上「跟视频看」点舞台上的人没反应，就是因为读到的位置是空的。
import assert from "node:assert/strict";
import test from "node:test";

import type { GestureResponderEvent } from "react-native";

import { dancerAtPoint } from "../src/cv/viewOptions";
import { pressPoint } from "../src/utils/pressPoint";

const event = (nativeEvent: object, rect?: { left: number; top: number }) =>
  ({ nativeEvent, currentTarget: rect ? { getBoundingClientRect: () => rect } : null }) as unknown as GestureResponderEvent;

test("on a phone the press position comes straight from the event", () => {
  assert.deepEqual(pressPoint(event({ locationX: 40, locationY: 55, pageX: 300, pageY: 600 })), { x: 40, y: 55 });
});

test("on the web a click has no locationX: the position is the pointer minus the pressed block's corner", () => {
  assert.deepEqual(pressPoint(event({ clientX: 46, clientY: 550 }, { left: 17, top: 370 })), { x: 29, y: 180 });
});

test("when the page is scrolled the block's corner already accounts for it", () => {
  // getBoundingClientRect 和 clientX 都是相对视口的：滚动以后两个一起变，差值不变。
  assert.deepEqual(pressPoint(event({ clientX: 46, clientY: 250 }, { left: 17, top: 70 })), { x: 29, y: 180 });
});

test("with neither kind of position there is no answer, rather than a wrong one", () => {
  assert.equal(pressPoint(event({})), null);
  assert.equal(pressPoint(event({ clientX: 10, clientY: 10 })), null, "a pointer position without the block's corner cannot be placed");
});

test("a web click on a dancer finds that dancer", () => {
  // 舞台 359 点见方，1 号站在 (8, 50)（百分比）：点在他圆点正中。
  const side = 359;
  const dancers = [{ id: 1, x: 8, y: 50 }, { id: 2, x: 25, y: 50 }];
  const point = pressPoint(event({ clientX: 17 + side * 0.08, clientY: 370 + side * 0.5 }, { left: 17, top: 370 }));
  assert.ok(point);
  assert.equal(dancerAtPoint(dancers, (point.x / side) * 100, (point.y / side) * 100, side, 4), 1);
});
