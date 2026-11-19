import assert from "node:assert/strict";
import test from "node:test";

import {
  createPenTracker, kindAt, notePointer, PEN_GRACE_MS, penActive, penContact, pickPenTouch, pointerKind,
} from "../src/components/stagePen";
import { PENCIL_ACTION_IGNORE, subscribePencilGestures } from "../src/native/pencil";

test("only real pointer types are tracked", () => {
  assert.equal(pointerKind("pen"), "pen");
  assert.equal(pointerKind("touch"), "touch");
  assert.equal(pointerKind("mouse"), "mouse");
  assert.equal(pointerKind(""), null);
  assert.equal(pointerKind(undefined), null);
});

test("the pen stays 'in use' while touching and for a grace period after it lifts or stops hovering", () => {
  const tracker = createPenTracker();
  assert.equal(penActive(tracker, 0), false, "nothing seen yet: the stage behaves exactly as before");
  notePointer(tracker, "move", { id: 1, kind: "pen", x: 100, y: 100 }, 1000); // 悬停
  assert.equal(penContact(tracker), null, "hovering is not touching");
  assert.equal(penActive(tracker, 1000 + PEN_GRACE_MS), true);
  assert.equal(penActive(tracker, 1001 + PEN_GRACE_MS), false);

  notePointer(tracker, "down", { id: 1, kind: "pen", x: 100, y: 100 }, 5000);
  assert.equal(penActive(tracker, 60_000), true, "a pen that never lifted is still in use");
  notePointer(tracker, "up", { id: 1, kind: "pen", x: 110, y: 100 }, 6000);
  assert.equal(penContact(tracker), null);
  assert.equal(penActive(tracker, 6000 + PEN_GRACE_MS), true);
  assert.equal(penActive(tracker, 6001 + PEN_GRACE_MS), false);

  notePointer(tracker, "down", { id: 7, kind: "touch", x: 300, y: 300 }, 20_000);
  assert.equal(penActive(tracker, 20_000), false, "fingers alone never switch on palm rejection");
});

test("a touch is matched to the pointer that went down there, even after that pointer has moved", () => {
  const tracker = createPenTracker();
  notePointer(tracker, "down", { id: 1, kind: "pen", x: 100, y: 100 }, 0);
  notePointer(tracker, "down", { id: 3, kind: "touch", x: 400, y: 600 }, 0);
  assert.equal(kindAt(tracker, 104, 98), "pen");
  assert.equal(kindAt(tracker, 398, 603), "touch");
  assert.equal(kindAt(tracker, 250, 250), null, "no pointer there yet");
  notePointer(tracker, "move", { id: 1, kind: "pen", x: 180, y: 140 }, 10);
  assert.equal(kindAt(tracker, 100, 100), "pen", "still recognised by where it went down");
  assert.equal(kindAt(tracker, 181, 141), "pen", "and by where it is now");
  notePointer(tracker, "move", { id: 9, kind: "touch", x: 50, y: 50 }, 10);
  assert.equal(kindAt(tracker, 50, 50), null, "a move without a down (e.g. hover) is not a contact");
});

test("with a palm and the pen both on the glass, only the pen's touch is followed", () => {
  const tracker = createPenTracker();
  const palm = { identifier: 0, pageX: 400, pageY: 600 };
  const pen = { identifier: 1, pageX: 182, pageY: 139 };
  assert.equal(pickPenTouch(tracker, [palm, pen]), null, "no pen in contact: nothing to follow");
  notePointer(tracker, "down", { id: 4, kind: "touch", x: 400, y: 600 }, 0);
  notePointer(tracker, "down", { id: 1, kind: "pen", x: 180, y: 140 }, 0);
  assert.equal(pickPenTouch(tracker, [palm, pen]), pen);
  assert.equal(pickPenTouch(tracker, [palm]), null, "the palm alone is never taken for the pen");
});

test("Pencil double-tap / squeeze: respects the system 'off' setting and ignores a repeated callback", () => {
  const listeners = new Map<string, (event: { preferredAction?: number }) => void>();
  let removed = 0;
  const module = {
    addListener(name: "onPencilTap" | "onPencilSqueeze", listener: (event: { preferredAction?: number }) => void) {
      listeners.set(name, listener);
      return { remove: () => { removed += 1; listeners.delete(name); } };
    },
  };
  const calls: string[] = [];
  const realNow = Date.now;
  let now = 10_000;
  Date.now = () => now;
  try {
    const unsubscribe = subscribePencilGestures({ onTap: () => calls.push("tap"), onSqueeze: () => calls.push("squeeze") }, module);
    listeners.get("onPencilTap")!({ preferredAction: 2 }); // 切换到上一个工具
    listeners.get("onPencilTap")!({ preferredAction: 2 }); // 同一下又来一次（新旧两套系统回调）
    now += 400;
    listeners.get("onPencilTap")!({ preferredAction: PENCIL_ACTION_IGNORE }); // 用户在系统里关了双击
    listeners.get("onPencilSqueeze")!({ preferredAction: 5 });
    now += 400;
    listeners.get("onPencilTap")!({ preferredAction: 1 });
    assert.deepEqual(calls, ["tap", "squeeze", "tap"]);
    unsubscribe();
    assert.equal(removed, 2);
  } finally {
    Date.now = realNow;
  }
  assert.doesNotThrow(() => subscribePencilGestures({ onTap: () => {} }, null)(), "no native module (web, older builds): nothing happens");
});
