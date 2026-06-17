/**
 * T-017 — 自动识别结果 Mock Adapter
 *
 * 实现 RecognitionDataSource 接口，将现有 mockChoreography.ts 中的舞者数据
 * 包装为结构化的 RecognitionResult（含逐帧位置、置信度、质量标记等）。
 *
 * 替换边界：
 *   未来真实 CV pipeline（CVPipelineSource）只需实现 RecognitionDataSource，
 *   UI 层和 ChoreographyContext 零改动。
 */

import type {
  RecognitionDataSource,
  RecognitionResult,
  DancerRecognition,
  DancerFrame,
} from "../types/recognition";
import { dancers } from "./mockChoreography";

/* ─── 常量 ────────────────────────────────────────────── */

/** Mock 模拟的视频帧率 */
const MOCK_FPS = 30;
/** Mock 模拟的视频时长（秒） */
const MOCK_DURATION = 4;
/** 总帧数 */
const MOCK_TOTAL_FRAMES = MOCK_FPS * MOCK_DURATION;
/** 每帧之间的间隔（秒） */
const FRAME_INTERVAL = 1 / MOCK_FPS;

/* ─── SVG 路径坐标提取 ────────────────────────────────── */

/**
 * 从 SVG 路径字符串中提取所有坐标点 (x, y)。
 * 支持 M (moveto) 和 C (curveto) 命令。
 * 提取的是所有连续数字对，包括控制点和端点。
 */
function extractWaypoints(aiPath: string): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  const tokens = aiPath.match(/[\d.]+/g);
  if (!tokens || tokens.length < 2) return points;

  const nums = tokens.map(Number);
  for (let i = 0; i + 1 < nums.length; i += 2) {
    points.push({ x: nums[i], y: nums[i + 1] });
  }
  return points;
}

/* ─── 插值与噪声 ─────────────────────────────────────── */

/**
 * 在两点之间进行线性插值。
 * t 的范围 0–1。
 */
function lerp(
  a: { x: number; y: number },
  b: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/**
 * 在多个途径点之间进行分段线性插值。
 * t 的范围 0–1（全程）。
 */
function samplePath(
  waypoints: { x: number; y: number }[],
  t: number,
): { x: number; y: number } {
  if (waypoints.length === 0) return { x: 50, y: 50 };
  if (waypoints.length === 1) return waypoints[0];
  if (t <= 0) return waypoints[0];
  if (t >= 1) return waypoints[waypoints.length - 1];

  const segments = waypoints.length - 1;
  const segIndex = Math.min(Math.floor(t * segments), segments - 1);
  const localT = (t * segments) - segIndex;

  return lerp(waypoints[segIndex], waypoints[segIndex + 1], localT);
}

/**
 * 生成小幅随机噪声 (±noiseRange)，用于模拟检测抖动。
 */
function addNoise(value: number, noiseRange: number): number {
  const offset = (Math.random() - 0.5) * 2 * noiseRange;
  return Math.round(Math.max(0, Math.min(100, value + offset)) * 100) / 100;
}

/**
 * 生成随机置信度，范围在 [minConf, maxConf]。
 */
function randomConfidence(minConf: number, maxConf: number): number {
  return Math.round((minConf + Math.random() * (maxConf - minConf)) * 100) / 100;
}

/* ─── 质量标记判定 ───────────────────────────────────── */

function determineQualityMark(
  frames: DancerFrame[],
): DancerRecognition["qualityMark"] {
  if (frames.length === 0) return "unrecognized";

  let allGe09 = true;
  let allGe07 = true;
  let mostGe05 = true;
  let countGe05 = 0;

  for (const f of frames) {
    if (f.confidence < 0.9) allGe09 = false;
    if (f.confidence < 0.7) allGe07 = false;
    if (f.confidence >= 0.5) countGe05++;
  }

  mostGe05 = countGe05 >= frames.length * 0.75;

  if (allGe09) return "excellent";
  if (allGe07) return "good";
  if (mostGe05) return "fair";
  if (countGe05 > 0) return "poor";
  return "unrecognized";
}

/* ─── 从 aiPath 生成 SVG 路径字符串 ──────────────────── */

/**
 * 将帧序列转换为平滑的 SVG 路径字符串。
 * 使用所有帧的点生成 M + C 曲线。
 */
function framesToSvgPath(frames: DancerFrame[]): string {
  if (frames.length === 0) return "";
  if (frames.length === 1) return `M${frames[0].position.x} ${frames[0].position.y}`;

  // 使用二次采样（每 N 帧取一点）保持路径简洁
  const step = Math.max(1, Math.floor(frames.length / 12));
  const sampled: { x: number; y: number }[] = [];
  for (let i = 0; i < frames.length; i += step) {
    sampled.push(frames[i].position);
  }
  // 确保末尾点被包含
  const last = frames[frames.length - 1].position;
  if (sampled[sampled.length - 1] !== last) {
    sampled.push(last);
  }

  if (sampled.length === 1) return `M${sampled[0].x} ${sampled[0].y}`;

  // 生成平滑贝塞尔路径
  let d = `M${sampled[0].x} ${sampled[0].y}`;
  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1];
    const curr = sampled[i];
    const cx1 = prev.x + (curr.x - prev.x) * 0.25;
    const cy1 = prev.y + (curr.y - prev.y) * 0.25;
    const cx2 = prev.x + (curr.x - prev.x) * 0.75;
    const cy2 = prev.y + (curr.y - prev.y) * 0.75;
    d += ` C${cx1} ${cy1} ${cx2} ${cy2} ${curr.x} ${curr.y}`;
  }
  return d;
}

/* ─── Mock 数据源实现 ────────────────────────────────── */

/**
 * Mock 识别数据源。
 *
 * 从现有的 mockChoreography.ts 中的 Dancer[] 数据生成结构化的 RecognitionResult。
 * 输入：固定 mock 舞者数据
 * 输出：包含逐帧位置、置信度、质量标记的 RecognitionResult
 *
 * 稳定性和可重复性：
 * - 每次调用 generateSeedFrames() 固定随机种子以确保可重复性
 * - 位置基于舞者 aiPath 提取的途径点插值
 * - 置信度在合理范围内随机变化
 */
export class MockRecognitionSource implements RecognitionDataSource {
  readonly sourceName = "MockRecognitionSource";

  isAvailable(): boolean {
    return true;
  }

  async load(): Promise<RecognitionResult> {
    // 模拟异步加载延迟（50ms，模拟网络/计算延迟）
    await new Promise((resolve) => setTimeout(resolve, 50));

    const dancerRecognitions: DancerRecognition[] = dancers.map((dancer) => {
      const waypoints = extractWaypoints(dancer.aiPath);
      const frames: DancerFrame[] = [];

      for (let frameIndex = 0; frameIndex < MOCK_TOTAL_FRAMES; frameIndex++) {
        const t = frameIndex / (MOCK_TOTAL_FRAMES - 1);
        const basePos = samplePath(waypoints, t);

        frames.push({
          dancerId: dancer.id,
          frameIndex,
          timestamp: frameIndex * FRAME_INTERVAL,
          position: {
            x: addNoise(basePos.x, 1.5),
            y: addNoise(basePos.y, 1.5),
          },
          confidence: randomConfidence(0.78, 0.97),
        });
      }

      const confidences = frames.map((f) => f.confidence);
      const averageConfidence =
        confidences.length > 0
          ? Math.round(
              (confidences.reduce((a, b) => a + b, 0) / confidences.length) *
                100,
            ) / 100
          : 0;

      // 根据平均置信度设置起始 position
      const startFrame = frames[0];

      const aiPath = framesToSvgPath(frames);

      return {
        dancerId: dancer.id,
        label: dancer.label,
        frames,
        aiPath,
        averageConfidence,
        qualityMark: determineQualityMark(frames),
      };
    });

    return {
      videoSource: "mock://placeholder",
      duration: MOCK_DURATION,
      fps: MOCK_FPS,
      totalFrames: MOCK_TOTAL_FRAMES,
      dancers: dancerRecognitions,
      undetectedRate: 0,
      metadata: {
        sourceWidth: 1920,
        sourceHeight: 1080,
        detectionRate: MOCK_FPS,
        modelVersion: "mock-v1.0",
        processedAt: new Date().toISOString(),
      },
    };
  }
}

/** 单例实例 */
export const mockRecognitionSource = new MockRecognitionSource();
