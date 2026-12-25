/**
 * 首页"手工创建 / 示例"进来时要直接打开的队形（审查 D-01）。
 * 首页只推一次 /editor，向导页挂载后取出这个 id 再进编辑页；这样不会同一拍连推两页，
 * 也不受首页失焦时作废请求号的影响。这样进的编辑页带 entry=auto，它的返回键回作品库（主人 2026-12-25 定：
 * 返回回到来的那一页；下面压着的 /editor 用户没见过），走的是下面 leaveWizardToLibrary 那一个。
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
 * 检查编号页是从编排谱的哪个页签点过来的（主人 2026-12-25 定：返回回到来的那一页；盲审第六轮 4.26）。
 * 编排谱是自动打开的时候，它的返回键回作品库，检查编号页压在它下面；从它点「去检查 / 检查编号 / 重新识别」
 * 其实是往里走了一层。向导页回到前台时取走这个记号，之后它的返回键回编排谱的这个页签，不直接回作品库。
 * 编排谱是从检查编号页点进来的就不记：那时回检查编号页本来就是「返回」。
 */
export type ScoreTab = "overview" | "sync";
let reviewOrigin: ScoreTab | null = null;

export function setReviewOrigin(tab: ScoreTab | null): void {
  reviewOrigin = tab;
}

export function takeReviewOrigin(): ScoreTab | null {
  const value = reviewOrigin;
  reviewOrigin = null;
  return value;
}

/**
 * 在编排谱里点的是「检查编号 / 去检查」，不是返回：检查编号页打开视频此刻的那个队形（盲审第七轮 2.14）。
 * 点返回不留这个记号，照旧回到去看之前停着的那个待确认的队形（第五轮 4.8）。
 */
let reviewAtPlayhead = false;

export function setReviewAtPlayhead(): void {
  reviewAtPlayhead = true;
}

export function takeReviewAtPlayhead(): boolean {
  const value = reviewAtPlayhead;
  reviewAtPlayhead = false;
  return value;
}

/**
 * 改队形页和「跟视频看」之间来回时带的两句话（盲审第七轮 4.3：手工作品摆完队形，没有地方看大家怎么走）。
 * 两页都读写「选中的队形」，改队形页同时只能挂着一个：从改队形页点「播放队形」过去的，在那边点「改这个队形」是退回来换队形，
 * 不再叠一页；从那边进改队形页的，点「播放队形」是退回去播。
 * - 播放：从哪一刻播起。编排谱回到前台时取走。
 * - 改哪个队形：改队形页回到前台时取走。
 */
let playFrom: number | null = null;
let editTarget: string | null = null;

export function setPendingPlayFrom(time: number | null): void {
  playFrom = time;
}

export function takePendingPlayFrom(): number | null {
  const value = playFrom;
  playFrom = null;
  return value;
}

export function setPendingEditTarget(formationId: string | null): void {
  editTarget = formationId;
}

export function takePendingEditTarget(): string | null {
  const value = editTarget;
  editTarget = null;
  return value;
}

/**
 * 向导页自己的「返回作品库」（要不要放弃识别、存盘、收尾都在里面）。
 * 编排谱是自动打开的（从作品库打开已有队形的作品、第一次识别完）时，它的返回键直接回作品库（主人 2026-12-05 定），
 * 走的就是压在下面的向导页登记的这一个，不另写一套存盘。首页直接进的编辑页也走这一个（2026-12-25）。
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
