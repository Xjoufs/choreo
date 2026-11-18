import { usePreventRemove } from "@react-navigation/native";
import { useNavigation } from "expo-router";
import { useCallback, useRef } from "react";
import { Alert } from "react-native";

import { useChoreography } from "../state/useChoreography";
import { hasProjectContent, hasUnsavedProjectChanges } from "../state/projectDraft";

export interface LeaveGuardOptions {
  /** 最后一次写盘（自动保存那一份）。成功返回 true。 */
  save: (options?: { silent?: boolean }) => Promise<boolean>;
  /** 正在做的事一离开就没了（例如识别、标记编号），离开前要问一句。 */
  busyMessage?: string | null;
}

/**
 * 返回键、iOS 右滑返回、安卓返回键都会经过这里：
 * 还有没写盘的改动就先存，存上了直接走；存不上才问「留下 / 仍然离开」。
 * 返回值 allowLeave() 给页面自己的返回按钮用：它已经问过了，不要再问第二遍。
 */
export function useLeaveGuard({ save, busyMessage = null }: LeaveGuardOptions): () => void {
  const navigation = useNavigation();
  const { state } = useChoreography();
  const allowed = useRef(false);
  const unsaved = hasUnsavedProjectChanges(state) && hasProjectContent(state);
  const prevent = !allowed.current && (unsaved || Boolean(busyMessage));
  const latest = useRef({ save, busyMessage, state });
  latest.current = { save, busyMessage, state };

  usePreventRemove(prevent, ({ data }) => {
    const leave = () => {
      allowed.current = true;
      navigation.dispatch(data.action);
    };
    if (allowed.current) {
      navigation.dispatch(data.action);
      return;
    }
    const flushThenLeave = async () => {
      const current = latest.current.state;
      const dirty = hasUnsavedProjectChanges(current) && hasProjectContent(current);
      if (!dirty || await latest.current.save({ silent: true })) {
        leave();
        return;
      }
      Alert.alert("未能保存", "最近的修改没能存到本机，现在离开会丢失这些修改。", [
        { text: "留下", style: "cancel" },
        { text: "仍然离开", style: "destructive", onPress: leave },
      ]);
    };
    const busy = latest.current.busyMessage;
    if (busy) {
      Alert.alert("确定离开吗？", busy, [
        { text: "留下", style: "cancel" },
        { text: "离开", style: "destructive", onPress: () => void flushThenLeave() },
      ]);
      return;
    }
    void flushThenLeave();
  });

  return useCallback(() => { allowed.current = true; }, []);
}
