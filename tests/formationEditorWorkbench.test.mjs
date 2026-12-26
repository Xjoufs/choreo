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
const byTestId = (h, testID) => h.nodes().find(n => n.props.testID === testID);
const editorNode = h => h.nodes().find(n => n.type === "FormationEditor");
const flatText = value => Array.isArray(value) ? value.map(flatText).join("") : typeof value === "string" || typeof value === "number" ? String(value) : "";
const texts = h => h.nodes().filter(n => n.type === "Text").map(n => flatText(n.props.children)).filter(Boolean);
const alertsShown = h => h.nodes().filter(n => n.props.accessibilityRole === "alert").map(n => flatText(n.props.children));
const formation = (id, name, videoTime, dancers = [{ id: 1, name: "1", x: 50, y: 50 }], extra = {}) => ({
  formationId: id, name, videoTime, dancers, isManuallyEdited: true, isAIGenerated: false, ...extra,
});
const withVideo = (h, duration = 60) => { h.state.videoInfo = { uri: "file:///clip.mp4", duration, width: 1920, height: 1080 }; h.state.videoStatus = "loaded"; h.render(); };
const times = h => h.state.choreography.formations.map(f => f.videoTime);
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
  assert.deepEqual(strip(), ["切换到队形 1：Manual", "切换到队形 2：新队形 0:08", "切换到队形 3：队形 3 · 一排", "切换到队形 4：队形 4 · 一列"]);
  assert.deepEqual(h.state.choreography.formations.map(f => f.name), ["Manual", "新队形 0:08", "队形 2 · 一排", "队形 3 · 一列"], "存着的名字不改写");
  press(h, "切换到队形 3：队形 3 · 一排");
  assert.equal(byLabel(h, "修改队形名称").props.accessibilityHint, "当前名称：队形 3 · 一排");
  assert.ok(h.nodes(byLabel(h, "修改队形名称")).some(n => n.type === "Text" && flatText(n.props.children) === "队形 3 · 一排"));
  press(h, "删除这个队形");
  assert.match(h.alerts.at(-1)[1], /^删除“队形 3 · 一排”/);
  confirmLastAlert(h);
  assert.ok(texts(h).some(text => text === "已删除“队形 3 · 一排”"), `删除提示按删之前的位置叫它，实际：${texts(h).join(" | ")}`);
  assert.deepEqual(strip(), ["切换到队形 1：Manual", "切换到队形 2：新队形 0:08", "切换到队形 3：队形 3 · 一列"]);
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
  assert.ok(texts(h).some(text => /^已加在“Manual”后面（0:08），Manual 跟着改到 0:07 结束。这里只够站 1 秒/.test(text)), `实际：${texts(h).join(" | ")}`);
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

/* ── 8. 时间输入 ───────────────────────────────────────── */

test("时间按“分:秒”显示和输入，也认纯秒数；成功后有反馈", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  const input = () => byLabel(h, "队形时间（分:秒）");
  assert.ok(input());
  assert.equal(input().props.value, "2:14.5", "和别处一样按分:秒显示");
  const apply = value => { input().props.onChangeText(value); h.render(); press(h, "确定队形时间"); };
  apply("1:05");
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 65);
  assert.ok(texts(h).some(text => /时间已改为 1:05/.test(text)), "应用成功要有反馈");
  assert.deepEqual(alertsShown(h), []);
  apply("90.5");
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 90.5);
  apply("2：03.25");
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 123.25, "全角冒号也认");
  for (const bad of ["1:75", "1:2:3", ":", "1:", "abc", "-0:30"]) {
    apply(bad);
    assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 123.25, `${bad} 不应生效`);
    assert.ok(alertsShown(h).length > 0, `${bad} 需要可见提示`);
  }
  assert.ok(!texts(h).some(text => /相邻过渡需复核/.test(text)), "不再出现内部术语");
});

// 2026-11-23 盲审：改了时间没点「应用」就去点别处，输入框里是新值，实际还是旧值，没有任何提示。
test("改完时间离开输入框就生效，不用再点“应用”；填错时离开会说明", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 134.5) });
  h.render();
  press(h, "切换到队形 2：Second");
  const input = () => byLabel(h, "队形时间（分:秒）");
  input().props.onChangeText("1:30"); h.render();
  input().props.onBlur(); h.render();
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 90);
  input().props.onChangeText("abc"); h.render();
  input().props.onBlur(); h.render();
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 90);
  assert.ok(alertsShown(h).length > 0, "填错要有可见提示");
  assert.ok(!texts(h).some(text => /时间已改为/.test(text)), "报错时不再同时挂着上一条“已改好”");
});

// 2026-11-24 盲审：提示条、报错一出现，下面的视频和舞台就整体下移，手指正要点的人挪了位置。
test("手机上带视频时，提示和报错浮在视频上沿，不再把视频和舞台往下挤", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  withVideo(h);
  const meta = () => h.nodes().find(n => n.props.testID === "formation-meta");
  const inMeta = pattern => h.nodes(meta()).some(n => n.type === "Text" && pattern.test(flatText(n.props.children)));
  const floating = () => h.nodes().find(n => n.props.testID === "formation-floating-notices");
  const input = byLabel(h, "队形时间（分:秒）");
  input.props.onChangeText("abc"); h.render(); press(h, "确定队形时间");
  assert.ok(alertsShown(h).length > 0);
  assert.equal(inMeta(/没看懂这个时间/), false, "报错不在排版流里");
  assert.ok(floating() && h.nodes(floating()).some(n => /没看懂这个时间/.test(flatText(n.props.children))));
  byLabel(h, "队形时间（分:秒）").props.onChangeText("0:05"); h.render(); press(h, "确定队形时间");
  assert.equal(inMeta(/时间已改为/), false);
  assert.ok(h.nodes(floating()).some(n => /时间已改为 0:05/.test(flatText(n.props.children))));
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

test("“取视频当前时刻”把队形时间设为视频现在的位置", () => {
  const h = harness({ screen: true });
  assert.equal(byLabel(h, "取视频当前时刻"), undefined, "没有视频时不显示");
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "Second", 20) });
  h.render();
  press(h, "切换到队形 2：Second");
  withVideo(h);
  h.editorState.currentTime = 12.34;
  press(h, "取视频当前时刻");
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 12.34);
  assert.equal(byLabel(h, "队形时间（分:秒）").props.value, "0:12.34");
  assert.ok(texts(h).some(text => /时间已改为 0:12/.test(text)));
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

/* ── 9b. 撤销 / 重做让队形没了或回来了：说出是哪个，人不被甩到别处 ── */

// 2026-12-23 盲审 3.3：检查页删掉队形 6 又点了弹窗里的撤销，再进编辑页，「重做」是亮的；点一下队形 6 又被删掉，
// 没有任何提示，标题从「队形 5 / 7」跳成「队形 1 / 6」，用户以为是眼前的队形 5 被改坏了。
const reviewedPiece = ({ dispatch }) => {
  ["两排", "V 形", "方阵", "斜线", "三角形", "方阵"].forEach((label, i) =>
    dispatch({ type: "ADD_FORMATION", payload: formation(`f${i + 2}`, `队形 ${i + 2} · ${label}`, (i + 1) * 10) }));
};
const formationIds = h => h.state.choreography.formations.map(f => f.formationId);

test("重做删掉了别的队形：人留在眼前的队形，横幅说出删的是哪个，点横幅上的撤销能拿回来", () => {
  const h = harness({ screen: true, before: (store) => {
    reviewedPiece(store);
    // 检查页：删掉队形 6，再点「撤销」。检查页不改「选中的队形」，它一直是队形 1。
    store.dispatch({ type: "DELETE_FORMATION", payload: "f6" });
    store.dispatch({ type: "UNDO_FORMATION_EDIT" });
  } });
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
  assert.ok(texts(h).includes("已撤销，“新队形 0:27”删掉了"), texts(h).join(" | "));

  // 按下撤销时人在队形 1（快照里记的就是它），之后又走到了队形 5：重做打开加回来的那个，不回队形 1。
  press(h, "切换到队形 5：队形 5 · 斜线");
  editorNode(h).props.onRedo(); h.render();
  assert.equal(formationIds(h).includes(created), true);
  assert.equal(h.routes.at(-1).params.formationId, created, "重做打开加回来的队形");
  assert.equal(h.state.selectedFormationId, created);
  assert.ok(editorNode(h), "舞台不因为这一步被卸掉重来");
  assert.ok(texts(h).includes("已重做，“新队形 0:27”回来了"), texts(h).join(" | "));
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
  assert.deepEqual(buttons.map(n => n.props.accessibilityLabel), ["舞者", "位置", "队形", "编队动作", "幽灵舞者", "导航", "设置", "舞台设置"]);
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
  tap(h, 20, 20);
  assert.equal(h.nodes(h.nodes().find(n => n.props.testID === "formation-selection-actions")).some(n => n.props.accessibilityLabel === "编辑名称"), false, "多选时不给改名");
  const past = h.state.formationEditHistoryPast.length;
  press(h, "去掉选中");
  assert.equal(h.alerts.length, 0, "去掉人不弹确认框（可撤销）");
  assert.equal(h.state.choreography.formations[0].dancers.length, 0);
  assert.equal(h.state.formationEditHistoryPast.length, past + 1, "一次去掉是一步撤销");
  assert.equal(byTestId(h, "formation-refit-bar"), undefined, "没人了就没有摆法可换");
});

/* ── 6b. 增减人后自动重排（.workflow/dec-delivery/20-design.md 第三节）──────────── */

// 前 2 后 3：1–3 号在后排，4、5 号在前排。
const threeTwo = () => [
  { id: 1, name: "1", x: 30, y: 35 }, { id: 2, name: "2", x: 50, y: 35 }, { id: 3, name: "3", x: 70, y: 35 },
  { id: 4, name: "4", x: 40, y: 65 }, { id: 5, name: "5", x: 60, y: 65 },
];
const refitOptions = h => h.nodes().filter(n => String(n.props.testID ?? "").startsWith("formation-refit-option-"));
const chosenOption = h => refitOptions(h).find(n => n.props.accessibilityState.selected)?.props.testID;
const spots = (h, index = 0) => h.state.choreography.formations[index].dancers.map(d => `${d.id}:${Math.round(d.x)},${Math.round(d.y)}`).join(" ");
const pressId = (h, testID) => { const node = byTestId(h, testID); assert.ok(node, `Missing ${testID}`); node.props.onPress(); h.render(); };

test("自动加一人：直接放进队形并重排，给出别的摆法，换摆法仍是一步撤销", () => {
  const notices = [];
  const h = harness({ workspace: true, dancers: threeTwo(), onNotice: (text) => notices.push(text) });
  const before = spots(h);
  press(h, "舞者"); press(h, "自动加一人");
  const first = spots(h);
  assert.equal(h.state.choreography.formations[0].dancers.length, 6);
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
  const single = alone.nodes().filter(n => String(n.props.testID ?? "").startsWith("formation-refit-option-")).length < 2;
  assert.equal(Boolean(byTestId(alone, "formation-refit-bar")), !single, "只有这一个队形、又只有一种摆法：没什么可选，不出条");
});

// 盲测第 2 轮 3.1：「整支舞都加」把别的队形里原有的人重排了，提示只说「已给 N 个队形加上 X 号」；
// 当前队形没人动，提示却说「已重新排匀」。
test("加人的提示照实说：当前队形没人动不说排匀，别的队形里原来的人被挪了要说有几个", () => {
  const notices = [];
  const scattered = () => [{ id: 1, name: "1", x: 12, y: 80 }, { id: 2, name: "2", x: 47, y: 21 }, { id: 3, name: "3", x: 88, y: 55 }, { id: 4, name: "4", x: 30, y: 44 }];
  // 2×2 的方阵：加到 5 人排不成方阵，原来的四个人会被挪开。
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
  assert.notEqual(where("f2"), before.f2, "方阵加到 5 人，原来的人被重排");
  assert.equal(where("f3"), before.f3, "另一个散开的队形里原来的人没动");
  assert.equal(notices.at(-1), "已给 3 个队形加上 5 号，其中 1 个队形里原来的人也被挪了位置，可撤销。");

  pressId(h, "formation-refit-scope-this");
  assert.equal(notices.at(-1), "已加 5 号，其他人没动。");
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
