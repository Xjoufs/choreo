import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness as editorHarness, press, tap } from "./support/formationEditorHarness.mjs";

// 队形编辑页（用户走查 8 号报告）的行为回归。
// 复用 formationEditorGestures 的宿主适配层：真实的页面组件、hook 与 reducer，
// 只有 React 调度、原生宿主、路由和播放器状态是替身。
const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());
// 这一组用例要读写播放器状态，路由也要能返回上一页。
const harness = (options = {}) => editorHarness({ liveEditor: true, extendedRouter: true, ...options });

const byLabel = (h, label) => h.nodes().find(n => n.props.accessibilityLabel === label);
/** 屏幕上真的那一块；公共组件（Button、Chip）自己那一层也带着同一个 testID，不算。 */
const byTestId = (h, testID) => h.nodes().find(n => typeof n.type === "string" && n.props.testID === testID);
const editorNode = h => h.nodes().find(n => n.type === "FormationEditor");
const flatText = value => Array.isArray(value) ? value.map(flatText).join("") : typeof value === "string" || typeof value === "number" ? String(value) : "";
const texts = h => h.nodes().filter(n => n.type === "Text").map(n => flatText(n.props.children)).filter(Boolean);
const alertsShown = h => h.nodes().filter(n => n.props.accessibilityRole === "alert").map(n => flatText(n.props.children));
const formation = (id, name, videoTime, dancers = [{ id: 1, name: "1", x: 50, y: 50 }], extra = {}) => ({
  formationId: id, name, videoTime, dancers, isManuallyEdited: true, isAIGenerated: false, ...extra,
});
const withVideo = (h, duration = 60) => { h.state.videoInfo = { uri: "file:///clip.mp4", duration, width: 1920, height: 1080 }; h.state.videoStatus = "loaded"; h.render(); };
const times = h => h.state.choreography.formations.map(f => f.videoTime);
/** 舞台上方那条提示前面的图标：绿勾只给真的做成了的（盲审第十轮 2.5）。 */
const noticeIcon = h => h.nodes(editorNode(h).props.stageNotices).find(n => n.type === "Feather")?.props.name;
const confirmLastAlert = (h, style = "destructive") => { h.alerts.at(-1)[2].find(button => button.style === style).onPress?.(); h.render(); };

/* ── 1. 对着视频排 ─────────────────────────────────────── */

test("可播放视频以小窗与舞台同屏显示，可以收起；没有视频时不出现", () => {
  const h = harness({ screen: true });
  assert.equal(h.nodes().some(n => n.type === "VideoPanel"), false, "没有视频时不显示视频区");
  assert.equal(byLabel(h, "展开视频参考") ?? byLabel(h, "收起视频参考"), undefined, "没有视频时不给展开入口");

  withVideo(h);
  const panel = h.nodes().find(n => n.type === "VideoPanel");
  assert.ok(panel, "有可播放视频时默认与舞台同屏");
  assert.equal(panel.props.variant, "compact");
  assert.ok(editorNode(h), "舞台仍在同一屏");
  assert.equal(h.nodes().some(n => n.type === undefined && n.props.animationType), false, "不再用全屏 Modal 盖住舞台");

  h.editorActions.length = 0;
  press(h, "收起视频参考");
  assert.equal(h.nodes().some(n => n.type === "VideoPanel"), false);
  assert.ok(h.editorActions.some(a => a.type === "SET_PLAYING" && a.payload === false), "收起时先暂停");
  press(h, "展开视频参考");
  assert.ok(h.nodes().some(n => n.type === "VideoPanel"));
});

/* ── 2. 在中间插入队形 ─────────────────────────────────── */

test("有视频时在视频当前时刻插入队形：按时间排到中间，复制当前站位，可撤销", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20, [{ id: 1, name: "1", x: 70, y: 70 }]) });
  withVideo(h);
  const past = h.state.formationEditHistoryPast.length;
  h.editorState.currentTime = 8;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 8, 20], "新队形插在两个已有队形之间");
  const created = h.state.choreography.formations[1];
  assert.deepEqual(created.dancers, [{ id: 1, name: "1", x: 50, y: 50 }], "复制当前队形的站位");
  assert.equal(created.isManuallyEdited, true);
  assert.equal(h.routes.at(-1).params.formationId, created.formationId, "打开新插入的队形");
  assert.equal(h.state.selectedFormationId, created.formationId);
  assert.equal(h.state.formationEditHistoryPast.length, past + 1, "一次插入是一步撤销");
  editorNode(h).props.onUndo(); h.render();
  assert.deepEqual(times(h), [0, 20]);
});

// 2026-12-23 盲审 2.5：中间插了一个队形以后，页头写「队形 3 / 4」，标签和名字却还叫「队形 2 · 一排」。
test("中间插入队形后，自动名里的编号跟着位置走：标签、名字、删除提示都和「队形 N / 总数」是同一个数", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "队形 2 · 一排", 20) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "队形 3 · 一列", 40) });
  withVideo(h);
  h.editorState.currentTime = 8;
  press(h, "添加队形");
  const strip = () => h.nodes(editorNode(h).props.formationStrip).filter(n => n.type === "Pressable").map(n => n.props.accessibilityLabel);
  assert.deepEqual(strip(), ["切换到队形 1：Manual", "切换到队形 2：队形 2 · 新加", "切换到队形 3：队形 3 · 一排", "切换到队形 4：队形 4 · 一列"]);
  assert.deepEqual(h.state.choreography.formations.map(f => f.name), ["Manual", "新队形 0:08", "队形 2 · 一排", "队形 3 · 一列"], "存着的名字不改写");
  press(h, "切换到队形 3：队形 3 · 一排");
  assert.equal(byLabel(h, "修改队形名称").props.accessibilityHint, "当前名称：队形 3 · 一排");
  assert.ok(h.nodes(byLabel(h, "修改队形名称")).some(n => n.type === "Text" && flatText(n.props.children) === "3 · 一排"), "地方窄，「队形」两个字不写，形状露得出来");
  assert.deepEqual(h.nodes(editorNode(h).props.formationStrip).filter(n => n.type === "Text").map(n => flatText(n.props.children)), ["1 · Manual", "2 · 新加", "3 · 一排", "4 · 一列"]);
  press(h, "删除这个队形");
  assert.match(h.alerts.at(-1)[1], /^删除“队形 3 · 一排”/);
  confirmLastAlert(h);
  assert.ok(texts(h).some(text => text === "已删除“队形 3 · 一排”"), `删除提示按删之前的位置叫它，实际：${texts(h).join(" | ")}`);
  assert.deepEqual(strip(), ["切换到队形 1：Manual", "切换到队形 2：队形 2 · 新加", "切换到队形 3：队形 3 · 一列"]);
});

// 盲审第九轮 3.3 / 4.25：打开一个队形，视频就停在它的时刻，点「添加」以前只会说「这个时刻已经有队形了」，
// 要人自己把视频拖进两个队形之间很窄的空档。站在一个队形上点「添加」，就加在它后面。
test("停在一个队形的时刻点“添加队形”：加在它后面，说清加在几秒", () => {
  for (const [time, expected] of [[0, [0, 4, 20]], [0.3, [0, 4, 20]], [19.6, [0, 20, 24]], [20.4, [0, 20, 24]], [20.5, [0, 20, 20.5]]]) {
    const h = harness({ screen: true });
    h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
    withVideo(h);
    h.editorState.currentTime = time;
    press(h, "添加队形");
    assert.deepEqual(times(h), expected, `停在 ${time}`);
    assert.deepEqual(alertsShown(h), []);
    const said = time === 20.5 ? /^已在 0:20.5 添加队形/ : time < 1 ? /^已加在“Manual”后面（0:04）/ : /^已加在“Second”后面（0:24）/;
    assert.ok(texts(h).some(text => said.test(text)), `t=${time} 实际：${texts(h).join(" | ")}`);
  }
});

test("后面那个挨得近：从正开着的这个的结尾借时间，说清改到几秒；撤销一次两件一起回去", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 10) });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 8 } });
  withVideo(h);
  h.editorState.currentTime = 0;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 8, 10]);
  const ranges = () => h.state.choreography.formations.map(f => [f.startTime, f.endTime]);
  assert.deepEqual(ranges()[0], [0, 8], "存着的还是人填的：新的挪走、删掉，它自己就回来");
  assert.ok(texts(h).some(text => /^已加在“Manual”后面（0:08），站位复制自“Second”，Manual 跟着改到 0:07 结束。这里只够站 1 秒/.test(text)), `实际：${texts(h).join(" | ")}`);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(times(h), [0, 10]);
  assert.deepEqual(ranges()[0], [0, 8]);
});

test("前一个只有两秒、借不出时间：不加，说清和谁挨得太近", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 2.5) });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 2 } });
  withVideo(h);
  h.editorState.currentTime = 0;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 2.5]);
  assert.ok(alertsShown(h).some(text => /“Manual”和“Second”挨得太近，中间放不下一个队形/.test(text)), `实际：${alertsShown(h).join(" | ")}`);
});

// 盲审第六轮 3.11：「这个时刻已经有队形」那条黄色报错不会自己走，撤销之后过了 4 秒多还盖着作品名和「队形 1 / 7」，也没有关闭按钮。
// 它不是「框里这个值要接着改」的报错：过几秒自己收起，做了下一步（撤销、重做）也收起。
test("点「添加」没加成的那句话过几秒自己收起，撤销时也收起", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 2.5) });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 2 } });
  withVideo(h);
  const refused = () => alertsShown(h).some(text => /挨得太近/.test(text));
  h.editorState.currentTime = 1;
  press(h, "添加队形");
  assert.ok(refused());
  h.flushLongPress(); h.render();
  assert.equal(refused(), false, "过几秒自己收起");
  // 这一页里改一步，再碰一次报错，然后撤销：报错跟着走。
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  press(h, "添加队形");
  assert.ok(refused());
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 50, "撤销照常生效");
  assert.equal(refused(), false, "做了别的操作，这句话不再挂着");
});

// 盲审第六轮 2.18：队形 1 把「到」改成 0:08，马上点「添加队形」，画面已经是队形 2，下面还写着「时间已改为 0:00–0:08」。
test("换到别的队形，上一个队形留下的提示不带过去；这次换队形自己的那一句留着", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  withVideo(h);
  const says = pattern => texts(h).some(text => pattern.test(text));
  typeTime(h, END, "0:08"); press(h, "确定队形时间");
  assert.ok(says(/时间已改为 0:00–0:08/));
  press(h, "切换到队形 2：Second");
  assert.equal(says(/时间已改为/), false, "这句说的是队形 1，不跟到队形 2 上");
  // 「添加」把人带到新队形：它自己的那一句要留着，说的就是眼前这个队形。
  h.editorState.currentTime = 30;
  press(h, "添加队形");
  assert.ok(says(/已在 0:30 添加队形/), texts(h).join(" | "));
  // 改完时间马上点「添加」：上一句换成这一句，不是两句都挂着，也不是留着上一句。
  typeTime(h, END, "0:40"); press(h, "确定队形时间");
  assert.ok(says(/时间已改为 0:30–0:40/));
  h.editorState.currentTime = 50;
  press(h, "添加队形");
  assert.equal(says(/时间已改为/), false);
  assert.ok(says(/已在 0:50 添加队形/));
  // 撤销刚才那一步：「已在 0:50 添加」说的队形已经没了，这句话不留着。
  editorNode(h).props.onUndo(); h.render();
  assert.equal(says(/已在 0:50 添加队形/), false, texts(h).join(" | "));
});

// 盲审第六轮 2.3：一个队形是从几秒到几秒的一段。视频停在别的队形站着的那段时间里点「添加」，最早是照加、那个队形的结束
// 被悄悄改早；后来改成拒绝；第九轮复查：播着停下来多半就停在这里，加在它后面，它的起止不动，说清加到了哪。
test("视频停在别的队形站着的那段时间里：加在它后面，它的起止不动", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime: 18, endTime: 26 } });
  withVideo(h);
  h.editorState.currentTime = 24;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 20, 28]);
  assert.deepEqual(alertsShown(h), []);
  assert.ok(texts(h).some(text => /^已加在“Second”后面（0:28）/.test(text)), `实际：${texts(h).join(" | ")}`);
  assert.deepEqual(h.state.choreography.formations.map(f => [f.startTime, f.endTime]).slice(0, 2), [[undefined, undefined], [18, 26]], "它的起止没有被动");
  // 拖到两个队形之间：就加在那一刻。
  h.editorState.currentTime = 12;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 12, 20, 28]);
});

test("INSERT_FORMATION 自己也拒绝重合时刻与不成立的时刻；视频结束之后的时刻照收", () => {
  const h = harness({ screen: true });
  h.state.videoInfo = { uri: "file:///clip.mp4", duration: 30 };
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  for (const time of [Number.NaN, -1, 0.49, 20.2]) {
    const before = h.state;
    h.dispatch({ type: "INSERT_FORMATION", payload: formation(`x-${time}`, "X", time) });
    assert.equal(h.state, before, `t=${time} 必须原样返回`);
  }
  h.dispatch({ type: "INSERT_FORMATION", payload: formation("mid", "Mid", 10) });
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f1", "mid", "f2"]);
  // 主人 2026-12-25：队形可以排到视频结束之后（以前比视频长度大的时刻一律不收）。
  h.dispatch({ type: "INSERT_FORMATION", payload: formation("coda", "Coda", 31) });
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f1", "mid", "f2", "coda"]);
});

// 主人 2026-12-25（盲审第六轮 2.1）：视频放完后还能接着加队形。视频停在末尾、末尾那一刻又有队形时，
// 以前只会报「这个时刻已经有队形」；现在新队形接在最后一个后面，排到视频之后。
test("视频停在末尾再点“添加队形”：接在最后一个队形后面，排到视频结束之后", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 29.8) });
  withVideo(h, 30);
  h.editorState.currentTime = 30;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 29.8, 33.8]);
  assert.deepEqual(alertsShown(h), [], "不报错");
  h.editorState.currentTime = 30;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 29.8, 33.8, 37.8]);
});

// 2026-11-25 盲审：新队形默认只比上一个晚 1 秒，手工项目的时间轴是凭空的 0:00–0:02，几乎每次都要手改。
// 改成晚 4 秒（常见速度下大约一个八拍），时间轴和同步播放里看得出先后。
test("没有视频时“添加队形”追加到末尾，默认比上一个晚 4 秒", () => {
  const h = harness({ screen: true });
  h.editorState.currentTime = 0;
  press(h, "添加队形");
  assert.deepEqual(times(h), [0, 4]);
});

// 2026-11-25 盲审：把 1 号从所有队形里删掉以后，新加的人从 7 号起编，1 号空着。
test("新加的舞者用最小的空编号", () => {
  const h = harness({ workspace: true, dancers: [1, 2, 3].map(id => ({ id, name: String(id), x: 20 * id, y: 50 })) });
  tap(h, 20, 50);
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: h.state.choreography.formations[0].dancers.filter(d => d.id !== 1) } });
  h.render();
  tap(h, 5, 5);
  press(h, "舞者"); press(h, "点舞台加人"); tap(h, 80, 80);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => d.id).sort(), [1, 2, 3]);
});

test("添加队形的入口在首屏，不在横向队形条里", () => {
  const h = harness({ screen: true });
  const strip = editorNode(h).props.formationStrip;
  assert.equal(h.nodes(strip).some(n => n.props.accessibilityLabel === "添加队形"), false);
  assert.ok(byLabel(h, "添加队形"));
});

/* ── 3. 删除队形、改队形名 ─────────────────────────────── */

test("编辑页里删除队形要确认，删除后打开相邻队形，撤销能恢复", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.render();
  press(h, "删除这个队形");
  assert.equal(h.alerts.length, 1, "删除前要确认");
  assert.equal(h.state.choreography.formations.length, 2, "确认前不删除");
  confirmLastAlert(h, "cancel");
  assert.equal(h.state.choreography.formations.length, 2, "取消不删除");
  press(h, "删除这个队形");
  confirmLastAlert(h);
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f2"]);
  assert.equal(h.routes.at(-1).params.formationId, "f2", "删除后打开相邻队形");
  assert.equal(h.state.selectedFormationId, "f2");
  assert.equal(editorNode(h).props.undoEnabled, true, "删除可以撤销");
  press(h, "撤销这次修改");
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f1", "f2"]);
  assert.equal(h.routes.at(-1).params.formationId, "f1", "撤销后回到被删的队形");
});

// 2026-11-23 盲审：以前删掉最后一个队形会被送到「准备舞蹈视频」页，编辑页和撤销都没了，舞者和名字找不回来。
test("最后一个队形删不掉：说明原因，队形和舞者都还在，人留在编辑页", () => {
  const h = harness({ screen: true });
  press(h, "删除这个队形");
  assert.equal(h.alerts.length, 1, "要告诉用户为什么没删");
  const [title, message, buttons] = h.alerts.at(-1);
  assert.match(title + message, /最后一个队形/);
  assert.equal((buttons ?? []).some((button) => button.style === "destructive"), false, "没有删除这个选项");
  (buttons ?? []).forEach((button) => button.onPress?.());
  assert.equal(h.state.choreography.formations.length, 1);
  assert.equal(h.state.choreography.formations[0].dancers.length, 1);
  assert.equal(h.routes.some((route) => route.dismissTo), false, "不离开编辑页");
});

test("编辑页里可以改队形名，空名字不生效，改名可撤销", () => {
  const h = harness({ screen: true });
  press(h, "修改队形名称");
  const input = () => byLabel(h, "队形名称");
  assert.ok(input(), "需要一个名称输入框");
  assert.equal(input().props.value, "Manual");
  input().props.onChangeText("   "); h.render();
  press(h, "保存队形名称");
  assert.equal(h.state.choreography.formations[0].name, "Manual");
  assert.equal(h.state.formationEditHistoryPast.length, 0);
  press(h, "修改队形名称");
  input().props.onChangeText("  副歌 V 字 "); h.render();
  press(h, "保存队形名称");
  assert.equal(h.state.choreography.formations[0].name, "副歌 V 字");
  assert.equal(input(), undefined, "保存后收起输入框");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations[0].name, "Manual");
});

// 盲审第八轮 4.9：英文界面里标题写「Formation 1」，点铅笔弹出来的框里是中文「队形 1」。中文界面里序号也对不上：标题「3 · 一排」，框里「队形 2 · 一排」。
test("改名框里的字和标题一致；原样存回去不算起了名字", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "队形 5 · 一排", 20) });
  h.render(); press(h, "切换到队形 2：队形 2 · 一排");
  const input = () => byLabel(h, "队形名称");
  press(h, "修改队形名称");
  assert.equal(input().props.value, "队形 2 · 一排", "序号跟着位置走");
  const depth = h.state.formationEditHistoryPast.length;
  press(h, "保存队形名称");
  assert.equal(h.state.choreography.formations[1].name, "队形 5 · 一排", "没改字就不存，还是自动名");
  assert.equal(h.state.formationEditHistoryPast.length, depth, "也不多一步撤销");
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en"); h.render();
  press(h, "Rename formation");
  assert.equal(byLabel(h, "Formation name").props.value, "Formation 2 · row");
  setTxLocale("zh");
});

// 2026-12-24 盲审第二轮：切换队形时舞台、工具条整块空一帧，下一帧视频变黑、舞台按没量过的大小闪一下。
// 原因是换队形用 replace 换了一页（整页重建），而且选中的队形被来回改了一次。
test("换队形原地换：页面参数晚一拍到，舞台也不拆，选中的队形不被改回去", () => {
  const h = harness({ screen: true, lazyRoute: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 10) });
  h.render();
  const stage = () => editorNode(h);
  assert.ok(stage(), "进来时舞台在");
  press(h, "切换到队形 2：Second");
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "f2" } }, "只改这一页的参数");
  assert.equal(h.state.selectedFormationId, "f2");
  assert.ok(stage(), "页面参数还没到：舞台照样画着");
  h.render(); h.render();
  assert.equal(h.state.selectedFormationId, "f2", "没有被改回旧队形");
  assert.ok(stage());
  h.flushRoute(); h.render(); h.render();
  assert.equal(h.state.selectedFormationId, "f2");
  assert.ok(stage());
  assert.equal(byLabel(h, "切换到队形 2：Second").props.accessibilityState.selected, true);
});

/* ── 8. 时间输入 ───────────────────────────────────────── */

// 2026-12-23：手机上时间平时是名字行里的一个小按钮（省一整行给舞台），点开才是输入框；改成功或没改就离开，都收回去。
// 2026-12-25（Winter：「一个队形应该是多少秒到多少秒，这不是摆pose，是在队形里跳舞」）：时间是起止两个框，写进 startTime / endTime。
const START = "队形开始时间（分:秒）";
const END = "队形结束时间（分:秒）";
const openTime = h => { if (!byLabel(h, START)) press(h, "修改队形时间"); };
const spanOf = (h, id) => { const found = h.state.choreography.formations.find(f => f.formationId === id); return [found.startTime, found.endTime]; };
const typeTime = (h, label, value) => { openTime(h); byLabel(h, label).props.onChangeText(value); h.render(); };
/** 离开输入框：先失焦，等那一小会儿过去（两个框之间来回点不算离开）。 */
const leaveTime = (h, label) => { byLabel(h, label).props.onBlur(); h.flushLongPress(); h.render(); };

test("队形时间是「从几秒到几秒」：两个框按“分:秒”显示和输入，也认纯秒数；成功后有反馈", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  assert.equal(byLabel(h, START), undefined, "手机上输入框平时不占地方");
  assert.equal(byLabel(h, "修改队形时间").props.accessibilityHint, "当前时间：2:14.5–2:15.5", "写的是这一段的起止，和别处一样按分:秒");
  assert.ok(h.nodes(byLabel(h, "修改队形时间")).some(n => n.type === "Text" && flatText(n.props.children) === "2:14–2:15"), "小按钮上写整秒的起止");
  openTime(h);
  assert.equal(byLabel(h, START).props.value, "2:14.5");
  assert.equal(byLabel(h, END).props.value, "2:15.5");
  const apply = (label, value) => { typeTime(h, label, value); press(h, "确定队形时间"); };
  apply(START, "1:05");
  assert.deepEqual(spanOf(h, "f2"), [65, 135.5], "只改了开始，结束原样");
  assert.equal(byLabel(h, START), undefined, "改好了输入框收回去");
  assert.ok(texts(h).some(text => /时间已改为 1:05–2:15.5/.test(text)), "应用成功要有反馈，写的是整段");
  assert.deepEqual(alertsShown(h), []);
  apply(START, "90.5");
  assert.deepEqual(spanOf(h, "f2"), [90.5, 135.5]);
  apply(START, "2：03.25");
  assert.deepEqual(spanOf(h, "f2"), [123.25, 135.5], "全角冒号也认");
  apply(END, "2:30");
  assert.deepEqual(spanOf(h, "f2"), [123.25, 150], "只改结束，开始原样（没被悄悄取整）");
  for (const bad of ["1:75", "1:2:3", ":", "1:", "abc", "-0:30"]) {
    apply(START, bad);
    assert.deepEqual(spanOf(h, "f2"), [123.25, 150], `${bad} 不应生效`);
    assert.ok(alertsShown(h).some(text => /没看懂开始时间/.test(text)), `${bad} 需要可见提示，说的是哪个框`);
    assert.ok(byLabel(h, START), "点了「确定」没改成：框留着接着改");
  }
  typeTime(h, START, "2:03.25");
  apply(END, "abc");
  assert.ok(alertsShown(h).some(text => /没看懂结束时间/.test(text)));
  apply(END, "2:00");
  assert.ok(alertsShown(h).some(text => /结束（2:00）要比开始（2:03.25）晚。/.test(text)), "结束不晚于开始：说出两个数");
  assert.deepEqual(spanOf(h, "f2"), [123.25, 150]);
  assert.ok(!texts(h).some(text => /相邻过渡需复核/.test(text)), "不再出现内部术语");
});

test("起止不能和别的队形重叠：手工队形前后都能排，说的是和谁撞上了；结束伸得太长说最晚到哪儿", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20, undefined, { startTime: 20, endTime: 25 }) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Third", 40) });
  h.render();
  press(h, "切换到队形 3：Third");
  typeTime(h, START, "0:22"); press(h, "确定队形时间");
  // 0:20 以前是空着的，填 0:10 就能排过去：说「最早只能从 0:25 开始」是错的。
  assert.ok(alertsShown(h).some(text => /和“Second”（0:20–0:25）撞上了。换一段空着的时间，排在它前面或后面都行。/.test(text)), alertsShown(h).join(" | "));
  assert.equal(spanOf(h, "f3")[0], undefined);
  // 盲审第七轮 4.22：没存上的时间换队形时要说一声，不能一声不响就没了；第十轮 2.8 起先停在这一页说，再点一次才换。
  press(h, "切换到队形 2：Second");
  assert.equal(h.state.selectedFormationId, "f3");
  assert.deepEqual(alertsShown(h), ["这段时间和“Second”（0:20–0:25）撞上了。再点一次就不改了。"]);
  press(h, "切换到队形 2：Second");
  assert.equal(h.state.selectedFormationId, "f2");
  typeTime(h, END, "0:45"); press(h, "确定队形时间");
  assert.ok(alertsShown(h).some(text => /最晚只能到 0:40：下一个队形从那时开始。/.test(text)), alertsShown(h).join(" | "));
  assert.deepEqual(spanOf(h, "f2"), [20, 25]);
  press(h, "不改时间了");
  // 主人 2026-12-25（盲审第六轮 2.1）：队形可以排到视频结束之后。以前结束一过视频长度就报「超出了视频长度」。
  press(h, "切换到队形 3：Third");
  withVideo(h, 60);
  typeTime(h, END, "1:10"); press(h, "确定队形时间");
  assert.deepEqual(alertsShown(h), [], "不拦");
  assert.deepEqual(spanOf(h, "f3"), [40, 70]);
});

// 刚加的手工队形是「0:24–0:25」这样推算出来的一小段。想把它挪到 0:30，只改开始就该成：结束跟着走，不先拦一次。
test("只把开始改到原来的结束之后：整段往后挪，长度不变；放不下就缩短，给走到下一个队形留出时间", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20, undefined, { startTime: 20, endTime: 25 }) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Third", 40) });
  h.render();
  press(h, "切换到队形 3：Third");
  typeTime(h, START, "1:00"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [60, 61], "最后一个队形：整段挪过去");
  assert.ok(texts(h).some(text => /时间已改为 1:00–1:01/.test(text)), "反馈里写出整段，看得到结束也跟着走了");
  press(h, "切换到队形 2：Second");
  typeTime(h, START, "0:30"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [30, 35], "中间的队形：放得下就原样挪");
  typeTime(h, START, "0:58"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [58, 59], "放不下：下一个队形 1:00 开始，留 1 秒走过去，不顶到它开始的那一刻");
  typeTime(h, START, "1:00"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [58, 59], "开始正好是下一个队形开始的那一刻：不改");
  assert.ok(alertsShown(h).some(text => /和“Third”（1:00–1:01）撞上了/.test(text)), alertsShown(h).join(" | "));
  press(h, "不改时间了");
  // 结束框自己动过，就照写的来，不替人挪。
  typeTime(h, START, "0:59.5"); typeTime(h, END, "0:59.2"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [58, 59]);
  assert.ok(alertsShown(h).some(text => /结束（0:59.2）要比开始（0:59.5）晚。/.test(text)), alertsShown(h).join(" | "));
});

// 2026-12-25 盲审第八轮 4.1 之后手工队形可以换先后：往后挪时结束跟着走，往前挪到别的队形前面也一样，不用先挨一句「不能」再去改结束。
test("只把开始改到前面队形的前面：整段挪过去，说一声现在是第几个；撤销回到原来的位置", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20, undefined, { startTime: 20, endTime: 25 }) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Third", 40, undefined, { startTime: 40, endTime: 44 }) });
  h.render();
  press(h, "切换到队形 3：Third");
  typeTime(h, START, "0:10"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [10, 14]);
  assert.ok(texts(h).some(text => /时间已改为 0:10–0:14，现在是第 2 个队形/.test(text)), texts(h).join(" | "));
  assert.ok(byLabel(h, "切换到队形 2：Third"));
  editorNode(h).props.onUndo(); h.render();
  assert.deepEqual(spanOf(h, "f3"), [40, 44]);
  typeTime(h, START, "0:17"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [17, 19], "放不下：留 1 秒走到后一个队形");
  // 落在前一个队形站着的那段里：照旧说最早能从几点开始。
  typeTime(h, START, "0:22"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [17, 19]);
  assert.ok(alertsShown(h).length > 0);
  press(h, "不改时间了");
  // 空不出 1 秒：留一半。只剩一点点也不能塌成 0 秒。
  typeTime(h, START, "0:19"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [19, 19.5]);
  // 盲审第九轮复查：结束是替人缩短的，只说「时间已改为」看不出这里只站半秒。
  assert.ok(texts(h).some(text => /^时间已改为 0:19–0:19.5.*。这里只够站 0.5 秒，想久一点就把旁边的队形让开些$/.test(text)), texts(h).join(" | "));
  typeTime(h, START, "0:19.9"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f3"), [19.9, 20]);
});

// 盲审第九轮 1.11 / 3.2 / 2.11 / 3.5。识别出来的队形：站定段来自识别结果，只能在前后两个之间改。
const recognisedPiece = () => {
  const h = harness({ screen: true });
  const at = (id, x) => [{ id: 1, name: "1", x, y: 50 }, { id: 2, name: "2", x: x + 20, y: 50 }].map(d => ({ ...d }));
  const cards = [["f1", 0, 5.2, 20], ["f2", 6.8, 12.2, 40], ["f3", 13.8, 19.1, 60]];
  h.state.choreography = { ...h.state.choreography, formations: cards.map(([id, start, end, x], i) =>
    ({ ...formation(id, `队形 ${i + 1} · 一排`, (start + end) / 2), dancers: at(id, x) })) };
  h.state.autoAnalysis = { applicationStatus: "applied", formations: [], frames: [], formationTransitions: [],
    segments: cards.map(([id, startTime, endTime]) => ({ linkedFormationId: id, startTime, endTime })) };
  h.render();
  return h;
};

test("开始填得比下一个队形还晚：说错的是开始，光标留在开始那一格", () => {
  const h = recognisedPiece();
  press(h, "切换到队形 2：队形 2 · 一排");
  typeTime(h, START, "0:16"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [undefined, undefined]);
  assert.ok(alertsShown(h).some(text => /开始（0:16）太晚了：下一个队形 0:13.8 就开始了。/.test(text)), alertsShown(h).join(" | "));
  // 真的是结束伸得太长：照旧说结束最晚到哪儿。
  press(h, "不改时间了");
  typeTime(h, END, "0:15"); press(h, "确定队形时间");
  assert.ok(alertsShown(h).some(text => /最晚只能到 0:13.8/.test(text)), alertsShown(h).join(" | "));
});

test("改时间动到了别的，提示里说清：自己最后 1 秒留给走位；前一个队形跟着改到几秒", () => {
  const h = recognisedPiece();
  press(h, "切换到队形 2：队形 2 · 一排");
  typeTime(h, END, "0:13.8"); press(h, "确定队形时间");
  assert.deepEqual(spanOf(h, "f2"), [6.8, 13.8], "存的是人填的");
  assert.ok(texts(h).some(text => text === "时间已改为 0:06.8–0:12.8，最后 1 秒留给大家走到下一个队形"), texts(h).join(" | "));
  assert.equal(noticeIcon(h), "check-circle");
  // 再填一次同样的：没有新的改动，把为什么是 0:12.8 再说一遍。
  const steps = h.state.formationEditHistoryPast.length;
  typeTime(h, END, "0:13.8"); press(h, "确定队形时间");
  assert.equal(h.state.formationEditHistoryPast.length, steps);
  assert.ok(texts(h).some(text => text === "时间还是 0:06.8–0:12.8，最后 1 秒留给大家走到下一个队形"), texts(h).join(" | "));
  assert.equal(noticeIcon(h), "info", "什么都没变，不打勾（盲审第十轮 2.5）");
  press(h, "切换到队形 3：队形 3 · 一排");
  typeTime(h, START, "0:15"); press(h, "确定队形时间");
  assert.ok(texts(h).some(text => text === "时间已改为 0:15–0:19.1，队形 2 跟着改到 0:13.8 结束"), texts(h).join(" | "));
});

// 第九轮合并后复查：站在队形 2 点「添加」，它让出 1 秒；又把新的删掉，它停在让出后的时间，播放时大家比视频早走，用户没改过它。
test("加了又删：前一个队形让出去的时间自己回来，提示里说一声；它自己改过的时间不动", () => {
  const h = recognisedPiece();
  press(h, "切换到队形 2：队形 2 · 一排");
  withVideo(h);
  h.editorState.currentTime = 9;
  press(h, "添加队形");
  assert.ok(texts(h).some(text => /队形 2 跟着改到 0:10.8 结束/.test(text)), texts(h).join(" | "));
  assert.deepEqual(spanOf(h, "f2"), [undefined, undefined], "只是画的时候让，存着的不改");
  const added = h.state.choreography.formations[2];
  press(h, "删除这个队形"); confirmLastAlert(h);
  assert.equal(h.state.choreography.formations.length, 3);
  assert.equal(h.state.choreography.formations[1].videoTime, 9.5);
  assert.ok(texts(h).some(text => /^已删除“队形 3.*”，队形 2 的时间改回来了$/.test(text)), texts(h).join(" | "));
  editorNode(h).props.onUndo(); h.render();
  assert.ok(h.state.choreography.formations.some(f => f.formationId === added.formationId), "撤销删除");
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime: 7, endTime: 10 } });
  h.dispatch({ type: "DELETE_FORMATION", payload: added.formationId });
  assert.deepEqual(spanOf(h, "f2"), [7, 10], "人自己改过的不动");
});

// 第九轮合并后复查：队形 2 的结束填到 0:13.8，页面上写 0:12.8（让出 1 秒走位）；队形 3 想从 0:13 开始，被说「前一个队形站到 0:13.8」，这个数哪里也找不到。
test("拦在前一个队形让出走位之前的结束上：说清它填的是几秒、最后多少留给走位", () => {
  const h = recognisedPiece();
  press(h, "切换到队形 2：队形 2 · 一排");
  typeTime(h, END, "0:13.8"); press(h, "确定队形时间");
  press(h, "切换到队形 3：队形 3 · 一排");
  typeTime(h, START, "0:13"); press(h, "确定队形时间");
  assert.ok(alertsShown(h).includes("“队形 2”的结束填的是 0:13.8（最后 1 秒留给走位）。想更早开始，先把它的结束改早。"), alertsShown(h).join(" | "));
});

test("纯手工延长时可预览顺延、取消、一次撤销和重做，保留后续间隔及自定名称", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 5 } });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "副歌", 5, undefined, {startTime: 5, endTime: 8}) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "新队形 0:10", 10, undefined, {nameEdited: true}) });
  h.render();
  const before = h.state.choreography.formations;
  const steps = h.state.formationEditHistoryPast.length;
  typeTime(h, END, "0:07");
  press(h, "顺延后续队形");
  assert.match(h.alerts.at(-1)[1], /2 个队形.*3 秒.*0:08.*0:13/);
  confirmLastAlert(h, "cancel");
  assert.deepEqual(h.state.choreography.formations, before);
  typeTime(h, END, "0:07");
  press(h, "顺延后续队形");
  h.alerts.at(-1)[2].find(button => button.text === "顺延").onPress(); h.render();
  const after = h.state.choreography.formations;
  assert.equal(h.state.formationEditHistoryPast.length, steps + 1);
  assert.deepEqual(after.map(f => [f.startTime, f.endTime]), [[0, 8], [8, 11], [undefined, undefined]]);
  assert.deepEqual(times(h).slice(1), [8, 13]);
  assert.equal(after[2].name, "新队形 0:10");
  editorNode(h).props.onUndo(); h.render();
  assert.deepEqual(h.state.choreography.formations, before);
  editorNode(h).props.onRedo(); h.render();
  assert.deepEqual(h.state.choreography.formations, after);
});

test("320 宽的手工时间行省略第一个前缀，保留完整输入标签、顺延和取消", () => {
  for (const windowSize of [{width:320,height:780}, {width:568,height:320}]) {
    const h = harness({ screen: true, windowSize });
    h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 2 } });
    h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "副歌", 8) }); h.render();
    typeTime(h, END, "0:04");
    assert.ok(byLabel(h, START) && byLabel(h, END) && byLabel(h, "顺延后续队形") && byLabel(h, "不改时间了"));
    assert.ok(!texts(h).includes("从") && texts(h).includes("到"));
  }
});

test("取消顺延会放弃时间草稿，失焦与离开都不会触发单卡保存", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 2 } });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "副歌", 8) });
  h.render();
  const steps = h.state.formationEditHistoryPast.length;
  typeTime(h, END, "0:04");
  byLabel(h, END).props.onFocus(); byLabel(h, END).props.onBlur();
  press(h, "顺延后续队形");
  h.flushLongPress(); h.render();
  assert.deepEqual(spanOf(h, "f1"), [0, 2]);
  confirmLastAlert(h, "cancel");
  assert.equal(byLabel(h, END).props.value, "0:02");
  leaveTime(h, END);
  assert.equal(h.state.formationEditHistoryPast.length, steps);
  assert.deepEqual(spanOf(h, "f1"), [0, 2]);
});

test("确定延长不连推，有视频或缺片、识别段、过期的顺延请求都不能改动时间", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 2 } });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "副歌", 8) });
  h.render();
  typeTime(h, END, "0:04");
  assert.ok(byLabel(h, "顺延后续队形"));
  press(h, "确定队形时间");
  assert.equal(times(h)[1], 8);
  assert.deepEqual(spanOf(h, "f1"), [0, 4]);
  typeTime(h, END, "0:06");
  press(h, "顺延后续队形");
  const callback = h.alerts.at(-1)[2].find(button => button.text === "顺延").onPress;
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "尾声", 12) }); h.render();
  const after = h.state.choreography.formations;
  callback(); h.render();
  assert.deepEqual(h.state.choreography.formations, after);
  for (const extra of [{videoMetadata: {duration: 50}}, {videoInfo: {uri: "file:///test.mp4", duration: 50}},
    {autoAnalysis: {segments: [{linkedFormationId:"f2",startTime:8,endTime:9}]}}]) {
    Object.assign(h.state, {videoMetadata:null, videoInfo:null, autoAnalysis:null}, extra); h.render();
    typeTime(h, END, "0:06");
    assert.equal(byLabel(h, "顺延后续队形"), undefined);
    h.dispatch({type:"SET_FORMATION_RANGE", payload:{formationId:"f1", startTime:0, endTime:6}, shiftFollowing:after});
    assert.deepEqual(h.state.choreography.formations, after);
  }
});

// 盲审第十轮 2.2：桥段想排到副歌前面，两边互相挡着，先改哪一个都被拒绝，照提示先把副歌的结束改早也没有用。
test("想排到紧挨着的手工队形前面：问要不要对调先后，答应了一步改两个；不答应什么都不动", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 8, endTime: 24 } });
  for (const [id, name, start, end] of [["f2", "副歌", 24, 40], ["f3", "桥段", 40, 52], ["f4", "最后副歌", 52, 70]]) {
    h.dispatch({ type: "ADD_FORMATION", payload: formation(id, name, start) });
    h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: id, startTime: start, endTime: end } });
  }
  h.render();
  press(h, "切换到队形 3：桥段");
  const steps = h.state.formationEditHistoryPast.length;
  // 只改开始：长短照现在的，不用再去改结束。
  typeTime(h, START, "0:24"); press(h, "确定队形时间");
  assert.deepEqual(h.alerts.at(-1).slice(0, 2), ["两个队形对调先后？", "“桥段”改到 0:24–0:35，“副歌”就要挪到 0:36–0:51。"]);
  confirmLastAlert(h, "cancel");
  assert.equal(h.state.formationEditHistoryPast.length, steps, "不答应就不动");
  assert.equal(alertsShown(h).length, 1, "为什么改不成还写在框下面");
  press(h, "确定队形时间");
  h.alerts.at(-1)[2].find(button => button.text === "对调").onPress(); h.render();
  assert.deepEqual(h.state.choreography.formations.map(f => [f.name, f.startTime, f.endTime]), [["Manual", 8, 24], ["桥段", 24, 36], ["副歌", 36, 52], ["最后副歌", 52, 70]]);
  assert.equal(h.state.formationEditHistoryPast.length, steps + 1, "撤销一次两个一起回去");
  assert.ok(texts(h).some(text => /^时间已改为 0:24–0:35，现在是第 2 个队形，最后 1 秒留给大家走到下一个队形，副歌跟着改到 0:36–0:51/.test(text)), texts(h).join(" | "));
  editorNode(h).props.onUndo(); h.render();
  // 从前面那个往后挪也一样：照页面上写着的「桥段 0:40–0:51」填 0:51，就问（盲审第十轮复查）。
  press(h, "切换到队形 2：副歌");
  typeTime(h, START, "0:36"); typeTime(h, END, "0:51"); press(h, "确定队形时间");
  assert.equal(h.alerts.at(-1)[1], "“副歌”改到 0:36–0:51，“桥段”就要挪到 0:24–0:35。");
  confirmLastAlert(h, "cancel");
  // 填得太长：挡住的是再后面那个，说它，不说「最晚只能到 0:40」。照着改成 0:52 就问了。
  const before = h.alerts.length;
  typeTime(h, END, "0:56"); press(h, "确定队形时间");
  assert.equal(h.alerts.length, before);
  assert.deepEqual(alertsShown(h), ["最晚只能到 0:52：“最后副歌”从那时开始。"]);
  typeTime(h, END, "0:52"); press(h, "确定队形时间");
  h.alerts.at(-1)[2].find(button => button.text === "对调").onPress(); h.render();
  assert.deepEqual(h.state.choreography.formations.map(f => [f.name, f.startTime, f.endTime]), [["Manual", 8, 24], ["桥段", 24, 36], ["副歌", 36, 52], ["最后副歌", 52, 70]]);
  // 对调也放不下（越过了两个）：说清先怎么办，不说「把它的结束改早」。
  press(h, "切换到队形 4：最后副歌");
  const asked = h.alerts.length;
  typeTime(h, START, "0:24"); typeTime(h, END, "0:30"); press(h, "确定队形时间");
  assert.equal(h.alerts.length, asked);
  assert.ok(alertsShown(h).some(text => text === "“桥段”站在这里（0:24–0:35）。想排到它前面，先把它挪到一段空着的时间。"), alertsShown(h).join(" | "));
});

test("插在第一段后面，最近的第一张优先于正在编辑的第三张", () => {
  const h = recognisedPiece();
  press(h, "切换到队形 3：队形 3 · 一排");
  withVideo(h);
  h.editorState.currentTime = 3;
  press(h, "添加队形");
  assert.equal(h.state.choreography.formations[1].dancers[0].x, 20);
  assert.ok(texts(h).some(text => /已加在“队形 1”后面（0:04.8），队形 1 跟着改到 0:03.8 结束/.test(text)));
});

test("站位从排在后面的队形复制来：提示里的编号按加完以后的数，和下面的队形条对得上", () => {
  const h = recognisedPiece();
  withVideo(h);
  h.editorState.currentTime = 13.4;
  press(h, "添加队形");
  assert.equal(h.state.choreography.formations[2].dancers[0].x, 60);
  const strip = h.nodes(editorNode(h).props.formationStrip).filter(n => n.type === "Pressable").map(n => n.props.accessibilityLabel);
  assert.ok(strip.includes("切换到队形 4：队形 4 · 一排"), strip.join(" | "));
  assert.ok(texts(h).some(text => /站位复制自“队形 4”/.test(text)), texts(h).join(" | "));
});

test("长提示多留一会儿：谁的时间被改到几秒，别处不再说；短的照旧", () => {
  const h = recognisedPiece();
  const waited = (act) => { h.waits.length = 0; act(); return h.waits.filter((ms) => ms >= 4000); };
  press(h, "切换到队形 2：队形 2 · 一排");
  withVideo(h);
  h.editorState.currentTime = 9;
  assert.deepEqual(waited(() => press(h, "添加队形")), [10_000], texts(h).join(" | "));
  assert.deepEqual(waited(() => { editorNode(h).props.onUndo(); h.render(); }), [4000], texts(h).join(" | "));
});

// 2026-12-25：检查编号页点「加队形」就是加好一个马上打开它。编辑页以前从打开那一刻起算，刚加错的队形「撤销」是灰的。
test("上一页刚加好这个队形就进来：那一步在这里能撤销，再往前的不行；只管这一次", () => {
  const h = harness({ screen: true, before: ({ dispatch, load }) => {
    dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
    dispatch({ type: "ADD_FORMATION", payload: formation("f2", "新队形 0:20", 20) });
    load("src/screens/editorEntryNotice.ts").markEditorEntryEdit();
  } });
  assert.equal(editorNode(h).props.undoEnabled, true);
  editorNode(h).props.onUndo(); h.render();
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f1"]);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[10, 10]]);
  assert.equal(editorNode(h).props.undoEnabled, false, "进来以前别的改动不归这一页撤");
  assert.equal(h.load("src/screens/editorEntryNotice.ts").takeEditorEntryEdit(), false);
});

// 2026-11-23 盲审：改了时间没点「应用」就去点别处，输入框里是新值，实际还是旧值，没有任何提示。
test("改完时间离开输入框就生效，不用再点“确定”；在两个框之间来回点不算离开", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  typeTime(h, START, "1:30");
  leaveTime(h, START);
  assert.deepEqual(spanOf(h, "f2"), [90, 135.5]);
  assert.equal(byLabel(h, START), undefined);
  openTime(h);
  leaveTime(h, START);
  assert.equal(byLabel(h, START), undefined, "点开没改就去点别处：输入框收回去，时间不变");
  assert.deepEqual(spanOf(h, "f2"), [90, 135.5]);
  // 整段往后挪：先写开始（这时比结束还晚），再点到结束框去写。中间那一下不能当成「改完了」来报错或存下。
  typeTime(h, START, "3:00");
  byLabel(h, START).props.onBlur(); byLabel(h, END).props.onFocus(); h.flushLongPress(); h.render();
  assert.deepEqual(spanOf(h, "f2"), [90, 135.5], "还在写，不存");
  assert.deepEqual(alertsShown(h), [], "还在写，不报错");
  assert.equal(byLabel(h, START).props.value, "3:00", "写了一半的开始留着");
  typeTime(h, END, "3:20");
  const undoDepth = h.state.formationEditHistoryPast.length;
  leaveTime(h, END);
  assert.deepEqual(spanOf(h, "f2"), [180, 200], "两个框都离开了：一次改成新的一段");
  assert.equal(h.state.formationEditHistoryPast.length, undoDepth + 1, "只占一步撤销");
});

// 2026-12-25 盲审第五轮 2.1：时间框里填了「abc」再去点别处，框里一直是「abc」、提示一直挂着，这个队形真正的时间哪儿都看不到；
// 切到别的队形再切回来还是这样。
test("填错了就离开：框里恢复成真正的时间，说一句为什么没改，过几秒自己收起", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  typeTime(h, START, "abc");
  leaveTime(h, START);
  assert.equal(spanOf(h, "f2")[0], undefined);
  assert.ok(alertsShown(h).some(text => /^时间没改：没看懂开始时间/.test(text)), alertsShown(h).join(" | "));
  assert.equal(byLabel(h, START), undefined, "输入框收回去");
  assert.equal(byLabel(h, "修改队形时间").props.accessibilityHint, "当前时间：2:14.5–2:15.5", "看到的是真正的时间");
  openTime(h);
  assert.equal(byLabel(h, START).props.value, "2:14.5", "再点开：框里是真正的时间，不是「abc」");
  press(h, "不改时间了");
  h.flushLongPress(); h.render();
  assert.deepEqual(alertsShown(h), [], "那句话过几秒自己收起");
  assert.ok(!texts(h).some(text => /时间已改为/.test(text)), "没改成就不说「已改好」");
});

test("点「确定」没改成的时间不跟到别的队形去：切走再切回来，框里是真正的时间", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  typeTime(h, START, "abc"); press(h, "确定队形时间");
  assert.ok(alertsShown(h).length > 0, "填错要有可见提示");
  assert.equal(byLabel(h, START).props.value, "abc", "点了确定没改成：留着等用户改");
  press(h, "不改时间了");
  assert.equal(byLabel(h, START), undefined);
  assert.deepEqual(alertsShown(h), [], "不改了，报错也一起收掉");
  typeTime(h, START, "abc"); press(h, "确定队形时间");
  press(h, "切换到队形 1：Manual");
  assert.match(alertsShown(h).join(" | "), /^没看懂开始时间。.*再点一次就不改了。$/, "先停下来说（盲审第十轮 2.8）");
  press(h, "切换到队形 1：Manual");
  assert.equal(h.state.selectedFormationId, "f1");
  assert.deepEqual(alertsShown(h), [], "已经说过了，不跟到别的队形上再说一遍");
  press(h, "切换到队形 2：Second");
  assert.deepEqual(alertsShown(h), [], "切回来不再挂着上次的报错");
  openTime(h);
  assert.equal(byLabel(h, START).props.value, "2:14.5");
});

test("刚写完时间就去点别的队形：先把时间存下再换，不看手快手慢", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  typeTime(h, START, "1:30");
  byLabel(h, START).props.onBlur();
  press(h, "切换到队形 1：Manual");
  assert.deepEqual(spanOf(h, "f2"), [90, 135.5], "还没等到那一小会儿过去就换了队形：时间也存下了");
  assert.equal(h.state.selectedFormationId, "f1");
});

// 2026-11-24 盲审：提示条、报错一出现，下面的视频和舞台就整体下移，手指正要点的人挪了位置。
test("手机上带视频时，提示和报错都浮着（报错在标题上、提示在舞台上方），不再把视频和舞台往下挤", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  withVideo(h);
  const meta = () => h.nodes().find(n => n.props.testID === "formation-meta");
  const inMeta = pattern => h.nodes(meta()).some(n => n.type === "Text" && pattern.test(flatText(n.props.children)));
  const floating = () => h.nodes().find(n => n.props.testID === "formation-floating-notices");
  const onTitle = () => h.nodes().find(n => n.props.testID === "formation-header-notices");
  typeTime(h, START, "abc"); press(h, "确定队形时间");
  assert.ok(alertsShown(h).length > 0);
  assert.equal(inMeta(/没看懂开始时间/), false, "报错不在排版流里");
  // 时间的报错盖在标题上（时间那一行的正上方），不交给编辑器摆到舞台上方去。
  assert.ok(onTitle() && h.nodes(onTitle()).some(n => /没看懂开始时间/.test(flatText(n.props.children))));
  assert.equal(floating(), undefined);
  typeTime(h, START, "0:05"); press(h, "确定队形时间");
  assert.equal(inMeta(/时间已改为/), false);
  assert.ok(h.nodes(floating()).some(n => /时间已改为 0:05–0:17/.test(flatText(n.props.children))));
  assert.equal(onTitle(), undefined, "改好了：标题上的报错收掉");
});

// 2026-12-24 盲审第三轮 1.18：没有视频的手工作品，提示和报错排在排版流里，一出现就把舞台挤小（SE 上 321 → 279）。
test("手机上没有视频时，提示和报错同样浮着，不把舞台挤小", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.render();
  const meta = () => h.nodes().find(n => n.props.testID === "formation-meta");
  const inMeta = pattern => h.nodes(meta()).some(n => n.type === "Text" && pattern.test(flatText(n.props.children)));
  const floating = () => h.nodes().find(n => n.props.testID === "formation-floating-notices");
  const onTitle = () => h.nodes().find(n => n.props.testID === "formation-header-notices");
  typeTime(h, START, "abc"); press(h, "确定队形时间");
  assert.equal(inMeta(/没看懂开始时间/), false, "报错不在排版流里");
  assert.ok(onTitle() && h.nodes(onTitle()).some(n => /没看懂开始时间/.test(flatText(n.props.children))));
  assert.equal(floating(), undefined);
  typeTime(h, START, "0:05"); press(h, "确定队形时间");
  assert.equal(inMeta(/时间已改为/), false);
  assert.ok(h.nodes(floating()).some(n => /时间已改为 0:05–0:17/.test(flatText(n.props.children))));
  assert.equal(onTitle(), undefined, "改好了：标题上的报错收掉");
});

// 2026-11-23 盲审：删除横幅过期后还留着，点它的“撤销”撤掉的是后来的别的操作。
test("删除队形的撤销横幅只对这一次删除有效：之后又改了别的，横幅就收起", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Third", 40) });
  h.render();
  press(h, "切换到队形 3：Third");
  press(h, "删除这个队形"); confirmLastAlert(h);
  assert.ok(byLabel(h, "撤销这次修改"));
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 3, "左下角撤销把队形放回来了");
  assert.ok(!texts(h).some(text => /已删除/.test(text)), "队形已经回来，横幅不能还说已删除");
  const selected = h.state.choreography.formations.find(f => f.formationId === h.state.selectedFormationId);
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: selected.formationId, dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  assert.equal(byLabel(h, "撤销这次修改"), undefined, "后来的改动不归这条横幅管");
});

// 主人 2026-12-25 定：返回回到来的那一页（盲审第六轮 4.26 B）。首页点「手工创建 / 示例」直接进的是这一页，
// 下面压着的作品页用户没见过；以前返回落在那一页上（「队形已经准备好」）。现在这样进来的（entry=auto）返回回作品库，
// 存盘和收尾交给下面的向导页。从编排谱、检查编号页点进来的照旧回那一页。
test("首页直接进来的编辑页，返回回作品库；别处点进来的照旧回上一页", () => {
  const direct = harness({ screen: true, entry: "auto" });
  let left = 0;
  const release = direct.load("src/state/pendingFormationOpen.ts").setWizardLeaveHandler(() => { left += 1; });
  // 时间写到一半就点返回：先落定，再走；向导页要等这一下进到它手里才存，所以晚一拍走。
  direct.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) }); direct.render();
  typeTime(direct, END, "0:09");
  // 浏览器里的顺序：手指按到「返回」上，输入框先失焦。
  byLabel(direct, END).props.onBlur();
  press(direct, "返回"); press(direct, "返回");
  assert.equal(spanOf(direct, "f1")[1], 9, "没点确定的时间也算数");
  assert.equal(left, 0, "还没走：等刚落定的时间先到向导页手里");
  direct.flushLongPress();
  assert.equal(left, 1, "连点两下只走一次");
  assert.equal(direct.routes.some(route => route.back || route.dismissTo), false, "这一页自己不跳转");
  // 下面没有向导页（网页版刷新后直接落在这一页）：照旧退一步。
  release();
  press(direct, "返回"); direct.flushLongPress();
  assert.deepEqual(direct.routes.at(-1), { back: true });

  const fromScore = harness({ screen: true });
  let other = 0;
  const releaseOther = fromScore.load("src/state/pendingFormationOpen.ts").setWizardLeaveHandler(() => { other += 1; });
  press(fromScore, "返回"); fromScore.flushLongPress();
  assert.equal(other, 0);
  assert.deepEqual(fromScore.routes.at(-1), { back: true }, "从别的页点进来的：回那一页");
  releaseOther();
});

// 盲审第六轮复查：视频停在 0:47.87 时点「添加」，提示写「已在 0:47.87 添加队形」，时间框里也是两位小数；
// 识别出来的队形都是十分之一秒一格。取视频此刻来用的地方（「添加」「此刻」）取到十分之一秒，用户自己打的时间照打的存。
test("取视频此刻来用时取到十分之一秒：「添加」的新队形和它的那句提示不出两位小数", () => {
  const h = harness({ screen: true });
  withVideo(h, 48);
  h.editorState.currentTime = 47.87;
  press(h, "添加队形");
  const added = h.state.choreography.formations.at(-1);
  assert.equal(added.videoTime, 47.9);
  assert.ok(texts(h).some(text => /已在 0:47\.9 添加队形/.test(text)), texts(h).join(" | "));
  // 四舍五入不把时刻推到视频外面：视频 47.96 秒长、停在末尾，取 47.9，不是 48。
  const { snapToTenth } = h.load("src/utils/formatTime.ts");
  assert.equal(snapToTenth(47.96, 47.96), 47.9);
  assert.equal(snapToTenth(47.96, 48), 48);
  assert.equal(snapToTenth(60.04, 48), 60, "播放头停在视频之后：照那一刻取，不拉回视频末尾");
  assert.equal(snapToTenth(1.47), 1.5);
  assert.equal(snapToTenth(0.04), 0);
  assert.equal(snapToTenth(Number.NaN), 0);
  // 用户自己打的两位小数照存。
  typeTime(h, START, "0:47.25"); press(h, "确定队形时间");
  assert.equal(spanOf(h, added.formationId)[0], 47.25);
});

test("每个框旁边的「此刻」把这一头设为视频现在的位置", () => {
  const h = harness({ screen: true });
  openTime(h);
  assert.equal(byLabel(h, "开始取视频此刻"), undefined, "没有视频时不显示");
  assert.equal(byLabel(h, "结束取视频此刻"), undefined);
  press(h, "不改时间了");
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.render();
  press(h, "切换到队形 2：Second");
  withVideo(h);
  h.editorState.currentTime = 12.34;
  openTime(h);
  // 网页上手指一按按钮，输入框先失焦：这一下不能把框里没写完的字当成要存的时间。
  byLabel(h, START).props.onChangeText("0:3"); h.render();
  byLabel(h, "开始取视频此刻").props.onPressIn(); byLabel(h, START).props.onBlur(); h.flushLongPress(); h.render();
  assert.equal(spanOf(h, "f2")[0], undefined, "失焦没有抢先存下半截输入");
  byLabel(h, "开始取视频此刻").props.onPressOut();
  press(h, "开始取视频此刻");
  // 视频停在 12.34 秒，取来是 12.3：取到十分之一秒，和识别给出的时刻一个写法，提示和框里不出两位小数（盲审第六轮复查）。
  assert.deepEqual(spanOf(h, "f2"), [12.3, 21], "开始取了视频此刻，结束没动");
  // 盲审第六轮 3.5：取好了这一行不收起。以前当场收起，手指下「确定」的位置换成「添加」，顺手一点弹出一条报错；也没机会接着改另一头。
  assert.equal(byLabel(h, START).props.value, "0:12.3", "这一行还开着，框里是刚取的时刻");
  assert.ok(byLabel(h, "确定队形时间") && byLabel(h, "不改时间了"), "「确定」和 × 还在原处");
  assert.equal(byLabel(h, "添加队形"), undefined, "手指下没有换成「添加」");
  assert.ok(texts(h).some(text => /时间已改为 0:12.3–0:21/.test(text)));
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === 12.3), "视频停在刚改的那一头");
  // 接着取另一头，不用再点开一次。浏览器里量到的顺序：输入框先失焦，然后才轮到按钮；轻点一下，
  // 「离开输入框」的那一小会儿过去时手已经抬起来了。这一下不能把这一行收起（第一版就是这样又被关掉的）。
  h.editorState.currentTime = 18.5;
  byLabel(h, END).props.onFocus(); byLabel(h, END).props.onBlur();
  press(h, "结束取视频此刻");
  h.flushLongPress(); h.render();
  assert.deepEqual(spanOf(h, "f2"), [12.3, 18.5]);
  assert.equal(byLabel(h, END).props.value, "0:18.5", "这一行还开着");
  // 点「确定」才收起；没有再改什么，不多记一步历史，也不再说一遍「已改为」。
  const depth = h.state.formationEditHistoryPast.length;
  press(h, "确定队形时间");
  assert.equal(byLabel(h, START), undefined, "点了确定，这一行收回去");
  assert.equal(h.state.formationEditHistoryPast.length, depth);
  assert.equal(byLabel(h, "修改队形时间").props.accessibilityHint, "当前时间：0:12.3–0:18.5");
  assert.ok(byLabel(h, "添加队形"));
  // 取来的时刻用不了（比开始还早）：说为什么，原来的不动。
  h.editorState.currentTime = 5;
  openTime(h);
  press(h, "结束取视频此刻");
  assert.deepEqual(spanOf(h, "f2"), [12.3, 18.5]);
  assert.ok(alertsShown(h).some(text => /结束（0:05）要比开始（0:12.3）晚。/.test(text)), alertsShown(h).join(" | "));
});

/* ── 9. 撤销不越过进入本页时的位置 ─────────────────────── */

test("编辑页的撤销停在进入本页时的历史位置", () => {
  const h = harness({ screen: true, before: ({ dispatch }) => {
    // 进入编辑页之前已有一步历史（相当于“采用分析结果”）。
    dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  } });
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  assert.equal(editorNode(h).props.undoEnabled, false, "刚进来时撤销置灰");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2, "不会撤到进入之前");
  assert.equal(h.routes.length, 0, "也不会被弹出编辑页");

  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  assert.equal(editorNode(h).props.undoEnabled, true);
  press(h, "切换到队形 2：Second");
  assert.equal(editorNode(h).props.undoEnabled, true, "换队形后本页的编辑仍可撤销");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 50);
  assert.equal(editorNode(h).props.undoEnabled, false);
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2);
  editorNode(h).props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 10, "重做不受影响");
});

// 盲审第六轮 1.5 / 2.19 / 3.6：改完返回再进来，「撤销」「重做」都是灰的，刚去掉的 6 号撤不回来。
test("离开编辑页再进来，历史没被别处动过：刚才在这一页做的改动还能撤销", () => {
  const h = harness({ screen: true, before: ({ dispatch }) => {
    dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  assert.equal(editorNode(h).props.undoEnabled, true);
  h.remount();
  assert.equal(editorNode(h).props.undoEnabled, true, "回来以后还能撤销刚才那一步");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 50);
  assert.equal(editorNode(h).props.undoEnabled, false, "再往前是进这一页之前的事，照旧不撤");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2);
  editorNode(h).props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 10);
});

test("离开编辑页期间别的页面改过东西：再进来从现在算起，不在这里撤别的页面的操作", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  assert.equal(editorNode(h).props.undoEnabled, true);
  h.unmount();
  // 相当于回到检查页做了一步（它也记进同一份撤销历史）。
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.remount();
  assert.equal(editorNode(h).props.undoEnabled, false);
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2, "不会把别的页面加的队形撤掉");
  // 历史变短了也一样（别的页面撤销过）：最上面那一步不是离开时的那一步。
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 20, y: 20 }] } });
  h.render();
  h.unmount();
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.remount();
  assert.equal(editorNode(h).props.undoEnabled, false);
});

/* ── 9. 从开着「原始站位」的页面过来（盲审第十轮 1.2） ── */

test("在别的页面开着「原始站位」点进来：说一声这里是摆整齐以后的站位；改过站位的、本来就一样的、没开的都不说", () => {
  const tidied = /这里是摆整齐的站位，不是「原始站位」/;
  const recognised = { ...formation("f1", "队形 1", 0, [{ id: 1, name: "1", x: 50, y: 50 }]), isManuallyEdited: false, isAIGenerated: true, rawDancers: [{ id: 1, name: "1", x: 46, y: 53 }] };
  const second = { ...recognised, formationId: "f2", name: "队形 2", videoTime: 20 };
  const open = (now, rawView = true) => harness({ screen: true, rawView, project: {
    choreography: { projectId: "p", title: "", formations: [now, second] }, autoAnalysis: { formations: [recognised, second], formationTransitions: [], segments: [] } } });
  const says = (h) => { h.render(); return texts(h).some((text) => tidied.test(text)); };

  const h = open(recognised);
  assert.equal(says(h), true);
  assert.match(texts(h).find((text) => tidied.test(text)), /「恢复原始站位」/, "and where to go for the other version");
  press(h, "切换到队形 2：队形 2");
  assert.equal(says(h), false, "only on the way in, not again for every formation");

  assert.equal(says(open({ ...recognised, name: "副歌", isManuallyEdited: true })), true, "a new name does not make the places the user's own");
  assert.equal(says(open({ ...recognised, isManuallyEdited: true, dancers: [{ id: 1, name: "1", x: 70, y: 50 }] })), false, "the other pages already draw it as edited");
  assert.equal(says(open({ ...recognised, rawDancers: recognised.dancers })), false, "nothing was tidied, both pictures are the same");
  assert.equal(says(open(recognised, false)), false);
});

/* ── 9a. 离开时只在检查页点了「正确」：之前的改动照样能撤销（盲审第九轮 3.9） ── */

const noticeTexts = (h) => texts(h).filter((text) => /^已(撤销|重做)/.test(text));
const drafted = (id, name, videoTime, extra = {}) => ({ ...formation(id, name, videoTime), needsReview: true, reviewReasons: ["shape"], ...extra });
const way = (transitionId, fromFormationId, toFormationId, startTime, endTime) =>
  ({ transitionId, fromFormationId, toFormationId, startTime, endTime, duration: endTime - startTime, confidence: 0.5, needsReview: true });
/** 队形 1 在 0 秒（没待确认）、队形 2 和 3 待确认，两段过渡也待确认。人先在编辑页把队形 1 的人拖到 (10, 10)。 */
const draggedThenLeft = () => {
  const h = harness({ screen: true, before: ({ dispatch }) => {
    dispatch({ type: "ADD_FORMATION", payload: drafted("f2", "队形 2 · 两排", 10) });
    dispatch({ type: "ADD_FORMATION", payload: drafted("f3", "队形 3", 20) });
  }, project: { formationTransitions: [way("t1", "f1", "f2", 5, 10), way("t2", "f2", "f3", 15, 20)] } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  h.unmount();
  return h;
};
const placeOf = (h) => h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y])[0];
const undoOnce = (h) => { editorNode(h).props.onUndo(); h.render(); };
const redoOnce = (h) => { editorNode(h).props.onRedo(); h.render(); };

test("在检查页点一次「过渡正确」再回来：先撤的是那一次确认（说出来），再撤一次才是拖动那一步", () => {
  const h = draggedThenLeft();
  h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: "t1" });
  h.remount();
  assert.equal(editorNode(h).props.undoEnabled, true, "以前这里是灰的，刚才拖的那一步退不回去了");
  undoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已撤销“Manual”到“队形 2”过渡的确认"]);
  assert.deepEqual(placeOf(h), [10, 10], "站位还没动");
  assert.equal(h.state.formationTransitions[0].needsReview, true, "那一段又是待确认");
  undoOnce(h);
  assert.deepEqual(placeOf(h), [50, 50]);
  assert.equal(editorNode(h).props.undoEnabled, false, "再往前是进这一页之前的事");
  redoOnce(h);
  assert.deepEqual(placeOf(h), [10, 10]);
  redoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已重做“Manual”到“队形 2”过渡的确认"]);
  assert.equal(h.state.formationTransitions[0].needsReview, false);
  assert.deepEqual(placeOf(h), [10, 10]);
});

test("确认的是队形：说出是哪个队形；人留在眼前的队形，不被带走", () => {
  const h = draggedThenLeft();
  // 走出它的那段过渡是另外点的，不和它算一下。
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: "f2" });
  h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: "t2" });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f1" });
  h.remount();
  const pages = h.routes.length;
  undoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已撤销“队形 2”到“队形 3”过渡的确认"]);
  undoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已撤销“队形 2”的确认"]);
  assert.equal(h.state.choreography.formations[1].needsReview, true);
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(h.routes.length, pages, "没有跳到别的队形");
  assert.deepEqual(placeOf(h), [10, 10]);
  undoOnce(h);
  assert.deepEqual(placeOf(h), [50, 50]);
  redoOnce(h); redoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已重做“队形 2”的确认"]);
  assert.equal(h.state.choreography.formations[1].needsReview, false);
});

// 第九轮合并后复查：检查页按一下「正确」，队形和走进它的过渡一起确认，记了两步；回来要撤两下，第一下还说撤的是没点过的「过渡正确」。
test("检查页按一下「正确」就是一步：这里撤一下，队形和走进它的过渡一起退回；重做也是一下", () => {
  const h = draggedThenLeft();
  for (const [formationId, transitionId] of [["f2", "t1"], ["f3", "t2"]]) {
    h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: formationId });
    h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: transitionId });
  }
  h.remount();
  const pending = () => [...h.state.choreography.formations.slice(1), ...h.state.formationTransitions].map((item) => item.needsReview === true);
  undoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已撤销“队形 3”的确认"]);
  assert.deepEqual(pending(), [false, true, false, true]);
  undoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已撤销“队形 2”的确认"]);
  assert.deepEqual(pending(), [true, true, true, true]);
  redoOnce(h);
  assert.deepEqual(noticeTexts(h), ["已重做“队形 2”的确认"]);
  assert.deepEqual(pending(), [false, true, false, true]);
  // 提示上的「撤销」撤的也是这一下。
  press(h, "撤销这次修改");
  assert.deepEqual(pending(), [true, true, true, true]);
  undoOnce(h);
  assert.deepEqual(placeOf(h), [50, 50], "再撤就是自己拖的那一步");
});

// 两份结果的 ID 会重复。只有同一份里走进该队形的过渡才是同一次确认。
for (const first of ["current", "preview"]) {
  test(`跨结果的两次确认分别撤销和重做，先确认 ${first} 的队形`, () => {
    const second = first === "preview" ? "current" : "preview";
    const preview = {
      applicationStatus: "preview", frames: [], segments: [],
      formations: [drafted("f1", "预览开头", 0, { needsReview: false }), drafted("f2", "预览收尾", 10, { needsReview: first === "preview" })],
      formationTransitions: [{ ...way("t1", "f1", "f2", 5, 10), needsReview: second === "preview" }],
    };
    const h = harness({ screen: true, before: ({ dispatch }) => {
      dispatch({ type: "ADD_FORMATION", payload: drafted("f2", "收尾", 10, { needsReview: first === "current" }) });
    }, project: { analysisPreview: preview, formationTransitions: [{ ...way("t1", "f1", "f2", 5, 10), needsReview: second === "current" }] } });
    h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
    h.render();
    h.unmount();
    h.dispatch({ type: "SET_REVIEW_SOURCE", payload: first });
    h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: "f2", target: { source: first } });
    h.dispatch({ type: "SET_REVIEW_SOURCE", payload: second });
    h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: "t1", target: { source: second } });
    h.remount();
    const pending = () => [
      (first === "current" ? h.state.choreography : h.state.analysisPreview).formations[1].needsReview,
      (second === "current" ? h.state : h.state.analysisPreview).formationTransitions[0].needsReview,
    ];
    assert.deepEqual(pending(), [false, false]);
    undoOnce(h);
    assert.deepEqual(pending(), [false, true]);
    assert.equal(h.state.reviewSource, second);
    const names = second === "current" ? "“Manual”到“收尾”" : "“预览开头”到“预览收尾”";
    assert.deepEqual(noticeTexts(h), [`已撤销${names}过渡的确认`]);
    undoOnce(h);
    assert.deepEqual(pending(), [true, true]);
    assert.deepEqual(placeOf(h), [10, 10]);
    redoOnce(h);
    assert.deepEqual(pending(), [false, true]);
    redoOnce(h);
    assert.deepEqual(pending(), [false, false]);
    assert.deepEqual(noticeTexts(h), [`已重做${names}过渡的确认`]);
  });
}

test("确认之外还真的改了东西：照旧从现在算起，不在这里撤别的页面的操作", () => {
  for (const real of [
    { type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f2", dancers: [{ id: 1, name: "1", x: 5, y: 5 }] } },
    { type: "RENAME_FORMATION", payload: { formationId: "f2", name: "副歌" } },
    { type: "DELETE_FORMATION", payload: "f3" },
  ]) {
    const h = draggedThenLeft();
    const steps = h.state.formationEditHistoryPast.length;
    h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: "t1" });
    h.dispatch(real);
    assert.equal(h.state.formationEditHistoryPast.length, steps + 2, `${real.type} 记了一步`);
    h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: "f2" });
    h.remount();
    assert.equal(editorNode(h).props.undoEnabled, false, real.type);
  }
});

/* ── 9b. 撤销 / 重做让队形没了或回来了：说出是哪个，人不被甩到别处 ── */

// 2026-12-23 盲审 3.3：检查页删掉队形 6 又点了弹窗里的撤销，再进编辑页，「重做」是亮的；点一下队形 6 又被删掉，
// 没有任何提示，标题从「队形 5 / 7」跳成「队形 1 / 6」，用户以为是眼前的队形 5 被改坏了。
const reviewedPiece = ({ dispatch }) => {
  ["两排", "V 形", "方阵", "斜线", "三角形", "方阵"].forEach((label, i) =>
    dispatch({ type: "ADD_FORMATION", payload: formation(`f${i + 2}`, `队形 ${i + 2} · ${label}`, (i + 1) * 10) }));
};
const formationIds = h => h.state.choreography.formations.map(f => f.formationId);

test("重做删掉了别的队形：人留在眼前的队形，横幅说出删的是哪个，点横幅上的撤销能拿回来", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  // 在这一页删掉队形 6 又撤销（检查页撤销过的，这一页不重做：盲审第八轮 1.13）。
  press(h, "切换到队形 6：队形 6 · 三角形");
  press(h, "删除这个队形"); confirmLastAlert(h);
  editorNode(h).props.onUndo(); h.render();
  press(h, "切换到队形 5：队形 5 · 斜线"); h.render();
  assert.equal(byLabel(h, "切换到队形 5：队形 5 · 斜线").props.accessibilityState.selected, true);
  const moves = h.routes.length;

  editorNode(h).props.onRedo(); h.render();
  assert.deepEqual(formationIds(h), ["f1", "f2", "f3", "f4", "f5", "f7"], "重做把队形 6 再删掉");
  assert.equal(h.routes.length, moves, "不换页：人还在队形 5");
  assert.equal(h.state.selectedFormationId, "f5");
  assert.ok(editorNode(h), "舞台不因为这一步被卸掉重来");
  assert.equal(byLabel(h, "切换到队形 5：队形 5 · 斜线").props.accessibilityState.selected, true, "眼前还是队形 5，不是队形 1");
  assert.ok(texts(h).includes("已重做，“队形 6 · 三角形”删掉了"), `要说出删的是哪个队形：${texts(h).join(" | ")}`);

  press(h, "撤销这次修改");
  assert.equal(h.state.choreography.formations.length, 7, "横幅上的撤销把它拿回来");
  assert.equal(h.routes.length, moves, "撤销回到做这一步时所在的队形，也就是队形 5");
  assert.equal(h.state.selectedFormationId, "f5");
  assert.ok(texts(h).includes("已撤销，“队形 6 · 三角形”回来了"), `要说出回来的是哪个队形：${texts(h).join(" | ")}`);
  assert.equal(byLabel(h, "撤销这次修改"), undefined, "「回来了」这一条不带撤销：再点撤销撤掉的是更早的一步");
});

test("重做删掉的正是眼前的队形：停在和当初删除时一样的相邻队形，横幅同样说出删了哪个", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  press(h, "切换到队形 3：队形 3 · V 形");
  press(h, "删除这个队形"); confirmLastAlert(h);
  const afterDelete = h.routes.at(-1).params.formationId;
  assert.equal(afterDelete, "f4", "删除后停在后一个队形");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.routes.at(-1).params.formationId, "f3", "撤销后回到被删的队形");
  assert.ok(texts(h).includes("已撤销，“队形 3 · V 形”回来了"), texts(h).join(" | "));

  editorNode(h).props.onRedo(); h.render();
  assert.equal(formationIds(h).includes("f3"), false);
  assert.equal(h.routes.at(-1).params.formationId, afterDelete, "重做和当初的删除停在同一个队形");
  assert.equal(h.state.selectedFormationId, afterDelete);
  assert.ok(texts(h).includes("已重做，“队形 3 · V 形”删掉了"), texts(h).join(" | "));

  // 眼前是最后一个队形时后面没有了，停在前一个。
  editorNode(h).props.onUndo(); h.render();
  press(h, "切换到队形 7：队形 7 · 方阵");
  press(h, "删除这个队形"); confirmLastAlert(h);
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.routes.at(-1).params.formationId, "f7");
  editorNode(h).props.onRedo(); h.render();
  assert.equal(h.routes.at(-1).params.formationId, "f6", "后面没有队形时停在前一个");
});

test("撤销添加、重做添加也说出是哪个队形；重做把它加回来时和当初「添加」一样打开它", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  withVideo(h, 120);
  h.editorState.currentTime = 27;
  press(h, "添加队形");
  const created = h.state.selectedFormationId;
  press(h, "切换到队形 1：Manual");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(formationIds(h).includes(created), false);
  assert.equal(h.routes.at(-1).params.formationId, "f1", "撤销回到点「添加」时所在的队形");
  assert.ok(texts(h).includes("已撤销，“队形 4 · 新加”删掉了"), texts(h).join(" | "));

  // 按下撤销时人在队形 1（快照里记的就是它），之后又走到了队形 5：重做打开加回来的那个，不回队形 1。
  press(h, "切换到队形 5：队形 5 · 斜线");
  editorNode(h).props.onRedo(); h.render();
  assert.equal(formationIds(h).includes(created), true);
  assert.equal(h.routes.at(-1).params.formationId, created, "重做打开加回来的队形");
  assert.equal(h.state.selectedFormationId, created);
  assert.ok(editorNode(h), "舞台不因为这一步被卸掉重来");
  assert.ok(texts(h).includes("已重做，“队形 4 · 新加”回来了"), texts(h).join(" | "));
});

test("一步里队形换了好几个（检查页撤销过的对调再重做）：说少了几个、多了几个，人留在还在的队形", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  press(h, "切换到队形 5：队形 5 · 斜线");
  const kept = h.state.choreography.formations.slice(0, 5);
  h.state.formationEditHistoryFuture = [{
    formations: [...kept, formation("n1", "队形 6 · 圆形", 55)], selectedFormationId: "f1", autoAnalysis: null, formationTransitions: [],
  }];
  h.render();
  const moves = h.routes.length;
  editorNode(h).props.onRedo(); h.render();
  assert.deepEqual(formationIds(h), ["f1", "f2", "f3", "f4", "f5", "n1"]);
  assert.equal(h.routes.length, moves);
  assert.equal(h.state.selectedFormationId, "f5");
  assert.ok(texts(h).includes("已重做，队形少了 2 个，多了 1 个"), texts(h).join(" | "));
});

test("只改站位的撤销 / 重做不提队形增减：撤销回到改的那个队形，重做留在眼前", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } });
  h.render();
  press(h, "切换到队形 2：队形 2 · 两排");
  editorNode(h).props.onUndo(); h.render();
  assert.equal(h.routes.at(-1).params.formationId, "f1", "撤销回到改的那个队形，改回去的站位就在眼前");
  const moves = h.routes.length;
  editorNode(h).props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 10);
  assert.equal(h.routes.length, moves, "重做的改动就在眼前的队形 1 上，不换页");
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(texts(h).some(text => /已撤销|已重做/.test(text)), false, "队形没有增减，不出这条横幅");
});

// 盲审第八轮 1.13：在检查页对调又撤销，进这一页「重做」是亮的，点了把整段对调做了回来。
test("进来之前别的页面撤销过的，这里不能重做；在这里撤销的才能", () => {
  const h = harness({ screen: true, before: (store) => {
    reviewedPiece(store);
    store.dispatch({ type: "DELETE_FORMATION", payload: "f6" });
    store.dispatch({ type: "UNDO_FORMATION_EDIT" });
  } });
  assert.equal(h.state.formationEditHistoryFuture.length, 1);
  assert.equal(editorNode(h).props.redoEnabled, false);
  editorNode(h).props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations.length, 7, "键盘的重做也走这里，同样不动");
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }] } }); h.render();
  editorNode(h).props.onUndo(); h.render();
  assert.equal(editorNode(h).props.redoEnabled, true, "在这一页撤销的能重做");
  h.remount();
  assert.equal(editorNode(h).props.redoEnabled, true, "离开再进来，历史没动过：还能重做");
  // 离开期间在别的页面做了一步又撤销：「撤销」那边看不出变化，「重做」里已经是别的页面的那一步。
  h.unmount();
  h.dispatch({ type: "DELETE_FORMATION", payload: "f6" }); h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.remount();
  assert.equal(editorNode(h).props.redoEnabled, false);
});

// 盲审第八轮 3.3 / 3.15：在队形 6 点撤销，撤掉的是队形 7 的翻转，什么都不说；队形条被拆掉重来，停在队形 1–3。
test("撤销 / 重做动的是别的队形：打开那个队形，说出动了哪里、眼前的没动；舞台和队形条不拆", () => {
  const h = harness({ screen: true, before: reviewedPiece, lazyRoute: true });
  const go = (label) => { press(h, label); h.flushRoute(); h.render(); h.render(); };
  const x = (id) => h.state.choreography.formations.find(f => f.formationId === id).dancers[0].x;
  go("切换到队形 7：队形 7 · 方阵");
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f7", dancers: [{ id: 1, name: "1", x: 20, y: 50 }] } }); h.render();
  go("切换到队形 6：队形 6 · 三角形");
  editorNode(h).props.onUndo(); h.render();
  assert.ok(editorNode(h), "页面参数还没到：舞台和队形条照样画着");
  h.render();
  assert.equal(h.state.selectedFormationId, "f7", "没有被改回队形 6");
  assert.ok(editorNode(h));
  h.flushRoute(); h.render(); h.render();
  assert.equal(byLabel(h, "切换到队形 7：队形 7 · 方阵").props.accessibilityState.selected, true);
  assert.ok(texts(h).includes("已撤销“队形 7”的站位，“队形 6”没动"), texts(h).join(" | "));

  go("切换到队形 2：队形 2 · 两排");
  editorNode(h).props.onRedo(); h.render(); h.flushRoute(); h.render(); h.render();
  assert.equal(x("f7"), 20);
  assert.equal(h.state.selectedFormationId, "f7", "重做也打开改到的那个队形，不在看不见的地方改");
  assert.ok(texts(h).includes("已重做“队形 7”的站位，“队形 2”没动"), texts(h).join(" | "));
  press(h, "撤销这次修改"); h.flushRoute(); h.render(); h.render();
  assert.equal(x("f7"), 50);
  assert.equal(h.state.selectedFormationId, "f7", "再撤销：快照里记的是按重做时的队形 2，但改到的是队形 7");
  assert.equal(texts(h).some(text => /已撤销|已重做/.test(text)), false, "改的就是眼前的站位，舞台上看得见，不说");
});

test("撤销的是时间、或一次改了好几个队形：舞台上看不出来，说一句", () => {
  const h = harness({ screen: true, before: reviewedPiece });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 6 } }); h.render();
  editorNode(h).props.onUndo(); h.render();
  assert.ok(texts(h).includes("已撤销“Manual”的时间"), texts(h).join(" | "));
  h.dispatch({ type: "SET_DANCER_COLOR", payload: { dancerId: 1, color: "#EB5757" } }); h.render();
  editorNode(h).props.onUndo(); h.render();
  assert.ok(texts(h).includes("已撤销，7 个队形改回去了"), texts(h).join(" | "));
});

// 参数晚一拍到时，眼前的队形已经没了：以前整页（连视频）换成「队形不存在」闪一帧。
test("删掉眼前的队形：等页面参数的那一拍不闪「队形不存在」", () => {
  const h = harness({ screen: true, before: reviewedPiece, lazyRoute: true });
  press(h, "删除这个队形"); confirmLastAlert(h);
  assert.equal(texts(h).includes("队形不存在"), false);
  assert.ok(editorNode(h));
  h.flushRoute(); h.render(); h.render();
  assert.equal(h.state.selectedFormationId, "f2");
});

/* ── 10. 返回 ─────────────────────────────────────── */

test("返回回到来的那一页（编排谱或检查编号），不再叠一份", () => {
  const h = harness({ screen: true });
  h.editorActions.length = 0;
  press(h, "返回");
  assert.deepEqual(h.routes, [{ back: true }]);
  assert.ok(h.editorActions.some(a => a.type === "SET_PLAYING" && a.payload === false));
});

/* ── 4. 空白队形里加人 ─────────────────────────────────── */

const roster = [
  { id: 1, name: "小明", x: 20, y: 40, color: "#EB5757" },
  { id: 2, name: "小红", x: 50, y: 40, color: "#00A6A6" },
  { id: 3, name: "3", x: 80, y: 40 },
];
function emptySecond() {
  const h = harness({ workspace: true, dancers: roster });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "空白", 10, []) });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.render(); h.render();
  return h;
}
const current = h => h.state.choreography.formations.find(f => f.formationId === h.state.selectedFormationId);

test("空白队形里加人先补回项目里已有的编号，沿用名字和颜色，齐了才新建", () => {
  const h = emptySecond();
  press(h, "点舞台加人");
  tap(h, 30, 30); tap(h, 50, 30); tap(h, 70, 30);
  assert.deepEqual(current(h).dancers.map(d => [d.id, d.name, d.color]), [[1, "小明", "#EB5757"], [2, "小红", "#00A6A6"], [3, "3", undefined]]);
  tap(h, 50, 70);
  assert.deepEqual(current(h).dancers.map(d => d.id), [1, 2, 3, 4], "都齐了才新建编号");
  assert.equal(current(h).dancers[3].name, "4");
});

test("当前队形只缺一个人时，加人补回缺的那个编号", () => {
  const h = harness({ workspace: true, dancers: [roster[0], roster[2]] });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "全员", 10, roster) });
  h.render();
  press(h, "舞者"); press(h, "点舞台加人"); tap(h, 50, 80);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.id, d.name]), [[1, "小明"], [3, "3"], [2, "小红"]]);
});

test("空舞台中央给出加人和带入上一个队形的入口，提示不再让人去点选舞者", () => {
  const h = emptySecond();
  const empty = h.nodes().find(n => n.props.testID === "formation-empty-stage");
  assert.ok(empty, "空舞台需要一个明显的入口");
  const labels = h.nodes(empty).filter(n => n.props.accessibilityRole === "button").map(n => n.props.accessibilityLabel);
  assert.deepEqual(labels, ["点舞台加人", "带入上一个队形的全部舞者"]);
  assert.ok(!texts(h).some(text => /点选|多选舞者/.test(text)), "空舞台不提示点选");
  const past = h.state.formationEditHistoryPast.length;
  press(h, "带入上一个队形的全部舞者");
  assert.deepEqual(current(h).dancers, roster);
  assert.equal(h.state.formationEditHistoryPast.length, past + 1, "带入是一步撤销");
  assert.equal(h.nodes().some(n => n.props.testID === "formation-empty-stage"), false);
  assert.ok(texts(h).some(text => /点选/.test(text)), "有舞者后恢复常规提示");
});

const withEmptyMiddle = (previous, next, mirrored = false) => harness({
  workspace: true, dancers: previous, mirrored, before: ({ dispatch }) => {
    // 故意先加时间靠后的卡。相邻关系以时间为准。
    dispatch({ type: "ADD_FORMATION", payload: formation("f3", "后卡", 20, next) });
    dispatch({ type: "ADD_FORMATION", payload: formation("f2", "中间空卡", 10, []) });
    dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  },
});
const unnumbered = { id: -1, name: "?", x: 70, y: 50, unidentified: true };

test("空舞台带入只计有编号的人，前后都有可带入者时优先前卡", () => {
  const h = withEmptyMiddle([roster[0], unnumbered], roster.slice(1), true);
  assert.ok(texts(h).includes("带入上一个队形的全部舞者（1 人）"));
  press(h, "带入上一个队形的全部舞者");
  assert.deepEqual(current(h).dancers, [roster[0]], "镜像不改站位、名字和颜色");
  press(h, "撤销");
  assert.deepEqual(current(h).dancers, []);
  press(h, "重做");
  assert.deepEqual(current(h).dancers, [roster[0]]);
});

test("前卡全是匿名位时允许从后卡带人，两边都没有编号时只提供点舞台加人", () => {
  const h = withEmptyMiddle([unnumbered], [roster[1], unnumbered]);
  assert.ok(texts(h).includes("带入下一个队形的全部舞者（1 人）"));
  press(h, "带入下一个队形的全部舞者");
  assert.deepEqual(current(h).dancers, [roster[1]]);
  const empty = withEmptyMiddle([unnumbered], [unnumbered]);
  assert.ok(byLabel(empty, "点舞台加人"));
  assert.equal(empty.nodes().some(n => n.props.accessibilityLabel?.startsWith("带入")), false);
});

/* ── 5. 吸附 ───────────────────────────────────────────── */

test("拖动默认不吸附；吸附开关在舞台旁首屏可见", () => {
  const h = harness({ workspace: true });
  assert.equal(h.nodes().some(n => n.props.testID === "formation-tool-panel"), false);
  assert.ok(byLabel(h, "开启对齐网格"), "不用打开任何面板就能看到吸附开关");
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(54, 54), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(54, 54)); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [54, 54], "松手位置就是落点，不跳格");
  press(h, "开启对齐网格");
  assert.ok(byLabel(h, "关闭对齐网格"));
  h.handlers.onPanResponderGrant(h.point(54, 54));
  h.handlers.onPanResponderRelease(h.point(58, 58)); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 60], "打开后吸附到画出来的网格（每格 10）");
});

/* ── 6. 工具栏 ─────────────────────────────────────────── */

test("工具栏不再列出未实现的功能", () => {
  const h = harness({ workspace: true });
  const row = h.nodes().find(n => n.props.testID === "formation-main-toolbar");
  const buttons = h.nodes(row).filter(n => n.props.accessibilityRole === "button");
  assert.deepEqual(buttons.map(n => n.props.accessibilityLabel), ["舞者", "位置", "队形", "翻转", "幽灵舞者", "设置"]);
  assert.ok(!texts(h).some(text => text === "未实现"));
  assert.ok(buttons.every(n => n.props.disabled !== true));
});

test("打开工具面板不会盖住撤销 / 重做", () => {
  const h = harness({ workspace: true });
  press(h, "舞者");
  const dock = h.nodes().find(n => n.props.testID === "formation-tool-dock");
  assert.ok(dock, "面板锚在撤销栏下方的容器里");
  const inside = h.nodes(dock);
  const panel = inside.find(n => n.props.testID === "formation-tool-panel");
  assert.ok(panel);
  assert.equal(panel.props.style.position, "absolute");
  assert.equal(panel.props.style.top, 0, "面板从容器顶部向下展开，不向上盖");
  assert.equal(panel.props.style.bottom, undefined);
  assert.ok(inside.some(n => n.props.testID === "formation-main-toolbar"));
  for (const label of ["撤销", "重做"]) {
    assert.ok(byLabel(h, label));
    assert.equal(inside.some(n => n.props.accessibilityLabel === label), false, `${label} 在面板容器之外`);
  }
  const order = h.nodes().map(n => n.props.testID ?? n.props.accessibilityLabel);
  assert.ok(order.indexOf("撤销") < order.indexOf("formation-tool-dock"), "撤销栏排在面板容器之前（上方）");
});

test("选中一个舞者后就近给出改名 / 改色 / 去掉", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 50, y: 50 }, { id: 2, name: "2", x: 20, y: 20 }] });
  assert.equal(h.nodes().some(n => n.props.testID === "formation-selection-actions"), false);
  tap(h, 50, 50);
  const bar = h.nodes().find(n => n.props.testID === "formation-selection-actions");
  assert.ok(bar, "选中后舞台旁出现操作条");
  assert.equal(h.nodes().some(n => n.props.testID === "formation-tool-panel"), false, "不需要先打开工具面板");
  assert.deepEqual(h.nodes(bar).filter(n => n.props.accessibilityRole === "button").map(n => n.props.accessibilityLabel), ["编辑名称", "选中舞者颜色", "去掉选中"]);
  press(h, "编辑名称");
  const input = byLabel(h, "舞者名称");
  assert.ok(input);
  input.props.onChangeText("领舞"); h.render();
  press(h, "保存名称");
  assert.equal(h.state.choreography.formations[0].dancers[0].name, "领舞");
  // 改完名再点别人，是去办下一个人的事：只选中他（盲审第四轮 2.5）。接着再点一个才是多选。
  tap(h, 20, 20);
  assert.deepEqual(h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).map(n => n.props.dancer.id), [2]);
  tap(h, 50, 50);
  const pencil = h.nodes(h.nodes().find(n => n.props.testID === "formation-selection-actions")).find(n => n.props.accessibilityLabel === "编辑名称");
  assert.deepEqual([pencil.props.accessibilityState.disabled, pencil.props.onPress], [true, undefined], "多选时铅笔留在原位但不能点");
  const past = h.state.formationEditHistoryPast.length;
  press(h, "去掉选中");
  assert.equal(h.alerts.length, 0, "去掉人不弹确认框（可撤销）");
  assert.equal(h.state.choreography.formations[0].dancers.length, 0);
  assert.equal(h.state.formationEditHistoryPast.length, past + 1, "一次去掉是一步撤销");
  assert.equal(byTestId(h, "formation-refit-bar"), undefined, "没人了就没有摆法可换");
});

for (const unknownId of [-1, 2]) {
  test(`选中的两人含匿名位（${unknownId < 0 ? "负号" : "旧档正号"}）时不能交换，仍能移动、去掉和撤销`, () => {
    const h = harness({ workspace: true, dancers: [
      { id: 1, name: "1", x: 30, y: 50 }, { id: unknownId, name: "?", x: 70, y: 50, unidentified: true },
    ] });
    h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "领舞" } }); h.render();
    tap(h, 30, 50); tap(h, 70, 50); press(h, "位置");
    assert.ok(texts(h).some(text => text.includes("还没编号")));
    const swaps = ["交换这两人的位置", "交换位置（仅此队形）", "从此起对调编号"];
    assert.deepEqual(swaps.filter(label => byLabel(h, label)), [], "不能提供无效却提示可撤销的交换操作");
    press(h, "往右半格");
    assert.ok(current(h).dancers[1].x > 70);
    press(h, "撤销");
    assert.equal(current(h).dancers[1].x, 70);
    press(h, "去掉选中");
    assert.equal(current(h).dancers.length, 0);
    press(h, "撤销");
    assert.deepEqual(current(h).dancers.map(d => [d.id, d.name]), [[1, "领舞"], [unknownId, "?"]]);
  });
}

test("两人都有编号时，位置面板可以交换当前队形或从此起对调，各自一步撤销", () => {
  const h = harness({ workspace: true, dancers: roster, before: ({ dispatch }) => {
    dispatch({ type: "ADD_FORMATION", payload: formation("f2", "下一段", 10, roster) });
  } });
  const positions = () => h.state.choreography.formations.map(f => f.dancers.map(d => d.x));
  const before = positions();
  tap(h, 20, 40); tap(h, 50, 40); press(h, "位置");
  press(h, "交换位置（仅此队形）");
  assert.deepEqual(positions(), [[50, 20, 80], [20, 50, 80]]);
  press(h, "撤销");
  assert.deepEqual(positions(), before);
  press(h, "从此起对调编号");
  assert.deepEqual(positions(), [[50, 20, 80], [50, 20, 80]]);
  press(h, "撤销");
  assert.deepEqual(positions(), before);
});

/* ── 6b. 增减人后自动重排（.workflow/dec-delivery/20-design.md 第三节）──────────── */

// 前 2 后 3：1–3 号在后排，4、5 号在前排。
const threeTwo = () => [
  { id: 1, name: "1", x: 30, y: 35 }, { id: 2, name: "2", x: 50, y: 35 }, { id: 3, name: "3", x: 70, y: 35 },
  { id: 4, name: "4", x: 40, y: 65 }, { id: 5, name: "5", x: 60, y: 65 },
];
const refitOptions = h => h.nodes().filter(n => typeof n.type === "string" && String(n.props.testID ?? "").startsWith("formation-refit-option-"));
const chosenOption = h => refitOptions(h).find(n => n.props.accessibilityState.selected)?.props.testID;
const spots = (h, index = 0) => h.state.choreography.formations[index].dancers.map(d => `${d.id}:${Math.round(d.x)},${Math.round(d.y)}`).join(" ");
const pressId = (h, testID) => { const node = byTestId(h, testID); assert.ok(node, `Missing ${testID}`); node.props.onPress(); h.render(); };

test("自动加一人：直接放进队形并保留原站位，给出别的摆法，换摆法仍是一步撤销", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text) => notices.push(text) });
  const before = spots(h);
  press(h, "舞者"); press(h, "自动加一人");
  const first = spots(h);
  assert.equal(h.state.choreography.formations[0].dancers.length, 6);
  assert.ok(first.startsWith(before + " "));
  assert.equal(notices.at(-1), "已加 6 号，其他人没动。");
  assert.equal(refitOptions(h)[0].props.accessibilityLabel, "摆法：其他人不动");
  assert.deepEqual(h.state.choreography.formations[0].dancers.filter(d => d.y > 50).map(d => d.id).sort(), [4, 5, 6], "新人补进人少的那一排");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  assert.match(notices.at(-1), /已加 6 号/);
  assert.ok(byTestId(h, "formation-refit-bar"), "出现换摆法条");
  assert.ok(refitOptions(h).length >= 2);
  assert.equal(chosenOption(h), refitOptions(h)[0].props.testID, "默认用第一个摆法");

  refitOptions(h)[1].props.onPress(); h.render();
  assert.notEqual(spots(h), first, "换了摆法站位跟着变");
  assert.equal(chosenOption(h), refitOptions(h)[1].props.testID);
  assert.equal(h.state.choreography.formations[0].dancers.length, 6);
  assert.equal(h.state.formationEditHistoryPast.length, 1, "换摆法不多记一步");
  refitOptions(h)[0].props.onPress(); h.render();
  assert.equal(spots(h), first, "换回来和第一次一样");

  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.equal(spots(h), before, "撤销一步回到加人之前");
  assert.equal(byTestId(h, "formation-refit-bar"), undefined, "撤销后换摆法条收起");
});

// 盲审第十轮 1.22：两行选项一行选中是实心蓝、一行是灰底描边。
test("换摆法条：两行选项选中的样子一样，和没选中的不一样；整条只有「完成」是实心蓝", () => {
  const h = harness({ workspace: true, dancers: threeTwo() });
  tap(h, 30, 35); press(h, "去掉选中");
  const look = node => { const style = Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean)); return `${style.backgroundColor} ${style.borderColor}`; };
  const rows = ["formation-refit-option-", "formation-refit-scope-"].map(prefix => h.nodes().filter(n => typeof n.type === "string" && String(n.props.testID ?? "").startsWith(prefix)));
  const looks = on => new Set(rows.flat().filter(n => n.props.accessibilityState.selected === on).map(look));
  assert.deepEqual(rows.map(row => row.filter(n => n.props.accessibilityState.checked).length), [1, 1], "每行正好选中一个");
  for (const { props } of rows.flat()) {
    assert.equal(props.accessibilityRole, "radio");
    assert.equal(props["aria-checked"], props.accessibilityState.checked === true, props.testID);
  }
  assert.deepEqual([looks(true).size, looks(false).size], [1, 1]);
  assert.notDeepEqual(looks(true), looks(false));
  const solid = h.nodes(byTestId(h, "formation-refit-bar")).filter(n => n.type === "Pressable" && look(n).startsWith(h.load("src/constants/theme.ts").STUDIO_COLORS.accentFill));
  assert.deepEqual(solid.map(n => n.props.accessibilityLabel), ["完成"]);
  pressId(h, "formation-refit-scope-all");
  for (const scope of ["this", "from-here", "all"]) {
    const { props } = byTestId(h, "formation-refit-scope-" + scope);
    assert.equal(props.accessibilityState.checked, scope === "all");
    assert.equal(props["aria-checked"], scope === "all");
  }
});

// 盲审第十轮图 25：加完人点「完成」，新来的还选着；再点一个人去掉，两个都没了，只写「已去掉 2 人」。
test("自动加一人之后点别人是重新选；去掉的是谁，提示和条上都写出来", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text) => notices.push(text) });
  const ids = () => h.state.choreography.formations[0].dancers.map(d => d.id);
  const chosen = () => h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).map(n => n.props.dancer.id).sort();
  const tapDancer = id => { const d = h.state.choreography.formations[0].dancers.find(item => item.id === id); tap(h, d.x, d.y); };
  press(h, "舞者"); press(h, "自动加一人"); pressId(h, "formation-refit-done");
  assert.deepEqual(chosen(), [6], "新来的先选着，可以接着改名、换色");
  tapDancer(2);
  assert.deepEqual(chosen(), [2]);
  press(h, "去掉选中");
  assert.deepEqual(ids(), [1, 3, 4, 5, 6], "刚加的人还在");
  assert.match(notices.at(-1), /^已去掉 2 号/);
  assert.equal(flatText(byTestId(h, "formation-refit-title").props.children), "去掉 2 号");
  pressId(h, "formation-refit-done");
  assert.equal(byTestId(h, "formation-refit-title"), undefined);

  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "小雨" } }); h.render();
  tapDancer(4); tapDancer(1);
  press(h, "去掉选中");
  assert.match(notices.at(-1), /^已去掉 小雨（1 号）、4 号，/, "两个人都写，按编号排，不看点的先后");

  const many = harness({ workspace: true, dancers: [...threeTwo(), { id: 6, name: "6", x: 50, y: 85 }], onNotice: (text) => notices.push(text) });
  press(many, "舞者"); press(many, "全选"); tap(many, 50, 85);
  press(many, "去掉选中");
  assert.match(notices.at(-1), /^已去掉 1 号、2 号等 5 人/);
});

// 盲审第十轮 2.13：头两个人每加一个，「舞者」面板就收起，要重新点开。
test("空舞台上连着自动加人：没有摆法可换时面板留着；换摆法条出来时，「再加一人」就在原来那个位置", () => {
  const h = harness({ workspace: true, dancers: [] });
  press(h, "舞者");
  for (const count of [1, 2]) {
    press(h, "自动加一人");
    assert.equal(h.state.choreography.formations[0].dancers.length, count);
    assert.ok(byTestId(h, "formation-tool-panel"), `加了 ${count} 个，面板还开着`);
    assert.equal(byTestId(h, "formation-refit-bar"), undefined);
  }
  press(h, "自动加一人");
  assert.equal(byTestId(h, "formation-tool-panel"), undefined, "换摆法条要用这块地方");
  const buttons = h.nodes(byTestId(h, "formation-refit-bar")).filter(n => n.type === "Pressable").map(n => n.props.testID);
  assert.deepEqual(buttons.slice(0, 2), ["formation-refit-add-another", "formation-refit-done"], "第一行，不排在摆法和范围下面");
  pressId(h, "formation-refit-add-another");
  assert.equal(h.state.choreography.formations[0].dancers.length, 4);

  // 横着的 iPad：条排在队形条上面，不挡面板，面板一直开着；面板上有「自动加一人」，条上不再放一个。
  const wide = harness({ workspace: true, dancers: threeTwo(), windowSize: { width: 1194, height: 834 } });
  press(wide, "舞者"); press(wide, "自动加一人"); press(wide, "自动加一人");
  assert.equal(wide.state.choreography.formations[0].dancers.length, 7);
  assert.ok(byTestId(wide, "formation-tool-panel") && byTestId(wide, "formation-refit-bar"));
  assert.equal(wide.nodes(byTestId(wide, "formation-tool-dock")).some(n => n.props.testID === "formation-refit-bar"), false, "面板贴着这一块的上沿：条不在里面，才不会被面板盖住");
  assert.equal(byTestId(wide, "formation-refit-add-another"), undefined);
  press(wide, "关闭工具面板");
  assert.ok(byTestId(wide, "formation-refit-add-another"));
});

// 2026-12-24 盲审第二轮（3 位都报了）：换摆法条一出现，舞台当场缩小三分之一，缩放还写着 100%。
test("换摆法条盖在队形条和工具栏上，不挤舞台；条上能连着再加一人", () => {
  const h = harness({ workspace: true, dancers: threeTwo() });
  const dock = () => byTestId(h, "formation-tool-dock");
  const inFlow = () => [dock().props.children].flat(Infinity).filter(child => child && typeof child === "object")
    .filter(child => Object.assign({}, ...[child.props?.style].flat().filter(Boolean)).position !== "absolute").length;
  const before = inFlow();
  press(h, "舞者"); press(h, "自动加一人");
  const cover = byTestId(h, "formation-refit-cover");
  assert.ok(cover && h.nodes(cover).some(n => n.props.testID === "formation-refit-bar"));
  assert.equal(Object.assign({}, ...[cover.props.style].flat()).position, "absolute");
  assert.equal(inFlow(), before, "舞台下面排版里的东西一件没多，舞台不会变小");
  assert.equal(h.state.choreography.formations[0].dancers.length, 6);
  pressId(h, "formation-refit-add-another");
  assert.equal(h.state.choreography.formations[0].dancers.length, 7, "不用先点完成再回工具里找");
  assert.ok(byTestId(h, "formation-refit-bar"), "新加的这一位也能选摆法");
  assert.equal(h.state.formationEditHistoryPast.length, 2, "两次加人各是一步，可以一步一步撤销");
  pressId(h, "formation-refit-done");
  assert.equal(byTestId(h, "formation-refit-cover"), undefined);

  // 去掉人、换摆法：没有「再加一人」。
  tap(h, h.state.choreography.formations[0].dancers[0].x, h.state.choreography.formations[0].dancers[0].y);
  press(h, "去掉选中");
  assert.ok(byTestId(h, "formation-refit-bar"));
  assert.equal(byTestId(h, "formation-refit-add-another"), undefined);
});

test("换摆法条：点「完成」或点舞台空白处收起，站位保留", () => {
  const h = harness({ workspace: true, dancers: threeTwo() });
  press(h, "舞者"); press(h, "自动加一人");
  const after = spots(h);
  pressId(h, "formation-refit-done");
  assert.equal(byTestId(h, "formation-refit-bar"), undefined);
  assert.equal(spots(h), after);
  press(h, "舞者"); press(h, "自动加一人");
  assert.ok(byTestId(h, "formation-refit-bar"));
  tap(h, 3, 3);
  assert.equal(byTestId(h, "formation-refit-bar"), undefined, "点空白处收起");
  assert.equal(h.state.choreography.formations[0].dancers.length, 7);
});

test("加人可以改成从此往后都加 / 整支舞都加，改回仅此队形，始终一步撤销", () => {
  const h = harness({ workspace: true, dancers: threeTwo(), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f0", "Before", 0, threeTwo()) });
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, threeTwo()) });
  } });
  const order = h.state.choreography.formations.map(f => f.formationId);
  const count = id => h.state.choreography.formations.find(f => f.formationId === id).dancers.length;
  const others = order.filter(id => id !== "f1");
  const past = h.state.formationEditHistoryPast.length;
  press(h, "舞者"); press(h, "自动加一人");
  assert.equal(count("f1"), 6);
  assert.deepEqual(others.map(count), [5, 5], "默认只改当前队形");
  const later = order.slice(order.indexOf("f1") + 1);
  pressId(h, "formation-refit-scope-from-here");
  assert.deepEqual(later.map(count), later.map(() => 6), "之后的队形都加上");
  assert.deepEqual(order.slice(0, order.indexOf("f1")).map(count), order.slice(0, order.indexOf("f1")).map(() => 5), "之前的不动");
  pressId(h, "formation-refit-scope-all");
  assert.deepEqual(order.map(count), order.map(() => 6));
  assert.ok(h.state.choreography.formations.every(f => f.dancers.some(d => d.id === 6)), "各队形加的是同一个编号");
  pressId(h, "formation-refit-scope-this");
  assert.deepEqual(others.map(count), [5, 5], "改回仅此队形，别的队形复原");
  assert.equal(h.state.formationEditHistoryPast.length, past + 1);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.deepEqual(order.map(count), order.map(() => 5));
});

// 主人 2026-12-25（盲审第七轮 3.19、4.23）：去掉一个人时其他人默认不动，想收拢再自己点「重新排匀」。
test("去掉一个人：其余的人不动，可以点「重新排匀」", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: [...threeTwo(), { id: 6, name: "6", x: 50, y: 65 }].map(d => d.id === 4 ? { ...d, x: 30 } : d.id === 5 ? { ...d, x: 70 } : d), onNotice: (text) => notices.push(text) });
  const before = spots(h);
  tap(h, 50, 65);
  press(h, "去掉选中");
  assert.equal(h.alerts.length, 0);
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => d.id), [1, 2, 3, 4, 5]);
  assert.match(notices.at(-1), /已去掉 6 号/);
  const left = before.replace(" 6:50,65", "");
  assert.equal(spots(h), left, "其余的人原地不动");
  assert.equal(chosenOption(h), "formation-refit-option-keep-gap");
  const even = refitOptions(h)[1];
  assert.match(even.props.accessibilityLabel, /^摆法：重新排匀 · /, "紧跟着就是重新排匀，写明排成什么形状");
  even.props.onPress(); h.render();
  assert.notEqual(spots(h), left, "点了才收拢");
  pressId(h, "formation-refit-option-keep-gap");
  assert.equal(spots(h), left, "再点留着空位，回到其余的人不动");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  assert.equal(byTestId(h, "formation-refit-scope-all").props.accessibilityLabel, "整支舞都去掉");
});

// 审查 41-1b 必须改 1：撤销「自动加一人」后那个人的编号曾残留在选中里，再去掉别人并选整支舞时，别的队形里没选的人也被去掉。
test("去掉选中只去掉真正选中的人：撤销加人后残留的编号不会带去别的队形", () => {
  const notices = [];
  const six = [...threeTwo(), { id: 6, name: "6", x: 50, y: 65 }];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text) => notices.push(text), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, six) });
  } });
  const ids = id => h.state.choreography.formations.find(f => f.formationId === id).dancers.map(d => d.id);
  press(h, "舞者"); press(h, "自动加一人");
  assert.deepEqual(ids("f1"), [1, 2, 3, 4, 5, 6]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render(); h.render();
  assert.deepEqual(ids("f1"), [1, 2, 3, 4, 5]);
  tap(h, 50, 35);
  press(h, "去掉选中");
  assert.deepEqual(ids("f1"), [1, 3, 4, 5]);
  pressId(h, "formation-refit-scope-all");
  assert.deepEqual(ids("f1"), [1, 3, 4, 5]);
  assert.deepEqual(ids("f2"), [1, 3, 4, 5, 6], "6 号没被选中，别的队形里不能跟着没了");
  assert.match(notices.at(-1), /已从 2 个队形去掉 2 号/);
});

// 审查 41-1b 必须改 2：自由站位加人只有一种摆法，以前条直接收起，就没法选「整支舞都加」。
test("认不出标准队形的站位加人：还有别的队形时照出范围，能整支舞都加；只有这一个队形时不出条", () => {
  const scattered = () => [{ id: 1, name: "1", x: 12, y: 80 }, { id: 2, name: "2", x: 47, y: 21 }, { id: 3, name: "3", x: 88, y: 55 }, { id: 4, name: "4", x: 30, y: 44 }];
  const h = harness({ workspace: true, dancers: scattered(), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, scattered()) });
  } });
  const count = id => h.state.choreography.formations.find(f => f.formationId === id).dancers.length;
  const past = h.state.formationEditHistoryPast.length;
  press(h, "舞者"); press(h, "自动加一人");
  assert.equal(count("f1"), 5);
  assert.ok(byTestId(h, "formation-refit-bar"), "候选只有一种也出条：范围那一行要用");
  assert.ok(refitOptions(h).length !== 1, "只有一种摆法时不画孤零零的一个候选按钮");
  pressId(h, "formation-refit-scope-all");
  assert.equal(count("f2"), 5, "别的队形也加上了");
  assert.equal(h.state.formationEditHistoryPast.length, past + 1, "仍是一步撤销");

  // 去到只剩一个人，但别的队形里还有他：也要能整支舞都去掉。
  const pair = () => [{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 60, y: 50 }];
  const duet = harness({ workspace: true, dancers: pair(), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, pair()) });
  } });
  tap(duet, 60, 50);
  press(duet, "去掉选中");
  pressId(duet, "formation-refit-scope-all");
  assert.deepEqual(duet.state.choreography.formations.map(f => f.dancers.map(d => d.id)), [[1], [1]]);

  // 整支舞都去掉时，别的队形里其他人也不动（主人 2026-12-25；原来当前队形只剩一种摆法时别的队形会自动收拢）。
  const line = () => [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, name: String(i + 1), x, y: 50 }));
  const others = harness({ workspace: true, dancers: pair(), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, line()) });
  } });
  tap(others, 60, 50);
  press(others, "去掉选中");
  pressId(others, "formation-refit-scope-all");
  const rest = others.state.choreography.formations.find(f => f.formationId === "f2").dancers;
  assert.deepEqual(rest.map(d => [d.id, d.x, d.y]), line().filter(d => d.id !== 2).map(d => [d.id, d.x, d.y]));

  const alone = harness({ workspace: true, dancers: scattered() });
  press(alone, "舞者"); press(alone, "自动加一人");
  const single = refitOptions(alone).length < 2;
  assert.equal(Boolean(byTestId(alone, "formation-refit-bar")), !single, "只有这一个队形、又只有一种摆法：没什么可选，不出条");
});

test("加人的提示照实说：从自由站位选整支舞都加，其他方阵也保留原来的站位", () => {
  const notices = [];
  const scattered = () => [{ id: 1, name: "1", x: 12, y: 80 }, { id: 2, name: "2", x: 47, y: 21 }, { id: 3, name: "3", x: 88, y: 55 }, { id: 4, name: "4", x: 30, y: 44 }];
  // 2×2 的方阵加到 5 人，仍然可以保留原来的四个人。
  const square = () => [{ id: 1, name: "1", x: 40, y: 40 }, { id: 2, name: "2", x: 60, y: 40 }, { id: 3, name: "3", x: 40, y: 60 }, { id: 4, name: "4", x: 60, y: 60 }];
  const h = harness({ workspace: true, dancers: scattered(), onNotice: (text) => notices.push(text), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, square()) });
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Last", 30, scattered()) });
  } });
  const where = (id) => h.state.choreography.formations.find(f => f.formationId === id).dancers.filter(d => d.id !== 5).map(d => `${d.id}:${d.x},${d.y}`).join(" ");
  const before = { f1: where("f1"), f2: where("f2"), f3: where("f3") };
  press(h, "舞者"); press(h, "自动加一人");
  assert.equal(where("f1"), before.f1, "当前队形里原来的四个人没动");
  assert.equal(notices.at(-1), "已加 5 号，其他人没动。");

  pressId(h, "formation-refit-scope-all");
  assert.equal(where("f1"), before.f1);
  assert.equal(where("f2"), before.f2);
  assert.equal(where("f3"), before.f3, "另一个散开的队形里原来的人没动");
  assert.equal(notices.at(-1), "已给 3 个队形加上 5 号，可撤销。");

  pressId(h, "formation-refit-scope-this");
  assert.equal(notices.at(-1), "已加 5 号，其他人没动。");
});

// 盲测第 2 轮 3.1：整支舞选了重排，提示要说清受影响的队形数。
test("主动指定重排才移动同形状的原有舞者，改回默认、撤销重做仍只记一步", () => {
  const notices = [];
  const square = () => [[40, 40], [60, 40], [40, 60], [60, 60]].map(([x,y], i) => ({ id: i + 1, name: String(i + 1), x, y }));
  const row = [20, 40, 60, 80].map((x,i) => ({ id: i + 1, name: String(i + 1), x, y: 50 }));
  const h = harness({ workspace: true, dancers: square(), onNotice: t => notices.push(t), before: ctx => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, square()) });
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "Last", 30, row) });
  } });
  const all = () => [0, 1, 2].map(i => spots(h, i));
  const before = all();
  press(h, "舞者"); press(h, "自动加一人"); pressId(h, "formation-refit-scope-all");
  const kept = all();
  assert.ok(kept.every((s,i) => s.startsWith(before[i] + " ")));
  refitOptions(h)[1].props.onPress(); h.render();
  const chosen = all();
  assert.ok(!chosen[0].startsWith(before[0]) && !chosen[1].startsWith(before[1]));
  assert.equal(chosen[2], kept[2]);
  assert.equal(notices.at(-1), "已给 3 个队形加上 5 号，其中 2 个队形里原来的人也被挪了位置，可撤销。");
  refitOptions(h)[0].props.onPress(); h.render();
  assert.deepEqual(all(), kept);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.deepEqual(all(), before);
  h.dispatch({ type: "REDO_FORMATION_EDIT" }); h.render();
  assert.deepEqual(all(), kept);
});

// 主人 2026-12-25（盲审第五轮 3.4）：换队员时，新来的人直接站到走的人的位置，其他人不动。
test("换队员：整支舞去掉 3 号再整支舞加一人，新来的人站到 3 号的位置，其他人回到原来的站位，提示照实说", () => {
  const notices = [];
  // 前排 1 2 3、后排 4 5 6 的方阵；第二个队形是一横排。去掉 3 号以后点「重新排匀」，两个队形里剩下的人都会被收拢。
  const grid = () => [20, 50, 80].flatMap((x, i) => [{ id: i + 1, name: String(i + 1), x, y: 65 }]).concat([20, 50, 80].map((x, i) => ({ id: i + 4, name: String(i + 4), x, y: 35 })));
  const row = () => [10, 26, 42, 58, 74, 90].map((x, i) => ({ id: i + 1, name: String(i + 1), x, y: 50 }));
  const h = harness({ workspace: true, dancers: grid(), onNotice: (text) => notices.push(text), before: (ctx) => {
    ctx.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "After", 20, row()) });
  } });
  // 按编号排着比：新来的人在名单里排最后，站位才是要比的。
  const placed = index => [...h.state.choreography.formations[index].dancers].sort((a, b) => a.id - b.id).map(d => `${d.id}:${Math.round(d.x)},${Math.round(d.y)}`).join(" ");
  const all = () => [0, 1].map(placed).join(" | ");
  const start = all();
  const past = h.state.formationEditHistoryPast.length;

  tap(h, 80, 65);
  press(h, "去掉选中");
  pressId(h, "formation-refit-scope-all");
  assert.equal(notices.at(-1), "已从 2 个队形去掉 3 号，可撤销。", "其他人没动，不说挪了位置");
  assert.deepEqual(h.state.choreography.formations.map(f => f.dancers.length), [5, 5]);
  refitOptions(h)[1].props.onPress(); h.render();
  assert.match(notices.at(-1), /^已从 2 个队形去掉 3 号，其中 2 个队形里剩下的人也被挪了位置/);
  const without = all();
  assert.notEqual(placed(1), row().filter(d => d.id !== 3).map(d => `${d.id}:${d.x},${d.y}`).join(" "), "fixture: 去掉时一横排剩下的人被收拢过");
  pressId(h, "formation-refit-done");

  press(h, "舞者"); press(h, "自动加一人");
  assert.equal(chosenOption(h), "formation-refit-option-fill-gap", "默认就是顶上空位");
  assert.equal(byTestId(h, "formation-refit-option-fill-gap").props.accessibilityLabel, "摆法：顶上空位");
  assert.ok(refitOptions(h).length >= 2, "别的摆法还能选");
  assert.equal(placed(0), start.split(" | ")[0], "当前队形：新来的 3 号站在原来 3 号的位置，其他人回到原位");
  pressId(h, "formation-refit-scope-all");
  assert.equal(all(), start, "两个队形都和去掉之前一样");
  assert.equal(notices.at(-1), "已给 2 个队形加上 3 号，站在刚才去掉的人的位置，其他人回到去掉之前的站位，可撤销。");
  assert.ok(h.state.choreography.formations.every(f => f.vacated === undefined), "空位顶上了，不再记");

  // 改选别的摆法：两个队形都按摆法排，不顶上。
  refitOptions(h)[1].props.onPress(); h.render();
  assert.notEqual(all(), start);
  assert.doesNotMatch(notices.at(-1), /刚才去掉的人的位置/);
  pressId(h, "formation-refit-option-fill-gap");
  assert.equal(all(), start, "换回顶上空位和第一次一样");

  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.equal(all(), without, "撤销一步回到加人之前（五个人、收拢着）");
  assert.ok(h.state.choreography.formations.every(f => f.vacated), "撤销以后空位还记着，还能再顶上");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.equal(all(), start, "再撤销一步回到去掉之前");
  assert.equal(h.state.formationEditHistoryPast.length, past);
});

// 审查 41-1b 建议 4：方向不同但同名的摆法（两种斜线、两种三角形）不能出现两个一样的按钮。
test("换一种摆法：候选按钮的名字不重复", () => {
  for (const people of [3, 4, 5, 6, 7]) {
    const column = Array.from({ length: people }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 50, y: 15 + i * (70 / (people - 1)) }));
    const h = harness({ workspace: true, dancers: column });
    press(h, "队形"); press(h, "给这个队形换一种摆法");
    const names = refitOptions(h).map(n => n.props.accessibilityLabel);
    assert.ok(names.length >= 2, `${people} 人一列有别的摆法`);
    assert.equal(new Set(names).size, names.length, `${people} 人：${names.join(" / ")}`);
  }
});

// 审查第 2 轮 C2（S10）：前宽后窄的 2-1-2 换得到前窄后宽；同名的两种摆法用「前宽后窄 / 前窄后宽」区分，不用「2-1-2 2」这样的序号。
test("换一种摆法：2-1-2（前后错开）能换到另一种错开，按钮写「前窄后宽」，提示也写", () => {
  const notices = [];
  // 前宽后窄：前排 1、2 号在两边，3 号在中间，后排 4、5 号在里面。
  const outer = [
    { id: 1, name: "1", x: 26, y: 68 }, { id: 2, name: "2", x: 74, y: 68 }, { id: 3, name: "3", x: 50, y: 50 },
    { id: 4, name: "4", x: 38, y: 32 }, { id: 5, name: "5", x: 62, y: 32 },
  ];
  const h = harness({ workspace: true, dancers: outer, onNotice: (text) => notices.push(text) });
  press(h, "队形"); press(h, "给这个队形换一种摆法");
  const names = refitOptions(h).map(n => n.props.accessibilityLabel);
  assert.ok(names.includes("摆法：2-1-2（前后错开） · 前窄后宽"), names.join(" / "));
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.some(name => name.includes("2-1-2") && /\s\d+$/.test(name)), `不加序号：${names.join(" / ")}`);
  pressId(h, "formation-refit-option-rows-2-1-2-inner");
  const after = h.state.choreography.formations[0].dancers;
  const width = (front) => { const xs = after.filter(d => (front ? d.y > 55 : d.y < 45)).map(d => d.x); return Math.max(...xs) - Math.min(...xs); };
  assert.ok(width(true) < width(false), `换成前窄后宽：${spots(h)}`);
  assert.deepEqual(after.filter(d => d.y > 55).map(d => d.id).sort(), [1, 2], "前排还是 1、2 号");
  assert.match(notices.at(-1), /2-1-2（前后错开） · 前窄后宽/);
});

// 2026-12-24 盲审第四轮 3.12 / 2.14：换摆法条上再换一种、改范围以后，提示还写着「可撤销」，提示条上的「撤销」却没了。
test("换摆法条上再换一种、改范围：提示仍然带撤销（撤的还是那一步）", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text, undoable) => notices.push([text, undoable]) });
  press(h, "舞者"); press(h, "自动加一人");
  assert.equal(notices.at(-1)[1], true, "第一步：新记了一步历史");
  refitOptions(h)[1].props.onPress(); h.render();
  assert.equal(notices.at(-1)[1], "same-step", "再换一种：换掉的是上一步的结果，历史没有多一步，但照样能撤销");
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  pressId(h, "formation-refit-scope-all");
  assert.match(notices.at(-1)[0], /可撤销/);
  assert.equal(notices.at(-1)[1], "same-step");

  // 编辑页把它变成提示条上的按钮：历史深度没变，按钮在；点了撤掉的就是这一步。
  const page = harness({ screen: true });
  page.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: page.state.selectedFormationId, dancers: [{ id: 1, name: "1", x: 20, y: 20 }] } });
  page.render();
  editorNode(page).props.onNotice("已换成「圆形」，可撤销。", "same-step"); page.render();
  assert.ok(byLabel(page, "撤销这次修改"), "写着可撤销的提示带撤销按钮");
  press(page, "撤销这次修改");
  assert.equal(page.state.choreography.formations[0].dancers[0].x, 50, "撤掉的是刚才那一步");
  editorNode(page).props.onNotice("站位不太像常见队形，没有整理。", false); page.render();
  assert.equal(byLabel(page, "撤销这次修改"), undefined, "没有可撤销的事就没有按钮");
  // 盲审第八轮 3.22 / 4.25：没整理成，前面却打着绿勾。
  assert.equal(noticeIcon(page), "info", "没做成的事不打勾");
  editorNode(page).props.onNotice("已换回原来的摆法。", "done"); page.render();
  assert.equal(noticeIcon(page), "check-circle");
  assert.equal(byLabel(page, "撤销这次修改"), undefined);
  // 盲审第十轮 2.5：做了，但说的是要留神的事（两个人叠在一起了），也不打勾；撤销照样有。
  page.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: page.state.selectedFormationId, dancers: [{ id: 1, name: "1", x: 20, y: 20 }] } }); page.render();
  editorNode(page).props.onNotice("只挪了 1 号。", "same-step", "info"); page.render();
  assert.equal(noticeIcon(page), "info");
  assert.ok(byLabel(page, "撤销这次修改"));
});

test("从别的页带进来的那句说明用中性的图标，不打绿勾", () => {
  const h = harness({ screen: true, before: ({ load }) => load("src/screens/editorEntryNotice.ts").queueEditorEntryNotice("打开的是离得最近的队形 1。") });
  assert.ok(texts(h).includes("打开的是离得最近的队形 1。"));
  assert.equal(noticeIcon(h), "info");
});

// 2026-12-24 盲审第四轮 1.6：「换一种摆法」一点就换了，候选里没有原来那种，想回去只能去找撤销。
test("换一种摆法：条上第一个是「原来的」，点了回到换之前并收起条；加人、减人的条上没有它", () => {
  const notices = [];
  let h;
  const undo = () => { h.dispatch({ type: "UNDO_FORMATION_EDIT" }); };
  h = harness({ workspace: true, dancers: threeTwo(), onUndo: undo, undoEnabled: true, onNotice: (text, undoable) => notices.push([text, undoable]) });
  const before = spots(h);
  press(h, "队形"); press(h, "给这个队形换一种摆法");
  assert.notEqual(spots(h), before);
  const restore = byTestId(h, "formation-refit-restore");
  assert.equal(restore.props.accessibilityLabel, "换回原来的摆法");
  assert.equal(restore.props.accessibilityRole, "button");
  assert.equal(restore.props["aria-checked"], undefined);
  assert.equal(h.nodes(byTestId(h, "formation-refit-bar")).map(n => String(n.props.testID ?? "")).filter(id => id === "formation-refit-restore" || id.startsWith("formation-refit-option-"))[0],
    "formation-refit-restore", "排在候选前面");
  pressId(h, "formation-refit-restore");
  assert.equal(spots(h), before, "回到换之前的站位");
  assert.equal(h.state.formationEditHistoryPast.length, 0, "就是撤销了这一步");
  assert.equal(byTestId(h, "formation-refit-bar"), undefined, "条收起");
  assert.deepEqual(notices.at(-1), ["已换回原来的摆法。", "done"]);

  press(h, "舞者"); press(h, "自动加一人");
  assert.ok(byTestId(h, "formation-refit-bar"));
  assert.equal(byTestId(h, "formation-refit-restore"), undefined, "加人以后「原来的」意思是把人去掉，不放这个按钮");

  // 外层没给撤销（或这一步不让撤）时不放。
  const plain = harness({ workspace: true, dancers: threeTwo() });
  press(plain, "队形"); press(plain, "给这个队形换一种摆法");
  assert.equal(byTestId(plain, "formation-refit-restore"), undefined);
});

// 2026-12-24 盲审第四轮 1.14 / 2.15 / 3.11：提示条盖住「1 人已选」和它的按钮；有视频时盖住参考视频里后排的人。
// 2026-12-25 盲审第五轮 1.6：一律压在舞台上沿，小手机上后排的人整个被盖住好几秒。
// 2026-12-25 第五轮复查：选了人以后还落在舞台上沿，SE 上后排圆点的上半边被盖住。
test("提示条浮着不占位置：没选人时盖在舞台上方那句操作提示上；选了人、正在加人时编辑器不画它，报给外层去摆", () => {
  const marker = { type: "View", props: { testID: "notice-under-test" } };
  const h = harness({ workspace: true, dancers: threeTwo(), stageNotices: marker });
  const inside = (testID) => h.nodes(byTestId(h, testID)).some(n => n.props.testID === "notice-under-test");
  const drawn = (host = h) => host.nodes().some(n => n.props.testID === "notice-under-test");
  const layerStyle = () => Object.assign({}, ...[byTestId(h, "formation-notice-layer").props.style].flat().filter(Boolean));
  assert.equal(inside("formation-notice-layer"), true);
  assert.equal(inside("formation-selection-row"), false, "不在「N 人已选」那一行里，那一行的高度不跟着变");
  assert.equal(inside("formation-workspace-viewport"), false, "不在舞台那一块里（那一块会裁掉伸出去的部分）");
  assert.equal(inside("formation-stage-frame"), false, "不跟着舞台缩放、平移");
  assert.equal(layerStyle().position, "absolute");
  assert.equal(layerStyle().top, 0, "没选人：从舞台上方那一行的上沿起，盖住的是那句操作提示");
  assert.equal(byTestId(h, "formation-notice-layer").props.pointerEvents, "box-none", "提示条以外的地方照样能点到舞台");
  assert.deepEqual(h.rowBusy, [false], "一进来报一次：那一行没有按钮");
  // 选了人：那一行是「1 人已选」和改名、颜色、去掉。提示条既不盖这一行，也不落到舞台上。
  tap(h, 30, 35);
  assert.ok(texts(h).some(text => /1 人已选/.test(text)), texts(h).join(" | "));
  assert.equal(drawn(), false, "选了人：编辑器里哪儿都不画提示条");
  assert.equal(h.rowBusy.at(-1), true, "并且报给外层");
  // 点空白取消选中：提示条回到那一行上。
  tap(h, 5, 95);
  assert.equal(texts(h).some(text => /人已选/.test(text)), false, texts(h).join(" | "));
  assert.equal(inside("formation-notice-layer"), true);
  assert.equal(h.rowBusy.at(-1), false);
  // 正在加人：那一行有「结束添加」，舞台要留着放人。
  const adding = harness({ workspace: true, dancers: threeTwo(), stageNotices: marker });
  press(adding, "舞者"); press(adding, "点舞台加人");
  assert.equal(drawn(adding), false);
  assert.equal(adding.rowBusy.at(-1), true);
});

test("编辑页（上下排）：舞台上方那一行有按钮时，提示和报错盖在这一页的标题上，不盖舞台也不挡按钮", () => {
  const page = harness({ screen: true });
  const header = () => byTestId(page, "formation-header-notices");
  const said = (node, pattern) => Boolean(node) && page.nodes(node).some(n => pattern.test(flatText(n.props.children)));
  // 没选人：交给编辑器去摆（盖在舞台上方那句操作提示上）；自己这边不画。
  editorNode(page).props.onNotice("已经是「一排」了。", false); page.render();
  assert.ok(said(editorNode(page).props.stageNotices, /已经是「一排」了/));
  assert.equal(header(), undefined);
  assert.equal(said(byTestId(page, "formation-meta"), /已经是「一排」了/), false, "不排在名字和时间那一栏里，不把舞台往下挤");
  // 编辑器报「那一行有按钮了」（选了人）：同一条提示挪到标题上。
  editorNode(page).props.onStageRowBusy(true); page.render();
  assert.ok(said(header(), /已经是「一排」了/));
  const style = Object.assign({}, ...[header().props.style].flat().filter(Boolean));
  assert.equal(style.position, "absolute", "浮着，不改标题栏的高度");
  assert.ok(style.backgroundColor, "有底色：标题不从提示条四周露出一截");
  // 带撤销的也一样，按钮还在。
  editorNode(page).props.onNotice("1 号和 2 号已交换位置，可撤销。", false); page.render();
  assert.ok(said(header(), /已交换位置/));
  // 作品名那一行不写 flex：它所在的那一格撑满标题栏（定高），网页上 flex: 0 的行放在里面会被压成 0 高，
  // 作品名整行不见（改这一处时在网页版上出过）。
  const titleLine = byLabel(page, "修改作品名称");
  const titleLineStyle = Object.assign({}, ...[titleLine.props.style].flat().filter(Boolean));
  assert.deepEqual([titleLineStyle.flex, titleLineStyle.flexBasis, titleLineStyle.height], [undefined, undefined, undefined]);
  // 没有提示时标题上什么都不盖。
  const quiet = harness({ screen: true });
  editorNode(quiet).props.onStageRowBusy(true); quiet.render();
  assert.equal(byTestId(quiet, "formation-header-notices"), undefined);
  assert.equal(editorNode(quiet).props.stageNotices, undefined, "也不交给编辑器一个空壳");
  // 那一行空出来（取消选中）：回到舞台上方。
  editorNode(page).props.onStageRowBusy(false); page.render();
  assert.equal(header(), undefined);
  assert.ok(said(editorNode(page).props.stageNotices, /已交换位置/));
});

test("标题上一次只盖一条：时间的报错和刚做的事的提示都有时放提示，提示走了报错还在", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.render();
  const onTitle = () => h.nodes(byTestId(h, "formation-header-notices") ?? []).map(n => flatText(n.props.children)).join(" | ");
  typeTime(h, START, "abc"); press(h, "确定队形时间");
  assert.match(onTitle(), /没看懂开始时间/);
  // 报错只是一句话，不接手指：长到比标题栏高的时候，压到的下面那一行（名字、时间、「添加」）照样点得到。
  // 行高写死，三行正好是标题栏的高度（合进架构线那句更长的「这一刻是它的」时，SE 上量到四行、盖住下一行上面 18 点）。
  assert.equal(byTestId(h, "formation-header-notices").props.pointerEvents, "none");
  assert.equal(Object.assign({}, ...[h.nodes(byTestId(h, "formation-header-notices")).find(n => n.props.accessibilityRole === "alert").props.style].flat(Infinity).filter(Boolean)).lineHeight, 16);
  // 没选人时来了一条提示：它在舞台上方，标题上还是报错，两条各在各的地方。
  editorNode(h).props.onNotice("已经是「一排」了。", false); h.render();
  assert.match(onTitle(), /没看懂开始时间/);
  assert.doesNotMatch(onTitle(), /已经是「一排」了/);
  assert.ok(h.nodes(editorNode(h).props.stageNotices).some(n => /已经是「一排」了/.test(flatText(n.props.children))));
  // 选了人：提示也得上标题。只放提示这一条，不把标题栏撑高去压下面的时间框。
  editorNode(h).props.onStageRowBusy(true); h.render();
  assert.match(onTitle(), /已经是「一排」了/);
  assert.doesNotMatch(onTitle(), /没看懂开始时间/);
  assert.equal(byTestId(h, "formation-header-notices").props.pointerEvents, "auto", "提示上有「撤销」，要接手指");
  // 提示到时间走了（4 秒）：报错还没改，回到标题上。
  h.flushLongPress(); h.render();
  assert.doesNotMatch(onTitle(), /已经是「一排」了/);
  assert.match(onTitle(), /没看懂开始时间/);
});

test("换一种摆法：人数不变换站法，不给范围选项；只有一个人时不能点", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text) => notices.push(text) });
  const before = spots(h);
  press(h, "队形"); press(h, "给这个队形换一种摆法");
  assert.notEqual(spots(h), before);
  assert.equal(h.state.choreography.formations[0].dancers.length, 5);
  assert.ok(byTestId(h, "formation-refit-bar"));
  assert.equal(byTestId(h, "formation-refit-scope-this"), undefined, "换摆法只管这一个队形");
  assert.match(notices.at(-1), /已换成/);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.equal(spots(h), before);

  const solo = harness({ workspace: true });
  press(solo, "队形");
  assert.equal(byLabel(solo, "给这个队形换一种摆法").props.disabled, true, "只有一个人时没有摆法可换");
});

test("自动加一人到 15 人为止", () => {
  const h = harness({ workspace: true, dancers: Array.from({ length: 15 }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 10 + (i % 5) * 20, y: 25 + Math.floor(i / 5) * 25 })) });
  press(h, "舞者");
  assert.equal(byLabel(h, "自动加一人（最多 15 人）").props.disabled, true);
});

test("重排期间拖动了别的人：换摆法条收起，不会把手动改动冲掉", () => {
  const h = harness({ workspace: true, dancers: threeTwo() });
  press(h, "舞者"); press(h, "自动加一人");
  assert.ok(byTestId(h, "formation-refit-bar"));
  const moved = h.state.choreography.formations[0].dancers.map(d => d.id === 1 ? { ...d, x: 12, y: 12 } : d);
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: moved } }); h.render();
  assert.equal(byTestId(h, "formation-refit-bar"), undefined);
  assert.equal(h.state.formationEditHistoryPast.length, 2);
});

/* ── 7. 改了站位后名字过时 ─────────────────────────────── */

const recognised = () => formation("auto-3", "队形 3 · 2-1-2", 34, [
  { id: 1, name: "1", x: 30, y: 70 }, { id: 2, name: "2", x: 70, y: 70 }, { id: 3, name: "3", x: 50, y: 50 },
  { id: 4, name: "4", x: 30, y: 30 }, { id: 5, name: "5", x: 70, y: 30 },
], { isAIGenerated: true, isManuallyEdited: false, shape: "rows", shapeRows: [2, 1, 2] });
const lineUp = dancers => dancers.map((d, i) => ({ ...d, x: 10 + i * 20, y: 50 }));

test("改了站位后重算队形名后缀与 shape / shapeRows，撤销恢复", () => {
  const h = harness({ workspace: true });
  h.dispatch({ type: "ADD_FORMATION", payload: recognised() });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "auto-3", dancers: lineUp(recognised().dancers) } });
  const updated = h.state.choreography.formations.find(f => f.formationId === "auto-3");
  assert.equal(updated.name, "队形 3 · 一排");
  assert.equal(updated.shape, "row");
  assert.deepEqual(updated.shapeRows, [5]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  const restored = h.state.choreography.formations.find(f => f.formationId === "auto-3");
  assert.equal(restored.name, "队形 3 · 2-1-2");
  assert.deepEqual(restored.shapeRows, [2, 1, 2]);
});

test("用户自己改过的名字不动，没有形状信息的手动队形不加形状", () => {
  const h = harness({ workspace: true });
  h.dispatch({ type: "ADD_FORMATION", payload: recognised() });
  h.dispatch({ type: "RENAME_FORMATION", payload: { formationId: "auto-3", name: "副歌 · 我的排法" } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "auto-3", dancers: lineUp(recognised().dancers) } });
  const renamed = h.state.choreography.formations.find(f => f.formationId === "auto-3");
  assert.equal(renamed.name, "副歌 · 我的排法");
  assert.equal(renamed.shape, "row", "形状字段仍然跟着站位");
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ id: 1, name: "1", x: 10, y: 10 }, { id: 2, name: "2", x: 90, y: 10 }] } });
  const manual = h.state.choreography.formations.find(f => f.formationId === "f1");
  assert.equal(manual.name, "Manual");
  assert.equal(manual.shape, undefined);
});
