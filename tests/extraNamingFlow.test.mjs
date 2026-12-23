// 点名次数（主人 2026-11-30 拍板）：初始按时长每 45 秒一次（3–5 次），每轮点完覆盖不到 85% 就建议再补 2 次，
// 总共最多 8 次；不再出「用服装颜色补空」的选择（颜色在认人内部一直参与纠错），开了颜色也照样提示。
// 这里跑真实的 useAutoFormationAnalysis（检测用 mock，身份阶段用替身控制「有编号的时间比例」）。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

const FRAMES = 10;
const PEOPLE = 2;
/** 身份阶段的替身：frames 帧里前 n 帧两个人都有编号。 */
const labelsFor = (n) => Array.from({ length: n }, (_, pos) => [1, 2].map((dancer) => ({ pos, det: dancer - 1, dancer, source: "hard" }))).flat();

async function start({ separability, mainFrames, colourFrames, conflictEvents = [] }) {
  const calls = { prepared: [], runs: [], final: false };
  const boxes = [{ det: 0, bbox: [100, 100, 200, 400] }, { det: 1, bbox: [400, 100, 500, 400] }];
  const identity = {
    __esModule: true,
    ANCHOR_MIN_GAP_S: 20, DEFAULT_TRACKING_MODE: "auto", PRECHECK_MIN_PAIRS: 4,
    prepareIdentityVideo: (_frames, _size, options) => {
      // 挑时刻要读的字段给空的（没有检测框），新挑法这时按"隔得最久"挑。
      const video = { colour: options?.colourCues !== false, frameCount: FRAMES, pts: Array.from({ length: FRAMES }, (_, i) => i * 20),
        frameStart: new Int32Array(FRAMES + 1), bbox: new Float32Array(0), detRawIndex: new Int32Array(0), medianHeight: 300 };
      calls.prepared.push(video);
      return video;
    },
    selectAnchorTimes: () => [5, 30, 60],
    anchorCandidateTimes: () => [5, 30, 60, 90, 120, 150],
    anchorBoxesAt: (_video, time) => ({ pts: time, pos: Math.round(time / 20), boxes }),
    identityPrecheck: (video, _people, clicks) => ({ C: 0, U: 0, X: 0,
      S: clicks && video.colour ? separability : null, comparablePairs: clicks && video.colour ? 6 : 0 }),
    runIdentityAsync: async (_video, _people, clicks, _control, options) => {
      calls.runs.push({ namings: clicks.length, colour: Boolean(options?.colourFallback), final: calls.final });
      // 最后一次的结果要交给真实的队形生成：给空编号（生成不出队形），只看它带的记录。
      return { labels: calls.final ? [] : labelsFor(options?.colourFallback ? colourFrames : mainFrames),
        anchorFrameTimes: clicks.map((click) => click.pts), usableClicks: clicks.map(() => PEOPLE), cuts: 0,
        conflictEvents };
    },
  };
  const h = harness(undefined, { platform: "ios", stubs: {
    identity,
    "expo-modules-core": { requireNativeModule: () => { throw new Error("Cannot find native module 'ChoreoPose'"); } },
  } });
  h.dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const videoInfo = { uri: "file:///stage.mov", duration: 170, width: 1280, height: 720 };
  const pending = h.render(hook).run(videoInfo);
  h.render(hook).peopleRequest.submit(PEOPLE);
  /** 等到某件事发生（点名页出现、弹窗出现……）。 */
  const until = async (probe, what) => {
    for (let i = 0; i < 400; i += 1) {
      const value = probe(h.render(hook));
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`never happened: ${what}`);
  };
  /** 完成眼前这一次点名（第一次是自动编好的，直接确认；之后每个人点一下）。 */
  const name = async (index) => {
    const naming = await until((api) => api.anchorNaming?.anchorIndex === index && api.anchorNaming, `naming ${index + 1}`);
    if (!naming.autoNumbered) {
      for (const box of naming.boxes) h.render(hook).placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
    }
    h.render(hook).confirmNamings();
    return naming;
  };
  return { h, hook, calls, pending, until, name };
}

async function withMockDetection(run) {
  const previous = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "1";
  try { await run(); } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
    else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previous;
  }
}

test("low coverage after the planned namings suggests two more, never colour, and more means two more pages", () => withMockDetection(async () => {
  // 颜色默认参与（主人 2026-11-30）：这里颜色也补不上多少，覆盖仍只有 40%。
  const s = await start({ separability: 0.6, mainFrames: 4, colourFrames: 4 });
  const first = await s.name(0);
  assert.equal(first.anchorCount, 4, "170 s: one naming per 45 s");
  for (const index of [1, 2, 3]) await s.name(index);
  const alert = await s.until(() => s.h.alerts.find((item) => /建议再补点 2 次/.test(item[0])), "the suggestion");
  // 主人 2026-11-30：一轮的时刻一次挑好、连续点完，中间不再"点一次准备一下"——这一轮只在点完后推断一次。
  assert.deepEqual(s.calls.runs.map((run) => run.namings), [4], "no inference between the namings of a round");
  assert.match(alert[1], /目前约 40% 的画面能确定每个人是谁/);
  assert.deepEqual(alert[2].map((button) => button.text), ["直接推断", "再点 2 次"]);
  assert.equal(s.h.alerts.some((item) => /服装颜色/.test(item[0])), false, "colour gap-filling is no longer offered");
  alert[2][1].onPress();
  const fifth = await s.until((api) => api.anchorNaming?.anchorIndex === 4 && api.anchorNaming, "the fifth naming");
  assert.equal(fifth.anchorCount, 6);
  assert.equal(fifth.coverage, 0.4, "the page shows how much is identified so far");
  s.h.render(s.hook).cancel();
  await s.pending;
}));

test("enough coverage after the planned namings: nothing is asked", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 9, colourFrames: 10 });
  for (const index of [0, 1, 2, 3]) await s.name(index);
  // 点完一轮先核对这几次够不够：页面这时说的是「正在核对」，不是「正在准备点名画面」。
  await s.until((api) => api.stage === "checking", "the check after the round");
  // 2026-12-04：不再停在预检卡上，直接做最后一次推断。
  await s.until((api) => api.stage === "identifying", "the final inference");
  s.calls.final = true;
  await s.pending;
  assert.deepEqual(s.h.alerts.filter((alert) => !/未生成队形|识别完成/.test(alert[0])), [], "no suggestion to tap more");
  // 核对时已经推断过一遍，输入没变就直接用那次的结果：同样的十几秒不让用户等两遍。
  assert.deepEqual(s.calls.runs.map((run) => run.namings), [4], "the check's result is the final result");
  const stored = s.h.actions.find((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS").payload;
  assert.equal(stored.identity.anchorTimes.length, 4);
}));

test("namings added after a check are inferred again: an older check is never reused", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 4, colourFrames: 4 });
  for (const index of [0, 1, 2, 3]) await s.name(index);
  const first = await s.until(() => s.h.alerts.find((item) => /建议再补点 2 次/.test(item[0])), "the first suggestion");
  first[2][1].onPress();
  for (const index of [4, 5]) await s.name(index);
  // 6 次点完又核对一遍（还没到上限），仍然不够，再建议一次；这回直接推断。
  const second = await s.until(() => s.h.alerts.filter((item) => /建议再补点 2 次/.test(item[0]))[1], "the second suggestion");
  second[2][0].onPress();
  await s.pending;
  assert.deepEqual(s.calls.runs.map((run) => run.namings), [4, 6], "one inference per round, none repeated at the end");
  const stored = s.h.actions.find((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS").payload;
  assert.equal(stored.identity.anchorTimes.length, 6, "the result comes from all six namings, not from the first check");
}));

test("enough coverage but unresolved conflictEvent still suggests two more namings", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 9, colourFrames: 10, conflictEvents: [{ time: 100, dancers: [1, 2] }] });
  for (const index of [0, 1, 2, 3]) await s.name(index);
  const alert = await s.until(() => s.h.alerts.find((item) => /建议再补点 2 次/.test(item[0])), "conflict-triggered suggestion");
  assert.deepEqual(alert[2].map((button) => button.text), ["直接推断", "再点 2 次"]);
  alert[2][0].onPress();
  await s.until((api) => api.stage === "identifying", "user chooses infer directly");
  s.calls.final = true;
  await s.pending;
  assert.deepEqual(s.calls.runs.map((run) => run.namings), [4], "「直接推断」uses the inference that produced the suggestion");
}));

test("from the third naming a finished page can start inferring with what was tapped, and nothing more is asked", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 2, colourFrames: 2 });
  await s.name(0);
  const second = await s.name(1);
  assert.equal(second.canFinishEarly, false);
  const third = await s.until((api) => api.anchorNaming?.anchorIndex === 2 && api.anchorNaming, "naming 3");
  assert.equal(third.canFinishEarly, true);
  for (const box of third.boxes) s.h.render(s.hook).placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
  s.h.render(s.hook).finishNamingsEarly();
  await s.until((api) => api.stage === "identifying", "the final inference");
  s.calls.final = true;
  await s.pending;
  assert.deepEqual(s.h.alerts.filter((alert) => !/未生成队形|识别完成/.test(alert[0])), [], "stopping early is not followed by a suggestion to tap more");
  const stored = s.h.actions.find((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS").payload;
  assert.equal(stored.identity.anchorTimes.length, 3);
  assert.deepEqual(s.calls.runs.map((run) => run.namings), [3], "stopping early skips the check, so this is the only inference");
}));
