import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());
const adapterSource = readFileSync(path.join(sourceRoot, "tests/formationEditorGestures.test.mjs"), "utf8");
const adapter = adapterSource.slice(adapterSource.indexOf("function harness("), adapterSource.indexOf('test("'));
const { harness, press, tap } = new Function("require", "assert", "ts", "sourceRoot", "path", "existsSync", "readFileSync",
  `${adapter}; return { harness, press, tap };`)(require, assert, ts, sourceRoot, path, existsSync, readFileSync);

test("one multi-dancer color gesture is one undoable edit across formations", () => {
  const dancers = [
    { id: 1, name: "1", x: 25, y: 50, color: "#2F80ED" },
    { id: 2, name: "2", x: 75, y: 50, color: "#00A6A6" },
  ];
  const h = harness({ workspace: true, dancers });
  h.dispatch({ type: "ADD_FORMATION", payload: {
    formationId: "f2", name: "Second", videoTime: 10, dancers: dancers.map(d => ({ ...d })),
    isManuallyEdited: true, isAIGenerated: false,
  } });
  h.state.autoAnalysis = {
    formations: structuredClone(h.state.choreography.formations),
    segments: [{ dancers: structuredClone(dancers) }],
  };
  h.render();
  press(h, "舞者");
  press(h, "全选");
  press(h, "选中舞者颜色");
  const before = structuredClone(h.state.choreography.formations);
  const beforeAnalysis = structuredClone(h.state.autoAnalysis);
  const pastCount = h.state.formationEditHistoryPast.length;
  press(h, "设置选中颜色 #EB5757");
  assert.deepEqual(h.state.choreography.formations.map(f => f.dancers.map(d => d.color)), [
    ["#EB5757", "#EB5757"], ["#EB5757", "#EB5757"],
  ]);
  assert.deepEqual(h.state.autoAnalysis.formations.map(f => f.dancers.map(d => d.color)), [
    ["#EB5757", "#EB5757"], ["#EB5757", "#EB5757"],
  ]);
  assert.deepEqual(h.state.autoAnalysis.segments[0].dancers.map(d => d.color), ["#EB5757", "#EB5757"]);
  const coloredState = h.state;
  press(h, "设置选中颜色 #EB5757");
  assert.equal(h.state, coloredState, "selecting an already applied color does not add undo history");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.render();
  console.log("COLOR_GESTURE_UNDO", JSON.stringify({ before, afterUndo: h.state.choreography.formations,
    pastBefore: pastCount, pastAfterUndo: h.state.formationEditHistoryPast.length }));
  assert.deepEqual(h.state.choreography.formations, before, "one Undo must reverse the complete color gesture, not only its last selected dancer");
  assert.equal(h.state.formationEditHistoryPast.length, pastCount);
  assert.deepEqual(h.state.autoAnalysis, beforeAnalysis);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.choreography.formations.map(f => f.dancers.map(d => d.color)), [
    ["#EB5757", "#EB5757"], ["#EB5757", "#EB5757"],
  ]);
});

for (const modifier of ["ctrlKey", "metaKey"]) test(`browser ${modifier}+Shift+Z uses the actual uppercase key and redoes the edit`, () => {
  const h = harness({ workspace: true, platform: "web" });
  tap(h, 50, 50);
  press(h, "位置");
  press(h, "向右微调 0.5");
  h.listeners.get("keydown")({ key: "z", [modifier]: true, target: { tagName: "DIV" }, preventDefault() {} });
  h.render();
  assert.equal(h.dancer().x, 50);
  let prevented = false;
  h.listeners.get("keydown")({ key: "Z", [modifier]: true, shiftKey: true, target: { tagName: "DIV" }, preventDefault() { prevented = true; } });
  h.render();
  console.log("UPPERCASE_REDO", JSON.stringify({ x: h.dancer().x, prevented }));
  assert.equal(h.dancer().x, 50.5);
  assert.equal(prevented, true);
});

test("uppercase redo remains owned by a focused text input", () => {
  const h = harness({ workspace: true, platform: "web" });
  tap(h, 50, 50);
  press(h, "位置");
  press(h, "向右微调 0.5");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.render();
  let prevented = false;
  h.listeners.get("keydown")({ key: "Z", ctrlKey: true, shiftKey: true, target: { tagName: "INPUT" }, preventDefault() { prevented = true; } });
  h.render();
  assert.equal(h.dancer().x, 50);
  assert.equal(prevented, false);
});
