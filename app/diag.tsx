/**
 * 诊断页（只在 diag 构建里出现，EXPO_PUBLIC_CHOREO_DIAG=1；分支 diag/ipad-coreml，不进 main）。
 * 第 1 步只读：列出并分享 App 缓存里现有的检测缓存（choreo-detect-*），不删、不改、不重新分析。
 * 第 2 步：同一视频、同一时刻、同一份输入缓冲，默认计算配置 vs 只用 CPU（可加 CPU+GPU）。
 * 第 3 步（只在第 2 步看不出问题时）：整段检测汇总，走正式检测函数，不写检测缓存。
 * 报告写到 Documents/choreo-diag/，再用系统分享发出去。
 */
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useVideoPicker } from "../src/hooks/useVideoPicker";
import { PROJECT_MEDIA_DIRECTORY } from "../src/services/projectVideoReference";

declare const require: (name: string) => unknown;

interface DiagModule {
  diagProbeFrames(request: Record<string, unknown>): Promise<Record<string, any>>;
  diagSummarizeWholeVideo(request: Record<string, unknown>): Promise<Record<string, any>>;
}

function diagModule(): DiagModule | null {
  try {
    const core = require("expo-modules-core") as { requireNativeModule?: (name: string) => DiagModule };
    return core.requireNativeModule?.("ChoreoPose") ?? null;
  } catch {
    return null;
  }
}

const PROBE_TIMES = [40, 105, 135, 160];

interface FileRow { name: string; uri: string; size: number; modified: number | null }

function listFiles(directory: Directory): FileRow[] {
  if (!directory.exists) return [];
  return directory.list().flatMap((entry) => entry instanceof File
    ? [{ name: entry.name, uri: entry.uri, size: entry.size ?? 0, modified: entry.modificationTime ?? null }]
    : []);
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function when(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString() : "?";
}

/** 只读：解析缓存 JSON，统计每帧框数，不改文件。 */
async function summarizeCache(file: File): Promise<string> {
  const stored = JSON.parse(await file.text()) as {
    key?: string; meta?: Record<string, unknown>; frames?: Array<{ t: number; d: unknown[] }>;
  };
  const frames = stored.frames ?? [];
  const histogram = new Map<number, number>();
  for (const frame of frames) histogram.set(frame.d.length, (histogram.get(frame.d.length) ?? 0) + 1);
  const at = (time: number) => {
    let best = frames[0];
    for (const frame of frames) if (Math.abs(frame.t - time) < Math.abs((best?.t ?? Infinity) - time)) best = frame;
    return best ? `${best.t.toFixed(2)}s:${best.d.length}框` : "-";
  };
  const meta = stored.meta ?? {};
  return [
    `视频：${String(stored.key ?? "?").split("/").pop()}`,
    `模型 ${String(meta.model ?? "?")}，检测耗时 ${Number(meta.processingTimeSeconds ?? NaN).toFixed(1)} 秒，${frames.length} 帧`,
    `每帧框数分布：${[...histogram.entries()].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n}框×${c}`).join("，")}`,
    `关键时刻：${PROBE_TIMES.map(at).join("，")}`,
  ].join("\n");
}

async function saveAndShare(name: string, report: unknown): Promise<string> {
  const directory = new Directory(Paths.document, "choreo-diag");
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, name);
  if (file.exists) file.delete();
  file.create();
  await file.write(JSON.stringify(report));
  await Sharing.shareAsync(file.uri, { mimeType: "application/json", dialogTitle: name });
  return file.uri;
}

function probeSummary(report: Record<string, any>): string {
  const lines: string[] = [];
  const device = report.device ?? {};
  lines.push(`设备 ${device.machine ?? "?"}，${device.os ?? "?"}`);
  for (const model of report.models ?? []) {
    lines.push(`模型加载 ${model.computeUnits}：${model.ok ? `${Math.round(model.loadMs)} 毫秒` : `失败 ${model.error}`}`);
  }
  for (const frame of report.frames ?? []) {
    const head = frame.label === "solid-114" ? "纯灰图" : `${Number(frame.timestamp ?? frame.requestedTime).toFixed(2)} 秒`;
    lines.push(`— ${head}`);
    for (const run of frame.runs ?? []) {
      if (run.error) { lines.push(`  ${run.computeUnits}：出错 ${run.error}`); continue; }
      const raw = run.raw ?? {};
      const jsCount = Array.isArray(run.boxes) ? run.boxes.length : "?";
      lines.push(`  ${run.computeUnits}：原始≥0.3 ${raw.rowsScoreAtLeast03 ?? "-"} 行，解析 ${run.swiftDecodedCount}，过滤后 ${run.afterScoreFilterCount}，JS 收到 ${jsCount}` +
        (raw.nonFiniteValues ? `，非数值 ${raw.nonFiniteValues}` : ""));
    }
  }
  return lines.join("\n");
}

export default function DiagScreen() {
  const [caches, setCaches] = useState<FileRow[]>([]);
  const [videos, setVideos] = useState<FileRow[]>([]);
  const [video, setVideo] = useState<FileRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const add = useCallback((text: string) => setLog((lines) => [...lines, text]), []);
  const { pickVideo } = useVideoPicker();

  const refresh = useCallback(() => {
    try {
      setCaches(listFiles(new Directory(Paths.cache)).filter((row) => row.name.startsWith("choreo-detect-")));
      const media = listFiles(new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY)).sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
      setVideos(media);
    } catch (error) {
      add(`列文件失败：${String(error)}`);
    }
  }, [add]);

  useEffect(() => { refresh(); }, [refresh]);

  // 删掉旧 App 重装后项目视频没了：用和正式导入同一条路径（同样的系统导出预设）从相册导入一份。
  const importVideo = () => run("导入视频", async () => {
    const result = await pickVideo();
    if (result.status !== "success") { add(`导入没成功：${result.status}`); return; }
    const info = result.videoInfo;
    refresh();
    setVideo({ name: info.uri.split("/").pop() ?? info.uri, uri: info.uri, size: info.fileSize ?? 0, modified: Date.now() });
    add(`已导入：${info.width ?? "?"}×${info.height ?? "?"}，${Number(info.duration).toFixed(1)} 秒，${mb(info.fileSize ?? 0)}`);
  });

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    try { await task(); } catch (error) { add(`${label} 出错：${String(error)}`); } finally { setBusy(null); }
  }, [add]);

  const probe = (units: string[]) => run("单帧对照", async () => {
    const module = diagModule();
    if (!module || !video) throw new Error("没有诊断模块或没选视频");
    const report = await module.diagProbeFrames({ uri: video.uri, times: PROBE_TIMES, computeUnits: units, solid: true });
    // A1.3：JS 这一层实际收到的框数也记进报告。
    for (const frame of report.frames ?? []) for (const r of frame.runs ?? []) r.jsReceivedCount = Array.isArray(r.boxes) ? r.boxes.length : null;
    report.videoFile = { name: video.name, size: video.size, modified: video.modified };
    add(probeSummary(report));
    await saveAndShare(`diag-frames-${units.join("-")}-${Date.now()}.json`, report);
  });

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>识别诊断（诊断包专用）</Text>
        <Text style={styles.note}>这一页只读取和对照，不会删除或覆盖已有的检测缓存，也不会重新分析项目。</Text>

        <Text style={styles.section}>第 1 步：导出现有检测缓存</Text>
        {caches.length === 0 ? <Text style={styles.note}>缓存目录里没有检测缓存（可能已被系统清理，或这次安装读不到原来的数据）。</Text> : null}
        {caches.map((row) => (
          <View key={row.uri} style={styles.row}>
            <Text style={styles.item}>{row.name}  {mb(row.size)}  {when(row.modified)}</Text>
            <View style={styles.buttons}>
              <Button label="看摘要" onPress={() => run("缓存摘要", async () => add(await summarizeCache(new File(row.uri))))} />
              <Button label="分享文件" onPress={() => run("分享缓存", () => Sharing.shareAsync(row.uri).then(() => undefined))} />
            </View>
          </View>
        ))}

        <Text style={styles.section}>第 2 步：选视频（项目里保存的视频，或从相册导入）</Text>
        <Button label="从相册导入 MASCARA" onPress={importVideo} />
        {videos.map((row) => (
          <Pressable key={row.uri} onPress={() => setVideo(row)} style={[styles.row, video?.uri === row.uri && styles.selected]}>
            <Text style={styles.item}>{row.name}  {mb(row.size)}  {when(row.modified)}</Text>
          </Pressable>
        ))}
        <View style={styles.buttons}>
          <Button label="对照：默认 / 只用 CPU" disabled={!video} onPress={() => probe(["all", "cpuOnly"])} />
          <Button label="再加 CPU+GPU" disabled={!video} onPress={() => probe(["all", "cpuOnly", "cpuAndGPU"])} />
        </View>

        <Text style={styles.section}>第 3 步（前两步看不出问题时才做）：整段检测汇总</Text>
        <Text style={styles.note}>要跑几分钟；只出统计，不写检测缓存。</Text>
        <Button label="整段检测汇总" disabled={!video} onPress={() => run("整段汇总", async () => {
          const module = diagModule();
          if (!module || !video) throw new Error("没有诊断模块或没选视频");
          const report = await module.diagSummarizeWholeVideo({ uri: video.uri });
          report.videoFile = { name: video.name, size: video.size, modified: video.modified };
          add(`整段：${JSON.stringify(report.countHistogram)}，耗时 ${Math.round(report.wallMs / 1000)} 秒`);
          await saveAndShare(`diag-video-${Date.now()}.json`, report);
        })} />

        {busy ? <View style={styles.row}><ActivityIndicator /><Text style={styles.item}>{busy}进行中…</Text></View> : null}
        {log.map((text, index) => <Text key={index} style={styles.log}>{text}</Text>)}
      </ScrollView>
    </SafeAreaView>
  );
}

function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.button, disabled && styles.disabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1020" },
  content: { padding: 16, gap: 10 },
  title: { color: "#fff", fontSize: 20, fontWeight: "700" },
  section: { color: "#9cc3ff", fontSize: 16, fontWeight: "600", marginTop: 12 },
  note: { color: "#aab", fontSize: 13 },
  row: { padding: 10, borderRadius: 8, backgroundColor: "#151b30", gap: 6, flexDirection: "column" },
  selected: { borderWidth: 2, borderColor: "#4f8cff" },
  item: { color: "#dde", fontSize: 13 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: { backgroundColor: "#2f5bd3", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8 },
  disabled: { opacity: 0.4 },
  buttonText: { color: "#fff", fontSize: 14 },
  log: { color: "#cfe", fontSize: 12, fontFamily: "Menlo" },
});
