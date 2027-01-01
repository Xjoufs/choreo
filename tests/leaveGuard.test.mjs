import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// Expo Router 58 owns usePreventRemove (React Navigation is no longer a dependency). Its contract:
// a blocked removal stays blocked while prevention is on, so the screen must leave through the
// callback's repeat() (which turns prevention off first) or call the returned disablePrevention()
// before navigating itself. Re-dispatching the blocked action would just be blocked again.
// The router hook is replaced by a double that enforces exactly that; everything else is real.

const sourceRoot = process.env.CHOREO_SOURCE_ROOT ?? process.cwd();
const require = createRequire(pathToFileURL(path.join(sourceRoot, "package.json")).href);
const ts = require("typescript");
const tick = () => new Promise((resolve) => setImmediate(resolve));
// confirmAsync 在确认框关掉后用 setTimeout 隔一拍才交还结果（审查 C-05）：等它走完。
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness({ saveResult = true, busyMessage = null, busyKind, state = dirtyState(), saveStatus = "idle" } = {}) {
  const router = { prevented: false, onPrevented: null, left: 0, dispatched: 0, disabled: 0 };
  const alerts = [];
  const saves = [];
  const actions = [];
  const status = { value: saveStatus, projectId: state.projectId };
  let cursor = 0;
  const slots = [];
  const react = {
    useRef: (value) => { const i = cursor++; slots[i] ??= { current: value }; return slots[i]; },
    useCallback: (callback) => callback,
    useEffect: (callback) => { callback(); },
  };
  const stubs = {
    react,
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": { Alert: { alert: (...args) => alerts.push(args) } },
    "expo-router": {
      usePreventRemove(prevent, callback) {
        router.prevented = prevent;
        router.onPrevented = callback;
        return () => { router.disabled += 1; router.prevented = false; };
      },
      useNavigation: () => ({ dispatch: () => { router.dispatched += 1; router.tryLeave(); } }),
    },
    useChoreography: { useChoreography: () => ({ state, dispatch: (action) => actions.push(action) }) },
    // 存盘服务会带进 AsyncStorage：这里只要它那份「保存状态」，换成同样行为的小替身。
    projectSaveService: {
      isAwaitingSaveDecision: () => false,
      beginSaveDecision: () => () => {},
      isSavingProjectCopy: () => false, // 另存和返回的并发走 webProjectChangeDialog 里的真实存盘服务。
      discardProjectDraft: (target, dispatch) => {
        dispatch({ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: target.projectId, revision: target.revision } });
        if (status.projectId === target.projectId && status.value === "error") status.value = "idle";
      },
    },
  };
  router.tryLeave = () => {
    if (!router.prevented) { router.left += 1; return; }
    router.onPrevented?.({
      data: { action: { type: "GO_BACK" } },
      repeat: () => { router.disabled += 1; router.prevented = false; router.tryLeave(); },
    });
  };
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(sourceRoot, file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      if (path.basename(specifier) in stubs) return stubs[path.basename(specifier)];
      assert.ok(specifier.startsWith("."), `unexpected platform dependency ${specifier}`);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx"].find(existsSync);
      assert.ok(target, `Missing production dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }
  const { useLeaveGuard } = load("src/hooks/useLeaveGuard.ts");
  const save = async (options) => { saves.push(options); return saveResult; };
  const render = (next = state) => { state = next; cursor = 0; return useLeaveGuard({ save, busyMessage, busyKind }); };
  return { router, alerts, saves, actions, status, render };
}

function dirtyState() {
  return {
    savedDraftFingerprint: "older",
    choreography: { title: "t", bpm: 0, timeSignature: "4/4", 
      formations: [{ formationId: "f1", dancers: [] }] },
    videoInfo: null, videoMetadata: null, calibration: null, confirmedIds: [], correctionPointsMap: {},
    correctedPathsMap: {}, autoAnalysis: null, analysisPreview: null, formationTransitions: [],
  };
}

const press = (h, text) => h.alerts.at(-1)[2].find((button) => button.text === text).onPress?.();

test("going back with unsaved edits saves quietly, then actually leaves once", async () => {
  const h = harness();
  h.render();
  assert.equal(h.router.prevented, true);
  h.router.tryLeave();
  await tick();
  assert.deepEqual(h.saves, [{ silent: true }]);
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.alerts, []);
});

// KW-2：存盘还没完又划了一次返回——不再另存一遍、另问一遍，存完只离开一次。
test("a second back request while the first is still saving is ignored", async () => {
  let finish;
  const h = harness({ saveResult: new Promise((resolve) => { finish = resolve; }) });
  h.render();
  h.router.tryLeave();
  h.router.tryLeave();
  await tick();
  assert.equal(h.saves.length, 1, "one save for one departure");
  finish(true);
  await tick();
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.alerts, []);
});

test("after staying on a failed save, the next back request is handled again", async () => {
  const h = harness({ saveResult: false });
  h.render();
  h.router.tryLeave();
  await tick();
  h.router.tryLeave();
  assert.equal(h.alerts.length, 1, "while the question is open a second request does not ask again");
  press(h, "留下");
  await settle();
  h.router.tryLeave();
  await tick();
  assert.equal(h.alerts.length, 2);
  assert.equal(h.saves.length, 2);
});

test("when saving fails the person can stay, or leave without the edits", async () => {
  const h = harness({ saveResult: false });
  h.render();
  h.router.tryLeave();
  await tick();
  assert.equal(h.alerts.at(-1)[0], "未能保存");
  // 2026-11-28（审查 C-05）：确认框走 confirmAsync，关掉以后隔一拍才交还结果。
  press(h, "留下");
  await settle();
  assert.equal(h.router.left, 0);
  assert.equal(h.router.prevented, true);
  h.router.tryLeave();
  await tick();
  press(h, "仍然离开");
  await settle();
  assert.equal(h.router.left, 1);
});

test("leaving during a busy task asks first and only leaves after the person agrees", async () => {
  const h = harness({ busyMessage: "识别还没做完" });
  h.render();
  h.router.tryLeave();
  assert.equal(h.alerts.at(-1)[0], "放弃这次识别？");
  assert.equal(h.alerts.at(-1)[1], "识别还没做完");
  press(h, "继续识别");
  await settle();
  assert.equal(h.router.left, 0);
  h.router.tryLeave();
  press(h, "放弃并离开");
  await settle(); await tick();
  assert.equal(h.router.left, 1);

  // 点完的几次点名都存着：标题不说「放弃」（盲审第七轮 1.4）。
  const kept = harness({ busyMessage: "前面点完的会留着", busyKind: "resumable" });
  kept.render();
  kept.router.tryLeave();
  assert.equal(kept.alerts.at(-1)[0], "现在离开？");
  press(kept, "离开");
  await settle(); await tick();
  assert.equal(kept.router.left, 1);

  const floor = harness({ busyMessage: "地面标了 2 个角", busyKind: "partial" });
  floor.render();
  floor.router.tryLeave();
  assert.equal(floor.alerts.at(-1)[0], "现在离开？");
  press(floor, "留下");
  await settle();
  assert.equal(floor.router.left, 0);
});

test("the page's own back button turns the guard off so its navigation is not blocked", () => {
  const h = harness();
  const allowLeave = h.render();
  allowLeave();
  assert.equal(h.router.prevented, false);
  h.router.tryLeave();
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.saves, []);
  h.render();
  assert.equal(h.router.prevented, false, "after allowLeave the screen stays unguarded on re-render");
});

// 盲测第 4 轮：存不上、选了不保存离开，回到首页再点开同一个项目，又弹一次「未能保存」。
// 人已经离开了，那份草稿还留在内存里被当作「没存的修改」：下一次切换项目会再问，切到后台时自动保存还会再写。
// 真的离开时把它记成「不再算没存的修改」，保存失败的状态一起收掉。
const unsavedProject = () => ({ ...dirtyState(), projectId: "p1", revision: 7, savedRevision: 6 });
const DISCARD = [{ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: "p1", revision: 7 } }];

test("a stale discard confirmation never drops newer edits, a replacement video or another project's failed save", async () => {
  for (const update of [{ revision: 8 }, { sourceRevision: 6 }, { projectId: "p2" }]) {
    const draft = { ...unsavedProject(), sourceRevision: 5, videoInfo: { uri: "file:///dance.mp4" } };
    const h = harness({ saveResult: false, state: draft, saveStatus: "error" });
    h.render();
    h.router.tryLeave();
    await tick();
    const changed = { ...draft, ...update };
    h.render(changed);
    h.status.projectId = changed.projectId;
    press(h, "仍然离开");
    await settle();
    assert.deepEqual(h.actions, [], "the obsolete decision cannot mark a different draft saved");
    assert.equal(h.status.value, "error");
    assert.equal(h.router.left, 0);
    assert.equal(h.router.prevented, true);
    h.router.tryLeave();
    await tick();
    assert.equal(h.alerts.length, 2, "the updated draft can still be saved or discarded separately");
    press(h, "仍然离开");
    await settle();
    assert.equal(h.router.left, 1);
    assert.deepEqual(h.actions, [{ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: changed.projectId, revision: changed.revision } }]);
    assert.equal(h.status.value, "idle");
  }
});

test("stale save results do not leave or ask to discard edits made during the write", async () => {
  for (const saved of [true, false]) {
    let finish;
    const h = harness({ saveResult: new Promise((resolve) => { finish = resolve; }), state: unsavedProject() });
    h.render();
    h.router.tryLeave();
    h.render({ ...unsavedProject(), revision: 8 });
    finish(saved);
    await tick();
    assert.equal(h.router.left, 0);
    assert.deepEqual(h.alerts, []);
    assert.equal(h.router.prevented, true);
  }
});

test("a demo saved as its own copy during the write still leaves normally", async () => {
  const h = harness({ state: { ...unsavedProject(), isDemo: true } });
  h.render();
  h.router.tryLeave();
  h.render({ ...unsavedProject(), projectId: "copy", isDemo: false, savedRevision: 7, savedAsCopyEvent: { projectId: "copy" } });
  await tick();
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.actions, []);
});

test("a busy-task confirmation cannot save or leave a different project or a replacement video", async () => {
  for (const update of [{ projectId: "p2" }, { sourceRevision: 6 }]) {
    const draft = { ...unsavedProject(), sourceRevision: 5 };
    const h = harness({ state: draft, busyMessage: "还在识别" });
    h.render();
    h.router.tryLeave();
    h.render({ ...draft, ...update });
    press(h, "放弃并离开");
    await settle();
    assert.deepEqual(h.saves, []);
    assert.equal(h.router.left, 0);
  }
});

test("leaving anyway after a failed save drops the draft; staying keeps it", async () => {
  const h = harness({ saveResult: false, state: unsavedProject(), saveStatus: "error" });
  h.render();
  h.router.tryLeave();
  await tick();
  press(h, "留下");
  await settle();
  assert.deepEqual(h.actions, [], "staying: the edits still need saving");
  assert.equal(h.status.value, "error");
  h.router.tryLeave();
  await tick();
  press(h, "仍然离开");
  await settle();
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.actions, DISCARD);
  assert.equal(h.status.value, "idle");
});

test("leaving after the save went through does not touch the draft", async () => {
  const h = harness({ state: unsavedProject() });
  h.render();
  h.router.tryLeave();
  await tick();
  assert.equal(h.router.left, 1);
  assert.deepEqual(h.actions, []);
});

test("the page's own back button drops a draft the person chose not to save", () => {
  const h = harness({ state: unsavedProject(), saveStatus: "error" });
  const allowLeave = h.render();
  allowLeave();
  assert.deepEqual(h.actions, DISCARD);
  assert.equal(h.status.value, "idle");
  h.router.tryLeave();
  assert.equal(h.router.left, 1);
});

test("the page's own back button leaves a saved project alone", () => {
  const h = harness({ state: { ...unsavedProject(), savedRevision: 7 } });
  h.render()();
  assert.deepEqual(h.actions, []);
});
