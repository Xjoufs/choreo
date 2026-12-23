import assert from "node:assert/strict";
import test from "node:test";

import { UNCLAMPED_STAGE_RANGE, unclampedStagePositionsForSegment } from "../src/cv/autoFormationAnalysis";
import {
  HYSTERESIS_SWITCH_RMS_MARGIN,
  MIDDLE_FORWARD_ROW_GAP_RATIO,
  ROW_HYSTERESIS,
  regularizeFormation,
  rowCandidatesOf,
  squashedAgainstStageEdge,
  rowStructureOf,
} from "../src/cv/formationShape";
import { matchTemplate } from "../src/cv/formationTemplates";
import { referenceHeights } from "../src/cv/groupLayout";
import { withRegularShapes } from "../src/cv/identityAnalysis";
import { analyzeSegmentDepths } from "../src/cv/segmentDepth";
import type { StageCalibration } from "../src/types";
import { stageProjectorOf } from "../src/cv/stageProjector";
import { calibratedStageProjection } from "../src/utils/stageCoords";
import type { FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../src/types/nativePose";
import { scatter, seededRandom } from "../tools/replay/templateSynthetic";

function makeFrame(
  timestamp: number,
  people: Array<{ id: number; x: number; y: number; h: number; w?: number }>,
  imageSize = { width: 1920, height: 1080 },
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize,
    detectionCandidates: people.map((p) => {
      const w = p.w ?? 100;
      return {
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - w / 2, y1: p.y - p.h, x2: p.x + w / 2, y2: p.y },
        footPoint: { x: p.x, y: p.y },
      };
    }),
    persons: people.map((p) => {
      const w = p.w ?? 100;
      return {
        targetDancerId: p.id,
        trackId: `dancer-${p.id}`,
        trackingState: "tracked" as const,
        identityConfidence: 1,
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - w / 2, y1: p.y - p.h, x2: p.x + w / 2, y2: p.y },
        footPoint: { x: p.x, y: p.y },
        needsReview: false,
      };
    }),
    needsReview: false,
  };
}

test("分排迟滞（±40%）：离分排门槛 ±40% 以内标为排位模糊，两种分排候选交给模板配准决定", () => {
  assert.equal(ROW_HYSTERESIS, 0.4);
  // 门槛 0.035 的 ±40% 区间为 [0.021, 0.049]；前 2 与后 3 间隔 0.030 落在迟滞带内。
  const pts = [
    { id: 1, x: 35, y: 58 },
    { id: 2, x: 65, y: 58 },
    { id: 3, x: 25, y: 42 },
    { id: 4, x: 50, y: 42 },
    { id: 5, x: 75, y: 42 },
  ];
  const rel = new Map([[1, 2.03], [2, 2.03], [3, 2.0], [4, 2.0], [5, 2.0]]);
  const res = rowCandidatesOf(pts, (p) => rel.get(p.id));
  assert.equal(res.ambiguous, true);
  assert.ok(res.ambiguousIds.has(2) || res.ambiguousIds.has(1), "模糊间隔一侧舞者被标出");
  assert.ok(res.ambiguousIds.has(3) || res.ambiguousIds.has(4) || res.ambiguousIds.has(5));
  const keys = res.candidates.map((c) => c.counts.join("-"));
  assert.ok(keys.includes("5"), `expected [5] candidate, got ${JSON.stringify(keys)}`);
  assert.ok(keys.includes("2-3"), `expected [2,3] candidate, got ${JSON.stringify(keys)}`);
  // 几何上就是标准前 2 后 3（两排差 16 格），使用舞台坐标配准时应直接命中 rows-2-3 而非被一刀切压成一排。
  const fit = regularizeFormation(pts, undefined, (p) => rel.get(p.id), undefined, { useStageDepth: true });
  assert.equal(fit.templateId, "rows-2-3");
  assert.deepEqual(fit.rows, [2, 3]);
});

test("MIDDLE_FORWARD 按主排间距缩放（≥ max(0.02, 0.45 × 主排间距)）：大排距下轻微前后错不拆成第三排，明显突出才判 2-1-2", () => {
  assert.equal(MIDDLE_FORWARD_ROW_GAP_RATIO, 0.45);
  assert.equal(HYSTERESIS_SWITCH_RMS_MARGIN, 0.04);
  // 前 2 后 3，外侧主排间距 0.080，后排中间 5 号仅靠后 0.028（≥ 0.02 但 < 0.45 × 0.080 = 0.036）：
  // 主分排应保持 [2, 3] 不拆成 [2, 2, 1]；因 0.028 在 0.036 × (1 - 0.4) = 0.0216 以上，仍标为模糊并提供备选，
  // 且保守迟滞不让它换掉有把握的 rows-2-3。
  const pts = [
    { id: 1, x: 38, y: 62 },
    { id: 2, x: 62, y: 62 },
    { id: 3, x: 26, y: 38 },
    { id: 4, x: 74, y: 38 },
    { id: 5, x: 50, y: 35 },
  ];
  const rel = new Map([[1, 2.12], [2, 2.12], [3, 2.04], [4, 2.04], [5, 2.012]]);
  assert.deepEqual(rowStructureOf(pts, (p) => rel.get(p.id)), [2, 3]);
  const cands = rowCandidatesOf(pts, (p) => rel.get(p.id));
  assert.equal(cands.ambiguous, true);
  assert.ok(cands.ambiguousIds.has(5));
  assert.ok(cands.candidates.some((c) => c.counts.join("-") === "2-2-1"));
  const fit = regularizeFormation(pts, undefined, (p) => rel.get(p.id), undefined, { useStageDepth: true });
  assert.equal(fit.templateId, "rows-2-3");

  // 真正的 2-1-2（外侧主排间距 0.14，中间 5 号靠前 0.068 ≥ 0.45 × 0.14 = 0.063，前宽后窄）：主分排直接分出 [2, 1, 2] 且命中 rows-2-1-2-outer。
  const rel212 = new Map([[1, 2.16], [2, 2.16], [3, 2.02], [4, 2.02], [5, 2.088]]);
  const pts212 = [
    { id: 1, x: 30, y: 74 },
    { id: 2, x: 70, y: 74 },
    { id: 3, x: 34, y: 42 },
    { id: 4, x: 66, y: 42 },
    { id: 5, x: 50, y: 58 },
  ];
  assert.deepEqual(rowStructureOf(pts212, (p) => rel212.get(p.id)), [2, 1, 2]);
  const fit212 = regularizeFormation(pts212, undefined, (p) => rel212.get(p.id), undefined, { useStageDepth: true });
  assert.equal(fit212.templateId, "rows-2-1-2-outer");
});

test("不夹边舞台坐标配准：标定区外的人不被压成贴边一条线，且存储的 rawDancers 仍夹在 0–100", () => {
  // 线性矩形标定：画面 x ∈ [200, 1200] → 舞台 x ∈ [0, 100]，画面 y ∈ [500, 1000] → 舞台 y ∈ [0, 100]。
  // 后排 2/3/5 站在 y = 485 / 475 / 465（标定区后沿外，真实舞台 y = -3 / -5 / -7），存储站位被夹成 y = 0。
  const calibration: StageCalibration = {
    calibrated: true,
    corners: [
      { x: 200, y: 500 },
      { x: 1200, y: 500 },
      { x: 1200, y: 1000 },
      { x: 200, y: 1000 },
    ],
    sourceSize: { width: 1920, height: 1080 },
  };
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 10; i += 1) {
    frames.push(
      makeFrame(i * 0.1, [
        { id: 1, x: 600, y: 540, h: 200 },
        { id: 4, x: 800, y: 540, h: 200 },
        { id: 2, x: 560, y: 485, h: 190 },
        { id: 5, x: 700, y: 470, h: 185 },
        { id: 3, x: 840, y: 480, h: 190 },
      ]),
    );
  }
  const rawClamped: FormationDancer[] = [
    { id: 1, name: "1", x: 40, y: 8 },
    { id: 2, name: "2", x: 36, y: 0 },
    { id: 3, name: "3", x: 64, y: 0 },
    { id: 4, name: "4", x: 60, y: 8 },
    { id: 5, name: "5", x: 50, y: 0 },
  ];
  const ts = frames.map((f) => f.timestamp);
  const seg = {
    segmentId: "auto-segment-1",
    linkedFormationId: "auto-form-1",
    startTime: 0,
    endTime: 1,
    representativeTime: 0.5,
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 5,
    detectedPeople: 5,
    holdSource: "core" as const,
    sourceFrameTimestamps: ts,
    positionFrameTimestamps: ts,
    dancers: rawClamped,
  };
  const tall = referenceHeights(frames);
  const unclamped = unclampedStagePositionsForSegment(frames, seg, stageProjectorOf(calibration, null), rawClamped, tall);
  assert.ok(unclamped[1].y < 0 && unclamped[2].y < 0 && unclamped[4].y < 0, `expected negative y outside stage, got ${JSON.stringify(unclamped)}`);
  assert.equal(unclamped[0].y, 8, "未贴边的点保留原 rawDancer 坐标");

  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "test",
    sampleFps: 10,
    expectedPeople: 5,
    processedAt: "2026-12-02T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments: [seg],
    formations: [{
      formationId: "auto-form-1",
      name: "Formation 1",
      videoTime: 0.5,
      dancers: rawClamped,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: false,
    }],
    formationTransitions: [],
  };
  const out = withRegularShapes(run, undefined, calibration);
  assert.equal(out.formations[0].templateId, "rows-2-3");
  assert.ok(
    out.formations[0].rawDancers!.every((d) => d.x >= 0 && d.x <= 100 && d.y >= 0 && d.y <= 100),
    "存储的 rawDancers 仍保持夹在 0–100，不改界面契约",
  );
});

test("analyzeSegmentDepths 的 heightDisagreeIds 仅在公共子集且方向相反时触发，不误伤同向靠前舞者", () => {
  // 前排 4、5 号站直稳态（y=700, h=300），后排 1、2、3 号框高波动不进入 boxHeights（y=640）。
  // 旧逻辑拿 4、5 的 boxH 中位数去比全员 5 人的 relDepth 中位数，会把 4、5 误判为 heightDisagree。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i < 10; i += 1) {
    const jitterH = i % 2 === 0 ? 180 : 250; // 相邻变化 >5%，不进 stableBoxHeightDepths
    frames.push(
      makeFrame(i * 0.1, [
        { id: 1, x: 400, y: 640, h: jitterH },
        { id: 2, x: 700, y: 640, h: jitterH },
        { id: 3, x: 1000, y: 640, h: jitterH },
        { id: 4, x: 550, y: 700, h: 300 },
        { id: 5, x: 850, y: 700, h: 300 },
      ]),
    );
  }
  const ts = frames.map((f) => f.timestamp);
  const seg = {
    startTime: 0,
    endTime: 0.9,
    representativeTime: 0.5,
    sourceFrameTimestamps: ts,
    positionFrameTimestamps: ts,
    dancers: [1, 2, 3, 4, 5].map((id) => ({ id, name: String(id), x: id * 15, y: id >= 4 ? 65 : 40 })),
  };
  const analyzed = analyzeSegmentDepths(frames, seg, referenceHeights(frames), null, 0.005);
  assert.equal(analyzed.heightDisagreeIds.size, 0, `front upright dancers must not be flagged heightDisagree: ${JSON.stringify([...analyzed.heightDisagreeIds])}`);
});

test("有标定时两阶段配准：byDepth 判自由后回退单应舞台坐标救回趴地 V 字形，且 sameRowDepthLimit 仍保护 w=0.6 交叠后排不被一排吞掉", () => {
  // test2-b 队形 13 类似站位：1/2/4/5 趴地（w=0.6），3 号居中站立（w=1）。
  // relDepths 放大前后跨度使 byDepth 判 free，开启 calibratedStageFallback 后改用舞台坐标命中 v-5。
  const pts = [
    { id: 1, x: 85.4, y: 85.0 },
    { id: 2, x: 68.9, y: 57.0 },
    { id: 3, x: 50.6, y: 44.0 },
    { id: 4, x: 16.5, y: 69.8 },
    { id: 5, x: 33.0, y: 52.8 },
  ];
  const rel = new Map([[1, 2.25], [2, 2.05], [3, 1.92], [4, 2.15], [5, 2.01]]);
  const out = regularizeFormation(pts, undefined, (p) => rel.get(p.id), undefined, {
    calibratedStageFallback: true,
    weight: (p) => (p.id === 3 ? 1 : 0.6),
  });
  assert.equal(out.confident, true);
  assert.equal(out.templateId, "v-5");

  // sameRowDepthLimit 仍对 w=0.6 的中度交叠舞者生效，防止一排吞掉前后差 ≥ 12 格的两排。
  const twoRowPts = [
    { x: 58, y: 51 },
    { x: 71, y: 65 },
    { x: 24, y: 66 },
    { x: 92, y: 61 },
    { x: 77, y: 48 },
  ];
  const rowAttempt = matchTemplate(twoRowPts, {
    weights: [0.6, 1, 1, 1, 0.6],
    sameRowDepthLimit: 12,
  });
  assert.notEqual(rowAttempt.templateId, "row-5");
});

// ── 第 3 步返工 1：Fable 视觉检查 7 处改坏回归测试 ──

test("返工回归 1/7（contemporary-piece-1@75.40s）：有标定且后排中度交叠时，优先沿用 relDepth 保留 rows-2-3 不掉自由", () => {
  const pts = [
    { id: 1, x: 73.25, y: 37.1 },
    { id: 2, x: 53.67, y: 46.75 },
    { id: 3, x: 31.62, y: 33.44 },
    { id: 4, x: 44.73, y: 53.96 },
    { id: 5, x: 63.85, y: 54.2 },
  ];
  const rel = new Map([[4, 2.0298], [5, 2.0252], [1, 1.9038], [3, 1.8935], [2, 1.8969]]);
  const gd = new Map([[4, -3.2453], [5, -3.2621], [1, -3.8013], [3, -3.8337], [2, -3.8036]]);
  const errs = new Map([[1, 0.0274], [2, 0.0176], [3, 0.0235], [4, 0.0196], [5, 0.0078]]);
  const ov = new Set([1, 2]);
  const out = regularizeFormation(pts, undefined, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
    isOverlapped: (p) => ov.has(p.id),
    calibratedStageFallback: true,
    weight: (p) => (ov.has(p.id) ? 0.6 : 1),
  });
  assert.equal(out.templateId, "rows-2-3");
  assert.deepEqual(out.rows, [2, 3]);
});

test("返工回归 2/7（choreostage-1794395829601@110.01s）：前后差明显的前 3 后 2 不被一排吞掉", () => {
  const pts = [
    { id: 1, x: 94.11, y: 70.18 },
    { id: 2, x: 33.95, y: 45.3 },
    { id: 3, x: 68.86, y: 59.81 },
    { id: 4, x: 50.43, y: 67.39 },
    { id: 5, x: 8.93, y: 74.95 },
  ];
  const rel = new Map([[1, 1.5086], [3, 1.4182], [4, 1.4774], [5, 1.5103]]);
  const gd = new Map([[1, -2.5757], [3, -2.845], [4, -2.6628], [5, -2.5713]]);
  const errs = new Map([[1, 0.0146], [2, 0.0048], [3, 0.0097], [4, 0.0171], [5, 0.0122]]);
  const out = regularizeFormation(pts, (p) => p.id === 2, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
    calibratedStageFallback: true,
    weight: (p) => (p.id === 2 ? 0.25 : 1),
  });
  assert.equal(out.templateId, "rows-3-2");
  assert.deepEqual(out.rows, [3, 2]);
});

test("返工回归 3/7 & 4/7（choreostage-…621@71.03s 与 …413@71.03s）：后排中度交叠的前 3 后 2 保持 rows-3-2，不变成一排或自由", () => {
  const rel = new Map([[1, 1.8593], [2, 1.9055], [3, 1.9121], [4, 1.8813], [5, 1.822]]);
  const ov = new Set([1, 5]);
  // 3/7: choreostage-1794420368621@71.03s
  const pts621 = [
    { id: 1, x: 58.31, y: 56.29 },
    { id: 2, x: 70.89, y: 63.0 },
    { id: 3, x: 23.83, y: 62.33 },
    { id: 4, x: 91.93, y: 60.71 },
    { id: 5, x: 77.08, y: 52.05 },
  ];
  const gd621 = new Map([[1, -3.2365], [2, -2.9775], [3, -2.9439], [4, -3.1078], [5, -3.4819]]);
  const err621 = new Map([[1, 0.0197], [2, 0.0081], [3, 0.0164], [4, 0.0081], [5, 0.0081]]);
  const out621 = regularizeFormation(pts621, undefined, (p) => rel.get(p.id), (p) => gd621.get(p.id), {
    depthError: (p) => err621.get(p.id),
    isOverlapped: (p) => ov.has(p.id),
    calibratedStageFallback: true,
    weight: (p) => (ov.has(p.id) ? 0.6 : 1),
  });
  assert.equal(out621.templateId, "rows-3-2");
  assert.deepEqual(out621.rows, [3, 2]);

  // 4/7: choreostage-1794650597413@71.03s
  const pts413 = [
    { id: 1, x: 50.94, y: 59.07 },
    { id: 2, x: 64.14, y: 64.89 },
    { id: 3, x: 19.24, y: 66.94 },
    { id: 4, x: 89.58, y: 60.88 },
    { id: 5, x: 71.76, y: 52.9 },
  ];
  const gd413 = new Map([[1, -3.2412], [2, -2.9761], [3, -2.9417], [4, -3.1093], [5, -3.4934]]);
  const err413 = new Map([[1, 0.0197], [2, 0.0084], [3, 0.0164], [4, 0.0084], [5, 0.0084]]);
  const out413 = regularizeFormation(pts413, undefined, (p) => rel.get(p.id), (p) => gd413.get(p.id), {
    depthError: (p) => err413.get(p.id),
    isOverlapped: (p) => ov.has(p.id),
    calibratedStageFallback: true,
    weight: (p) => (ov.has(p.id) ? 0.6 : 1),
  });
  assert.equal(out413.templateId, "rows-3-2");
  assert.deepEqual(out413.rows, [3, 2]);
});

test("返工回归 5/7（choreostage-1794420368621@108.03s）：已知误判，仍是 rows-2-1-2-outer（真值 rows-3-2）；ITZY 卡 4 的保守迟滞仍守住 rows-2-3", () => {
  // 2026-12-14 派活单 A（D2）改。原断言 rows-3-2：Fable 看图（.workflow/itzy-review/57-visual-check-step3.md）判这一刻是前 3 后 2，
  // 「正中那位和右边那位脚齐平」。但按人高归一的深度把 3 号放在前后正中（1.854 / 1.796 / 1.74），分排器主结构就是 [2,1,2]；
  // 舞台上前排两人宽 67.5、后排两人宽 28.1，正好是前宽后窄的错开 2-1-2。改前只有对齐版 2-1-2，配不上才轮到 rows-3-2；
  // D2 的 rows-2-1-2-outer rms 0.005，直接命中。根子在 3 号的深度量偏了。
  // 审查第 1 轮建议 3（派活单 B 做完后复跑，结果仍是 rows-2-1-2-outer）：已知误判。B1（每排倾斜、半排距死区）只用于判像不像、
  // 没用于挑模板（分排和排名不放宽，见 formationQualityOrderB「B1 放宽只影响判像不像」），所以没修回。断言按现状，
  // 防的是它悄悄变成第三种结果；哪天挑模板也用上 B1 修回 rows-3-2 时，把断言改回真值。
  const pts = [
    { id: 1, x: 86.83, y: 70.88 },
    { id: 2, x: 19.34, y: 72.37 },
    { id: 3, x: 53.49, y: 62.4 },
    { id: 4, x: 39.25, y: 53.6 },
    { id: 5, x: 67.38, y: 55.2 },
  ];
  const rel = new Map([[1, 1.854], [3, 1.796], [4, 1.74], [5, 1.7421]]);
  const gd = new Map([[1, -2.6905], [3, -2.9775], [4, -3.319], [5, -3.305]]);
  const errs = new Map([[1, 0.0081], [2, 0.0081], [3, 0.0184], [4, 0.0276], [5, 0.0081]]);
  const out = regularizeFormation(pts, (p) => p.id === 2, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
    calibratedStageFallback: true,
    weight: (p) => (p.id === 2 ? 0.25 : 1),
  });
  assert.equal(out.templateId, "rows-2-1-2-outer");
  assert.deepEqual(out.rows, [2, 1, 2]);

  // 保守迟滞守门（调查点名的风险：错开的 2-1-2 和前 3 后 2 / 前 2 后 3 共用列）：ITZY(5) 卡 4（主人认可的前 2 后 3）的站位，
  // 主分排 [2,3] 已有把握，备选 [2,1,2] 的 rows-2-1-2-inner rms 只低 0.026、不到 0.04 的替换余量，仍是 rows-2-3。
  const card4Pts = [
    { id: 1, x: 52.5, y: 33.0 },
    { id: 2, x: 69.9, y: 28.7 },
    { id: 3, x: 60.4, y: 39.1 },
    { id: 4, x: 40.4, y: 38.0 },
    { id: 5, x: 38.4, y: 30.4 },
  ];
  const card4Rel = new Map([[1, 2.1702], [2, 2.1339], [3, 2.2455], [4, 2.2371], [5, 2.1339]]);
  const card4Err = new Map([[1, 0.0083], [2, 0.0083], [3, 0.0081], [4, 0.0081], [5, 0.0124]]);
  const out4 = regularizeFormation(card4Pts, undefined, (p) => card4Rel.get(p.id), undefined, {
    depthError: (p) => card4Err.get(p.id),
  });
  assert.equal(out4.templateId, "rows-2-3");
  assert.deepEqual(out4.rows, [2, 3]);
});

test("返工回归 6/7（studio-08@201.00s）：近似一排微斜时，迟滞不允许非候选斜线模板抢占（B1 后判成整体倾斜的一排）", () => {
  const pts = [
    { id: 1, x: 67.27, y: 50.98 },
    { id: 2, x: 46.13, y: 52.13 },
    { id: 3, x: 35.79, y: 53.42 },
    { id: 4, x: 56.88, y: 51.68 },
  ];
  const rel = new Map([[1, 1.6119], [2, 1.6384], [3, 1.6696], [4, 1.628]]);
  const gd = new Map([[1, -3.4533], [2, -3.3816], [3, -3.3008], [4, -3.4095]]);
  const errs = new Map([[1, 0.0043], [2, 0.0045], [3, 0.0043], [4, 0.0043]]);
  const out = regularizeFormation(pts, undefined, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
  });
  // 派活单 B1（2026-12-14）：前后来自深度、分排器给的就是一排时，一排可以整体倾斜（±0.15），这一刻判成「一排」
  // （原断言 free）。这条测试要守的「斜线模板不许抢」照旧守住。待看图（studio-08 不在回放清单里）。
  assert.notEqual(out.shape, "diagonal");
  assert.equal(out.templateId, "row-4");
  assert.equal(out.confident, true);
});

test("返工回归 7/7（studio-06@175.71s）：12 人连续人字/弧形保持 arc-12，不被迟滞硬切成 rows-2-10-wide", () => {
  const pts = [
    { id: 1, x: 63.19, y: 46.85 },
    { id: 2, x: 34.99, y: 48.67 },
    { id: 3, x: 41.55, y: 43.8 },
    { id: 4, x: 28.56, y: 54.2 },
    { id: 5, x: 53.06, y: 0 },
    { id: 6, x: 82.82, y: 60.16 },
    { id: 7, x: 21.38, y: 58.77 },
    { id: 8, x: 51.59, y: 44.13 },
    { id: 9, x: 75.33, y: 56.21 },
    { id: 10, x: 68.13, y: 50.47 },
    { id: 11, x: 46.17, y: 46.71 },
    { id: 12, x: 57.91, y: 48.81 },
  ];
  const rel = new Map([
    [2, 2.9503], [8, 2.9009], [10, 2.9713], [4, 3.0177], [6, 3.1015], [9, 3.0447],
    [12, 2.9519], [1, 2.9299], [7, 3.0808], [11, 2.9284], [3, 2.9149],
  ]);
  const gd = new Map([
    [2, -5.4905], [8, -5.7747], [10, -5.3781], [4, -5.1455], [6, -4.7724], [9, -5.0193],
    [12, -5.4822], [1, -5.6045], [7, -4.8596], [11, -5.6132], [3, -5.6946],
  ]);
  const bh = new Map([
    [2, 289.9654], [4, 234.4028], [6, 281.5654], [8, 251.2795], [9, 237.515], [10, 282.9256], [12, 192.748],
  ]);
  const errs = new Map([
    [1, 0.0067], [2, 0.0067], [3, 0.0067], [4, 0.0067], [5, 0.0067], [6, 0.0067],
    [7, 0.0067], [8, 0.0067], [9, 0.0107], [10, 0.0079], [11, 0.0067], [12, 0.0067],
  ]);
  const ov = new Set([3]);
  const shaky = new Set([1, 2, 3, 4, 7, 9, 10, 11]);
  const out = regularizeFormation(pts, (p) => p.id === 5, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
    boxHeight: (p) => bh.get(p.id),
    isOverlapped: (p) => ov.has(p.id),
    weight: (p) => (p.id === 5 ? 0.25 : shaky.has(p.id) ? 0.6 : 1),
  });
  assert.equal(out.templateId, "arc-12");
  assert.equal(out.confident, true);
});

test("迟滞与主排缩放后，regularizeFormation 在随机散点（4–15 人）上的误吸率仍 ≤ 3.6%", () => {
  const random = seededRandom(20261130);
  let falseSnap = 0;
  let total = 0;
  for (let n = 4; n <= 15; n += 1) {
    for (let k = 0; k < 48; k += 1) {
      const pts = scatter(n, random).map((p, i) => ({ id: i + 1, x: p.x, y: p.y }));
      total += 1;
      if (regularizeFormation(pts).confident) falseSnap += 1;
    }
  }
  assert.ok(falseSnap / total <= 0.036, `scatter false snap ${(100 * falseSnap / total).toFixed(1)}% (${falseSnap}/${total}) exceeds 3.6%`);
});

// ── 审查 45（第 1 轮）必须改 1–3 的回归 ─────────────────────────────

test("审查 45-1：只有没检测到的人旧位置贴边时，不改用舞台坐标配准，前 3 后 2 不被一排吞掉", () => {
  // 返工回归 2/7 的站位，只把没检测到的 2 号（权重 0.25）的旧位置换成贴前边 y = 100。
  const pts = [
    { id: 1, x: 94.11, y: 70.18 },
    { id: 2, x: 33.95, y: 100 },
    { id: 3, x: 68.86, y: 59.81 },
    { id: 4, x: 50.43, y: 67.39 },
    { id: 5, x: 8.93, y: 74.95 },
  ];
  const rel = new Map([[1, 1.5086], [3, 1.4182], [4, 1.4774], [5, 1.5103]]);
  const gd = new Map([[1, -2.5757], [3, -2.845], [4, -2.6628], [5, -2.5713]]);
  const errs = new Map([[1, 0.0146], [2, 0.0048], [3, 0.0097], [4, 0.0171], [5, 0.0122]]);
  const out = regularizeFormation(pts, (p) => p.id === 2, (p) => rel.get(p.id), (p) => gd.get(p.id), {
    depthError: (p) => errs.get(p.id),
    calibratedStageFallback: true,
    weight: (p) => (p.id === 2 ? 0.25 : 1),
  });
  assert.equal(out.templateId, "rows-3-2");
});

test("审查 45-1：只有一个人碰到舞台前边（或碰边但没还原到舞台外）时，后排中度交叠的前 3 后 2 仍是 rows-3-2", () => {
  const rel = new Map([[1, 1.8593], [2, 1.9055], [3, 1.9121], [4, 1.8813], [5, 1.822]]);
  const gd = new Map([[1, -3.2412], [2, -2.9761], [3, -2.9417], [4, -3.1093], [5, -3.4934]]);
  const err = new Map([[1, 0.0197], [2, 0.0084], [3, 0.0164], [4, 0.0084], [5, 0.0084]]);
  const ov = new Set([1, 5]);
  // 返工回归 4/7 的站位整体往前挪：33.06 时只有 3 号碰边，36 时 2、3 号碰边。
  for (const shift of [33.06, 36]) {
    const pts = [
      { id: 1, x: 50.94, y: 59.07 },
      { id: 2, x: 64.14, y: 64.89 },
      { id: 3, x: 19.24, y: 66.94 },
      { id: 4, x: 89.58, y: 60.88 },
      { id: 5, x: 71.76, y: 52.9 },
    ].map((p) => ({ ...p, y: Math.min(100, p.y + shift) }));
    const out = regularizeFormation(pts, undefined, (p) => rel.get(p.id), (p) => gd.get(p.id), {
      depthError: (p) => err.get(p.id),
      isOverlapped: (p) => ov.has(p.id),
      calibratedStageFallback: true,
      weight: (p) => (ov.has(p.id) ? 0.6 : 1),
    });
    assert.equal(out.templateId, "rows-3-2", `shift ${shift}`);
    // 实际入参形态：带不夹边坐标，只有最前面的 3 号还原到了舞台外（审查 47 建议 3）。
    const withMatchPoints = regularizeFormation(pts, undefined, (p) => rel.get(p.id), (p) => gd.get(p.id), {
      depthError: (p) => err.get(p.id),
      isOverlapped: (p) => ov.has(p.id),
      calibratedStageFallback: true,
      matchPoints: pts.map((p) => (p.id === 3 ? { x: p.x, y: 66.94 + shift } : { x: p.x, y: p.y })),
      weight: (p) => (ov.has(p.id) ? 0.6 : 1),
    });
    assert.equal(withMatchPoints.templateId, "rows-3-2", `shift ${shift} with matchPoints`);
  }
});

test("审查 45-1：squashedAgainstStageEdge 只在至少 2 个可靠的人贴同一条前后边且确实还原到舞台外时成立", () => {
  const raw = [{ x: 30, y: 0 }, { x: 50, y: 0 }, { x: 70, y: 40 }];
  assert.equal(squashedAgainstStageEdge(raw, [{ x: 30, y: -4 }, { x: 50, y: -6 }, { x: 70, y: 40 }], [1, 1, 1]), true);
  assert.equal(squashedAgainstStageEdge(raw, [{ x: 30, y: -4 }, { x: 50, y: -6 }, { x: 70, y: 40 }], [1, 0.25, 1]), false, "其中一个是没检测到的人");
  assert.equal(squashedAgainstStageEdge(raw, raw, [1, 1, 1]), false, "没有还原到舞台外");
  assert.equal(squashedAgainstStageEdge(raw, [{ x: 30, y: -4 }, { x: 50, y: 0 }, { x: 70, y: 40 }], [1, 1, 1]), false, "只有一个人还原到舞台外");
  const split = [{ x: 30, y: 0 }, { x: 50, y: 100 }];
  assert.equal(squashedAgainstStageEdge(split, [{ x: 30, y: -4 }, { x: 50, y: 104 }], [1, 1]), false, "一前一后不算同一条边");
});

test("审查 45-2：低机位标定下，消失线附近和另一侧的点不给投影，不夹边坐标限制在舞台外半个舞台以内", () => {
  // 梯形标定：远边 y = 400（x 700–1220），近边 y = 1000（x 200–1720）；消失线约在画面 y = 88。
  const calibration: StageCalibration = {
    calibrated: true,
    corners: [{ x: 700, y: 400 }, { x: 1220, y: 400 }, { x: 1720, y: 1000 }, { x: 200, y: 1000 }],
    sourceSize: { width: 1920, height: 1080 },
  };
  assert.deepEqual(calibratedStageProjection(960, 400, calibration), { x: 50, y: 0 });
  assert.ok(calibratedStageProjection(960, 380, calibration)!.y < 0, "远边外侧一点是负的");
  assert.equal(calibratedStageProjection(960, 88, calibration), null, "消失线上");
  assert.equal(calibratedStageProjection(960, 80, calibration), null, "越过消失线（原来会翻成 +6080）");
  assert.equal(calibratedStageProjection(960, 40, calibration), null);
  assert.equal(calibratedStageProjection(960, 400, null), null, "没有标定");
  // 标定对象被原地改过要重算，不能用旧缓存。
  const moved: StageCalibration = { ...calibration, corners: calibration.corners.map((corner) => ({ ...corner })) as StageCalibration["corners"] };
  assert.deepEqual(calibratedStageProjection(960, 1000, moved), { x: 50, y: 100 });
  moved.corners[2].y = 900;
  moved.corners[3].y = 900;
  assert.deepEqual(calibratedStageProjection(960, 900, moved), { x: 50, y: 100 });

  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 10; i += 1) {
    frames.push(makeFrame(i * 0.1, [
      { id: 1, x: 800, y: 700, h: 300 },
      { id: 2, x: 1100, y: 700, h: 300 },
      { id: 3, x: 960, y: 200, h: 90 },   // 真实投影 y ≈ -271
      { id: 4, x: 900, y: 60, h: 40 },    // 脚点在消失线另一侧
    ]));
  }
  const raw: FormationDancer[] = [
    { id: 1, name: "1", x: 39, y: 68 },
    { id: 2, name: "2", x: 61, y: 68 },
    { id: 3, name: "3", x: 50, y: 0 },
    { id: 4, name: "4", x: 45, y: 100 },
  ];
  const ts = frames.map((f) => f.timestamp);
  const seg = { representativeTime: 0.5, sourceFrameTimestamps: ts, positionFrameTimestamps: ts, dancers: raw };
  const out = unclampedStagePositionsForSegment(frames, seg, stageProjectorOf(calibration, null), raw, referenceHeights(frames));
  assert.equal(out[2].y, UNCLAMPED_STAGE_RANGE[0], "远处的人最多还原到下限，不是 -271");
  assert.deepEqual(out[3], { x: 45, y: 100 }, "消失线另一侧的人保留夹边站位");
  assert.deepEqual(out[0], { x: 39, y: 68 });
  for (const point of out) {
    assert.ok(point.y >= UNCLAMPED_STAGE_RANGE[0] && point.y <= UNCLAMPED_STAGE_RANGE[1]);
  }
});

test("审查 45-3：还原值和原始站位不是一个来源（没落在贴的那条边外侧）时保留原值，不把两套坐标混在一起", () => {
  // 原始站位来自手动标定：1 号在标定区左外侧，被夹成 x = 0。漏传标定时按画面比例算会得到 x ≈ 28.6，落在舞台里面。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 10; i += 1) {
    frames.push(makeFrame(i * 0.1, [{ id: 1, x: 550, y: 800, h: 300 }, { id: 2, x: 650, y: 800, h: 300 }]));
  }
  const raw: FormationDancer[] = [{ id: 1, name: "1", x: 0, y: 50 }, { id: 2, name: "2", x: 4.17, y: 50 }];
  const ts = frames.map((f) => f.timestamp);
  const seg = { representativeTime: 0.5, sourceFrameTimestamps: ts, positionFrameTimestamps: ts, dancers: raw };
  const tall = referenceHeights(frames);
  const mixed = unclampedStagePositionsForSegment(frames, seg, stageProjectorOf(null, null), raw, tall);
  assert.deepEqual(mixed[0], { x: 0, y: 50 }, "1 号不能跑到 2 号右边");
  const calibration: StageCalibration = {
    calibrated: true,
    corners: [{ x: 600, y: 500 }, { x: 1800, y: 500 }, { x: 1800, y: 1000 }, { x: 600, y: 1000 }],
    sourceSize: { width: 1920, height: 1080 },
  };
  const same = unclampedStagePositionsForSegment(frames, seg, stageProjectorOf(calibration, null), raw, tall);
  assert.ok(same[0].x < 0 && same[0].x < same[1].x, `用同一份标定时 1 号还原到舞台左外侧，got ${JSON.stringify(same)}`);
});

test("边缘单人浅间隔保留为迟滞备选", () => {
  const pts = [1, 2, 3, 4, 5].map((id) => ({ id, x: id * 10, y: 50 }));
  const split = rowCandidatesOf(pts, (p) => p.id === 1 ? 1.04 : 1);
  assert.deepEqual(split.candidates.find((c) => c.isPrimary)?.counts, [5]);
  assert.ok(split.candidates.some((c) => c.counts.join("-") === "1-4"));
});
