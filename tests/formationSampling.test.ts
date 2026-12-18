// 每 0.1 秒抽一帧（ANALYSIS_SAMPLE_FPS）时的队形分段，以及「按每个人各自的位移」判断换队形。
// 合成画面：10 Hz 检测、人框高 400 像素。
import assert from "node:assert/strict";
import test from "node:test";
import type { IdentityLabel } from "../src/cv/identity";
import { ANALYSIS_SAMPLE_FPS, buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { staticEdgeGhosts } from "../src/cv/identityFrames";
import { frameMotionOf } from "../src/cv/holdSegmentation";
import type { VideoDetectionResult } from "../src/native/videoDetection";

const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.max(0, Math.min(1, k));

function scene(seconds: number, people: number, layout: (t: number) => Array<[number, number]>): VideoDetectionResult {
  const frames = [];
  for (let step = 0; step < Math.round(seconds * 10); step += 1) {
    const t = step / 10;
    frames.push({ timestamp: t, detections: layout(t).slice(0, people).map(([x, bottom]) => ({
      bbox: { x1: x - 60, y1: bottom - 400, x2: x + 60, y2: bottom }, score: 0.9,
      footPoint: { x, y: bottom - 12 }, hist: null, valid: null,
    })) });
  }
  return { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: seconds, imageSize: { width: 1920, height: 1080 }, frames };
}
const everyone = (detection: VideoDetectionResult): IdentityLabel[] => detection.frames.flatMap((frame, pos) =>
  frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })));
function analyse(detection: VideoDetectionResult, people: number, sampleFps?: number) {
  return buildAnchoredAnalysisRun({
    ...(sampleFps !== undefined ? { sampleFps } : {}),
    detection, inputUri: "file:///a.mov", expectedPeople: people, labels: everyone(detection), anchorTimes: [0], usableClicks: [people],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: Array.from({ length: people }, (_, n) => ({ x: (n + 1) / (people + 1), y: 0.5 })), calibration: null,
  });
}
const XS = [400, 700, 1000, 1300, 1600];
const spans = (run: ReturnType<typeof analyse>) => run.segments.map((segment) => [segment.startTime, segment.endTime]);

test("the analysis samples every 0.1 s by default", () => {
  assert.equal(ANALYSIS_SAMPLE_FPS, 10);
  const run = analyse(scene(4, 5, () => XS.map((x) => [x, 860])), 5);
  assert.equal(run.sampleFps, 10);
  assert.equal(run.frames.length, 40);
});

test("a formation held for under two seconds between two moves is found at 10 fps but missed at 1 fps", () => {
  // 0–3 秒一排；3–4.8 秒走位；4.8–6.4 秒站定（1.6 秒）；6.4–7.6 秒再走；7.6–11 秒站定。
  // 每秒 1 帧时这段站定只抽到 5、6 秒两帧，跨度 1 秒，不够「至少站定 1.5 秒」。
  const a = XS.map((x) => [x, 860] as [number, number]);
  const b = XS.map((x, i) => [x + (i % 2 ? -300 : 300), 860] as [number, number]);
  const c = XS.map((x, i) => [x + (i % 2 ? 300 : -300), i % 2 ? 820 : 880] as [number, number]);
  const detection = scene(11, 5, (t) => t < 3 ? a
    : t < 4.8 ? a.map((p, i) => [lerp(p[0], b[i][0], (t - 3) / 1.8), 860])
    : t < 6.4 ? b
    : t < 7.6 ? b.map((p, i) => [lerp(p[0], c[i][0], (t - 6.4) / 1.2), lerp(860, c[i][1], (t - 6.4) / 1.2)]) : c);
  const slow = analyse(detection, 5, 1);
  const fast = analyse(detection, 5);
  assert.equal(slow.formations.length, 2, `1 fps: ${JSON.stringify(spans(slow))}`);
  assert.equal(fast.formations.length, 3, `10 fps: ${JSON.stringify(spans(fast))}`);
  const middle = fast.segments[1];
  assert.ok(middle.startTime >= 4.4 && middle.endTime <= 6.9, `middle formation ${middle.startTime}–${middle.endTime}`);
  assert.equal(fast.formationTransitions.length, 2);
});

test("one dancer walking to a new spot while the other seven stand still is a new formation", () => {
  // 8 人；0–4 秒站定；4–5 秒只有 8 号向右走 1.6 个身高（640 像素）；5–9 秒站定。
  // 只看平均位移是 1.6 / 8 = 0.2，低于平均门槛 0.22，会被当成同一个队形。
  const xs = [200, 400, 600, 800, 1000, 1200, 1400, 600];
  const detection = scene(9, 8, (t) => xs.map((x, i) => [i === 7 ? lerp(x, x + 640, t - 4) : x, i === 7 ? 700 : 900] as [number, number]));
  const run = analyse(detection, 8);
  assert.equal(run.formations.length, 2, JSON.stringify(spans(run)));
  const moved = (index: number) => run.formations[index].dancers.find((dancer) => dancer.id === 8)!;
  assert.ok(moved(1).x > moved(0).x, "dancer 8 is on the right in the second formation");
});

test("detection jitter on a single frame does not split a standing formation", () => {
  // 站着不动，但每隔 1.3 秒有一帧 3 号的框底跳了 30 像素（检测抖动）。
  const detection = scene(8, 5, (t) => XS.map((x, i) => [x, i === 2 && Math.round(t * 10) % 13 === 0 && t > 0 ? 890 : 860] as [number, number]));
  const run = analyse(detection, 5);
  assert.deepEqual(spans(run), [[0, 7.9]]);
});

test("one dancer stepping a little inside a held formation does not split it", () => {
  // 3 号左右挪了 0.3 个身高（120 像素）：没离开自己的位置。
  const detection = scene(8, 5, (t) => XS.map((x, i) => [i === 2 ? lerp(x, x + 120, (t - 3) / 0.5) : x, 860] as [number, number]));
  assert.equal(analyse(detection, 5).formations.length, 1);
});

test("frame motion merges holds split by a short wobble using seconds, not frames", () => {
  // 0–5 秒站定，5–5.8 秒所有人前后晃（不到 2 秒），5.8–10 秒回到原位：仍是一个站定段。
  const detection = scene(10, 5, (t) => XS.map((x) => [x, t >= 5 && t < 5.8 ? 860 + (Math.round(t * 10) % 2 ? 60 : -60) : 860] as [number, number]));
  const run = analyse(detection, 5);
  assert.equal(run.formations.length, 1, JSON.stringify(spans(run)));
  const motion = frameMotionOf(run.frames, 5);
  assert.equal(motion.get(0)?.hold, motion.get(9.9)?.hold);
});

test("a dancer crouching and shifting a little in place does not split the formation", () => {
  // 3 号在 3–5 秒蹲下（框高 400→200），脚向右挪 180 像素，再站起回原位。
  // 若按当帧框高归一化，180/200 = 0.9 个身高，会被当成走位；按这几秒的站立身高算是 0.45。
  const frames = scene(9, 5, (t) => XS.map((x, i) => [i === 2 && t >= 3 && t < 5 ? x + 180 : x, 860] as [number, number]));
  for (const frame of frames.frames) {
    if (frame.timestamp >= 3 && frame.timestamp < 5) frame.detections[2].bbox.y1 = frame.detections[2].bbox.y2 - 200;
  }
  const run = analyse(frames, 5);
  assert.equal(run.formations.length, 1, JSON.stringify(spans(run)));
});

test("a static box glued to the frame edge for most of the video is treated as scenery, not a dancer", () => {
  const detection = scene(20, 3, () => [[700, 860], [1000, 860], [1300, 860]]);
  for (const frame of detection.frames) {
    frame.detections.push({ bbox: { x1: 0, y1: 300, x2: 40 + (Math.round(frame.timestamp * 10) % 3) * 4, y2: 900 }, score: 0.4,
      footPoint: { x: 20, y: 888 }, hist: null, valid: null });
  }
  const ghost = staticEdgeGhosts(detection);
  assert.equal(ghost(detection.frames[50].detections[3].bbox), true);
  assert.equal(ghost(detection.frames[50].detections[0].bbox), false);
  // 只出现 2 秒、贴边的人（从侧面入场）不算布景。
  const brief = scene(20, 1, () => [[700, 860]]);
  for (const frame of brief.frames.slice(0, 20)) {
    frame.detections.push({ bbox: { x1: 0, y1: 460, x2: 120, y2: 860 }, score: 0.9, footPoint: { x: 60, y: 848 }, hist: null, valid: null });
  }
  assert.equal(staticEdgeGhosts(brief)(brief.frames[5].detections[1].bbox), false);
  // 真人在边上站了 8 秒（半个身子出画，检测分高）也不算布景。
  const edgeDancer = scene(16, 2, (t) => [[700, 860], [t < 8 ? 1300 : 1900, 860]]);
  assert.equal(staticEdgeGhosts(edgeDancer)(edgeDancer.frames[120].detections[1].bbox), false);
});

/** 4 个人 0–8 秒排成一路纵队（脚底 900/860/820/780，1 号最前），镜头只看得见 1 号；3 号在 3.0–3.5 秒探身露脸；
 *  8–10 秒向两侧散开成斜排，10–14 秒站定。farAway: 4 号散开时一出现就在远处（看不出她在纵队里排第几）。 */
function hiddenColumn(farAway = false): { detection: VideoDetectionResult; labels: IdentityLabel[] } {
  const depth = [900, 860, 820, 780];
  const spread = [-450, -150, 150, 450];
  const frames = [];
  const labels: IdentityLabel[] = [];
  for (let step = 0; step < 140; step += 1) {
    const t = step / 10;
    const people: Array<[number, number, number]> = [];
    if (t < 8) {
      people.push([1, 1000, depth[0]]);
      if (t >= 3 && t <= 3.5) people.push([3, 1060, depth[2]]);
    } else {
      for (let i = 0; i < 4; i += 1) {
        const x = farAway && i === 3 ? 1450 : lerp(1000, 1000 + spread[i], (t - 8) / 2);
        people.push([i + 1, x, depth[i]]);
      }
    }
    frames.push({ timestamp: t, detections: people.map(([, x, bottom]) => ({
      bbox: { x1: x - 60, y1: bottom - 400, x2: x + 60, y2: bottom }, score: 0.9,
      footPoint: { x, y: bottom - 12 }, hist: null, valid: null,
    })) });
    people.forEach(([dancer], det) => labels.push({ pos: step, det, dancer, source: "appearance" }));
  }
  return { detection: { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: 14, imageSize: { width: 1920, height: 1080 }, frames }, labels };
}
const runColumn = ({ detection, labels }: ReturnType<typeof hiddenColumn>) => buildAnchoredAnalysisRun({
  detection, inputUri: "file:///a.mov", expectedPeople: 4, labels, anchorTimes: [12], usableClicks: [4],
  consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
  targetPoints: [1, 2, 3, 4].map((n) => ({ x: n / 5, y: 0.5 })), calibration: null,
});

test("hidden dancers in a column are placed from where they show up as the column opens, and a peek joins the column", () => {
  const run = runColumn(hiddenColumn());
  const columns = run.formations.filter((formation) => formation.shape === "column");
  assert.equal(columns.length, 1, `one column, the 3.0–3.5 s peek does not cut it: ${JSON.stringify(spans(run))}`);
  const column = columns[0];
  const y = (id: number) => column.dancers.find((dancer) => dancer.id === id)!.y;
  assert.ok(y(1) > y(2) && y(2) > y(3) && y(3) > y(4), `front to back 1,2,3,4: ${column.dancers.map((d) => `${d.id}:${d.y}`).join(" ")}`);
  // 派活单 D1（2026-12-14）：2、4 号纵队期间没露面，位置是从散开时露面推出来的，一列标待确认（原来推得出来就不标）。
  assert.equal(column.needsReview, true, "2 and 4 are placed from where they showed up, so the user confirms the column");
});

test("a hidden dancer who never shows up near the column is put at the back and the column is flagged to confirm", () => {
  const run = runColumn(hiddenColumn(true));
  const column = run.formations.find((formation) => formation.shape === "column")!;
  assert.ok(column, JSON.stringify(spans(run)));
  const back = [...column.dancers].sort((a, b) => a.y - b.y)[0];
  assert.equal(back.id, 4);
  assert.equal(column.needsReview, true);
});

test("a line slowly backing away keeps only where it started and where it ended", () => {
  // 0–3 秒一排站定；3–12 秒整排边跳边往后退（每 3 秒退 40 像素，退的那 0.3 秒之外站着），12–15 秒站定。
  // 中间会切出几段一模一样的「一排」；只留起点（0 秒起）和终点（到 15 秒）。
  const back = (t: number) => t < 3 ? 0 : t >= 12 ? 120 : 40 * Math.floor((t - 3) / 3) + 40 * Math.min(1, ((t - 3) % 3) / 0.3);
  const run = analyse(scene(15, 5, (t) => XS.map((x) => [x, 900 - back(t)] as [number, number])), 5);
  const kept = spans(run);
  assert.equal(kept.length, 2, JSON.stringify(kept));
  assert.ok(kept[0][0] === 0 && kept[1][1] >= 14.8, JSON.stringify(kept));
});

test("hold, walk, hold, walk, hold in the same shape keeps all three formations", () => {
  // 每次走位 1 秒、站定 3 秒，三段都是一排，只是位置不同：不是「慢慢挪」，中间那段要留着。
  const shift = (t: number) => t < 3 ? 0 : t < 4 ? 300 * (t - 3) : t < 7 ? 300 : t < 8 ? 300 + 300 * (t - 7) : 600;
  const run = analyse(scene(11, 5, (t) => XS.map((x) => [x * 0.6 + shift(t), 880] as [number, number])), 5);
  assert.equal(run.formations.length, 3, JSON.stringify(spans(run)));
});

test("twelve dancers run through the same formation pipeline now that the cap is 15", () => {
  // 0–3 秒一排 12 人；3–4.5 秒走位；4.5–8 秒前后两排各 6 人。
  const line = Array.from({ length: 12 }, (_, i) => [160 + i * 140, 860] as [number, number]);
  const rows = Array.from({ length: 12 }, (_, i) => (i < 6 ? [300 + i * 260, 700] : [430 + (i - 6) * 260, 900]) as [number, number]);
  const detection = scene(8, 12, (t) => t < 3 ? line
    : t < 4.5 ? line.map((p, i) => [lerp(p[0], rows[i][0], (t - 3) / 1.5), lerp(p[1], rows[i][1], (t - 3) / 1.5)] as [number, number])
    : rows);
  const run = analyse(detection, 12);
  assert.equal(run.formations.length, 2, JSON.stringify(spans(run)));
  assert.ok(run.formations.every((formation) => formation.dancers.length === 12));
  assert.equal(run.formationTransitions.length, 1);
});
