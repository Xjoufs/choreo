/**
 * 派活单 A 单元测试：
 * - A1：排法站定通道判换位用两人平均身高去除 x 差（pairSwappedLeftRight；不同身高交叉不再漏判、假换位不再误判）；
 * - A2 + A3：相邻（≤ 0.3s）且左右不变、相对深度差在噪声及上限内的段合并；真前后变化（含 studio-10 50–60s V→1-2-2）不误并；
 * - A4：合并选代表段先比框高变化率 ≤ 0.2，再比标准形状，最后比 core / loose；
 * - D2：2-1-2 改为 outer / inner 两种前后错开，梯形收紧至 ±0.5，旧 id rows-2-1-2 兼容，增减人重排不崩；
 * - 0：改前改后快照对比工具（replayDance 与 app_replay 双格式）。
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { buildAutoFormationAnalysisRun } from "../src/cv/autoFormationAnalysis";
import { rearrangeOptions, refitAfterAdd, refitAfterRemove } from "../src/cv/formationRefit";
import { regularizeFormation } from "../src/cv/formationShape";
import {
  generateTemplate,
  matchTemplate,
  templateInfo,
  templateLibrary,
} from "../src/cv/formationTemplates";
import { frameMotionOf, pairSwappedLeftRight, swayLateralX, SWAY_FEET_LEVEL_RATIO, type FrameMotion } from "../src/cv/holdSegmentation";
import { mergeSimilarNeighbours, neighbourMergeLocks } from "../src/cv/neighbourMerge";
import type { FormationDancer } from "../src/types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
} from "../src/types/nativePose";
import {
  compareSnapshots,
  formatSnapshotDiffMarkdown,
  normalizeSnapshot,
} from "../tools/replay/compareSnapshots";
import { replayDanceFile } from "../tools/replay/replayDance";
import { skipMissing } from "./fixtures/realFixtures";

interface SynthPerson {
  id: number;
  x: number;
  y: number;
  h: number;
}

function makePoseFrame(
  timestamp: number,
  people: SynthPerson[],
  imageSize: { width: number; height: number } = { width: 1280, height: 720 },
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize,
    needsReview: false,
    persons: people.map((p) => ({
      trackId: `dancer-${p.id}`,
      targetDancerId: p.id,
      trackingState: "tracked",
      confidence: 0.98,
      identityConfidence: 1,
      bbox: { x1: p.x - p.h * 0.22, y1: p.y - p.h, x2: p.x + p.h * 0.22, y2: p.y },
      footPoint: { x: p.x, y: p.y },
      keypoints: [],
      needsReview: false,
    })),
  };
}

function makeDancers(coords: Array<{ id: number; x: number; y: number }>): FormationDancer[] {
  return coords.map((c) => ({
    id: c.id,
    name: String(c.id),
    x: c.x,
    y: c.y,
    trackingState: "tracked",
  }));
}

function makeTwoSegRun(input: {
  frames: NativePoseFrameDetection[];
  a: { start: number; end: number; rep: number; dancers: FormationDancer[]; holdSource?: "core" | "loose"; needsReview?: boolean };
  b: { start: number; end: number; rep: number; dancers: FormationDancer[]; holdSource?: "core" | "loose"; needsReview?: boolean };
}): { run: AutoFormationAnalysisRun; segA: AutoFormationSegment; segB: AutoFormationSegment } {
  const mkSeg = (
    idx: number,
    spec: { start: number; end: number; rep: number; dancers: FormationDancer[]; holdSource?: "core" | "loose"; needsReview?: boolean },
  ): AutoFormationSegment => ({
    segmentId: `auto-segment-${idx}`,
    linkedFormationId: `auto-form-${idx}`,
    startTime: spec.start,
    endTime: spec.end,
    representativeTime: spec.rep,
    holdSource: spec.holdSource ?? "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: spec.needsReview ?? false,
    expectedPeople: spec.dancers.length,
    detectedPeople: spec.dancers.length,
    sourceFrameTimestamps: input.frames
      .filter((f) => f.timestamp >= spec.start - 1e-6 && f.timestamp <= spec.end + 1e-6)
      .map((f) => f.timestamp),
    positionFrameTimestamps: input.frames
      .filter((f) => Math.abs(f.timestamp - spec.rep) <= 0.5 + 1e-6)
      .map((f) => f.timestamp),
    dancers: spec.dancers,
  });
  const segA = mkSeg(1, input.a);
  const segB = mkSeg(2, input.b);
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "test",
    sampleFps: 10,
    expectedPeople: segA.dancers.length,
    processedAt: "2026-12-14T00:00:00.000Z",
    applicationStatus: "preview",
    frames: input.frames,
    segments: [segA, segB],
    formations: [segA, segB].map((s, idx) => ({
      formationId: s.linkedFormationId,
      name: `队形 ${idx + 1}`,
      videoTime: s.representativeTime,
      dancers: s.dancers,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: s.needsReview,
    })),
    formationTransitions: [],
  };
  return { run, segA, segB };
}

// ── A1：换左右判定的尺度（两人平均身高去除 x 差）──
// 下面三条在改前公式（x_i / h_i − x_j / h_j）下都会失败（2026-12-14 把 compare 的两行换回旧公式实测过）。

test("A1: pairSwappedLeftRight 用两人平均身高去除 x 差（未命名编舞(5) 6.8 秒真交叉判得出、179.6 秒假换位不再判）", () => {
  // 6.8 秒 1、2 号（参考身高 190 / 233 像素）真交叉：统一尺度 −0.28 → +0.47。各除各的：620/190 − 679/233 = +0.35，
  // 700/190 − 601/233 = +1.11，符号没变，算漏了。
  assert.equal(
    pairSwappedLeftRight({ x: 620, h: 190 }, { x: 679.2, h: 233 }, { x: 700, h: 190 }, { x: 600.6, h: 233 }),
    true,
  );
  // 179.6–180.1 秒 1、4 号（242 / 301 像素）一直是 1 在左：统一尺度 −0.80 → −0.26，没换。各除各的是 −0.33 → +0.23，判成换位。
  assert.equal(
    pairSwappedLeftRight({ x: 482.6, h: 242 }, { x: 699.6, h: 301 }, { x: 573.6, h: 242 }, { x: 644.2, h: 301 }),
    false,
  );
  // 门槛 ORDER_MARGIN（0.15 人高）不变：一边不到门槛不算换。
  assert.equal(pairSwappedLeftRight({ x: 100, h: 200 }, { x: 125, h: 200 }, { x: 200, h: 200 }, { x: 100, h: 200 }), false);
  assert.equal(pairSwappedLeftRight({ x: 100, h: 200 }, { x: 131, h: 200 }, { x: 200, h: 200 }, { x: 100, h: 200 }), true);
  // 审查第 1 轮建议 5：身高和 ≤ 0（缺身高、坏数据）时不算换（原来除出 ±Infinity，两边符号相反就误判）。
  assert.equal(pairSwappedLeftRight({ x: 100, h: 0 }, { x: 131, h: 0 }, { x: 200, h: 200 }, { x: 100, h: 200 }), false);
  assert.equal(pairSwappedLeftRight({ x: 100, h: 200 }, { x: 131, h: 200 }, { x: 200, h: -5 }, { x: 100, h: 0 }), false);
});

test("A1: 身高不同的两人在整组摆动中交叉又换回，交叉那段不再被补成排法站定（卡 2 的机理）", () => {
  // 1 号（190 像素）、2 号（233 像素）3.0–3.6 秒交叉，5.4–6.0 秒换回；全组一直小幅左右摆。
  // 改前：交叉在各除各的尺度下算漏，0.2–8.8 秒整段连成一个排法站定段；改后：交叉前后被切开，3.3–5.7 秒没有排法站定帧。
  const ramp = (t: number, a: number, b: number) => Math.min(1, Math.max(0, (t - a) / (b - a)));
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 90; k += 1) {
    const t = k / 10;
    const s = 40 * Math.sin((2 * Math.PI * t) / 1.2);
    const f = ramp(t, 3.0, 3.6) - ramp(t, 5.4, 6.0);
    frames.push(
      makePoseFrame(t, [
        { id: 1, x: 620 + 120 * f + s, y: 520, h: 190 },
        { id: 2, x: 680 - 120 * f + s, y: 540, h: 233 },
        { id: 3, x: 470 + s, y: 530, h: 210 },
        { id: 4, x: 830 + s, y: 530, h: 215 },
        { id: 5, x: 980 + s, y: 525, h: 205 },
      ]),
    );
  }
  const motion = frameMotionOf(frames, 5);
  const swayIn = (t0: number, t1: number) =>
    frames.filter((f) => f.timestamp >= t0 - 1e-6 && f.timestamp <= t1 + 1e-6 && motion.get(f.timestamp)?.sway === true);
  assert.equal(swayIn(3.3, 5.7).length, 0, "交叉期间不应有排法站定帧");
  // 交叉前后两边各自仍是排法站定，而且不是同一段。
  const before = swayIn(0.5, 2.5);
  const after = swayIn(6.5, 8.5);
  assert.ok(before.length >= 15 && after.length >= 15, `交叉前后应各有排法站定帧，实际 ${before.length} / ${after.length}`);
  assert.notEqual(motion.get(before[0].timestamp)?.hold, motion.get(after[0].timestamp)?.hold);
});

test("A1: 参考身高悬殊（150 / 350 像素）但始终没换位的两人，整组左右摆时不再被判假换位", () => {
  // 1 号在 400、4 号在 933（各除各的正好相等），整组 ±100 像素、2 秒一周来回摆。
  // 改前：各除各的把整组平移算成两人左右反过来，一帧排法站定都没有；改后：几乎整段都是排法站定。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 80; k += 1) {
    const t = k / 10;
    const s = 100 * Math.sin((2 * Math.PI * t) / 2);
    frames.push(
      makePoseFrame(
        t,
        [
          { id: 1, x: 400 + s, y: 600, h: 150 },
          { id: 4, x: 933 + s, y: 640, h: 350 },
          { id: 2, x: 1300 + s, y: 650, h: 260 },
          { id: 3, x: 1550 + s, y: 650, h: 260 },
          { id: 5, x: 1750 + s, y: 640, h: 260 },
        ],
        { width: 1920, height: 1080 },
      ),
    );
  }
  const motion = frameMotionOf(frames, 5);
  const swayFrames = frames.filter((f) => motion.get(f.timestamp)?.sway === true);
  assert.ok(swayFrames.length >= 60, `没换位的整组摆动应是排法站定，实际 sway 帧数=${swayFrames.length}`);
});

// ── A2 + A3：相邻同站位段合并（会并 + 不会并 + studio-10 守门）──

test("A2/A3 会并：间隔 0.1s、左右顺序一路不变、一侧因噪声被压成一排但每人深度差在噪声与上限内 → 不受 rows/stage 锁阻挡合并", () => {
  // 段 1（0.0–2.5s，core，前 3 后 2）：前排 1,3,5 (y=516)，后排 2,4 (y=504)，排距 12px = 0.048 人高 > 0.035，分排 [3,2]。
  // 段 2（2.6–5.1s，loose，原地大动作）：相同站位但 y 有 ±12px 抖动，误差门槛放大后把 0.048 排距压成一排 [5]；
  // 并且给舞台坐标加 11 格单人横向残差触发 stage 锁（整体平移 0）。两段间隔 0.1s ≤ 0.3s，应直接合并。
  const xs = [350, 500, 650, 800, 950];
  const baseYs = [662, 650, 662, 650, 662];
  const seg2Cycle = [-12, -6, 6, 12];
  const seg1Cycle = [-1, -0.5, 0.5, 1];
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 51; k += 1) {
    const t = Math.round(k) / 10;
    const inSeg2 = t >= 2.6 - 1e-6;
    const jitter = inSeg2 ? seg2Cycle[k % 4] : seg1Cycle[k % 4];
    frames.push(
      makePoseFrame(
        t,
        xs.map((x, idx) => {
          const y = baseYs[idx] + jitter;
          return { id: idx + 1, x, y, h: 250 };
        }),
      ),
    );
  }
  const stageA = makeDancers([
    { id: 1, x: 26, y: 51 },
    { id: 2, x: 38, y: 49 },
    { id: 3, x: 50, y: 51 },
    { id: 4, x: 62, y: 49 },
    { id: 5, x: 74, y: 51 },
  ]);
  // 段 2 舞台 1 号 x 偏移 11 格（触发 stage 锁残差 > 10，整体平移 = 0）。
  const stageB = stageA.map((d) => (d.id === 1 ? { ...d, x: 15 } : { ...d }));
  const { run, segA, segB } = makeTwoSegRun({
    frames,
    a: { start: 0, end: 2.5, rep: 1.2, dancers: stageA, holdSource: "core" },
    b: { start: 2.6, end: 5.1, rep: 3.8, dancers: stageB, holdSource: "loose" },
  });
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("rows") && locks.includes("stage"), `预期同时触发 rows 与 stage 锁，实际 ${JSON.stringify(locks)}`);
  const motion = new Map<number, FrameMotion>(
    frames.map((f) => [f.timestamp, { hold: f.timestamp <= 2.5 ? 0 : 1, calmness: 0.1, heightChangeRate: 0.05 }]),
  );
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 1, "相邻 0.1s、同排法、深度差在噪声内的两段应合并");
  assert.equal(merged.segments[0].startTime, 0);
  assert.equal(merged.segments[0].endTime, 5.1);
});

test("A2/A3 不会并：间隔 0.1s、左右不变且噪声明显，但 5 号真实后撤 0.056 人高（类 studio-10 50–60s 倒 V→1-2-2）→ 不误并", () => {
  // 复刻 studio-10 50.4–52.5s vs 52.6–55.3s：间隔 0.1s、左右不变、段 1 噪声大（压成一排 [5]），
  // 但 5 号相对深度真实变化 0.056 人高（14px / 250px > 0.045 上限），段 2 分出多排，不能被合并。
  const xs = [350, 500, 650, 800, 950];
  const ySeg1 = [668, 656, 646, 656, 646];
  const ySeg2 = [668, 656, 646, 656, 632]; // 5 号后退 14 px = 0.056 人高
  const seg1Cycle = [-12, -6, 6, 12];
  const seg2Cycle = [-1, -0.5, 0.5, 1];
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 51; k += 1) {
    const t = Math.round(k) / 10;
    const inSeg2 = t >= 2.6 - 1e-6;
    const noise = inSeg2 ? seg2Cycle[k % 4] : seg1Cycle[k % 4];
    const ys = inSeg2 ? ySeg2 : ySeg1;
    frames.push(
      makePoseFrame(
        t,
        xs.map((x, idx) => ({ id: idx + 1, x, y: ys[idx] + noise, h: 250 })),
      ),
    );
  }
  const stageA = makeDancers([
    { id: 1, x: 26, y: 51 },
    { id: 2, x: 38, y: 50 },
    { id: 3, x: 50, y: 49 },
    { id: 4, x: 62, y: 50 },
    { id: 5, x: 74, y: 49 },
  ]);
  const stageB = stageA.map((d) => (d.id === 5 ? { ...d, y: 44 } : { ...d }));
  const { run, segA, segB } = makeTwoSegRun({
    frames,
    a: { start: 0, end: 2.5, rep: 1.2, dancers: stageA, holdSource: "loose" },
    b: { start: 2.6, end: 5.1, rep: 3.8, dancers: stageB, holdSource: "core" },
  });
  assert.ok(neighbourMergeLocks(segA, segB, frames).includes("rows"));
  const motion = new Map<number, FrameMotion>(
    frames.map((f) => [f.timestamp, { hold: f.timestamp <= 2.5 ? 0 : 1, calmness: 0.1, heightChangeRate: 0.05 }]),
  );
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 2, "有人真实换前后排（深度差 0.056 > 上限）时不得误并");
});

test("A2/A3 回归守门：studio-10 第 50–60 秒（50.4–52.5 倒 V 与 52.6–55.3 1-2-2）不被误并", (t) => {
  const dancePath = path.resolve(process.cwd(), ".workflow/itzy-review/.tmp-step3-rework/dev-dance/studio-10.dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "本机调试文件，没有对应片段");
    return;
  }
  const report = replayDanceFile(dancePath);
  const in50to56 = report.segments.filter((s) => s.startTime >= 49.5 && s.endTime <= 56.5);
  assert.ok(in50to56.length >= 2, `studio-10 50–56s 应保持两段，实际 ${JSON.stringify(in50to56.map((s) => [s.startTime, s.endTime, s.templateId]))}`);
  assert.ok(
    !in50to56.some((s) => s.startTime <= 51 && s.endTime >= 54),
    "50.4–52.5 倒 V 与 52.6–55.3 1-2-2 不得合并成一整段",
  );
});

test("A1–A4 真实数据回归：未命名编舞(5)（ITZY 新模型）卡 2 消失、9+10 合并、15 并进 16、主人认可的 11 张不变", (t) => {
  // 手机导出文件不在仓库里（约 30 MB）：缺省读「下载」目录，也可用环境变量 ITZY5_DANCE 指定；找不到就跳过。
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    // 审查第 2 轮 C4：9+10、15+16、卡 19 也有片段了。收尾 F5：认可卡 1、卡 8 在片段上起止、代表时刻、模板、名字都断言了。
    skipMissing(t, dancePath, "卡 2、9+10、15+16、卡 19（起止、模板、名字）由片段测试（realDataFixtures.test.ts）守着；" +
      "认可的 11 张里卡 1（2.6–6.4）、卡 8（85.1–89.5）的起止、代表时刻、名字也由片段守着，其余 9 张只有整曲文件才守");
    return;
  }
  const report = replayDanceFile(dancePath);
  const segs = report.segments;
  const shapeName = (name: string | undefined) => (name ?? "").replace(/^队形\s*\d+\s*·\s*/, "");
  // 卡 2（6.8–9.0，过渡被补成的排法站定段）没了。
  assert.ok(!segs.some((s) => s.startTime < 9.0 && s.endTime > 6.8), "6.8–9.0 秒不应再有队形");
  // 卡 9（92.3–93.8）和卡 10（93.9–99.1）合成一段。
  assert.ok(segs.some((s) => Math.abs(s.startTime - 92.3) <= 0.3 && Math.abs(s.endTime - 99.0) <= 0.3), "92.3–99.0 应是一段");
  // 卡 15 并进 16：从 146.6 秒左右开始，代表时刻不在 151.6–153.8 的原地大动作里。
  const merged16 = segs.find((s) => Math.abs(s.startTime - 146.6) <= 0.3 && Math.abs(s.endTime - 156.6) <= 0.3);
  assert.ok(merged16, "146.6–156.6 应是一段");
  assert.ok(merged16!.representativeTime < 151.6 || merged16!.representativeTime > 153.8, `代表时刻 ${merged16!.representativeTime}`);
  // 返工 1（Fable 看图 p2-19）：179.1–186.1 这一段是错开的 2-1-2（前宽后窄）。代表帧不再挑 181.8 秒的宽弓步。
  const card19 = segs.find((s) => Math.abs(s.startTime - 179.1) <= 0.3 && Math.abs(s.endTime - 186.1) <= 0.3);
  assert.ok(card19, "179.1–186.1 应是一段");
  assert.equal(card19!.templateId, "rows-2-1-2-outer", `代表 ${card19!.representativeTime} 模板 ${card19!.templateId}`);
  // 审查第 2 轮 C1：名字按主人原话「19 号叫"2-1-2（前后错开）"」。
  assert.equal(shapeName(card19!.name), "2-1-2（前后错开）");
  // 主人认可的卡（改前编号 1、4、6、7、8、11–14、17、18）：起止 ±0.3 秒、代表时刻、名字都不变。
  // 例外：卡 8 返工 1 后起点 88.0 → 85.1（排法站定通道不再被脚点在两只脚之间来回跳骗过，85.1–87.9 收成站定、并进卡 8）。
  // 同一段视频另两份（未命名编舞(4) 85.1–90.5、电脑端 ITZY 85.0–90.6）都从 85 秒起，待看图确认是变好。
  // 115.0–117.1 那张认可的是形状（尖朝后台）；两种 V 的叫法 2026-12-25 对调，名字从「V 字形」变成「倒 V 字形」。
  const approved: Array<[number, number, number, string]> = [
    [2.6, 6.4, 3.9, "前 2 后 3"], [19.4, 24.8, 20.0, "前 2 后 3"], [54.3, 58.4, 56.8, "前 3 后 2"], [60.2, 63.8, 63.4, "前 3 后 2"],
    [85.1, 89.5, 89.5, "前 2 后 3"], [115.0, 117.1, 115.6, "倒 V 字形"], [119.3, 123.7, 122.9, "前 3 后 2"], [127.2, 128.7, 128.2, "前 3 后 2"],
    [130.4, 135.1, 131.2, "前 3 后 2"], [159.9, 161.8, 160.2, "一排"], [165.7, 177.9, 167.3, "前 2 后 3"],
  ];
  for (const [start, end, rep, name] of approved) {
    const hit = segs.find((s) => Math.abs(s.startTime - start) <= 0.3 && Math.abs(s.endTime - end) <= 0.3);
    assert.ok(hit, `认可的 ${start}–${end} 段不见了`);
    assert.ok(Math.abs(hit!.representativeTime - rep) < 0.05, `${start}–${end} 代表时刻 ${hit!.representativeTime} ≠ ${rep}`);
    assert.equal(shapeName(hit!.name), name, `${start}–${end} 名字变了`);
  }
});

// ── A4：合并选代表段优先级（框高变化率 ≤ 0.2 → 标准形状 → core / loose）──

test("A4: 合并时先比代表帧框高变化率 ≤ 0.2，再比能否认出标准形状，最后才比 core / loose", () => {
  const H = 250;
  const xs = [350, 500, 650, 800, 950];
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 55; k += 1) {
    const t = Math.round(k) / 10;
    frames.push(makePoseFrame(t, xs.map((x, idx) => ({ id: idx + 1, x, y: 520, h: H }))));
  }
  const stage = makeDancers([
    { id: 1, x: 20, y: 50 },
    { id: 2, x: 35, y: 50 },
    { id: 3, x: 50, y: 50 },
    { id: 4, x: 65, y: 50 },
    { id: 5, x: 80, y: 50 },
  ]);

  // 1) core 段代表帧框高变化率 0.52 > 0.20（大动作），loose 段 0.07 ≤ 0.20 → 即使都是 free，也选稳的 loose 段。
  {
    const { run } = makeTwoSegRun({
      frames,
      a: { start: 0, end: 2.5, rep: 1.2, dancers: stage, holdSource: "core" },
      b: { start: 2.8, end: 5.5, rep: 4.2, dancers: stage, holdSource: "loose" },
    });
    const motion = new Map<number, FrameMotion>(
      frames.map((f) => [
        f.timestamp,
        {
          hold: f.timestamp <= 2.5 ? 0 : 1,
          calmness: f.timestamp <= 2.5 ? 0.1 : 0.2,
          heightChangeRate: f.timestamp <= 2.5 ? 0.52 : 0.07,
        },
      ]),
    );
    const merged = mergeSimilarNeighbours(run, frames, {
      motion,
      shapeOf: () => "free",
    });
    assert.equal(merged.segments.length, 1);
    assert.equal(merged.segments[0].representativeTime, 4.2, "稳定代表帧（hRate ≤ 0.2）应胜过不稳的 core 段");
  }

  // 2) 两段代表帧都稳（hRate ≤ 0.2），core 段认不出形状（free）、loose 段能认出标准形状（rows-3-2）→ 选能认出标准形状的 loose 段。
  {
    const { run } = makeTwoSegRun({
      frames,
      a: { start: 0, end: 2.5, rep: 1.2, dancers: stage, holdSource: "core" },
      b: { start: 2.8, end: 5.5, rep: 4.2, dancers: stage, holdSource: "loose" },
    });
    const motion = new Map<number, FrameMotion>(
      frames.map((f) => [f.timestamp, { hold: f.timestamp <= 2.5 ? 0 : 1, calmness: 0.1, heightChangeRate: 0.05 }]),
    );
    const merged = mergeSimilarNeighbours(run, frames, {
      motion,
      shapeOf: (seg) => (seg.linkedFormationId === "auto-form-1" ? "free" : "rows-3-2"),
    });
    assert.equal(merged.segments.length, 1);
    assert.equal(merged.segments[0].representativeTime, 4.2, "同样稳定时，认得出标准形状的段应胜过 free 的 core 段");
  }

  // 3) 两段都稳且都能认出标准形状 → 最后仍由 core 胜过 loose。
  {
    const { run } = makeTwoSegRun({
      frames,
      a: { start: 0, end: 2.5, rep: 1.2, dancers: stage, holdSource: "core" },
      b: { start: 2.8, end: 5.5, rep: 4.2, dancers: stage, holdSource: "loose" },
    });
    const motion = new Map<number, FrameMotion>(
      frames.map((f) => [f.timestamp, { hold: f.timestamp <= 2.5 ? 0 : 1, calmness: 0.1, heightChangeRate: 0.05 }]),
    );
    const merged = mergeSimilarNeighbours(run, frames, {
      motion,
      shapeOf: () => "rows-3-2",
    });
    assert.equal(merged.segments.length, 1);
    assert.equal(merged.segments[0].representativeTime, 1.2, "稳定性与形状都打平时，core 应胜过 loose");
  }
});

// ── D2：2-1-2 前后错开（outer / inner）、梯形 ±0.5、旧 id 兼容、增减人重排 ──

test("D2: 2-1-2 模板坐标、名字、模板库替换、梯形 ±0.5 与旧 id rows-2-1-2 兼容", () => {
  const lib5 = templateLibrary(5);
  assert.ok(!lib5.includes("rows-2-1-2"), "模板库不再包含对齐版 rows-2-1-2");
  assert.ok(lib5.includes("rows-2-1-2-outer"), "模板库包含 rows-2-1-2-outer");
  assert.ok(lib5.includes("rows-2-1-2-inner"), "模板库包含 rows-2-1-2-inner");

  const sortPts = (pts: Array<{ x: number; y: number }>) =>
    [...pts].sort((a, b) => b.y - a.y || a.x - b.x).map((p) => [p.x, p.y]);

  const expectedOuter = [[26, 68], [74, 68], [50, 50], [38, 32], [62, 32]];
  const expectedInner = [[38, 68], [62, 68], [50, 50], [26, 32], [74, 32]];
  assert.deepEqual(sortPts(generateTemplate("rows-2-1-2-outer", 5)!), expectedOuter);
  assert.deepEqual(sortPts(generateTemplate("rows-2-1-2-inner", 5)!), expectedInner);
  // 旧数据里的 rows-2-1-2 照常解析、显示，按 outer 画。
  assert.deepEqual(sortPts(generateTemplate("rows-2-1-2", 5)!), expectedOuter);

  for (const id of ["rows-2-1-2-outer", "rows-2-1-2-inner", "rows-2-1-2"]) {
    const info = templateInfo(id, 5);
    assert.ok(info, `${id} templateInfo 必须存在`);
    assert.equal(info!.label, "2-1-2（前后错开）", "审查第 2 轮 C1：两种错开和旧编号都叫「2-1-2（前后错开）」");
    assert.equal(info!.shape, "rows");
    assert.deepEqual(info!.rows, [2, 1, 2]);
  }

  // 非 2-1-2 模板不能带 -outer / -inner 后缀。
  assert.equal(generateTemplate("rows-3-2-outer", 5), null);
  assert.equal(generateTemplate("rows-2-3-inner", 5), null);

  // 前宽后窄站位（如 ITZY 卡 19）命中 rows-2-1-2-outer；前窄后宽站位命中 rows-2-1-2-inner；且梯形 |k| ≤ 0.5。
  const outerSample = [
    { x: 25, y: 69 },
    { x: 75, y: 68 },
    { x: 50, y: 50 },
    { x: 38, y: 31 },
    { x: 62, y: 32 },
  ];
  const outerMatch = matchTemplate(outerSample, { rowPriors: [[2, 1, 2]] });
  assert.equal(outerMatch.templateId, "rows-2-1-2-outer");
  assert.equal(outerMatch.confident, true);

  const innerSample = [
    { x: 38, y: 68 },
    { x: 62, y: 69 },
    { x: 50, y: 50 },
    { x: 26, y: 32 },
    { x: 74, y: 31 },
  ];
  const innerMatch = matchTemplate(innerSample, { rowPriors: [[2, 1, 2]] });
  assert.equal(innerMatch.templateId, "rows-2-1-2-inner");
  assert.equal(innerMatch.confident, true);

  // 极端梯形输入测试：2-1-2 候选的 taper 严格限制在 [-0.5, 0.5]。
  const extremeTaper = [
    { x: 12, y: 70 },
    { x: 88, y: 70 },
    { x: 50, y: 50 },
    { x: 42, y: 30 },
    { x: 58, y: 30 },
  ];
  const taperCheck = matchTemplate(extremeTaper, { templateIds: ["rows-2-1-2-outer", "rows-2-1-2-inner"] });
  for (const cand of taperCheck.ranking) {
    assert.ok(Math.abs(cand.taper) <= 0.5 + 1e-9, `${cand.templateId} taper=${cand.taper} 超过 ±0.5`);
  }
});

test("D2: 增减人与换摆法（formationRefit）在 rows-2-1-2-outer / inner / 旧 id 上正常工作不崩", () => {
  const mkFromTemplate = (id: string): FormationDancer[] =>
    generateTemplate(id, 5)!.map((p, idx) => ({
      id: idx + 1,
      name: String(idx + 1),
      x: p.x,
      y: p.y,
    }));
  for (const id of ["rows-2-1-2-outer", "rows-2-1-2-inner", "rows-2-1-2"]) {
    const dancers = mkFromTemplate(id);
    const added = refitAfterAdd(dancers, { id: 6, name: "6" });
    assert.ok(added.length >= 1, `${id} refitAfterAdd 应给出候选`);
    assert.equal(added[0].dancers.length, 6);
    assert.ok(added[0].dancers.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y)));

    const removed = refitAfterRemove(dancers, [3]);
    assert.ok(removed.length >= 1, `${id} refitAfterRemove 应给出候选`);
    assert.equal(removed[0].dancers.length, 4);

    const rearranged = rearrangeOptions(dancers);
    assert.ok(rearranged.length >= 1, `${id} rearrangeOptions 应给出候选`);
    assert.ok(rearranged.every((opt) => opt.dancers.length === 5));
  }

  // 旧数据里的 rows-2-1-2 经过 regularizeFormation 也能正常归整为 rows-2-1-2-outer。
  const legacyDancers = mkFromTemplate("rows-2-1-2");
  const reg = regularizeFormation(legacyDancers);
  assert.equal(reg.templateId, "rows-2-1-2-outer");
  assert.equal(reg.label, "2-1-2（前后错开）");

  // 增减人按目标排结构挑模板时认得新编号：2-2-2 去掉中间一排的一个人，默认候选是错开的 2-1-2（outer / inner 里总位移小的那个），
  // 不会再给出已从模板库去掉的对齐版 rows-2-1-2。
  const sixGrid = generateTemplate("grid-2x3", 6)!.map((p, idx) => ({ id: idx + 1, name: String(idx + 1), x: p.x, y: p.y }));
  const middleId = sixGrid.find((d) => d.y === 50)!.id;
  const fromSix = refitAfterRemove(sixGrid, [middleId]);
  assert.ok(fromSix[0].templateId === "rows-2-1-2-outer" || fromSix[0].templateId === "rows-2-1-2-inner", `默认候选 ${fromSix[0].templateId}`);
  assert.equal(fromSix[0].label, "2-1-2（前后错开）");
  assert.ok(fromSix.every((option) => option.templateId !== "rows-2-1-2"));
});

// ── 第 0 步：改前改后快照对比工具（compareSnapshots）──

test("compareSnapshots: 支持 replayDance 与 app_replay 双格式，准确检出新增、消失、合并、起止/代表/名字/模板/来源/待确认/站位变化", () => {
  // 1) replayDance 格式
  const beforeReplay = {
    inputPath: "sample.dance",
    segments: [
      {
        segmentId: "auto-segment-1",
        startTime: 2.0,
        endTime: 6.0,
        representativeTime: 4.0,
        holdSource: "core",
        shape: "rows",
        templateId: "rows-2-3",
        name: "队形 1 · 前 2 后 3",
        needsReview: false,
        dancers: [{ id: 1, x: 38, y: 61 }, { id: 2, x: 62, y: 61 }],
      },
      {
        segmentId: "auto-segment-2",
        startTime: 7.0,
        endTime: 9.0,
        representativeTime: 8.0,
        holdSource: "loose",
        shape: "free",
        templateId: "free",
        name: "队形 2 · 自由队形",
        needsReview: true,
        dancers: [{ id: 1, x: 40, y: 50 }, { id: 2, x: 60, y: 50 }],
      },
      {
        segmentId: "auto-segment-3",
        startTime: 10.0,
        endTime: 12.0,
        representativeTime: 11.0,
        holdSource: "loose",
        shape: "free",
        templateId: "free",
        name: "队形 3 · 自由队形",
        needsReview: true,
        dancers: [{ id: 1, x: 30, y: 50 }, { id: 2, x: 70, y: 50 }],
      },
      {
        segmentId: "auto-segment-4",
        startTime: 12.1,
        endTime: 16.0,
        representativeTime: 13.0,
        holdSource: "core",
        shape: "rows",
        templateId: "rows-2-1-2",
        name: "队形 4 · 2-1-2",
        needsReview: false,
        dancers: [{ id: 1, x: 36, y: 68 }, { id: 2, x: 64, y: 68 }],
      },
    ],
  };
  const afterReplay = {
    inputPath: "sample.dance",
    segments: [
      // 原#1 无变化（即使序号名字前缀保持相同，只小改 0.1s ≤ 0.3s 也不算起止变化）
      {
        segmentId: "auto-segment-1",
        startTime: 2.0,
        endTime: 6.1,
        representativeTime: 4.0,
        holdSource: "core",
        shape: "rows",
        templateId: "rows-2-3",
        name: "队形 1 · 前 2 后 3",
        needsReview: false,
        dancers: [{ id: 1, x: 38, y: 61 }, { id: 2, x: 62, y: 61 }],
      },
      // 原#2 消失；原#3 并入原#4，代表时刻、模板、来源、待确认、站位变化
      {
        segmentId: "auto-segment-2",
        startTime: 10.0,
        endTime: 16.0,
        representativeTime: 15.0,
        holdSource: "loose",
        shape: "rows",
        templateId: "rows-2-1-2-outer",
        name: "队形 2 · 2-1-2",
        needsReview: true,
        dancers: [{ id: 1, x: 26, y: 68 }, { id: 2, x: 74, y: 68 }],
      },
      // 全新段
      {
        segmentId: "auto-segment-3",
        startTime: 20.0,
        endTime: 23.0,
        representativeTime: 21.5,
        holdSource: "loose",
        shape: "row",
        templateId: "row-2",
        name: "队形 3 · 一排",
        needsReview: false,
        dancers: [{ id: 1, x: 36, y: 50 }, { id: 2, x: 64, y: 50 }],
      },
    ],
  };

  const diff = compareSnapshots(beforeReplay, afterReplay);
  assert.equal(diff.kind, "replayDance");
  assert.equal(diff.summary.unchanged, 1);
  assert.equal(diff.summary.changed, 1);
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.summary.merged, 1);
  assert.equal(diff.summary.added, 1);

  const m4 = diff.matched.find((m) => m.beforeIndex === 4)!;
  assert.equal(m4.boundsChanged, true);
  assert.equal(m4.repChanged, true);
  assert.equal(m4.nameChanged, false, "去掉「队形 N · 」后形状名仍是 2-1-2");
  assert.equal(m4.templateChanged, true);
  assert.equal(m4.holdSourceChanged, true);
  assert.equal(m4.needsReviewChanged, true);
  assert.equal(m4.positionChanged, true);
  assert.equal(m4.maxDancerShift, 10);
  assert.deepEqual(m4.mergedFromBeforeIndices, [3]);

  const md = formatSnapshotDiffMarkdown(diff);
  assert.ok(md.includes("并入原#3") && md.includes("rows-2-1-2→rows-2-1-2-outer") && md.includes("新增"));

  // 2) app_replay 格式（segments[] + formations[]）
  const appBefore = {
    videoId: "demo-pc",
    segments: [{ id: "auto-form-1", start: 1.0, end: 5.0, rep: 3.0, holdSource: "core", needsReview: false }],
    formations: [{ id: "auto-form-1", name: "队形 1 · 自由队形", shape: "free", templateId: "free", needsReview: false, dancers: [{ id: 1, x: 30, y: 50 }] }],
  };
  const appAfter = {
    videoId: "demo-pc",
    segments: [{ id: "auto-form-1", start: 1.0, end: 5.0, rep: 3.0, holdSource: "core", needsReview: false }],
    formations: [{ id: "auto-form-1", name: "队形 1 · 一排", shape: "row", templateId: "row-1", needsReview: false, dancers: [{ id: 1, x: 50, y: 50 }] }],
  };
  const snap = normalizeSnapshot(appBefore);
  assert.equal(snap.kind, "appReplay");
  const pcDiff = compareSnapshots(appBefore, appAfter);
  assert.equal(pcDiff.summary.nameChanged, 1);
  assert.equal(pcDiff.summary.templateChanged, 1);
  assert.equal(pcDiff.summary.positionChanged, 1);
  assert.equal(pcDiff.matched[0].maxDancerShift, 20);
});

// ── 返工 1（Fable 看图判的 4 处误伤）──
// 下面每条在撤掉对应修正后都会失败（2026-12-14 用编译后的 JS 逐项撤掉实测过，脚本 work-a/make-ablation-r1.js）。

interface Ankles {
  left: { x: number; y: number };
  right: { x: number; y: number };
}

function personWithKeypoints(
  id: number,
  x: number,
  footY: number,
  options: { bboxH: number; hipDrop: number; ankles?: Ankles; footOnRight?: boolean },
): NativePoseFrameDetection["persons"][number] {
  const ankles = options.ankles ?? { left: { x: x - 10, y: footY }, right: { x: x + 10, y: footY } };
  const foot = options.footOnRight ? ankles.right : ankles.left;
  const kp = (name: string, px: number, py: number) => ({ name, x: px, y: py, score: 0.95 });
  return {
    trackId: `dancer-${id}`,
    targetDancerId: id,
    trackingState: "tracked",
    confidence: 0.98,
    identityConfidence: 1,
    bbox: { x1: x - 55, y1: footY - options.bboxH, x2: x + 55, y2: footY },
    footPoint: { x: foot.x, y: foot.y },
    keypoints: [
      kp("left_hip", x - 15, footY - options.hipDrop),
      kp("right_hip", x + 15, footY - options.hipDrop),
      kp("left_ankle", ankles.left.x, ankles.left.y),
      kp("right_ankle", ankles.right.x, ankles.right.y),
    ],
    needsReview: false,
  };
}

test("返工 1 · swayLateralX：两只脚一样低时取两踝中点，分得清支撑脚时仍用脚点", () => {
  const base = personWithKeypoints(1, 600, 520, { bboxH: 240, hipDrop: 110 });
  const withAnkles = (left: { x: number; y: number }, right: { x: number; y: number }, footX: number) => ({
    ...base,
    footPoint: { x: footX, y: Math.max(left.y, right.y) },
    keypoints: base.keypoints.map((k) =>
      k.name === "left_ankle" ? { ...k, ...left } : k.name === "right_ankle" ? { ...k, ...right } : k),
  });
  // 未命名编舞(4) 27 秒 3 号：两踝 762 / 669、高差 2 像素，脚点在 669 和 765 之间来回跳 → 取中点 715.5。
  assert.equal(swayLateralX(withAnkles({ x: 762, y: 509 }, { x: 669, y: 511 }, 669), 240), 715.5);
  assert.equal(swayLateralX(withAnkles({ x: 762, y: 509 }, { x: 669, y: 511 }, 765), 240), 715.5);
  // 一只脚抬起（高差 40 像素 > 0.05 × 240）：支撑脚分得清，用脚点。
  assert.equal(swayLateralX(withAnkles({ x: 700, y: 480 }, { x: 640, y: 520 }, 640), 240), 640);
  assert.ok(SWAY_FEET_LEVEL_RATIO * 240 < 40);
  // 没有可信踝点：用脚点。
  assert.equal(swayLateralX({ footPoint: { x: 333, y: 500 }, keypoints: [] }, 240), 333);
});

test("返工 1 · 原地宽站、脚点在两只脚之间跳：整段仍是一个排法站定段（p1-27 / p1-66 的机理）", () => {
  // 五人宽站（两踝相距 90 像素、一样高），全组一起左右摆。2、3 号挨得近（60 像素）：
  // 前 3 秒 2 号脚点落在左脚、3 号落在右脚，后 3 秒反过来，按脚点看两人像是左右换了。
  // 改前：首尾 1 秒「有两人左右反过来」，整段被拆成两截、中间空 0.8 秒；改后：两踝中点不动，0.2–5.8 秒一整段。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 60; k += 1) {
    const t = k / 10;
    const s = 40 * Math.sin((2 * Math.PI * t) / 1.2);
    const second = t > 3;
    const wide = (x: number, y: number): Ankles => ({ left: { x: x - 45, y }, right: { x: x + 45, y } });
    const dancer = (id: number, x: number, y: number, footOnRight: boolean) =>
      personWithKeypoints(id, x, y, { bboxH: 240, hipDrop: 110, ankles: wide(x, y), footOnRight });
    frames.push({
      timestamp: t,
      imageSize: { width: 1280, height: 720 },
      needsReview: false,
      persons: [
        dancer(1, 300 + s, 560, k % 2 === 0),
        dancer(2, 600 + s, 540, second),
        dancer(3, 660 + s, 545, !second),
        dancer(4, 900 + s, 550, k % 3 === 0),
        dancer(5, 1120 + s, 560, k % 2 === 1),
      ],
    });
  }
  const motion = frameMotionOf(frames, 5);
  const inside = frames.filter((f) => f.timestamp >= 1.0 - 1e-6 && f.timestamp <= 5.0 + 1e-6);
  assert.ok(inside.every((f) => motion.get(f.timestamp)?.sway === true), "1.0–5.0 秒都应是排法站定");
  assert.equal(new Set(inside.map((f) => motion.get(f.timestamp)?.hold)).size, 1, "应是同一段");
});

test("返工 1 · 段首不到 1 秒的弓步不当成一个「样子」：排法站定段不在弓步结束处被切掉（p1-66 的机理）", () => {
  // 0–0.8 秒五人深弓步（腿长只有平时的 0.6），之后站直，全组一直左右摆。
  // 改前：在站直那一刻切开，前一截太短被丢，排法站定从 0.8 秒才开始；改后：0.2 秒起就是一段。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 60; k += 1) {
    const t = k / 10;
    const s = 60 * Math.sin((2 * Math.PI * t) / 1.2);
    const r = t < 0.8 ? 0.6 : 1;
    frames.push({
      timestamp: t,
      imageSize: { width: 1280, height: 720 },
      needsReview: false,
      persons: [300, 500, 700, 900, 1100].map((x, idx) =>
        personWithKeypoints(idx + 1, x + s, [560, 540, 545, 550, 560][idx], { bboxH: 240 * r, hipDrop: 114 * r })),
    });
  }
  const motion = frameMotionOf(frames, 5);
  const head = frames.filter((f) => f.timestamp >= 0.3 - 1e-6 && f.timestamp <= 0.7 + 1e-6);
  assert.ok(head.every((f) => motion.get(f.timestamp)?.sway === true), "0.3–0.7 秒应已是排法站定");
  const all = frames.filter((f) => f.timestamp >= 0.3 - 1e-6 && f.timestamp <= 5.5 + 1e-6);
  assert.equal(new Set(all.map((f) => motion.get(f.timestamp)?.hold)).size, 1, "弓步那一截和后面是同一段");
});

test("返工 1 · 排法站定段挑代表帧按腿直不直判站直：宽弓步（举手、框高不矮）不当代表（p2-19 的机理）", () => {
  // 整段 0–6 秒都是排法站定；2.0 秒五人宽弓步、手举起来：框高比还有 1.04，腿（髋到踝）只有平时的 0.73。
  // 这一帧最稳（calmness 0.1），改前就挑它；改后跳过它，挑下一稳的 3.5 秒。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 60; k += 1) {
    const t = k / 10;
    const lunge = Math.abs(t - 2.0) < 1e-6;
    frames.push({
      timestamp: t,
      imageSize: { width: 1280, height: 720 },
      needsReview: false,
      persons: [1, 2, 3, 4, 5].map((id) =>
        personWithKeypoints(id, 200 + id * 170, 540 + (id % 2) * 20, {
          bboxH: 240,
          hipDrop: lunge ? 80 : 110,
          ankles: { left: { x: 160 + id * 170, y: 540 + (id % 2) * 20 }, right: { x: 240 + id * 170, y: 540 + (id % 2) * 20 } },
        })),
    });
  }
  const run = buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: 5,
    sampleFps: 10,
    maxFormations: 10,
    minStableSeconds: 1.5,
    calibration: null,
    platform: "ios",
    model: "test",
    engine: "coreml",
    targetPoints: [],
    frameMotion: (t) => ({
      hold: 0,
      calmness: Math.abs(t - 2.0) < 1e-6 ? 0.1 : Math.abs(t - 3.5) < 1e-6 ? 0.3 : 0.5,
      loose: true,
      sway: true,
      standing: false,
      heightChangeRate: 0.05,
    }),
  });
  assert.equal(run.segments.length, 1);
  assert.equal(run.segments[0].representativeTime, 3.5);
});

test("返工 1 真实数据回归：未命名编舞(4)（ITZY 现役模型）26.5–30.x、66.5–70.0 的站定回来，165.7 秒那段从 166 秒左右开始", (t) => {
  // 手机导出文件不在仓库里：缺省读「下载」目录，也可用环境变量 ITZY4_DANCE 指定；找不到就跳过。
  const dancePath = process.env.ITZY4_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(4).dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "没有对应片段");
    return;
  }
  const segs = replayDanceFile(dancePath).segments;
  const shapeName = (name: string | undefined) => (name ?? "").replace(/^队形\s*\d+\s*·\s*/, "");
  const describe = () => JSON.stringify(segs.map((s) => [s.startTime, s.endTime, shapeName(s.name)]));
  // p1-27：26.5–31.0 是站定（浅倒 V），换位只在 26.0 秒。
  assert.ok(segs.some((s) => s.startTime >= 26.0 && s.startTime <= 27.0 && s.endTime >= 30.0), `26.5–30.x 应有一段：${describe()}`);
  // p1-66：66.5–70.0 是站定的前 2 后 3，换位在 66.0 秒结束。
  const p66 = segs.find((s) => s.startTime >= 66.0 && s.startTime <= 67.0 && s.endTime >= 69.7 && s.endTime <= 70.5);
  assert.ok(p66, `66.5–70.0 应有一段：${describe()}`);
  assert.equal(shapeName(p66!.name), "前 2 后 3");
  // p1-165：真正站定从约 165.7–166.0 秒开始（改前 164.9 早、返工前 167.7 晚）。
  const p165 = segs.find((s) => s.startTime < 170 && Math.abs(s.endTime - 177.9) <= 0.3);
  assert.ok(p165, `164.9–177.9 那段不见了：${describe()}`);
  assert.ok(p165!.startTime >= 165.6 && p165!.startTime <= 166.3, `起点 ${p165!.startTime}`);
});

// ── 返工 2（Fable 第二轮看图：studio-04 菱形被砍短）──

test("返工 2 · 整段不过、左右顺序没变时，按全组宽度明显偏离的地方切一层：收拢后的队形保得住（studio-04 的机理）", () => {
  // 0–2.5 秒五人一横排（宽 600 像素），2.5–4.5 秒两边的人往里收 60 像素、2、4 号往后退 25 像素，之后一直站着；全组一直左右摆。
  // 左右顺序始终 1-2-3-4-5；宽度 600 → 480（1.25 倍，不到「样子变了就切」的 1.3 倍），整段首尾不是一个队形。
  // 改前：整段不过、又切不开，一帧排法站定都没有；改后：收拢之后（约 5.5 秒起）是一个排法站定段。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 90; k += 1) {
    const t = k / 10;
    const s = 60 * Math.sin((2 * Math.PI * t) / 1.2);
    const f = Math.min(1, Math.max(0, (t - 2.5) / 2));
    const xs = [300 + 60 * f, 450 + 30 * f, 600, 750 - 30 * f, 900 - 60 * f];
    const ys = [560, 560 - 25 * f, 560, 560 - 25 * f, 560];
    frames.push(makePoseFrame(t, xs.map((x, i) => ({ id: i + 1, x: x + s, y: ys[i], h: 240 }))));
  }
  const motion = frameMotionOf(frames, 5);
  const settled = frames.filter((f) => f.timestamp >= 6.0 - 1e-6 && f.timestamp <= 8.5 + 1e-6);
  assert.ok(settled.every((f) => motion.get(f.timestamp)?.sway === true), "收拢后 6.0–8.5 秒应是排法站定");
  assert.equal(new Set(settled.map((f) => motion.get(f.timestamp)?.hold)).size, 1);
  const converging = frames.filter((f) => f.timestamp >= 3.0 - 1e-6 && f.timestamp <= 4.0 + 1e-6);
  assert.ok(converging.every((f) => motion.get(f.timestamp)?.sway !== true), "收拢过程 3.0–4.0 秒不能是排法站定");
});

test("返工 2 真实数据回归：studio-04（电脑端整段回放导出的逐帧编号）菱形从 5–6 秒开始、到 10.8 秒", (t) => {
  // 帧来自 tools/pose-eval app_replay（rtmo-l-ft-e12 检测 + 稀疏点名），在本单 work-a 里导出；文件不在就跳过。
  const framesPath = path.resolve(process.cwd(), ".workflow/formation-quality/work-a/studio-04-frames.json");
  if (!fs.existsSync(framesPath)) {
    skipMissing(t, framesPath, "本机调试文件，没有对应片段");
    return;
  }
  const segs = replayDanceFile(framesPath).segments;
  const diamond = segs.find((s) => s.templateId === "diamond-4" && Math.abs(s.endTime - 10.8) <= 0.3);
  assert.ok(diamond, JSON.stringify(segs.map((s) => [s.startTime, s.endTime, s.templateId])));
  assert.ok(diamond!.startTime >= 5.0 && diamond!.startTime <= 6.0, `菱形起点 ${diamond!.startTime}`);
});
