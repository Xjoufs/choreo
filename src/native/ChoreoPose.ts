/** ChoreoPose 原生模块的薄封装：这次构建用哪个引擎、是否用假数据，以及调试快照。 */
import type {
  NativePoseEngine,
} from "../types/nativePose";

declare const require: (name: string) => unknown;

export interface ChoreoPoseNativeModule {
  /** Temporary debug snapshot (see PoseDebugRecorder.swift); absent in older builds. */
  getPoseDebugSnapshot?(): unknown;
  /** Keep the screen awake during analysis on iOS (main thread). */
  setIdleTimerDisabled?(disabled: boolean): void;
}

/** Temporary on-device debug strip / debug-pose.json; build-time flag. */
export function isPoseDebugEnabled(): boolean {
  return process.env.EXPO_PUBLIC_CHOREO_DEBUG === "1";
}

export function readPoseDebugSnapshot(): unknown {
  return tryLoadChoreoPoseNativeModule()?.getPoseDebugSnapshot?.() ?? null;
}

export function getConfiguredNativePoseEngine(): NativePoseEngine {
  const configured = process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  if (configured === "vision-2d" || configured === "coreml") {
    return configured;
  }
  if (isMockNativePoseEnabled()) {
    return "coreml";
  }
  throw new Error(
    "Set EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to coreml (production) or vision-2d (fallback) for this build.",
  );
}

function loadChoreoPoseNativeModule(): ChoreoPoseNativeModule {
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (moduleName: string) => ChoreoPoseNativeModule;
    };
    const module = expoModulesCore.requireNativeModule?.("ChoreoPose");
    if (!module) throw new Error("ChoreoPose native module is unavailable.");
    return module;
  } catch {
    throw new Error("ChoreoPose native module is unavailable.");
  }
}

function tryLoadChoreoPoseNativeModule(): ChoreoPoseNativeModule | null {
  try {
    return loadChoreoPoseNativeModule();
  } catch {
    return null;
  }
}

export function isMockNativePoseEnabled(): boolean {
  const value = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  return value === "1" || value?.toLowerCase() === "true";
}
