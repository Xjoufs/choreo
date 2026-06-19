/**
 * T-027 — 姿态检测 Demo 统一入口
 *
 * 根据平台自动选择最佳方案：
 *   - Web: 使用 MediaPipeWebDirect（WASM 直接在浏览器运行）
 *   - iOS/Android (Expo Go): 使用 MediaPipeWebViewDemo（WebView 承载 WASM）
 *
 * 功能：
 *   1. 加载测试图片 → 单帧姿态检测
 *   2. 多人检测验证
 *   3. 输出关键点坐标到 console
 *   4. 记录并显示推理时间
 */

import React, { useEffect, useState, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Platform,
  SafeAreaView,
} from "react-native";
import MediaPipeWebViewDemo from "./MediaPipeWebViewDemo";
import { isWebDirectSupported } from "./MediaPipeWebDirect";
import type { BenchmarkResult, DemoStatus } from "./DemoTypes";

/* ─── 类型 ──────────────────────────────────────────── */

interface BenchLogEntry {
  timestamp: string;
  message: string;
  type: "info" | "result" | "error";
}

/* ─── 组件 ──────────────────────────────────────────── */

export const PoseDetectionDemo: React.FC = () => {
  const [platform, setPlatform] = useState<string>("");
  const [useWebView, setUseWebView] = useState<boolean>(true);
  const [benchResult, setBenchResult] = useState<BenchmarkResult | null>(null);
  const [status, setStatus] = useState<DemoStatus>("loading-model");
  const [logs, setLogs] = useState<BenchLogEntry[]>([]);

  const addLog = useCallback(
    (message: string, type: BenchLogEntry["type"] = "info") => {
      setLogs((prev) => [
        ...prev,
        { timestamp: new Date().toISOString().slice(11, 19), message, type },
      ]);
    },
    [],
  );

  // 确定运行平台
  useEffect(() => {
    const detectedPlatform = Platform.select({
      web: "web",
      ios: "ios (Expo Go)",
      android: "android (Expo Go)",
      default: "unknown",
    });
    setPlatform(detectedPlatform);

    // 判断是否可以用直接 WASM 方案
    const canUseDirect = Platform.OS === "web" && isWebDirectSupported();
    setUseWebView(!canUseDirect);

    addLog(
      `Platform: ${detectedPlatform} | Using: ${canUseDirect ? "Direct WASM" : "WebView WASM"}`,
      "info",
    );
    addLog(
      `MediaPipe Tasks Vision v0.10.35 | Model: pose_landmarker_lite (float16)`,
      "info",
    );
    addLog(`Test image: Unsplash dance group photo (800×600)`, "info");

    if (!canUseDirect) {
      addLog("WebView approach: loading WASM inside system browser engine...", "info");
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBenchmarkComplete = useCallback(
    (result: BenchmarkResult) => {
      setBenchResult(result);
      addLog(
        `✅ Benchmark complete: avg ${result.avgInferenceTimeMs.toFixed(1)}ms ` +
          `(min ${result.minInferenceTimeMs.toFixed(1)}ms / max ${result.maxInferenceTimeMs.toFixed(1)}ms) ` +
          `| ${result.personsDetected} person(s) detected`,
        "result",
      );
      addLog(`   Platform: ${result.platform} | SIMD: ${result.simdSupported}`, "info");
      console.log("[T-027 Benchmark]", JSON.stringify(result, null, 2));
      console.log("[T-027 Keypoints] → See WebView log for detailed keypoint output");
    },
    [addLog],
  );

  const handleStatusChange = useCallback(
    (s: DemoStatus, msg?: string) => {
      setStatus(s);
      if (msg) addLog(`Status: ${s} — ${msg}`, s === "error" ? "error" : "info");
    },
    [addLog],
  );

  /* ─── 渲染 ──────────────────────────────────────── */

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        {/* Header */}
        <Text style={styles.title}>T-027 Pose Detection Demo</Text>
        <Text style={styles.subtitle}>
          Platform: {platform} | Mode: {useWebView ? "WebView" : "Direct WASM"}
        </Text>

        {/* Status indicator */}
        <View style={styles.statusRow}>
          <StatusDot status={status} />
          <Text style={styles.statusLabel}>
            {status === "loading-model" && "Loading MediaPipe WASM..."}
            {status === "model-ready" && "Model ready, running detection..."}
            {status === "detecting" && "Running pose detection..."}
            {status === "done" && "Detection complete"}
            {status === "error" && "Detection failed"}
          </Text>
        </View>

        {/* Benchmark summary */}
        {benchResult && (
          <View style={styles.resultCard}>
            <Text style={styles.resultTitle}>Benchmark Summary</Text>
            <View style={styles.resultGrid}>
              <ResultItem label="Avg Time" value={`${benchResult.avgInferenceTimeMs.toFixed(1)}ms`} />
              <ResultItem label="Min / Max" value={`${benchResult.minInferenceTimeMs.toFixed(1)} / ${benchResult.maxInferenceTimeMs.toFixed(1)}ms`} />
              <ResultItem label="Persons" value={`${benchResult.personsDetected}`} />
              <ResultItem label="Iterations" value={`${benchResult.iterations}`} />
              <ResultItem label="Platform" value={benchResult.platform} />
              <ResultItem label="SIMD" value={benchResult.simdSupported ? "Yes" : "No"} />
            </View>
            <Text style={styles.resultModel}>{benchResult.modelVersion}</Text>
          </View>
        )}

        {/* Log */}
        <View style={styles.logSection}>
          <Text style={styles.logTitle}>Event Log</Text>
          <ScrollView style={styles.logScroll} nestedScrollEnabled>
            {logs.map((entry, i) => (
              <Text
                key={i}
                style={[
                  styles.logLine,
                  entry.type === "error" && styles.logError,
                  entry.type === "result" && styles.logResult,
                ]}
              >
                [{entry.timestamp}] {entry.message}
              </Text>
            ))}
          </ScrollView>
        </View>

        {/* Platform-specific demo */}
        {useWebView || Platform.OS !== "web" ? (
          <View style={styles.demoArea}>
            <MediaPipeWebViewDemo
              onBenchmarkComplete={handleBenchmarkComplete}
              onStatusChange={handleStatusChange}
            />
          </View>
        ) : (
          <View style={styles.webPlaceholder}>
            <Text style={styles.webPlaceholderText}>
              Web 端直接 MediaPipe 集成可用。
              打开开发者工具 Console 查看详细日志。
            </Text>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
};

/* ─── 子组件 ────────────────────────────────────────── */

function StatusDot({ status }: { status: DemoStatus }) {
  const colors: Record<DemoStatus, string> = {
    "loading-model": "#fdcb6e",
    "model-ready": "#00b894",
    detecting: "#74b9ff",
    done: "#00b894",
    error: "#e17055",
  };
  return (
    <View style={[styles.dot, { backgroundColor: colors[status] || "#636e72" }]} />
  );
}

function ResultItem({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.resultItem}>
      <Text style={styles.resultLabel}>{label}</Text>
      <Text style={styles.resultValue}>{value}</Text>
    </View>
  );
}

/* ─── 样式 ──────────────────────────────────────────── */

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#1a1a2e",
  },
  container: {
    flex: 1,
    padding: 12,
  },
  title: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#e0e0e0",
    marginBottom: 2,
  },
  subtitle: {
    fontSize: 11,
    color: "#636e72",
    marginBottom: 12,
    fontFamily: Platform.OS === "web" ? "monospace" : "Courier",
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 8,
  },
  statusLabel: {
    color: "#b2bec3",
    fontSize: 12,
  },
  resultCard: {
    backgroundColor: "#16213e",
    borderRadius: 8,
    padding: 12,
    marginBottom: 10,
  },
  resultTitle: {
    color: "#00cec9",
    fontSize: 13,
    fontWeight: "600",
    marginBottom: 8,
  },
  resultGrid: {
    gap: 4,
  },
  resultItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  resultLabel: {
    color: "#636e72",
    fontSize: 12,
  },
  resultValue: {
    color: "#dfe6e9",
    fontSize: 12,
    fontWeight: "600",
    fontFamily: Platform.OS === "web" ? "monospace" : "Courier",
  },
  resultModel: {
    color: "#636e72",
    fontSize: 10,
    marginTop: 6,
    textAlign: "center",
  },
  logSection: {
    flex: 1,
    backgroundColor: "#0f0f23",
    borderRadius: 6,
    padding: 8,
    marginBottom: 10,
    maxHeight: 150,
  },
  logTitle: {
    color: "#636e72",
    fontSize: 10,
    marginBottom: 4,
  },
  logScroll: {
    flex: 1,
  },
  logLine: {
    color: "#b2bec3",
    fontSize: 11,
    fontFamily: Platform.OS === "web" ? "monospace" : "Courier",
    lineHeight: 18,
  },
  logError: {
    color: "#e17055",
  },
  logResult: {
    color: "#00b894",
  },
  demoArea: {
    flex: 2,
    minHeight: 300,
    borderRadius: 8,
    overflow: "hidden",
  },
  webPlaceholder: {
    flex: 2,
    backgroundColor: "#16213e",
    borderRadius: 8,
    padding: 20,
    justifyContent: "center",
    alignItems: "center",
  },
  webPlaceholderText: {
    color: "#636e72",
    fontSize: 13,
    textAlign: "center",
    lineHeight: 20,
  },
});

export default PoseDetectionDemo;
