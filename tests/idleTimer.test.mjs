import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

function loadIdleTimer({ platform = "ios", nativeModule = null, throwOnLoad = false } = {}) {
  const filename = path.resolve(sourceRoot, "src/native/idleTimer.ts");
  assert.equal(existsSync(filename), true, "src/native/idleTimer.ts must exist");
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  const stubs = {
    "react-native": { Platform: { OS: platform } },
    "expo-modules-core": {
      requireNativeModule: (name) => {
        if (name !== "ChoreoPose") throw new Error(`unexpected module ${name}`);
        if (throwOnLoad) throw new Error("module unavailable");
        return nativeModule;
      },
    },
  };
  new Function("require", "module", "exports", output)(
    (id) => (id in stubs ? stubs[id] : require(id)),
    module,
    module.exports,
  );
  return module.exports;
}

test("setKeepScreenOn forwards boolean to ChoreoPose.setIdleTimerDisabled on iOS", () => {
  const calls = [];
  const { setKeepScreenOn } = loadIdleTimer({
    platform: "ios",
    nativeModule: { setIdleTimerDisabled: (disabled) => calls.push(disabled) },
  });
  setKeepScreenOn(true);
  setKeepScreenOn(false);
  assert.deepEqual(calls, [true, false]);
});

test("setKeepScreenOn is a safe no-op on web, when native module is missing, or when it throws", () => {
  const webCalls = [];
  const webMod = loadIdleTimer({
    platform: "web",
    nativeModule: { setIdleTimerDisabled: (disabled) => webCalls.push(disabled) },
  });
  assert.doesNotThrow(() => webMod.setKeepScreenOn(true));
  assert.deepEqual(webCalls, []);

  const missingMod = loadIdleTimer({ platform: "ios", throwOnLoad: true });
  assert.doesNotThrow(() => missingMod.setKeepScreenOn(true));

  const partialMod = loadIdleTimer({ platform: "ios", nativeModule: {} });
  assert.doesNotThrow(() => partialMod.setKeepScreenOn(true));

  const throwingMod = loadIdleTimer({
    platform: "ios",
    nativeModule: { setIdleTimerDisabled: () => { throw new Error("boom"); } },
  });
  assert.doesNotThrow(() => throwingMod.setKeepScreenOn(true));
});

test("ChoreoPoseModule.swift exposes setIdleTimerDisabled on the main thread", () => {
  const swift = readFileSync(path.resolve(sourceRoot, "modules/choreo-pose/ios/ChoreoPoseModule.swift"), "utf8");
  assert.match(swift, /import UIKit/);
  assert.match(swift, /Function\("setIdleTimerDisabled"\)/);
  assert.match(swift, /UIApplication\.shared\.isIdleTimerDisabled/);
  assert.match(swift, /DispatchQueue\.main/);
});
