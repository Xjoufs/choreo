/**
 * T-027 — MediaPipe WebView Demo (Expo Go 兼容方案)
 *
 * 使用 react-native-webview 加载内嵌 MediaPipe 运行器 HTML。
 * WebView 内部有完整浏览器引擎（WKWebView / Android WebView），
 * 支持 WASM，可以直接运行 @mediapipe/tasks-vision。
 *
 * 通信方式：postMessage（WebView → RN）
 *
 * 使用方式：
 *   在 Expo Go 中直接渲染此组件，传入测试图片后自动执行检测。
 */

import React, { useRef, useState, useCallback, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Platform,
} from "react-native";
import { WebView } from "react-native-webview";
import type { WebViewMessageEvent } from "react-native-webview";
import type {
  DemoStatus,
  BenchmarkResult,
} from "./DemoTypes";

/* ─── WebView HTML 资源 ───────────────────────────────── */

/**
 * 使用 source={{ html }} 内联 HTML，无需文件加载。
 * WebView 内部有完整浏览器引擎，支持 WASM。
 */
const MEDIAPIPE_RUNNER_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #1a1a2e;
      color: #e0e0e0;
      padding: 12px;
    }
    #status { 
      padding: 8px 12px;
      border-radius: 6px;
      margin-bottom: 10px;
      font-size: 13px;
      background: #16213e;
    }
    #log {
      background: #0f0f23;
      border-radius: 6px;
      padding: 8px;
      font-family: "SF Mono", "Fira Code", monospace;
      font-size: 11px;
      max-height: 200px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-all;
      line-height: 1.5;
    }
    #canvas-container {
      display: none;
      margin-top: 8px;
      border-radius: 8px;
      overflow: hidden;
      background: #000;
    }
    #output-canvas {
      width: 100%;
      display: block;
    }
    .badge {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 11px;
      margin-left: 4px;
    }
    .badge-ok { background: #00b894; color: #fff; }
    .badge-warn { background: #fdcb6e; color: #333; }
    .badge-err { background: #e17055; color: #fff; }
    .stats-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      margin: 8px 0;
    }
    .stat-card {
      background: #16213e;
      border-radius: 6px;
      padding: 8px 10px;
      text-align: center;
    }
    .stat-value {
      font-size: 18px;
      font-weight: bold;
      color: #00cec9;
    }
    .stat-label {
      font-size: 10px;
      color: #636e72;
      margin-top: 2px;
    }
  </style>
</head>
<body>
  <div id="status">⏳ Loading MediaPipe...</div>
  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-value" id="inference-time">--</div>
      <div class="stat-label">推理时间 (ms)</div>
    </div>
    <div class="stat-card">
      <div class="stat-value" id="persons-detected">--</div>
      <div class="stat-label">检测人数</div>
    </div>
  </div>
  <div id="log">[system] initializing...\n</div>
  <div id="canvas-container">
    <canvas id="output-canvas"></canvas>
  </div>

  <script type="module">
    const MODEL_ASSET_PATH = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
    const WASM_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm";
    const TEST_IMAGE_URL = "https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?w=800&h=600&fit=crop";

    const statusEl = document.getElementById("status");
    const logEl = document.getElementById("log");
    const infTimeEl = document.getElementById("inference-time");
    const personsEl = document.getElementById("persons-detected");
    const canvas = document.getElementById("output-canvas");
    const ctx = canvas.getContext("2d");

    let poseLandmarker = null;
    let isReady = false;

    function log(msg) {
      logEl.textContent += msg + "\n";
      logEl.scrollTop = logEl.scrollHeight;
    }

    function setStatus(text, type) {
      statusEl.textContent = text;
      statusEl.className = type ? \`badge badge-\${type}\` : "";
    }

    function sendToRN(message) {
      try {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(message));
        }
      } catch (e) {}
    }

    async function initMediaPipe() {
      log("[init] Loading @mediapipe/tasks-vision...");
      setStatus("⏳ Loading MediaPipe WASM...", "warn");
      sendToRN({ type: "status", status: "loading-model", message: "Loading WASM runtime" });

      try {
        const { FilesetResolver, PoseLandmarker } = await import(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/vision_bundle.mjs"
        );

        log("[init] Creating WASM fileset...");
        const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
        
        log("[init] Creating PoseLandmarker...");
        poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_ASSET_PATH,
            delegate: "GPU",
          },
          runningMode: "image",
          numPoses: 5,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });

        isReady = true;
        log("[init] \u2705 Model loaded successfully");
        setStatus("✅ Model Ready", "ok");
        sendToRN({ type: "status", status: "model-ready", message: "Model loaded" });
        
        await loadAndDetectImage();
      } catch (err) {
        log("[init] \u274c Error: " + err.message);
        setStatus("❌ Error: " + err.message, "err");
        sendToRN({ type: "error", message: err.message, stack: err.stack });
      }
    }

    async function loadAndDetectImage() {
      if (!isReady || !poseLandmarker) return;

      log("[detect] Loading test image...");
      setStatus("🔍 Loading test image...");
      sendToRN({ type: "status", status: "detecting", message: "Loading test image" });

      const img = new Image();
      img.crossOrigin = "anonymous";
      
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = TEST_IMAGE_URL;
      });

      log(\`[detect] Image loaded: \${img.width}x\${img.height}\`);

      canvas.width = img.width;
      canvas.height = img.height;
      document.getElementById("canvas-container").style.display = "block";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const WARMUP_RUNS = 2;
      const BENCHMARK_RUNS = 5;

      log("[bench] Warmup...");
      for (let i = 0; i < WARMUP_RUNS; i++) {
        poseLandmarker.detect(img);
      }

      let totalTime = 0;
      let lastResult = null;
      log("[bench] Running " + BENCHMARK_RUNS + " iterations...");
      
      for (let i = 0; i < BENCHMARK_RUNS; i++) {
        const start = performance.now();
        lastResult = poseLandmarker.detect(img);
        const elapsed = performance.now() - start;
        totalTime += elapsed;
        
        const personCount = lastResult.landmarks ? lastResult.landmarks.length : 0;
        log(\`[bench]  Run \${i + 1}: \${elapsed.toFixed(1)}ms, persons: \${personCount}\`);
        sendToRN({ 
          type: "benchmark", 
          data: { 
            run: i + 1, 
            inferenceTimeMs: Math.round(elapsed * 10) / 10,
            personsDetected: personCount 
          } 
        });
      }

      const avgTime = totalTime / BENCHMARK_RUNS;
      log(\`[bench]  \u23f1 Average: \${avgTime.toFixed(1)}ms\`);
      infTimeEl.textContent = avgTime.toFixed(1) + "ms";

      if (lastResult && lastResult.landmarks) {
        const personCount = lastResult.landmarks.length;
        personsEl.textContent = personCount;
        log(\`[result] \u2705 Detected \${personCount} person(s)\`);
        
        drawPoseOverlay(lastResult.landmarks, img.width, img.height);
        
        const keypointSummary = lastResult.landmarks.map((landmarks, pIdx) => ({
          person: pIdx,
          ankles: {
            left: { x: landmarks[27]?.x, y: landmarks[27]?.y, visibility: landmarks[27]?.visibility },
            right: { x: landmarks[28]?.x, y: landmarks[28]?.y, visibility: landmarks[28]?.visibility },
          },
          hips: {
            left: { x: landmarks[23]?.x, y: landmarks[23]?.y },
            right: { x: landmarks[24]?.x, y: landmarks[24]?.y },
          },
          hipCenter: {
            x: ((landmarks[23]?.x || 0) + (landmarks[24]?.x || 0)) / 2,
            y: ((landmarks[23]?.y || 0) + (landmarks[24]?.y || 0)) / 2,
          },
        }));
        
        console.log("[T-027 Keypoints Summary]", JSON.stringify(keypointSummary, null, 2));

        sendToRN({
          type: "result",
          data: {
            persons: lastResult.landmarks.map((landmarks) => ({
              keypoints: landmarks.map((lm) => ({
                x: lm.x, y: lm.y, z: lm.z, visibility: lm.visibility,
              })),
              score: landmarks.reduce((s, lm) => s + lm.visibility, 0) / landmarks.length,
            })),
            inferenceTimeMs: Math.round(avgTime * 10) / 10,
            imageWidth: img.width,
            imageHeight: img.height,
          },
        });
        
        setStatus(\`\u2705 Done \u2014 \${personCount} person(s)\`, "ok");
        sendToRN({ type: "status", status: "done", message: \`Detected \${personCount} persons\` });
      } else {
        log("[result] \u26a0️ No landmarks detected");
        personsEl.textContent = "0";
        setStatus("⚠️ No persons detected", "warn");
      }
    }

    const POSE_CONNECTIONS = [
      [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8],
      [9, 10], [11, 12], [11, 23], [12, 24], [23, 24],
      [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
      [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
      [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],
      [24, 26], [26, 28], [28, 30], [28, 32], [30, 32],
      [23, 24], [11, 24], [12, 23],
    ];

    const COLORS = [
      "#FF6B6B", "#4ECDC4", "#45B7D1", "#96CEB4", "#FFEAA7",
      "#DDA0DD", "#98D8C8", "#F7DC6F", "#BB8FCE", "#85C1E9",
    ];

    function drawPoseOverlay(landmarksList, imgWidth, imgHeight) {
      landmarksList.forEach((landmarks, personIdx) => {
        const color = COLORS[personIdx % COLORS.length];
        
        POSE_CONNECTIONS.forEach(([i, j]) => {
          const pt1 = landmarks[i];
          const pt2 = landmarks[j];
          if (!pt1 || !pt2) return;
          if (pt1.visibility < 0.3 || pt2.visibility < 0.3) return;
          
          ctx.beginPath();
          ctx.moveTo(pt1.x * imgWidth, pt1.y * imgHeight);
          ctx.lineTo(pt2.x * imgWidth, pt2.y * imgHeight);
          ctx.strokeStyle = color;
          ctx.lineWidth = 3;
          ctx.stroke();
        });

        landmarks.forEach((lm) => {
          if (lm.visibility < 0.3) return;
          ctx.beginPath();
          ctx.arc(lm.x * imgWidth, lm.y * imgHeight, 4, 0, 2 * Math.PI);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        });
      });
    }

    initMediaPipe().catch((err) => {
      log("[fatal] " + err.message);
      setStatus("❌ Fatal: " + err.message, "err");
      sendToRN({ type: "error", message: err.message, stack: err.stack });
    });
  <\/script>
</body>
</html>`;

/* ─── Props ──────────────────────────────────────────── */

interface MediaPipeWebViewDemoProps {
  /** 检测完成后回调 */
  onBenchmarkComplete?: (result: BenchmarkResult) => void;
  /** 实时状态回调 */
  onStatusChange?: (status: DemoStatus, message?: string) => void;
}

/* ─── 组件 ──────────────────────────────────────────── */

export const MediaPipeWebViewDemo: React.FC<MediaPipeWebViewDemoProps> = ({
  onBenchmarkComplete,
  onStatusChange,
}) => {
  const webViewRef = useRef<WebView>(null);
  const [status, setStatus] = useState<DemoStatus>("loading-model");
  const [message, setMessage] = useState("Initializing WebView...");
  const [inferenceTime, setInferenceTime] = useState<number | null>(null);
  const [personsDetected, setPersonsDetected] = useState<number | null>(null);
  const [benchmarkRuns, setBenchmarkRuns] = useState<
    { run: number; time: number; persons: number }[]
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const updateStatus = useCallback(
    (s: DemoStatus, msg?: string) => {
      setStatus(s);
      if (msg) setMessage(msg);
      onStatusChange?.(s, msg);
    },
    [onStatusChange],
  );

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const data = JSON.parse(event.nativeEvent.data);
        switch (data.type) {
          case "status":
            updateStatus(data.status, data.message);
            break;

          case "benchmark":
            setBenchmarkRuns((prev) => [
              ...prev,
              {
                run: data.data.run,
                time: data.data.inferenceTimeMs,
                persons: data.data.personsDetected,
              },
            ]);
            break;

          case "result":
            setInferenceTime(data.data.inferenceTimeMs);
            setPersonsDetected(data.data.persons.length);
            updateStatus("done");
            break;

          case "performance":
            setLog((prev) => [
              ...prev,
              `SIMD supported: ${data.data.simdSupported}`,
              `WASM loaded: ${data.data.wasmLoaded}`,
            ]);
            break;

          case "error":
            setError(data.message);
            updateStatus("error", data.message);
            break;
        }
      } catch (e) {
        // 非 JSON 消息忽略
      }
    },
    [updateStatus],
  );

  // 当 benchmark 跑完 5 次后触发完成回调
  useEffect(() => {
    if (benchmarkRuns.length === 5) {
      const times = benchmarkRuns.map((r) => r.time);
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      const min = Math.min(...times);
      const max = Math.max(...times);
      const lastPersons = benchmarkRuns[benchmarkRuns.length - 1].persons;

      onBenchmarkComplete?.({
        iterations: 5,
        avgInferenceTimeMs: avg,
        minInferenceTimeMs: min,
        maxInferenceTimeMs: max,
        personsDetected: lastPersons,
        platform: "webview",
        simdSupported: true, // WebView 内部支持
        modelVersion: "pose_landmarker_lite (float16)",
      });
    }
  }, [benchmarkRuns, onBenchmarkComplete]);

  /* ─── 渲染 ──────────────────────────────────────── */

  return (
    <View style={styles.container}>
      {/* 状态栏 */}
      <View style={styles.statusBar}>
        <StatusBadge status={status} />
        <Text style={styles.statusText}>{message}</Text>
      </View>

      {/* 性能数据 */}
      <View style={styles.statsRow}>
        <StatCard
          label="推理时间"
          value={
            inferenceTime !== null
              ? `${inferenceTime.toFixed(1)}ms`
              : "⏳"
          }
        />
        <StatCard
          label="检测人数"
          value={
            personsDetected !== null
              ? `${personsDetected}`
              : "⏳"
          }
        />
      </View>

      {/* Benchmark 明细 */}
      {benchmarkRuns.length > 0 && (
        <ScrollView style={styles.logContainer}>
          <Text style={styles.logTitle}>Benchmark Runs</Text>
          {benchmarkRuns.map((run) => (
            <Text key={run.run} style={styles.logLine}>
              Run {run.run}: {run.time.toFixed(1)}ms / {run.persons} person(s)
            </Text>
          ))}
          {benchmarkRuns.length === 5 && (
            <Text style={styles.logLineComplete}>
              ✅ Average:{" "}
              {(
                benchmarkRuns.reduce((a, r) => a + r.time, 0) /
                benchmarkRuns.length
              ).toFixed(1)}
              ms
            </Text>
          )}
        </ScrollView>
      )}

      {/* Error */}
      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>❌ {error}</Text>
        </View>
      )}

      {/* WebView (hidden if error) */}
      {!error && (
        <View style={styles.webviewContainer}>
          <WebView
            ref={webViewRef}
            source={{ html: MEDIAPIPE_RUNNER_HTML }}
            onMessage={handleMessage}
            javaScriptEnabled={true}
            domStorageEnabled={true}
            style={styles.webview}
            originWhitelist={["*"]}
            onError={(syntheticEvent) => {
              const { description } = syntheticEvent.nativeEvent;
              setError(description);
              updateStatus("error", description);
            }}
          />
        </View>
      )}
    </View>
  );
};

/* ─── 子组件 ────────────────────────────────────────── */

function StatusBadge({ status }: { status: DemoStatus }) {
  const colors: Record<DemoStatus, string> = {
    "loading-model": "#fdcb6e",
    "model-ready": "#00b894",
    detecting: "#74b9ff",
    done: "#00b894",
    error: "#e17055",
  };
  return (
    <View style={[styles.badge, { backgroundColor: colors[status] || "#636e72" }]}>
      <Text style={styles.badgeText}>
        {status === "loading-model" && "⏳"}
        {status === "model-ready" && "✅"}
        {status === "detecting" && "🔍"}
        {status === "done" && "✅"}
        {status === "error" && "❌"}{" "}
        {status}
      </Text>
    </View>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.statCard}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

/* ─── 样式 ──────────────────────────────────────────── */

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#1a1a2e",
    padding: 12,
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  statusText: {
    color: "#e0e0e0",
    fontSize: 13,
    marginLeft: 8,
    flex: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
  },
  badgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "600",
  },
  statsRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8,
  },
  statCard: {
    flex: 1,
    backgroundColor: "#16213e",
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
  },
  statValue: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#00cec9",
  },
  statLabel: {
    fontSize: 10,
    color: "#636e72",
    marginTop: 2,
  },
  logContainer: {
    backgroundColor: "#0f0f23",
    borderRadius: 6,
    padding: 8,
    maxHeight: 120,
    marginBottom: 8,
  },
  logTitle: {
    color: "#00cec9",
    fontSize: 11,
    fontWeight: "600",
    marginBottom: 4,
  },
  logLine: {
    color: "#b2bec3",
    fontSize: 11,
    fontFamily: Platform.OS === "web" ? "monospace" : "Courier",
    lineHeight: 18,
  },
  logLineComplete: {
    color: "#00b894",
    fontSize: 12,
    fontWeight: "600",
    fontFamily: Platform.OS === "web" ? "monospace" : "Courier",
    lineHeight: 20,
  },
  errorBox: {
    backgroundColor: "#6c2a1a",
    borderRadius: 6,
    padding: 12,
  },
  errorText: {
    color: "#e17055",
    fontSize: 12,
  },
  webviewContainer: {
    flex: 1,
    borderRadius: 8,
    overflow: "hidden",
  },
  webview: {
    flex: 1,
    backgroundColor: "transparent",
  },
});

export default MediaPipeWebViewDemo;
