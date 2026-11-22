// 2026-11-22 真机反馈：没开颜色时点完 3 次名又被要求再点 3 次。
// 这里跑真实的 useAutoFormationAnalysis（检测用 mock，身份阶段用替身控制「有编号的时间比例」），
// 看点完 3 次名之后问的是什么、选了之后走哪条路。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");
const fixtureSource = readFileSync(path.join(sourceRoot, "tests/guidedWorkflowInteractions.test.mjs"), "utf8");
const body = fixtureSource.slice(fixtureSource.indexOf("function harness("), fixtureSource.indexOf('\ntest("effect harness'));
const harness = new Function("require", "ts", "sourceRoot", "path", "existsSync", "readFileSync", "assert",
  `${body}\nreturn harness;`)(require, ts, sourceRoot, path, existsSync, readFileSync, assert);

const FRAMES = 10;
const PEOPLE = 2;
/** 身份阶段的替身：frames 帧里前 n 帧两个人都有编号。 */
const labelsFor = (n) => Array.from({ length: n }, (_, pos) => [1, 2].map((dancer) => ({ pos, det: dancer - 1, dancer, source: "hard" }))).flat();

async function start({ separability, mainFrames, colourFrames }) {
  const calls = { prepared: [], runs: [], final: false };
  const boxes = [{ det: 0, bbox: [100, 100, 200, 400] }, { det: 1, bbox: [400, 100, 500, 400] }];
  const identity = {
    __esModule: true,
    ANCHOR_MIN_GAP_S: 20, DEFAULT_TRACKING_MODE: "auto", PRECHECK_MIN_PAIRS: 4, HIST_BINS: 8, HIST_REGIONS: 3,
    prepareIdentityVideo: (_frames, _size, options) => {
      const video = { colour: options?.colourCues !== false, frameCount: FRAMES };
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
        anchorFrameTimes: clicks.map((click) => click.pts), usableClicks: clicks.map(() => PEOPLE), cuts: 0 };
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
  h.prompts[0][2].find((button) => button.text === "下一步").onPress(String(PEOPLE));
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
      for (const box of naming.boxes) h.render(hook).selectTarget({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
    }
    h.render(hook).confirmTargets();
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

test("clothes tell the dancers apart: after three namings colour gap-filling is offered, and taking it means no more namings", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 4, colourFrames: 9 });
  for (const index of [0, 1, 2]) await s.name(index);
  const alert = await s.until(() => s.h.alerts.find((item) => /用服装颜色补/.test(item[0])), "the choice after three namings");
  assert.match(alert[1], /只有 40% 的时间/);
  assert.match(alert[1], /预计能到约 90%/);
  assert.deepEqual(alert[2].map((button) => button.text), ["直接推断", "用服装颜色补空", "再点 3 次"]);
  alert[2][1].onPress();
  await s.until((api) => api.identityNotice, "the precheck card");
  assert.equal(s.h.render(s.hook).anchorNaming, null, "no fourth naming");
  s.calls.final = true;
  s.h.render(s.hook).answerIdentityNotice(true);
  await s.pending;
  const last = s.calls.runs.at(-1);
  assert.deepEqual(last, { namings: 3, colour: true, final: true }, "the result is inferred with colour filling the gaps");
  const stored = s.h.actions.find((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS").payload;
  assert.equal(stored.identity.colourCues, true, "and the saved run says colour was used");
  assert.equal(stored.identity.anchorTimes.length, 3);
}));

test("similar clothes: colour is not suggested, the choice stays between inferring now and three more namings", () => withMockDetection(async () => {
  const s = await start({ separability: 0.05, mainFrames: 4, colourFrames: 9 });
  for (const index of [0, 1, 2]) await s.name(index);
  const alert = await s.until(() => s.h.alerts.find((item) => /建议再点名 3 次/.test(item[0])), "the suggestion");
  assert.deepEqual(alert[2].map((button) => button.text), ["直接推断", "再点 3 次"]);
  assert.equal(s.calls.runs.some((run) => run.colour), false, "nothing was inferred with colour");
  alert[2][1].onPress();
  const fourth = await s.until((api) => api.anchorNaming?.anchorIndex === 3 && api.anchorNaming, "the fourth naming");
  assert.equal(fourth.anchorCount, 6);
  s.h.render(s.hook).cancel();
  await s.pending;
}));

test("three namings already cover enough: nothing is asked and colour is never prepared", () => withMockDetection(async () => {
  const s = await start({ separability: 0.6, mainFrames: 8, colourFrames: 10 });
  for (const index of [0, 1, 2]) await s.name(index);
  await s.until((api) => api.identityNotice, "the precheck card");
  assert.deepEqual(s.h.alerts, []);
  assert.equal(s.calls.prepared.some((video) => video.colour), false);
  s.h.render(s.hook).cancel();
  await s.pending;
}));
