// 改队形页跟着「镜像」走（盲审第九轮 3.6 / 2.16）：看见的、摸到的、写出来的都是眼前的左右；存下来的数据和不开镜像时一样。
import assert from "node:assert/strict";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";
import { harness as guided } from "./support/guidedWorkflowHarness.mjs";

const person = (id, x, y, extra = {}) => ({ id, name: String(id), x, y, ...extra });
/** 存着的：1 号在左（20），2 号在中间偏左（40.3），3 号在右（70.1234567）。开着镜像看：1 号在右（80），3 号在左。 */
const THREE = [person(1, 20, 40), person(2, 40.3, 40), person(3, 70.1234567, 60)];
const open = (options = {}) => harness({ workspace: true, mirrored: true, dancers: THREE, ...options });
const stored = (h) => h.state.choreography.formations.find((f) => f.formationId === h.state.selectedFormationId).dancers.map((d) => [d.id, d.x, d.y]);
const dots = (h) => Object.fromEntries(h.nodes().filter((n) => n.type === "DancerMarker" && !n.props.ghost).map((n) => [n.props.dancer.id, [n.props.dancer.x, n.props.dancer.y]]));
const inside = (h, testID) => h.nodes(h.nodes().find((n) => n.props.testID === testID));
const drag = (h, from, to) => {
  h.handlers.onPanResponderGrant(h.point(...from)); h.render();
  h.handlers.onPanResponderMove(h.point(...to), {}); h.render();
  const during = dots(h);
  h.handlers.onPanResponderRelease(h.point(...to)); h.render();
  return during;
};
const flat = (value) => Array.isArray(value) ? value.map(flat).join("") : typeof value === "string" || typeof value === "number" ? String(value) : "";
const texts = (h) => h.nodes().filter((n) => n.type === "Text").map((n) => flat(n.props.children));

test("开着镜像：圆点画在眼前的那一边，舞台角上有「镜像」牌子（不接触摸）；没开的时候没有", () => {
  const h = open();
  assert.deepEqual(dots(h)[1], [80, 40]);
  assert.ok(Math.abs(dots(h)[3][0] - 29.8765433) < 1e-9);
  const badge = h.nodes().find((n) => n.props.testID === "formation-mirror-badge");
  assert.equal(flat(h.nodes(badge).find((n) => n.type === "Text").props.children), "镜像");
  assert.ok(h.nodes().some((n) => n.props.pointerEvents === "none" && h.nodes(n.props.children).includes(badge)), "the badge never takes a touch");
  assert.ok(!texts(h).some((text) => /没有镜像/.test(text)));
  // 小手机上舞台只有一百多点宽：牌子挂到舞台外面，不和「后」、虚线圈那句叠在一起。
  h.nodes().find((n) => n.props.testID === "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 375, height: 176 } } }); h.render();
  const corner = h.nodes().find((n) => n.props.pointerEvents === "none" && h.nodes(n.props.children).some((child) => child.props.testID === "formation-mirror-badge"));
  assert.equal(corner.props.style.left + corner.props.style.width <= 0, true);
  const plain = open({ mirrored: false });
  assert.deepEqual(dots(plain)[1], [20, 40]);
  assert.equal(plain.nodes().some((n) => n.props.testID === "formation-mirror-badge"), false);
});

test("手指按在眼前的那个人上，往右拖就往右走；存下来的翻回去，没碰的人一位小数都不变，撤销回到原样", () => {
  const h = open();
  const during = drag(h, [80, 40], [90, 50]);
  assert.deepEqual(during[1].map(Math.round), [90, 50], "跟着手指走");
  assert.deepEqual(dots(h)[1].map(Math.round), [90, 50], "松手以后就停在那里");
  assert.deepEqual(stored(h), [[1, 10, 50], [2, 40.3, 40], [3, 70.1234567, 60]]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  press(h, "撤销");
  assert.deepEqual(stored(h), THREE.map((d) => [d.id, d.x, d.y]));
  press(h, "重做");
  assert.deepEqual(stored(h)[0], [1, 10, 50]);
});

test("一点没挪、或只前后挪：左右那个数还是存着的那个，不多出一步撤销", () => {
  const h = open();
  press(h, "舞者"); press(h, "全选"); press(h, "位置");
  press(h, "往前半格");
  assert.deepEqual(stored(h).map(([, x]) => x), THREE.map((d) => d.x));
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  const one = open({ dancers: [person(1, 100, 100)] });
  tap(one, 0, 100);
  press(one, "位置");
  for (const label of ["往左半格", "往前半格"]) {
    const button = one.nodes().find((n) => n.props.accessibilityLabel === label);
    assert.equal(button.props.disabled, true, `${label}：已经在边上，变暗，点了没反应`);
    button.props.onPress(); one.render();
  }
  assert.deepEqual(stored(one), [[1, 100, 100]], "眼前已经贴着左边和前边");
  assert.equal(one.state.formationEditHistoryPast.length, 0);
});

test("微调和站位说明：点「往右」就往眼前的右边走，写的左右和看见的一致", () => {
  const h = open();
  tap(h, 80, 40); press(h, "位置");
  const reading = () => texts(h).find((text) => text.startsWith("中线"));
  assert.equal(reading(), "中线右边 3 格\n离前沿 6 格");
  press(h, "往右半格");
  assert.equal(reading(), "中线右边 3.5 格\n离前沿 6 格");
  assert.deepEqual(stored(h)[0], [1, 15, 40]);
});

test("吸附：落到的是眼前的格线；点舞台放人、笔悬停也在手指底下", () => {
  const h = open();
  press(h, "开启对齐网格");
  drag(h, [80, 40], [88, 52]);
  assert.deepEqual(dots(h)[1], [90, 50]);
  assert.deepEqual(stored(h)[0], [1, 10, 50]);
  press(h, "关闭对齐网格");
  press(h, "舞者"); press(h, "点舞台加人");
  tap(h, 15, 75);
  const added = stored(h).at(-1);
  assert.deepEqual([added[0], added[1], added[2]], [4, 85, 75]);
  assert.deepEqual(dots(h)[4].map(Math.round), [15, 75]);
});

test("长按空白框选：框住的是眼前框里的人", () => {
  const h = open();
  h.handlers.onPanResponderGrant(h.point(65, 15)); h.flushLongPress(); h.render();
  h.handlers.onPanResponderMove(h.point(95, 50), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(95, 50)); h.render();
  assert.deepEqual(h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).map((n) => n.props.dancer.id), [1]);
});

test("排成横排、左右翻转：谁在眼前的左边排完还在左边；翻转以后正好对调", () => {
  const h = open();
  press(h, "舞者"); press(h, "全选"); press(h, "队形"); press(h, "横排");
  const row = Object.entries(dots(h)).sort((a, b) => a[1][0] - b[1][0]).map(([id]) => Number(id));
  assert.deepEqual(row, [3, 2, 1]);
  const before = dots(h);
  press(h, "翻转"); press(h, "左右翻转");
  assert.deepEqual(Object.entries(dots(h)).sort((a, b) => a[1][0] - b[1][0]).map(([id]) => Number(id)), [1, 2, 3]);
  press(h, "左右翻转");
  Object.entries(before).forEach(([id, [x, y]]) => { assert.ok(Math.abs(dots(h)[id][0] - x) < 1e-9 && dots(h)[id][1] === y); });
});

test("恢复原始站位：存回去的就是识别到的那几个数，马上再点一次说「当前已是原始站位」", () => {
  const raw = [person(1, 22.123456789012, 63), person(2, 49.7, 60), person(3, 76.1, 64)];
  const notices = [];
  const h = open({ dancers: raw.map((d) => ({ ...d, x: d.x + 5 })), rawDancers: raw, onNotice: (text) => notices.push(text) });
  press(h, "队形"); press(h, "恢复成识别到的原始站位");
  assert.deepEqual(stored(h).map(([, x]) => x), raw.map((d) => d.x));
  press(h, "恢复成识别到的原始站位");
  assert.equal(notices.at(-1), "当前已是原始站位。");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("上一队形和原始站位的淡影也在眼前的那一边", () => {
  const h = open();
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [person(1, 70, 70)], rawDancers: [person(1, 65, 70)] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  press(h, "幽灵舞者"); press(h, "显示上一队形");
  assert.deepEqual(inside(h, "formation-ghost-layer").filter((n) => n.type === "DancerMarker").map((n) => Math.round(n.props.dancer.x)), [80, 60, 30]);
  // 细线从淡的那个连到现在的他（盲审第十轮 3.19）：这个队形里没有的 2 号、3 号没有线。拖着他走，线的那一头跟着。
  const lines = () => inside(h, "formation-ghost-layer").filter((n) => n.type === "Line").map(({ props }) => [props.x1, props.y1, props.x2, props.y2].map(Math.round));
  assert.deepEqual(lines(), [[80, 40, 30, 70]]);
  h.handlers.onPanResponderGrant(h.point(30, 70)); h.render();
  h.handlers.onPanResponderMove(h.point(50, 80), {}); h.render();
  assert.deepEqual(lines(), [[80, 40, 50, 80]]);
  h.handlers.onPanResponderRelease(h.point(50, 80)); h.render(); press(h, "撤销");
  press(h, "显示原始站位");
  assert.deepEqual(inside(h, "formation-raw-ghost-layer").filter((n) => n.type === "DancerMarker").map((n) => n.props.dancer.x), [35]);
});

test("交换位置、带入上一个队形的人：不分左右，存下来的和不开镜像时一样", () => {
  const h = open();
  tap(h, 80, 40); tap(h, 60, 40);
  press(h, "交换这两人的位置");
  assert.deepEqual(stored(h).map(([id, x]) => [id, x]), [[1, 40.3], [2, 20], [3, 70.1234567]]);
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  press(h, "带入上一个队形的全部舞者");
  assert.deepEqual(stored(h).map(([, x]) => x), [40.3, 20, 70.1234567]);
});

test("换摆法条上「前排偏左 / 偏右」说的是眼前的左右", () => {
  const spots = [[25, 60], [50, 60], [75, 60], [25, 40], [50, 40], [75, 40]].map(([x, y], i) => person(i + 1, x, y));
  const said = [false, true].map((mirrored) => {
    const h = harness({ workspace: true, mirrored, dancers: spots });
    press(h, "队形"); press(h, "给这个队形换一种摆法");
    const label = h.nodes().map((n) => n.props.accessibilityLabel).find((text) => /前排偏[左右]/.test(text ?? ""));
    press(h, label);
    const at = Object.values(dots(h));
    const front = Math.max(...at.map(([, y]) => y));
    const mean = (list) => list.reduce((sum, [x]) => sum + x, 0) / list.length;
    const lean = mean(at.filter(([, y]) => y === front)) - mean(at.filter(([, y]) => y !== front));
    assert.equal(/偏左/.test(label), lean < 0, `${label}：画出来前排往 ${lean} 偏`);
    return label;
  });
  assert.deepEqual(said, ["摆法：前 3 后 3 · 前排偏左", "摆法：前 3 后 3 · 前排偏右"], "同一种摆法，两种看法");
});

test("编辑页把镜像交给舞台和参考视频两边，提示里不再说「这里按原来的左右」", () => {
  const screen = (mirrored) => harness({ screen: true, mirrored, project: { videoInfo: { uri: "file:///clip.mp4", duration: 60, width: 1920, height: 1080 } } });
  const props = (h, type) => h.nodes().find((n) => n.type === type)?.props;
  const on = screen(true);
  assert.equal(props(on, "FormationEditor").mirrored, true);
  assert.equal(props(on, "VideoPanel").mirrored, true);
  assert.equal(props(on, "FormationEditor").idleHint, undefined);
  const off = screen(false);
  assert.equal(props(off, "FormationEditor").mirrored, false);
  assert.equal(props(off, "VideoPanel").mirrored, false);
});

test("从「跟视频看」点进来，第一帧就已经是镜像的；关掉 App 再开照样记得", async () => {
  const disk = new Map();
  const load = () => guided(undefined, { stubs: { "@react-native-async-storage/async-storage": { __esModule: true, default: {
    getItem: async (key) => disk.get(key) ?? null, setItem: async (key, value) => { disk.set(key, value); } } } } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const h = load();
  const { useMirrorView } = h.load("src/hooks/useMirrorView.ts");
  /** 画一帧，返回开没开、怎么切。newPage：新挂上来的一页，状态从头来（替身按 hook 的先后记状态，往后挪开就是新的）。 */
  const draw = (host, hook, newPage = 0) => host.render(() => {
    for (let i = 0; i < newPage * 10; i++) host.react.useState(null);
    const [on, set] = hook("p1");
    return { on, set };
  });
  assert.equal(draw(h, useMirrorView).on, false);
  await settle();
  draw(h, useMirrorView).set(true);
  h.unmount();
  assert.equal(draw(h, useMirrorView, 1).on, true, "以前先按原来的左右画一帧，读完本机的记录才翻过去");
  await settle(); await settle();
  // 重开 App：模块是新的一份，记录从本机读回来。
  const again = load();
  const fresh = again.load("src/hooks/useMirrorView.ts").useMirrorView;
  draw(again, fresh);
  await settle();
  assert.equal(draw(again, fresh).on, true);
});
