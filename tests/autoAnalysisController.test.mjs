import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const LANES = [300, 700, 1100, 1500];

function fakeDetectionNative({ duration = 45, hold = false, fail = null, extractFail = null, lanes = LANES } = {}) {
  const width = 3 + 3 * 136;
  const words = new Uint16Array(width * Math.max(lanes.length, 1));
  lanes.forEach((_x, person) => {
    words.set([1, 1, 1], person * width);
    for (let region = 0; region < 3; region += 1) {
      words[person * width + 3 + region * 136 + 8 + person * 20 + region] = 52428;
      words[person * width + 3 + region * 136 + person] = 13107;
    }
  });
  const frames = [];
  for (let step = 0; step < duration * 10; step += 1) {
    frames.push({
      t: step / 10,
      d: lanes.map((x, person) => [x - 60, 300, x + 60, 700, 0.9, x, 700, person]),
    });
  }
  const response = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    detectionFps: 10,
    durationSeconds: duration,
    imageSize: { width: 1920, height: 1080 },
    frames,
    descriptors: Buffer.from(new Uint8Array(words.buffer)).toString("base64"),
    descriptorRowWidth: width,
  };
  const native = {
    cancelCalls: 0,
    detectCalls: 0,
    extracted: [],
    idleCalls: [],
    pending: [],
    extractPending: [],
    release: null,
    fail: null,
    detectVideo: () => {
      native.detectCalls += 1;
      if (fail) return Promise.reject(fail);
      if (!hold) return Promise.resolve(response);
      return new Promise((resolve, reject) => {
        const call = { resolve: () => resolve(response), reject };
        native.pending.push(call);
        native.release = call.resolve;
        native.fail = call.reject;
      });
    },
    extractVideoFrame: ({ time }) => {
      native.extracted.push(time);
      if (extractFail) {
        const err = typeof extractFail === "function" ? extractFail(time) : extractFail;
        if (err) return Promise.reject(err);
      }
      return Promise.resolve({
        uri: `file:///anchor-${time}.jpg`,
        timestamp: time,
        imageSize: { width: 1920, height: 1080 },
      });
    },
    getDetectionProgress: () => ({ processed: 5, expected: 10, running: true }),
    cancelDetection: () => { native.cancelCalls += 1; },
    setIdleTimerDisabled: (disabled) => { native.idleCalls.push(disabled); },
  };
  return native;
}

async function until(read, label) {
  for (let i = 0; i < 400; i += 1) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function makeHook(native, options = {}) {
  const base = harness().state;
  const state = {
    ...base,
    videoStatus: "loaded",
    videoInfo: { uri: "file:///dance.mov", duration: options.duration ?? 45 },
  };
  const h = harness(state, {
    platform: options.platform ?? "ios",
    isPad: options.isPad ?? false,
    stubs: {
      "expo-modules-core": { requireNativeModule: () => native },
      ...(options.stubs ?? {}),
    },
  });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  return { h, hook, videoInfo: state.videoInfo };
}

/** 按下最近一个系统框里的按钮。 */
function press(h, text) {
  const [title, , buttons] = h.alerts.at(-1) ?? [];
  const button = buttons?.find((item) => item.text === text);
  assert.ok(button, `「${title}」里有「${text}」`);
  h.alerts.length = 0;
  button.onPress();
}

/** 把这一页没标的人都照他们站的地方点上，确认。hidden：标成看不见的编号。 */
function markEveryone(api, hidden = []) {
  const page = () => api().anchorNaming;
  for (let dancer = 1; dancer <= page().expectedPeople; dancer += 1) {
    if (hidden.includes(dancer)) { api().selectDancer(dancer); api().skipNaming(); continue; }
    if (page().points[dancer - 1] !== undefined) continue;
    api().selectDancer(dancer);
    api().placeNaming({ x: LANES[dancer - 1] / 1920, y: 500 / 1080 });
  }
  api().confirmNamings();
}

// ── A1: peopleRequest (I-1) ─────────────────────────────────────────────────

for (const platform of ["ios", "web"]) {
  test(`A1 (${platform}): run() requests expected people via peopleRequest instead of Alert.prompt`, async () => {
    const native = fakeDetectionNative({ duration: 45 });
    const { h, hook, videoInfo } = makeHook(native, { platform });

    const pending = h.render(hook).run(videoInfo);
    // 2026-12-04：先逐帧找人，找完再问人数，并按画面里最常见的人数填好。
    assert.equal(h.render(hook).peopleRequest, null, "nothing is asked before detection");
    const req = await until(() => h.render(hook).peopleRequest, "peopleRequest after detection");
    assert.ok(Number.isInteger(req.initial) && req.initial >= 1, "prefilled with the typical detected count");
    assert.equal(req.max, 15);
    assert.deepEqual(h.prompts, [], "Alert.prompt must never be called");

    // Invalid inputs are ignored and do not start detection or dismiss the request.
    for (const invalid of [0, -1, 16, 2.5, NaN]) {
      req.submit(invalid);
      assert.ok(h.render(hook).peopleRequest, `invalid value ${invalid} must keep peopleRequest open`);
      assert.equal(h.render(hook).anchorNaming, null, "an invalid count never reaches naming");
    }

    req.submit(4);
    assert.equal(h.render(hook).peopleRequest, null, "valid submit clears peopleRequest");
    const naming = await until(() => h.render(hook).anchorNaming, "first naming");
    assert.equal(naming.expectedPeople, 4);
    assert.equal(h.render(hook).expectedPeople, 4);

    h.render(hook).cancel();
    await pending;
  });
}

test("A1: cancelling peopleRequest cancels the run before any naming", async () => {
  const native = fakeDetectionNative();
  const { h, hook, videoInfo } = makeHook(native);
  const pending = h.render(hook).run(videoInfo);
  const req = await until(() => h.render(hook).peopleRequest, "peopleRequest after detection");
  req.cancel();
  await pending;
  assert.equal(h.render(hook).peopleRequest, null);
  assert.equal(h.render(hook).anchorNaming, null);
  assert.equal(native.detectCalls, 1);
  assert.equal(h.state.activeAnalysisRequestId, null);
  assert.deepEqual(h.alerts, []);
});

// 主人 2026-12-25（盲审第六轮 4.1、4.2、4.5、4.6）：逐帧找人做完就把作品存下来，回来接着填人数，不用重新等。
test("找完人就在作品上留记号（在问人数之前）；没找到人的不留", async () => {
  const native = fakeDetectionNative();
  const { h, hook, videoInfo } = makeHook(native);
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  assert.equal(hasProjectContent(h.state), true, "视频已选好，逐帧找人前也能存下来");
  assert.equal(h.state.videoInfo.scanned, undefined, "能存下来不等于已找完人");
  const revision = h.state.sourceRevision;
  const pending = h.render(hook).run(videoInfo);
  const req = await until(() => h.render(hook).peopleRequest, "peopleRequest after detection");
  assert.equal(h.state.videoInfo.scanned, true, "人数还没填，记号已经在了：这时退出也会存下来");
  assert.equal(hasProjectContent(h.state), true);
  assert.equal(h.state.sourceRevision, revision);
  assert.equal(h.render(hook).hasDetectionCache, true, "留记号没有把手里的逐帧结果弄丢");
  req.cancel();
  await pending;
  assert.equal(h.state.videoInfo.scanned, true, "在人数那一步取消，记号还在");

  const nobody = makeHook(fakeDetectionNative({ lanes: [] }));
  await nobody.h.render(nobody.hook).run(nobody.videoInfo);
  assert.equal(nobody.h.render(nobody.hook).status, "failed");
  assert.equal(nobody.h.state.videoInfo.scanned, undefined, "整段没找到人：没有值得留的结果");
});

test("重开没识别完的作品：读回本机存着的逐帧结果，直接问人数，不再找一遍人", async () => {
  // 本机只留最近一段视频的一份，按 key 存取（和真的一样）。
  const files = new Map();
  const stubs = {
    detectionCache: { __esModule: true, detectionCacheKey: (video) => video.mediaPath ?? video.uri,
      saveDetectionCache: (key, data) => { files.clear(); files.set(key, data); }, loadDetectionCache: async (key) => files.get(key) ?? null },
  };
  const media = "choreostage-media/video-1.mov";
  const open = (state, native) => {
    const session = harness(state, { platform: "ios", stubs: { ...stubs, "expo-modules-core": { requireNativeModule: () => native } } });
    const controller = session.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    return { session, native, api: () => session.render(controller) };
  };
  const first = open({ ...harness().state, videoStatus: "loaded",
    videoInfo: { uri: `file:///container-1/${media}`, mediaPath: media, duration: 45 } }, fakeDetectionNative());
  const leaving = first.api().run(first.session.state.videoInfo);
  (await until(() => first.api().peopleRequest, "第一次问人数")).cancel();
  await leaving;
  assert.deepEqual([...files.keys()], [media], "逐帧结果存到了本机，按作品里的相对路径认");
  const saved = first.session.state;
  assert.equal(saved.videoInfo.scanned, true);

  // 退出再打开：新的一次挂载，内存里什么都没有，作品上带着记号。应用升级过，完整路径变了。
  const moved = { ...saved, videoInfo: { ...saved.videoInfo, uri: `file:///container-2/${media}` } };
  const again = open(moved, fakeDetectionNative());
  again.api();
  await until(() => again.api().hasDetectionCache, "打开时读回逐帧结果");
  assert.equal(again.api().typicalDetectedCount, 4, "页面可以直接说画面里大多是几个人");
  const resumed = again.api().run(again.session.state.videoInfo);
  const req = await until(() => again.api().peopleRequest, "重开后问人数");
  assert.equal(again.native.detectCalls, 0, "没有重新逐帧找人");
  assert.equal(req.initial, 4);
  req.cancel();
  await resumed;

  // 还没读完就点了识别：等读完再决定，不白找一遍。
  const hasty = open(moved, fakeDetectionNative());
  const rushed = hasty.api().run(hasty.session.state.videoInfo);
  (await until(() => hasty.api().peopleRequest, "抢着点识别后问人数")).cancel();
  await rushed;
  assert.equal(hasty.native.detectCalls, 0);

  // 以前的版本按完整路径存：照样读得回来。
  const detection = files.get(media);
  files.clear();
  files.set(saved.videoInfo.uri, detection);
  const old = open(saved, fakeDetectionNative());
  old.api();
  await until(() => old.api().hasDetectionCache, "读回按完整路径存的那份");

  // 已经有识别结果的作品不在打开时读：重新识别要重新找人，「此处补点名」用到时自己会读。
  const done = open({ ...saved, autoAnalysis: { formations: [], segments: [], frames: [], processedAt: "x", applicationStatus: "applied" } }, fakeDetectionNative());
  done.api();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(done.api().hasDetectionCache, false);

  // 本机那份被系统清掉了：照常重新找人，不报错。
  files.clear();
  const evicted = open(moved, fakeDetectionNative());
  evicted.api();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(evicted.api().hasDetectionCache, false);
  const redo = evicted.api().run(evicted.session.state.videoInfo);
  (await until(() => evicted.api().peopleRequest, "重新找完人后问人数")).cancel();
  await redo;
  assert.equal(evicted.native.detectCalls, 1);
});

// 主人 2026-12-25（盲审第七轮 1.4）：点名每点完一次就存，退出再打开接着点。
test("点名点完一次就存进作品；重开接着从下一次点，不重新找人、不再问人数", async () => {
  const files = new Map();
  const stubs = { detectionCache: { __esModule: true, detectionCacheKey: (video) => video.mediaPath ?? video.uri,
    saveDetectionCache: (key, data) => { files.clear(); files.set(key, data); }, loadDetectionCache: async (key) => files.get(key) ?? null } };
  const media = "choreostage-media/video-1.mov";
  const open = (state) => {
    const native = fakeDetectionNative();
    const session = harness(state, { platform: "ios", stubs: { ...stubs, "expo-modules-core": { requireNativeModule: () => native } } });
    const controller = session.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    return { session, native, api: () => session.render(controller) };
  };
  const first = open({ ...harness().state, videoStatus: "loaded",
    videoInfo: { uri: `file:///container-1/${media}`, mediaPath: media, duration: 45 } });
  const leaving = first.api().run(first.session.state.videoInfo);
  (await until(() => first.api().peopleRequest, "问人数")).submit(4);
  await until(() => first.api().anchorNaming?.anchorIndex === 0, "第 1 次点名");
  assert.equal(first.session.state.unfinishedNaming ?? null, null, "还没点完一次：没有东西可存");
  const { revision, sourceRevision } = first.session.state;
  // 画一条不碰到人的镜子线：接着点时线也要在。
  const line = { a: { x: .02, y: 0 }, b: { x: .02, y: 1 }, sidePoint: { x: 0, y: .5 } };
  await first.api().setMirrorExclusion(line);
  markEveryone(first.api);
  const second = await until(() => first.api().anchorNaming?.anchorIndex === 1 && first.api().anchorNaming, "第 2 次点名");
  const saved = first.session.state.unfinishedNaming;
  assert.equal(saved.expectedPeople, 4);
  assert.equal(saved.clicks.length, 1);
  assert.deepEqual(saved.clicks[0].points.map((point) => point.dancer), [1, 2, 3, 4]);
  assert.deepEqual(saved.mirrorExclusion, line);
  assert.equal(saved.finished, false);
  assert.notEqual(first.session.state.revision, revision, "算一次改动，自动保存才会写盘");
  assert.equal(first.session.state.sourceRevision, sourceRevision, "正在点的这一次识别不受影响");
  first.api().cancel();
  await leaving;
  assert.equal(first.api().savedNamings, 1, "取消、退出都不丢");

  // 新的一次打开：内存里什么都没有。应用升级过，完整路径变了。
  const { state } = first.session;
  const reopened = { ...state, videoInfo: { ...state.videoInfo, uri: `file:///container-2/${media}` } };
  const again = open(reopened);
  assert.equal(again.api().savedNamings, 1);
  await until(() => again.api().hasDetectionCache, "读回逐帧结果");
  const resumed = again.api().run(again.session.state.videoInfo);
  assert.equal(again.session.alerts.at(-1)[0], "接着上次的点名？");
  assert.equal(again.session.alerts.at(-1)[1], "上次按 4 位舞者点完了 1 次，编号都留着。重新点名会丢掉它们。");
  assert.deepEqual(again.session.alerts.at(-1)[2].map((button) => [button.text, button.style]), [["接着上次", undefined], ["重新点名", "destructive"]], "going on comes first; the one that discards is marked");
  press(again.session, "接着上次");
  const page = await until(() => again.api().anchorNaming, "接着点名");
  assert.equal(again.native.detectCalls, 0, "没有重新逐帧找人");
  assert.equal(again.api().expectedPeople, 4);
  assert.equal(page.anchorIndex, 1, "从第 2 次点起");
  assert.equal(page.anchorCount, second.anchorCount);
  assert.equal(page.time, second.time, "还是退出时那一页");
  assert.deepEqual(page.points, [undefined, undefined, undefined, undefined], "和以前一样，第 2 次起自己对着小图点");
  assert.deepEqual(page.reference.points.map((point) => point.x), saved.clicks[0].points.map((point) => point.x), "对照小图还是第 1 次点的");
  assert.ok(page.reference.imageUri, "对照小图重新取了画面");
  assert.deepEqual(again.api().mirrorExclusion, line, "镜子线也在");

  // 接着点到出结果：第 1 次点的照样算数，半成品清掉。
  for (let round = 1; again.session.state.unfinishedNaming; round += 1) {
    const at = await until(() => {
      again.session.alerts.splice(0).forEach(([, , buttons]) => buttons?.find((button) => button.style === "cancel")?.onPress());
      return !again.session.state.unfinishedNaming || (again.api().anchorNaming?.anchorIndex === round && again.api().anchorNaming);
    }, `第 ${round + 1} 次点名或结果`);
    if (at === true) break;
    markEveryone(again.api);
    await until(() => !again.session.state.unfinishedNaming || again.session.state.unfinishedNaming.clicks.length === round + 1, "每点完一次就存");
  }
  await resumed;
  assert.equal(again.api().status, "success");
  assert.deepEqual(again.session.state.autoAnalysis.identity.clicks[0], saved.clicks[0]);
  assert.equal(again.api().savedNamings, 0);

  // 重新识别（已经有结果的作品）点到一半走的，打开时也读回逐帧结果，好接着点。
  const redo = open({ ...reopened, autoAnalysis: again.session.state.autoAnalysis });
  redo.api();
  await until(() => redo.api().hasDetectionCache, "有结果的作品也读回来");
});

test("有存着的点名时：选「重新点名」从人数问起；页面上的按钮已经写明的不再问；人数对不上不接", async () => {
  const clicks = [{ pts: 5, points: LANES.map((x, index) => ({ dancer: index + 1, x: x / 1920, y: 500 / 1080 })) }];
  const naming = { expectedPeople: 4, clicks, skipped: [], mirrorExclusion: null, finished: false };
  const start = () => {
    const native = fakeDetectionNative();
    const made = makeHook(native);
    made.h.dispatch({ type: "SAVE_NAMING", payload: { uri: made.videoInfo.uri, naming } });
    return { ...made, api: () => made.h.render(made.hook) };
  };

  const fresh = start();
  const asked = fresh.api().run(fresh.videoInfo);
  press(fresh.h, "重新点名");
  const people = await until(() => fresh.api().peopleRequest, "从人数问起");
  assert.equal(fresh.api().savedNamings, 0, "从头点：上次的不留");
  people.submit(4);
  await until(() => fresh.api().anchorNaming?.anchorIndex === 0, "第 1 次点名");
  fresh.api().cancel();
  await asked;

  const straight = start();
  const resumed = straight.api().run(straight.videoInfo, undefined, { naming: "resume" });
  await until(() => straight.api().anchorNaming?.anchorIndex === 1, "直接接着点");
  assert.deepEqual(straight.h.alerts, []);
  straight.api().cancel();
  await resumed;
  const over = straight.api().run(straight.videoInfo, undefined, { naming: "restart" });
  await until(() => straight.api().peopleRequest, "直接从头点");
  assert.deepEqual(straight.h.alerts, []);
  straight.api().cancel();
  await over;

  const other = start();
  const three = other.api().run(other.videoInfo, 3);
  await until(() => other.api().anchorNaming?.anchorIndex === 0 && other.api().anchorNaming.expectedPeople === 3, "按 3 人从头点");
  assert.deepEqual(other.h.alerts, [], "按 4 人点的不能拿来认 3 个人");
  assert.equal(other.api().savedNamings, 0);
  other.api().cancel();
  await three;

  // 点到一半点「改人数」：确认框说了会清空。
  const changed = start();
  const before = changed.api().run(changed.videoInfo, undefined, { naming: "resume" });
  await until(() => changed.api().anchorNaming, "接着点");
  await changed.api().changeExpectedPeople(3);
  assert.equal(changed.api().savedNamings, 0);
  changed.api().cancel();
  await before;
});

// 盲审第十轮 1.10：点到第 2、3 个时刻后没有办法回上一个，点了下一步才想起第一次编号点错了，只能「取消」整个点名从头来。
const settled = () => new Promise((resolve) => setTimeout(resolve, 420));
/** 现在这一页上，每个编号点在第几个人（从左数）身上。 */
const lanesOf = (points) => points.map((point) => point ? LANES.findIndex((x) => Math.abs(x / 1920 - point.x) < 60 / 1920) : point);
const laneAt = (lane) => ({ x: LANES[lane] / 1920, y: 500 / 1080 });

test("回上一个时刻：看得到也改得了，点到一半的和后面点好的都还在；第一次换了号，后面的跟着换", async () => {
  const native = fakeDetectionNative();
  const { h, hook, videoInfo } = makeHook(native);
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, 4);
  const on = (index) => until(() => api().anchorNaming?.anchorIndex === index && api().anchorNaming, `第 ${index + 1} 次点名`);
  const first = await on(0);
  api().previousNaming();
  assert.equal(api().anchorNaming.anchorIndex, 0, "第 1 次前面没有了");
  markEveryone(api);
  const second = await on(1);
  assert.equal(second.allSaved, true);
  api().selectDancer(1); api().placeNaming(laneAt(0));
  api().selectDancer(4); api().placeNaming(laneAt(3));

  // 回第 1 次：还是那一刻、那张画面，照点过的样子打开。存着的那一次不变。
  api().previousNaming();
  const back = await on(0);
  assert.equal(back.time, first.time);
  assert.equal(back.imageUri, first.imageUri);
  assert.equal(native.extracted.filter((time) => Math.abs(time - first.time) < .1).length, 1, "画面不重新取");
  assert.deepEqual(lanesOf(back.points), [0, 1, 2, 3]);
  assert.equal(back.reference, null, "它自己就是对照的那一张");
  assert.equal(back.leadsLater, true);
  assert.equal(back.allSaved, false, "第 2 次点到一半：现在走会丢");
  assert.equal(back.canUndo, false, "「撤销上一人」只管这一页这一回");
  assert.equal(api().savedNamings, 1);
  // 连点的第二下落在原地换上来的「下一个时刻」上：不算。
  api().confirmNamings();
  assert.equal(api().anchorNaming?.anchorIndex, 0);
  await settled();

  // 1、2 号点反了，换过来。
  api().selectDancer(1); api().placeNaming(laneAt(1));
  assert.deepEqual(lanesOf(api().anchorNaming.points), [1, 0, 2, 3]);
  api().confirmNamings();
  const again = await on(1);
  assert.equal(again.time, second.time);
  assert.deepEqual(lanesOf(again.points), [undefined, 0, undefined, 3], "点到一半的还在，1 号的那个人现在是 2 号");
  assert.equal(again.activeDancer, 1, "接着点还没标的");
  assert.deepEqual(lanesOf(again.reference.points), [1, 0, 2, 3], "对照小图是改过的");
  api().selectDancer(1); api().placeNaming(laneAt(1));
  api().selectDancer(3); api().placeNaming(laneAt(2));
  api().confirmNamings();
  await on(2);
  assert.equal(api().savedNamings, 2);

  // 从第 3 次连着回两次，什么都不改再走回来：都在，也一直存着。
  api().previousNaming();
  api().previousNaming();
  const middle = await on(1);
  assert.equal(middle.allSaved, true, "回来看一眼就走，什么都不丢");
  assert.equal(middle.leadsLater, false);
  assert.equal(api().savedNamings, 2, "回来看的这一次照样存着");
  await settled();
  api().previousNaming();
  await on(0);
  assert.equal(api().savedNamings, 2);
  await settled();
  api().confirmNamings();
  assert.deepEqual(lanesOf((await on(1)).points), [1, 0, 2, 3]);
  api().confirmNamings();
  await on(2);
  for (const [dancer, lane] of [[1, 1], [2, 0], [3, 2], [4, 3]]) { api().selectDancer(dancer); api().placeNaming(laneAt(lane)); }
  api().confirmNamings();
  await pending;
  assert.equal(api().status, "success");
  const { clicks, referenceTime } = h.state.autoAnalysis.identity;
  assert.deepEqual(clicks.map((click) => lanesOf(click.points)), [[1, 0, 2, 3], [1, 0, 2, 3], [1, 0, 2, 3]]);
  assert.equal(referenceTime, first.time);
});

test("退回第一次以后：划镜子线，后面点过的只去掉镜子里的；换掉这一刻，后面点过的要重点", async () => {
  const { h, hook, videoInfo } = makeHook(fakeDetectionNative());
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, 4);
  const on = (index) => until(() => api().anchorNaming?.anchorIndex === index && api().anchorNaming, `第 ${index + 1} 次点名`);
  await on(0); markEveryone(api);
  const second = await on(1); markEveryone(api);
  await on(2);
  api().previousNaming();
  await on(1);
  await settled();
  api().previousNaming();
  const first = await on(0);
  // 最左边那个人在镜子里：这一页和后面那一次各去掉一个。
  const line = { a: { x: .25, y: 0 }, b: { x: .25, y: 1 }, sidePoint: { x: 0, y: .5 } };
  assert.deepEqual(await api().setMirrorExclusion(line), { removedMarks: 2 });
  await api().setMirrorExclusion(null);
  await settled();
  const lost = api().anchorNaming.points.findIndex((point) => !point) + 1;
  api().selectDancer(lost); api().placeNaming(laneAt(0));
  api().confirmNamings();
  const kept = await on(1);
  assert.equal(kept.time, second.time, "点过的时刻没有重挑");
  assert.equal(kept.points.filter(Boolean).length, 3);

  api().previousNaming();
  await on(0);
  api().changeAnchor();
  const moved = await until(() => api().anchorNaming?.anchorIndex === 0 && api().anchorNaming.time !== first.time && api().anchorNaming, "换了一刻");
  assert.equal(moved.leadsLater, false);
  assert.equal(api().savedNamings, 0, "对照的那一张没了，存着的也不能再用");
  await settled();
  markEveryone(api);
  assert.deepEqual((await on(1)).points, [undefined, undefined, undefined, undefined]);
  api().cancel();
  await pending;
});

test("重开以后接着点，也能回上次点的那一次：画面重新取；取不出来就说一声，留在原处", async () => {
  const clicks = [{ pts: 5, points: [0, 1, 3].map((lane) => ({ dancer: lane + 1, ...laneAt(lane) })) }];
  let failing = false;
  const native = fakeDetectionNative({ extractFail: () => failing ? new Error("decode") : null });
  const { h, hook, videoInfo } = makeHook(native);
  h.dispatch({ type: "SAVE_NAMING", payload: { uri: videoInfo.uri, naming: { expectedPeople: 4, clicks, skipped: [], mirrorExclusion: null, finished: false } } });
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, undefined, { naming: "resume" });
  const page = await until(() => api().anchorNaming, "接着点名");
  api().selectDancer(1); api().placeNaming(laneAt(0));
  failing = true;
  api().previousNaming();
  await until(() => h.alerts.length > 0, "说一声");
  assert.equal(h.alerts.at(-1)[0], "上一个时刻的画面没取出来");
  const stayed = await until(() => api().anchorNaming, "留在这一页");
  assert.equal(stayed.time, page.time);
  assert.deepEqual(lanesOf(stayed.points), [0, undefined, undefined, undefined]);
  failing = false;
  await settled();
  api().previousNaming();
  const back = await until(() => api().anchorNaming?.anchorIndex === 0 && api().anchorNaming, "回到第 1 次");
  assert.equal(back.time, 5);
  assert.equal(back.imageUri, `file:///anchor-${native.extracted.at(-1)}.jpg`);
  assert.deepEqual(lanesOf(back.points), [0, 1, null, 3], "那时没点的 3 号是看不见");
  assert.equal(api().savedNamings, 1);
  api().cancel();
  await pending;
});

test("推断编号时被打断：点过的都在，接着识别直接去推断，不用再点", async () => {
  const native = fakeDetectionNative({ duration: 200 });
  const real = harness().load("src/cv/identity/index.ts");
  let breakNow = false;
  let session;
  const { h, hook, videoInfo } = makeHook(native, { duration: 200, stubs: { identity: { ...real,
    runIdentityAsync: (...args) => {
      if (!breakNow) return real.runIdentityAsync(...args);
      breakNow = false;
      session.setAppState("background");
      return Promise.reject(new Error("paused"));
    } } } });
  session = h;
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, 4);
  for (let round = 0; round < 2; round += 1) {
    await until(() => api().anchorNaming?.anchorIndex === round, `第 ${round + 1} 次点名`);
    markEveryone(api);
  }
  const third = await until(() => api().anchorNaming?.anchorIndex === 2 && api().anchorNaming, "第 3 次点名");
  assert.ok(third.anchorCount > 3 && third.canFinishEarly);
  for (let dancer = 1; dancer <= 4; dancer += 1) { api().selectDancer(dancer); api().placeNaming({ x: LANES[dancer - 1] / 1920, y: 500 / 1080 }); }
  breakNow = true;
  api().finishNamingsEarly();
  await pending;
  h.setAppState("active");
  assert.equal(api().interrupted.stage, "identifying");
  assert.equal(api().savedNamings, 3);
  assert.equal(h.state.unfinishedNaming.finished, true, "用户说过就用这几次");
  const { interruptionCopy } = h.load("src/components/workflow/AnalysisStep.tsx");
  assert.deepEqual(interruptionCopy(api().interrupted, api().savedNamings), {
    message: "刚才切到别的 App、接电话或锁屏时，系统暂停了识别。已经点完的 3 次点名都留着。", restartLabel: "接着识别" });

  api().restart();
  await until(() => { assert.equal(api().anchorNaming, null, "不用再点"); return api().status === "success"; }, "直接出结果");
  assert.deepEqual(h.alerts.filter(([title]) => title === "接着上次的点名？"), []);
  assert.equal(h.state.autoAnalysis.identity.clicks.length, 3);
  assert.equal(native.detectCalls, 1);
});

test("有人一次都没点到：问要不要再点一个时刻，点到了就照常出结果；也可以重新填人数", async () => {
  const run = async (choice) => {
    const native = fakeDetectionNative({ duration: 15 });
    const { h, hook, videoInfo } = makeHook(native, { duration: 15 });
    const api = () => h.render(hook);
    const pending = api().run(videoInfo, 4);
    await until(() => { api().identityNotice && api().answerIdentityNotice(true); return api().anchorNaming; }, "第 1 次点名");
    markEveryone(api, [2]);
    await until(() => h.alerts.length, "问 2 号");
    assert.equal(h.alerts.at(-1)[0], "2 号还没有点到过");
    press(h, choice);
    return { h, api, pending };
  };
  const more = await run("再点一个时刻");
  await until(() => more.api().anchorNaming?.anchorIndex === 1, "再给一个时刻");
  markEveryone(more.api);
  await more.pending;
  assert.equal(more.api().status, "success");

  const people = await run("重新填人数");
  await until(() => people.api().peopleRequest, "重新填人数");
  assert.equal(people.api().savedNamings, 0);
  people.api().cancel();
  await people.pending;
});

// ── A2: keep screen on (I-5) ────────────────────────────────────────────────

test("iPad 真单人的新缓存可重开，旧单框缓存复扫失败也不丢", async () => {
  let disk;
  const open = (native, state) => {
    native.comparePoseBackends = async () => [[1, 1], [1, 1], [1, 1]];
    const h = harness(state, { platform: "ios", isPad: true, stubs: {
      "expo-modules-core": { requireNativeModule: () => native },
      detectionCache: { detectionCacheKey: v => v.uri, loadDetectionCache: async () => disk,
        saveDetectionCache: (_, data) => { disk = data; } },
    } });
    const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const run = async () => {
      const started = h.render(hook).run(state.videoInfo);
      const api = await until(() => {
        const a = h.render(hook);
        return (a.peopleRequest || a.status === "failed") && a;
      }, "单人扫描或失败");
      api.peopleRequest?.cancel();
      await started;
      return h.render(hook);
    };
    return { h, run };
  };
  const first = open(fakeDetectionNative({ duration: 12, lanes: [300] }), {
    ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///solo.mov", duration: 12 } });
  await first.run();
  assert.equal(disk.frames.length, 120);
  const next = fakeDetectionNative({ duration: 12, lanes: [300] });
  const after = await open(next, first.h.state).run();
  assert.equal(next.detectCalls, 0);
  assert.equal(after.scanLost, false);
  disk = { ...disk, checkedOnPad: undefined };
  const saved = disk;
  const failed = await open(fakeDetectionNative({ duration: 12, lanes: [] }), first.h.state).run();
  assert.equal(failed.status, "failed");
  assert.equal(failed.scanLost, false);
  assert.equal(failed.hasDetectionCache, false);
  assert.equal(disk, saved);
});

test("iPad 只在同一画面多次复现单框且 CPU 能找到多人时才切换计算路径", async () => {
  for (const [isPad, samples, expected] of [
    [true, [[1, 7], [1, 6], [1, 7], [0, 0], [1, 6]], true],
    [true, [[1, 6], [1, 7], [1, 0]], false],
    [true, [[1, 6], [1, 7], [2, 5], [1, 4]], false],
    [true, [[1, 1], [1, 1], [1, 1]], false],
    [false, [[1, 7], [1, 7], [1, 7]], false],
    [true, null, false],
  ]) {
    const native = fakeDetectionNative({ duration: 12 });
    const detect = native.detectVideo;
    let calls = 0, request;
    native.comparePoseBackends = async () => { calls++; if (!samples) throw Error("probe unavailable"); return samples; };
    native.detectVideo = input => { request = input; return detect(); };
    const { h, hook, videoInfo } = makeHook(native, { isPad, duration: 12 });
    const pending = h.render(hook).run(videoInfo);
    const people = await until(() => h.render(hook).peopleRequest, "等待人数");
    people.cancel();
    await pending;
    assert.equal(calls, Number(isPad));
    assert.equal(request.cpuOnly === true, expected);
    assert.equal(native.detectCalls, 1);
  }
});

test("锁屏活动只汇报检测进度，后台挂起、取消或中断后旧回调不能重新启动", async () => {
  for (const interrupt of [false, true]) {
    const native = fakeDetectionNative({ duration: 45, hold: true });
    const events = [];
    native.reportRecognition = (...args) => events.push(args);
    const { h, hook, videoInfo } = makeHook(native);
    const pending = h.render(hook).run(videoInfo, 4);
    await until(() => native.release, "detecting");
    try {
      assert.deepEqual(events.at(-1), ["detecting", -1]);
      await until(() => events.at(-1)[1] === 50, "50 percent");
      h.setAppState("background");
      assert.deepEqual(events.at(-1), ["paused", 50], "锁屏后保留最后一次实测进度");
      // 系统挂起前若还能读到一次新进度，保持锁屏文案，不宣称会继续在后台运行。
      native.getDetectionProgress = () => ({ processed: 6, expected: 10, running: true });
      await until(() => events.at(-1)[1] === 60, "锁屏后最后一次实测");
      assert.deepEqual(events.at(-1), ["paused", 60]);
      if (interrupt) {
        native.fail(new Error("interrupted"));
      } else {
        h.setAppState("active");
        assert.deepEqual(events.at(-1), ["detecting", 60]);
        h.render(hook).cancel();
        native.release();
      }
      await pending;
      h.setAppState("active");
      h.render(hook);
      assert.deepEqual(events.at(-1), [interrupt ? "interrupted" : "cancelled", -1]);
    } finally {
      h.render(hook).cancel();
      native.release();
      await pending;
    }
  }
});

test("A2: keep-screen-on tracks active foreground analysis stages and always turns off on background, precheck, cancel, and unmount", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native, { platform: "ios" });

  // Idle -> not enabled
  h.render(hook);
  assert.deepEqual(native.idleCalls, []);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.release, "detecting");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "enabled during detecting");

  // Going to background disables idle timer prevention
  h.setAppState("background");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), false, "disabled in background");

  // Returning to active while still detecting re-enables it
  h.setAppState("active");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "re-enabled when back to active");

  // Finish detection -> enters naming -> stays enabled
  native.release();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "enabled during naming");

  // Complete all 3 namings -> reaches precheck card -> disabled on precheck
  h.render(hook).confirmNamings();
  for (const round of [1, 2]) {
    const naming = await until(() => {
      const n = h.render(hook).anchorNaming;
      return n?.anchorIndex === round ? n : null;
    }, `naming ${round + 1}`);
    for (const box of naming.boxes) {
      h.render(hook).placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
    }
    h.render(hook).confirmNamings();
  }
  // 2026-12-04：点完名不再停在预检卡上，直接推断 -> finishes -> disabled at end
  await pending;
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), false, "disabled after completion");

  // Unmount during active stage must also disable keep-screen-on
  const native2 = fakeDetectionNative({ duration: 45, hold: true });
  const second = makeHook(native2, { platform: "ios" });
  const p2 = second.h.render(second.hook).run(second.videoInfo, 4);
  await until(() => native2.release, "second detecting");
  second.h.render(second.hook);
  assert.equal(native2.idleCalls.at(-1), true);
  second.h.unmount();
  assert.equal(native2.idleCalls.at(-1), false, "disabled on unmount");
  native2.release();
  await p2;
});

// 独立复查 2026-12-23：核对阶段（一轮点名点完后那十几秒）没有点名页也没有触摸，以前不在亮屏名单里，
// 屏幕会自己锁上，识别被当成切后台打断。现在每个阶段都亮屏。
test("A2: the screen stays on in every stage, including the check after a naming round", () => {
  const { shouldKeepScreenOn } = harness().load("src/hooks/useAutoFormationAnalysis.ts");
  const base = { appState: "active", stage: null, anchorNaming: null, identityNotice: null, interrupted: null };
  for (const stage of ["detecting", "preparing", "checking", "identifying"]) {
    assert.equal(shouldKeepScreenOn({ ...base, stage }), true, stage);
    assert.equal(shouldKeepScreenOn({ ...base, stage, appState: "background" }), false, `${stage} in background`);
  }
  assert.equal(shouldKeepScreenOn(base), false, "idle");
  assert.equal(shouldKeepScreenOn({ ...base, anchorNaming: {} }), true, "naming page");
});

// ── A3: background interruption & restart (I-2) ─────────────────────────────

test("A3: brief inactive state does not trigger interruption", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.release, "detecting");
  h.setAppState("inactive");
  h.setAppState("active");
  native.fail(new Error("decode failed"));
  await pending;

  const api = h.render(hook);
  assert.equal(api.interrupted, null, "inactive alone must not be treated as background interruption");
  assert.equal(api.status, "failed");
});

test("A3: backgrounding during detecting -> failure becomes interrupted on return, restart re-runs detection", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.pending.length === 1, "first detection");
  h.setAppState("background");
  native.pending[0].reject(new Error("AVAssetReader failed"));
  await pending;

  // Still in background -> not shown yet until returning to active
  h.setAppState("active");
  const api = h.render(hook);
  assert.deepEqual(api.interrupted, { stage: "detecting", hasDetectionCache: false });
  assert.deepEqual(h.alerts, [], "interruption shows card instead of error alert");

  // restart() re-runs detection from scratch
  api.restart();
  await until(() => native.pending.length === 2, "restarted detection");
  assert.equal(h.render(hook).interrupted, null);
  native.pending[1].resolve();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming after restart");
  h.render(hook).cancel();
});

test("A3: backgrounding during preparing with detection cache -> restart skips detection and goes to naming 1", async () => {
  let shouldFailExtract = true;
  const native = fakeDetectionNative({
    duration: 45,
    extractFail: () => (shouldFailExtract ? new Error("frame extraction failed in background") : null),
  });
  const { h, hook, videoInfo } = makeHook(native);

  // Override extractVideoFrame to allow backgrounding right before rejection
  let rejectExtract;
  native.extractVideoFrame = ({ time }) => {
    native.extracted.push(time);
    if (shouldFailExtract) {
      return new Promise((_res, rej) => { rejectExtract = rej; });
    }
    return Promise.resolve({ uri: `file:///anchor-${time}.jpg`, timestamp: time, imageSize: { width: 1920, height: 1080 } });
  };

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => rejectExtract, "preparing frame extraction");
  assert.equal(native.detectCalls, 1);

  h.setAppState("background");
  rejectExtract(new Error("background interrupted"));
  await pending;

  h.setAppState("active");
  const api = h.render(hook);
  assert.deepEqual(api.interrupted, { stage: "preparing", hasDetectionCache: true });

  shouldFailExtract = false;
  api.restart();
  const naming = await until(() => h.render(hook).anchorNaming, "naming 1 after cached restart");
  assert.equal(naming.anchorIndex, 0);
  assert.equal(native.detectCalls, 1, "restart with cache must not re-run detectVideo");
  h.render(hook).cancel();
});

test("A3: backgrounding during naming does nothing and preserves naming state", async () => {
  const native = fakeDetectionNative({ duration: 45 });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  const before = await until(() => h.render(hook).anchorNaming, "naming 1");
  h.setAppState("background");
  h.setAppState("active");
  const api = h.render(hook);
  assert.equal(api.interrupted, null);
  assert.equal(api.anchorNaming?.time, before.time);
  assert.equal(api.anchorNaming?.anchorIndex, 0);

  api.cancel();
  await pending;
});

// ── A4: cancel naming keeps detection cache & naming counters (I-3) ─────────

test("A4: cancelling naming retains detectionCacheRef, exposes hasDetectionCache, namingIndex, namingHistoryLength", async () => {
  const native = fakeDetectionNative({ duration: 45 });
  const { h, hook, videoInfo } = makeHook(native);

  assert.equal(h.render(hook).hasDetectionCache, false);
  assert.equal(h.render(hook).namingIndex, 0);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  const firstRun = h.render(hook).run(videoInfo, 4);
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");

  let api = h.render(hook);
  assert.equal(api.hasDetectionCache, true);
  assert.equal(api.namingIndex, 1);
  assert.equal(api.namingHistoryLength, 0, "auto-numbered round starts with 0 manual edits");

  // Manual edit increments namingHistoryLength; undo decrements it
  api.selectDancer(1);
  api.placeNaming({ x: LANES[1] / 1920, y: 500 / 1080 });
  assert.equal(h.render(hook).namingHistoryLength, 1);
  h.render(hook).undoNaming();
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Move to naming 2 -> namingIndex becomes 2
  h.render(hook).confirmNamings();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "naming 2");
  assert.equal(h.render(hook).namingIndex, 2);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Cancel naming -> cache is preserved!
  h.render(hook).cancel();
  await firstRun;
  assert.equal(h.render(hook).hasDetectionCache, true, "cancelling naming must preserve detection cache");
  assert.equal(h.render(hook).namingIndex, 0);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Running again reuses cache without calling detectVideo a second time（第 1 次已经点完存着：选「重新点名」从头点）
  const secondRun = h.render(hook).run(videoInfo, 4);
  press(h, "重新点名");
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "second run naming 1");
  assert.equal(native.detectCalls, 1, "detection cache reused after cancelling naming");
  h.render(hook).cancel();
  await secondRun;

  // Replacing the video (sourceRevision change) invalidates the cache
  h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///other.mov", duration: 45 } });
  h.render(hook);
  assert.equal(h.render(hook).hasDetectionCache, false);
});

// ── A5: expectedPeople, typicalDetectedCount, changeExpectedPeople (I-4) ────

test("A5: typicalDetectedCount computes median and changeExpectedPeople reuses cache to restart naming 1", async () => {
  const native = fakeDetectionNative({ duration: 45, lanes: [300, 700, 1100, 1500] });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");
  assert.equal(h.render(hook).expectedPeople, 4);
  assert.equal(h.render(hook).typicalDetectedCount, 4);

  // Advance to naming 2 so we verify changeExpectedPeople resets back to naming 1
  h.render(hook).confirmNamings();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "naming 2");
  assert.equal(h.render(hook).namingIndex, 2);

  const res = await h.render(hook).changeExpectedPeople(3);
  assert.deepEqual(res, { ok: true });
  const naming = await until(() => {
    const n = h.render(hook).anchorNaming;
    return n?.anchorIndex === 0 && n?.expectedPeople === 3 ? n : null;
  }, "restarted naming 1 with 3 people");
  assert.equal(naming.expectedPeople, 3);
  assert.equal(h.render(hook).expectedPeople, 3);
  assert.equal(h.render(hook).namingIndex, 1);
  assert.equal(h.render(hook).namingHistoryLength, 0);
  assert.equal(native.detectCalls, 1, "changeExpectedPeople must not re-run detectVideo");

  h.render(hook).cancel();
  await pending;
});

test("A5: changeExpectedPeople failure keeps naming state and detection cache intact with Chinese reason", async () => {
  const native = fakeDetectionNative({ duration: 45, lanes: [300, 700, 1100, 1500] });
  let rejectAnchorsFor = null;
  const realIdentity = harness().load("src/cv/identity/index.ts");
  const identityStub = {
    ...realIdentity,
    selectAnchorTimes: (video, k) => (k === rejectAnchorsFor ? [] : realIdentity.selectAnchorTimes(video, k)),
  };
  const { h, hook, videoInfo } = makeHook(native, { stubs: { identity: identityStub } });

  const pending = h.render(hook).run(videoInfo, 4);
  const beforeNaming = await until(() => h.render(hook).anchorNaming?.anchorIndex === 0 && h.render(hook).anchorNaming, "naming 1");

  rejectAnchorsFor = 9;
  const result = await h.render(hook).changeExpectedPeople(9);
  assert.equal(result.ok, false);
  assert.ok(typeof result.reason === "string" && result.reason.length > 0);
  assert.match(result.reason, /[\u4e00-\u9fff]/, "reason must be Chinese user-facing text");

  const after = h.render(hook);
  assert.ok(after.anchorNaming, "must remain in naming state on failure");
  assert.equal(after.anchorNaming.expectedPeople, beforeNaming.expectedPeople);
  assert.equal(after.anchorNaming.time, beforeNaming.time);
  assert.equal(after.expectedPeople, 4);
  assert.equal(after.hasDetectionCache, true, "detection cache must be preserved");

  after.cancel();
  await pending;
});

test("镜子线在点名中即时过滤，改人数保留镜面，清除后恢复缓存框", async () => {
  const native = fakeDetectionNative();
  const {h,hook,videoInfo} = makeHook(native);
  const pending = h.render(hook).run(videoInfo);
  (await until(()=>h.render(hook).peopleRequest,"人数")).submit(4);
  await until(()=>h.render(hook).anchorNaming,"点名");
  const line={a:{x:.25,y:0},b:{x:.25,y:1},sidePoint:{x:0,y:.5}};
  assert.deepEqual(await h.render(hook).setMirrorExclusion(line), {removedMarks:1});
  let api=h.render(hook);
  assert.equal(api.mirrorTypicalCount,3);
  assert.equal(api.anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  assert.deepEqual(api.anchorNaming.points.map(p=>p?.x),[700/1920,1100/1920,1500/1920,undefined]);
  await api.changeExpectedPeople(3);
  await until(()=>h.render(hook).anchorNaming?.expectedPeople===3,"改人后点名");
  api=h.render(hook);
  assert.equal(api.anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  assert.equal(api.mirrorTypicalCount,3);
  await api.setMirrorExclusion(null);
  assert.equal(h.render(hook).anchorNaming.boxes.filter(b=>!b.inMirror).length,4);
  h.render(hook).cancel();
  await pending;
});

test("已有识别结果改镜子线重算原点名，不占用补点名次数", async () => {
  const native = fakeDetectionNative();
  const {h,hook,videoInfo} = makeHook(native);
  const pending = h.render(hook).run(videoInfo,4);
  for(let i=0;i<3;i++){
    const n=await until(()=>{const n=h.render(hook).anchorNaming;return n?.anchorIndex===i?n:null},"原点名");
    if(!n.autoNumbered) for(const b of n.boxes) h.render(hook).placeNaming({x:(b.x1+b.x2)/2,y:(b.y1+b.y2)/2});
    h.render(hook).confirmNamings();
  }
  await pending;
  const line={a:{x:.25,y:0},b:{x:.25,y:1},sidePoint:{x:0,y:.5}};
  assert.deepEqual(await h.render(hook).setMirrorExclusion(line),{removedMarks:3});
  const saved=h.state.autoAnalysis ?? h.state.analysisPreview;
  assert.deepEqual(saved.identity.mirrorExclusion,line);
  assert.deepEqual(saved.targetPoints,saved.identity.clicks.find(c=>c.pts===saved.identity.referenceTime).points.map(({x,y})=>({x,y})));
  assert.equal(saved.identity.clicks.length,3);
  assert.ok(saved.identity.clicks.every(c=>c.points.length===3));
  assert.ok(saved.frames.every(f=>f.rawDetectionCount===3));
  assert.equal(native.detectCalls,1);
});

const reviewLine = {a:{x:.25,y:0}, b:{x:.25,y:1}, sidePoint:{x:0,y:.5}};

// 盲审第九轮 4.1：换过号以后再把所有人点一遍，旧点名、对调、新点名互相打架，换过号的两人在前面几个队形里变成「?」。
for (const [name, at, stillSwapped] of [["点的是对调以前的画面：对调照旧", 5, true], ["点名把对调换了回来：以这次点名为准", 30, false]]) {
  test(`换过号再补点名，${name}，别处的编号不变`, async () => {
    const { h, hook, videoInfo } = makeHook(fakeDetectionNative());
    const pending = h.render(hook).run(videoInfo, 4);
    for (let round = 0; round < 3; round += 1) {
      await until(() => h.render(hook).anchorNaming?.anchorIndex === round, `点名 ${round + 1}`);
      markEveryone(() => h.render(hook));
    }
    await pending;
    assert.equal(h.render(hook).swapDancersFrom(20, 2, 3), true);
    await until(() => h.render(hook).lastSwap?.applied && !h.render(hook).busyText, "对调");
    const numbersAt = (time) => {
      const run = h.state.autoAnalysis ?? h.state.analysisPreview;
      const frame = run.frames.find((item) => Math.abs(item.timestamp - time) < 0.05);
      return LANES.map((x) => frame.persons.find((person) => Math.abs((person.bbox.x1 + person.bbox.x2) / 2 - x) < 1)?.targetDancerId);
    };
    assert.deepEqual([5, 19, 21, 44].map(numbersAt), [[1, 2, 3, 4], [1, 2, 3, 4], [1, 3, 2, 4], [1, 3, 2, 4]]);
    const repair = h.render(hook).addNamingAt(at);
    await until(() => h.render(hook).anchorNaming?.repair, "补点");
    markEveryone(() => h.render(hook));
    const outcome = await repair;
    assert.equal(outcome.kind, "done");
    const after = stillSwapped ? [1, 3, 2, 4] : [1, 2, 3, 4];
    assert.deepEqual([5, 19, 21, 44].map(numbersAt), [[1, 2, 3, 4], [1, 2, 3, 4], after, after]);
    const run = h.state.autoAnalysis ?? h.state.analysisPreview;
    assert.equal(run.identity.corrections.length, stillSwapped ? 1 : 0);
    assert.deepEqual(outcome.withdrawnSwaps, stillSwapped ? undefined : [{ a: 2, b: 3 }]);
    assert.ok(run.formations.every((formation) => formation.dancers.every((dancer) => !dancer.unidentified)));
  });
}

test("取消补点后，叠加层与再次补点使用同一条已保存线", async () => {
  const {h,hook,videoInfo} = makeHook(fakeDetectionNative());
  const pending = h.render(hook).run(videoInfo,4);
  for (let i=0; i<3; i++) {
    const page=await until(()=>{const n=h.render(hook).anchorNaming; return n?.anchorIndex===i?n:null}, "原点名");
    if (!page.autoNumbered) for (const b of page.boxes) h.render(hook).placeNaming({x:(b.x1+b.x2)/2,y:(b.y1+b.y2)/2});
    h.render(hook).confirmNamings();
  }
  await pending;
  const repair=h.render(hook).addNamingAt(5);
  await until(()=>h.render(hook).anchorNaming?.repair,"补点");
  await h.render(hook).setMirrorExclusion(reviewLine);
  assert.equal(h.render(hook).anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  assert.equal(h.render(hook).anchorNaming.reference.points.filter(Boolean).length,3);
  h.render(hook).cancel();
  assert.equal((await repair).kind,"cancelled");
  const again=h.render(hook).addNamingAt(5);
  await until(()=>h.render(hook).anchorNaming?.repair,"再次补点");
  const api=h.render(hook);

  assert.deepEqual(api.mirrorExclusion,null);
  assert.equal(api.anchorNaming.boxes.filter(b=>b.inMirror).length,0);
  api.cancel();
  await again;
});

test("镜像框重叠时，保留真人框中的合法点", () => {
  const {load}=harness();
  const {cleanClicks,filterMirrorDetections}=load("src/cv/mirrorExclusion.ts");
  const {describeClickProblems}=load("src/text/identityText.ts");
  const data={imageSize:{width:100,height:100},frames:[{timestamp:0,detections:[{score:.9,bbox:{x1:17,x2:30,y1:10,y2:80}},{score:.9,bbox:{x1:23,x2:39,y1:10,y2:80}}]}]};
  const points=[{dancer:1,x:.28,y:.4}];
  assert.equal(filterMirrorDetections(data,reviewLine).frames[0].detections.length,1);
  assert.deepEqual(describeClickProblems([{x1:.23,x2:.39,y1:.1,y2:.8}],points),[null]);
  assert.deepEqual(cleanClicks([{pts:0,points}],data,reviewLine,load("src/cv/identity/index.ts").prepareIdentityVideo(load("src/cv/identityFrames.ts").toIdentityFrames(filterMirrorDetections(data,reviewLine)),data.imageSize,{hz:10}))[0].points,points);
});

test("有镜子线重跑时，人数预填取过滤后的框", async () => {
  const {h,hook,videoInfo} = makeHook(fakeDetectionNative());
  const first = h.render(hook).run(videoInfo,4);
  for (let i=0;i<3;i++) {
    const page=await until(()=>{const n=h.render(hook).anchorNaming;return n?.anchorIndex===i?n:null},"点名");
    if (!page.autoNumbered) for (const b of page.boxes) h.render(hook).placeNaming({x:(b.x1+b.x2)/2,y:(b.y1+b.y2)/2});
    h.render(hook).confirmNamings();
  }
  await first;
  await h.render(hook).setMirrorExclusion(reviewLine);
  const pending=h.render(hook).run(videoInfo);
  const req=await until(()=>h.render(hook).peopleRequest,"人数");
  assert.equal(h.render(hook).mirrorTypicalCount,3);
  assert.equal(req.initial,3);

  h.render(hook).cancel();
  await pending;
});



test("点名帧里的伴舞链在遮挡后接到真主舞，重新出现的框解除否决", async () => {
  const {load}=harness();
  const {runIdentity,runIdentityAsync,prepareIdentityVideo}=load("src/cv/identity/index.ts");
  const box=x=>({bbox:[x-5,10,x+5,50],score:.99});
  // 0–0.9 秒：左边是已点名的主舞，右边是没点的伴舞。
  // 从 1 秒起：遮挡后右侧框实际属于主舞，伴舞退出。两人始终同框的部分只有点名以前。
  const frames=Array.from({length:40},(_,pos)=>({pts:pos/10,detections:pos<10?[box(30),box(70)]:[box(70)]}));
  const video=prepareIdentityVideo(frames,{width:100,height:100},{hz:10,colourCues:false});
  const clicks=[{pts:.5,points:[{dancer:1,x:.3,y:.3}]}];
  const colourFallback=prepareIdentityVideo(frames,{width:100,height:100},{hz:10});
  const sync=runIdentity(video,1,clicks,{colourFallback});
  const asyncResult=await runIdentityAsync(video,1,clicks,{pause:async()=>{},isCurrent:()=>true},{colourFallback});

  assert.deepEqual(asyncResult.excludedDetections,sync.excludedDetections);
  assert.ok(sync.excludedDetections.some(d=>d.pos===5));
  assert.ok(!sync.excludedDetections?.some(d=>d.pos>=10));
  const {buildIdentityPoseFrames}=load("src/cv/identityFrames.ts");
  const data={imageSize:{width:100,height:100},frames:frames.map(f=>({timestamp:f.pts,detections:f.detections.map(d=>{
    const [x1,y1,x2,y2]=d.bbox;
    return {bbox:{x1,y1,x2,y2},score:d.score,footPoint:{x:(x1+x2)/2,y:y2}};
  })}))};
  const last=buildIdentityPoseFrames(data,sync.labels,1,10,sync.excludedDetections).at(-1);
  assert.equal(last.detectionCandidates.length,1);

});



test("回放用复核页选择的同一份点名、人数和镜面", () => {
  const {replayReviewRun}=harness().load("tools/pose-eval/replayReviewSource.ts");
  const runs={autoAnalysis:{expectedPeople:2,identity:{clicks:[],mirrorExclusion:null}},
    analysisPreview:{expectedPeople:1,identity:{clicks:[{pts:1}],mirrorExclusion:reviewLine}}};
  assert.equal(replayReviewRun({...runs,reviewSource:"preview"}),runs.analysisPreview);
  assert.equal(replayReviewRun({...runs,reviewSource:"current"}),runs.autoAnalysis);
  assert.equal(replayReviewRun(runs),runs.analysisPreview);
  assert.equal(replayReviewRun({clicks:[]}),undefined);
});

test("人数不符弹窗的改人数重跑保留首次划的线", async () => {
  const {h,hook,videoInfo}=makeHook(fakeDetectionNative());
  const pending=h.render(hook).run(videoInfo,4);
  await until(()=>h.render(hook).anchorNaming,"首次点名");
  await h.render(hook).setMirrorExclusion(reviewLine);
  assert.equal(h.render(hook).anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  h.render(hook).selectDancer(4);
  h.render(hook).skipNaming();
  h.render(hook).confirmNamings();
  const alert=await until(()=>h.alerts.find(x=>x[0].includes("是不是只有")),"人数不符弹窗");
  alert[2][1].onPress();
  await pending;
  await until(()=>h.render(hook).anchorNaming?.expectedPeople===3,"三人重跑");
  const api=h.render(hook);

  assert.deepEqual(api.mirrorExclusion,reviewLine);
  assert.equal(api.anchorNaming.boxes.filter(b=>!b.inMirror).length,3);
  api.cancel();
});

test("超员状态未变时，负证据不跨采样缺口传播", async () => {
  const {load}=harness();
  const {runIdentity,runIdentityAsync,prepareIdentityVideo}=load("src/cv/identity/index.ts");
  const box=x=>({bbox:[x-5,10,x+5,50],score:.99});
  // 0–0.9 秒，左主舞右伴舞；1 秒起，左边换成另一伴舞，右边为重现的主舞。
  const frames=Array.from({length:40},(_,pos)=>({pts:pos/10+(pos>=10?.2:0),detections:[box(30),box(70)]}));
  const video=prepareIdentityVideo(frames,{width:100,height:100},{hz:10,colourCues:false});
  const clicks=[{pts:.5,points:[{dancer:1,x:.3,y:.3}]}];
  const colourFallback=prepareIdentityVideo(frames,{width:100,height:100},{hz:10});
  const opts={colourFallback};
  const sync=runIdentity(video,1,clicks,opts);
  const asyncResult=await runIdentityAsync(video,1,clicks,{pause:async()=>{},isCurrent:()=>true},opts);
  assert.deepEqual(asyncResult.excludedDetections,sync.excludedDetections);
  assert.equal(sync.excludedDetections.length,10);
  assert.deepEqual(sync.excludedDetections.at(-1),{pos:9,det:1});

});

test("历史点清理把经候选去重删除的蓝框不当作有效命中", () => {
  const {load}=harness();
  const {cleanClicks,filterMirrorDetections,mirrorBoxes,onlyMirrorHit}=load("src/cv/mirrorExclusion.ts");
  const {toIdentityFrames}=load("src/cv/identityFrames.ts");
  const {anchorBoxesAt, prepareIdentityVideo}=load("src/cv/identity/index.ts");
  const data={imageSize:{width:100,height:100},detectionFps:10,frames:[{timestamp:0,detections:[
    {bbox:{x1:17,x2:32,y1:10,y2:80},score:.99},{bbox:{x1:24,x2:44,y1:10,y2:80},score:.5},{bbox:{x1:26,x2:46,y1:10,y2:80},score:.9}
  ]}]};
  const point={dancer:1,x:.245,y:.4};
  const filtered=prepareIdentityVideo(toIdentityFrames(filterMirrorDetections(data,reviewLine)),data.imageSize,{hz:10});
  assert.equal(anchorBoxesAt(filtered,0).boxes.length,1);
  assert.equal(anchorBoxesAt(filtered,0).boxes[0].bbox[0],26);
  assert.equal(onlyMirrorHit(point,mirrorBoxes(data,0,reviewLine)),true);
  assert.deepEqual(cleanClicks([{pts:0,points:[point]}],data,reviewLine,filtered)[0].points,[]);
});


// 水平线以下是镜面。四个人同一帧的框底会一起落在线上方（680）或下方（720）。
const floorLine = { a: { x: 0, y: .65 }, b: { x: 1, y: .65 }, sidePoint: { x: .5, y: .95 } };

async function startMirrorNaming(t, duration, above, adjacent = false) {
  const native = fakeDetectionNative({ duration });
  const detect = native.detectVideo;
  native.detectVideo = async () => {
    const data = await detect();
    if (adjacent) data.frames[1].t = .04;
    for (const frame of data.frames) {
      for (const box of frame.d) box[3] = box[6] = above(frame.t) ? 680 : 720;
    }
    return data;
  };
  const { h, hook, videoInfo } = makeHook(native, { duration });
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, 4);
  t.after(async () => { api().cancel(); await pending; });
  const first = await until(() => api().anchorNaming, "第一次点名");
  assert.equal(first.time, 0);
  assert.equal(first.points.filter(Boolean).length, 4);
  return { api, first };
}

test("首次点名改镜子线：当前截图全部变灰时不能借相邻 40 ms 的框或存入错误编号", async (t) => {
  const { api, first } = await startMirrorNaming(t, 45, time => time === .04, true);
  const result = await api().setMirrorExclusion(floorLine);
  const current = api().anchorNaming;
  assert.equal(current.imageUri, first.imageUri);
  assert.deepEqual(current.boxes.map(b => b.inMirror), [true, true, true, true]);
  assert.deepEqual(current.boxes.map(b => Math.round(b.y2 * 1080)), [720, 720, 720, 720]);
  assert.equal(result.removedMarks, 4);
  assert.equal(current.points.filter(Boolean).length, 0);
  api().confirmNamings();
  assert.ok(api().anchorNaming);
  assert.equal(api().savedNamings, 0);
  await api().setMirrorExclusion(null);
  assert.equal(api().anchorNaming.boxes.filter(b => !b.inMirror).length, 4);
});

test("首次点名改镜子线：退回已取好的首张截图也不能借用旁边一帧", async (t) => {
  const { api, first } = await startMirrorNaming(t, 45, time => time !== 0, true);
  api().confirmNamings();
  await until(() => api().anchorNaming?.anchorIndex === 1, "第二次点名");
  await api().setMirrorExclusion(floorLine);
  api().previousNaming();
  const returned = await until(() => api().anchorNaming?.anchorIndex === 0 && api().anchorNaming, "退回首张");
  assert.equal(returned.imageUri, first.imageUri);
  assert.deepEqual(returned.boxes.map(b => b.inMirror), [true, true, true, true]);
  assert.equal(returned.points.filter(Boolean).length, 0);
});

test("首次点名改镜子线：只剩当前时刻不能换，清线后又能换", async (t) => {
  const { api, first } = await startMirrorNaming(t, 45, time => time === 0);
  assert.equal(first.canChangeAnchor, true);
  await api().setMirrorExclusion(floorLine);
  assert.equal(api().anchorNaming.canChangeAnchor, false);
  api().changeAnchor();
  assert.equal(api().anchorNaming.imageUri, first.imageUri);
  await api().setMirrorExclusion(null);
  assert.equal(api().anchorNaming.canChangeAnchor, true);
  api().changeAnchor();
  await until(() => api().anchorNaming?.time > 0, "清线后换到有人的时刻");
});

test("首次点名改镜子线：清掉未点过的候选队列后有时刻可换，不会困在全灰画面", async (t) => {
  const { api, first } = await startMirrorNaming(t, 21, time => time !== 0);
  assert.equal(first.canChangeAnchor, false);
  await api().setMirrorExclusion(floorLine);
  assert.equal(api().anchorNaming.canChangeAnchor, true);
  api().changeAnchor();
  const next = await until(() => api().anchorNaming, "换到线外有人那一刻");
  assert.equal(next.time, 5);
  assert.equal(next.boxes.filter(b => !b.inMirror).length, 4);
});

test("补点名换时刻：网格候选用尽后仍能换到同号矛盾后的另一帧", async (t) => {
  const native = fakeDetectionNative({ duration: 60 });
  const detect = native.detectVideo;
  native.detectVideo = async () => {
    const data = await detect();
    // 除首尾和 30 秒外，5 秒网格上没人。网格之间仍可按冲突挑点。
    for (const frame of data.frames) if (frame.t % 5 === 0 && frame.t !== 0 && frame.t !== 30) frame.d = [];
    return data;
  };
  const identity = {
    ...harness().load("src/cv/identity/index.ts"),
    runIdentityAsync: async () => ({ labels: [], conflictEvents: [{ time: 11, dancers: [1, 2] }] }),
  };
  const { h, hook, videoInfo } = makeHook(native, { duration: 60, stubs: { identity } });
  const api = () => h.render(hook);
  const pending = api().run(videoInfo, 4);
  t.after(async () => { api().cancel(); await pending; });
  for (const index of [0, 1, 2]) {
    await until(() => api().anchorNaming?.anchorIndex === index, "完成一轮点名");
    markEveryone(api);
  }
  await until(() => h.alerts.some(([title]) => title.includes("建议再补点")), "建议补点");
  press(h, "再点 2 次");
  const extra = await until(() => api().anchorNaming, "同号矛盾后补点");
  assert.equal(extra.time, 11.5);
  assert.equal(extra.canChangeAnchor, true);
  api().changeAnchor();
  const other = await until(() => api().anchorNaming, "同号矛盾后的另一帧");
  assert.equal(other.time, 11.6);
  assert.equal(other.reason.conflict, true);
});

test("原点名帧的框全被镜子线划掉时，历史点不迁到半个周期内的邻帧（审查第 3 轮）", () => {
  const {load}=harness();
  const {cleanClicks,filterMirrorDetections}=load("src/cv/mirrorExclusion.ts");
  const {toIdentityFrames}=load("src/cv/identityFrames.ts");
  const {prepareIdentityVideo}=load("src/cv/identity/index.ts");
  const data={imageSize:{width:100,height:100},detectionFps:10,frames:[
    {timestamp:0.96,detections:[{bbox:{x1:17,x2:32,y1:10,y2:80},score:.99}]},
    {timestamp:1.0,detections:[{bbox:{x1:20,x2:40,y1:10,y2:80},score:.99}]},
  ]};
  const point={dancer:1,x:.245,y:.4};
  const filtered=prepareIdentityVideo(toIdentityFrames(filterMirrorDetections(data,reviewLine)),data.imageSize,{hz:10});
  assert.deepEqual(cleanClicks([{pts:0.96,points:[point]}],data,reviewLine,filtered)[0].points,[]);
  // 原帧还有保留的框时照旧：点命中保留框就留下。
  assert.deepEqual(cleanClicks([{pts:1.0,points:[point]}],data,reviewLine,filtered)[0].points,[point]);
});

test("改线清空原参考帧后，存档重开仍用后续有效帧的小图与缺号", async () => {
  let cache;
  const native = fakeDetectionNative({lanes:[300,700,1100,1500,1800]});
  const stubs = {
    detectionCache: {detectionCacheKey: uri=>uri, saveDetectionCache: (_key,data)=>{cache=data}, loadDetectionCache: async()=>cache},
    "@react-native-async-storage/async-storage": {},
  };
  const {h, hook, videoInfo} = makeHook(native,{stubs});
  const pending = h.render(hook).run(videoInfo,4);
  for (let i=0;i<3;i++) {
    const page = await until(()=>{const n=h.render(hook).anchorNaming;return n?.anchorIndex===i?n:null},"完整点名");
    if (!page.autoNumbered) for (const b of page.boxes.slice(0,4)) h.render(hook).placeNaming({x:(b.x1+b.x2)/2,y:(b.y1+b.y2)/2});
    h.render(hook).confirmNamings();
  }
  await pending;
  const source = h.state.autoAnalysis ?? h.state.analysisPreview;
  const [first, second] = source.identity.clicks.slice().sort((a,b)=>a.pts-b.pts);
  const clicks = [
    {...first,points:first.points.filter(p=>p.dancer===1)},
    {...second,points:second.points.filter(p=>p.dancer===2 || p.dancer===4)},
  ];
  const run = {...source,identity:{...source.identity,referenceTime:first.pts,clicks}};
  const reopen = state => {
    const session = harness({...h.state,...state},{platform:"ios",stubs:{...stubs,"expo-modules-core":{requireNativeModule:()=>native}}});
    const controller=session.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    return {session,api:()=>session.render(controller)};
  };
  const firstOpen = reopen({autoAnalysis:run,analysisPreview:null,reviewSource:"current"});
  assert.deepEqual(await firstOpen.api().setMirrorExclusion(reviewLine),{removedMarks:1});
  const {exportProjectJSON,importProjectJSON}=firstOpen.session.load("src/services/projectStorage.ts");
  const file=importProjectJSON(exportProjectJSON(firstOpen.session.state,firstOpen.session.editor));
  assert.equal(file.autoAnalysis.identity.referenceTime,second.pts);
  assert.equal(file.autoAnalysis.identity.clicks[0].points.length,0);
  const again=reopen({autoAnalysis:file.autoAnalysis,analysisPreview:null,reviewSource:"current"});
  const repair=again.api().addNamingAt(5);
  const page=await until(()=>again.api().anchorNaming,"重开后补点");
  assert.equal(page.reference.imageUri,`file:///anchor-${second.pts}.jpg`);
  assert.deepEqual(page.reference.boxes.map(b=>(b.x1+b.x2)/2),[700,1100,1500,1800].map(x=>x/1920));
  assert.deepEqual(page.reference.points.map(p=>p?.x ?? null),[null,700/1920,null,1500/1920]);
  again.api().cancel();
  await repair;
});

// 盲测第 2 轮 2.12：并列的编号在英文界面里用逗号隔开，不露出中文顿号。
test("有人每次点名都被标成看不见：报错里的编号中文用顿号、英文用逗号", async () => {
  for (const [locale, expected] of [
    ["zh", /^2、3 号在每个时刻都被标成了看不见，无法识别。/],
    ["en", /No\. 2, 3 was marked not visible at every moment/],
  ]) {
    const { h, hook, videoInfo } = makeHook(fakeDetectionNative({ duration: 45 }));
    h.load("src/i18n/tx.ts").setTxLocale(locale);
    const pending = h.render(hook).run(videoInfo, 4);
    for (let round = 0; ; round += 1) {
      const page = await until(() => {
        // 点完三次认出来的画面太少，会问要不要再补点：选「直接推断」。
        // 有编号一次都没点到时会问要不要再点一个时刻：照点，直到次数用完。
        h.alerts.splice(0).forEach(([, , buttons]) => (buttons.find((button) => button.style === "cancel") ?? buttons.at(-1)).onPress());
        const api = h.render(hook);
        return api.error ? { error: api.error } : api.anchorNaming?.anchorIndex === round ? api.anchorNaming : null;
      }, `naming ${round + 1} or the error`);
      if (page.error) break;
      const others = [[1, 0], [4, 3]];
      // 第 2 次起不预填：1、4 号照点，2、3 号每次都标看不见。
      for (const [dancer, lane] of others) {
        if (h.render(hook).anchorNaming.points[dancer - 1] === undefined) { h.render(hook).selectDancer(dancer); h.render(hook).placeNaming({ x: LANES[lane] / 1920, y: 500 / 1080 }); }
      }
      for (const dancer of [2, 3]) { h.render(hook).selectDancer(dancer); h.render(hook).skipNaming(); }
      h.render(hook).confirmNamings();
    }
    await pending;
    const message = h.render(hook).error;
    assert.match(message, expected);
    if (locale === "en") assert.doesNotMatch(message, /、/);
    assert.equal(h.render(hook).savedNamings, 0, "次数用完还是缺人：下次从头点，不接着这几次");
  }
});
