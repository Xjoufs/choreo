import { Platform } from "react-native";

type VideoBackupModule = {
  prepareVideoBackup(): boolean;
  setVideoBackup(include: boolean): boolean;
};

/** iOS only. Never treat an absent bridge or failed readback as a successful policy change. */
export function projectVideoBackup(include?: boolean): boolean {
  if (Platform.OS !== "ios") return false;
  const core = require("expo-modules-core") as {
    requireNativeModule: (name: string) => VideoBackupModule;
  };
  const module = core.requireNativeModule("ChoreoPose");
  const applied = include == null ? module.prepareVideoBackup() : module.setVideoBackup(include);
  if (typeof applied !== "boolean" || (include != null && applied !== include)) {
    throw new Error("Could not verify project video backup preference.");
  }
  return applied;
}
