import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = process.env.FORMATION_EDITOR_SOURCE_ROOT || process.cwd();

test("web workspace keyboard history uses the same route-aware actions as its buttons", () => {
  const calls = [];
  const h = harness({ workspace: true, platform: "web", onUndo: () => calls.push("undo"), onRedo: () => calls.push("redo") });
  for (const key of ["z", "y"]) h.listeners.get("keydown")({ key, ctrlKey: true, preventDefault() {} });
  assert.deepEqual(calls, ["undo", "redo"]);
  assert.equal(h.actions.length, 0);
});

test("workspace route adds a real formation copy and switches through continuous pills", () => {
  const h = harness({ screen: true });
  const editor = h.nodes().find(n => n.type === "FormationEditor");
  assert.equal(editor.props.workspace, true);
  press(h, "添加队形");
  assert.equal(h.state.choreography.formations.length, 2);
  const copy = h.state.choreography.formations[1];
  assert.notEqual(copy.formationId, "f1");
  assert.deepEqual(copy.dancers, h.state.choreography.formations[0].dancers);
  assert.equal(h.state.selectedFormationId, copy.formationId);
  h.nodes().find(n => n.type === "FormationEditor").props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 1);
  assert.equal(h.routes.at(-1).params.formationId, "f1");
  h.nodes().find(n => n.type === "FormationEditor").props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2);
  assert.equal(h.state.selectedFormationId, copy.formationId);
  press(h, "切换到队形 1：Manual");
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(h.routes.at(-1).params.formationId, "f1");
});

test("workspace toolbar lists only implemented tools in order", () => {
  const h = harness({ workspace: true });
  const row = h.nodes().find(n => n.props.testID === "formation-main-toolbar");
  assert.ok(row);
  assert.equal(row.props.horizontal, true);
  const buttons = h.nodes(row).filter(n => n.props.accessibilityRole === "button");
  assert.deepEqual(buttons.map(n => n.props.accessibilityLabel), ["舞者", "位置", "队形", "翻转", "幽灵舞者", "设置"]);
  assert.ok(buttons.every(n => n.props.disabled !== true));
});

test("workspace tool panel floats above the persistent toolbar without resizing the stage", () => {
  const h = harness({ workspace: true });
  const before = h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style;
  press(h, "舞者");
  assert.ok(h.nodes().some(n => n.props.testID === "formation-main-toolbar"));
  const panel = h.nodes().find(n => n.props.testID === "formation-tool-panel");
  assert.equal(panel.props.style.position, "absolute");
  assert.equal(h.nodes().find(n => n.props.accessibilityLabel === "舞者").props.accessibilityState.selected, true);
  assert.deepEqual(h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style, before);
  press(h, "设置");
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "隐藏网格"));
  press(h, "关闭工具面板");
  assert.ok(!h.nodes().some(n => n.props.testID === "formation-tool-panel"));
});

test("workspace formation actions mirror only selected dancers in one undoable edit", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 25, y: 35 }, { id: 2, name: "2", x: 60, y: 55 }] });
  tap(h, 25, 35); press(h, "翻转"); press(h, "左右翻转");
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[75, 35], [60, 55]]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  press(h, "撤销");
  assert.equal(h.dancer().x, 25);
});

// 2026-12-24 盲审第三轮 1.1、3.5：选着一个人点「左右翻转」，只有他被翻到对面、压在对面那个人身上，舞台上像少了一个人，
// 没有任何说明；用户以为是整个队形翻了。
test("flip says whom it flipped, names the two who end up stacked, and flips the whole formation when nobody is selected", () => {
  const notices = [];
  const square = () => [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 70, y: 40 }, { id: 3, name: "3", x: 30, y: 70 }, { id: 4, name: "4", x: 70, y: 70 }];
  const positions = (h) => h.state.choreography.formations[0].dancers.map(d => [d.id, d.x, d.y]);
  const text = (h) => h.nodes().filter(n => n.type === "Text").map(n => [n.props.children].flat(Infinity).join("")).join(" | ");

  // 选中 1 号：只翻他，他落在 2 号的位置上。要说出来，并且一步撤销。
  let h = harness({ workspace: true, dancers: square(), onNotice: (text, undoable, mark) => notices.push([text, undoable, mark]) });
  tap(h, 30, 40); press(h, "翻转");
  assert.match(text(h), /只翻转选中的 1 人/, "the panel says what the buttons will act on before they are pressed");
  press(h, "左右翻转");
  assert.deepEqual(positions(h), [[1, 70, 40], [2, 70, 40], [3, 30, 70], [4, 70, 70]]);
  assert.deepEqual(notices.at(-1), ["只翻转了选中的 1 人：1 号落在 2 号的位置上，两个人叠在一起了。可撤销。", true, "info"], "something to look at, not a green tick");
  press(h, "撤销");
  assert.deepEqual(positions(h), [[1, 30, 40], [2, 70, 40], [3, 30, 70], [4, 70, 70]]);

  // 没叠住的时候也说清只翻了谁。
  h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 25, y: 35 }, { id: 2, name: "2", x: 60, y: 55 }], onNotice: (text, undoable) => notices.push([text, undoable]) });
  tap(h, 25, 35); press(h, "翻转"); press(h, "前后翻转");
  assert.deepEqual(notices.at(-1), ["只前后翻转了选中的 1 人，可撤销。", true]);

  // 没选人：翻转整个队形（镜像过去谁也压不到谁），一步撤销。
  h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 20, y: 40 }, { id: 2, name: "2", x: 70, y: 40 }, { id: 3, name: "3", x: 50, y: 80 }], onNotice: (text, undoable) => notices.push([text, undoable]) });
  press(h, "翻转");
  assert.match(text(h), /翻转整个队形/);
  press(h, "左右翻转");
  assert.deepEqual(positions(h), [[1, 80, 40], [2, 30, 40], [3, 50, 80]]);
  assert.deepEqual(notices.at(-1), ["已把整个队形左右翻转，可撤销。", true]);
  assert.equal(h.state.formationEditHistoryPast.length, 1, "one step");
  press(h, "撤销");
  assert.deepEqual(positions(h), [[1, 20, 40], [2, 70, 40], [3, 50, 80]]);
});

test("workspace ghost layer references the previous formation without editing or selecting it", () => {
  const h = harness({ workspace: true });
  press(h, "幽灵舞者");
  assert.equal(h.nodes().find(n => n.props.accessibilityLabel === "显示上一队形").props.disabled, true);
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [{ id: 1, name: "1", x: 70, y: 70 }] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  press(h, "幽灵舞者"); press(h, "显示上一队形");
  const layer = h.nodes().find(n => n.props.testID === "formation-ghost-layer");
  assert.ok(layer);
  const faded = h.nodes(layer).find(n => n.type === "DancerMarker").props;
  assert.equal(faded.dancer.x, 50);
  assert.equal(faded.reference, true, "only the number: his name is already written under the dot he has now");
  assert.equal(h.nodes(layer).filter(n => n.type === "Line").length, 1);
  const count = h.actions.length;
  tap(h, 50, 50);
  assert.equal(h.actions.length, count);
  assert.equal(h.dancer().x, 70);
  assert.ok(!h.nodes().some(n => n.type === "DancerMarker" && n.props.isSelected));
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f2", dancers: [{ id: 1, name: "1", x: 52, y: 50 }] } }); h.render();
  assert.deepEqual(h.nodes().filter(n => n.type === "Line"), [], "he has not moved: no line");
  press(h, "幽灵舞者"); press(h, "隐藏上一队形");
  assert.ok(!h.nodes().some(n => n.props.testID === "formation-ghost-layer"));
});

test("workspace settings can mute selection haptics without disabling selection", () => {
  const h = harness({ workspace: true });
  press(h, "设置"); press(h, "关闭选中震动"); tap(h, 50, 50);
  assert.equal(h.haptics.length, 0);
  assert.equal(h.nodes().find(n => n.type === "DancerMarker").props.isSelected, true);
  // 点人不再关面板：「设置」还开着，直接按。
  press(h, "开启选中震动"); tap(h, 50, 50);
  assert.equal(h.haptics.length, 1);
});

test("workspace navigation callbacks keep the formation route and selection together", () => {
  const h = harness({ screen: true });
  assert.equal(h.nodes().find(n => n.type === "FormationEditor").props.onPreviousFormation, undefined);
  press(h, "添加队形");
  const second = h.state.selectedFormationId;
  h.nodes().find(n => n.type === "FormationEditor").props.onPreviousFormation(); h.render();
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(h.routes.at(-1).params.formationId, "f1");
  h.nodes().find(n => n.type === "FormationEditor").props.onNextFormation(); h.render();
  assert.equal(h.state.selectedFormationId, second);
  assert.equal(h.routes.at(-1).params.formationId, second);
});

test("workspace blank tap only clears selection; explicit addition mode adds", () => {
  const h = harness({ workspace: true });
  tap(h, 10, 10);
  assert.equal(h.state.choreography.formations[0].dancers.length, 1);
  press(h, "舞者"); press(h, "点舞台加人"); tap(h, 10, 10);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  press(h, "结束添加"); tap(h, 80, 80);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
});

// 盲审第九轮 3.8 起，几个人一起挪要先成组（框选、全选、开着面板点）；逐个点选的见 editorDragOne.test.mjs。
test("workspace multi-selection drag preserves spacing and commits one undo", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 50, y: 60 }] });
  press(h, "舞者"); press(h, "全选"); press(h, "关闭工具面板");
  assert.equal(h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).length, 2);
  h.handlers.onPanResponderGrant(h.point(30, 40));
  h.handlers.onPanResponderMove(h.point(40, 45), {}); h.render();
  assert.equal(h.actions.length, 0);
  h.handlers.onPanResponderRelease(h.point(40, 45)); h.render();
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[40, 45], [60, 65]]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  press(h, "撤销");
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[30, 40], [50, 60]]);
});

test("dragging dancers one after another moves only the one under the finger", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 50, y: 60 }, { id: 3, name: "3", x: 70, y: 30 }] });
  const drag = (fromX, fromY, toX, toY) => {
    h.handlers.onPanResponderGrant(h.point(fromX, fromY));
    h.handlers.onPanResponderMove(h.point(toX, toY), {}); h.render();
    h.handlers.onPanResponderRelease(h.point(toX, toY)); h.render();
  };
  drag(30, 40, 35, 45);
  drag(50, 60, 60, 60);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[35, 45], [60, 60], [70, 30]]);
  drag(70, 30, 70, 20);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[35, 45], [60, 60], [70, 20]]);
  const selected = h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).map((n) => n.props.dancer.id);
  assert.deepEqual(selected, [3]);
  assert.equal(h.state.formationEditHistoryPast.length, 3);
});

test("dragging a dancer that is not selected leaves the selected ones where they are, even mid-drag", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 50, y: 60 }] });
  tap(h, 30, 40);
  h.handlers.onPanResponderGrant(h.point(50, 60));
  h.handlers.onPanResponderMove(h.point(60, 70), {}); h.render();
  const preview = h.nodes().filter((n) => n.type === "DancerMarker").map((n) => [n.props.dancer.id, n.props.dancer.x, n.props.dancer.y]);
  assert.deepEqual(preview, [[1, 30, 40], [2, 60, 70]]);
  h.handlers.onPanResponderRelease(h.point(60, 70)); h.render();
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[30, 40], [60, 70]]);
});

// 2026-12-24 盲审第四轮 2.5：给 5 号改完名点 6 号，成了「2 人已选」，铅笔原来的位置换成「交换位置」，一点两人就对调了。
const fourDancers = () => [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 60, y: 60 }, { id: 3, name: "3", x: 70, y: 20 }, { id: 4, name: "4", x: 20, y: 80 }];
// 名字和编号可以单独绘制。只统计真正的圆点，重复画圆仍会失败。
const selectedIds = (h) => h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected &&
  (!n.props.part || n.props.part === "dot")).map((n) => n.props.dancer.id).sort();

test("two plain taps select both dancers; after renaming, recolouring or swapping, a tap on someone else starts a new selection", () => {
  const h = harness({ workspace: true, dancers: fourDancers() });
  tap(h, 30, 40); tap(h, 60, 60);
  assert.deepEqual(selectedIds(h), [1, 2], "tap, tap is still how two dancers get selected for a swap");
  tap(h, 5, 5);
  assert.deepEqual(selectedIds(h), []);

  tap(h, 30, 40); press(h, "编辑名称");
  h.nodes().find((n) => n.props.accessibilityLabel === "舞者名称").props.onChangeText("小红"); h.render();
  press(h, "保存名称");
  assert.deepEqual(selectedIds(h), [1], "the renamed dancer stays selected, so more can be done to them");
  tap(h, 60, 60);
  assert.deepEqual(selectedIds(h), [2], "tapping the next dancer after a rename selects only that dancer");

  tap(h, 70, 20);
  assert.deepEqual(selectedIds(h), [2, 3]);
  press(h, "交换这两人的位置");
  assert.deepEqual(selectedIds(h), [2, 3], "the two who swapped stay selected");
  tap(h, 20, 80);
  assert.deepEqual(selectedIds(h), [4], "after a swap the next tap starts over");

  press(h, "选中舞者颜色");
  const colour = h.nodes().find((n) => /^设置选中颜色/.test(n.props.accessibilityLabel ?? ""));
  colour.props.onPress(); h.render();
  tap(h, 30, 40);
  assert.deepEqual(selectedIds(h), [1], "after a colour the next tap starts over");
  tap(h, 60, 20);
  assert.deepEqual(selectedIds(h), [1, 2], "and plain taps add again");
});

// 4.13：拖过的人显示「1 人已选」，开着「队形」面板凑人时点别人，他却被悄悄丢掉。
test("a dragged dancer is replaced by the next tap, except while a panel that needs a group is open", () => {
  const drag = (h, fromX, fromY, toX, toY) => {
    h.handlers.onPanResponderGrant(h.point(fromX, fromY));
    h.handlers.onPanResponderMove(h.point(toX, toY), {}); h.render();
    h.handlers.onPanResponderRelease(h.point(toX, toY)); h.render();
  };
  const plain = harness({ workspace: true, dancers: fourDancers() });
  drag(plain, 30, 40, 35, 45);
  assert.deepEqual(selectedIds(plain), [1]);
  tap(plain, 60, 60);
  assert.deepEqual(selectedIds(plain), [2], "no panel: the dragged one was only picked up in passing");

  for (const panel of ["队形", "位置", "翻转"]) {
    const h = harness({ workspace: true, dancers: fourDancers() });
    drag(h, 30, 40, 35, 45);
    press(h, panel);
    tap(h, 60, 60); tap(h, 70, 20);
    assert.deepEqual(selectedIds(h), [1, 2, 3], `「${panel}」 open: every tap adds to the group`);
  }
});

test("the selection toolbar keeps its three buttons in place; swap is added beside them and the pencil is switched off for two", () => {
  const h = harness({ workspace: true, dancers: fourDancers() });
  const capsule = () => h.nodes(h.nodes().find((n) => n.props.testID === "formation-selection-actions")).filter((n) => n.props.accessibilityRole === "button");
  tap(h, 30, 40);
  assert.deepEqual(capsule().map((n) => n.props.accessibilityLabel), ["编辑名称", "选中舞者颜色", "去掉选中"]);
  assert.equal(h.nodes().some((n) => n.props.testID === "formation-selection-swap"), false);
  tap(h, 60, 60);
  assert.deepEqual(capsule().map((n) => n.props.accessibilityLabel), ["编辑名称", "选中舞者颜色", "去掉选中"], "same three, same order, with two selected");
  const pencil = capsule()[0];
  assert.deepEqual([pencil.props.disabled, pencil.props.accessibilityState.disabled], [true, true]);
  assert.equal(pencil.props.onPress, undefined, "the switched-off pencil does nothing");
  const row = h.nodes(h.nodes().find((n) => n.props.testID === "formation-selection-row"));
  const order = row.filter((n) => ["formation-selection-swap", "formation-selection-actions"].includes(n.props.testID)).map((n) => n.props.testID);
  assert.deepEqual(order, ["formation-selection-swap", "formation-selection-actions"], "swap sits to the left of the three, not in the pencil's place");
  assert.equal(capsule().some((n) => n.props.accessibilityLabel === "交换这两人的位置"), false);
  const before = h.state.choreography.formations[0].dancers.map((d) => [d.id, d.x, d.y]);
  pencil.props.onPress?.(); h.render();
  assert.deepEqual(h.state.choreography.formations[0].dancers.map((d) => [d.id, d.x, d.y]), before);
});

// 盲审第十轮 1.7：删队形和去掉这个人是两个一样的垃圾桶，上下差四十来点。
test("removing a dancer does not look like deleting the formation: a person with a minus and the word, not a bin", () => {
  const h = harness({ workspace: true, dancers: fourDancers() });
  tap(h, 30, 40);
  const remove = h.nodes(h.nodes().find((n) => n.props.testID === "formation-selection-actions")).find((n) => n.props.accessibilityLabel === "去掉选中");
  assert.deepEqual(h.nodes(remove).filter((n) => n.type === "Feather").map((n) => n.props.name), ["user-minus"]);
  assert.deepEqual(h.nodes(remove).filter((n) => n.type === "Text").map((n) => [n.props.children].flat().join("")), ["去掉"]);
  const page = harness({ screen: true });
  const bin = page.nodes().find((n) => n.props.accessibilityLabel === "删除这个队形");
  assert.deepEqual(page.nodes(bin).filter((n) => n.type === "Feather").map((n) => n.props.name), ["trash-2"]);
});

test("a selected group stops at the stage edge together instead of refusing to move", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 90, y: 60 }] });
  press(h, "舞者"); press(h, "全选"); press(h, "关闭工具面板");
  h.handlers.onPanResponderGrant(h.point(30, 40));
  h.handlers.onPanResponderMove(h.point(50, 40), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(50, 40)); h.render();
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[40, 40], [100, 60]]);
});

// 2026-11-23 盲审：从左到右站着 4、1、2 的一排，套「横排」后变成 1、2、4，用户要的是排整齐，得到的是换位。
test("presets tidy the selected dancers where they stand instead of re-ordering them by number", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 42 }, { id: 2, name: "2", x: 80, y: 55 }, { id: 4, name: "4", x: 20, y: 48 }] });
  press(h, "舞者"); press(h, "全选"); press(h, "队形"); press(h, "横排");
  const row = h.state.choreography.formations[0].dancers;
  assert.deepEqual([...row].sort((a, b) => a.x - b.x).map(d => d.id), [4, 1, 2], "left-to-right order is kept");
  assert.deepEqual(row.map(d => d.y), [50, 50, 50]);
  press(h, "竖排");
  assert.deepEqual([...h.state.choreography.formations[0].dancers].sort((a, b) => a.y - b.y).map(d => d.id), [4, 1, 2], "ties keep the order they were in");
});

// 盲测第 4 轮：点「圆形」摆出来是竖的椭圆（横半径 25、竖半径 35 是舞台还是宽矩形时留下的）。
test("the circle preset puts the selected dancers on a round circle", () => {
  const dancers = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 20 + i * 12, y: 50 }));
  const h = harness({ workspace: true, dancers });
  press(h, "舞者"); press(h, "全选"); press(h, "队形"); press(h, "圆形");
  const placed = h.state.choreography.formations[0].dancers;
  const radii = placed.map(d => Math.hypot(d.x - 50, d.y - 50));
  assert.ok(Math.max(...radii) - Math.min(...radii) < 1, `every dancer is the same distance from the centre: ${radii.map(r => r.toFixed(1))}`);
  assert.ok(Math.min(...radii) > 20);
  assert.equal(new Set(placed.map(d => `${d.x},${d.y}`)).size, 6);
});

// 2026-12-25 主人定：只选一部分人点预设时，围着这几个人原来的位置摆，不摆到舞台正中。
test("a preset on part of the dancers arranges them around where they stand and leaves the others alone", () => {
  const grid = [[36, 32], [36, 50], [36, 68], [64, 32], [64, 50], [64, 68]].map(([x, y], i) => ({ id: i + 1, name: String(i + 1), x, y }));
  const h = harness({ workspace: true, dancers: grid });
  tap(h, 36, 32); tap(h, 36, 50); tap(h, 36, 68);
  press(h, "队形"); press(h, "圆形");
  const placed = h.state.choreography.formations[0].dancers;
  const left = placed.filter(d => d.id <= 3);
  assert.deepEqual(placed.filter(d => d.id > 3).map(d => [d.x, d.y]), [[64, 32], [64, 50], [64, 68]], "the dancers that were not selected stay put");
  const cx = left.reduce((sum, d) => sum + d.x, 0) / 3; const cy = left.reduce((sum, d) => sum + d.y, 0) / 3;
  assert.ok(Math.abs(cx - 36) < 1e-6 && Math.abs(cy - 50) < 1e-6, `the ring is centred on the column it came from, not on the stage: ${cx}, ${cy}`);
  press(h, "横排");
  assert.deepEqual(h.state.choreography.formations[0].dancers.filter(d => d.id <= 3).map(d => Math.round(d.y)), [50, 50, 50]);
  assert.ok(h.state.choreography.formations[0].dancers.filter(d => d.id <= 3).every(d => d.x < 64), "the row stays on its own side");
});

// 2026-11-23 盲审：没选人时工具全灰，却不说为什么。
test("tool panels whose buttons are switched off say what to select first", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 50, y: 60 }] });
  const panelText = () => h.nodes(h.nodes().find((n) => n.props.testID === "formation-tool-panel")).filter((n) => n.type === "Text").map((n) => [n.props.children].flat().join("")).join(" ");
  press(h, "队形"); assert.match(panelText(), /先选/);
  press(h, "位置"); assert.match(panelText(), /先.*选/);
  press(h, "翻转"); assert.match(panelText(), /先.*选/);
  press(h, "舞者"); press(h, "全选"); press(h, "队形");
  assert.doesNotMatch(panelText(), /先选/, "the hint goes away once the buttons work");
});

// 2026-11-23 盲审：在一个队形里给 1 号起名「小红」，换到别的队形她还是「1」。
test("naming a dancer names that dancer in every formation, as one undoable edit", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 60, y: 60 }] });
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 20, isManuallyEdited: true, isAIGenerated: false,
    dancers: [{ id: 1, name: "1", x: 70, y: 20 }, { id: 2, name: "2", x: 20, y: 80 }] } });
  h.render();
  const depth = h.state.formationEditHistoryPast.length;
  tap(h, 30, 40); press(h, "编辑名称");
  h.nodes().find((n) => n.props.accessibilityLabel === "舞者名称").props.onChangeText("小红"); h.render();
  press(h, "保存名称");
  assert.deepEqual(h.state.choreography.formations.map((f) => f.dancers.map((d) => d.name)), [["小红", "2"], ["小红", "2"]]);
  assert.equal(h.state.formationEditHistoryPast.length, depth + 1);
  assert.deepEqual(h.state.choreography.formations[1].dancers.map((d) => [d.x, d.y]), [[70, 20], [20, 80]], "positions elsewhere are untouched");
});

// 2026-11-24 盲审：进「添加舞者」时底部多出一行「结束添加」，舞台被挤着上移；点到已有的舞者，添加不声不响就结束了。
test("placing dancers does not resize the area under the stage, and ending it by touching a dancer says so", () => {
  const h = harness({ workspace: true });
  const dock = () => h.nodes().find((n) => n.props.testID === "formation-tool-dock");
  const dockControls = () => h.nodes(dock()).filter((n) => n.props.accessibilityRole === "button").map((n) => n.props.accessibilityLabel);
  const before = dockControls();
  press(h, "舞者"); press(h, "点舞台加人");
  assert.ok(h.nodes().some((n) => n.props.accessibilityLabel === "结束添加"), "the way out is on screen");
  assert.deepEqual(dockControls(), before, "nothing is added under the stage, so the stage keeps its size");
  // 盲审第十轮 2.20：说明和旁边的「结束添加」长得一样，都像按钮。
  const style = (n) => Object.assign({}, ...[n.props.style].flat(Infinity).filter(Boolean));
  const note = h.nodes().find((n) => n.type === "Text" && [n.props.children].flat().join("") === "点舞台放下 2 号");
  assert.equal(style(note).backgroundColor, undefined, "only an explanation: plain text");
  assert.ok(style(h.nodes().find((n) => n.props.accessibilityLabel === "结束添加")).backgroundColor);
  tap(h, 10, 10);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  tap(h, 50, 50);
  assert.equal(h.nodes().some((n) => n.props.accessibilityLabel === "结束添加"), false, "touching a dancer ends placing, as before");
  // 2026-12-23：提示从舞台下面挪到舞台上方那一行（高度固定），舞台下面少占一行。
  const row = h.nodes().find((n) => n.props.testID === "formation-selection-row");
  const hint = h.nodes(row).filter((n) => n.type === "Text").map((n) => [n.props.children].flat().join("")).join(" ");
  assert.match(hint, /已结束添加/, "and the line above the stage says it happened");
});

// 2026-11-25：编辑页的舞台是 1.75:1 的宽矩形，复核、同步播放、一览是方的，同一个队形两处疏密不同。统一成方的。
test("the editor stage is square like every other stage: square frame, square grid cells, round dots without stretching", () => {
  for (const windowSize of [{ width: 390, height: 844 }, { width: 834, height: 1194 }, { width: 1194, height: 834 }]) {
    const h = harness({ workspace: true, windowSize });
    const frame = h.nodes().find((n) => n.props.testID === "formation-stage-frame");
    assert.equal(frame.props.style.width, frame.props.style.height, `${windowSize.width}x${windowSize.height}`);
    assert.ok(frame.props.style.width >= 100);
    const marker = h.nodes().find((n) => n.type === "DancerMarker");
    assert.ok(marker.props.scale >= 1 && marker.props.scale <= 3);
  }
  const sizing = harness({ workspace: true });
  const frame = () => sizing.nodes().find((n) => n.props.testID === "formation-stage-frame").props.style.width;
  const scale = () => sizing.nodes().find((n) => n.type === "DancerMarker").props.scale;
  sizing.nodes().find((n) => n.props.testID === "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 270 } } });
  sizing.render();
  assert.equal(frame(), 262, "the stage takes the height it is given; its two labels sit inside it");
  assert.ok(scale() > 1.9, `on a small stage the dots are drawn bigger so a finger can hit them (scale ${scale()})`);
  sizing.nodes().find((n) => n.props.testID === "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
  sizing.render();
  assert.equal(frame(), 366);
  // 2026-12-23：圆点希望的半径从 9 点加到 12 点（直径 24，里面的编号才够 12 号字）。
  assert.ok(Math.abs(scale() * 366 * 0.023 - 12) < 0.01, `dots are 12pt in radius on a mid-size stage (scale ${scale()})`);
});

test("workspace long press opens dancer actions; blank long press box-selects", () => {
  const h = harness({ workspace: true });
  h.handlers.onPanResponderGrant(h.point(50, 50)); h.flushLongPress(); h.render();
  assert.equal(h.alerts.length, 0);
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "点舞台加人"));
  h.handlers.onPanResponderRelease(h.point(50, 50)); h.render();
  h.handlers.onPanResponderGrant(h.point(20, 20)); h.flushLongPress(); h.render();
  h.handlers.onPanResponderMove(h.point(80, 80), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(80, 80)); h.render();
  assert.equal(h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).length, 1);
  assert.equal(h.actions.length, 0);
});

// 2026-12-24：换队形改成原地换（页面不重建）。上一个队形里选中的人和开着的面板不带过去；
// 对齐网格这类开关留着（以前整页重建，每换一个队形都被重置，要重新开）。
test("switching formation in place clears the selection and closes the panel but keeps the snap switch", () => {
  const two = [{ id: 1, name: "1", x: 30, y: 50 }, { id: 2, name: "2", x: 70, y: 50 }];
  const h = harness({ workspace: true, dancers: two });
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 10, dancers: two.map((d) => ({ ...d, y: 20 })), isManuallyEdited: true, isAIGenerated: false } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f1" });
  h.render();
  const selected = () => h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).map((n) => n.props.dancer.id);
  press(h, "开启对齐网格");
  press(h, "位置");
  tap(h, 30, 50);
  assert.deepEqual(selected(), [1]);
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.render(); h.render();
  assert.deepEqual(selected(), [], "the dancer picked in the other formation is not carried over");
  assert.ok(h.nodes().some((n) => n.props.accessibilityLabel === "关闭对齐网格"), "snapping stays on");
  assert.equal(h.nodes().find((n) => n.props.accessibilityLabel === "位置").props.accessibilityState.selected, false, "the tool panel closes with the selection it was for");
});

test("workspace snapping happens on release only; outside drop restores original", () => {
  const h = harness({ workspace: true });
  press(h, "开启对齐网格");
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(56, 43), {}); h.render();
  assert.deepEqual([h.marker().x, h.marker().y].map((value) => Math.round(value * 100) / 100), [56, 43], "no snapping while the finger is down");
  h.handlers.onPanResponderRelease(h.point(56, 43)); h.render();
  // 2026-11-25：舞台改成方的，网格每边 10 格（以前横 14 格、纵 8 格）。
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 40]);
  h.handlers.onPanResponderGrant(h.point(60, 40));
  h.handlers.onPanResponderRelease(h.point(120, 40)); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 40]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

// 盲审第六轮 1.22：把人拖出舞台松手，冒出「松手在舞台外，已放回原位…」；马上点「添加」，画面已经是队形 2，这句还挂着。
test("the outside-drop sentence does not follow the user to another formation", () => {
  const h = harness({ workspace: true });
  const flashShown = () => h.nodes().some(n => n.type === "Text" && /松手在舞台外/.test([n.props.children].flat(Infinity).join("")));
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderRelease(h.point(120, 40)); h.render();
  assert.ok(flashShown(), "said once, where the drag ended");
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 20, dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isManuallyEdited: true, isAIGenerated: false } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.render(); h.render();
  assert.equal(flashShown(), false, "the sentence was about formation 1");
});

test("workspace partial drag keeps unselected dancers visible and unchanged", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 70, y: 60 }] });
  h.handlers.onPanResponderGrant(h.point(30, 40));
  h.handlers.onPanResponderMove(h.point(40, 45), {}); h.render();
  const markers = h.nodes().filter(n => n.type === "DancerMarker");
  assert.equal(markers.length, 2);
  const other = markers.find(n => n.props.dancer.id === 2).props.dancer;
  assert.deepEqual([other.x, other.y], [70, 60]);
});

// 盲审第十轮 3.2：重叠时总是大号盖住小号。编辑页和播放页同一个规矩：靠近观众的在上面，选中的最上面，点到的就是看得见的那个。
test("where dancers overlap, the one nearer the audience is on top and is the one a tap picks; a picked one stays on top", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 52 }, { id: 2, name: "2", x: 51, y: 50 }] });
  h.nodes().find(n => n.props.testID === "formation-stage-touch").props.onLayout({ nativeEvent: { layout: h.geometry } });
  const drawn = () => h.nodes().filter(n => n.type === "DancerMarker").map(n => n.props.dancer.id);
  const picked = () => h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).map(n => n.props.dancer.id);
  assert.deepEqual(drawn(), [2, 1]);
  // 离 2 号的圆心近，可是这里看得见的是 1 号。
  tap(h, 50.6, 50.8); h.render();
  assert.deepEqual(picked(), [1]);
  tap(h, 50.6, 50.8); h.render();
  assert.deepEqual(picked(), []);
  // 2 号露在外面的那一边点得到他；选中以后他到最上面，叠着的地方按下去拖的就是他。
  tap(h, 52.8, 48.6); h.render();
  assert.deepEqual([picked(), drawn()], [[2], [1, 2]]);
  h.handlers.onPanResponderGrant(h.point(50.4, 51.2));
  h.handlers.onPanResponderMove(h.point(70, 51.2), {}); h.render();
  const spot = (id) => h.nodes().find(n => n.type === "DancerMarker" && n.props.dancer.id === id).props.dancer;
  assert.ok(spot(2).x > 60 && spot(1).x === 50, `${spot(2).x} ${spot(1).x}`);
});

test("workspace hit testing chooses the closest dancer in rectangular screen pixels", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 52.5, y: 50 }, { id: 2, name: "2", x: 50, y: 53 }] });
  h.geometry.width = 350; h.geometry.height = 200;
  h.nodes().find(n => n.props.testID === "formation-stage-touch").props.onLayout({ nativeEvent: { layout: h.geometry } });
  tap(h, 50, 50);
  assert.deepEqual(h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).map(n => n.props.dancer.id), [2]);
});

test("workspace rectangular SVG explicitly fills the same touch bounds", () => {
  const h = harness({ workspace: true });
  const svg = h.nodes().find(n => n.type === "Svg");
  assert.equal(svg.props.width, "100%");
  assert.equal(svg.props.height, "100%");
  assert.equal(svg.props.preserveAspectRatio, "none");
});

test("workspace off-center pinch keeps its content anchored between the fingers", () => {
  const h = harness({ workspace: true });
  const pinch = (gap) => ({ nativeEvent: { touches: [{ pageX: 90 - gap / 2, pageY: 250 }, { pageX: 90 + gap / 2, pageY: 250 }] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame");
  assert.deepEqual(frame?.props.style.transform, [{ translateX: 40 }, { translateY: 30 }]);
  assert.equal(h.actions.length, 0);
});

test("native workspace pinch uses the current origin after an ancestor moves without layout", () => {
  const h = harness({ workspace: true });
  h.geometry.y += 40;
  const pinch = (gap) => ({ nativeEvent: { touches: [
    { pageX: 130 - gap / 2, pageY: 320, locationX: 100 - gap / 2, locationY: 100 },
    { pageX: 130 + gap / 2, pageY: 320, locationX: 100 + gap / 2, locationY: 100 },
  ] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame");
  assert.deepEqual(frame.props.style.transform, [{ translateX: 0 }, { translateY: 0 }]);
  assert.equal(h.actions.length, 0);
});

test("workspace pinch zoom never moves dancers or adds history", () => {
  const h = harness({ workspace: true });
  const pinch = (gap) => ({ nativeEvent: { touches: [{ pageX: 50, pageY: 250 }, { pageX: 50 + gap, pageY: 250 }] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  h.handlers.onPanResponderRelease({ nativeEvent: { touches: [] } }); h.render();
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "缩放 200%"));
  assert.equal(h.actions.length, 0);
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  press(h, "适合屏幕");
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "缩放 100%"));
});

test("iOS selection haptic fires once per dancer grab, never on drag or release", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  assert.deepEqual(h.haptics, ["selection"]);
  for (const x of [55, 60, 70]) {
    h.handlers.onPanResponderMove(h.point(x, 50), {});
    h.render();
  }
  h.handlers.onPanResponderRelease(h.point(70, 50));
  h.render();
  assert.equal(h.haptics.length, 1);
  h.handlers.onPanResponderGrant(h.point(70, 50));
  h.handlers.onPanResponderRelease(h.point(70, 50));
  assert.equal(h.haptics.length, 2);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("selection haptic ignores blank, outside, multitouch and Web gestures", () => {
  const h = harness();
  for (const point of [h.point(10, 10), h.point(-10, -10), {
    nativeEvent: { ...h.point(50, 50).nativeEvent, touches: [{}, {}] },
  }]) {
    h.handlers.onPanResponderGrant(point);
    h.handlers.onPanResponderTerminate();
  }
  assert.equal(h.haptics.length, 0);
  const web = harness({ platform: "web" });
  web.handlers.onPanResponderGrant(web.point(50, 50));
  web.handlers.onPanResponderRelease(web.point(50, 50));
  assert.equal(web.haptics.length, 0);
});

test("rejected selection haptic does not interrupt drag or create unhandled rejection", async () => {
  const h = harness({ hapticError: new Error("Haptics unavailable") });
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderRelease(h.point(60, 55));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.haptics, ["selection"]);
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 55]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("blank tap adds once, but blank swipe and out-and-back swipe never add", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(15, 15));
  h.handlers.onPanResponderRelease(h.point(15, 15));
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  h.render();
  for (const end of [80, 20]) {
    h.handlers.onPanResponderGrant(h.point(20, 20));
    h.handlers.onPanResponderMove(h.point(80, 20), {});
    h.handlers.onPanResponderRelease(h.point(end, 20));
  }
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
});

test("marker-edge drag previews the retained grab offset without committing", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.render();
  h.handlers.onPanResponderMove(h.point(60, 53), {});
  h.render();
  assert.ok(Math.abs(h.marker().x - 56) < 1e-9);
  assert.equal(h.marker().y, 53);
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  assert.equal(h.actions.length, 0);
});

test("release commits its final position once and one undo restores the whole drag", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  for (const x of [60, 70, 75]) {
    h.handlers.onPanResponderMove(h.point(x, 50), {});
    h.render();
  }
  h.handlers.onPanResponderRelease(h.point(84, 60));
  h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [80, 60]);
  assert.equal(h.actions.length, 1);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual([h.dancer().x, h.dancer().y], [80, 60]);
});

test("release-only displacement is not lost when no move event arrives", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.handlers.onPanResponderRelease(h.point(64, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("termination restores the initial visual point without a commit or undo entry", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(80, 80), {});
  h.render();
  h.handlers.onPanResponderTerminate();
  h.render();
  assert.deepEqual([h.marker().x, h.marker().y], [50, 50]);
  assert.equal(h.actions.length, 0);
  assert.equal(h.state.formationEditHistoryPast.length, 0);
});

for (const platform of ["ios", "web"]) {
  test(`${platform} drag clamps the dancer at every edge, not the pointer before its offset`, () => {
    const h = harness({ platform });
    h.handlers.onPanResponderGrant(h.point(54, 50));
    h.handlers.onPanResponderMove(h.point(120, -10), {});
    h.render();
    assert.deepEqual([h.marker().x, h.marker().y], [100, 0]);
    h.handlers.onPanResponderRelease(h.point(-10, 120));
    assert.deepEqual([h.dancer().x, h.dancer().y], [0, 100]);
  });
}

test("native stage-relative touch survives video collapse without another layout measurement", () => {
  const h = harness();
  h.geometry.y = 60;
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.handlers.onPanResponderRelease(h.point(64, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("native page-only events still use the measured screen origin", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50, { local: false }));
  h.handlers.onPanResponderMove(h.point(64, 50, { local: false }), {});
  h.handlers.onPanResponderRelease(h.point(74, 50, { local: false }));
  assert.deepEqual([h.dancer().x, h.dancer().y], [70, 50]);
});

test("web scrolling uses current bounding rect and page fallback when client coordinates are absent", () => {
  const h = harness({ platform: "web" });
  h.geometry.y = 40;
  h.window.scrollY = 350;
  h.handlers.onPanResponderGrant(h.point(54, 50, { client: false }));
  h.handlers.onPanResponderRelease(h.point(64, 50, { client: false }));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("a responder stays stable and commits through current callbacks without overwriting another dancer edit", () => {
  const h = harness();
  const initial = h.handlers;
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(60, 50), {});
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [h.dancer(), { id: 2, name: "2", x: 10, y: 10 }] } });
  h.render();
  assert.equal(h.handlers, initial);
  assert.equal(h.creations, 1);
  initial.onPanResponderRelease(h.point(70, 50));
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  assert.equal(h.dancer().x, 70);
});

test("changing formation cancels an in-flight drag rather than editing the new formation", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(70, 50), {});
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [{ id: 1, name: "1", x: 20, y: 20 }] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.render();
  h.handlers.onPanResponderRelease(h.point(80, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [20, 20]);
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 50);
});

test("long-press deletion consumes release even when released on blank space", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.render();
  h.flushLongPress();
  assert.equal(h.alerts.length, 1);
  h.alerts[0][2].find((button) => button.style === "destructive").onPress();
  h.render();
  h.handlers.onPanResponderRelease(h.point(80, 80));
  assert.equal(h.state.choreography.formations[0].dancers.length, 0);
  assert.equal(h.actions.length, 1);
});

test("unmount clears a pending long press", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.unmount();
  h.flushLongPress();
  assert.equal(h.alerts.length, 0);
});

test("selection exposes half-unit nudges and an edge nudge does not add history", () => {
  const h = harness({ dancers: [{ id: 1, name: "1", x: 100, y: 50 }] });
  h.handlers.onPanResponderGrant(h.point(100, 50));
  h.handlers.onPanResponderRelease(h.point(100, 50));
  h.render();
  const nudge = (label) => {
    const button = h.nodes().find((node) => node.props.accessibilityLabel === label);
    assert.ok(button, `Missing precision control ${label}`);
    button.props.onPress();
    h.render();
  };
  nudge("向右微调 0.5");
  assert.equal(h.actions.length, 0);
  nudge("向左微调 0.5");
  nudge("向上微调 0.5");
  assert.deepEqual([h.dancer().x, h.dancer().y], [99.5, 49.5]);
  assert.equal(h.state.formationEditHistoryPast.length, 2);
});

for (const platform of ["ios", "web"]) {
  test(`${platform} selection-induced stage movement is not a pointer drag`, () => {
    const h = harness({ platform });
    const down = h.point(50, 50);
    h.handlers.onPanResponderGrant(down);
    h.render();
    h.geometry.x -= 7.5;
    // The finger/mouse has not moved; only its coordinates relative to the
    // newly positioned touch surface changed after the controls appeared.
    const up = { nativeEvent: { ...down.nativeEvent, locationX: down.nativeEvent.locationX + 7.5 } };
    h.handlers.onPanResponderRelease(up);
    assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
    assert.equal(h.actions.length, 0);
    assert.equal(h.state.formationEditHistoryPast.length, 0);
  });

  test(`${platform} drag uses grant dimensions and final page displacement despite layout changes`, () => {
    const h = harness({ platform });
    const down = h.point(54, 50);
    h.handlers.onPanResponderGrant(down);
    h.render();
    h.geometry.x -= 7.5;
    h.geometry.width = 180;
    const move = { nativeEvent: { ...down.nativeEvent,
      pageX: down.nativeEvent.pageX + 20,
      clientX: down.nativeEvent.clientX === undefined ? undefined : down.nativeEvent.clientX + 20,
      locationX: down.nativeEvent.locationX + 27.5,
    } };
    h.handlers.onPanResponderMove(move, { dx: 20, dy: 0 });
    h.render();
    assert.ok(Math.abs(h.marker().x - 60) < 1e-9);
    assert.equal(h.actions.length, 0);
    const up = { nativeEvent: { ...move.nativeEvent,
      pageX: down.nativeEvent.pageX + 40,
      clientX: down.nativeEvent.clientX === undefined ? undefined : down.nativeEvent.clientX + 40,
      locationX: down.nativeEvent.locationX + 47.5,
    } };
    h.handlers.onPanResponderRelease(up, { dx: 20, dy: 0 });
    assert.deepEqual([h.dancer().x, h.dancer().y], [70, 50]);
    assert.equal(h.state.formationEditHistoryPast.length, 1);
  });
}

/* ── Apple Pencil：指针事件（pointerType）只在平台边界替换，PanResponder、命中和提交都是真实现。 ── */

const stageLayer = (h) => h.nodes().find((node) => node.props.testID === "formation-stage-touch");
const POINTER_HANDLERS = { down: "onPointerDown", move: "onPointerMove", up: "onPointerUp", cancel: "onPointerCancel", leave: "onPointerLeave" };
function pointer(h, phase, x, y, { id = 1, type = "pen", buttons = 0 } = {}) {
  const { pageX, pageY, locationX, locationY } = h.point(x, y).nativeEvent;
  stageLayer(h).props[POINTER_HANDLERS[phase]]({ nativeEvent: {
    pointerId: id, pointerType: type, pageX, pageY, clientX: pageX, clientY: pageY, offsetX: locationX, offsetY: locationY, buttons,
  } });
  h.render();
}
/** 一次触摸事件：changed 是这次变化的触点 [x, y, id]，active 是此刻还在屏幕上的全部触点。 */
function touchEvent(h, changed, active) {
  const at = ([x, y, id]) => ({ ...h.point(x, y).nativeEvent, identifier: id, touches: undefined });
  return { nativeEvent: { ...at(changed), touches: active.map(at) } };
}
const texts = (h) => h.nodes().filter((node) => node.type === "Text").map((node) => [node.props.children].flat(Infinity).join(""));

test("Pencil hover rings the dancer the pen would pick and previews where a new dancer lands, without editing", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 50 }, { id: 2, name: "2", x: 20, y: 30 }] });
  pointer(h, "move", 51, 50);
  assert.ok(h.nodes().find((node) => node.props.testID === "formation-hover-ring"), "hovering near 1 号 rings it");
  assert.ok(texts(h).includes("1 号 · 在中线上 · 离前沿 5 格"), "and says who it is and where he stands, in squares of the grid");
  pointer(h, "move", 80, 80);
  assert.equal(h.nodes().find((node) => node.props.testID === "formation-hover-ring"), undefined, "nothing under the pen: no ring");
  press(h, "舞者");
  press(h, "点舞台加人");
  pointer(h, "move", 70, 60);
  const ghost = h.nodes().find((node) => node.props.testID === "formation-hover-ghost");
  assert.ok(ghost, "in add mode the next dancer follows the pen");
  const preview = h.nodes(ghost).find((node) => node.type === "DancerMarker").props.dancer;
  assert.deepEqual([preview.id, preview.x, preview.y], [3, 70, 60]);
  pointer(h, "leave", 70, 60);
  assert.equal(h.nodes().find((node) => node.props.testID === "formation-hover-ghost"), undefined, "the preview goes when the pen leaves");
  assert.equal(h.actions.length, 0, "hovering never edits the formation");
});

test("while the Pencil is in use a palm on the stage neither drags, adds nor zooms, and does not hold the touch", () => {
  const h = harness({ workspace: true });
  pointer(h, "move", 10, 10);
  h.handlers.onPanResponderGrant(touchEvent(h, [50, 50, 0], [[50, 50, 0]]));
  pointer(h, "down", 50, 50, { id: 5, type: "touch" });
  assert.equal(h.handlers.onPanResponderTerminationRequest(), true, "a recognised palm lets a button take the touch");
  h.handlers.onPanResponderMove(touchEvent(h, [70, 70, 0], [[70, 70, 0], [20, 80, 2]])); h.render();
  h.handlers.onPanResponderRelease(touchEvent(h, [70, 70, 0], [])); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  assert.equal(h.actions.length, 0);
  assert.ok(texts(h).includes("100%"), "two contacts while the pen is in use are not a pinch");
});

test("with the palm resting on the stage the Pencil still drags a dancer, and lifting the pen commits at once", () => {
  const h = harness({ workspace: true });
  pointer(h, "move", 10, 90);
  h.handlers.onPanResponderGrant(touchEvent(h, [90, 90, 0], [[90, 90, 0]]));
  pointer(h, "down", 90, 90, { id: 5, type: "touch" });
  pointer(h, "down", 50, 50);
  h.handlers.onPanResponderMove(touchEvent(h, [50, 50, 1], [[90, 90, 0], [50, 50, 1]])); h.render();
  pointer(h, "move", 60, 55, { buttons: 1 });
  h.handlers.onPanResponderMove(touchEvent(h, [60, 55, 1], [[90, 90, 0], [60, 55, 1]])); h.render();
  assert.equal(h.actions.length, 0, "dragging only previews");
  pointer(h, "up", 60, 55);
  h.handlers.onPanResponderEnd(touchEvent(h, [60, 55, 1], [[90, 90, 0]])); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 55], "the pen's drag lands where the pen lifted");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  h.handlers.onPanResponderMove(touchEvent(h, [95, 95, 0], [[95, 95, 0]])); h.render();
  h.handlers.onPanResponderRelease(touchEvent(h, [95, 95, 0], [])); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 55], "the palm leaving afterwards changes nothing");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("the Pencil picks dancers more precisely than a finger", () => {
  // 舞台 200×200：(50,50) 和 (58,50) 中间偏右 1 点处，手指（22）能选到，笔（12）只在真的点在附近时选。
  const finger = harness({ workspace: true });
  tap(finger, 59, 50);
  assert.equal(finger.nodes().find((node) => node.props.testID === "formation-selection-actions") !== undefined, true, "a finger 18 points away still grabs 1 号");
  const pen = harness({ workspace: true });
  pointer(pen, "move", 59, 50);
  pen.handlers.onPanResponderGrant(touchEvent(pen, [59, 50, 0], [[59, 50, 0]]));
  pointer(pen, "down", 59, 50);
  pen.handlers.onPanResponderRelease(touchEvent(pen, [59, 50, 0], [])); pen.render();
  assert.equal(pen.nodes().find((node) => node.props.testID === "formation-selection-actions"), undefined, "the pen 18 points away selects nothing");
  pointer(pen, "move", 52, 50);
  pen.handlers.onPanResponderGrant(touchEvent(pen, [52, 50, 0], [[52, 50, 0]]));
  pointer(pen, "down", 52, 50);
  pen.handlers.onPanResponderRelease(touchEvent(pen, [52, 50, 0], [])); pen.render();
  assert.ok(pen.nodes().find((node) => node.props.testID === "formation-selection-actions"), "4 points away it does");
});

test("Pencil double-tap toggles placing dancers; squeeze opens and closes the tools; neither moves anyone", () => {
  const h = harness({ workspace: true });
  assert.ok(h.pencil.handlers, "the workspace listens for Pencil gestures");
  h.pencil.handlers.onTap(); h.render();
  assert.ok(texts(h).includes("点舞台放下 2 号"));
  tap(h, 20, 20);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2, "while placing, a tap adds the next dancer");
  h.pencil.handlers.onTap(); h.render();
  assert.equal(texts(h).some((text) => text.startsWith("点舞台放下")), false, "double-tap again goes back to normal editing");
  tap(h, 80, 80);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2, "a blank tap no longer adds");
  h.pencil.handlers.onSqueeze(); h.render();
  assert.ok(h.nodes().find((node) => node.props.testID === "formation-tool-panel"));
  h.pencil.handlers.onSqueeze(); h.render();
  assert.equal(h.nodes().find((node) => node.props.testID === "formation-tool-panel"), undefined);
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  h.unmount();
  assert.equal(h.pencil.handlers, null, "leaving the editor stops listening");
});

// 2026-11-22：iPad 横屏编辑页重排。以前左栏只有视频（下面空一大块）、右栏舞台从更低的位置开始，左右对不齐。
// 现在左边一张从顶到底的卡片（这个队形的名字和时间 → 视频 → 全部队形列表），右边整栏是舞台。
const withVideo = { videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 }, videoStatus: "loaded" };
const threeFormations = (video = withVideo) => ({ ...video, choreography: { title: "Piece", formations: [
  { formationId: "f1", name: "Manual", videoTime: 0, dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isManuallyEdited: true, isAIGenerated: false },
  { formationId: "f2", name: "队形 2 · 一排", videoTime: 12.5, dancers: [{ id: 1, name: "1", x: 30, y: 50 }], isManuallyEdited: false, isAIGenerated: true, needsReview: true },
  { formationId: "f3", name: "队形 3 · 一列", videoTime: 30, dancers: [{ id: 1, name: "1", x: 70, y: 50 }], isManuallyEdited: false, isAIGenerated: true },
] } });
const order = (h, within, ...predicates) => { const all = h.nodes(within); return predicates.map((predicate) => all.findIndex(predicate)); };

test("iPad landscape: one full-height card on the left (this formation, video, every formation) beside the stage; nothing left empty under the video", () => {
  for (const windowSize of [{ width: 1194, height: 834 }, { width: 1180, height: 820 }, { width: 1366, height: 1024 }, { width: 951, height: 669 }]) {
    const label = `${windowSize.width}x${windowSize.height}`;
    const h = harness({ screen: true, windowSize, project: threeFormations() });
    const split = h.nodes().find((node) => node.props.testID === "formation-editor-split");
    assert.ok(split, `${label}: two columns`);
    assert.equal(split.props.style.flexDirection, "row");
    const [panel, editorPane] = [split.props.children].flat().filter((child) => child && typeof child === "object");
    assert.equal(panel.props.testID, "formation-side-panel");
    assert.equal(h.nodes(editorPane).some((node) => node.type === "FormationEditor"), true, `${label}: the stage column holds the editor`);
    const panelStyle = Object.assign({}, ...[panel.props.style].flat());
    assert.ok(panelStyle.width >= 340 && panelStyle.width <= 440, `${label}: card width ${panelStyle.width}`);
    assert.ok(windowSize.width - panelStyle.width - 80 >= 360, `${label}: the stage column keeps most of the width`);

    // 卡片里从上到下：队形名 → 时间 → 视频 → 全部队形；列表撑满剩下的高度（flex: 1），视频下面不留空。
    const places = order(h, panel,
      (node) => node.props.accessibilityLabel === "修改队形名称",
      (node) => node.props.accessibilityLabel === "队形开始时间（分:秒）",
      (node) => node.type === "VideoPanel",
      (node) => node.props.testID === "formation-side-list");
    assert.ok(places.every((index) => index >= 0) && places.every((index, i) => i === 0 || index > places[i - 1]), `${label}: order ${places}`);
    const list = h.nodes(panel).find((node) => node.props.testID === "formation-side-list");
    assert.equal(list.props.style.flex, 1, "the list takes whatever height is left");
    const rows = h.nodes(list).filter((node) => node.props.accessibilityLabel?.startsWith("切换到队形"));
    assert.deepEqual(rows.map((row) => [row.props.accessibilityLabel, row.props.accessibilityState.selected]),
      [["切换到队形 1：Manual", true], ["切换到队形 2：队形 2 · 一排", false], ["切换到队形 3：队形 3 · 一列", false]]);
    assert.ok(rows.every((row) => Object.assign({}, ...[row.props.style].flat().filter(Boolean)).height >= 44), "rows are comfortable touch targets");
    assert.match(JSON.stringify(h.nodes(list).filter((node) => node.type === "Text").map((node) => node.props.children)), /"0:12–0:27"/, "each row shows the span it covers, from–to");
    // 队形列表只在左栏出现一次：舞台下面不再重复一条横向队形条。
    assert.equal(h.nodes().find((node) => node.type === "FormationEditor").props.formationStrip, null);
    assert.equal(h.nodes().filter((node) => node.props.accessibilityLabel === "切换到队形 2：队形 2 · 一排").length, 1);

    // 视频铺满卡片宽度；竖拍的视频按卡片高度封顶，不会把列表挤没。
    panel.props.onLayout({ nativeEvent: { layout: { width: 400, height: 700 } } });
    h.render();
    assert.equal(h.nodes().find((node) => node.type === "VideoPanel").props.fillHeight, 225, `${label}: 400 / 16:9`);

    // 点列表里的一行：换到那个队形（路由 + 选中一起变）。
    rows[2].props.onPress(); h.render();
    assert.equal(h.state.selectedFormationId, "f3");
    assert.equal(h.routes.at(-1).params.formationId, "f3");
  }

  const tall = harness({ screen: true, windowSize: { width: 1194, height: 834 }, project: threeFormations({ videoInfo: { uri: "file:///tall.mov", duration: 40, width: 720, height: 1280 }, videoStatus: "loaded" }) });
  tall.nodes().find((node) => node.props.testID === "formation-side-panel").props.onLayout({ nativeEvent: { layout: { width: 400, height: 700 } } });
  tall.render();
  assert.equal(tall.nodes().find((node) => node.type === "VideoPanel").props.fillHeight, 294, "a portrait video is capped at 42% of the card height");

  // 没有视频（或收起了视频参考）：卡片还在，名字、时间、列表照常，舞台栏宽度不跳。
  const noVideo = harness({ screen: true, windowSize: { width: 1194, height: 834 }, project: threeFormations({}) });
  const bare = noVideo.nodes().find((node) => node.props.testID === "formation-side-panel");
  assert.ok(bare);
  assert.equal(noVideo.nodes(bare).some((node) => node.type === "VideoPanel"), false);
  assert.ok(noVideo.nodes(bare).some((node) => node.props.testID === "formation-side-list"));
});

test("upright iPad and phones keep the stacked editor: name and time, then the video strip, then the stage with its formation pills", () => {
  const portrait = harness({ screen: true, windowSize: { width: 820, height: 1180 }, project: threeFormations() });
  assert.equal(portrait.nodes().find((node) => node.props.testID === "formation-editor-split"), undefined);
  assert.equal(portrait.nodes().find((node) => node.props.testID === "formation-side-list"), undefined);
  assert.equal(portrait.nodes().find((node) => node.type === "VideoPanel").props.fillHeight, 260, "portrait iPad: about a fifth of the screen, not a 96-point strip");

  for (const windowSize of [{ width: 390, height: 844 }, { width: 440, height: 956 }, { width: 466, height: 678 }]) {
    const phone = harness({ screen: true, windowSize, project: threeFormations() });
    assert.equal(phone.nodes().find((node) => node.props.testID === "formation-editor-split"), undefined);
    assert.equal(phone.nodes().find((node) => node.props.testID === "formation-side-panel"), undefined);
    // 2026-11-22：手机上的视频不再是固定 96 点的小条（见下面「放大视频」的测试）；小屏仍不低于 96。
    assert.ok(phone.nodes().find((node) => node.type === "VideoPanel").props.fillHeight >= 96);
    const places = order(phone, undefined,
      (node) => node.props.accessibilityLabel === "修改队形名称",
      // 2026-12-23：手机上时间是名字行里的一个小按钮，点开才是输入框（省下一整行给舞台）。
      (node) => node.props.accessibilityLabel === "修改队形时间",
      (node) => node.type === "VideoPanel",
      (node) => node.type === "FormationEditor");
    assert.ok(places.every((index, i) => index >= 0 && (i === 0 || index > places[i - 1])), `${windowSize.width}: order ${places}`);
    assert.equal(phone.nodes().some((node) => node.props.accessibilityLabel === "队形开始时间（分:秒）"), false, "the time field is not open until asked for");
    const strip = phone.nodes().find((node) => node.type === "FormationEditor").props.formationStrip;
    assert.equal(phone.nodes(strip).filter((node) => node.props.accessibilityLabel?.startsWith("切换到队形")).length, 3, "the pills stay under the stage");
  }
});

// React 只在节点留在树里同一位置时才保留组件（以及里面的视频播放器、缩放和选中）；换位置就会拆掉重建。
function placeOf(node, predicate, trail = "") {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const found = placeOf(node[i], predicate, `${trail}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  const here = `${trail}/${String(node.type)}`;
  return predicate(node) ? here : placeOf(node.props?.children, predicate, here);
}

test("横屏编辑只按安全区内的空间排，竖栏在左右两侧不对称时仍和舞台采用同一排法", () => {
  const layout = windowSize => {
    const h = harness({ screen: true, windowSize, project: threeFormations() });
    const bar = harness({ workspace: true, windowSize }).nodes().find(n => n.props.testID === "formation-main-toolbar");
    return [h.nodes().some(n => n.props.testID === "formation-editor-split"), bar.props.horizontal === false];
  };
  const size = { width: 810, height: 690 };
  assert.deepEqual(layout(size), [true, true]);
  for (const [left, right] of [[64, 6], [6, 64]]) {
    assert.deepEqual(layout({ ...size, insets: { left, right } }), [false, false]);
  }
  assert.deepEqual(layout({ width: 950, height: 710, insets: { left: 74, right: 15 } }), [true, true], "不能两边都扣较宽的一侧");
  assert.deepEqual(layout({ width: 678, height: 390, insets: { left: 36, right: 8, bottom: 24 } }), [true, true]);
  const short = harness({ screen: true, windowSize: { width: 720, height: 640, insets: { top: 16, bottom: 28 } }, project: threeFormations() });
  const panel = short.nodes().find(n => n.props.testID === "formation-side-panel");
  assert.ok(panel);
  assert.equal(short.nodes(panel).filter(n => n.props.accessibilityLabel?.startsWith("切换到队形")).length, 3);
  assert.equal(short.nodes().find(n => n.type === "FormationEditor").props.formationStrip, null);
});

test("turning the iPad or opening / closing an iPhone Duo keeps the same video player and editor instead of rebuilding them", () => {
  const sizes = [[390, 844], [466, 678], [678, 360], [669, 951], [951, 669], [1180, 820], [820, 1180], [1194, 834], [1366, 1024]];
  const places = sizes.map(([width, height]) => {
    const tree = harness({ screen: true, windowSize: { width, height }, project: withVideo }).render();
    return ["VideoPanel", "FormationEditor"].map((type) => placeOf(tree, (node) => node.type === type));
  });
  assert.ok(places[0].every(Boolean), `${places[0]}`);
  places.forEach((place, index) => assert.deepEqual(place, places[0], `${sizes[index]}: same place in the tree as on a phone`));
});

test("short, wide windows (landscape iPad, open iPhone Duo held sideways) move the tools to a side rail; the stage is not rebuilt", () => {
  const bar = (h) => h.nodes().find((node) => node.props.testID === "formation-main-toolbar");
  const dock = (h) => h.nodes().find((node) => node.props.testID === "formation-tool-dock");
  const stagePlace = (h) => placeOf(h.render(), (node) => node.props?.testID === "formation-workspace-viewport");
  const phone = harness({ workspace: true });
  assert.notEqual(bar(phone).props.horizontal, false, "phones keep the bottom tool bar");
  assert.ok(phone.nodes(dock(phone)).includes(bar(phone)));
  for (const windowSize of [{ width: 951, height: 669 }, { width: 1180, height: 820 }]) {
    const wide = harness({ workspace: true, windowSize });
    assert.equal(bar(wide).props.horizontal, false, `${windowSize.width}x${windowSize.height}: a vertical rail`);
    assert.equal(wide.nodes(dock(wide)).includes(bar(wide)), false, "beside the stage, not under it");
    assert.equal(stagePlace(wide), stagePlace(phone), "the stage keeps its place in the tree, so zoom and selection survive a turn");
    bar(wide).props.children.find((tool) => tool.props.accessibilityLabel === "舞者").props.onPress();
    wide.render();
    assert.ok(wide.nodes(dock(wide)).some((node) => node.props.testID === "formation-tool-panel"), "the tool panel still opens above the formation strip");
  }
  assert.notEqual(bar(harness({ workspace: true, windowSize: { width: 820, height: 1180 } })).props.horizontal, false, "an upright iPad keeps the bottom bar");
});

// ---- 2026-11-22：真机（iPhone、iPad，Expo SDK 58 开发版）上编辑页一个舞者都拖不动 ----
// 根因：screenToViewBox 用「ref 上有没有 getBoundingClientRect」判断是不是网页。RN 0.82 起原生视图的 ref 也有这个方法，
// 原生触摸事件没有 clientX、全局 window 没有 scrollX，网页分支算出 NaN，每一下触摸都被当成落在舞台外面。
// 双指缩放不经过这个换算，所以真机上缩放正常、单指拖动全坏。
const DEVICES = [
  ["iPhone 390x844", { width: 390, height: 844 }],
  ["iPhone Pro Max 440x956", { width: 440, height: 956 }],
  ["iPhone Duo closed 466x678", { width: 466, height: 678 }],
  ["iPhone Duo open 951x669", { width: 951, height: 669 }],
  ["iPad portrait 834x1194", { width: 834, height: 1194 }],
  ["iPad landscape 1194x834", { width: 1194, height: 834 }],
  ["iPad 13 landscape 1366x1024", { width: 1366, height: 1024 }],
];
const ROW = [1, 2, 3, 4, 5].map((id) => ({ id, name: String(id), x: 20 + (id - 1) * 15, y: 30, depthUncertain: true }));

for (const [name, windowSize] of DEVICES) {
  test(`${name}: a finger drags a dancer in the editor, the others stay, and one undo puts them back`, () => {
    const h = harness({ workspace: true, windowSize, dancers: ROW });
    // 前提：这里模拟的是 RN 0.88 的原生环境，不是旧版 RN，也不是网页。
    assert.equal(typeof h.stage.getBoundingClientRect, "function");
    assert.equal(h.window.scrollX, undefined);
    const start = h.point(50, 30);
    assert.equal(start.nativeEvent.clientX, undefined);

    h.handlers.onPanResponderGrant(start); h.render();
    assert.deepEqual(h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).map((n) => n.props.dancer.id), [3], "touching a dancer selects them");
    h.handlers.onPanResponderMove(h.point(58, 44), {}); h.render();
    const preview = h.nodes().filter((n) => n.type === "DancerMarker").map((n) => [n.props.dancer.id, n.props.dancer.x, n.props.dancer.y]);
    assert.deepEqual(preview.find(([id]) => id === 3), [3, 58, 44], "the dancer follows the finger");
    assert.equal(h.actions.length, 0, "nothing is committed while the finger is down");
    h.handlers.onPanResponderRelease(h.point(62, 70)); h.render();

    const placed = h.state.choreography.formations[0].dancers.map((d) => [d.id, d.x, d.y]);
    assert.deepEqual(placed, [[1, 20, 30], [2, 35, 30], [3, 62, 70], [4, 65, 30], [5, 80, 30]]);
    assert.equal(h.state.formationEditHistoryPast.length, 1, "one drag is one undo step");
    press(h, "撤销");
    assert.deepEqual(h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y]), ROW.map((d) => [d.x, d.y]));
  });
}

test("after pinching in (the stage element grows and moves), a finger still drags a dancer by the distance the finger travelled", () => {
  const h = harness({ workspace: true, dancers: ROW });
  // 真机截图里是 179% / 209%：缩放后舞台节点变大、被平移，量到的位置跟着变。
  Object.assign(h.geometry, { x: -80, y: 120, width: 358, height: 358 });
  h.nodes().find((n) => n.props.testID === "formation-stage-touch").props.onLayout({ nativeEvent: { layout: h.geometry } });
  h.handlers.onPanResponderGrant(h.point(50, 30)); h.render();
  h.handlers.onPanResponderRelease(h.point(40, 50)); h.render();
  const moved = h.state.choreography.formations[0].dancers.find((d) => d.id === 3);
  assert.deepEqual([moved.x, moved.y], [40, 50]);
});

// ---- 2026-11-22：手机编辑页上面的视频太小，看不清真实队形 ----
const video = (h) => h.nodes().find((n) => n.type === "VideoPanel");
const has = (h, label) => h.nodes().some((n) => n.props.accessibilityLabel === label);
const trailing = (h, label) => h.nodes(video(h).props.compactTrailing).find((n) => n.props.accessibilityLabel === label);

for (const [name, windowSize, standard, large] of [
  // 2026-12-23：名字和时间并成一行、提示挪到舞台上方、工具栏矮了 16 点，省下的 88 点四成给视频、六成给舞台。
  ["iPhone Pro Max 440x956", { width: 440, height: 956 }, 189, 239],
  ["iPhone 390x844", { width: 390, height: 844 }, 144, 194],
  ["small phone 375x667", { width: 375, height: 667 }, 96, 146],
]) {
  test(`${name}: the reference video starts taller, and 放大 gives it the name row without shrinking the stage`, () => {
    const h = harness({ screen: true, windowSize, project: threeFormations() });
    assert.equal(video(h).props.fillHeight, standard);
    assert.ok(has(h, "修改队形名称") && has(h, "修改队形时间"));
    const editorPlace = placeOf(h.render(), (n) => n.type === "FormationEditor");
    const videoPlace = placeOf(h.render(), (n) => n.type === "VideoPanel");

    trailing(h, "放大视频").props.onPress(); h.render();
    assert.equal(video(h).props.fillHeight, large);
    assert.ok(large - standard <= 50, "the video only takes the height the hidden row gave up, so the stage keeps its size");
    assert.equal(has(h, "修改队形名称") || has(h, "修改队形时间") || has(h, "添加队形"), false, "the name and time row folds away");
    assert.ok(has(h, "返回") && has(h, "收起视频参考"), "the header stays");
    assert.equal(placeOf(h.render(), (n) => n.type === "FormationEditor"), editorPlace, "the editor is not rebuilt (zoom and selection survive)");
    assert.equal(placeOf(h.render(), (n) => n.type === "VideoPanel"), videoPlace, "nor is the video player");

    trailing(h, "缩小视频").props.onPress(); h.render();
    assert.equal(video(h).props.fillHeight, standard);
    assert.ok(has(h, "修改队形名称") && has(h, "修改队形时间"));
  });
}

test("the enlarged video stays enlarged when switching formations, and tablets do not get the phone toggle", () => {
  const h = harness({ screen: true, windowSize: { width: 440, height: 956 }, project: threeFormations() });
  trailing(h, "放大视频").props.onPress(); h.render();
  press(h, "切换到队形 2：队形 2 · 一排");
  assert.equal(h.state.selectedFormationId, "f2");
  assert.equal(video(h).props.fillHeight, 239, "still enlarged after switching formation");

  for (const windowSize of [{ width: 834, height: 1194 }, { width: 1194, height: 834 }]) {
    const tablet = harness({ screen: true, windowSize, project: threeFormations() });
    assert.equal(video(tablet).props.compactTrailing, null, `${windowSize.width}x${windowSize.height}: no enlarge toggle`);
    assert.ok(has(tablet, "修改队形名称"));
  }
});

test("zoom-to-dancers is offered only when the project has recognition frames, is on by default, and can be switched off", () => {
  const frames = [{ timestamp: 0, imageSize: { width: 1280, height: 720 }, persons: [{ trackingState: "tracked", bbox: { x1: 500, y1: 260, x2: 780, y2: 430 } }] }];
  const analysed = harness({ screen: true, windowSize: { width: 440, height: 956 }, project: { ...threeFormations(), autoAnalysis: { applicationStatus: "applied", sampleFps: 10, frames, formations: [] } } });
  const focus = video(analysed).props.dancerFocus;
  assert.equal(focus.frames, frames);
  assert.equal(focus.sampleFps, 10);
  assert.equal(focus.enabled, true);
  focus.onToggle(); analysed.render();
  assert.equal(video(analysed).props.dancerFocus.enabled, false);
  video(analysed).props.dancerFocus.onToggle(); analysed.render();
  assert.equal(video(analysed).props.dancerFocus.enabled, true);

  const manual = harness({ screen: true, windowSize: { width: 440, height: 956 }, project: threeFormations() });
  assert.equal(video(manual).props.dancerFocus, undefined, "a hand-made project has nothing to aim at");
  // iPad 横屏左栏里的视频同样可以对准舞者。
  const pad = harness({ screen: true, windowSize: { width: 1194, height: 834 }, project: { ...threeFormations(), autoAnalysis: { applicationStatus: "applied", sampleFps: 10, frames, formations: [] } } });
  assert.equal(video(pad).props.dancerFocus.enabled, true);
});

// 设计稿 M-05 / R-21：放大后单指拖空白处 = 平移视口；选中的人不丢，也不添加舞者。没拖动就松手才清空选中。
test("on a zoomed stage a one-finger drag on empty space pans and keeps the selection", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 50 }, { id: 2, name: "2", x: 80, y: 80 }] });
  tap(h, 50, 50);
  const selected = () => h.nodes().some(n => n.props.accessibilityLabel === "编辑名称");
  assert.ok(selected(), "dancer 1 is selected");
  press(h, "放大舞台"); press(h, "放大舞台");
  const before = h.state.choreography.formations[0].dancers.length;
  h.handlers.onPanResponderGrant(h.point(15, 15)); h.render();
  h.handlers.onPanResponderMove(h.point(35, 30), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(35, 30)); h.render();
  assert.ok(selected(), "panning keeps the selection");
  assert.equal(h.state.choreography.formations[0].dancers.length, before, "no dancer was added");
  tap(h, 15, 15);
  assert.equal(selected(), false, "a plain tap on empty space still clears the selection");
});

// 审查 C-08：平移上限按 1× 舞台算，放大后舞台边缘最多拖到视口中线，不会连触摸层一起拖出屏幕。
test("panning a zoomed stage stops with the stage edge at the middle of the view", () => {
  const h = harness({ workspace: true });
  press(h, "放大舞台"); press(h, "放大舞台"); press(h, "放大舞台"); press(h, "放大舞台");
  h.handlers.onPanResponderGrant(h.point(10, 10)); h.render();
  h.handlers.onPanResponderMove(h.point(900, 900), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(900, 900)); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style;
  const [{ translateX }, { translateY }] = frame.transform;
  assert.ok(translateX > 0, "it did pan");
  assert.ok(translateX <= frame.width / 2 + 0.5, `x pan ${translateX} stays within half the zoomed stage ${frame.width / 2}`);
  assert.ok(translateY <= frame.height / 2 + 0.5, `y pan ${translateY} stays within half the zoomed stage ${frame.height / 2}`);
});

// 审查 D-02：双指边放大边拖，平移上限按手势开始时的 1× 舞台算，舞台边缘最多到视口中线。
test("pinching while dragging keeps the stage edge within the middle of the view", () => {
  const h = harness({ workspace: true });
  const two = (ax, ay, bx, by) => ({ nativeEvent: { pageX: ax, pageY: ay, locationX: ax - h.geometry.x, locationY: ay - h.geometry.y,
    touches: [{ pageX: ax, pageY: ay, locationX: ax - h.geometry.x, locationY: ay - h.geometry.y }, { pageX: bx, pageY: by }] } });
  const cx = h.geometry.x + h.geometry.width / 2;
  const cy = h.geometry.y + h.geometry.height / 2;
  h.handlers.onPanResponderGrant(two(cx - 20, cy, cx + 20, cy)); h.render();
  // 间距放大到 3 倍，同时整体往右下拖很远。
  for (let i = 1; i <= 10; i += 1) {
    const spread = 20 + i * 4;
    const shift = i * 400;
    h.handlers.onPanResponderMove(two(cx - spread + shift, cy + shift, cx + spread + shift, cy + shift), {}); h.render();
  }
  h.handlers.onPanResponderRelease(two(cx + 4000, cy + 4000, cx + 4000, cy + 4000)); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style;
  const [{ translateX }, { translateY }] = frame.transform;
  assert.ok(translateX > 0, "it did pan");
  assert.ok(translateX <= frame.width / 2 + 0.5, `x pan ${translateX} stays within half the zoomed stage ${frame.width / 2}`);
  assert.ok(translateY <= frame.height / 2 + 0.5, `y pan ${translateY} stays within half the zoomed stage ${frame.height / 2}`);
});

// 标准队形（2026-11-30，设计稿第四节）：整队整理不用选人；恢复原始站位；原始站位底图和上一队形二选一。
test("Tidy up snaps the whole formation without a selection; Detected restores the recognised positions", () => {
  const notices = [];
  const raw = [{ id: 1, name: "1", x: 22, y: 63 }, { id: 2, name: "2", x: 49, y: 60 }, { id: 3, name: "3", x: 76, y: 64 }];
  const h = harness({ workspace: true, dancers: raw.map((d) => ({ ...d })), rawDancers: raw, onNotice: (text, undoable) => notices.push([text, undoable]) });
  press(h, "队形");
  assert.equal(h.nodes().find((n) => n.props.accessibilityLabel === "把整个队形整理成标准队形").props.disabled, false, "no selection needed");
  press(h, "把整个队形整理成标准队形");
  const tidied = h.state.choreography.formations[0].dancers;
  assert.deepEqual(tidied.map((d) => d.y), [50, 50, 50], "a row: everyone on the same line");
  assert.deepEqual([...tidied].sort((a, b) => a.x - b.x).map((d) => d.id), [1, 2, 3], "left-to-right order kept");
  assert.match(notices.at(-1)[0], /^已整理成「一排」，可撤销。$/);
  assert.equal(notices.at(-1)[1], true);
  press(h, "恢复成识别到的原始站位");
  assert.deepEqual(h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y]), raw.map((d) => [d.x, d.y]));
  assert.deepEqual(notices.at(-1), ["已恢复为原始站位，可撤销。", true]);
  press(h, "恢复成识别到的原始站位");
  assert.deepEqual(notices.at(-1), ["当前已是原始站位。", false]);
});

test("Tidy up leaves a scatter alone and says so; no Detected button without detected positions", () => {
  const notices = [];
  const scatter = [{ id: 1, name: "1", x: 12, y: 20 }, { id: 2, name: "2", x: 30, y: 85 }, { id: 3, name: "3", x: 47, y: 41 }, { id: 4, name: "4", x: 88, y: 70 }, { id: 5, name: "5", x: 71, y: 12 }, { id: 6, name: "6", x: 60, y: 95 }];
  const h = harness({ workspace: true, dancers: scatter, onNotice: (text, undoable) => notices.push([text, undoable]) });
  press(h, "队形");
  assert.equal(h.nodes().some((n) => n.props.accessibilityLabel === "恢复成识别到的原始站位"), false);
  press(h, "把整个队形整理成标准队形");
  assert.deepEqual(notices.at(-1), ["站位不太像常见队形，没有整理。可以试试「换一种摆法」。", false]);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y]), scatter.map((d) => [d.x, d.y]));
});

test("the detected-positions underlay and the previous-formation underlay are one or the other", () => {
  const h = harness({ workspace: true });
  const raw = [{ id: 1, name: "1", x: 22, y: 63 }];
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [{ id: 1, name: "1", x: 70, y: 70 }], rawDancers: raw } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  const layers = () => ["formation-raw-ghost-layer", "formation-ghost-layer"].filter((id) => h.nodes().some((n) => n.props.testID === id));
  const pick = (label) => { if (!h.nodes().some((n) => n.props.accessibilityLabel === label)) press(h, "幽灵舞者"); press(h, label); };
  pick("显示原始站位");
  assert.deepEqual(layers(), ["formation-raw-ghost-layer"]);
  pick("显示上一队形");
  assert.deepEqual(layers(), ["formation-ghost-layer"], "turning one on turns the other off");
  pick("显示原始站位");
  assert.deepEqual(layers(), ["formation-raw-ghost-layer"]);
});

// ---- 2026-12-23：照着视频把草稿改对，是眼下最常走的一条路。下面几条都是这条路上会让人改错或白点的地方。 ----
const SIX = [[1, 30, 30], [2, 30, 50], [3, 30, 70], [4, 70, 70], [5, 70, 50], [6, 70, 30]].map(([id, x, y]) => ({ id, name: String(id), x, y }));
const selectedDots = (h) => h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).map((n) => n.props.dancer.id).sort();
const dragOn = (h, fromX, fromY, toX, toY) => {
  h.handlers.onPanResponderGrant(h.point(fromX, fromY));
  h.handlers.onPanResponderMove(h.point(toX, toY), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(toX, toY)); h.render();
};

test("a dancer who was only dragged does not join the next selection; tapped dancers still add up", () => {
  const h = harness({ workspace: true, dancers: SIX });
  dragOn(h, 30, 70, 35, 75);
  assert.deepEqual(selectedDots(h), [3], "the dragged dancer is ringed, so it is clear who moved");
  tap(h, 30, 50);
  assert.deepEqual(selectedDots(h), [2], "tapping someone else swaps the ring over instead of piling up");
  tap(h, 70, 50);
  assert.deepEqual(selectedDots(h), [2, 5], "from here on taps add up as before");
  assert.ok(h.nodes().some((n) => n.props.accessibilityLabel === "交换这两人的位置"), "which is what swapping two people needs");

  const again = harness({ workspace: true, dancers: SIX });
  dragOn(again, 30, 70, 35, 75);
  tap(again, 35, 75);
  assert.deepEqual(selectedDots(again), [], "tapping the dragged dancer himself takes the ring off, like any selected dancer");
  tap(again, 30, 50); tap(again, 35, 75);
  assert.deepEqual(selectedDots(again), [2, 3], "and he can still be picked together with someone else");
});

test("with exactly two dancers selected, swapping is one tap above the stage and says who was swapped", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: SIX, onNotice: (text, undoable) => notices.push([text, undoable]) });
  const swap = () => h.nodes().find((n) => n.props.accessibilityLabel === "交换这两人的位置");
  tap(h, 30, 50);
  assert.equal(swap(), undefined, "one dancer: nothing to swap with");
  tap(h, 70, 50);
  assert.equal(h.nodes().some((n) => n.props.testID === "formation-tool-panel"), false, "no panel has to be opened first");
  press(h, "交换这两人的位置");
  const at = (id) => { const d = h.state.choreography.formations[0].dancers.find((x) => x.id === id); return [d.x, d.y]; };
  assert.deepEqual([at(2), at(5)], [[70, 50], [30, 50]]);
  assert.deepEqual(notices.at(-1), ["2 号和 5 号已交换位置，可撤销。", true]);
  tap(h, 70, 30);
  assert.equal(swap(), undefined, "three dancers: the button goes away rather than sitting there greyed out");
});

test("an open tool panel stays open while dancers are tapped, and the position panel keeps the four directions in place", () => {
  const h = harness({ workspace: true, dancers: SIX });
  const panel = () => h.nodes().find((n) => n.props.testID === "formation-tool-panel");
  const buttons = () => h.nodes(panel()).filter((n) => n.props.accessibilityRole === "button").map((n) => n.props.accessibilityLabel);
  press(h, "位置");
  assert.deepEqual(buttons(), ["关闭工具面板"], "nobody selected: one sentence, not a wall of greyed-out buttons");
  tap(h, 30, 50);
  assert.ok(panel(), "tapping a dancer no longer closes the panel that was opened to work on him");
  const directions = ["往左半格", "往右半格", "往后半格", "往前半格"];
  assert.deepEqual(buttons().slice(1), directions);
  tap(h, 70, 50);
  // 盲审第十轮 1.15：四个方向一直在同一个位置、一页看全。交换位置不用翻：选两个人时舞台上方那一行就有。
  assert.deepEqual(buttons().slice(1), [...directions, "交换位置（仅此队形）", "从此起对调编号"], "two selected: the directions stay put, swapping follows");
  assert.ok(h.nodes().some((n) => n.props.testID === "formation-selection-swap"), "and swapping is one tap above the stage");
  tap(h, 5, 95);
  assert.equal(panel(), undefined, "tapping empty stage still puts everything away");
});

test("dots grow to a 12pt radius on a phone stage, less when two dancers stand close, never under 9pt", () => {
  const scaleOf = (dancers) => {
    const h = harness({ workspace: true, dancers });
    h.nodes().find((n) => n.props.testID === "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 270 } } });
    h.render();
    return h.nodes().find((n) => n.type === "DancerMarker").props.scale * 262 * 0.023;
  };
  assert.ok(Math.abs(scaleOf(SIX) - 12) < 0.01, `spread out: ${scaleOf(SIX)}`);
  const close = scaleOf([{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 49, y: 50 }]);
  assert.ok(close < 12 && close > 9, `9 units apart: the two dots do not cover each other's numbers (${close})`);
  assert.ok(Math.abs(scaleOf([{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 42, y: 50 }]) - 9) < 0.01, "on top of each other: still big enough to hit");
});

// 第五批（盲审第四轮 1.15 / 3.13 / 4.12 / 3.15 / 3.4 / 2.16）：工具面板在手机上右边被切掉、横屏「队形」面板把按钮挤出去、
// 两个翻转图标分不开、橙色虚线圈没有说明、空舞台上两句引导说的不是一回事。
const toolPanel = (h) => h.nodes().find((n) => n.props.testID === "formation-tool-panel");
const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

test("a tool panel wider than the screen shows an arrow at its right edge until it has been scrolled to the end", () => {
  const h = harness({ workspace: true, dancers: SIX });
  const scroller = () => h.nodes(toolPanel(h)).find((n) => n.type === "ScrollView");
  const more = () => h.nodes().some((n) => n.props.testID === "formation-tool-panel-more");
  press(h, "队形");
  const style = flat(toolPanel(h).props.style);
  assert.deepEqual([style.left, style.right], [0, 0], "the panel covers the whole row: the formation strip behind it does not peek out at the sides");
  assert.equal(more(), false, "nothing measured yet: no arrow");
  scroller().props.onLayout({ nativeEvent: { layout: { width: 377 } } }); h.render();
  scroller().props.onContentSizeChange(640, 60); h.render();
  assert.equal(more(), true, "263 points of buttons are off to the right");
  scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 120 } } }); h.render();
  assert.equal(more(), true, "half way: still more");
  scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 260 } } }); h.render();
  assert.equal(more(), false, "at the end the arrow goes away");
  press(h, "翻转");
  assert.equal(more(), false, "the next panel starts from its own measurements, not the last panel's");
  scroller().props.onContentSizeChange(300, 60); h.render();
  assert.equal(more(), false, "a panel that fits has no arrow");
  scroller().props.onContentSizeChange(500, 60); h.render();
  assert.equal(more(), true, "and a new panel starts from the left, whatever the last one was scrolled to");
});

// 盲审第七轮 3.7：箭头只是画上去的，点它点到的是压在下面的「向上微调」，人一次往后挪一点，面板不动。
test("the arrow at the edge of a tool panel turns the page itself, instead of letting the tap through to the button under it", () => {
  const h = harness({ workspace: true, dancers: SIX });
  const scroller = () => h.nodes(toolPanel(h)).find((n) => n.type === "ScrollView");
  press(h, "位置");
  scroller().props.onLayout({ nativeEvent: { layout: { width: 377 } } }); h.render();
  scroller().props.onContentSizeChange(480, 60); h.render();
  const moves = [];
  h.stage.scrollTo = (target) => moves.push(target);
  const arrow = h.nodes().find((n) => n.props.testID === "formation-tool-panel-more");
  assert.equal(arrow.type, "Pressable");
  assert.notEqual(arrow.props.pointerEvents, "none");
  assert.ok(flat(arrow.props.style).width >= 44);
  arrow.props.onPress();
  assert.deepEqual(moves, [{ x: 103, animated: true }], "to the end of the panel, not past it");
});

// 第七轮复查 a：「×」跟着滚走，原来的地方变成「恢复原始站位」，照习惯去点关闭就把队形改了。
test("the close button of a tool panel stays where it is when the tools are turned, and there is a way back", () => {
  const h = harness({ workspace: true, dancers: SIX });
  press(h, "队形");
  const scroller = () => h.nodes(toolPanel(h)).find((n) => n.type === "ScrollView");
  const labelled = (text) => (n) => n.props.accessibilityLabel === text;
  assert.equal(h.nodes(scroller()).some(labelled("关闭工具面板")), false, "not among the tools that scroll");
  assert.ok(h.nodes(toolPanel(h)).some(labelled("关闭工具面板")));
  const back = () => h.nodes().find((n) => n.props.testID === "formation-tool-panel-back");
  scroller().props.onLayout({ nativeEvent: { layout: { width: 340 } } }); h.render();
  scroller().props.onContentSizeChange(640, 60); h.render();
  assert.equal(back(), undefined, "at the start there is nothing before");
  scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 300 } } }); h.render();
  const moves = [];
  h.stage.scrollTo = (target) => moves.push(target);
  assert.ok(flat(back().props.style).width >= 44);
  back().props.onPress();
  assert.deepEqual(moves.map((move) => Math.round(move.x)), [62]);
  press(h, "关闭工具面板");
  assert.equal(toolPanel(h), undefined);
});

test("row / column / circle come before the sentence about them, so they are on screen even when they cannot be tapped yet", () => {
  const h = harness({ workspace: true, dancers: SIX });
  press(h, "队形");
  const inside = () => h.nodes(toolPanel(h));
  const index = (predicate) => inside().findIndex(predicate);
  const label = (text) => (n) => n.props.accessibilityLabel === text;
  const note = (n) => n.type === "Text" && [n.props.children].flat(Infinity).join("").includes("先选 2 人");
  assert.ok(index(label("横排")) > 0 && index(label("圆形")) > index(label("横排")));
  assert.ok(index(note) > index(label("圆形")), "the note follows the three buttons instead of pushing them out of the panel");
  assert.equal(inside().find(label("圆形")).props.disabled, true, "nobody selected: shown, greyed out");
  tap(h, 30, 50); tap(h, 70, 50);
  assert.equal(index(note), -1, "two selected: no note");
  assert.equal(inside().find(label("圆形")).props.disabled, false);
});

test("the two flip buttons have different pictures: folded left-right and folded top-bottom", () => {
  const h = harness({ workspace: true, dancers: SIX });
  press(h, "翻转");
  const icon = (text) => {
    const button = h.nodes(toolPanel(h)).find((n) => n.props.accessibilityLabel === text);
    const picture = h.nodes(button).find((n) => n.type === "MaterialCommunityIcons" || n.type === "Feather");
    return [picture.type, picture.props.name];
  };
  assert.deepEqual(icon("左右翻转"), ["MaterialCommunityIcons", "flip-horizontal"]);
  assert.deepEqual(icon("前后翻转"), ["MaterialCommunityIcons", "flip-vertical"]);
});

test("the editor says what the orange dashed ring means, only while someone on stage has one", () => {
  const legend = (h) => h.nodes().find((n) => n.props.testID === "formation-ring-legend");
  const text = (node) => [node.props.children].flat(Infinity).join("");
  assert.equal(legend(harness({ workspace: true, dancers: SIX })), undefined, "nobody uncertain: no legend");
  const h = harness({ workspace: true, dancers: SIX.map((d) => d.id === 3 ? { ...d, depthUncertain: true } : d) });
  assert.equal(text(legend(h)), "橙色虚线圈＝位置没把握");
  assert.equal(legend(h).props.pointerEvents, "none", "it never takes a tap meant for the stage");
  // 小手机上视频占掉大半屏，舞台只剩一百多点宽：写短的那句，再小就不写。
  const frameWidth = () => h.nodes().find((n) => n.props.testID === "formation-stage-frame").props.style.width;
  const viewport = (width, height) => { h.nodes().find((n) => n.props.testID === "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }); h.render(); };
  viewport(375, 190);
  assert.ok(frameWidth() >= 150 && frameWidth() < 240, `stage is ${frameWidth()} wide`);
  assert.equal(text(legend(h)), "虚线圈＝没把握", "a small stage gets the short form");
  viewport(375, 130);
  assert.ok(frameWidth() < 150, `stage is ${frameWidth()} wide`);
  assert.equal(legend(h), undefined, "too small for any words");
  const unknownOnly = harness({ workspace: true, dancers: SIX.map((d) => d.id === 3 ? { ...d, depthUncertain: true, unidentified: true } : d) });
  assert.equal(legend(unknownOnly), undefined, "a ? spot is drawn without the ring, so there is nothing to explain");
});

// 盲审第十轮 1.4、3.12：同一个待确认的队形，检查页圈 1、6 号，改队形页只圈 1 号。
test("people the review sentence names wear the same ring while the formation waits, and the ring is never saved", () => {
  const named = SIX.map((d) => d.id === 1 ? { ...d, depthUncertain: true } : d);
  const waiting = (needsReview) => harness({ workspace: true, dancers: named, project: { choreography: { projectId: "p", title: "", formations: [{
    formationId: "f1", name: "Manual", videoTime: 0, dancers: named, isManuallyEdited: false, isAIGenerated: true, needsReview, reviewReasons: [{ kind: "posture", dancerIds: [1, 6] }] }] } } });
  const ringed = (h) => h.nodes().filter((n) => n.type === "DancerMarker" && n.props.dancer.depthUncertain).map((n) => n.props.dancer.id);
  const h = waiting(true);
  assert.deepEqual(ringed(h), [1, 6]);
  const five = h.nodes().find((n) => n.type === "DancerMarker" && n.props.dancer.id === 5).props.dancer;
  tap(h, five.x, five.y);
  press(h, "位置"); press(h, "往右半格");
  const saved = h.state.choreography.formations[0].dancers;
  assert.equal(saved.find((d) => d.id === 5).x, five.x + 5);
  assert.equal(Boolean(saved.find((d) => d.id === 6).depthUncertain), false, "only drawn, the formation keeps what was recognised");
  assert.deepEqual(ringed(waiting(false)), [1], "no sentence, no extra ring");
});

test("an empty stage gives one instruction, and it names the button that sits in the middle of the stage", () => {
  const h = harness({ workspace: true, dancers: [] });
  const all = h.nodes().filter((n) => n.type === "Text").map((n) => [n.props.children].flat(Infinity).join(""));
  assert.ok(all.includes("点「点舞台加人」，再点舞台上要站的位置"));
  const { tx, setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en"); h.render();
  const english = h.nodes().filter((n) => n.type === "Text").map((n) => [n.props.children].flat(Infinity).join(""));
  const button = h.nodes().find((n) => n.props.accessibilityRole === "button" && n.props.accessibilityLabel === tx("点舞台加人"));
  assert.ok(button);
  assert.ok(english.includes(`Tap “${button.props.accessibilityLabel}”, then tap where the dancer stands`), "in English too the sentence names the button by what is written on it");
  setTxLocale("zh"); h.render();
  assert.equal(all.some((line) => line.includes("自动加一人")), false, "the other way of adding is not the one the button offers");
  assert.ok(h.nodes().some((n) => n.props.accessibilityLabel === "点舞台加人" && n.props.accessibilityRole === "button"));
});
