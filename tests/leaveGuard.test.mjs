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

function harness({ saveResult = true, busyMessage = null } = {}) {
  const router = { prevented: false, onPrevented: null, left: 0, dispatched: 0, disabled: 0 };
  const alerts = [];
  const saves = [];
  let cursor = 0;
  const slots = [];
  const react = {
    useRef: (value) => { const i = cursor++; slots[i] ??= { current: value }; return slots[i]; },
    useCallback: (callback) => callback,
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
    useChoreography: { useChoreography: () => ({ state: dirtyState() }) },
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
  const render = () => { cursor = 0; return useLeaveGuard({ save, busyMessage }); };
  return { router, alerts, saves, render };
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
