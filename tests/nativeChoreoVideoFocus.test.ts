import {
  isChoreoVideoFocusAvailable,
  createChoreoVideoFocusUnavailableError,
  getCapabilities,
  analyzeVideo,
  applyTargetCorrection,
  cancelJob,
  onProgress,
  renderPreviewFrame,
  __setTestModule,
} from "../src/native/ChoreoVideoFocus";
import type {
  FocusAnalysisRequest,
  FocusAnalysisResult,
  FocusReviewInterval,
  FocusPreviewRequest,
  FocusPreviewResult,
} from "../src/features/videoFocus/types";

// ── Minimal fake native module for Windows testing ───────────

interface Subscription {
  remove(): void;
}

interface Listenable {
  addListener(
    eventName: string,
    listener: (event: unknown) => void,
  ): Subscription;
}

type FakeNativeModule = {
  getCapabilities(): Promise<unknown>;
  analyzeVideo(request: FocusAnalysisRequest): Promise<unknown>;
  applyTargetCorrection(correction: {
    jobId: string;
    timeMs: number;
    point: { x: number; y: number };
  }): Promise<unknown>;
  cancelJob(request: { jobId: string }): Promise<unknown>;
  renderPreviewFrame(request: FocusPreviewRequest): Promise<unknown>;
} & Listenable;

// ── Helpers ───────────────────────────────────────────────────

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assertDeepEqual<T>(actual: T, expected: T, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${message}: expected ${b}, got ${a}`);
  }
}

function assertOk(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function assertThrows(fn: () => unknown, message: string): void {
  try {
    fn();
    throw new Error(`expected error: ${message}`);
  } catch {
    // expected
  }
}

async function assertRejects(
  fn: () => Promise<unknown>,
  messageContains: string,
  label: string,
): Promise<void> {
  try {
    await fn();
    throw new Error(`expected rejection: ${label}`);
  } catch (error) {
    assertOk(
      error instanceof Error && error.message.includes(messageContains),
      `${label}: error must contain "${messageContains}", got ${String(error)}`,
    );
  }
}

// ── Fixtures ──────────────────────────────────────────────────

function makeValidReviewInterval(
  overrides: Partial<FocusReviewInterval> = {},
): FocusReviewInterval {
  return {
    id: "r1",
    startMs: 10000,
    endMs: 20000,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
    ...overrides,
  };
}

function makeValidAnalysisResult(): FocusAnalysisResult {
  return {
    jobId: "job-1",
    analysisUri: "file:///analysis/job-1.json",
    durationMs: 30000,
    sampleFps: 5,
    targetTrackId: "track-abc",
    reviewIntervals: [makeValidReviewInterval()],
  };
}

function makeValidCapabilities() {
  return {
    platform: "ios",
    engine: "apple-vision-2d",
    maxDurationSeconds: 600,
    maxInputLongEdge: 4096,
    maxOutputLongEdge: 2560,
    aspectRatios: ["source", "9:16"],
    processingLocation: "on-device",
  };
}

const sampleRequest: FocusAnalysisRequest = {
  jobId: "job-1",
  uri: "file:///test.mp4",
  durationMs: 30000,
  targetTimestampMs: 5000,
  targetPoint: { x: 0.5, y: 0.5 },
  sampleFps: 5,
};

function makeValidPreviewResult(): FocusPreviewResult {
  return {
    uri: "file:///previews/5000-source.jpg",
    width: 720,
    height: 405,
    timeMs: 5000,
  };
}

const samplePreviewRequest: FocusPreviewRequest = {
  jobId: "job-1",
  uri: "file:///test.mp4",
  analysisUri: "file:///analysis/job-1/analysis.json",
  timeMs: 5000,
  aspectRatio: "source",
};

function makeFakeModule(overrides: Partial<FakeNativeModule> = {}): FakeNativeModule {
  const listeners: Array<{ name: string; fn: (event: unknown) => void }> = [];
  return {
    getCapabilities: async () => makeValidCapabilities(),
    analyzeVideo: async () => makeValidAnalysisResult(),
    applyTargetCorrection: async () => makeValidAnalysisResult(),
    cancelJob: async () => {},
    renderPreviewFrame: async () => makeValidPreviewResult(),
    addListener(eventName: string, listener: (event: unknown) => void) {
      listeners.push({ name: eventName, fn: listener });
      return { remove() {} };
    },
    ...overrides,
  };
}

// ── Tests ─────────────────────────────────────────────────────

(async () => {
  // ─── Unavailable module path ──────────────────────────

  assertEqual(
    isChoreoVideoFocusAvailable(),
    false,
    "Windows environment must report native module unavailable",
  );

  const err = createChoreoVideoFocusUnavailableError();
  assertOk(
    err.message.includes("ChoreoVideoFocus") &&
      err.message.includes("iOS development build"),
    "unavailable error must reference ChoreoVideoFocus and iOS development build",
  );

  // public exports resolve even without native runtime
  const mod = require("../src/native/ChoreoVideoFocus") as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  assertOk(typeof mod.isChoreoVideoFocusAvailable === "function", "isChoreoVideoFocusAvailable is exported");
  assertOk(typeof mod.createChoreoVideoFocusUnavailableError === "function", "createChoreoVideoFocusUnavailableError is exported");
  assertOk(typeof mod.getCapabilities === "function", "getCapabilities is exported");
  assertOk(typeof mod.analyzeVideo === "function", "analyzeVideo is exported");
  assertOk(typeof mod.applyTargetCorrection === "function", "applyTargetCorrection is exported");
  assertOk(typeof mod.cancelJob === "function", "cancelJob is exported");
  assertOk(typeof mod.onProgress === "function", "onProgress is exported");
  assertOk(typeof mod.__setTestModule === "function", "__setTestModule is exported");

  // All public functions throw without native runtime
  for (const [name, call] of [
    ["getCapabilities", () => mod.getCapabilities()],
    ["analyzeVideo", () => mod.analyzeVideo(sampleRequest)],
    [
      "applyTargetCorrection",
      () => mod.applyTargetCorrection("test-job", { timeMs: 5000, point: { x: 0.5, y: 0.5 } }),
    ],
    ["cancelJob", () => mod.cancelJob("test-job")],
    ["onProgress", () => mod.onProgress(() => {})],
  ] as const) {
    try {
      await call();
      throw new Error(`${name} should throw on Windows without native module`);
    } catch (error) {
      assertOk(
        error instanceof Error && error.message.includes("ChoreoVideoFocus"),
        `${name} error must reference ChoreoVideoFocus on unavailable platform`,
      );
    }
  }

  // Unavailable error is stable
  const err2 = createChoreoVideoFocusUnavailableError();
  assertEqual(err.message, err2.message, "unavailable error message is stable");

  // ─── Available module path ────────────────────────────

  __setTestModule(makeFakeModule() as any);
  assertEqual(isChoreoVideoFocusAvailable(), true, "test seam must make module available");

  // getCapabilities
  {
    const caps = await getCapabilities();
    assertEqual(caps.platform, "ios", "capabilities.platform");
    assertEqual(caps.engine, "apple-vision-2d", "capabilities.engine");
    assertEqual(caps.maxDurationSeconds, 600, "capabilities.maxDurationSeconds");
  }

  // valid analyzeVideo
  {
    const result = await analyzeVideo(sampleRequest);
    assertEqual(result.jobId, "job-1", "valid analysis jobId");
    assertEqual(result.reviewIntervals.length, 1, "valid analysis reviewIntervals count");
    assertEqual(result.reviewIntervals[0].id, "r1", "valid reviewInterval id");
    assertEqual(result.reviewIntervals[0].resolved, false, "valid reviewInterval resolved");
    assertEqual(result.reviewIntervals[0].mandatory, true, "valid reviewInterval mandatory");
  }

  // valid applyTargetCorrection
  {
    const result = await applyTargetCorrection("job-1", { timeMs: 5000, point: { x: 0.5, y: 0.5 } });
    assertEqual(result.jobId, "job-1", "correction result jobId");
  }

  // cancelJob sends { jobId }
  {
    let received: unknown = null;
    __setTestModule(
      makeFakeModule({
        async cancelJob(request: { jobId: string }) {
          received = request;
        },
      }) as any,
    );
    await cancelJob("my-job-id");
    assertDeepEqual(
      received,
      { jobId: "my-job-id" },
      "cancelJob must send { jobId: string } to native module",
    );
  }

  // onProgress listener registration and removal
  {
    let eventReceived: unknown = null;
    let removeCalled = false;
    __setTestModule(
      makeFakeModule({
        addListener(eventName: string, listener: (event: unknown) => void) {
          // emit a valid progress event
          listener({
            jobId: "job-1",
            phase: "analysis",
            processedMs: 1000,
            durationMs: 30000,
          });
          return { remove() { removeCalled = true; } };
        },
      }) as any,
    );
    let captured: unknown = null;
    const unsubscribe = onProgress((event) => {
      captured = event;
    });
    assertDeepEqual(
      captured,
      { jobId: "job-1", phase: "analysis", processedMs: 1000, durationMs: 30000 },
      "onProgress listener receives normalized event",
    );
    unsubscribe();
    assertEqual(removeCalled, true, "unsubscribe must call subscription.remove()");
  }

  // ─── Malformed responses ─────────────────────────────

  // missing required string field
  {
    __setTestModule(
      makeFakeModule({
        async getCapabilities() {
          return { ...makeValidCapabilities(), platform: undefined };
        },
      }) as any,
    );
    await assertRejects(
      () => getCapabilities(),
      "missing required field",
      "missing platform",
    );
  }

  // non-finite number
  {
    __setTestModule(
      makeFakeModule({
        async getCapabilities() {
          return { ...makeValidCapabilities(), maxDurationSeconds: Infinity };
        },
      }) as any,
    );
    await assertRejects(
      () => getCapabilities(),
      "missing required field",
      "maxDurationSeconds Infinity",
    );
  }

  // NaN number
  {
    __setTestModule(
      makeFakeModule({
        async getCapabilities() {
          return { ...makeValidCapabilities(), maxDurationSeconds: NaN };
        },
      }) as any,
    );
    await assertRejects(
      () => getCapabilities(),
      "missing required field",
      "maxDurationSeconds NaN",
    );
  }

  // missing jobId in analysis result
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), jobId: undefined };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "missing jobId",
    );
  }

  // empty string identifier
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), jobId: "" };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "empty jobId",
    );
  }

  // missing reviewIntervals field (not an array)
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), reviewIntervals: undefined };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "invalid reviewIntervals",
      "missing reviewIntervals (undefined)",
    );
  }

  // reviewIntervals is not an array
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), reviewIntervals: "not-an-array" };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "invalid reviewIntervals",
      "reviewIntervals not an array",
    );
  }

  // reviewIntervals is null
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), reviewIntervals: null };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "invalid reviewIntervals",
      "reviewIntervals null",
    );
  }

  // invalid review reason
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [makeValidReviewInterval({ reason: "garbage_reason" as any })],
          // "garbage_reason" is intentionally invalid; the native module could return anything
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "invalid review reason",
      "garbage review reason",
    );
  }

  // review reason "false" must not cast to boolean true
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [makeValidReviewInterval({ reason: "false" as any })],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "invalid review reason",
      "false as reason",
    );
  }

  // non-boolean resolved
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [
              { ...makeValidReviewInterval(), resolved: "false" },
            ],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "non-boolean value",
      "resolved as string",
    );
  }

  // non-boolean mandatory (number 1)
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [
              { ...makeValidReviewInterval(), mandatory: 1 },
            ],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "non-boolean value",
      "mandatory as number",
    );
  }

  // malformed reviewInterval id
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [
              { ...makeValidReviewInterval(), id: undefined },
            ],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "missing reviewInterval id",
    );
  }

  // non-finite startMs
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [
              { ...makeValidReviewInterval(), startMs: NaN },
            ],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "NaN startMs",
    );
  }

  // non-finite endMs
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return {
            ...makeValidAnalysisResult(),
            reviewIntervals: [
              { ...makeValidReviewInterval(), endMs: Infinity },
            ],
          };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "Infinity endMs",
    );
  }

  // string durationMs
  {
    __setTestModule(
      makeFakeModule({
        async analyzeVideo() {
          return { ...makeValidAnalysisResult(), durationMs: "30000" };
        },
      }) as any,
    );
    await assertRejects(
      () => analyzeVideo(sampleRequest),
      "missing required field",
      "string durationMs",
    );
  }

  // malformed progress event phase
  {
    let phaseReceived: unknown = null;
    __setTestModule(
      makeFakeModule({
        addListener(eventName: string, listener: (event: unknown) => void) {
          try {
            listener({
              jobId: "job-1",
              phase: "invalid-phase",
              processedMs: 1000,
              durationMs: 30000,
            });
          } catch (e) {
            phaseReceived = e;
          }
          return { remove() {} };
        },
      }) as any,
    );
    assertEqual(isChoreoVideoFocusAvailable(), true, "module must be available before onProgress");
    onProgress(() => {});
    assertOk(
      phaseReceived instanceof Error &&
        (phaseReceived as Error).message.includes("invalid phase"),
      `malformed progress phase must throw: ${String(phaseReceived)}`,
    );
  }

  // missing progress required fields
  {
    let errorReceived: unknown = null;
    __setTestModule(
      makeFakeModule({
        addListener(eventName: string, listener: (event: unknown) => void) {
          try {
            listener({});
          } catch (e) {
            errorReceived = e;
          }
          return { remove() {} };
        },
      }) as any,
    );
    onProgress(() => {});
    assertOk(
      errorReceived instanceof Error &&
        (errorReceived as Error).message.includes("missing required field"),
      `missing progress fields must throw: ${String(errorReceived)}`,
    );
  }

  // ─── Preview bridge tests ──────────────────────────────

  // valid preview
  {
    let sentRequest: unknown = null;
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame(actual: unknown) {
          sentRequest = actual;
          return makeValidPreviewResult();
        },
      }) as any,
    );

    const result = await renderPreviewFrame(samplePreviewRequest);
    assertEqual(result.uri, "file:///previews/5000-source.jpg", "preview uri");
    assertEqual(result.width, 720, "preview width");
    assertEqual(result.height, 405, "preview height");
    assertEqual(result.timeMs, 5000, "preview timeMs");

    // verify exact request object
    assertDeepEqual(
      sentRequest,
      samplePreviewRequest,
      "preview sends exact request to native",
    );
  }

  // malformed preview response (missing uri)
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { width: 720, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "missing preview uri",
    );
  }

  // malformed preview response (string dimensions)
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: "720", height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "string preview width",
    );
  }

  // malformed preview response (NaN timeMs)
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720, height: 405, timeMs: NaN };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "NaN preview timeMs",
    );
  }

  // malformed preview response (negative timeMs)
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720, height: 405, timeMs: -1 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "0–600000",
      "negative preview timeMs",
    );
  }

  // ─── Invalid preview requests (must not reach native) ────

  function makePreviewCallCounter() {
    let callCount = 0;
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          callCount += 1;
          return makeValidPreviewResult();
        },
      }) as any,
    );
    return {
      get count() { return callCount; },
    };
  }

  for (const [label, malformed, expectedMessage] of [
    ["mismatched analysis job", { ...makeValidAnalysisResult(), jobId: "other-job" }, "match request"],
    ["remote analysis URI", { ...makeValidAnalysisResult(), analysisUri: "https://example.com/analysis.json" }, "local file"],
    ["invalid analysis duration", { ...makeValidAnalysisResult(), durationMs: 0 }, "durationMs"],
    ["out-of-range review interval", { ...makeValidAnalysisResult(), reviewIntervals: [makeValidReviewInterval({ endMs: 30001 })] }, "review interval"],
    ["reversed review interval", { ...makeValidAnalysisResult(), reviewIntervals: [makeValidReviewInterval({ startMs: 20001, endMs: 20000 })] }, "review interval"],
  ] as const) {
    __setTestModule(makeFakeModule({ analyzeVideo: async () => malformed }) as any);
    await assertRejects(() => analyzeVideo(sampleRequest), expectedMessage, label);
  }

  // empty jobId
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, jobId: "" }),
      "valid jobId",
      "empty jobId rejected before native",
    );
    assertEqual(counter.count, 0, "empty jobId: native call count remains zero");
  }

  // ../bad jobId
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, jobId: "../bad" }),
      "valid jobId",
      "../bad jobId rejected before native",
    );
    assertEqual(counter.count, 0, "../bad jobId: native call count remains zero");
  }

  // remote source URI
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, uri: "https://example.com/video.mp4" }),
      "local file",
      "remote source URI rejected before native",
    );
    assertEqual(counter.count, 0, "remote source URI: native call count remains zero");
  }

  // remote analysis URI
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, analysisUri: "https://example.com/analysis.json" }),
      "file://",
      "remote analysis URI rejected before native",
    );
    assertEqual(counter.count, 0, "remote analysis URI: native call count remains zero");
  }

  // negative timestamp
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, timeMs: -1 }),
      "0–600000",
      "negative timeMs rejected before native",
    );
    assertEqual(counter.count, 0, "negative timeMs: native call count remains zero");
  }

  // non-finite timestamp (NaN)
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, timeMs: NaN }),
      "0–600000",
      "NaN timeMs rejected before native",
    );
    assertEqual(counter.count, 0, "NaN timeMs: native call count remains zero");
  }

  // non-finite timestamp (Infinity)
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, timeMs: Infinity }),
      "0–600000",
      "Infinity timeMs rejected before native",
    );
    assertEqual(counter.count, 0, "Infinity timeMs: native call count remains zero");
  }

  // above-domain timestamp (> 600000)
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, timeMs: 600001 }),
      "0–600000",
      "above-domain timeMs rejected before native",
    );
    assertEqual(counter.count, 0, "above-domain timeMs: native call count remains zero");
  }

  // invalid aspect ratio
  {
    const counter = makePreviewCallCounter();
    await assertRejects(
      () => renderPreviewFrame({ ...samplePreviewRequest, aspectRatio: "16:9" as any }),
      "aspectRatio",
      "invalid aspectRatio rejected before native",
    );
    assertEqual(counter.count, 0, "invalid aspectRatio: native call count remains zero");
  }

  // ─── Malformed preview responses ───────────────────────

  // empty URI
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "", width: 720, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "empty preview uri",
    );
  }

  // remote URI
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "https://example.com/p.jpg", width: 720, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "local file",
      "remote preview uri",
    );
  }

  // zero width
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 0, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "positive integer",
      "zero preview width",
    );
  }

  // negative height
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720, height: -1, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "positive integer",
      "negative preview height",
    );
  }

  // fractional width
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720.5, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "positive integer",
      "fractional preview width",
    );
  }

  // NaN height
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720, height: NaN, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "NaN preview height",
    );
  }

  // Infinity dimensions
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: Infinity, height: 405, timeMs: 5000 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "missing required field",
      "Infinity preview width",
    );
  }

  // above-domain actual time
  {
    __setTestModule(
      makeFakeModule({
        async renderPreviewFrame() {
          return { uri: "file:///p.jpg", width: 720, height: 405, timeMs: 600001 };
        },
      }) as any,
    );
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "0–600000",
      "above-domain preview timeMs",
    );
  }

  // unavailable native module for preview
  {
    __setTestModule(null);
    await assertRejects(
      () => renderPreviewFrame(samplePreviewRequest),
      "unavailable",
      "unavailable preview",
    );
  }

  // ─── Cleanup ──────────────────────────────────────────

  __setTestModule(null);
  assertEqual(
    isChoreoVideoFocusAvailable(),
    false,
    "null override must restore unavailable state",
  );

  console.log("nativeChoreoVideoFocus.test.ts: all tests passed");
})();
