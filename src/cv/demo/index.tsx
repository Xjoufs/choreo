/**
 * T-027 — CV Demo 统一导出
 *
 * 提供可运行的姿态检测 demo 组件。
 *
 * 使用方式：
 *   import { PoseDetectionDemo } from "../src/cv/demo";
 *   // 在路由或组件中渲染 <PoseDetectionDemo />
 *
 * 或通过 Expo Router 路由直接导航到 demo 页面。
 */

export { PoseDetectionDemo } from "./PoseDetectionDemo";
export { MediaPipeWebViewDemo } from "./MediaPipeWebViewDemo";
export {
  initMediaPipePoseDetector,
  detectPose,
  benchmarkPoseDetection,
  isWebDirectSupported,
} from "./MediaPipeWebDirect";
export type {
  Keypoint,
  PersonPose,
  PoseDetectionResult,
  BenchmarkResult,
  DemoStatus,
} from "./DemoTypes";
export { POSE_LANDMARKS, DANCER_KEY_LANDMARKS, HIP_CENTER_INDEX } from "./types";

/**
 * T-027 技术验证快速启动函数。
 *
 * 在 Web 环境中直接调用：
 * ```
 * import { runTechValidation } from "../src/cv/demo";
 * runTechValidation().then(result => console.log(result));
 * ```
 */
export async function runTechValidation(): Promise<{
  webDirectSupported: boolean;
  wasmAvailable: boolean;
  platform: string;
  status: string;
}> {
  const isWeb = typeof window !== "undefined" && typeof WebAssembly !== "undefined";

  return {
    webDirectSupported: isWeb,
    wasmAvailable: isWeb,
    platform: typeof navigator !== "undefined" ? navigator.platform : "unknown",
    status: isWeb
      ? "Web direct WASM available. Run benchmarkPoseDetection() for full benchmark."
      : "Use MediaPipeWebViewDemo component for Expo Go (WebView WASM).",
  };
}
