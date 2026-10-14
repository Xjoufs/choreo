import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react-native" || specifier === "expo-router") {
      return { shortCircuit: true, url: "hook-test:" + specifier };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("hook-test:")) {
      return { format: "commonjs", shortCircuit: true,
        source: 'module.exports = { Alert: { alert() {} }, Platform: { OS: "web" }, useFocusEffect() {} };' };
    }
    return nextLoad(url, context);
  },
});

const require = createRequire(import.meta.url);
const lifecycle = require("../.tmp-tests/guided-workflow/src/hooks/useAutoFormationAnalysis.js");

// Async, apply and import callbacks are exercised in the interaction/lifecycle suites.
test("cancel invalidates a run token and resets local error state", () => {
  assert.deepEqual(lifecycle.resetAutoAnalysisLifecycle(9), { status: "idle", error: null, runToken: 10 });
});

test("stored analysis supplies success only when no local run or failure owns the screen", () => {
  for (const status of ["running", "failed", "success"]) {
    assert.equal(lifecycle.deriveEffectiveAutoAnalysisStatus(status, true), status);
  }
  assert.equal(lifecycle.deriveEffectiveAutoAnalysisStatus("idle", true), "success");
  assert.equal(lifecycle.deriveEffectiveAutoAnalysisStatus("idle", false), "idle");
});

test("stored-analysis synchronization does not erase running or failed state", () => {
  const stored = {};
  assert.equal(lifecycle.shouldSyncStoredAnalysis("idle", null, stored), true);
  assert.equal(lifecycle.shouldSyncStoredAnalysis("idle", stored, stored), false);
  assert.equal(lifecycle.shouldSyncStoredAnalysis("failed", null, stored), false);
  assert.equal(lifecycle.shouldSyncStoredAnalysis("running", null, stored), false);
});
