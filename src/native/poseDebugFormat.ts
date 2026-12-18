/**
 * Temporary: formats the native PoseDebugRecorder snapshot into the single-line
 * debug strip shown at the top of the analysis screen (EXPO_PUBLIC_CHOREO_DEBUG=1).
 */

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Rec : {};
}

function num(value: unknown, digits = 2): string {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(digits);
  if (typeof value === "string") return value;
  return "—";
}

export function formatPoseDebugLine(snapshot: unknown): string {
  const root = rec(snapshot);
  if (Object.keys(root).length === 0) return "调试：还没有分析记录（开始一次视频分析后显示）";

  const parts: string[] = [];
  const model = rec(root.model);
  const device = rec(root.device);
  if (device.machine) parts.push(`${String(device.machine)}`);

  if (model.status === "loaded") {
    parts.push(
      `模型 ok ${String(model.summary ?? "?")} · 权重 ${num(model.weightBytes, 0)} B · 加载 ${num(model.loadMilliseconds, 0)}ms`,
    );
  } else if (model.status === "failed") {
    parts.push(`模型加载失败：${String(model.error ?? "")} [${String(model.errorDomain ?? "")} ${num(model.errorCode, 0)}] ${String(model.errorDetail ?? "")} ${String(model.underlying ?? "")}`.trim());
  } else {
    parts.push(`模型 ${String(model.status ?? "?")}`);
  }

  const frame = rec(root.lastFrame);
  if (Object.keys(frame).length > 0) {
    const stats = rec(root.forwardStats);
    const done = root.finished === "ok" ? " 完成" : root.finished === "failed" ? " 失败" : "";
    parts.push(
      `帧 ${num(frame.frameIndex, 0)}/${num(root.expectedFrameCount, 0)}${done} · 前向 ${num(frame.forwardMilliseconds, 1)}ms（均 ${num(stats.meanMilliseconds, 1)}）· 输出 ${String(frame.outputShape ?? "?")}`,
    );
    const range = frame.personScoreMin === null || frame.personScoreMin === undefined
      ? "无"
      : `${num(frame.personScoreMin, 3)}–${num(frame.personScoreMax, 3)}`;
    parts.push(`人数 ${num(frame.personCount, 0)}（≥${num(frame.personThreshold, 2)}）分数 ${range} · 候选 ${num(frame.rawCandidateCount, 0)}`);
    const rows = Array.isArray(frame.firstRows) ? frame.firstRows : [];
    rows.forEach((row, index) => {
      const values = Array.isArray(row) ? row.map((value) => num(value, 3)) : [];
      const box = values.slice(0, 6).join(" ");
      const kps = [0, 1, 2].map((k) => values.slice(6 + k * 3, 9 + k * 3).join(" ")).filter(Boolean);
      parts.push(`r${index} [${box} | ${kps.join(" | ")}]`);
    });
  } else if (model.status === "loaded") {
    parts.push(`帧 0/${num(root.expectedFrameCount, 0)} 等待第一帧…`);
  }

  if (typeof root.analysisError === "string" && root.analysisError) {
    parts.push(`分析错误：${root.analysisError}`);
  }
  return parts.join(" │ ");
}

export function poseDebugFilePath(snapshot: unknown): string | null {
  const path = rec(snapshot).filePath;
  return typeof path === "string" && path.length > 0 ? path : null;
}
