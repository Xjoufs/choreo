/**
 * T-027 — Demo 组件与性能测量共享类型
 */
export type { Keypoint, PersonPose, PoseDetectionResult, DemoStatus } from './types';

/** 性能基准测试结果 */
export interface BenchmarkResult {
  /** 迭代次数 */
  iterations: number;
  /** 平均推理时间（ms） */
  avgInferenceTimeMs: number;
  /** 最小推理时间（ms） */
  minInferenceTimeMs: number;
  /** 最大推理时间（ms） */
  maxInferenceTimeMs: number;
  /** 检测到的人数（最后一次运行） */
  personsDetected: number;
  /** 平台标识 */
  platform: 'web-direct' | 'webview' | 'native-module';
  /** SIMD 是否可用 */
  simdSupported: boolean;
  /** 模型版本 */
  modelVersion: string;
}
