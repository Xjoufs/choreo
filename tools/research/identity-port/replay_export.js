// 用真机导出的 .dance（每秒 1 帧的逐帧编号）按当前代码重新生成队形，不重新识别。
// 先 `npx tsc -p tsconfig.tests.json`，再：
//   node tools/research/identity-port/replay_export.js <导出.dance> [输出.json]
// 导出文件是用户的素材，不入库；这里只读。
const fs = require("fs");
const path = require("path");

const build = path.resolve(__dirname, "../../../.tmp-tests/build/src/cv");
const { buildAutoFormationAnalysisRun } = require(path.join(build, "autoFormationAnalysis.js"));
const { MAX_FORMATIONS, withRegularShapes } = require(path.join(build, "identityAnalysis.js"));
const { fillUnlabelledByElimination } = require(path.join(build, "identityFrames.js"));
const { frameMotionOf, maxHeldDancersFor } = require(path.join(build, "holdSegmentation.js"));

function replay(file) {
  const project = JSON.parse(fs.readFileSync(file, "utf8"));
  const run = project.analysisPreview || project.autoAnalysis;
  // 旧版导出的脚点是脚踝；现在前后位置按人框底边算，照同样的换法重放。
  const frames = fillUnlabelledByElimination(run.frames.map((frame) => ({
    ...frame,
    persons: frame.persons.map((person) => ({
      ...person, footPoint: { x: person.footPoint.x, y: Math.max(person.footPoint.y, person.bbox.y2) },
    })),
  })), run.expectedPeople);
  const motion = frameMotionOf(frames, run.expectedPeople);
  const rebuilt = withRegularShapes(buildAutoFormationAnalysisRun({
    frames, expectedPeople: run.expectedPeople, sampleFps: run.sampleFps, minStableSeconds: 1.5,
    calibration: project.calibration, platform: run.platform, model: run.model, engine: run.engine,
    nativeDiagnostics: run.nativeDiagnostics, targetPoints: run.targetPoints, targetMinimumConfidence: 0.3,
    maxFormations: MAX_FORMATIONS, maxHeldDancers: maxHeldDancersFor(run.expectedPeople), clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
  }));
  return { project, run, rebuilt, motion };
}

module.exports = { replay };

if (require.main === module) {
  const { run, rebuilt } = replay(process.argv[2]);
  console.log(`导出里 ${run.formations.length} 个队形 → 现在 ${rebuilt.formations.length} 个；覆盖 ${JSON.stringify(rebuilt.targetCoverage)}`);
  rebuilt.formations.forEach((formation, index) => {
    const segment = rebuilt.segments[index];
    console.log(`${String(index + 1).padStart(2)}  ${String(segment.startTime).padStart(6)}–${String(segment.endTime).padEnd(6)} 画面 ${String(formation.videoTime).padStart(6)}s  ${formation.name.split("· ")[1]}${formation.needsReview ? " ?" : ""}`);
  });
  if (process.argv[3]) {
    fs.writeFileSync(process.argv[3], JSON.stringify({
      duration: run.nativeDiagnostics.durationSeconds,
      forms: rebuilt.formations.map((formation, index) => ({
        t: formation.videoTime, start: rebuilt.segments[index].startTime, end: rebuilt.segments[index].endTime,
        review: !!formation.needsReview, label: formation.name, shape: formation.shape, rows: formation.shapeRows,
        after: formation.dancers.map((d) => [d.id, d.x, d.y, d.trackingState === "lost" ? 1 : 0]),
      })),
    }));
  }
}
