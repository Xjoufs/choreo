/**
 * 首页"手工创建 / 示例"进来时要直接打开的队形（审查 D-01）。
 * 首页只推一次 /editor，向导页挂载后取出这个 id 再进编辑页；这样不会同一拍连推两页，
 * 也不受首页失焦时作废请求号的影响。编辑页"返回"仍回到 /editor。
 */
let pending: string | null = null;

export function setPendingFormationOpen(formationId: string | null): void {
  pending = formationId;
}

export function takePendingFormationOpen(): string | null {
  const value = pending;
  pending = null;
  return value;
}

/**
 * 进向导页后要它接着做的一件事（和上面同一个办法：只推一次 /editor，向导页挂载或回到前台时取走）。
 * - start-recognition：首页刚选好视频，直接开始识别，不用再点一次「开始识别」。
 * - open-score：首页打开已有队形的项目，直接进编排谱。
 * - prepare-video：编排谱里点「重新识别」，回到向导的视频页。
 */
export type WizardEntryAction = "start-recognition" | "open-score" | "prepare-video";
let pendingAction: WizardEntryAction | null = null;

export function setPendingWizardAction(action: WizardEntryAction | null): void {
  pendingAction = action;
}

export function takePendingWizardAction(): WizardEntryAction | null {
  const value = pendingAction;
  pendingAction = null;
  return value;
}

/**
 * 只看不取：向导页这次挂载是不是只为了接着打开别的页（编辑页 / 编排谱）。
 * 是的话它第一帧不画自己的内容，不然打开示例会先闪一下检查页（2026-12-24 盲审第二轮）。
 */
export function peekPendingHandover(): "formation" | "score" | null {
  if (pending !== null) return "formation";
  return pendingAction === "open-score" ? "score" : null;
}

/**
 * 向导页自己的「返回作品库」（要不要放弃识别、存盘、收尾都在里面）。
 * 编排谱是自动打开的（从作品库打开已有队形的作品、第一次识别完）时，它的返回键直接回作品库（主人 2026-12-05 定），
 * 走的就是压在下面的向导页登记的这一个，不另写一套存盘。
 */
let wizardLeave: (() => void) | null = null;

export function setWizardLeaveHandler(handler: () => void): () => void {
  wizardLeave = handler;
  return () => { if (wizardLeave === handler) wizardLeave = null; };
}

/** 有向导页在下面就让它带着回作品库，返回 true；没有（比如网页版刷新后直接落在编排谱）返回 false。 */
export function leaveWizardToLibrary(): boolean {
  if (!wizardLeave) return false;
  wizardLeave();
  return true;
}
