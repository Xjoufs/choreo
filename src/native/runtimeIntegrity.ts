// 任务 H-6：把原生完整性检测结果暴露给业务层。这里只取值，不做任何降级动作。
declare const require: (name: string) => unknown;

export type RuntimeRiskLevel = "clean" | "jailbroken" | "tampered" | "debugged" | "injected";
export type RuntimeIntegrityCheckState = "pass" | "hit" | "unavailable";

export interface RuntimeIntegrityReport {
  /** "unavailable" 表示当前运行环境没有原生模块（Web 预览、Expo Go）。 */
  level: RuntimeRiskLevel | "unavailable";
  checks: Record<string, RuntimeIntegrityCheckState>;
  findings: string[];
}

export interface RuntimeIntegrityOptions {
  /** 默认关闭。传 true 才调用 PT_DENY_ATTACH，开启后 lldb 无法 attach，也就看不到 "debugged"。 */
  denyAttach?: boolean;
}

interface RuntimeIntegrityNativeModule {
  checkRuntimeIntegrity(options: RuntimeIntegrityOptions): Promise<unknown>;
}

const RISK_LEVELS: readonly RuntimeRiskLevel[] = ["clean", "jailbroken", "tampered", "debugged", "injected"];
const CHECK_STATES: readonly RuntimeIntegrityCheckState[] = ["pass", "hit", "unavailable"];

export function normalizeRuntimeIntegrityReport(value: unknown): RuntimeIntegrityReport {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const level = RISK_LEVELS.includes(record.level as RuntimeRiskLevel)
    ? (record.level as RuntimeRiskLevel)
    : "unavailable";
  const checks: Record<string, RuntimeIntegrityCheckState> = {};
  if (record.checks && typeof record.checks === "object") {
    for (const [name, state] of Object.entries(record.checks as Record<string, unknown>)) {
      if (CHECK_STATES.includes(state as RuntimeIntegrityCheckState)) {
        checks[name] = state as RuntimeIntegrityCheckState;
      }
    }
  }
  const findings = Array.isArray(record.findings)
    ? record.findings.filter((item): item is string => typeof item === "string")
    : [];
  return { level, checks, findings };
}

export async function checkRuntimeIntegrity(
  options: RuntimeIntegrityOptions = {},
  nativeModule: RuntimeIntegrityNativeModule | null = tryLoadNativeModule(),
): Promise<RuntimeIntegrityReport> {
  if (!nativeModule || typeof nativeModule.checkRuntimeIntegrity !== "function") {
    return { level: "unavailable", checks: {}, findings: ["native module unavailable"] };
  }
  try {
    return normalizeRuntimeIntegrityReport(await nativeModule.checkRuntimeIntegrity(options));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { level: "unavailable", checks: {}, findings: [`native check failed: ${message}`] };
  }
}

function tryLoadNativeModule(): RuntimeIntegrityNativeModule | null {
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (moduleName: string) => RuntimeIntegrityNativeModule;
    };
    return expoModulesCore.requireNativeModule?.("ChoreoPose") ?? null;
  } catch {
    return null;
  }
}
