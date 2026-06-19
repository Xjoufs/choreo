/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-033 — 识别进度 UI 组件
 *
 * 显示 CV pipeline 的执行进度，包括阶段名称、进度条和数字。
 *
 * 与 CVPipelineSource.onProgress(stage, current, total) 配合使用：
 *
 * ```tsx
 * const [progress, setProgress] = useState({ stage: "idle", current: 0, total: 0 });
 *
 * <RecognitionProgress
 *   stage={progress.stage}
 *   current={progress.current}
 *   total={progress.total}
 * />
 * ```
 */

import { StyleSheet, Text, View } from "react-native";
import { TEAL, TEAL_DARK, LINE, MUTED } from "../constants/theme";

// ---------------------------------------------------------------------------
// Stage name mapping
// ---------------------------------------------------------------------------

const STAGE_LABELS: Record<string, string> = {
  idle: "就绪",
  extracting: "提取帧",
  detecting: "姿态检测",
  tracking: "追踪",
  assembling: "组装结果",
  complete: "完成",
};

function friendlyStageName(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

// ---------------------------------------------------------------------------
// ProgressBar
// ---------------------------------------------------------------------------

function ProgressBar({ current, total }: { current: number; total: number }) {
  const pct = total > 0 ? Math.min((current / total) * 100, 100) : 0;

  return (
    <View style={styles.barTrack}>
      <View style={[styles.barFill, { width: `${pct}%` as any }]} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// RecognitionProgress
// ---------------------------------------------------------------------------

export function RecognitionProgress({
  stage,
  current,
  total,
}: {
  stage: string;
  current: number;
  total: number;
}) {
  const label = friendlyStageName(stage);
  const showNumbers = stage !== "idle" && stage !== "complete";

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.stageLabel}>{label}</Text>
        {showNumbers && (
          <Text style={styles.counter}>
            {Math.min(current, total)}/{total}
          </Text>
        )}
      </View>
      <ProgressBar current={current} total={total} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  stageLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: TEAL_DARK,
  },
  counter: {
    fontSize: 11,
    fontWeight: "500",
    color: MUTED,
  },
  barTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: LINE,
    overflow: "hidden",
  },
  barFill: {
    height: "100%",
    borderRadius: 2,
    backgroundColor: TEAL,
  },
});
