/**
 * 派活单 E · M 线：用冻结的旧管线（.workflow/basic-fixes/work-e/frozen-build）把每段视频「管线眼里的检测」倒出来，
 * 给 reid_models_discrim.py（外观本身分辨力，不经过认人决策）用。只读，不改任何管线代码。
 *
 * 每段写 <out-dir>/<id>.json：
 *   framePts[pos]                       每帧时间
 *   detPos / bbox / score / clean / overlapped   prepareFrames 之后的检测（分数 ≥ 0.3、NMS 0.7；clean = 分数 ≥ 0.5 且和别的框 IoU ≤ 0.3）
 *   trackIou[g]                         颜色那一路的短轨迹号（buildTracklets，逐帧连框）
 *   trackMain[g]                        主模型的跟踪段号（trackDetections，带运动预测，tracking = auto）
 *   anchors                             App 实际的那几次点名：resolveAnchors 之后每次点名落在哪个框（[检测号 g, 编号]）
 *   clicksSource / K
 * 点名来源与 app_replay 相同：真值视频用 .tmp-tests/identity-port/fixtures/<id>.json（fixture-auto），练习室用
 * fq-unseen/naming/<id>/fixture.json，ITZY 用 .dance 里的点名。
 *
 * 用法：node tools/pose-eval/reid_models_dump.cjs --out-dir .workflow/basic-fixes/work-e/models/dump [--only a,b]
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../..");
const FROZEN = path.join(REPO, ".workflow", "basic-fixes", "work-e", "frozen-build");
const { normalizeVideoDetectionResponse, toIdentityFrames } = require(path.join(FROZEN, "src/native/videoDetection.js"));
const { prepareIdentityVideo } = require(path.join(FROZEN, "src/cv/identity/index.js"));
const { resolveAnchors } = require(path.join(FROZEN, "src/cv/identity/pipeline.js"));

const TRUTH_DIR = "D:/karpose-data/eval/rtmo-l-ft-e12/new/videos";
const UNSEEN_DIR = "D:/karpose-data/eval/fq-unseen";
const ITZY_DANCE = "C:/Users/zhou_/Downloads/未命名编舞(5).dance";
const ITZY_DANCE_FALLBACK = path.join(UNSEEN_DIR, "selfcheck", "data", "itzy-phone-dance.json");
const TRUTH = ["case1", "case3", "studio-01", "studio-02", "studio-03", "studio-04", "studio-05", "studio-06", "studio-07", "studio-08", "studio-09", "studio-10", "studio-11", "studio-13"];
const UNSEEN = ["illit-magnetic", "aespa-nextlevel", "xg-mascara", "xg-shootingstar", "xg-tippytoes"];

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback; };
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));

function clicksFor(id, group) {
  if (group === "truth") {
    const fix = readJson(path.join(REPO, ".tmp-tests", "identity-port", "fixtures", `${id}.json`));
    if (!Array.isArray(fix.clicks) || fix.clicks.length === 0) throw new Error(`${id}: fixture 里没有点名`);
    return { clicks: fix.clicks, K: Number(fix.K), source: "fixture-auto" };
  }
  if (group === "unseen") {
    const fix = readJson(path.join(UNSEEN_DIR, "naming", id, "fixture.json"));
    return { clicks: fix.clicks, K: Number(fix.K), source: "fixture" };
  }
  const ref = readJson(fs.existsSync(ITZY_DANCE) ? ITZY_DANCE : ITZY_DANCE_FALLBACK);
  const run = ref.autoAnalysis ?? ref.analysisPreview;
  return { clicks: run.identity.clicks, K: Number(run.expectedPeople), source: "dance" };
}

function dump(id, group, detPath, outDir) {
  const detection = normalizeVideoDetectionResponse(readJson(detPath), "coreml");
  const frames = toIdentityFrames(detection);
  const main = prepareIdentityVideo(frames, detection.imageSize, { hz: detection.detectionFps, colourCues: false, tracking: "auto" });
  const colour = prepareIdentityVideo(frames, detection.imageSize, { hz: detection.detectionFps });
  if (main.detectionCount !== colour.detectionCount) throw new Error(`${id}: 两路检测数不同`);
  for (let i = 0; i < main.bbox.length; i += 1) if (main.bbox[i] !== colour.bbox[i]) throw new Error(`${id}: 两路检测框不同`);
  const { clicks, K, source } = clicksFor(id, group);
  const anchors = resolveAnchors(colour, clicks, K).map((a) => ({ time: a.time, pos: a.pos, labels: a.labels.map(([g, d]) => [g, d]), counts: a.counts }));
  const out = {
    id, group, K, hz: colour.hz, clicksSource: source,
    imageSize: { width: detection.imageSize.width, height: detection.imageSize.height },
    durationSeconds: detection.durationSeconds,
    frameCount: colour.frameCount,
    detectionCount: colour.detectionCount,
    framePts: Array.from(colour.pts),
    detPos: Array.from(colour.detPos),
    bbox: Array.from(colour.bbox),
    score: Array.from(colour.score),
    clean: Array.from(colour.clean),
    overlapped: Array.from(colour.overlapped),
    hasColour: Array.from(colour.hasColour),
    trackIou: Array.from(colour.trackletOf),
    trackMain: Array.from(main.trackletOf),
    trackIouCount: colour.tracklets.length,
    trackMainCount: main.tracklets.length,
    colourCalibration: colour.calibration,
    anchors,
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify(out), "utf8");
  console.log(`${id}: frames=${out.frameCount} dets=${out.detectionCount} iouTracks=${out.trackIouCount} mainTracks=${out.trackMainCount} K=${K} anchors=${anchors.map((a) => `${a.time}(${a.labels.length})`).join(",")} [${source}]`);
}

const outDir = path.resolve(REPO, arg("--out-dir", ".workflow/basic-fixes/work-e/models/dump"));
const only = arg("--only") ? new Set(arg("--only").split(",")) : null;
for (const id of TRUTH) if (!only || only.has(id)) dump(id, "truth", path.join(TRUTH_DIR, `${id}.json`), outDir);
for (const id of UNSEEN) if (!only || only.has(id)) dump(id, "unseen", path.join(UNSEEN_DIR, "videos", `${id}.json`), outDir);
if (!only || only.has("itzy")) dump("itzy", "itzy", path.join(TRUTH_DIR, "itzy.json"), outDir);
