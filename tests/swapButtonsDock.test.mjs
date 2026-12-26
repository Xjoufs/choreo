// 盲审第八轮 1.4、1.5、2.7：对调说过的话和「一直改到结尾」什么时候收、手机上对调按钮放在哪、视频放完以后不能补点名。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
function findAll(node, predicate) {
  if (!node || typeof node !== "object") return [];
  return [...(predicate(node) ? [node] : []), ...[node.props?.children].flat(Infinity).flatMap((child) => findAll(child, predicate))];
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
  let props = { expectedPeople: 4, onSwap: (...args) => { swaps.push(args); return true; },
    startFor: () => 13, endFor: () => ({ time: 19, kind: "crowding" }), resetKey: "current:f3:0" };
  const view = (extra = {}) => { props = { ...props, ...extra }; h.render(bar, props); return h.render(bar, props); };
  const swap = () => {
    for (const id of [1, 2]) labelled(view(), `选择 ${id} 号`).props.onPress();
    labelled(view(), "从 13.0 秒到 19.0 秒对调 1 号和 2 号").props.onPress();
  };
  const offer = (tree) => labelled(tree, "后面也错？一直改到结尾");
  swap();
  const done = view({ lastSwap: { applied: true, keptManual: 0 } });
  assert.match(text(done), /已对调 1 ↔ 2，0:13–0:19/);
  assert.ok(offer(done), "still on the formation it was made on: offered");
  const next = view({ resetKey: "current:f4:1" });
  assert.equal(offer(next), null, "confirmed and moved on: pressing it there would change what was just confirmed");
  assert.doesNotMatch(text(next), /已对调 1/);
  assert.equal(offer(view({ resetKey: "current:f3:1" })), null, "coming back does not bring it back");
  swap();
  // 还没算完就翻走：结果到了照样说，但不在别的队形上给「一直改到结尾」。
  view({ resetKey: "current:f5:1" });
  const late = view({ lastSwap: { applied: true, keptManual: 0 } });
  assert.match(text(late), /已对调 1 ↔ 2，0:13–0:19/);
  assert.equal(offer(late), null);
  assert.equal(swaps.length, 2);
});

// 盲审第十轮 4.6：换错两个人、关掉再打开，只剩一句「已对调 1 次」：换的是谁、哪一段都不写，也没有路退回去。
test("swap back with preserved edits distinguishes restored numbers from unchanged placements", () => {
  const h = harness(undefined, { editor: { currentTime: 3 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const first = { time: 0, a: 1, b: 2 };
  const props = { expectedPeople: 4, corrections: [first], onSwap: () => true, canUndo: false, resetKey: "f1" };
  h.render(bar, props);
  labelled(h.render(bar, props), "把 1 ↔ 2 换回来").props.onPress();
  const done = { ...props, corrections: [first, first], lastSwap: { applied: true, keptManual: 1 } };
  h.render(bar, done);
  assert.match(text(h.render(bar, done)), /1 ↔ 2 的视频编号已换回.*手动改过的 1 个队形没动，已标待确认/);
});

test("a swap from an earlier session says who and which stretch, and the latest one can be swapped back", () => {
  const h = harness(undefined, { editor: { currentTime: 3 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const swaps = [];
  const here = [];
  const first = { time: 0, a: 1, b: 2, endTime: 19 };
  let props = { expectedPeople: 4, corrections: [first], onSwap: (...args) => { swaps.push(args); return true; }, onUndo: () => true, canUndo: false, resetKey: "f1" };
  const view = (extra = {}) => { props = { ...props, ...extra }; h.render(bar, props); return h.render(bar, props); };
  assert.match(text(view()), /1 ↔ 2 对调过，0:00–0:19/);
  assert.match(text(view({ names: new Map([[1, "小雨"]]) })), /1 小雨 ↔ 2 对调过/, "called what the strip and the video call them");
  assert.equal(labelled(view({ names: undefined, canUndo: true }), "把 1 ↔ 2 换回来"), null, "while it can still be undone, 撤销 is the one way back");
  labelled(view({ canUndo: false }), "把 1 ↔ 2 换回来").props.onPress();
  assert.deepEqual(swaps, [[0, 1, 2, 19]], "the very same swap once more puts everything back");
  assert.doesNotMatch(text(view()), /已换回来/, "not before it has been worked out");
  const back = view({ corrections: [first, first], lastSwap: { applied: true, keptManual: 0 }, canUndo: true });
  assert.match(text(back), /1 ↔ 2 已换回来，0:00–0:19。/);
  assert.ok(labelled(back, "撤销上一次对调或补点名"));
  assert.doesNotMatch(text(view({ resetKey: "f2" })), /对调过/, "swapped and swapped back: nothing left to report");

  // 不能对调时只写，不给按钮；「只改这个队形」存着的另写一行。
  const locked = view({ corrections: [{ time: 19, a: 3, b: 4 }], swapsHere: [{ time: 2, a: 1, b: 4, endTime: 6 }], canUndo: false, lockedReason: "现在不能对调编号。" });
  assert.match(text(locked), /3 ↔ 4 对调过，0:19 到结尾[\s\S]*这个队形里 1 ↔ 4 对调过/);
  assert.equal(find(locked, (n) => /换回来$/.test(n.props?.accessibilityLabel ?? "")), null);
  // 两次各写一行，「换回来」只有一个，在最近那次旁边：看得出换的是哪一次。
  const two = view({ corrections: [first, { time: 19, a: 3, b: 4 }], swapsHere: [], lockedReason: undefined });
  const rows = findAll(two, (n) => n.props?.testID === "swap-record");
  assert.deepEqual(rows.map(text), ["1 ↔ 2 对调过，0:00–0:19", "3 ↔ 4 对调过，0:19 到结尾"]);
  assert.equal(findAll(two, (n) => /换回来$/.test(n.props?.accessibilityLabel ?? "") && n.props.onPress).length, 1);
  assert.ok(labelled(two, "把 3 ↔ 4 换回来"));

  const changedSpan = view({ corrections: [first], swapsHere: [{ time: 2, a: 1, b: 4, endTime: 6 }], canSwapBackHere: false });
  assert.equal(labelled(changedSpan, "把 1 ↔ 4 换回来"), null);
  assert.ok(labelled(changedSpan, "把 1 ↔ 2 换回来"));
  assert.match(text(changedSpan), /时段和现在的队形不一致/);
  view({ canSwapBackHere: true });
  labelled(view({ corrections: [first], swapsHere: [{ time: 2, a: 1, b: 4, endTime: 6 }], onSwapInFormation: (...args) => { here.push(args); return true; } }), "把 1 ↔ 4 换回来").props.onPress();
  assert.deepEqual(here, [[1, 4]]);
  assert.match(text(view({ swapsHere: [], canUndo: true })), /1 ↔ 4 在这个队形里已换回来。/);
});

test("which stored swaps still stand, and how several of them are written", () => {
  const h = harness();
  const { standingSwaps } = h.load("src/cv/swapRecords.ts");
  const { describeStandingSwaps } = h.load("src/components/workflow/swapRecordText.ts");
  const none = new Map();
  const [a, b, c] = [{ time: 0, a: 1, b: 2, endTime: 19 }, { time: 8, a: 3, b: 4, endTime: 30 }, { time: 40, a: 1, b: 3 }];
  assert.deepEqual(standingSwaps([a, b, { ...b, a: 4, b: 3 }]), [a], "whichever of the two was tapped first");
  assert.deepEqual(standingSwaps([a, b, a]), [a, b, a], "something else changed in between: not simply undone");
  assert.deepEqual(standingSwaps([a, { time: 19, a: 1, b: 2 }]), [{ time: 0, a: 1, b: 2 }], "一直改到结尾 is stored as two, but it was one correction");
  assert.deepEqual(standingSwaps([a, { time: 19, a: 1, b: 2 }, { time: 0, a: 1, b: 2 }]), []);
  assert.deepEqual(describeStandingSwaps([a, b], none), ["1 ↔ 2 对调过，0:00–0:19", "3 ↔ 4 对调过，0:08–0:30"]);
  assert.deepEqual(describeStandingSwaps([a, b, c], none), ["共对调过 3 次，最近一次 1 ↔ 3，0:40 到结尾"]);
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

const saveButton = (tree) => find(tree, (n) => /^(把视频此刻存成一个队形|用此刻的站位替换「.+」)$/.test(n.props?.accessibilityLabel ?? ""));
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
  const save = saveButton(draw());
  assert.ok(save); save.props.onPress();
  assert.deepEqual(calls, []);
});

/** 整页里所有写着字的地方，每处一条（看不见、读屏不念的那几块不算）。 */
function lines(node) {
  if (!node || typeof node !== "object") return [];
  if (node.props?.["aria-hidden"] === true) return [];
  if (node.type === "Text") return [text(node)];
  return [node.props?.children].flat(Infinity).flatMap(lines);
}
const undoButtons = (tree) => { const out = []; const walk = (node) => { if (!node || typeof node !== "object") return;
  if (node.props?.accessibilityLabel === "撤销上一次对调或补点名") out.push(text(node)); [node.props?.children].flat(Infinity).forEach(walk); }; walk(tree); return out; };

// 盲审第九轮 3.29：手机上同一句「已对调…」和「撤销」一屏上下各一份。
test("on a phone what a swap did is said once, above the stage; below it stays only what the short line left out", () => {
  const { h, draw } = phonePage(393, 699);
  const swap = () => { for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
    find(draw(), (n) => /^从 .*对调 1 号和 2 号$/.test(n.props?.accessibilityLabel ?? "")).props.onPress(); };
  labelled(draw(), "上一个队形或过渡").props.onPress();
  labelled(draw(), "选择 1 号").props.onPress();
  assert.equal(lines(draw()).filter((line) => /和谁对调/.test(line)).length, 1, "one person picked: asked once");
  labelled(draw(), "选择 1 号").props.onPress();
  swap();
  assert.equal(lines(draw({ busyText: "正在按对调重算队形…" })).filter((line) => /正在按对调/.test(line)).length, 1);
  let tree = draw({ busyText: null, canUndoSwap: true, lastSwap: { applied: true, keptManual: 0 } });
  assert.equal(lines(tree).filter((line) => /对调/.test(line) && /^已/.test(line)).length, 1, lines(tree).join(" | "));
  assert.deepEqual(undoButtons(tree), ["撤销"]);
  const said = text(find(tree, (n) => n.props?.testID === "review-say-note"));
  assert.doesNotMatch(said, /已更新/, "short enough for the one line it has");
  // 手动改过的没动：短句里没写的这件事写在下面，不重复短句。
  swap();
  draw({ lastSwap: { applied: true, keptManual: 2 } });
  tree = draw();
  assert.equal(lines(tree).filter((line) => /^已.*对调/.test(line)).length, 1);
  assert.ok(lines(tree).includes("手动改过的 2 个队形没动，已标待确认。"), lines(tree).join(" | "));
  assert.deepEqual(undoButtons(tree), ["撤销"]);
  // 视频又走到空档：上面让给「视频此刻…」，这句话整句写在下面，「撤销」也在那里，还是只有一份。
  h.editor.currentTime = 7.5;
  tree = draw();
  assert.equal(find(tree, (n) => n.props?.testID === "review-say-note"), null);
  assert.equal(lines(tree).filter((line) => /^已.*对调.*手动改过的 2 个队形没动/.test(line)).length, 1);
  assert.deepEqual(undoButtons(tree), ["撤销"]);
});

test("on a wide screen it is said once too, beside the people that were tapped", () => {
  const { draw } = phonePage(1180, 700);
  for (const id of [1, 2]) labelled(draw(), `选择 ${id} 号`).props.onPress();
  labelled(draw(), "只在这个队形里对调 1 号和 2 号").props.onPress();
  const tree = draw({ canUndoSwap: true });
  assert.equal(lines(tree).filter((line) => /已在这个队形里对调/.test(line)).length, 1);
  assert.deepEqual(undoButtons(tree), ["撤销"]);
});

// 盲审第九轮 4.2 的另一半：换了队形以后那句话收起来了，还能撤的话按钮自己说清撤的是什么。
test("with no sentence beside it, the undo button says what it undoes", () => {
  const { draw } = phonePage(1180, 700);
  assert.deepEqual(undoButtons(draw({ canUndoSwap: true })), ["撤销上一次修改"]);
  assert.deepEqual(undoButtons(draw({ canUndoSwap: false })), []);
});

// 盲审第九轮 4.12：选第一个人，头像上面那行提示没了，整排头像往上跳 20 点。
test("the hint above the people keeps its line while people are picked; only the words change", () => {
  for (const doubtEvents of [[], [{ time: 12, dancers: [1, 2] }]]) {
    const h = harness(undefined, { editor: { currentTime: 15 } });
    const Bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
    const props = { expectedPeople: 4, onSwap: () => true, onAddNaming: async () => null, doubtful: doubtEvents.length > 0 ? [1, 2] : [], doubtEvents, large: true };
    const draw = () => { h.render(Bar, props); return h.render(Bar, props); };
    const holder = (tree) => find(tree, (n) => n.props?.testID === "identity-hint");
    /** 撑着高度的那段话（选了人以后看不见）；它在不在、是哪几个字，决定头像行的位置。 */
    const holding = (tree) => text(holder(tree).props.children[0]);
    const idle = holding(draw());
    assert.ok(idle.length > 0);
    assert.equal(lines(holder(draw())).length > 0, true);
    labelled(draw(), "选择 3 号").props.onPress();
    assert.equal(holding(draw()), idle, "one picked: the same line still holds the place");
    assert.deepEqual(lines(holder(draw())), ["3 号和谁对调？再点一个人"]);
    const over = flat(find(draw(), (n) => n.props?.testID === "identity-picked-hint").props.style);
    assert.equal(over.position, "absolute", "written over it, so it adds no height");
    labelled(draw(), "选择 4 号").props.onPress();
    assert.equal(holding(draw()), idle, "two picked");
    assert.match(lines(holder(draw())).join(""), /已选 3 号和 4 号/);
    // 先取消先选的那个：剩下的仍然是「选了一个人」，不会回到没选人的样子。
    labelled(draw(), "选择 3 号").props.onPress();
    assert.deepEqual(lines(holder(draw())), ["4 号和谁对调？再点一个人"]);
    labelled(draw(), "选择 4 号").props.onPress();
    assert.equal(lines(holder(draw())).join(""), idle);
  }
});

// 第九轮网页预览里看到的：手机上补完点名回来，「已按补点重新认人」那句没了。补点名盖上来时这一页量到的大小是 0，
// 页面照 0 重排了一遍，改错条整个重建。
test("the page covered by the extra naming keeps its layout: the result is there when it comes back", () => {
  const { draw } = phonePage(393, 699);
  const layout = (width, height) => find(draw(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  const arrows = (tree) => find(tree, (n) => n.type === "FormationReviewSequence").props.hideArrows;
  assert.equal(arrows(draw()), true);
  layout(0, 0);
  assert.equal(arrows(draw()), true, "still the phone layout");
  layout(834, 1000);
  assert.equal(arrows(draw()), false);
});

// 盲审第十轮 4.8：按钮一直叫「存此刻」（英文 Save），视频停在一个队形里时点下去却是换掉它。按钮照这一下真会做的事来写。
test("the save button says whether it adds a formation or replaces the one the video is in", () => {
  const { h, draw } = phonePage(393, 699);
  const at = (time) => { h.editor.currentTime = time; return draw({ onSnapshotFormation() {} }); };
  const inside = saveButton(at(2));
  assert.equal(inside.props.accessibilityLabel, "用此刻的站位替换「队形 1 · 一排」", "names the formation that would change");
  assert.match(text(inside), /用此刻\s*替换/);
  // 走位中间：真的会多一个，上面那句提示也才说得出「可点「存此刻」」。
  const between = at(8);
  assert.equal(saveButton(between).props.accessibilityLabel, "把视频此刻存成一个队形");
  assert.match(text(saveButton(between)), /存此刻/);
  assert.equal(flat(saveButton(between).props.style({ pressed: false })).flexBasis, flat(inside.props.style({ pressed: false })).flexBasis, "the row does not move when the words change");
});

// 盲审第十轮 3.17 / 4.20：「详情」以前插在页面中间，把刚点的按钮推到底栏后面，横着的 iPad 上盖住队形标题。
test("the recognition details open in a sheet: the page under it does not change by a single node", () => {
  for (const [width, height] of [[375, 587], [393, 699], [1194, 746]]) {
    const { draw, page } = phonePage(width, height);
    const shape = (node) => !node || typeof node !== "object" ? "" : `${typeof node.type === "string" ? node.type : "·"}(${[node.props?.children].flat(Infinity).map(shape).join("")})`;
    const sheet = (tree) => find(tree, (n) => n.type === "Modal" && /编号覆盖/.test(text(n)));
    const before = draw();
    assert.equal(sheet(before), null);
    assert.doesNotMatch(text(before), /编号覆盖/);
    labelled(before, "识别详情").props.onPress();
    const open = draw();
    assert.ok(sheet(open), `${width}: opens in the sheet`);
    assert.equal(shape(page(open)), shape(page(before)), `${width}: nothing in the page moved`);
    labelled(sheet(open), "知道了").props.onPress();
    assert.equal(sheet(draw()), null, "closed");
  }
});

// 盲审第十轮 3.16 / 4.12：起了名字以后，照片条、对调按钮、说明还是只写编号。
test("dancers with a name are called by it on the strip, in the hint and on the swap buttons; the number is always there", () => {
  for (const [width, height] of [[375, 587], [393, 699], [1194, 746]]) {
    const { h, draw } = phonePage(width, height);
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fivePeopleRun(h), replaceExisting: true });
    for (const [dancerId, name] of [[1, "小雨"], [2, "欧阳娜娜小美"]]) h.dispatch({ type: "RENAME_DANCER", payload: { dancerId, name } });
    const person = (tree, id) => find(tree, (n) => new RegExp(`^选择 ${id} 号`).test(n.props?.accessibilityLabel ?? ""));
    assert.match(text(person(draw(), 1)), /^1\s*小雨$/, `${width}`);
    assert.match(text(person(draw(), 2)), /^2\s*欧阳/);
    assert.equal(text(person(draw(), 3)), "3", "no name: just the number");
    person(draw(), 1).props.onPress();
    assert.match(text(draw()), /小雨（1 号）和谁对调？再点一个人/);
    person(draw(), 2).props.onPress();
    const swap = find(draw(), (n) => /^只在这个队形里对调 /.test(n.props?.accessibilityLabel ?? ""));
    assert.equal(swap.props.accessibilityLabel, "只在这个队形里对调 小雨（1 号）和 欧阳娜娜小美（2 号）");
    assert.match(text(swap), /1 小雨 ↔ 2 欧阳/, `${width}`);
  }
});
