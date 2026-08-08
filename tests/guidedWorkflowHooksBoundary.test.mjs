import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const projectHook = readFileSync("src/hooks/useProjectFileActions.ts", "utf8");
const analysisHook = readFileSync("src/hooks/useAutoFormationAnalysis.ts", "utf8");
const studio = readFileSync("src/screens/StudioEditor.tsx", "utf8");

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
  assert.match(
    analysisHook,
    /localStatus === "idle" && choreo\.autoAnalysis[\s\S]*\? "success"/,
  );
});

test("StudioEditor consumes the extracted controllers", () => {
  assert.match(studio, /useProjectFileActions\(\)/);
  assert.match(studio, /useAutoFormationAnalysis\(\)/);
  assert.doesNotMatch(studio, /function requestExpectedPeople/);
  assert.doesNotMatch(studio, /runNativeAutoFormationAnalysis/);
});
