// 开发集（identity-port 夹具，10 Hz 检测）上比较不同抽样率下的队形分段。只读夹具，只报告，不是留出集评估。
// 先 `npx tsc -p tsconfig.tests.json`，再：
//   node tools/research/identity-port/formation_rate_eval.js [fps,fps,...] [asset,...]
// 夹具里只有人框没有脚点：脚点按框底中点代替（左右与真机的脚踝平均略有出入）。
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "../../..");
const build = path.join(root, ".tmp-tests/build/src/cv");
const { prepareIdentityVideo, runIdentity, toIdentityResult, HIST_BINS, HIST_REGIONS } = require(path.join(build, "identity/index.js"));
const { buildAnchoredAnalysisRun } = require(path.join(build, "identityAnalysis.js"));
const dir = path.join(root, ".tmp-tests/identity-port/fixtures");
const cacheDir = path.join(root, ".tmp-tests/identity-port/labels-cache");
fs.mkdirSync(cacheDir, { recursive: true });
const WIDTH = HIST_REGIONS + HIST_REGIONS * HIST_BINS;
const rates = (process.argv[2] || "1,10").split(",").map(Number);
const assets = (process.argv[3] || "case1,case3,studio-05,studio-10,studio-08,studio-06").split(",");

for (const asset of assets) {
  const fixture = JSON.parse(fs.readFileSync(path.join(dir, `${asset}.json`), "utf8"));
  const bytes = fs.readFileSync(path.join(dir, `${asset}.hist.bin`));
  const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const raw = fixture.frames.map((f) => ({ frameIndex: f.frame_index, pts: f.pts, detections: f.dets.map((d) => {
    if (d.h < 0) return { bbox: d.bbox, score: d.score, hist: null, valid: null };
    const row = all.subarray(d.h * WIDTH, (d.h + 1) * WIDTH);
    return { bbox: d.bbox, score: d.score, hist: row.slice(HIST_REGIONS), valid: [row[0] > 0, row[1] > 0, row[2] > 0] };
  }) }));
  const cacheFile = path.join(cacheDir, `${asset}.json`);
  let labels;
  if (fs.existsSync(cacheFile)) labels = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  else {
    const video = prepareIdentityVideo(raw, { width: fixture.image_size[0], height: fixture.image_size[1] }, { hz: fixture.hz });
    labels = runIdentity(video, fixture.K, fixture.clicks).labels;
    fs.writeFileSync(cacheFile, JSON.stringify(labels));
  }
  const [W, H] = fixture.image_size;
  const detection = {
    source: "native", engine: "coreml", platform: "dev-fixture", model: "fixture", detectionFps: fixture.hz,
    durationSeconds: raw[raw.length - 1].pts + 1 / fixture.hz, imageSize: { width: W, height: H },
    frames: raw.map((f) => ({ timestamp: f.pts, detections: f.detections.map((d) => ({
      bbox: { x1: d.bbox[0], y1: d.bbox[1], x2: d.bbox[2], y2: d.bbox[3] }, score: d.score,
      footPoint: { x: (d.bbox[0] + d.bbox[2]) / 2, y: d.bbox[3] }, hist: d.hist, valid: d.valid,
    })) })),
  };
  const firstPoints = Array.from({ length: fixture.K }, (_, i) => {
    const p = fixture.clicks.flatMap((c) => c.points).find((q) => q.dancer === i + 1);
    return p ? { x: p.x, y: p.y } : { x: 0.5, y: 0.5 };
  });
  for (const sampleFps of rates) {
    const t0 = process.hrtime.bigint();
    const run = buildAnchoredAnalysisRun({
      detection, inputUri: asset, expectedPeople: fixture.K, labels, anchorTimes: fixture.clicks.map((c) => c.pts),
      usableClicks: [], consistencyCuts: 0, precheck: { S: null, C: null, U: null, X: null, comparablePairs: 0 }, tier: "good",
      targetPoints: firstPoints, calibration: null, sampleFps,
    });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const covered = run.segments.reduce((s, g) => s + (g.endTime - g.startTime), 0);
    console.log(`${asset.padEnd(10)} ${String(sampleFps).padStart(3)} fps  ${String(run.formations.length).padStart(3)} 个队形  覆盖 ${covered.toFixed(1)}/${detection.durationSeconds.toFixed(1)} s  计算 ${ms.toFixed(0)} ms`);
    if (process.env.SEGMENTS) console.log("   " + run.segments.map((g) => `${g.startTime}-${g.endTime}${g.needsReview ? "?" : ""}`).join("  "));
  }
}
