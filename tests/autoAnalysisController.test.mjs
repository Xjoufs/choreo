import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const LANES = [300, 700, 1100, 1500];

function fakeDetectionNative({ duration = 45, hold = false, fail = null, extractFail = null, lanes = LANES } = {}) {
  const width = 3 + 3 * 136;
  const words = new Uint16Array(width * Math.max(lanes.length, 1));
  lanes.forEach((_x, person) => {
    words.set([1, 1, 1], person * width);
    for (let region = 0; region < 3; region += 1) {
      words[person * width + 3 + region * 136 + 8 + person * 20 + region] = 52428;
      words[person * width + 3 + region * 136 + person] = 13107;
    }
  });
  const frames = [];
  for (let step = 0; step < duration * 10; step += 1) {
    frames.push({
      t: step / 10,
      d: lanes.map((x, person) => [x - 60, 300, x + 60, 700, 0.9, x, 700, person]),
    });
  }
  const response = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    detectionFps: 10,
    durationSeconds: duration,
    imageSize: { width: 1920, height: 1080 },
    frames,
    descriptors: Buffer.from(new Uint8Array(words.buffer)).toString("base64"),
    descriptorRowWidth: width,
  };
  const native = {
    cancelCalls: 0,
    detectCalls: 0,
    extracted: [],
    idleCalls: [],
    pending: [],
    extractPending: [],
    release: null,
    fail: null,
    detectVideo: () => {
      native.detectCalls += 1;
      if (fail) return Promise.reject(fail);
      if (!hold) return Promise.resolve(response);
      return new Promise((resolve, reject) => {
        const call = { resolve: () => resolve(response), reject };
        native.pending.push(call);
        native.release = call.resolve;
        native.fail = call.reject;
      });
    },
    extractVideoFrame: ({ time }) => {
      native.extracted.push(time);
      if (extractFail) {
        const err = typeof extractFail === "function" ? extractFail(time) : extractFail;
        if (err) return Promise.reject(err);
      }
      return Promise.resolve({
        uri: `file:///anchor-${time}.jpg`,
        timestamp: time,
        imageSize: { width: 1920, height: 1080 },
      });
    },
    getDetectionProgress: () => ({ processed: 5, expected: 10, running: true }),
    cancelDetection: () => { native.cancelCalls += 1; },
    setIdleTimerDisabled: (disabled) => { native.idleCalls.push(disabled); },
  };
  return native;
}

async function until(read, label) {
  for (let i = 0; i < 400; i += 1) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function makeHook(native, options = {}) {
  const base = harness().state;
  const state = {
    ...base,
    videoStatus: "loaded",
    videoInfo: { uri: "file:///dance.mov", duration: options.duration ?? 45 },
  };
  const h = harness(state, {
    platform: options.platform ?? "ios",
    stubs: {
      "expo-modules-core": { requireNativeModule: () => native },
      ...(options.stubs ?? {}),
    },
  });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  return { h, hook, videoInfo: state.videoInfo };
}

// ── A1: peopleRequest (I-1) ─────────────────────────────────────────────────

for (const platform of ["ios", "web"]) {
  test(`A1 (${platform}): run() requests expected people via peopleRequest instead of Alert.prompt`, async () => {
    const native = fakeDetectionNative({ duration: 45 });
    const { h, hook, videoInfo } = makeHook(native, { platform });

    const pending = h.render(hook).run(videoInfo);
    // 2026-12-04：先逐帧找人，找完再问人数，并按画面里最常见的人数填好。
    assert.equal(h.render(hook).peopleRequest, null, "nothing is asked before detection");
    const req = await until(() => h.render(hook).peopleRequest, "peopleRequest after detection");
    assert.ok(Number.isInteger(req.initial) && req.initial >= 1, "prefilled with the typical detected count");
    assert.equal(req.max, 15);
    assert.deepEqual(h.prompts, [], "Alert.prompt must never be called");

    // Invalid inputs are ignored and do not start detection or dismiss the request.
    for (const invalid of [0, -1, 16, 2.5, NaN]) {
      req.submit(invalid);
      assert.ok(h.render(hook).peopleRequest, `invalid value ${invalid} must keep peopleRequest open`);
      assert.equal(h.render(hook).anchorNaming, null, "an invalid count never reaches naming");
    }

    req.submit(4);
    assert.equal(h.render(hook).peopleRequest, null, "valid submit clears peopleRequest");
    const naming = await until(() => h.render(hook).anchorNaming, "first naming");
    assert.equal(naming.expectedPeople, 4);
    assert.equal(h.render(hook).expectedPeople, 4);

    h.render(hook).cancel();
    await pending;
  });
}

test("A1: cancelling peopleRequest cancels the run before any naming", async () => {
  const native = fakeDetectionNative();
  const { h, hook, videoInfo } = makeHook(native);
  const pending = h.render(hook).run(videoInfo);
  const req = await until(() => h.render(hook).peopleRequest, "peopleRequest after detection");
  req.cancel();
  await pending;
  assert.equal(h.render(hook).peopleRequest, null);
  assert.equal(h.render(hook).anchorNaming, null);
  assert.equal(native.detectCalls, 1);
  assert.equal(h.state.activeAnalysisRequestId, null);
  assert.deepEqual(h.alerts, []);
});

// ── A2: keep screen on (I-5) ────────────────────────────────────────────────

test("A2: keep-screen-on tracks active foreground analysis stages and always turns off on background, precheck, cancel, and unmount", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native, { platform: "ios" });

  // Idle -> not enabled
  h.render(hook);
  assert.deepEqual(native.idleCalls, []);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.release, "detecting");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "enabled during detecting");

  // Going to background disables idle timer prevention
  h.setAppState("background");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), false, "disabled in background");

  // Returning to active while still detecting re-enables it
  h.setAppState("active");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "re-enabled when back to active");

  // Finish detection -> enters naming -> stays enabled
  native.release();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), true, "enabled during naming");

  // Complete all 3 namings -> reaches precheck card -> disabled on precheck
  h.render(hook).confirmNamings();
  for (const round of [1, 2]) {
    const naming = await until(() => {
      const n = h.render(hook).anchorNaming;
      return n?.anchorIndex === round ? n : null;
    }, `naming ${round + 1}`);
    for (const box of naming.boxes) {
      h.render(hook).placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
    }
    h.render(hook).confirmNamings();
  }
  // 2026-12-04：点完名不再停在预检卡上，直接推断 -> finishes -> disabled at end
  await pending;
  h.render(hook);
  assert.equal(native.idleCalls.at(-1), false, "disabled after completion");

  // Unmount during active stage must also disable keep-screen-on
  const native2 = fakeDetectionNative({ duration: 45, hold: true });
  const second = makeHook(native2, { platform: "ios" });
  const p2 = second.h.render(second.hook).run(second.videoInfo, 4);
  await until(() => native2.release, "second detecting");
  second.h.render(second.hook);
  assert.equal(native2.idleCalls.at(-1), true);
  second.h.unmount();
  assert.equal(native2.idleCalls.at(-1), false, "disabled on unmount");
  native2.release();
  await p2;
});

// ── A3: background interruption & restart (I-2) ─────────────────────────────

test("A3: brief inactive state does not trigger interruption", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.release, "detecting");
  h.setAppState("inactive");
  h.setAppState("active");
  native.fail(new Error("decode failed"));
  await pending;

  const api = h.render(hook);
  assert.equal(api.interrupted, null, "inactive alone must not be treated as background interruption");
  assert.equal(api.status, "failed");
});

test("A3: backgrounding during detecting -> failure becomes interrupted on return, restart re-runs detection", async () => {
  const native = fakeDetectionNative({ duration: 45, hold: true });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => native.pending.length === 1, "first detection");
  h.setAppState("background");
  native.pending[0].reject(new Error("AVAssetReader failed"));
  await pending;

  // Still in background -> not shown yet until returning to active
  h.setAppState("active");
  const api = h.render(hook);
  assert.deepEqual(api.interrupted, { stage: "detecting", hasDetectionCache: false });
  assert.deepEqual(h.alerts, [], "interruption shows card instead of error alert");

  // restart() re-runs detection from scratch
  api.restart();
  await until(() => native.pending.length === 2, "restarted detection");
  assert.equal(h.render(hook).interrupted, null);
  native.pending[1].resolve();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming after restart");
  h.render(hook).cancel();
});

test("A3: backgrounding during preparing with detection cache -> restart skips detection and goes to naming 1", async () => {
  let shouldFailExtract = true;
  const native = fakeDetectionNative({
    duration: 45,
    extractFail: () => (shouldFailExtract ? new Error("frame extraction failed in background") : null),
  });
  const { h, hook, videoInfo } = makeHook(native);

  // Override extractVideoFrame to allow backgrounding right before rejection
  let rejectExtract;
  native.extractVideoFrame = ({ time }) => {
    native.extracted.push(time);
    if (shouldFailExtract) {
      return new Promise((_res, rej) => { rejectExtract = rej; });
    }
    return Promise.resolve({ uri: `file:///anchor-${time}.jpg`, timestamp: time, imageSize: { width: 1920, height: 1080 } });
  };

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => rejectExtract, "preparing frame extraction");
  assert.equal(native.detectCalls, 1);

  h.setAppState("background");
  rejectExtract(new Error("background interrupted"));
  await pending;

  h.setAppState("active");
  const api = h.render(hook);
  assert.deepEqual(api.interrupted, { stage: "preparing", hasDetectionCache: true });

  shouldFailExtract = false;
  api.restart();
  const naming = await until(() => h.render(hook).anchorNaming, "naming 1 after cached restart");
  assert.equal(naming.anchorIndex, 0);
  assert.equal(native.detectCalls, 1, "restart with cache must not re-run detectVideo");
  h.render(hook).cancel();
});

test("A3: backgrounding during naming does nothing and preserves naming state", async () => {
  const native = fakeDetectionNative({ duration: 45 });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  const before = await until(() => h.render(hook).anchorNaming, "naming 1");
  h.setAppState("background");
  h.setAppState("active");
  const api = h.render(hook);
  assert.equal(api.interrupted, null);
  assert.equal(api.anchorNaming?.time, before.time);
  assert.equal(api.anchorNaming?.anchorIndex, 0);

  api.cancel();
  await pending;
});

// ── A4: cancel naming keeps detection cache & naming counters (I-3) ─────────

test("A4: cancelling naming retains detectionCacheRef, exposes hasDetectionCache, namingIndex, namingHistoryLength", async () => {
  const native = fakeDetectionNative({ duration: 45 });
  const { h, hook, videoInfo } = makeHook(native);

  assert.equal(h.render(hook).hasDetectionCache, false);
  assert.equal(h.render(hook).namingIndex, 0);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  const firstRun = h.render(hook).run(videoInfo, 4);
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");

  let api = h.render(hook);
  assert.equal(api.hasDetectionCache, true);
  assert.equal(api.namingIndex, 1);
  assert.equal(api.namingHistoryLength, 0, "auto-numbered round starts with 0 manual edits");

  // Manual edit increments namingHistoryLength; undo decrements it
  api.selectDancer(1);
  api.placeNaming({ x: LANES[1] / 1920, y: 500 / 1080 });
  assert.equal(h.render(hook).namingHistoryLength, 1);
  h.render(hook).undoNaming();
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Move to naming 2 -> namingIndex becomes 2
  h.render(hook).confirmNamings();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "naming 2");
  assert.equal(h.render(hook).namingIndex, 2);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Cancel naming -> cache is preserved!
  h.render(hook).cancel();
  await firstRun;
  assert.equal(h.render(hook).hasDetectionCache, true, "cancelling naming must preserve detection cache");
  assert.equal(h.render(hook).namingIndex, 0);
  assert.equal(h.render(hook).namingHistoryLength, 0);

  // Running again reuses cache without calling detectVideo a second time
  const secondRun = h.render(hook).run(videoInfo, 4);
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "second run naming 1");
  assert.equal(native.detectCalls, 1, "detection cache reused after cancelling naming");
  h.render(hook).cancel();
  await secondRun;

  // Replacing the video (sourceRevision change) invalidates the cache
  h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///other.mov", duration: 45 } });
  h.render(hook);
  assert.equal(h.render(hook).hasDetectionCache, false);
});

// ── A5: expectedPeople, typicalDetectedCount, changeExpectedPeople (I-4) ────

test("A5: typicalDetectedCount computes median and changeExpectedPeople reuses cache to restart naming 1", async () => {
  const native = fakeDetectionNative({ duration: 45, lanes: [300, 700, 1100, 1500] });
  const { h, hook, videoInfo } = makeHook(native);

  const pending = h.render(hook).run(videoInfo, 4);
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 0, "naming 1");
  assert.equal(h.render(hook).expectedPeople, 4);
  assert.equal(h.render(hook).typicalDetectedCount, 4);

  // Advance to naming 2 so we verify changeExpectedPeople resets back to naming 1
  h.render(hook).confirmNamings();
  await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "naming 2");
  assert.equal(h.render(hook).namingIndex, 2);

  const res = await h.render(hook).changeExpectedPeople(3);
  assert.deepEqual(res, { ok: true });
  const naming = await until(() => {
    const n = h.render(hook).anchorNaming;
    return n?.anchorIndex === 0 && n?.expectedPeople === 3 ? n : null;
  }, "restarted naming 1 with 3 people");
  assert.equal(naming.expectedPeople, 3);
  assert.equal(h.render(hook).expectedPeople, 3);
  assert.equal(h.render(hook).namingIndex, 1);
  assert.equal(h.render(hook).namingHistoryLength, 0);
  assert.equal(native.detectCalls, 1, "changeExpectedPeople must not re-run detectVideo");

  h.render(hook).cancel();
  await pending;
});

test("A5: changeExpectedPeople failure keeps naming state and detection cache intact with Chinese reason", async () => {
  const native = fakeDetectionNative({ duration: 45, lanes: [300, 700, 1100, 1500] });
  let rejectAnchorsFor = null;
  const realIdentity = harness().load("src/cv/identity/index.ts");
  const identityStub = {
    ...realIdentity,
    selectAnchorTimes: (video, k) => (k === rejectAnchorsFor ? [] : realIdentity.selectAnchorTimes(video, k)),
  };
  const { h, hook, videoInfo } = makeHook(native, { stubs: { identity: identityStub } });

  const pending = h.render(hook).run(videoInfo, 4);
  const beforeNaming = await until(() => h.render(hook).anchorNaming?.anchorIndex === 0 && h.render(hook).anchorNaming, "naming 1");

  rejectAnchorsFor = 9;
  const result = await h.render(hook).changeExpectedPeople(9);
  assert.equal(result.ok, false);
  assert.ok(typeof result.reason === "string" && result.reason.length > 0);
  assert.match(result.reason, /[\u4e00-\u9fff]/, "reason must be Chinese user-facing text");

  const after = h.render(hook);
  assert.ok(after.anchorNaming, "must remain in naming state on failure");
  assert.equal(after.anchorNaming.expectedPeople, beforeNaming.expectedPeople);
  assert.equal(after.anchorNaming.time, beforeNaming.time);
  assert.equal(after.expectedPeople, 4);
  assert.equal(after.hasDetectionCache, true, "detection cache must be preserved");

  after.cancel();
  await pending;
});

test("镜子线在点名中即时过滤，改人数保留镜面，清除后恢复缓存框", async () => {
  const native = fakeDetectionNative();
  const {h,hook,videoInfo} = makeHook(native);
  const pending = h.render(hook).run(videoInfo);
  (await until(()=>h.render(hook).peopleRequest,"人数")).submit(4);
  await until(()=>h.render(hook).anchorNaming,"点名");
  const line={a:{x:.25,y:0},b:{x:.25,y:1},sidePoint:{x:0,y:.5}};
  assert.deepEqual(await h.render(hook).setMirrorExclusion(line), {removedMarks:1});
  let api=h.render(hook);
  assert.equal(api.mirrorTypicalCount,3);
  assert.equal(api.anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  assert.deepEqual(api.anchorNaming.points.map(p=>p?.x),[700/1920,1100/1920,1500/1920,undefined]);
  await api.changeExpectedPeople(3);
  await until(()=>h.render(hook).anchorNaming?.expectedPeople===3,"改人后点名");
  api=h.render(hook);
  assert.equal(api.anchorNaming.boxes.filter(b=>b.inMirror).length,1);
  assert.equal(api.mirrorTypicalCount,3);
  await api.setMirrorExclusion(null);
  assert.equal(h.render(hook).anchorNaming.boxes.filter(b=>!b.inMirror).length,4);
  h.render(hook).cancel();
  await pending;
});

test("已有识别结果改镜子线重算原点名，不占用补点名次数", async () => {
  const native = fakeDetectionNative();
  const {h,hook,videoInfo} = makeHook(native);
  const pending = h.render(hook).run(videoInfo,4);
  for(let i=0;i<3;i++){
    const n=await until(()=>{const n=h.render(hook).anchorNaming;return n?.anchorIndex===i?n:null},"原点名");
    if(!n.autoNumbered) for(const b of n.boxes) h.render(hook).placeNaming({x:(b.x1+b.x2)/2,y:(b.y1+b.y2)/2});
    h.render(hook).confirmNamings();
  }
  await pending;
  const line={a:{x:.25,y:0},b:{x:.25,y:1},sidePoint:{x:0,y:.5}};
  assert.deepEqual(await h.render(hook).setMirrorExclusion(line),{removedMarks:3});
  const saved=h.state.autoAnalysis ?? h.state.analysisPreview;
  assert.deepEqual(saved.identity.mirrorExclusion,line);
  assert.equal(saved.identity.clicks.length,3);
  assert.ok(saved.identity.clicks.every(c=>c.points.length===3));
  assert.ok(saved.frames.every(f=>f.rawDetectionCount===3));
  assert.equal(native.detectCalls,1);
});
