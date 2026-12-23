import type { ChoreographyState, SavedAsCopyPayload } from "./ChoreographyContext";
import type { EditorState } from "../types";
import { createLocalProjectIdentity, DEMO_COPY_TITLE, DEMO_PROJECT_TITLE } from "../services/projectIdentity";
import { saveProject } from "../services/projectStorage";

export type ProjectSaveStatus = "idle" | "saving" | "saved" | "error";

type SaveStatusListener = (status: ProjectSaveStatus, projectId: string) => void;

let currentStatus: ProjectSaveStatus = "idle";
let currentStatusProjectId: string | null = null;
const statusListeners = new Set<SaveStatusListener>();

export function getProjectSaveStatus(projectId: string): ProjectSaveStatus {
  return currentStatusProjectId === projectId ? currentStatus : "idle";
}

export function setProjectSaveStatus(status: ProjectSaveStatus, projectId: string): void {
  currentStatus = status;
  currentStatusProjectId = projectId;
  for (const listener of [...statusListeners]) {
    listener(status, projectId);
  }
}

export function subscribeProjectSaveStatus(listener: SaveStatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export interface PersistProjectDraftResult {
  originalProjectId: string;
  savedProjectId: string;
  revision: number | undefined;
  savedAsCopy?: SavedAsCopyPayload;
}

const pendingDemoCopyBySourceId = new Map<string, SavedAsCopyPayload>();

export function prepareProjectForSave(state: ChoreographyState): {
  stateToSave: ChoreographyState;
  savedAsCopy?: SavedAsCopyPayload;
} {
  if (!state.isDemo) {
    return { stateToSave: state };
  }

  const reused = pendingDemoCopyBySourceId.get(state.projectId);
  const nextTitle =
    state.choreography.title === DEMO_PROJECT_TITLE
      ? DEMO_COPY_TITLE
      : state.choreography.title;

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
  };
  pendingDemoCopyBySourceId.set(state.projectId, savedAsCopy);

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
  promise: Promise<PersistProjectDraftResult>;
} | null = null;

export function persistProjectDraft(
  state: ChoreographyState,
  editor: EditorState,
): Promise<PersistProjectDraftResult> {
  const revision = typeof state.revision === "number" ? state.revision : undefined;
  if (
    revision !== undefined && inFlightSave &&
    inFlightSave.projectId === state.projectId &&
    inFlightSave.sourceRevision === state.sourceRevision &&
    inFlightSave.revision === revision
  ) {
    return inFlightSave.promise;
  }
  const promise = writeProjectDraft(state, editor, revision);
  if (revision !== undefined) {
    const entry = { projectId: state.projectId, sourceRevision: state.sourceRevision, revision, promise };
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
): Promise<PersistProjectDraftResult> {
  const originalProjectId = state.projectId;
  const { stateToSave, savedAsCopy } = prepareProjectForSave(state);

  try {
    await saveProject(stateToSave, editor);
    if (savedAsCopy) {
      pendingDemoCopyBySourceId.delete(originalProjectId);
    }
    return {
      originalProjectId,
      savedProjectId: stateToSave.projectId,
      revision,
      savedAsCopy,
    };
  } catch (error) {
    if (savedAsCopy) {
      pendingDemoCopyBySourceId.delete(originalProjectId);
    }
    throw error;
  }
}
