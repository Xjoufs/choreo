// 点过几个人以后拖其中一个（盲审第九轮 3.8）：只挪手指按着的那个；成组选的（框选、全选、开着面板点出来的）才一起走。
import assert from "node:assert/strict";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";

const SIX = [[1, 30, 30], [2, 30, 50], [3, 30, 70], [4, 70, 70], [5, 70, 50], [6, 70, 30]].map(([id, x, y]) => ({ id, name: String(id), x, y }));
const open = () => { const notices = []; const h = harness({ workspace: true, dancers: SIX, onNotice: (text, undoable) => notices.push([text, undoable]) }); return Object.assign(h, { notices }); };
const markers = (h) => h.nodes().filter((n) => n.type === "DancerMarker");
const ringed = (h) => markers(h).filter((n) => n.props.isSelected).map((n) => n.props.dancer.id).sort();
const moved = (list) => list.filter((d) => { const from = SIX.find((item) => item.id === d.id); return Math.abs(d.x - from.x) > 1e-6 || Math.abs(d.y - from.y) > 1e-6; }).map((d) => d.id).sort();
const stored = (h) => h.state.choreography.formations[0].dancers;
/** 拖一下，返回拖到一半时：哪些人有圈、哪些人画在了别处。 */
const drag = (h, from, to) => {
  h.handlers.onPanResponderGrant(h.point(...from)); h.render();
  h.handlers.onPanResponderMove(h.point(...to), {}); h.render();
  const during = { ringed: ringed(h), moved: moved(markers(h).map((n) => n.props.dancer)) };
  h.handlers.onPanResponderRelease(h.point(...to)); h.render();
  return during;
};
const boxSelect = (h, from, to) => {
  h.handlers.onPanResponderGrant(h.point(...from)); h.flushLongPress(); h.render();
  h.handlers.onPanResponderMove(h.point(...to), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(...to)); h.render();
};
const ONLY_SIX = ["只挪了 6 号。要几个人一起挪，长按空白处框选", true];

test("点过 1 号再点 6 号、然后拖 6 号：只有 6 号动，圈只剩他，说一句并能撤销", () => {
  const h = open();
  tap(h, 30, 30); tap(h, 70, 30);
  assert.deepEqual(ringed(h), [1, 6], "点选照旧累加，「交换位置」要靠它");
  const during = drag(h, [70, 30], [80, 40]);
  assert.deepEqual(during, { ringed: [6], moved: [6] }, "拖到一半看到的和松手后的结果一样");
  assert.deepEqual(moved(stored(h)), [6]);
  assert.deepEqual(ringed(h), [6]);
  assert.deepEqual(h.notices, [ONLY_SIX]);
  press(h, "撤销");
  assert.deepEqual(moved(stored(h)), [], "一步撤销就回去");
});

test("点过 1 号、直接去拖 6 号：也说一句；没选着别人时拖，什么都不说", () => {
  const h = open();
  tap(h, 30, 30);
  drag(h, [70, 30], [80, 40]);
  assert.deepEqual(moved(stored(h)), [6]);
  assert.deepEqual(h.notices, [ONLY_SIX]);
  const alone = open();
  tap(alone, 70, 30);
  drag(alone, [70, 30], [80, 40]);
  drag(alone, [30, 30], [20, 30]);
  assert.deepEqual(moved(stored(alone)), [1, 6]);
  assert.deepEqual(alone.notices, [], "一个接一个地拖是平常的用法，不用每次都说");
});

test("拖完以后点别人是换成别人，不是累加：不管拖之前他有没有被点过", () => {
  const h = open();
  tap(h, 70, 30);
  drag(h, [70, 30], [80, 40]);
  tap(h, 30, 50);
  assert.deepEqual(ringed(h), [2]);
  tap(h, 30, 70);
  assert.deepEqual(ringed(h), [2, 3], "从这里起点选照旧累加");
});

test("成组选的一起走：长按框选、全选、开着「位置」面板点出来的", () => {
  const box = open();
  boxSelect(box, [15, 15], [45, 60]);
  assert.deepEqual(ringed(box), [1, 2]);
  assert.deepEqual(drag(box, [30, 30], [40, 35]), { ringed: [1, 2], moved: [1, 2] });
  assert.deepEqual(moved(stored(box)), [1, 2]);
  assert.deepEqual(ringed(box), [1, 2], "还选着，接着能再挪一次");

  const all = open();
  press(all, "舞者"); press(all, "全选"); press(all, "关闭工具面板");
  drag(all, [30, 30], [35, 35]);
  assert.equal(moved(stored(all)).length, 6);

  const panel = open();
  press(panel, "位置"); tap(panel, 30, 30); tap(panel, 70, 30); press(panel, "关闭工具面板");
  drag(panel, [70, 30], [75, 35]);
  assert.deepEqual(moved(stored(panel)), [1, 6]);
  assert.deepEqual([...box.notices, ...all.notices, ...panel.notices], []);
});

// 第九轮合并后复查：点 1 号做完微调、关掉面板，或者 1 和 6 刚换过位置，再拖 6 号，1 号不声不响跟着走；圈和「2 人已选」看不出这次会动几个。
test("面板里只点过一个人，关掉面板再点别人去拖：只有他动；刚换完位置的两个人也不算一组", () => {
  const one = open();
  press(one, "位置"); tap(one, 30, 30); press(one, "关闭工具面板");
  tap(one, 70, 30);
  drag(one, [70, 30], [75, 35]);
  assert.deepEqual(moved(stored(one)), [6]);
  assert.deepEqual(one.notices, [ONLY_SIX]);

  const swapped = open();
  press(swapped, "位置"); tap(swapped, 30, 30); tap(swapped, 70, 30);
  press(swapped, "交换位置（仅此队形）"); press(swapped, "关闭工具面板");
  const before = stored(swapped);
  drag(swapped, [30, 30], [35, 35]);
  assert.deepEqual(stored(swapped).filter((d, i) => d.x !== before[i].x || d.y !== before[i].y).map((d) => d.id), [6], "6 号现在站在 1 号原来的地方");
});

test("框选以后再点着加一个、减一个，仍是一组；选空了就不算了", () => {
  const h = open();
  boxSelect(h, [15, 15], [45, 60]);
  tap(h, 70, 30); tap(h, 30, 50);
  assert.deepEqual(ringed(h), [1, 6]);
  drag(h, [70, 30], [75, 35]);
  assert.deepEqual(moved(stored(h)), [1, 6]);

  const emptied = open();
  boxSelect(emptied, [15, 15], [45, 60]);
  tap(emptied, 50, 90);
  assert.deepEqual(ringed(emptied), []);
  tap(emptied, 30, 30); tap(emptied, 70, 30);
  drag(emptied, [70, 30], [80, 40]);
  assert.deepEqual(moved(stored(emptied)), [6]);
});

test("一组里拖没选中的人：只有他动，那一组的圈让给他", () => {
  const h = open();
  boxSelect(h, [15, 15], [45, 60]);
  drag(h, [70, 30], [80, 40]);
  assert.deepEqual(moved(stored(h)), [6]);
  assert.deepEqual(ringed(h), [6]);
  drag(h, [80, 40], [70, 30]);
  assert.deepEqual(moved(stored(h)), [], "那一组已经散了，再拖还是只有他");
});

test("换了队形，成组的记号不带过去", () => {
  const h = open();
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: SIX.map((d) => ({ ...d })) } }); h.render();
  press(h, "舞者"); press(h, "全选");
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  tap(h, 30, 30); tap(h, 70, 30);
  drag(h, [70, 30], [80, 40]);
  assert.deepEqual(moved(h.state.choreography.formations[1].dancers), [6]);
});

test("手指一动没动就松开、或拖出舞台没挪成：不说「只挪了」", () => {
  const h = open();
  tap(h, 30, 30); tap(h, 70, 30);
  h.handlers.onPanResponderGrant(h.point(70, 30)); h.render();
  h.handlers.onPanResponderMove(h.point(130, 30), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(130, 30)); h.render();
  assert.deepEqual(moved(stored(h)), []);
  assert.deepEqual(h.notices.filter(([text]) => /只挪了/.test(text)), []);
});
