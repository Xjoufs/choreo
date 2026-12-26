// 换底部工具时面板的底不动（盲审第九轮 3.24）；提示条盖住舞台上方那一行时下面的字不透出来；小屏上「撤销 … 缩放」那一排放得下（1.25）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";

const TWO = [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 70, y: 40 }];
const flat = (value) => Array.isArray(value) ? value.map(flat).join("") : typeof value === "string" || typeof value === "number" ? String(value) : "";
const style = (value) => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));
const byId = (h, testID) => h.nodes().find((n) => n.props.testID === testID);
const typeName = (node) => typeof node.type === "string" ? node.type : node.type?.name;

test("换一个工具：带底色和边框的那一块原地不动，只有里面的内容重新出现", () => {
  const h = harness({ workspace: true, dancers: TWO });
  const panel = () => byId(h, "formation-tool-panel");
  const content = () => h.nodes(panel()).find((n) => typeName(n) === "PanelContent");
  /** 里面那一段自己有没有出现的动效。 */
  const fades = () => h.nodes(content()).some((n) => typeName(n) === "FadeInView");
  press(h, "队形");
  const [mounted, inner] = [panel().key, content().key];
  assert.equal(typeName(panel()), "FadeInView", "第一次打开：整块一起出现");
  assert.equal(fades(), false, "里面不再单独淡一次");
  const base = style(panel().props.style);
  assert.ok(base.backgroundColor && !/rgba|transparent/.test(base.backgroundColor), "底是实的");

  press(h, "位置");
  assert.equal(panel().key, mounted, "整块不重新挂：重新挂就是旧的先没了、新的半透明地升上来");
  assert.notEqual(content().key, inner, "里面的内容是新的一份");
  assert.equal(style(panel().props.style).backgroundColor, base.backgroundColor);
  assert.equal(fades(), true, "换工具：内容淡入");
  assert.ok(h.nodes(panel()).some((n) => n.props.accessibilityLabel === "关闭工具面板") && !h.nodes(content()).some((n) => n.props.accessibilityLabel === "关闭工具面板"), "「×」跟着底一起不动");

  press(h, "关闭工具面板"); press(h, "翻转");
  assert.equal(fades(), false, "关了再开又是整块出现");
});

test("提示条盖住舞台上方那一行时，下面不画那句操作提示；提示走了再写回来", () => {
  const options = { workspace: true, dancers: TWO };
  const rowText = (h) => h.nodes(byId(h, "formation-selection-row")).filter((n) => n.type === "Text").map((n) => flat(n.props.children)).join("");
  const covered = harness({ ...options, stageNotices: { type: "View", props: { testID: "notice-under-test" } } });
  assert.ok(byId(covered, "formation-notice-layer"));
  assert.equal(rowText(covered), "");
  assert.match(rowText(harness(options)), /^点选 · 拖动/);
  // 选了人，那一行有按钮：提示条不盖它，它照常画。
  tap(covered, 30, 40);
  assert.equal(byId(covered, "formation-notice-layer"), undefined);
  assert.match(rowText(covered), /1 人已选/);
});

test("撤销、对齐、缩放那一排：窄屏写「对齐 关」，再窄只留图标，宽屏写全名；按钮都够 44 点", () => {
  const label = (width) => {
    const h = harness({ workspace: true, dancers: TWO, windowSize: { width, height: 700 } });
    byId(h, "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 300 } } }); h.render();
    const button = h.nodes().find((n) => n.props.accessibilityLabel === "开启对齐网格");
    const size = style(button.props.style);
    assert.ok(size.minWidth >= 44 && size.height >= 44);
    return h.nodes(button).filter((n) => n.type === "Text").map((n) => flat(n.props.children)).join("");
  };
  assert.equal(label(320), "");
  assert.equal(label(375), "对齐 关");
  assert.equal(label(393), "对齐 关");
  assert.equal(label(834), "对齐网格 关");
});

// 盲审第十轮 1.15 / 2.23：「位置」面板写「X 25.00 · Y 65.00」「向右微调 0.5」，没有单位；按住只动一次；「上」「下」要翻页才看得见。
const DIRECTIONS = ["往左半格", "往右半格", "往后半格", "往前半格"];
const control = (h, label) => h.nodes().find((n) => n.props.accessibilityLabel === label);
const spot = (h) => { const node = byId(h, "formation-spot"); return node && flat(node.props.children); };
const stored = (h) => h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y]);
/** 台上画着的位置，按编号排：画的先后是谁靠前、谁选中。 */
const shown = (h) => h.nodes().filter((n) => n.type === "DancerMarker").sort((a, b) => a.props.dancer.id - b.props.dancer.id).map((n) => [n.props.dancer.x, n.props.dancer.y]);
/** 手指按下、等 beats 拍、松开。真机上松手那一下 onPress 可能比 onPressOut 先到，也可能后到。 */
const hold = (h, label, beats, { pressFirst = false } = {}) => {
  control(h, label).props.onPressIn(); h.render();
  for (let beat = 0; beat < beats; beat++) { h.flushLongPress(); h.render(); }
  const { onPress, onPressOut } = control(h, label).props;
  for (const event of pressFirst ? [onPress, onPressOut] : [onPressOut, onPress]) event();
  h.render();
};

test("「位置」面板：四个方向和「他站在哪」一页放得下，按台上的格子说话", () => {
  const h = harness({ workspace: true, dancers: TWO });
  tap(h, 30, 40); press(h, "位置");
  const width = (node) => style(node.props.style).width ?? style(node.props.style).minWidth;
  // 375 点宽的手机：面板去掉边线和「×」剩 324。
  assert.ok(DIRECTIONS.reduce((sum, label) => sum + width(control(h, label)), width(byId(h, "formation-spot"))) + 5 <= 324 + 1);
  assert.equal(spot(h), "中线左边 2 格\n离前沿 6 格");
  for (const [label, at, says] of [
    ["往右半格", [35, 40], "中线左边 1.5 格\n离前沿 6 格"], ["往前半格", [35, 45], "中线左边 1.5 格\n离前沿 5.5 格"],
    ["往左半格", [30, 45], "中线左边 2 格\n离前沿 5.5 格"], ["往后半格", [30, 40], "中线左边 2 格\n离前沿 6 格"],
  ]) {
    press(h, label);
    assert.deepEqual([stored(h)[0], spot(h)], [at, says], label);
  }
  const middle = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 100 }] });
  tap(middle, 50, 100); press(middle, "位置");
  assert.equal(spot(middle), "在中线上\n在前沿上");
  assert.equal(control(middle, "往前半格").props.disabled, true, "已经在最前面");
  const { setTxLocale } = middle.load("src/i18n/tx.ts");
  setTxLocale("en"); middle.render(); press(middle, "½ left");
  assert.equal(spot(middle), "0.5 squares left of centre, at the front edge");
  press(middle, "½ left");
  assert.equal(spot(middle), "1 square left of centre, at the front edge");
  setTxLocale("zh");
});

for (const pressFirst of [false, true]) test(`按住方向键一直挪，松手停下，只算一步撤销（松手时先送到的是 ${pressFirst ? "onPress" : "onPressOut"}）`, () => {
  const h = harness({ workspace: true, dancers: TWO });
  tap(h, 30, 40); press(h, "位置");
  hold(h, "往右半格", 0, { pressFirst });
  assert.deepEqual([stored(h)[0], h.state.formationEditHistoryPast.length], [[35, 40], 1], "点一下就松：挪一次");
  press(h, "撤销");
  h.waits.length = 0;
  control(h, "往右半格").props.onPressIn(); h.render();
  h.flushLongPress(); h.render(); h.flushLongPress(); h.render();
  assert.deepEqual([shown(h)[0], spot(h), stored(h)[0]], [[40, 40], "中线左边 1 格\n离前沿 6 格", [30, 40]], "按着的时候台上和说明都跟着走，还没存");
  assert.ok(h.waits[0] >= 250 && h.waits[1] < h.waits[0], `先停一下再连着走：${h.waits}`);
  const { onPress, onPressOut } = control(h, "往右半格").props;
  for (const event of pressFirst ? [onPress, onPressOut] : [onPressOut, onPress]) event();
  h.render(); h.flushLongPress(); h.render();
  assert.deepEqual([stored(h)[0], h.state.formationEditHistoryPast.length], [[40, 40], 1], "松手以后不再走，也不多挪一次");
  press(h, "撤销");
  assert.deepEqual([stored(h)[0], h.state.formationEditHistoryPast.length], [[30, 40], 0]);
  hold(h, "往左半格", 0, { pressFirst });
  assert.deepEqual(stored(h)[0], [25, 40], "按住过以后再点一下，照样挪一次");
});

test("几个人一起按住挪：到台边停下，队形不变形；按着的时候面板收了，没存的不算", () => {
  const h = harness({ workspace: true, dancers: TWO });
  press(h, "舞者"); press(h, "全选"); press(h, "位置");
  hold(h, "往右半格", 12);
  assert.deepEqual(stored(h), [[60, 40], [100, 40]]);
  assert.equal(control(h, "往右半格").props.disabled, true);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  control(h, "往左半格").props.onPressIn(); h.flushLongPress(); h.render();
  assert.deepEqual(shown(h), [[55, 40], [95, 40]]);
  press(h, "关闭工具面板"); h.flushLongPress(); h.render();
  assert.deepEqual([shown(h), stored(h)], [[[60, 40], [100, 40]], [[60, 40], [100, 40]]]);
});

// 盲审第十轮 2.24 / 3.18：「显示上一队形」「对齐网格」出去看一眼再进来就都关了。
test("对齐网格、显示上一队形、网格、震动：离开再进来照旧，换个作品不受影响（震动是手机的事，跟着走）", async () => {
  const storage = new Map();
  const second = { formationId: "f2", name: "Second", videoTime: 1, dancers: TWO, isManuallyEdited: true, isAIGenerated: false };
  const open = async (projectId) => {
    const h = harness({ workspace: true, dancers: TWO, storage, projectId, before: ({ dispatch }) => { dispatch({ type: "ADD_FORMATION", payload: second }); dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); } });
    await new Promise((done) => setTimeout(done, 5)); h.render();
    return h;
  };
  const state = (h) => {
    const snap = h.nodes().find((n) => n.props.accessibilityRole === "switch").props.accessibilityState.checked;
    const grid = h.nodes().find((n) => n.type === "FormationStageBackdrop").props.grid;
    const [ghost, raw] = ["formation-ghost-layer", "formation-raw-ghost-layer"].map((id) => Boolean(byId(h, id)));
    press(h, "设置"); const haptics = Boolean(control(h, "关闭选中震动")); press(h, "关闭工具面板");
    return { snap, grid, ghost, raw, haptics };
  };
  const first = await open("p1");
  assert.deepEqual(state(first), { snap: false, grid: true, ghost: false, raw: false, haptics: true });
  press(first, "开启对齐网格"); press(first, "幽灵舞者"); press(first, "显示上一队形");
  press(first, "设置"); press(first, "隐藏网格"); press(first, "关闭选中震动");
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(state(await open("p1")), { snap: true, grid: false, ghost: true, raw: false, haptics: false });
  assert.deepEqual(state(await open("p2")), { snap: false, grid: true, ghost: false, raw: false, haptics: false });
});

// 盲审第十轮 2.22：颜色只有六种，也看不出他现在是哪一种。
test("颜色面板：正在用的颜色打勾；以前存的、色板里没有的颜色也放上去；手机上分两排，不用左右翻", () => {
  const dancers = [{ ...TWO[0], color: "#F2994A" }, TWO[1]];
  const swatches = (h) => h.nodes(byId(h, "formation-tool-panel")).filter((n) => /^设置选中颜色/.test(n.props.accessibilityLabel ?? ""));
  const used = (h) => swatches(h).filter((n) => n.props.accessibilityState.selected).map((n) => n.props.accessibilityLabel);
  const ticked = (h) => swatches(h).filter((n) => h.nodes(n).some((child) => child.props.name === "check")).map((n) => n.props.accessibilityLabel);
  const open = (width, ...taps) => {
    const h = harness({ workspace: true, dancers, windowSize: { width, height: 800 } });
    byId(h, "formation-workspace-viewport").props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 300 } } }); h.render();
    taps.forEach((at) => tap(h, ...at));
    press(h, "选中舞者颜色");
    return h;
  };
  const h = open(375, [70, 40]);
  assert.equal(swatches(h).length, 10);
  assert.deepEqual([used(h), ticked(h)], [["设置选中颜色 蓝色"], ["设置选中颜色 蓝色"]], "没选过颜色的人就是蓝的");
  press(h, "设置选中颜色 紫色");
  assert.deepEqual([used(h), ticked(h)], [["设置选中颜色 紫色"], ["设置选中颜色 紫色"]]);
  assert.equal(style(byId(h, "formation-tool-panel").props.style).height, "100%", "盖住队形条和工具栏那一整块，两排颜色都露得出来");
  const row = () => h.nodes(byId(h, "formation-tool-panel")).map((n) => style(n.props.style)).find((s) => s.flexWrap === "wrap").width;
  assert.equal(row(), 5 * style(swatches(h)[0].props.style).width, "五个一排，两排");
  assert.ok(row() <= 324, "不用左右翻");
  const both = open(375, [30, 40], [70, 40]);
  assert.deepEqual(used(both), ["设置选中颜色 原来的颜色", "设置选中颜色 蓝色"], "两个人两种颜色：两个都打勾，老作品里的橙色也看得见");
  const places = swatches(both).map((n) => n.props.accessibilityLabel);
  press(both, "设置选中颜色 青色");
  assert.deepEqual(used(both), ["设置选中颜色 青色"]);
  assert.deepEqual(swatches(both).map((n) => n.props.accessibilityLabel), places, "选完一个，别的色块不挪位置，还能换回原来的橙色");
  const wide = open(834, [70, 40]);
  assert.equal(wide.nodes(byId(wide, "formation-tool-panel")).map((n) => style(n.props.style)).find((s) => s.flexWrap === "wrap").width, 10 * style(swatches(wide)[0].props.style).width, "平板上一排");
  assert.equal(style(byId(wide, "formation-tool-panel").props.style).height, 60);
  assert.ok(swatches(wide).every((n) => style(n.props.style).width >= 44 && style(n.props.style).height >= 44));
});

// 盲审第十轮 4.22：横着的 iPad 英文界面，「Ghost dancers」折成两行，伸出写死的 60 点高，和「Flip」叠在一起。
test("侧边和底部的工具：高度、宽度跟着字走，打开一个不让别的挪地方；英文名字都是一个词", () => {
  const h = harness({ workspace: true, dancers: TWO, windowSize: { width: 1194, height: 834 } });
  const tools = () => h.nodes(byId(h, "formation-main-toolbar")).filter((n) => n.props.accessibilityRole === "button");
  if (style(byId(h, "formation-main-toolbar").props.style).width) for (const tool of tools()) assert.equal(style(tool.props.style).height, undefined, "字长了往下长，不压着下一个");
  const looks = () => tools().map((tool) => { const { color, ...rest } = style(h.nodes(tool).find((n) => n.type === "Text").props.style); return rest; });
  const before = looks();
  press(h, "幽灵舞者");
  assert.deepEqual(looks(), before, "选中只换颜色，不加粗：加粗会变宽");
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en"); h.render();
  const labels = tools().map((tool) => tool.props.accessibilityLabel);
  assert.equal(labels.length, 6);
  for (const label of labels) assert.match(label, /^[A-Z][a-z]{2,9}$/, label);
  setTxLocale("zh");
});

test("放舞者时碰到已有的人：那句话里说的两层按钮，和工具栏、面板上写的一样（中英文）", () => {
  const h = harness({ workspace: true, dancers: TWO });
  const { tx, setTxLocale } = h.load("src/i18n/tx.ts");
  for (const locale of ["zh", "en"]) {
    setTxLocale(locale); h.render();
    press(h, tx("舞者")); press(h, tx("点舞台加人"));
    tap(h, 30, 40); tap(h, 95, 95);
    const flash = h.nodes().filter((n) => n.type === "Text").map((n) => flat(n.props.children)).find((line) => line.includes("→"));
    const [, steps] = /[「“](.+ → .+)[」”]/.exec(flash ?? "") ?? [];
    assert.ok(steps, `${locale}: ${flash}`);
    const [tool, action] = steps.split(" → ");
    press(h, tool); assert.ok(control(h, action), `${locale}: ${action}`); press(h, tx("关闭工具面板"));
  }
  setTxLocale("zh");
});

// 盲审第十轮 2.17：底部队形标签按下去没有任何反应。
test("改队形页能点的东西按下都有同一种反馈：不直接用没有反馈的按钮", () => {
  const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());
  for (const file of ["src/components/FormationEditor.tsx", "src/screens/FormationEditorScreen.tsx", "src/components/RefitBar.tsx", "src/components/BottomSheet.tsx"]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(source, /<(?:Pressable|TouchableOpacity)\b/, file);
    if (/<PressableScale\b/.test(source)) assert.match(source, /import PressableScale from "\.\.?\/(?:components\/)?motion\/PressableScale"/, file);
  }
});
