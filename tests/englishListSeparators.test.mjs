// 盲测第 2 轮 2.12：英文界面里并列的编号之间是中文顿号（「No. 2、3 to the front row」）。
// 并列统一走 txList（中文顿号、英文逗号加空格）；这里在英文界面下把用到它的句子各渲染一遍，不许再有「、」。
// 换位摘要那几句（编排谱卡片）在 tests/transitionText.test.ts。
import assert from "node:assert/strict";
import test from "node:test";
import { harness as editorHarness, press } from "./support/formationEditorHarness.mjs";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const text = (node) => node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node)
  : Array.isArray(node) ? node.map(text).join("") : text(node.props?.children);
const english = (h) => h.load("src/i18n/tx.ts").setTxLocale("en");

test("txList：中文用顿号，英文用逗号加空格", () => {
  const h = harness();
  const { txList, setTxLocale } = h.load("src/i18n/tx.ts");
  assert.equal(txList([2, 4]), "2、4");
  assert.equal(txList(["甲", "乙", "丙"]), "甲、乙、丙");
  assert.equal(txList([7]), "7");
  assert.equal(txList([]), "");
  setTxLocale("en");
  assert.equal(txList([2, 4]), "2, 4");
  assert.equal(txList([1, 2, 5]), "1, 2, 5");
});

test("改错条：几个人编号没把握的那句，英文里编号用逗号隔开", () => {
  const h = harness(undefined, { editor: { currentTime: 30 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const props = { expectedPeople: 4, correctionCount: 0, onSwap: () => true, doubtful: [2, 4] };
  assert.match(text(h.render(bar, props)), /2、4 号编号没把握，看一眼；不对就点两个人对调/);
  assert.match(text(h.render(bar, { ...props, onAddNaming: async () => null })), /2、4 号没把握：点两人对调，或补点名/);
  english(h);
  const plain = text(h.render(bar, props));
  assert.match(plain, /No\. 2, 4: number uncertain, take a look; if wrong, tap two people to swap/);
  assert.doesNotMatch(plain, /、/);
  const withNaming = text(h.render(bar, { ...props, onAddNaming: async () => null }));
  assert.match(withNaming, /Not sure about No\. 2, 4: swap two people, or tap everyone here/);
  assert.doesNotMatch(withNaming, /、/);
  // 挤到一起过的那几句本来就走 tx("、")：一并守住。
  const crowd = text(h.render(bar, { ...props, doubtful: [1, 2, 4], doubtEvents: [{ time: 12, dancers: [2, 4] }], onSeek() {} }));
  assert.doesNotMatch(crowd, /、/);
});

// 2026-12-25：时间改成起止两个框以后，「晚于 A、早于 B」那句没有了，换成各说一头的两句。英文里照样不能带中文标点。
test("队形时间伸进了前后队形：英文里那句话不带顿号和全角标点", () => {
  const formation = (id, videoTime) => ({ formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isManuallyEdited: true, isAIGenerated: false });
  const setup = () => {
    const h = editorHarness({ screen: true, liveEditor: true, extendedRouter: true });
    h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", 20) });
    h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", 40) });
    h.render();
    return h;
  };
  const alertAfterBadEnd = (h) => {
    // 按钮上的字随语言变，按队形名找「切换到队形 2」。
    press(h, h.nodes().find(n => / 2\D+f2$/.test(n.props.accessibilityLabel ?? "")).props.accessibilityLabel);
    const inputs = () => h.nodes().filter(n => n.type === "TextInput");
    // 手机排版里时间先是一个小块，点开才有输入框（2026-12-23 走查后改的）；小块上的字也随语言变，两种都认。
    if (!inputs().length) press(h, h.nodes().find(n => ["修改队形时间", "Change formation time"].includes(n.props.accessibilityLabel)).props.accessibilityLabel);
    assert.deepEqual(inputs().map(n => n.props.value), ["0:20", "0:37"], "队形 2 的起止两个框");
    inputs()[1].props.onChangeText("0:50"); h.render();
    inputs()[1].props.onSubmitEditing(); h.render();
    return h.nodes().filter(n => n.props.accessibilityRole === "alert").map(n => text(n)).join(" ");
  };
  assert.match(alertAfterBadEnd(setup()), /最晚只能到 0:40：下一个队形从那时开始。/);
  const h = setup();
  english(h);
  const shown = alertAfterBadEnd(h);
  assert.match(shown, /It can end at 0:40 at the latest: the next formation starts then\./);
  assert.doesNotMatch(shown, /[、：。，（）]/);
});
