// H-08：播放中切到后台、来电或锁屏，编辑器的"正在播放"改成暂停；同步页自己的时钟也停。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadPauseOnBackground({ isPlaying }) {
  const listeners = [];
  const actions = [];
  const cleanups = [];
  const state = { isPlaying };
  const stubs = {
    react: { useEffect: (effect) => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); } },
    "react-native": { AppState: { addEventListener: (_type, listener) => { listeners.push(listener); return { remove() { listeners.splice(listeners.indexOf(listener), 1); } }; } } },
    "../state/useEditor": {
      useEditorDispatch: () => (action) => { actions.push(action); if (action.type === "SET_PLAYING") state.isPlaying = action.payload; },
      useEditorStateRef: () => ({ get current() { return state; } }),
    },
  };
  const filename = path.resolve("src/components/PauseOnBackground.tsx");
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  new Function("exports", "module", "require", output)(module.exports, module, (specifier) => stubs[specifier]);
  module.exports.default();
  return { emit: (next) => [...listeners].forEach((listener) => listener(next)), actions, cleanups, listeners };
}

test("going to the background while playing pauses, so the button and the video agree on return", () => {
  const h = loadPauseOnBackground({ isPlaying: true });
  h.emit("inactive");
  assert.deepEqual(h.actions, [{ type: "SET_PLAYING", payload: false }]);
  h.emit("background");
  h.emit("active");
  assert.equal(h.actions.length, 1, "paused once; coming back does not start playing again");
});

test("nothing happens when not playing, and the listener is removed on unmount", () => {
  const h = loadPauseOnBackground({ isPlaying: false });
  h.emit("background");
  assert.deepEqual(h.actions, []);
  h.cleanups.forEach((cleanup) => cleanup());
  assert.equal(h.listeners.length, 0);
});

test("the sync page's own clock also stops when the app leaves the foreground", () => {
  const source = readFileSync("src/screens/FormationSyncScreen.tsx", "utf8");
  assert.match(source, /AppState\?\.addEventListener\?\.\("change"[\s\S]{0,120}setStagePlaying\(false\)/);
  assert.match(source, /advanceStageClock\(/);
  assert.match(readFileSync("app/_layout.tsx", "utf8"), /<PauseOnBackground \/>/);
});
