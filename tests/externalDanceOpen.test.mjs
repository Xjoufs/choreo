import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function createHarness() {
  const store = new Map();
  const files = new Map();
  const alerts = [];
  const actions = [];
  const editorActions = [];
  let pickerCalls = 0;
  let cursor = 0;
  let effects = [];
  const slots = [];
  let state;
  let reducer;
  const editor = { currentTime: 0, playbackSpeed: 1, isPlaying: false };

  const memo = (factory, deps) => {
    const index = cursor++;
    const prior = slots[index];
    if (!prior || !deps || deps.some((dep, i) => !Object.is(dep, prior.deps?.[i]))) {
      slots[index] = { value: factory(), deps };
    }
    return slots[index].value;
  };
  const react = {
    ...require("react"),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef: (value) => memo(() => ({ current: value }), []),
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect(callback, deps) {
      const index = cursor++;
      const prior = slots[index];
      if (!prior || !deps || deps.some((dep, i) => !Object.is(dep, prior.deps?.[i]))) {
        effects.push(() => {
          prior?.cleanup?.();
          slots[index] = { deps, cleanup: callback() };
        });
      }
    },
  };

  const stubs = {
    react,
    "react/jsx-runtime": { jsx: (t, p) => ({ type: t, props: p ?? {} }), jsxs: (t, p) => ({ type: t, props: p ?? {} }), Fragment: "Fragment" },
    "@react-native-async-storage/async-storage": {
      async getItem(key) { return store.has(key) ? store.get(key) : null; },
      async setItem(key, value) { store.set(key, value); },
      async removeItem(key) { store.delete(key); },
    },
    "react-native": {
      Platform: { OS: "ios" },
      Alert: { alert: (...args) => alerts.push(args) },
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    },
    "expo-file-system": {
      File: class {
        constructor(uri) { this.uri = uri; }
        async text() {
          if (!files.has(this.uri)) throw new Error("ENOENT");
          return files.get(this.uri);
        }
      },
      Directory: class {},
      Paths: {},
    },
    "expo-document-picker": {
      getDocumentAsync: async () => {
        pickerCalls += 1;
        return { canceled: true };
      },
    },
    "expo-sharing": {},
    useChoreography: {
      useChoreography: () => ({
        state,
        dispatch: (action) => {
          actions.push(action);
          state = reducer(state, action);
        },
      }),
    },
    useEditor: {
      useEditor: () => ({ state: editor, dispatch: (a) => editorActions.push(a) }),
      useEditorDispatch: () => (a) => editorActions.push(a),
      useEditorStateRef: () => ({ get current() { return editor; } }),
    },
  };

  const cache = new Map();
  function load(file) {
    const filename = path.resolve(file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    }).outputText;
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      if (path.basename(specifier) in stubs) return stubs[path.basename(specifier)];
      if (!specifier.startsWith(".")) return require(specifier);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(existsSync);
      assert.ok(target, `Missing dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }

  const ctx = load("src/state/ChoreographyContext.tsx");
  reducer = ctx.choreographyReducer;
  state = structuredClone(ctx.initialChoreographyState);

  return {
    files,
    alerts,
    actions,
    editorActions,
    load,
    get pickerCalls() { return pickerCalls; },
    get state() { return state; },
    set state(v) { state = v; },
    render(fn) {
      cursor = 0;
      effects = [];
      const res = fn();
      effects.forEach((e) => e());
      return res;
    },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

test("B4 pendingOpen store supports set, peek, single-consume take, and subscription", () => {
  const h = createHarness();
  const pendingOpen = h.load("src/state/pendingOpen.ts");

  const seen = [];
  const unsubscribe = pendingOpen.subscribePendingOpenUri((uri) => seen.push(uri));

  assert.equal(pendingOpen.peekPendingOpenUri(), null);
  assert.equal(pendingOpen.takePendingOpenUri(), null);

  pendingOpen.setPendingOpenUri("file:///Inbox/shared.dance");
  assert.equal(pendingOpen.peekPendingOpenUri(), "file:///Inbox/shared.dance");
  assert.deepEqual(seen, ["file:///Inbox/shared.dance"]);

  // Duplicate set before take is deduplicated
  pendingOpen.setPendingOpenUri("file:///Inbox/shared.dance");
  assert.deepEqual(seen, ["file:///Inbox/shared.dance"]);

  // Take consumes once and notifies null
  assert.equal(pendingOpen.takePendingOpenUri(), "file:///Inbox/shared.dance");
  assert.equal(pendingOpen.takePendingOpenUri(), null);
  assert.deepEqual(seen, ["file:///Inbox/shared.dance", null]);

  // Setting same URI again after take notifies again
  pendingOpen.setPendingOpenUri("file:///Inbox/shared.dance");
  assert.deepEqual(seen, ["file:///Inbox/shared.dance", null, "file:///Inbox/shared.dance"]);

  unsubscribe();
  pendingOpen.takePendingOpenUri();
  pendingOpen.setPendingOpenUri("file:///Inbox/another.dance");
  assert.equal(seen.length, 3, "unsubscribed listener must not receive updates");
});

test("B4 importProjectFromUri imports a valid .dance URI without opening DocumentPicker", async () => {
  const h = createHarness();
  const storage = h.load("src/services/projectStorage.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  const sample = {
    ...structuredClone(h.state),
    projectId: "source-id",
    choreography: { title: "AirDrop Piece", formations: [] },
    videoInfo: { uri: "file:///v.mov", mediaPath: "choreostage-media/video-9.mov", duration: 42, format: "mov", selectedAt: 9 },
  };
  h.files.set("file:///Inbox/airdrop.dance", storage.exportProjectJSON(sample, { currentTime: 5, playbackSpeed: 0.5, isPlaying: false }));

  let beforeCalls = 0;
  const actions = h.render(() => useProjectFileActions({ beforeProjectRestore: () => { beforeCalls += 1; } }));
  const ok = await actions.importProjectFromUri("file:///Inbox/airdrop.dance");

  assert.equal(ok, true);
  assert.equal(h.pickerCalls, 0, "importProjectFromUri must bypass DocumentPicker");
  assert.equal(beforeCalls, 1);
  assert.equal(h.state.choreography.title, "AirDrop Piece");
  assert.notEqual(h.state.projectId, "source-id");
  assert.equal(h.state.videoStatus, "error");
  assert.equal(h.editorActions[0].payload.currentTime, 5);
  assert.equal(h.alerts.length, 1, "video-bearing import reminds user to relink video");
  assert.equal(h.alerts[0][0], "项目已导入");
  h.unmount();
});

test("B4 importProjectFromUri handles invalid JSON and unreadable URI with alerts and returns false", async () => {
  const h = createHarness();
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  h.files.set("file:///Inbox/bad.dance", "not-json");
  const actions = h.render(useProjectFileActions);

  assert.equal(await actions.importProjectFromUri("file:///Inbox/bad.dance"), false);
  assert.equal(h.alerts.at(-1)[0], "导入失败");
  assert.equal(h.actions.filter((a) => a.type === "RESTORE_PROJECT_DATA").length, 0);

  assert.equal(await actions.importProjectFromUri("file:///Inbox/missing.dance"), false);
  assert.equal(h.alerts.at(-1)[0], "导入失败");
  assert.equal(h.pickerCalls, 0);
  h.unmount();
});
