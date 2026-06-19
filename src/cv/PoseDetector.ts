/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-029 — PoseDetector：对 VideoFrame[] 逐帧运行 MediaPipe Pose 姿态检测
 *
 * 架构：
 *   PoseDetector 内部不直接拥有 WebView（纯 TS 类），而是通过 setPostMessage 和
 *   handleMessage 桥接到一个由调用方渲染的隐藏 WebView。
 *
 * 使用方式：
 *   ```tsx
 *   import { PoseDetector, POSE_DETECTOR_HTML } from "../cv";
 *
 *   const detector = new PoseDetector({ maxPoses: 3 });
 *
 *   // 在组件中渲染隐藏 WebView
 *   <View style={{ height: 0, overflow: "hidden" }}>
 *     <WebView
 *       source={{ html: POSE_DETECTOR_HTML }}
 *       onMessage={(e) => detector.handleMessage(e.nativeEvent.data)}
 *     />
 *   </View>
 *   detector.setPostMessage((data) => webViewRef.current?.postMessage(data));
 *
 *   // 执行检测
 *   const results = await detector.detectFrames(frames, onProgress);
 *   ```
 */

import type {
  VideoFrame,
  PoseKeypoint,
  PersonKeypoints,
  FramePose,
  PoseDetectorConfig,
  PoseDetectionProgressCallback,
} from "./types";

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_POSE_CONFIG: Required<PoseDetectorConfig> = {
  maxPoses: 5,
  minDetectionConfidence: 0.5,
  minTrackingConfidence: 0.5,
  detectionTimeoutMs: 10000,
};

// ---------------------------------------------------------------------------
// WebView HTML runner
// ---------------------------------------------------------------------------

/**
 * PoseDetector WebView runner HTML。
 *
 * 内联 MediaPipe Tasks Vision WASM 运行时，通过 postMessage 与 React Native 通信。
 * 无 UI — 所有渲染/样式均为最小占位，WebView 以 0 高度隐藏。
 *
 * 协议（RN → WebView）：
 *   { type: "init", config: { maxPoses, minDetectionConfidence, minTrackingConfidence } }
 *   { type: "detect", frameIndex, imageBase64, timestamp }
 *
 * 协议（WebView → RN）：
 *   { type: "html-loaded" }
 *   { type: "ready" }
 *   { type: "result", frameIndex, timestamp, persons: [...] }
 *   { type: "error", frameIndex, message }
 */
export const POSE_DETECTOR_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
</head>
<body>
<script type="module">
const MODEL_ASSET_PATH = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const WASM_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm";

let poseLandmarker = null;
let isReady = false;
let config = null;

// ---- PostMessage helpers ----

function sendToRN(msg) {
  try {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  } catch (e) {
    // Silently fail — not in WebView context
  }
}

// ---- Incoming message from React Native ----

function handleRNMessage(e) {
  var msg;
  try {
    msg = JSON.parse(e.data);
  } catch (_) {
    return;
  }

  switch (msg.type) {
    case "init":
      initPoseLandmarker(msg.config);
      break;
    case "detect":
      runDetection(msg.frameIndex, msg.imageBase64, msg.timestamp);
      break;
  }
}

// react-native-webview dispatches messages on document
document.addEventListener("message", handleRNMessage);
window.addEventListener("message", handleRNMessage);

// ---- MediaPipe initialization ----

async function initPoseLandmarker(cfg) {
  config = cfg;
  sendToRN({ type: "status", message: "Loading MediaPipe WASM runtime" });

  try {
    var mod = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/vision_bundle.mjs");
    var vision = await mod.FilesetResolver.forVisionTasks(WASM_CDN);

    poseLandmarker = await mod.PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_ASSET_PATH,
        delegate: "GPU"
      },
      runningMode: "image",
      numPoses: (config && config.maxPoses) || 5,
      minPoseDetectionConfidence: (config && config.minDetectionConfidence) || 0.5,
      minPosePresenceConfidence: (config && config.minDetectionConfidence) || 0.5,
      minTrackingConfidence: (config && config.minTrackingConfidence) || 0.5
    });

    isReady = true;
    sendToRN({ type: "ready" });
  } catch (err) {
    sendToRN({
      type: "error",
      frameIndex: -1,
      message: "Failed to initialize MediaPipe: " + (err.message || String(err))
    });
  }
}

// ---- Frame detection ----

async function runDetection(frameIndex, imageBase64, timestamp) {
  if (!isReady || !poseLandmarker) {
    sendToRN({
      type: "error",
      frameIndex: frameIndex,
      message: "PoseLandmarker not initialized"
    });
    return;
  }

  try {
    var img = new Image();
    var imageLoaded = new Promise(function (resolve, reject) {
      img.onload = resolve;
      img.onerror = function () {
        reject(new Error("Failed to decode image for frame " + frameIndex));
      };
    });
    img.src = "data:image/jpeg;base64," + imageBase64;

    await imageLoaded;

    var result = poseLandmarker.detect(img);
    var persons = [];

    if (result && result.landmarks && result.landmarks.length > 0) {
      for (var p = 0; p < result.landmarks.length; p++) {
        var landmarks = result.landmarks[p];
        var keypoints = [];
        var totalVisibility = 0;

        for (var k = 0; k < landmarks.length; k++) {
          var lm = landmarks[k];
          keypoints.push({
            index: k,
            x: lm.x,
            y: lm.y,
            z: lm.z,
            visibility: lm.visibility !== undefined ? lm.visibility : 1.0
          });
          totalVisibility += lm.visibility !== undefined ? lm.visibility : 1.0;
        }

        persons.push({
          personIndex: p,
          keypoints: keypoints,
          overallConfidence: landmarks.length > 0 ? totalVisibility / landmarks.length : 0
        });
      }
    }

    sendToRN({
      type: "result",
      frameIndex: frameIndex,
      timestamp: timestamp,
      persons: persons
    });
  } catch (err) {
    sendToRN({
      type: "error",
      frameIndex: frameIndex,
      message: err.message || String(err)
    });
  }
}

// ---- Signal that HTML is loaded ----

sendToRN({ type: "html-loaded" });
<\/script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// PoseDetector class
// ---------------------------------------------------------------------------

/**
 * PoseDetector — 对 VideoFrame[] 逐帧运行 MediaPipe Pose 姿态检测。
 *
 * 内部通过 Promise + frameIndex 映射实现请求-响应匹配。
 * 逐帧发送给 WebView，不批量并发，防止 WebView OOM。
 * 每帧有超时保护，超时标记为 hasDetections: false 不阻塞后续帧。
 */
export class PoseDetector {
  private config: Required<PoseDetectorConfig>;
  private postMessageFn: ((data: string) => void) | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private initResolve: (() => void) | null = null;

  /** 挂起的帧检测请求 */
  private pendingRequests = new Map<
    number,
    {
      resolve: (persons: PersonKeypoints[]) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(config?: Partial<PoseDetectorConfig>) {
    this.config = { ...DEFAULT_POSE_CONFIG, ...config };
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * 设置消息发送函数（调用方绑定到 WebView ref.postMessage）。
   *
   * @example
   *   detector.setPostMessage((data) => webViewRef.current?.postMessage(data));
   */
  setPostMessage(sender: (data: string) => void): void {
    this.postMessageFn = sender;
  }

  /**
   * 处理来自 WebView 的消息（调用方在 onMessage 中调用）。
   *
   * @example
   *   <WebView onMessage={(e) => detector.handleMessage(e.nativeEvent.data)} />
   */
  handleMessage(data: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }

    const type = msg.type as string | undefined;

    if (type === "html-loaded") {
      // WebView DOM 已加载，等待后续 init/ready
      return;
    }

    if (type === "ready") {
      this.initialized = true;
      this.initResolve?.();
      this.initPromise = null;
      return;
    }

    if (type === "result") {
      const frameIndex = msg.frameIndex as number;
      const personsRaw = msg.persons as Array<Record<string, unknown>> | undefined;
      const pending = this.pendingRequests.get(frameIndex);
      if (!pending) return;

      clearTimeout(pending.timer);
      this.pendingRequests.delete(frameIndex);

      const persons: PersonKeypoints[] = (personsRaw ?? []).map((p) => ({
        personIndex: p.personIndex as number,
        keypoints: (p.keypoints as Array<Record<string, unknown>> ?? []).map(
          (kp) => ({
            index: kp.index as number,
            x: kp.x as number,
            y: kp.y as number,
            z: kp.z as number,
            visibility: kp.visibility as number,
          }),
        ),
        overallConfidence: p.overallConfidence as number,
      }));

      pending.resolve(persons);
      return;
    }

    if (type === "error") {
      const frameIndex = msg.frameIndex as number;
      const message = (msg.message as string) ?? "Unknown error";
      const pending = this.pendingRequests.get(frameIndex);
      if (!pending) return;

      clearTimeout(pending.timer);
      this.pendingRequests.delete(frameIndex);
      pending.reject(new Error(message));
      return;
    }

    // status 等日志类消息忽略
    if (type === "status") {
      return;
    }
  }

  /**
   * 对 VideoFrame[] 逐帧运行 MediaPipe Pose 姿态检测。
   *
   * @param frames      来自 VideoFrameExtractor 的帧数据
   * @param onProgress  可选进度回调 `(current, total)`
   * @returns FramePose[] 按帧序号排序
   */
  async detectFrames(
    frames: VideoFrame[],
    onProgress?: PoseDetectionProgressCallback,
  ): Promise<FramePose[]> {
    if (frames.length === 0) {
      return [];
    }

    if (!this.postMessageFn) {
      throw new Error(
        "PoseDetector: postMessage function not set. " +
          "Call setPostMessage() before detectFrames().",
      );
    }

    // 确保 MediaPipe 已初始化
    await this.ensureInitialized();

    const results: FramePose[] = [];
    const total = frames.length;

    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      const frameResult = await this.detectSingleFrame(frame);
      results.push(frameResult);

      onProgress?.(i + 1, total);
    }

    return results;
  }

  /** 释放内部资源，取消所有待处理的请求 */
  dispose(): void {
    // 取消所有待处理的请求
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error("PoseDetector disposed"));
    }
    this.pendingRequests.clear();
    this.initialized = false;
    this.initPromise = null;
    this.initResolve = null;
    this.postMessageFn = null;
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  /**
   * 确保 WebView 内的 MediaPipe 已初始化。
   * 如果未初始化，发送 init 消息并等待 ready 响应。
   */
  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    if (!this.initPromise) {
      this.initPromise = new Promise<void>((resolve) => {
        this.initResolve = resolve;
      });

      this.postMessageFn!(
        JSON.stringify({
          type: "init",
          config: {
            maxPoses: this.config.maxPoses,
            minDetectionConfidence: this.config.minDetectionConfidence,
            minTrackingConfidence: this.config.minTrackingConfidence,
          },
        }),
      );

      // 额外保护：如果 WebView 从未发回 ready，init 在超时后自行恢复
      const timeoutMs = this.config.detectionTimeoutMs;
      const fallbackTimer = setTimeout(() => {
        if (!this.initialized) {
          console.warn(
            `[PoseDetector] init timed out after ${timeoutMs}ms, proceeding anyway`,
          );
          this.initialized = true;
          this.initResolve?.();
          this.initPromise = null;
        }
      }, timeoutMs);

      // 确保 ready 到达时清除 fallbackTimer
      const originalResolve = this.initResolve;
      this.initResolve = () => {
        clearTimeout(fallbackTimer);
        originalResolve?.();
      };
    }

    await this.initPromise;
  }

  /**
   * 检测单帧，内部实现发送 → 等待结果 → 超时保护
   */
  private detectSingleFrame(frame: VideoFrame): Promise<FramePose> {
    return new Promise<FramePose>((resolve) => {
      const { frameIndex, timestamp, imageBase64 } = frame;

      // ---- 设置超时 ----
      const timer = setTimeout(() => {
        this.pendingRequests.delete(frameIndex);
        resolve({
          frameIndex,
          timestamp,
          persons: [],
          hasDetections: false,
        });
      }, this.config.detectionTimeoutMs);

      // ---- 注册 Promise ----
      this.pendingRequests.set(frameIndex, {
        resolve: (persons: PersonKeypoints[]) => {
          resolve({
            frameIndex,
            timestamp,
            persons,
            hasDetections: persons.length > 0,
          });
        },
        reject: (_err: Error) => {
          // 检测出错 → 标记无检测
          resolve({
            frameIndex,
            timestamp,
            persons: [],
            hasDetections: false,
          });
        },
        timer,
      });

      // ---- 发送检测请求 ----
      this.postMessageFn!(
        JSON.stringify({
          type: "detect",
          frameIndex,
          imageBase64,
          timestamp,
        }),
      );
    });
  }
}
