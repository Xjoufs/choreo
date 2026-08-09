import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react-native") {
      return { shortCircuit: true, url: "hook-test:react-native" };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "hook-test:react-native") {
      return {
        format: "commonjs",
        shortCircuit: true,
        source: 'module.exports = { Alert: { alert() {} }, Platform: { OS: "web" } };',
      };
    }
    return nextLoad(url, context);
  },
});

const require = createRequire(import.meta.url);
const lifecycle = require(
  "../.tmp-tests/guided-workflow/src/hooks/useAutoFormationAnalysis.js",
);

const projectHook = readFileSync("src/hooks/useProjectFileActions.ts", "utf8");
const analysisHook = readFileSync("src/hooks/useAutoFormationAnalysis.ts", "utf8");
const guided = readFileSync("src/screens/GuidedProjectEditor.tsx", "utf8");

test("project file actions preserve the existing storage and restore boundaries", () => {
  assert.match(projectHook, /saveProject/);
  assert.match(projectHook, /exportProjectJSON/);
  assert.match(projectHook, /importProjectJSON/);
  assert.match(projectHook, /DocumentPicker\.getDocumentAsync/);
  assert.match(projectHook, /Sharing\.shareAsync/);
  assert.match(projectHook, /RESTORE_PROJECT_DATA/);
  assert.match(projectHook, /RESTORE_EDITOR/);
});

test("analysis controller preserves native analysis and explicit application", () => {
  assert.match(analysisHook, /runNativeAutoFormationAnalysis/);
  assert.match(analysisHook, /SET_AUTO_FORMATION_ANALYSIS/);
  assert.match(analysisHook, /APPLY_AUTO_FORMATION_ANALYSIS/);
  assert.match(analysisHook, /runTokenRef/);
  assert.match(analysisHook, /runToken\s*!==\s*runTokenRef\.current/);
  assert.match(analysisHook, /保留现有队形/);
  assert.match(analysisHook, /替换为分析结果/);
  assert.match(analysisHook, /style:\s*"cancel"/);
  assert.match(analysisHook, /style:\s*"destructive"/);
});

test("missing-video retry remains failed while cancel can reveal a stored result", () => {
  assert.match(
    analysisHook,
    /if \(!videoInfo\)[\s\S]*setLocalStatus\("failed"\)[\s\S]*setError\(message\)/,
  );
  assert.doesNotMatch(
    analysisHook,
    /!choreo\.videoInfo\s*&&\s*localStatus\s*!==\s*"running"/,
  );
  assert.equal(
    lifecycle.deriveEffectiveAutoAnalysisStatus("idle", true),
    "success",
  );
});

test("failed import reset and stored-analysis synchronization are explicit", () => {
  const reset = lifecycle.resetAutoAnalysisLifecycle(9);
  assert.deepEqual(reset, { status: "idle", error: null, runToken: 10 });
  assert.equal(
    lifecycle.deriveEffectiveAutoAnalysisStatus(reset.status, false),
    "idle",
  );
  assert.equal(
    lifecycle.shouldSyncStoredAnalysis("failed", { id: 1 }, { id: 2 }),
    false,
  );
  assert.equal(
    lifecycle.shouldSyncStoredAnalysis("running", { id: 1 }, { id: 2 }),
    false,
  );
});

test("valid import invalidates before restore and the guided controller wires cancellation", () => {
  const picker = projectHook.indexOf("DocumentPicker.getDocumentAsync");
  const canceled = projectHook.indexOf("if (result.canceled) return", picker);
  const parsed = projectHook.indexOf("if (!projectFile?.editor)");
  const invalidate = projectHook.indexOf("beforeProjectRestore?.()", parsed);
  const restore = projectHook.indexOf('type: "RESTORE_PROJECT_DATA"', parsed);
  assert.ok(
    picker >= 0 && canceled > picker && parsed > canceled &&
      invalidate > parsed && restore > invalidate,
  );
  assert.match(projectHook, /beforeProjectRestore\?: \(\) => void/);
  assert.match(guided, /useProjectFileActions\(\{\s*beforeProjectRestore: analysis\.cancel/);
  assert.match(
    analysisHook,
    /const cancel = useCallback\(\(\) => \{[\s\S]*resetAutoAnalysisLifecycle\(runTokenRef\.current\)/,
  );
});

test("every asynchronous analysis outcome checks the active token", () => {
  function assertOrdered(...parts) {
    let cursor = 0;
    for (const part of parts) {
      const next = analysisHook.indexOf(part, cursor);
      assert.ok(next >= cursor, `missing ordered fragment: ${part}`);
      cursor = next + part.length;
    }
  }

  assertOrdered(
    "const expectedPeople = await requestExpectedPeople();",
    "if (runToken !== runTokenRef.current || !expectedPeople) return;",
    'setLocalStatus("running");',
  );
  assertOrdered(
    "const analysis = await runNativeAutoFormationAnalysis(",
    "if (runToken !== runTokenRef.current) return;",
    'dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis });',
  );
  assertOrdered(
    "} catch (caught) {",
    "if (runToken !== runTokenRef.current) return;",
    'setLocalStatus("failed");',
    "setError(message);",
    'Alert.alert("自动分析暂不可用", message);',
  );
});

test("only the destructive apply choice invokes replacement", () => {
  const applyStart = analysisHook.indexOf("const apply = useCallback");
  const applyEnd = analysisHook.indexOf("const retry = useCallback", applyStart);
  assert.ok(applyStart >= 0 && applyEnd > applyStart);
  const applySource = analysisHook.slice(applyStart, applyEnd);

  assert.equal(
    applySource.match(/type: "APPLY_AUTO_FORMATION_ANALYSIS"/g)?.length,
    1,
  );
  assert.match(
    applySource,
    /const replace = \(\) => dispatch\(\{[\s\S]*type: "APPLY_AUTO_FORMATION_ANALYSIS"/,
  );
  assert.match(
    applySource,
    /\{ text: "保留现有队形", style: "cancel" \},\s*\{ text: "替换为分析结果", style: "destructive", onPress: replace \}/,
  );
  assert.equal(applySource.match(/onPress:\s*replace/g)?.length, 1);

  const directReplaceCalls = [...applySource.matchAll(/\breplace\s*\(\s*\)\s*;/g)];
  assert.equal(directReplaceCalls.length, 1);
  const zeroFormationBranch = /if\s*\(\s*choreo\.choreography\.formations\.length\s*===\s*0\s*\)\s*\{([\s\S]*?)\}/.exec(
    applySource,
  );
  assert.ok(zeroFormationBranch);
  assert.match(
    zeroFormationBranch[1],
    /replace\s*\(\s*\)\s*;\s*return\s*;/,
  );
  const branchEnd = zeroFormationBranch.index + zeroFormationBranch[0].length;
  assert.ok(applySource.indexOf("Alert.alert", branchEnd) > branchEnd);
});

test("GuidedProjectEditor consumes the extracted controllers", () => {
  assert.match(guided, /useProjectFileActions\(\{\s*beforeProjectRestore:/);
  assert.match(guided, /useAutoFormationAnalysis\(\)/);
  assert.doesNotMatch(guided, /function requestExpectedPeople/);
  assert.doesNotMatch(guided, /runNativeAutoFormationAnalysis/);
});
