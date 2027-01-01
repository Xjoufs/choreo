import type { ChoreographyState, SavedAsCopyPayload } from "./ChoreographyContext";
import type { EditorState } from "../types";
import { createLocalProjectIdentity, DEMO_COPY_TITLE, DEMO_PROJECT_TITLE } from "../services/projectIdentity";
import { ProjectChangedError, saveProject } from "../services/projectStorage";

export type ProjectSaveStatus = "idle" | "saving" | "saved" | "error" | "conflict" | "copy-error";

type SaveStatusListener = (status: ProjectSaveStatus, projectId: string) => void;
type ProjectSource = Pick<ChoreographyState, "projectId" | "sourceRevision">;

// 页面和系统返回共用同一份草稿。写盘失败后等用户选择时，不允许另一个入口或定时器抢先重试。
// 只记录版本号，不持有作品正文。切换来源或继续编辑后，新稿仍能正常保存。
type DraftVersion = Pick<ChoreographyState, "projectId" | "sourceRevision" | "revision">;
const pendingSaveDecisions = new Set<DraftVersion>();

export function isAwaitingSaveDecision(state: DraftVersion): boolean {
  for (const version of pendingSaveDecisions) {
    if (version.projectId === state.projectId && version.sourceRevision === state.sourceRevision &&
        version.revision === state.revision) return true;
  }
  return false;
}

export function beginSaveDecision(state: DraftVersion, owner: Set<() => void>): (() => void) | null {
  // 两个入口可能已经在等待同一次写盘，只有先收到失败的入口能询问。
  if (isAwaitingSaveDecision(state)) return null;
  const { projectId, sourceRevision, revision } = state;
  const version = { projectId, sourceRevision, revision };
  const release = () => {
    pendingSaveDecisions.delete(version);
    owner.delete(release);
  };
  pendingSaveDecisions.add(version);
  owner.add(release);
  return release;
}

let currentStatus: ProjectSaveStatus = "idle";
let currentStatusProjectId: string | null = null;
let savedTimer: ReturnType<typeof setTimeout> | undefined;
const statusListeners = new Map<SaveStatusListener, () => ProjectSource>();

export function getProjectSaveStatus(projectId: string): ProjectSaveStatus {
  return currentStatusProjectId === projectId ? currentStatus : "idle";
}

export function setProjectSaveStatus(status: ProjectSaveStatus, projectId: string, error?: unknown): void {
  if (status === "error" && ProjectChangedError && error instanceof ProjectChangedError) {
    // 后台重试原稿的冲突，不能盖掉用户刚刚主动另存失败的提示。
    if (getProjectSaveStatus(projectId) === "copy-error") return;
    status = "conflict";
  }
  // 状态是全局共享的，成功提示也只用一个计时器。切换到新副本时它仍然有效。
  clearTimeout(savedTimer);
  savedTimer = status === "saved" ? setTimeout(() => setProjectSaveStatus("idle", projectId), 2000) : undefined;
  currentStatus = status;
  currentStatusProjectId = projectId;
  for (const listener of [...statusListeners.keys()]) {
    listener(status, projectId);
  }
}

export function subscribeProjectSaveStatus(listener: SaveStatusListener, current: () => ProjectSource): () => void {
  statusListeners.set(listener, current);
  return () => {
    statusListeners.delete(listener);
  };
}

// 发起保存的页面可能已经退栈。只要还有页面在用这份草稿，就要接收写盘结果。
export function isProjectSourceOpen(source: ProjectSource): boolean {
  for (const current of statusListeners.values()) {
    const state = current();
    if (state.projectId === source.projectId && state.sourceRevision === source.sourceRevision) return true;
  }
  return false;
}

/**
 * 存不上、用户选了不保存，并且真的离开了这个项目：这一版草稿不再算「还没存的修改」，保存失败的状态也收掉。
 * 不这样的话它还留在内存里被当作没存的修改：回到首页再点开同一个项目会再问一遍「未能保存」（盲测第 4 轮），
 * 切到后台时自动保存还会再试着把说好不存的修改写回去。
 * 只在真的离开时调（useLeaveGuard）：选了不保存却没走成（比如接着取消了选文件），修改还在眼前，仍然算没存。
 */
export function discardProjectDraft(
  state: Pick<ChoreographyState, "projectId" | "revision">,
  dispatch: (action: { type: "DISCARD_UNSAVED_CHANGES"; payload: { projectId: string; revision: number } }) => void,
): void {
  dispatch({ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: state.projectId, revision: state.revision } });
  if (["error", "conflict", "copy-error"].includes(getProjectSaveStatus(state.projectId))) {
    setProjectSaveStatus("idle", state.projectId);
  }
}

export interface PersistProjectDraftResult {
  originalProjectId: string;
  savedProjectId: string;
  revision: number | undefined;
  savedAsCopy?: SavedAsCopyPayload;
}

// 首笔写入成功时，后续编辑或换片可能已让这次回执失效。重试仍需更新首笔副本。
// 首次写入才分配身份，不跨示例会话复用，也不占用用户明确另存的名额。
const demoCopies = new WeakMap<object, ReturnType<typeof createLocalProjectIdentity>>();
const pendingCopyBySourceId = new Map<string, { sourceRevision: number; copy: SavedAsCopyPayload }>();

// 显式另存期间，栈里的其他页面也不能对原稿再发起一次保存或离开。
export function isSavingProjectCopy(state: ProjectSource): boolean {
  const pending = pendingCopyBySourceId.get(state.projectId);
  return pending?.copy.conflict === true && pending.sourceRevision === state.sourceRevision;
}

export function prepareProjectForSave(state: ChoreographyState, copyTitle?: string): {
  stateToSave: ChoreographyState;
  savedAsCopy?: SavedAsCopyPayload;
} {
  if (!state.isDemo && copyTitle === undefined) {
    return { stateToSave: state };
  }

  const session = copyTitle === undefined ? state.demoSession ?? state : undefined;
  const pending = pendingCopyBySourceId.get(state.projectId);
  const reused = session ? demoCopies.get(session)
    : pending && pending.sourceRevision === state.sourceRevision ? pending.copy : undefined;
  const nextTitle = copyTitle ?? (
    state.choreography.title === DEMO_PROJECT_TITLE
      ? DEMO_COPY_TITLE
      : state.choreography.title);

  let copyIdentity: { projectId: string; projectCreatedAt: string };
  if (reused) {
    copyIdentity = { projectId: reused.projectId, projectCreatedAt: reused.projectCreatedAt };
  } else {
    copyIdentity = createLocalProjectIdentity();
    while (copyIdentity.projectId === state.projectId) {
      copyIdentity = createLocalProjectIdentity();
    }
  }

  const savedAsCopy: SavedAsCopyPayload = {
    projectId: copyIdentity.projectId,
    projectCreatedAt: copyIdentity.projectCreatedAt,
    title: nextTitle,
    originalTitle: state.choreography.title,
    ...(copyTitle !== undefined && { conflict: true }),
  };
  if (session) demoCopies.set(session, copyIdentity);
  else pendingCopyBySourceId.set(state.projectId, { sourceRevision: state.sourceRevision, copy: savedAsCopy });

  const stateToSave: ChoreographyState = {
    ...state,
    projectId: copyIdentity.projectId,
    projectCreatedAt: copyIdentity.projectCreatedAt,
    isDemo: false,
    choreography:
      nextTitle === state.choreography.title
        ? state.choreography
        : { ...state.choreography, title: nextTitle },
  };
  return { stateToSave, savedAsCopy };
}

/**
 * 正在写盘的那一次保存。同一份草稿的同一个修订号再来请求（自动保存、返回、重试按钮同时到）就共用它：
 * 只写一次盘，几个请求拿到同一个结果，不会有谁因为「被后来的请求顶掉」而报失败。
 */
let inFlightSave: {
  projectId: string;
  sourceRevision: number;
  revision: number;
  copyTitle?: string;
  promise: Promise<PersistProjectDraftResult>;
} | null = null;

export function persistProjectDraft(
  state: ChoreographyState,
  editor: EditorState,
  copyTitle?: string,
): Promise<PersistProjectDraftResult> {
  const revision = typeof state.revision === "number" ? state.revision : undefined;
  if (
    revision !== undefined && inFlightSave &&
    inFlightSave.projectId === state.projectId &&
    inFlightSave.copyTitle === copyTitle &&
    inFlightSave.sourceRevision === state.sourceRevision &&
    inFlightSave.revision === revision
  ) {
    return inFlightSave.promise;
  }
  const promise = writeProjectDraft(state, editor, revision, copyTitle);
  if (revision !== undefined) {
    const entry = { projectId: state.projectId, sourceRevision: state.sourceRevision, revision, copyTitle, promise };
    inFlightSave = entry;
    const release = () => { if (inFlightSave === entry) inFlightSave = null; };
    promise.then(release, release);
  }
  return promise;
}

async function writeProjectDraft(
  state: ChoreographyState,
  editor: EditorState,
  revision: number | undefined,
  copyTitle?: string,
): Promise<PersistProjectDraftResult> {
  const originalProjectId = state.projectId;
  const { stateToSave, savedAsCopy } = prepareProjectForSave(state, copyTitle);

  try {
    await saveProject(stateToSave, editor);
    return {
      originalProjectId,
      savedProjectId: stateToSave.projectId,
      revision,
      savedAsCopy,
    };
  } finally {
    if (savedAsCopy && pendingCopyBySourceId.get(originalProjectId)?.copy === savedAsCopy) {
      pendingCopyBySourceId.delete(originalProjectId);
    }
  }
}
