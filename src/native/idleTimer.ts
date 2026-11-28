import { Platform } from "react-native";

import type { ChoreoPoseNativeModule } from "./ChoreoPose";

declare const require: (name: string) => unknown;

function loadIdleTimerModule(): ChoreoPoseNativeModule | null {
  if (Platform.OS === "web") return null;
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (moduleName: string) => ChoreoPoseNativeModule;
    };
    return expoModulesCore.requireNativeModule?.("ChoreoPose") ?? null;
  } catch {
    return null;
  }
}

/**
 * 分析期间阻止屏幕自动锁屏。
 * 网页或原生模块没有暴露该函数时空操作，不抛错。
 */
export function setKeepScreenOn(on: boolean): void {
  try {
    loadIdleTimerModule()?.setIdleTimerDisabled?.(Boolean(on));
  } catch {
    // 保持亮屏失败不能打断业务流程
  }
}
