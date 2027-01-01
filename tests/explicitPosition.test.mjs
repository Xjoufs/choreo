
import assert from "node:assert/strict";
import test from "node:test";
import { harness, press } from "./support/formationEditorHarness.mjs";

const card = {
  formationId: "f1", name: "队形 1", videoTime: 2, isAIGenerated: true, isManuallyEdited: false,
  dancers: [{ id: 1, name: "1", x: 20, y: 40, trackId: "dancer-1" }, { id: 2, name: "2", x: 65, y: 40, trackId: "dancer-2" }],
};
card.rawDancers = card.dancers.map((d, i) => ({ ...d, x: i ? 72 : 15 }));

function open(mirrored, platform = "ios") {
  const h = harness({ workspace: true, mirrored, platform, rawView: true, project: {
    choreography: { formations: [structuredClone(card)] },
    autoAnalysis: { formations: [card], segments: [], frames: [], formationTransitions: [], applicationStatus: "applied" },
  } });
  const { handPlacedFormations, formationsForView } = h.load("src/cv/viewOptions.ts");
  const current = () => h.state.choreography.formations[0];
  function view(f = current()) {
    const set = handPlacedFormations([f], [card]);
    const shown = formationsForView([f], true, set)[0];
    return [f.dancers[0].x, shown.dancers[0].x, set.has(f.formationId)];
  }
  function drag(...points) {
    const send = (event, x) => { h.handlers[event](h.point(mirrored ? 100 - x : x, 40), {}); h.render(); };
    send("onPanResponderGrant", current().dancers[0].x);
    for (const x of points) send("onPanResponderMove", x);
    send("onPanResponderRelease", points.at(-1));
  }
  return { h, current, view, drag };
}

test("a real drag ending near its start is still a placement in the detected view, including mirrored and redo", () => {
  for (const [mirrored, platform] of [[false, "ios"], [true, "web"]]) {
    const { h, view, drag, current } = open(mirrored, platform);
    drag(20.2);
    assert.equal(h.state.formationEditHistoryPast.length, 0, "a touch inside the drag threshold does nothing");
    assert.deepEqual(view(), [20, 15, false]);
    drag(30, 20.2);
    assert.deepEqual(view(), [20.2, 20.2, true]);
    press(h, "撤销");
    assert.deepEqual(view(), [20, 15, false]);
    press(h, "重做");
    assert.deepEqual(view(), [20.2, 20.2, true]);
    for (const x of [20.01, 20.5, 20.51]) {
      drag(30, x);
      assert.deepEqual(view(), [x, x, true]);
    }
    drag(30, 20);
    assert.deepEqual(view(), [20, 15, false]);
    assert.equal(current().positionEdited, undefined);
    assert.deepEqual(current().rawDancers, card.rawDancers);
  }
});

test("restoring detected coordinates clears the placement, a later slight adjustment remains visible", () => {
  const { h, view, drag, current } = open(true);
  drag(30, 26);
  press(h, "队形");
  press(h, "恢复成识别到的原始站位");
  assert.deepEqual(view(), [15, 15, false]);
  assert.equal(current().positionEdited, undefined);
  drag(30, 15.1);
  assert.deepEqual(view(), [15.1, 15.1, true]);
  press(h, "恢复成识别到的原始站位");
  assert.deepEqual(view(), [15, 15, false]);
  press(h, "撤销");
  assert.deepEqual(view(), [15.1, 15.1, true]);
});

test("legacy jitter, names, depth metadata and renumbering alone do not claim a placement", () => {
  const { h, view, current } = open(false);
  const legacy = { ...card, isManuallyEdited: true, dancers: [{ ...card.dancers[0], x: 20.2 }, card.dancers[1]] };
  assert.deepEqual(view(legacy), [20.2, 15, false]);
  h.dispatch({ type: "RENAME_FORMATION", payload: { formationId: "f1", name: "开场" } });
  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "小一" } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: current().dancers.map(d => ({ ...d, depthLayer: "back" })) } });
  assert.deepEqual(view(), [20, 15, false]);
  assert.equal(current().positionEdited, undefined);
  h.dispatch({ type: "SWAP_DANCERS_FROM", payload: { time: 2, a: 1, b: 2 } });
  assert.equal(view()[2], false);
  assert.equal(current().positionEdited, undefined);
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: current().dancers.slice(0, 1) } });
  assert.equal(view()[2], true);
  assert.equal(current().positionEdited, undefined, "the roster change already protects the card");
});
