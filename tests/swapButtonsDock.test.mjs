// 盲审第八轮 1.4、1.5、2.7：对调说过的话和「一直改到结尾」什么时候收、手机上对调按钮放在哪、视频放完以后不能补点名。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
function text(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props?.children);
}
function fivePeopleRun(h) {
  const { buildAnchoredAnalysisRun } = h.load("src/cv/identityAnalysis.ts");
  const XS = [400, 700, 1000, 1300, 1600];
  const lerp = (a, b, k) => a + (b - a) * Math.max(0, Math.min(1, k));
  const frames = [];
  for (let step = 0; step < 160; step++) {
    const t = step / 10;
    frames.push({ timestamp: t, detections: XS.map((x0, i) => {
      const x = lerp(x0, x0 + (i % 2 ? -500 : 500), (t - 6) / 4);
      const bottom = lerp(860, [880, 840, 860, 840, 880][i], (t - 6) / 4);
      return { bbox: { x1: x - 60, y1: bottom - 400, x2: x + 60, y2: bottom }, score: 0.9, footPoint: { x, y: bottom - 12 }, hist: null, valid: null };
    }) });
  }
  const detection = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: 16, imageSize: { width: 1920, height: 1080 }, frames };
  return buildAnchoredAnalysisRun({ sampleFps: 1, detection, inputUri: "file:///dance.mov", expectedPeople: 5,
    labels: frames.flatMap((frame, pos) => frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" }))),
    anchorTimes: [0], usableClicks: [5], consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair", targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null });
}
const labelled = (tree, label) => find(tree, (n) => n.props?.accessibilityLabel === label);

// 1.4
test("what the last swap said, and its offer to go on to the end, go away once the page moves on or a formation is confirmed", () => {
  const h = harness(undefined, { editor: { currentTime: 15 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const swaps = [];
  let props = { expectedPeople: 4, correctionCount: 1, onSwap: (...args) => { swaps.push(args); return true; },
    startFor: () => 13, endFor: () => ({ time: 19, kind: "crowding" }), resetKey: "current:f3:0" };
  const view = (extra = {}) => { props = { ...props, ...extra }; h.render(bar, props); return h.render(bar, props); };
  const swap = () => {
    for (const id of [1, 2]) labelled(view(), `选择 ${id} 号`).props.onPress();
    labelled(view(), "从 13.0 秒到 19.0 秒对调 1 号和 2 号").props.onPress();
  };
  const offer = (tree) => labelled(tree, "后面也错？一直改到结尾");
  swap();
  const done = view({ lastSwap: { applied: true, keptManual: 0 } });
  assert.match(text(done), /已对调 0:13 到 0:19/);
  assert.ok(offer(done), "still on the formation it was made on: offered");
  const next = view({ resetKey: "current:f4:1" });
  assert.equal(offer(next), null, "confirmed and moved on: pressing it there would change what was just confirmed");
  assert.doesNotMatch(text(next), /已对调 0:13/);
  assert.equal(offer(view({ resetKey: "current:f3:1" })), null, "coming back does not bring it back");
  swap();
  // 还没算完就翻走：结果到了照样说，但不在别的队形上给「一直改到结尾」。
  view({ resetKey: "current:f5:1" });
  const late = view({ lastSwap: { applied: true, keptManual: 0 } });
  assert.match(text(late), /已对调 0:13 到 0:19/);
  assert.equal(offer(late), null);
  assert.equal(swaps.length, 2);
});

function phonePage(width, height) {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } }, { platform: "ios" });
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...fivePeopleRun(h), applicationStatus: "preview" } });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const calls = [];
  let props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview(id) { calls.push(["confirm", id]); }, onConfirmTransitionReview() {}, onSwapDancers: (...args) => { calls.push(["swap", ...args]); return true; },
    onSwapDancersInFormation: (...args) => { calls.push(["here", ...args]); return true; }, onUndoSwap: () => { calls.push(["undo"]); return true; } };
  const draw = (extra = {}) => { props = { ...props, ...extra }; h.render(step, props); h.render(step, props); return h.render(step, props); };
  find(draw(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  return { h, draw, calls, page: (tree) => find(tree, (n) => n.type === "ScrollView" && !n.props.horizontal) };
}
const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});

// 1.5
for (const [name, width, height] of [["iPhone SE", 375, 587], ["iPhone 393", 393, 699]]) {
  test(`${name}: the swap buttons take the pinned row the moment the second person is picked`, () => {
    const { draw, calls, page } = phonePage(width, height);
    const swapHere = (tree) => labelled(tree, "只在这个队形里对调 1 号和 2 号");
    const swapOn = (tree) => find(tree, (n) => /对调 1 号和 2 号$/.test(n.props?.accessibilityLabel ?? "") && n.props.accessibilityLabel.startsWith("从"));
    const confirm = (tree) => find(tree, (n) => /正确$/.test(n.props?.accessibilityLabel ?? ""));
    const note = (tree) => find(tree, (n) => n.props?.testID === "review-say-note");
    assert.ok(confirm(draw()));
    const rowHeight = flat(confirm(draw()).props.style({ pressed: false })).minHeight;
    labelled(draw(), "选择 1 号").props.onPress();
    assert.match(text(note(draw())), /1 号和谁对调？再点一个人/, "said above the stage, not behind the bottom row");
    assert.ok(confirm(draw()), "one person is just looking: 正确 stays");
    labelled(draw(), "选择 2 号").props.onPress();
    let tree = draw();
    assert.ok(swapHere(tree) && swapOn(tree));
    assert.equal(swapHere(page(tree)), null, "not in the scrolling part, where the pinned row covers them");
    assert.equal(swapOn(page(tree)), null);
    assert.equal(confirm(tree), null);
    assert.equal(flat(swapOn(tree).props.style).minHeight, rowHeight, "same height: nothing above moves");
    labelled(tree, "先不对调").props.onPress();
    tree = draw();
    assert.ok(confirm(tree)); assert.equal(swapHere(tree), null);
    assert.equal(find(tree, (n) => /^选择 \d 号/.test(n.props?.accessibilityLabel ?? "") && n.props.accessibilityState.selected), null);
    // 换：先写在算什么，再说结果和撤销。
    for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
    swapOn(draw()).props.onPress();
    assert.equal(calls.at(-1)[0], "swap"); assert.deepEqual(calls.at(-1).slice(2, 4), [1, 2]);
    tree = draw({ busyText: "正在按对调重算队形…" });
    assert.match(text(find(tree, (n) => n.props?.testID === "review-dock-busy")), /正在按对调重算队形/);
    assert.equal(confirm(tree), null, "no second tap on 正确 while it is being worked out");
    tree = draw({ busyText: null, canUndoSwap: true, lastSwap: { applied: true, keptManual: 0 } });
    assert.match(text(note(tree)), /已(从 .* 起)?对调/);
    assert.equal(labelled(note(tree), "后面也错？一直改到结尾"), null, "this swap already went to the end");
    labelled(note(tree), "撤销上一次对调或补点名").props.onPress();
    assert.deepEqual(calls.at(-1), ["undo"]);
    assert.match(text(note(draw({ canUndoSwap: false }))), /已撤销上一次修改/);
    // 只改这个队形：连点的第二下落在换回来的「正确」上，不算。
    for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
    swapHere(draw()).props.onPress();
    assert.equal(calls.at(-1)[0], "here");
    confirm(draw()).props.onPress();
    assert.equal(calls.at(-1)[0], "here", "the second tap of a double tap confirms nothing");
  });
}

test("on a wide screen the swap buttons stay beside the strip", () => {
  const { draw, page } = phonePage(1180, 700);
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  const tree = draw();
  assert.ok(labelled(page(tree), "只在这个队形里对调 1 号和 2 号"));
  assert.ok(find(tree, (n) => /正确$/.test(n.props?.accessibilityLabel ?? "")));
  assert.equal(labelled(tree, "先不对调"), null);
});

test("on a phone a swap that stopped early offers going on to the end right above the stage, until the page moves on", () => {
  const { h, draw, calls } = phonePage(393, 699);
  // 第二段站定时点过名：在第一个队形里对调，换到第二个队形开始之前。
  const run = h.state.analysisPreview;
  assert.ok(run.segments.length >= 2, "fixture: two held formations");
  const second = run.segments[1];
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, identity: { ...run.identity, clicks: [{ pts: second.startTime + 1, points: [] }] } } });
  const note = (tree) => find(tree, (n) => n.props?.testID === "review-say-note");
  labelled(draw(), "上一个队形或过渡").props.onPress();
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  find(draw(), (n) => /^从 .* 秒到 .* 秒对调 1 号和 2 号$/.test(n.props?.accessibilityLabel ?? "")).props.onPress();
  const end = calls.at(-1)[4];
  const tree = draw({ canUndoSwap: true, lastSwap: { applied: true, keptManual: 0 } });
  labelled(note(tree), "后面也错？一直改到结尾").props.onPress();
  assert.deepEqual(calls.at(-1), ["swap", end, 1, 2]);
  draw({ lastSwap: { applied: true, keptManual: 0 } });
  assert.match(text(note(draw())), /延到结尾/);
  labelled(draw(), "下一个队形或过渡").props.onPress();
  assert.equal(note(draw()), null, "moved on: gone");
});

// 网页预览里看到的：牌子贴哪一侧是按编号记的，1 号和 2 号一对调，记着的还是对调前那个人的那一侧，2 号的牌子落到了别人身上。
test("after a swap the tags on the video are placed afresh, for whoever has the number now", () => {
  const h = harness();
  const Overlay = h.load("src/components/workflow/ReviewPersonOverlay.tsx").default;
  const rect = { offsetX: 0, offsetY: 0, renderedW: 400, renderedH: 225 };
  const front = { normalizedX: 0.3, normalizedY: 0.4, normalizedFootY: 0.9, normalizedHalfWidth: 0.05 };
  const hidden = { normalizedX: 0.36, normalizedY: 0.2, normalizedFootY: 0.65, normalizedHalfWidth: 0.05 };
  const label = (dancerId, person) => ({ dancerId, trackId: `dancer-${dancerId}`, ...person });
  // 逐帧结果：对调以后换了一份，里面这两个人的 trackId 换了过来。
  const seen = (labels) => [{ timestamp: 0, imageSize: { width: 1000, height: 1000 }, needsReview: false, persons: labels.map((one) => ({
    trackId: one.trackId, trackingState: "tracked", identityConfidence: 1, confidence: 1, keypoints: [], needsReview: false, footPoint: { x: one.normalizedX * 1000, y: one.normalizedFootY * 1000 },
    bbox: { x1: (one.normalizedX - one.normalizedHalfWidth) * 1000, x2: (one.normalizedX + one.normalizedHalfWidth) * 1000, y1: one.normalizedY * 1000, y2: one.normalizedFootY * 1000 } })) }];
  const tops = (labels) => {
    const tree = h.render(Overlay, { labels, videoRect: rect, time: 0, playing: false, frames: seen(labels) });
    const found = {};
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      const style = [node.props?.style].flat(Infinity).reduce((all, one) => ({ ...all, ...one }), {});
      if (typeof style.top === "number" && /^\d$/.test(text(node))) found[text(node)] = style.top;
      [node.props?.children].flat(Infinity).forEach(walk);
    };
    walk(tree);
    return found;
  };
  const before = tops([label(1, front), label(2, hidden)]);
  assert.ok(before[1] > before[2], "the one in front has the tag at the feet, the one behind above the head");
  const after = tops([label(2, front), label(1, hidden)]);
  assert.deepEqual([after[2], after[1]], [before[1], before[2]]);
});

// 盲审第九轮 3.15：换位时牌子一下子从脚下到了头顶，像是号码换了人。
test("when a tag has to change sides it starts from where it was and slides along the person; a jump in time places it straight away", () => {
  const h = harness();
  const { default: Overlay } = h.load("src/components/workflow/ReviewPersonOverlay.tsx");
  const { buildReviewVideoLabels } = h.load("src/components/workflow/reviewVideoOverlay.ts");
  const people = [1, 2].map((id) => ({ id, name: String(id), x: 50, y: 50, trackId: `dancer-${id}` }));
  const person = (id, x, top, foot) => ({ trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 1, keypoints: [], needsReview: false,
    footPoint: { x: x * 1000, y: foot * 1000 }, bbox: { x1: (x - 0.05) * 1000, x2: (x + 0.05) * 1000, y1: top * 1000, y2: foot * 1000 } });
  // 2 号 2 秒起一直站在 1 号身后。
  const frames = Array.from({ length: 61 }, (_, k) => ({ timestamp: k / 10, imageSize: { width: 1000, height: 1000 }, needsReview: false,
    persons: [person(1, 0.5, 0.4, 0.9), person(2, k < 20 ? 0.2 : 0.51, 0.2, 0.62)] }));
  const rect = { offsetX: 0, offsetY: 0, renderedW: 400, renderedH: 225 };
  const seenAt = (time, playing = true) => {
    const tree = h.render(Overlay, { labels: buildReviewVideoLabels({ frames, dancers: people, currentTime: time, sampleFps: 10 }), videoRect: rect, time, playing, frames });
    const tag = find(tree, (n) => n.type === "Animated.View" && text(n) === "2");
    const { top, transform } = [tag.props.style].flat(Infinity).reduce((all, one) => ({ ...all, ...one }), {});
    return top + transform.find((item) => "translateY" in item).translateY;
  };
  seenAt(1.8);
  const feet = seenAt(1.9);
  assert.ok(feet > 0.62 * 225, "at the feet");
  assert.equal(seenAt(2), feet, "the picture on which the side changes still shows it where it was");
  const head = seenAt(2.1);
  assert.ok(head < 0.2 * 225, "and then it is above the head");
  assert.equal(seenAt(2.2), head);
});

// 第八轮推送前的复查：没改成的话旁边也有「撤销」，点下去撤掉的是更早的、改对了的一次。
test("撤销 stands only beside a sentence about something that was changed; × also puts that sentence away", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { draw, calls } = phonePage(393, 699);
  const note = (tree) => find(tree, (n) => n.props?.testID === "review-say-note");
  const undo = (tree) => labelled(note(tree), "撤销上一次对调或补点名");
  const pick = () => { for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress(); };
  draw({ canUndoSwap: true, onSwapDancersInFormation: () => false });
  pick();
  labelled(draw(), "只在这个队形里对调 1 号和 2 号").props.onPress();
  assert.match(text(note(draw())), /没有可对调的识别结果/);
  assert.equal(undo(draw()), null, "an earlier swap can still be undone, but this sentence is not about it");
  // 那一次还能撤：图下面留着按钮，写明撤的是上一次修改。
  const kept = labelled(draw(), "撤销上一次对调或补点名");
  assert.equal(text(kept), "撤销上一次修改");
  labelled(draw(), "先不对调").props.onPress();
  assert.equal(note(draw()), null);
  draw({ onSwapDancersInFormation: () => true });
  pick();
  labelled(draw(), "只在这个队形里对调 1 号和 2 号").props.onPress();
  undo(draw()).props.onPress();
  assert.deepEqual(calls.at(-1), ["undo"]);
  assert.match(text(note(draw())), /已撤销上一次修改/);
  // 对调以后又延到结尾：要撤两次。还能撤就在同一行接着撤；连点的第二下不算。
  const count = calls.length;
  assert.equal(text(undo(draw())), "再撤销一次");
  undo(draw()).props.onPress();
  assert.equal(calls.length, count, "the second tap of a double tap takes nothing more back");
  t.mock.timers.tick(500);
  undo(draw()).props.onPress();
  assert.equal(calls.length, count + 1);
  assert.equal(undo(draw({ canUndoSwap: false })), null, "nothing left to undo");
});

test("after a swap, playing on to check it: the page says why it stopped, or that the video is between formations, instead of the old result", () => {
  const { h, draw } = phonePage(393, 699);
  const say = (tree) => find(tree, (n) => n.props?.testID === "review-say-note");
  labelled(draw(), "上一个队形或过渡").props.onPress();
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  labelled(draw(), "只在这个队形里对调 1 号和 2 号").props.onPress();
  assert.match(text(say(draw())), /已在这个队形里对调/);
  const from = h.editor.currentTime;
  h.editor.currentTime = from + 0.2;
  assert.ok(say(draw()), "the player settling on a nearby frame is not moving on");
  h.editor.currentTime = 7.5;
  assert.equal(say(draw()), null);
  assert.match(text(draw()), /视频此刻正在换位（队形 1 → 队形 2），下面仍是队形 1/);
  h.editor.currentTime = from;
  assert.ok(say(draw()), "back where it was: said again");
});

test("on a wide screen 正确 never left its place while a swap was worked out: the first tap after it counts", () => {
  const { draw, calls } = phonePage(1180, 700);
  draw({ busyText: "正在按对调重算队形…" });
  find(draw({ busyText: null }), (n) => /正确$/.test(n.props?.accessibilityLabel ?? "")).props.onPress();
  assert.equal(calls.at(-1)?.[0], "confirm");
});

test("tapping a ? to mark people puts the last swap's sentence away: its 撤销 would undo the marking instead", async () => {
  const { h, draw } = phonePage(393, 699);
  const say = () => find(draw(), (n) => n.props?.testID === "review-say-note");
  draw({ canUndoSwap: true, onAddNamingAt: async () => ({ kind: "done", time: h.editor.currentTime, moved: false, keptManual: 0 }) });
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  labelled(draw(), "只在这个队形里对调 1 号和 2 号").props.onPress();
  assert.match(text(say()), /已在这个队形里对调/);
  await find(draw(), (n) => typeof n.props?.onPressUnidentified === "function").props.onPressUnidentified(h.state.analysisPreview.formations[0]);
  assert.equal(say(), null);
});

test("the second tap of a double tap on × or on a swap button lands on nothing in the row that comes back", () => {
  const { draw, calls } = phonePage(393, 699);
  const rows = () => find(draw({ onSnapshotFormation: () => calls.push(["save"]), onRejectFormation: () => calls.push(["reject"]), onEditFormation: () => calls.push(["edit"]) }),
    (n) => n.props?.accessibilityLabel === "这个队形不对");
  rows();
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  labelled(draw(), "先不对调").props.onPress();
  const back = rows();
  assert.ok(back, "the usual row is back");
  back.props.onPress();
  const save = find(draw(), (n) => n.props?.accessibilityLabel === "把视频此刻存成一个队形");
  assert.ok(save); save.props.onPress();
  assert.deepEqual(calls, []);
});
