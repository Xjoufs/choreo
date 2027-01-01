import { usePreventRemove } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import { useChoreography } from "../state/useChoreography";
import { hasProjectContent, hasUnsavedProjectChanges, isSameDraftRevision } from "../state/projectDraft";
import { beginSaveDecision, discardProjectDraft, isAwaitingSaveDecision, isSavingProjectCopy } from "../state/projectSaveService";
import { tx } from "../i18n/tx";
import { confirmAsync } from "../utils/confirm";

export interface LeaveGuardOptions {
  /** 最后一次写盘（自动保存那一份）。成功返回 true。 */
  save: (options?: { silent?: boolean }) => Promise<boolean>;
  /** 正在做的事一离开就没了（例如识别、标记编号），离开前要问一句。 */
  busyMessage?: string | null;
  /** 问的是哪一种，决定标题和按钮（见 leaveQuestion）。 */
  busyKind?: LeaveKind;
}

/** abandon：识别做到一半，离开就没了。resumable：大半存着、下次能接着做。partial：只丢手上这一小件（地面四角标了一半、补点名点了一半）。 */
type LeaveKind = "abandon" | "resumable" | "partial";

/**
 * 离开前那一问的标题和按钮；页面自己的返回按钮和这里用同一套。
 * 下次能接着做的不说「放弃」：下面那句写着「会留着」，标题却说放弃，看的人只会当成全没了。
 */
export function leaveQuestion(kind: LeaveKind): { title: string; confirmText: string; cancelText: string } {
  if (kind === "abandon") return { title: tx("放弃这次识别？"), confirmText: tx("放弃并离开"), cancelText: tx("继续识别") };
  return { title: tx("现在离开？"), confirmText: tx("离开"), cancelText: kind === "partial" ? tx("留下") : tx("继续识别") };
}

/**
 * 返回键、iOS 右滑返回、安卓返回键都会经过这里：
 * 还有没写盘的改动就先存，存上了直接走；存不上才问「留下 / 仍然离开」。
 * 返回值 allowLeave() 给页面自己的返回按钮用：它已经问过了，不要再问第二遍。
 * 两条路真的走成时，手里还有没存上的修改只可能是用户选了不保存：这一版草稿就此作废（discardProjectDraft），
 * 否则回到首页再点开同一个项目会再问一遍「未能保存」（盲测第 4 轮）。
 *
 * SDK 58 起 expo-router 自带 usePreventRemove（不再经 React Navigation）：拦下的离开要用回调给的
 * repeat() 放行——它先解除拦截再重发；直接 navigation.dispatch(data.action) 会被再次拦下。
 */
export function useLeaveGuard({ save, busyMessage = null, busyKind = "abandon" }: LeaveGuardOptions): () => void {
  const { state, dispatch } = useChoreography();
  const allowed = useRef(false);
  const leaving = useRef(false);
  const mounted = useRef(true);
  const decisions = useRef(new Set<() => void>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const release of decisions.current) release();
    };
  }, []);
  const unsaved = hasUnsavedProjectChanges(state) && hasProjectContent(state);
  const prevent = !allowed.current && (unsaved || Boolean(busyMessage));
  const latest = useRef({ save, busyMessage, busyKind, state, dispatch });
  latest.current = { save, busyMessage, busyKind, state, dispatch };
  const dropUnsavedDraft = () => {
    const current = latest.current.state;
    if (hasUnsavedProjectChanges(current) && hasProjectContent(current)) discardProjectDraft(current, latest.current.dispatch);
  };

  const disablePrevention = usePreventRemove(prevent, ({ repeat }) => {
    const leave = () => {
      allowed.current = true;
      repeat();
    };
    if (allowed.current) {
      repeat();
      return;
    }
    // 另存时 save 会拒绝重写原稿。和页面返回按钮一样留在当前作品，不能把拒绝重写当成保存失败。
    // 等待确认或写盘期间也可能开始另存，之前的离开请求随之作废。
    const superseded = () => !mounted.current || allowed.current || isSavingProjectCopy(latest.current.state);
    if (leaving.current || superseded() || isAwaitingSaveDecision(latest.current.state)) return;
    leaving.current = true;
    const initial = latest.current.state;
    const flushThenLeave = async () => {
      const current = latest.current.state;
      // 等「放弃识别」期间可能换了作品或视频。只保存发起返回时的那一份。
      if (superseded() || isAwaitingSaveDecision(current) ||
          current.projectId !== initial.projectId || current.sourceRevision !== initial.sourceRevision) return;
      const dirty = hasUnsavedProjectChanges(current) && hasProjectContent(current);
      const saved = !dirty || await latest.current.save({ silent: true });
      // 写盘和选择「仍然离开」都是异步的。旧版的保存结果、丢弃决定都不能套到新版草稿上。
      // 示例作品存成功后会换成副本的项目号，仍可照常返回。
      const afterSave = latest.current.state;
      const savedCopyId = saved && current.isDemo ? afterSave.savedAsCopyEvent?.projectId : undefined;
      if (superseded() || !isSameDraftRevision(current, afterSave, savedCopyId)) return;
      if (saved) {
        leave();
        return;
      }
      const release = beginSaveDecision(current, decisions.current);
      if (!release) return;
      try {
        // 前一个框关完才弹下一个，iOS 上不会被吞（审查 C-05）。
        const discard = await confirmAsync({
          title: tx("未能保存"),
          message: tx("最近的修改没能存到本机，现在离开会丢失这些修改。"),
          cancelText: tx("留下"),
          confirmText: tx("仍然离开"),
          destructive: true,
        });
        if (!discard || superseded() || !isSameDraftRevision(current, latest.current.state)) return;
        dropUnsavedDraft();
        leave();
      } finally {
        release();
      }
    };
    const { busyMessage: busy, busyKind: kind } = latest.current;
    const run = async () => {
      if (busy && !(await confirmAsync({
        ...leaveQuestion(kind),
        message: busy,
        destructive: true,
      }))) return;
      await flushThenLeave();
    };
    const done = () => { leaving.current = false; };
    void run().then(done, done);
  });

  return useCallback(() => {
    // 页面自己的返回按钮：存上了的话这里已经不算没存；还算没存，就是用户在它那一问里选了不保存。
    dropUnsavedDraft();
    allowed.current = true;
    disablePrevention();
  }, [disablePrevention]);
}
