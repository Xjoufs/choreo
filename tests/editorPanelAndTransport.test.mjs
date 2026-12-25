// 换底部工具时面板的底不动（盲审第九轮 3.24）；提示条盖住舞台上方那一行时下面的字不透出来；小屏上「撤销 … 缩放」那一排放得下（1.25）。
import assert from "node:assert/strict";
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
    const size = style(button.props.style({ pressed: false }));
    assert.ok(size.minWidth >= 44 && size.height >= 44);
    return h.nodes(button).filter((n) => n.type === "Text").map((n) => flat(n.props.children)).join("");
  };
  assert.equal(label(320), "");
  assert.equal(label(375), "对齐 关");
  assert.equal(label(393), "对齐 关");
  assert.equal(label(834), "对齐网格 关");
});
