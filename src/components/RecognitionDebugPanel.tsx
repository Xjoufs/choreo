/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-047G — CV 识别 Debug Overlay
 *
 * 在视频画面上叠加显示 raw MediaPipe keypoints（小圆点）、dancerId、confidence。
 * 仅 Web 端渲染有效；Native 端不渲染。
 *
 * T-047H — 增加 raw frame thumbnail 诊断区域
 * 显示 MediaPipe 实际输入的原始帧缩略图，带像素统计和异常检测。
 *
 * T-047I — 多人识别配置显示、canvas landmarks、三层分区、expectedPeople 诊断
 * - 显示 MediaPipe config（numPoses / thresholds / runningMode）
 * - 缩略图叠加 canvas raw landmarks 圆点
 * - 按 "Raw MediaPipe poses" / "Tracked dancers" / "Stage projection" 分区
 * - expectedPeople vs detected max 对比
 *
 * 坐标映射：
 *   归一化 keypoint (0–1) → videoRect 像素位置
 *   x_px = offsetX + kp.x * renderedW
 *   y_px = offsetY + kp.y * renderedH
 */

import { useMemo, useRef, useEffect, useState, useCallback } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import type {
  RecognitionResult,
  DancerFrame,
  FrameDebugSnapshot,
  CropTestResult,
} from "../types/recognition";
import { MP_CONFIG } from "../cv/demo/MediaPipeWebDirect";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VideoRect {
  renderedW: number;
  renderedH: number;
  offsetX: number;
  offsetY: number;
}

export interface RecognitionDebugPanelProps {
  recognitionResult: RecognitionResult | null;
  videoRect: VideoRect | null;
  currentTime: number;
  /** T-047H: Controlled from parent — hide/show the debug overlay */
  visible: boolean;
}

// ---------------------------------------------------------------------------
// Per-dancer color palette
// ---------------------------------------------------------------------------

const DANCER_COLORS = [
  "#ff4444", // red
  "#44aaff", // blue
  "#44ff44", // green
  "#ffaa44", // orange
  "#ff44ff", // magenta
  "#ffff44", // yellow
  "#44ffff", // cyan
  "#ff8844", // dark orange
];

function getDancerColor(dancerId: number): string {
  return DANCER_COLORS[(dancerId - 1) % DANCER_COLORS.length];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** T-047I: Canvas thumbnail dimensions */
const THUMB_W = 130;
const THUMB_H = 73;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * 在 dancer 的 frames 数组中查找最接近 currentTime 的帧。
 * 返回 null 如果该 dancer 无帧数据。
 */
function findClosestFrame(
  frames: DancerFrame[],
  time: number,
): DancerFrame | null {
  if (frames.length === 0) return null;
  let best = frames[0];
  let bestDist = Math.abs(best.timestamp - time);
  for (let i = 1; i < frames.length; i++) {
    const dist = Math.abs(frames[i].timestamp - time);
    if (dist < bestDist) {
      bestDist = dist;
      best = frames[i];
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Component: CanvasThumbnail  — 在 canvas 上绘制帧 + raw landmarks
// ---------------------------------------------------------------------------

/**
 * T-047I: 使用 HTML canvas 在缩略图上叠加绘制 raw landmarks 圆点。
 * 只在 Web 平台有效。
 */
function CanvasThumbnail({ snap }: { snap: FrameDebugSnapshot }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (!containerRef.current) return;

    const container = containerRef.current;
    const canvas = document.createElement("canvas");
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    canvas.style.width = "100%";
    canvas.style.height = `${THUMB_H}px`;
    canvas.style.display = "block";
    canvas.style.borderRadius = "4px";

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Use browser Image constructor (not React Native Image)
    const browserImg = new (window as any).Image();
    browserImg.onload = () => {
      // Draw frame image
      ctx.drawImage(browserImg, 0, 0, canvas.width, canvas.height);

      // Overlay landmarks if available
      if (snap.rawLandmarks && snap.rawLandmarks.length > 0) {
        for (let pIdx = 0; pIdx < snap.rawLandmarks.length; pIdx++) {
          const landmarks = snap.rawLandmarks[pIdx];
          const color = DANCER_COLORS[pIdx % DANCER_COLORS.length];

          // Draw keypoint dots
          for (const kp of landmarks) {
            const px = kp.x * canvas.width;
            const py = kp.y * canvas.height;
            const isVisible =
              kp.visibility === undefined || kp.visibility >= 0.5;

            ctx.beginPath();
            ctx.arc(px, py, isVisible ? 2.5 : 1.5, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.globalAlpha = isVisible ? 0.9 : 0.3;
            ctx.fill();
            ctx.globalAlpha = 1.0;

            if (isVisible) {
              ctx.strokeStyle = "rgba(255,255,255,0.6)";
              ctx.lineWidth = 0.5;
              ctx.stroke();
            }
          }

          // Draw pose index label
          ctx.fillStyle = color;
          ctx.font = "bold 9px monospace";
          ctx.fillText(`P${pIdx}`, 3, 11 + pIdx * 11);
        }
      }

      // Draw detection count
      if (snap.rawDetectionCount !== undefined) {
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.fillRect(canvas.width - 32, 0, 32, 16);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9px monospace";
        ctx.fillText(`N=${snap.rawDetectionCount}`, canvas.width - 30, 12);
      }
    };
    browserImg.onerror = () => {
      ctx.fillStyle = "#222";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#888";
      ctx.font = "10px monospace";
      ctx.fillText("err", 4, 16);
    };
    browserImg.src = snap.dataUrl;

    container.appendChild(canvas);

    return () => {
      if (container.contains(canvas)) {
        container.removeChild(canvas);
      }
    };
  }, [snap]);

  return (
    <View
      ref={containerRef as any}
      style={{ width: THUMB_W, height: THUMB_H, backgroundColor: "#111", borderRadius: 4 }}
    />
  );
}

// ---------------------------------------------------------------------------
// Component: ThumbnailCard — 带 canvas landmarks 的缩略图卡片
// ---------------------------------------------------------------------------

/** 单张缩略图卡片（T-047I: 使用 canvas 叠加 landmarks） */
function ThumbnailCard({
  snap,
  isDuplicate,
}: {
  snap: FrameDebugSnapshot;
  isDuplicate: boolean;
}) {
  // 异常检测
  const isBlackFrame =
    snap.averageBrightness !== undefined && snap.averageBrightness < 5;
  const isBlankFrame =
    snap.nonBlackPixelRatio !== undefined && snap.nonBlackPixelRatio < 0.03;
  const sizeMismatch =
    snap.canvasWidth !== snap.videoWidth ||
    snap.canvasHeight !== snap.videoHeight;

  const hasWarning = isBlackFrame || isBlankFrame || isDuplicate || sizeMismatch;

  // 警告文本
  const warnings: string[] = [];
  if (isBlackFrame) warnings.push("BLACK");
  if (isBlankFrame) warnings.push("BLANK");
  if (isDuplicate) warnings.push("DUP");
  if (sizeMismatch) warnings.push("SIZE");

  return (
    <View
      style={[
        styles.thumbnailCard,
        hasWarning && styles.thumbnailCardWarning,
      ]}
    >
      {/* T-047I: Canvas with frame + raw landmarks overlay */}
      <CanvasThumbnail snap={snap} />

      {/* 元数据 */}
      <View style={styles.thumbnailMeta}>
        <Text style={styles.thumbnailLabel}>
          F{snap.frameIndex}
        </Text>
        <Text style={styles.thumbnailLabel}>
          t={snap.timestamp.toFixed(1)}s
        </Text>
        <Text style={styles.thumbnailLabel}>
          {snap.canvasWidth}×{snap.canvasHeight}
        </Text>
        <Text style={styles.thumbnailLabel}>
          N={snap.rawDetectionCount ?? "?"}
        </Text>

        {/* 像素统计 */}
        {snap.averageBrightness !== undefined && (
          <Text style={styles.thumbnailStat}>
            B={snap.averageBrightness.toFixed(0)}
          </Text>
        )}
        {snap.nonBlackPixelRatio !== undefined && (
          <Text style={styles.thumbnailStat}>
            P={(snap.nonBlackPixelRatio * 100).toFixed(0)}%
          </Text>
        )}
      </View>

      {/* 警告标签 */}
      {warnings.length > 0 && (
        <View style={styles.warningBadgeContainer}>
          {warnings.map((w) => (
            <Text key={w} style={styles.warningBadge}>
              {w}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: ThumbnailStrip — 缩略图横向滚动条
// ---------------------------------------------------------------------------

/** 缩略图横向滚动条 */
function ThumbnailStrip({
  snapshots,
}: {
  snapshots: FrameDebugSnapshot[];
}) {
  // 检测重复帧：相同 checksum 视为重复
  const seenChecksums = new Set<string>();
  const duplicates = new Set<number>();

  for (let i = 0; i < snapshots.length; i++) {
    const cs = snapshots[i].checksum;
    if (cs && seenChecksums.has(cs)) {
      duplicates.add(i);
    }
    if (cs) {
      seenChecksums.add(cs);
    }
  }

  return (
    <View style={styles.thumbnailStrip}>
      <ScrollView horizontal showsHorizontalScrollIndicator={true}>
        {snapshots.map((snap, idx) => (
          <ThumbnailCard
            key={snap.frameIndex}
            snap={snap}
            isDuplicate={duplicates.has(idx)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: ConfigBar — MediaPipe 配置显示
// ---------------------------------------------------------------------------

/**
 * T-047I: 显示当前 MediaPipe 配置参数。
 * 从 MP_CONFIG 常量读取，确保与实际检测配置一致。
 */
function ConfigBar() {
  return (
    <View style={styles.configBar}>
      <Text style={styles.configTitle}>MediaPipe Config</Text>
      <View style={styles.configRow}>
        <Text style={styles.configLabel}>numPoses:</Text>
        <Text style={styles.configValue}>{MP_CONFIG.numPoses}</Text>
      </View>
      <View style={styles.configRow}>
        <Text style={styles.configLabel}>thresholds:</Text>
        <Text style={styles.configValue}>
          D={MP_CONFIG.minPoseDetectionConfidence} P={MP_CONFIG.minPosePresenceConfidence} T={MP_CONFIG.minTrackingConfidence}
        </Text>
      </View>
      <View style={styles.configRow}>
        <Text style={styles.configLabel}>runningMode:</Text>
        <Text style={styles.configValue}>{MP_CONFIG.runningMode}</Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: StatsBar — Raw detection 统计 + expectedPeople 对比
// ---------------------------------------------------------------------------

/**
 * T-047I: 显示 raw detection 统计和 expectedPeople 对比。
 */
function StatsBar({
  quality,
}: {
  quality: RecognitionResult["quality"];
}) {
  if (!quality) return null;

  const maxD = quality.maxDetectionsPerFrame;
  const avgD = quality.avgDetectionsPerFrame;
  const zeroF = quality.framesWithZeroDetections;
  const expectedPeople = quality.expectedPeople;
  const isUnderDetected =
    expectedPeople !== undefined && maxD < expectedPeople && maxD > 0;

  return (
    <View style={styles.statsBar}>
      <View style={styles.statsSection}>
        <Text style={styles.statsTitle}>Raw Detection Stats</Text>
        <Text style={styles.statsText}>
          max={maxD}  avg={avgD}  zero={zeroF}
        </Text>
      </View>
      <View style={styles.statsSection}>
        <Text style={styles.statsTitle}>Expected vs Detected</Text>
        <Text
          style={[
            styles.statsText,
            isUnderDetected && styles.statsTextWarning,
          ]}
        >
          expected={expectedPeople ?? "n/a"}  detected_max={maxD}
          {isUnderDetected ? " ⚠ under_detected" : ""}
        </Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: SectionHeader
// ---------------------------------------------------------------------------

function SectionHeader({ title, color }: { title: string; color: string }) {
  return (
    <View style={[styles.sectionHeader, { borderLeftColor: color }]}>
      <Text style={[styles.sectionHeaderText, { color }]}>{title}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: ThreeSectionPanel — 三层分区底部面板
// ---------------------------------------------------------------------------

/**
 * T-047I: 将 debug 内容分为三个区域显示。
 */
function ThreeSectionPanel({
  recognitionResult,
}: {
  recognitionResult: RecognitionResult | null;
}) {
  const snapshots = recognitionResult?.debugSnapshots ?? [];
  const quality = recognitionResult?.quality;
  const dancers = recognitionResult?.dancers ?? [];

  // 统计 tracked dancer 信息
  const trackedCount = dancers.length;
  const totalFrames = quality?.totalFrames ?? 0;
  const detFrames = quality?.framesWithDetections ?? 0;

  return (
    <View style={styles.threeSectionContainer}>
      {/* ── Section 1: Raw MediaPipe poses ──────────────────── */}
      <View style={styles.sectionBlock}>
        <SectionHeader title="Raw MediaPipe poses" color="#ff6666" />
        {snapshots.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={true}>
            {snapshots.map((snap, idx) => {
              const seenChecksums = new Set<string>();
              const dupSet = new Set<number>();
              const cs = snap.checksum;
              if (cs && seenChecksums.has(cs)) dupSet.add(idx);
              if (cs) seenChecksums.add(cs);

              return (
                <ThumbnailCard
                  key={snap.frameIndex}
                  snap={snap}
                  isDuplicate={dupSet.has(idx)}
                />
              );
            })}
          </ScrollView>
        ) : (
          <Text style={styles.noDataText}>No raw frame data</Text>
        )}

        {/* 配置栏嵌入 Raw 区 */}
        <ConfigBar />
        {quality && <StatsBar quality={quality} />}
      </View>

      {/* ── Section 2: Tracked dancers ──────────────────────── */}
      <View style={styles.sectionBlock}>
        <SectionHeader title="Tracked dancers" color="#44aaff" />
        <View style={styles.trackedInfo}>
          <Text style={styles.trackedLabel}>
            Tracked count: {trackedCount}
          </Text>
          <Text style={styles.trackedLabel}>
            Frames w/ detection: {detFrames}/{totalFrames}
          </Text>
          {trackedCount > 0 && (
            <View style={styles.dancerColorLegend}>
              {dancers.map((d) => {
                const color = getDancerColor(d.dancerId);
                const avg = d.averageConfidence;
                return (
                  <View key={d.dancerId} style={styles.dancerLegendRow}>
                    <View
                      style={[
                        styles.colorDot,
                        { backgroundColor: color },
                      ]}
                    />
                    <Text style={styles.dancerLegendText}>
                      D{d.dancerId} avg={avg.toFixed(2)} mark={d.qualityMark}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </View>

      {/* ── Section 3: Stage projection ─────────────────────── */}
      <View style={styles.sectionBlock}>
        <SectionHeader title="Stage projection" color="#44ff44" />
        <View style={styles.stageInfo}>
          <Text style={styles.stageLabel}>
            {trackedCount > 0
              ? `${trackedCount} dancer(s) mapped to stage 0-100 space`
              : "No stage projection data"}
          </Text>
          {quality && (
            <Text
              style={[
                styles.stageLabel,
                quality.status === "low_confidence" &&
                  styles.stageLabelWarning,
              ]}
            >
              Quality: {quality.status}
            </Text>
          )}
          {quality &&
            quality.warnings.map((w, i) => (
              <Text key={i} style={styles.stageWarning}>
                {w}
              </Text>
            ))}
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// T-047J: Crop test components
// ---------------------------------------------------------------------------

/**
 * T-047J: 绘制 crop 区域缩略图并叠加 landmark 圆点。
 * keypoints 存储在全局归一化坐标中，需要映射回 crop 局部
 * 坐标系才能在缩略图上正确定位。
 * 使用 HTML canvas，仅在 Web 平台生效。
 */
function CropCanvasThumbnail({ result }: { result: CropTestResult }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (!containerRef.current) return;

    const container = containerRef.current;
    const canvas = document.createElement("canvas");
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    canvas.style.width = "100%";
    canvas.style.height = `${THUMB_H}px`;
    canvas.style.display = "block";
    canvas.style.borderRadius = "4px";

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // 根据 crop 区域标签反推视频尺寸（已知固定比率）
    const region = result.region;
    const KNOWN_RATIOS: Record<string, { xR: number; yR: number; wR: number; hR: number }> = {
      centerStage: { xR: 0.15, yR: 0.20, wR: 0.70, hR: 0.70 },
      leftStage:   { xR: 0.00, yR: 0.20, wR: 0.55, hR: 0.70 },
      rightStage:  { xR: 0.45, yR: 0.20, wR: 0.55, hR: 0.70 },
    };
    const ratio = KNOWN_RATIOS[region.label];
    // 使用 region.w 推算更可靠（x=0 时无法用 x 推算）
    const videoW = ratio ? Math.round(region.w / ratio.wR) : region.w;
    const videoH = ratio ? Math.round(region.h / ratio.hR) : region.h;

    const browserImg = new (window as any).Image();
    browserImg.onload = () => {
      // Draw cropped frame
      ctx.drawImage(browserImg, 0, 0, canvas.width, canvas.height);

      // Overlay landmarks （需要从全局归一化逆映射回 crop 局部坐标）
      const persons = result.persons;
      for (let pIdx = 0; pIdx < persons.length; pIdx++) {
        const person = persons[pIdx];
        const color = DANCER_COLORS[pIdx % DANCER_COLORS.length];

        for (const kp of person.keypoints) {
          // 逆映射：全局归一化 → crop 局部像素 → canvas 像素
          // globalPx = kp.x * videoW
          // cropLocalPx = globalPx - region.x
          // canvasPx = cropLocalPx / region.w * canvas.width
          const localX = ((kp.x * videoW - region.x) / region.w) * canvas.width;
          const localY = ((kp.y * videoH - region.y) / region.h) * canvas.height;

          const isVisible = kp.visibility === undefined || kp.visibility >= 0.5;

          ctx.beginPath();
          ctx.arc(localX, localY, isVisible ? 2.5 : 1.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.globalAlpha = isVisible ? 0.9 : 0.3;
          ctx.fill();
          ctx.globalAlpha = 1.0;

          if (isVisible) {
            ctx.strokeStyle = "rgba(255,255,255,0.6)";
            ctx.lineWidth = 0.5;
            ctx.stroke();
          }
        }

        // Person index label
        ctx.fillStyle = color;
        ctx.font = "bold 9px monospace";
        ctx.fillText(`P${pIdx}`, 3, 11 + pIdx * 11);
      }
    };
    browserImg.onerror = () => {
      ctx.fillStyle = "#222";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#888";
      ctx.font = "10px monospace";
      ctx.fillText("err", 4, 16);
    };
    browserImg.src = result.thumbnailDataUrl;

    container.appendChild(canvas);
    return () => {
      if (container.contains(canvas)) container.removeChild(canvas);
    };
  }, [result]);

  return (
    <View
      ref={containerRef as any}
      style={{
        width: THUMB_W,
        height: THUMB_H,
        backgroundColor: "#111",
        borderRadius: 4,
      }}
    />
  );
}

/**
 * T-047J: 单个 crop 结果的缩略图卡片。
 */
function CropThumbnailCard({ result }: { result: CropTestResult }) {
  return (
    <View style={styles.cropCard}>
      <CropCanvasThumbnail result={result} />
      <View style={styles.cropMeta}>
        <Text style={styles.cropLabel}>{result.region.label}</Text>
        <Text style={styles.cropStat}>N={result.maxDetections}</Text>
        <Text style={styles.cropStat}>
          avg={result.avgConfidence.toFixed(2)}
        </Text>
        <Text style={styles.cropStat}>
          {result.region.x},{result.region.y} {result.region.w}×{result.region.h}
        </Text>
      </View>
    </View>
  );
}

/**
 * T-047J: Full frame vs Crop test 对比表。
 */
function CropComparisonTable({
  recognitionResult,
}: {
  recognitionResult: RecognitionResult;
}) {
  const fullFrameQuality = recognitionResult.quality;
  const cropTests = recognitionResult.cropTest;

  if (!fullFrameQuality || !cropTests || cropTests.length === 0) return null;

  // Full frame statistics
  const ffMax = fullFrameQuality.maxDetectionsPerFrame;
  const ffAvg = fullFrameQuality.avgDetectionsPerFrame;

  // Crop test merged (across all regions after dedup)
  const mergedPersons = cropTests.reduce(
    (sum, r) => sum + r.persons.length,
    0,
  );
  const mergedAvgConf =
    mergedPersons > 0
      ? cropTests.reduce(
          (sum, r) => sum + r.avgConfidence * r.persons.length,
          0,
        ) / mergedPersons
      : 0;

  // 检测提升比
  const detectionRatio =
    ffMax > 0 ? (mergedPersons / ffMax).toFixed(2) : "N/A";

  // T-073: 用 expectedPeople 代替硬编码 4
  const expected = fullFrameQuality.expectedPeople;
  const verdict =
    expected !== undefined
      ? mergedPersons >= expected
        ? `✅ ROI 有效 — crop 后检测到 ≥${expected} 人`
        : `⚠️ 检测不足 — crop 后 ${mergedPersons} 人，预期 ${expected} 人`
      : mergedPersons >= 4
        ? "✅ ROI 有效 — crop 后检测到 ≥4 人"
        : mergedPersons <= 2
          ? "⚠️ 建议转人工标点 — crop 后仍 ≤2 人"
          : "➖ 中等提升 — crop 后 3 人";

  return (
    <View style={styles.comparisonTable}>
      <Text style={styles.comparisonTitle}>Full frame vs Crop test</Text>

      {/* Header */}
      <View style={styles.comparisonRow}>
        <Text style={[styles.comparisonCell, styles.comparisonHeader]}>
          指标
        </Text>
        <Text style={[styles.comparisonCell, styles.comparisonHeader]}>
          Full Frame
        </Text>
        <Text style={[styles.comparisonCell, styles.comparisonHeader]}>
          Crop Test (合并)
        </Text>
      </View>

      {/* Max detections */}
      <View style={styles.comparisonRow}>
        <Text style={styles.comparisonCell}>Max 检测数</Text>
        <Text style={styles.comparisonCell}>{ffMax}</Text>
        <Text style={styles.comparisonCell}>{mergedPersons}</Text>
      </View>

      {/* Avg confidence */}
      <View style={styles.comparisonRow}>
        <Text style={styles.comparisonCell}>平均置信度</Text>
        <Text style={styles.comparisonCell}>{ffAvg.toFixed(3)}</Text>
        <Text style={styles.comparisonCell}>{mergedAvgConf.toFixed(3)}</Text>
      </View>

      {/* Detection ratio */}
      <View style={styles.comparisonRow}>
        <Text style={styles.comparisonCell}>提升比</Text>
        <Text style={styles.comparisonCell}>1.0x</Text>
        <Text style={styles.comparisonCell}>{detectionRatio}x</Text>
      </View>

      {/* Per-region breakdown */}
      <Text style={styles.perRegionTitle}>各区域明细</Text>
      {cropTests.map((r) => (
        <View key={r.region.label} style={styles.perRegionRow}>
          <Text style={styles.perRegionLabel}>{r.region.label}</Text>
          <Text style={styles.perRegionValue}>
            N={r.maxDetections}  avg={r.avgConfidence.toFixed(2)}
          </Text>
        </View>
      ))}

      {/* Verdict */}
      <Text style={styles.cropVerdict}>{verdict}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Component: RecognitionDebugPanel (main)
// ---------------------------------------------------------------------------

export default function RecognitionDebugPanel({
  recognitionResult,
  videoRect,
  currentTime,
  visible,
}: RecognitionDebugPanelProps) {
  console.log("[RecognitionDebugPanel render]", {
    snapshotCount: recognitionResult?.debugSnapshots?.length ?? 0,
    visible,
  });

  // T-047J: Crop test section visibility toggle
  const [showCropTest, setShowCropTest] = useState(false);
  const hasCropTest =
    recognitionResult?.cropTest !== undefined &&
    recognitionResult.cropTest.length > 0;
  const handleToggleCropTest = useCallback(() => {
    setShowCropTest((prev) => !prev);
  }, []);

  // ── Native 端不渲染 ─────────────────────────────────────────
  if (Platform.OS !== "web" || !visible) {
    return null;
  }

  // ── 计算当前帧的 debug 渲染元素 ─────────────────────────────
  const debugElements = useMemo(() => {
    if (!visible || !recognitionResult || !videoRect) return null;
    if (videoRect.renderedW <= 0 || videoRect.renderedH <= 0) return null;

    const elements: React.ReactNode[] = [];
    const { renderedW, renderedH, offsetX, offsetY } = videoRect;

    for (const dancer of recognitionResult.dancers) {
      const frame = findClosestFrame(dancer.frames, currentTime);
      if (!frame) continue;

      const color = getDancerColor(dancer.dancerId);

      // ── Raw keypoints ──────────────────────────────────────
      if (frame.rawKeypoints && frame.rawKeypoints.length > 0) {
        for (let k = 0; k < frame.rawKeypoints.length; k++) {
          const kp = frame.rawKeypoints[k];
          const px = offsetX + kp.x * renderedW;
          const py = offsetY + kp.y * renderedH;

          // 不可见关键点亮度和透明度降低
          const isVisible =
            kp.visibility === undefined || kp.visibility >= 0.5;
          const opacity = isVisible ? 0.9 : 0.25;
          const dotSize = isVisible ? 4 : 2;
          const borderColor = isVisible ? color : "#666";

          elements.push(
            <View
              key={`kp-${dancer.dancerId}-${k}`}
              style={[
                styles.keypointDot,
                {
                  left: px - dotSize / 2,
                  top: py - dotSize / 2,
                  width: dotSize,
                  height: dotSize,
                  borderRadius: dotSize / 2,
                  borderColor,
                  opacity,
                },
              ]}
            />,
          );
        }
      }

      // ── Dancer ID + confidence badge ──────────────────────
      const badgeX =
        frame.bbox
          ? offsetX + frame.bbox.x * renderedW
          : offsetX;
      const badgeY =
        frame.bbox
          ? offsetY + frame.bbox.y * renderedH - 22
          : offsetY;

      elements.push(
        <View
          key={`badge-${dancer.dancerId}`}
          style={[
            styles.badge,
            {
              left: Math.max(4, badgeX),
              top: Math.max(4, badgeY),
              backgroundColor: color,
            },
          ]}
        >
          <Text style={styles.badgeText}>
            D{dancer.dancerId} {frame.confidence.toFixed(2)}
          </Text>
        </View>,
      );

      // ── Bounding box ──────────────────────────────────────
      if (frame.bbox) {
        elements.push(
          <View
            key={`bbox-${dancer.dancerId}`}
            style={[
              styles.bbox,
              {
                left: offsetX + frame.bbox.x * renderedW,
                top: offsetY + frame.bbox.y * renderedH,
                width: frame.bbox.width * renderedW,
                height: frame.bbox.height * renderedH,
                borderColor: color,
              },
            ]}
          />,
        );
      }
    }

    if (elements.length === 0) {
      return (
        <View style={styles.noDataContainer}>
          <Text style={styles.noDataText}>No debug data available</Text>
        </View>
      );
    }

    return <>{elements}</>;
  }, [visible, recognitionResult, videoRect, currentTime]);

  // ── Three-section panel (replaces old thumbnail strip) ────────
  const threeSectionContent =
    visible && recognitionResult ? (
      <ThreeSectionPanel recognitionResult={recognitionResult} />
    ) : null;

  // ── T-047J: Crop test section (collapsible) ────────────────
  const cropTestContent =
    visible && recognitionResult && hasCropTest && showCropTest ? (
      <View style={styles.cropTestSection}>
        {/* Button bar inside crop test section */}
        <TouchableOpacity
          onPress={handleToggleCropTest}
          style={styles.cropTestButton}
        >
          <Text style={styles.cropTestButtonText}>
            ▼ 隐藏 Crop 实验
          </Text>
        </TouchableOpacity>

        {/* Crop thumbnails */}
        <Text style={styles.cropSectionTitle}>Crop 区域识别</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={true}>
          {recognitionResult.cropTest!.map((r) => (
            <CropThumbnailCard key={r.region.label} result={r} />
          ))}
        </ScrollView>

        {/* Comparison table */}
        <CropComparisonTable recognitionResult={recognitionResult} />
      </View>
    ) : null;

  // ── Crop test toggle button (when crop data exists but hidden) ─
  const cropTestToggleButton =
    visible && recognitionResult && hasCropTest && !showCropTest ? (
      <View style={styles.cropTestToggleRow}>
        <TouchableOpacity
          onPress={handleToggleCropTest}
          style={styles.cropTestButton}
        >
          <Text style={styles.cropTestButtonText}>
            🧪 运行 Crop 识别实验
          </Text>
        </TouchableOpacity>
      </View>
    ) : null;

  // ── Render ──────────────────────────────────────────────────
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {debugElements}
      {cropTestToggleButton}
      {cropTestContent}
      {threeSectionContent}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  keypointDot: {
    position: "absolute",
    borderWidth: 1.5,
  },
  badge: {
    position: "absolute",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
  },
  badgeText: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "700",
  },
  bbox: {
    position: "absolute",
    borderWidth: 1.5,
  },
  noDataContainer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  noDataText: {
    color: "rgba(255, 255, 255, 0.4)",
    fontSize: 12,
    fontWeight: "500",
  },
  // ── T-047H: Thumbnail strip ────────────────────────────────
  thumbnailStrip: {
    flexDirection: "row",
    gap: 8,
  },
  thumbnailCard: {
    width: THUMB_W,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.15)",
    overflow: "hidden",
    marginRight: 8,
  },
  thumbnailCardWarning: {
    borderColor: "#ff4444",
    borderWidth: 2,
  },
  thumbnailMeta: {
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  thumbnailLabel: {
    color: "#cccccc",
    fontSize: 9,
    lineHeight: 12,
    fontFamily: "monospace",
  },
  thumbnailStat: {
    color: "#88ccff",
    fontSize: 9,
    lineHeight: 12,
    fontFamily: "monospace",
  },
  warningBadgeContainer: {
    position: "absolute",
    top: 2,
    left: 2,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 2,
  },
  warningBadge: {
    backgroundColor: "rgba(255, 60, 60, 0.85)",
    color: "#ffffff",
    fontSize: 8,
    fontWeight: "800",
    paddingHorizontal: 3,
    paddingVertical: 1,
    borderRadius: 3,
    overflow: "hidden",
  },
  // ── T-047I: Config bar ─────────────────────────────────────
  configBar: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginTop: 4,
  },
  configTitle: {
    color: "#ffaa44",
    fontSize: 10,
    fontWeight: "700",
    marginBottom: 2,
  },
  configRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  configLabel: {
    color: "#aaaaaa",
    fontSize: 9,
    fontWeight: "600",
    fontFamily: "monospace",
  },
  configValue: {
    color: "#ffffff",
    fontSize: 9,
    fontFamily: "monospace",
  },
  // ── T-047I: Stats bar ──────────────────────────────────────
  statsBar: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginTop: 4,
  },
  statsSection: {
    marginBottom: 2,
  },
  statsTitle: {
    color: "#88ccff",
    fontSize: 9,
    fontWeight: "700",
  },
  statsText: {
    color: "#ffffff",
    fontSize: 9,
    fontFamily: "monospace",
  },
  statsTextWarning: {
    color: "#ffaa44",
    fontWeight: "700",
  },
  // ── T-047I: Three section panel ────────────────────────────
  threeSectionContainer: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "rgba(0, 0, 0, 0.82)",
    paddingVertical: 6,
    paddingHorizontal: 8,
    zIndex: 200,
    maxHeight: 260,
  },
  sectionBlock: {
    marginBottom: 6,
  },
  sectionHeader: {
    borderLeftWidth: 3,
    paddingLeft: 6,
    marginBottom: 4,
  },
  sectionHeaderText: {
    fontSize: 11,
    fontWeight: "800",
  },
  // ── Tracked dancers section ────────────────────────────────
  trackedInfo: {
    paddingLeft: 4,
  },
  trackedLabel: {
    color: "#cccccc",
    fontSize: 9,
    lineHeight: 14,
    fontFamily: "monospace",
  },
  dancerColorLegend: {
    marginTop: 2,
  },
  dancerLegendRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 1,
  },
  colorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dancerLegendText: {
    color: "#aaaacc",
    fontSize: 8,
    fontFamily: "monospace",
  },
  // ── Stage projection section ───────────────────────────────
  stageInfo: {
    paddingLeft: 4,
  },
  stageLabel: {
    color: "#cccccc",
    fontSize: 9,
    lineHeight: 14,
    fontFamily: "monospace",
  },
  stageLabelWarning: {
    color: "#ff8844",
    fontWeight: "700",
  },
  stageWarning: {
    color: "#ff6666",
    fontSize: 8,
    lineHeight: 12,
    fontFamily: "monospace",
    paddingLeft: 6,
  },
  // ── T-047J: Crop test section ──────────────────────────────
  cropTestSection: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: "rgba(10, 10, 30, 0.92)",
    paddingVertical: 8,
    paddingHorizontal: 10,
    zIndex: 300,
    maxHeight: 300,
  },
  cropTestToggleRow: {
    position: "absolute",
    top: 4,
    left: 8,
    zIndex: 150,
  },
  cropTestButton: {
    backgroundColor: "rgba(120, 60, 180, 0.85)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    alignSelf: "flex-start",
  },
  cropTestButtonText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
  },
  cropSectionTitle: {
    color: "#cc88ff",
    fontSize: 10,
    fontWeight: "700",
    marginTop: 6,
    marginBottom: 4,
  },
  cropCard: {
    width: THUMB_W,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(180, 120, 255, 0.3)",
    overflow: "hidden",
    marginRight: 8,
  },
  cropMeta: {
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  cropLabel: {
    color: "#cc88ff",
    fontSize: 9,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  cropStat: {
    color: "#cccccc",
    fontSize: 8,
    lineHeight: 11,
    fontFamily: "monospace",
  },
  // ── T-047J: Comparison table ───────────────────────────────
  comparisonTable: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 6,
    padding: 8,
    marginTop: 6,
  },
  comparisonTitle: {
    color: "#cc88ff",
    fontSize: 10,
    fontWeight: "700",
    marginBottom: 4,
  },
  comparisonRow: {
    flexDirection: "row",
    marginBottom: 2,
  },
  comparisonCell: {
    flex: 1,
    color: "#cccccc",
    fontSize: 9,
    fontFamily: "monospace",
  },
  comparisonHeader: {
    color: "#88ccff",
    fontWeight: "700",
  },
  perRegionTitle: {
    color: "#aaaaaa",
    fontSize: 9,
    fontWeight: "600",
    marginTop: 4,
    marginBottom: 2,
  },
  perRegionRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 1,
  },
  perRegionLabel: {
    color: "#cc88ff",
    fontSize: 8,
    fontFamily: "monospace",
  },
  perRegionValue: {
    color: "#cccccc",
    fontSize: 8,
    fontFamily: "monospace",
  },
  cropVerdict: {
    color: "#88ff88",
    fontSize: 9,
    fontWeight: "700",
    marginTop: 4,
    paddingTop: 3,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.15)",
  },
});
