import { usePreventRemove } from "expo-router";
import { useCallback, useRef } from "react";

import { useChoreography } from "../state/useChoreography";
import { hasProjectContent, hasUnsavedProjectChanges } from "../state/projectDraft";
import { tx } from "../i18n/tx";
import { confirmAsync } from "../utils/confirm";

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
 *
 * SDK 58 起 expo-router 自带 usePreventRemove（不再经 React Navigation）：拦下的离开要用回调给的
 * repeat() 放行——它先解除拦截再重发；直接 navigation.dispatch(data.action) 会被再次拦下。
 */
export function useLeaveGuard({ save, busyMessage = null }: LeaveGuardOptions): () => void {
  const { state } = useChoreography();
  const allowed = useRef(false);
  const leaving = useRef(false);
  const unsaved = hasUnsavedProjectChanges(state) && hasProjectContent(state);
  const prevent = !allowed.current && (unsaved || Boolean(busyMessage));
  const latest = useRef({ save, busyMessage, state });
  latest.current = { save, busyMessage, state };

  const disablePrevention = usePreventRemove(prevent, ({ repeat }) => {
    const leave = () => {
      allowed.current = true;
      repeat();
    };
    if (allowed.current) {
      repeat();
      return;
    }
    // 上一次返回还在存盘或等回答：再划一次、再点一次都不另起一遍（否则多存一次、多问一次）。
    if (leaving.current) return;
    leaving.current = true;
    const flushThenLeave = async () => {
      const current = latest.current.state;
      const dirty = hasUnsavedProjectChanges(current) && hasProjectContent(current);
      if (!dirty || await latest.current.save({ silent: true })) {
        leave();
        return;
      }
      // 两个确认框前后接着弹时走 confirmAsync：前一个关完才弹下一个，iOS 上不会被吞（审查 C-05）。
      if (await confirmAsync({
        title: tx("未能保存"),
        message: tx("最近的修改没能存到本机，现在离开会丢失这些修改。"),
        cancelText: tx("留下"),
        confirmText: tx("仍然离开"),
        destructive: true,
      })) leave();
    };
    const busy = latest.current.busyMessage;
    const run = async () => {
      if (busy && !(await confirmAsync({
        title: tx("放弃这次识别？"),
        message: busy,
        cancelText: tx("继续识别"),
        confirmText: tx("放弃并离开"),
        destructive: true,
      }))) return;
      await flushThenLeave();
    };
    const done = () => { leaving.current = false; };
    void run().then(done, done);
  });

  return useCallback(() => {
    allowed.current = true;
    disablePrevention();
  }, [disablePrevention]);
}
