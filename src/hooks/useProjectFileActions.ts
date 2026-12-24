import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";

import { projectFileToRestoreData } from "../services/projectRestore";
import {
  exportProjectJSON,
  importProjectJSON,
} from "../services/projectStorage";
import type { ChoreographyState, SavedAsCopyEvent } from "../state/ChoreographyContext";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import {
  hasProjectContent,
  hasUnsavedProjectChanges,
  isSameDraftRevision,
  projectDraftFingerprint,
} from "../state/projectDraft";
import {
  getProjectSaveStatus,
  persistProjectDraft,
  setProjectSaveStatus,
  subscribeProjectSaveStatus,
  type ProjectSaveStatus,
} from "../state/projectSaveService";
import { tx } from "../i18n/tx";
import { describeSaveError } from "../text/saveErrorText";
import { describeShareError } from "../text/shareErrorText";

export type ProjectChangeDecision = "cancel" | "discard" | "save";

interface PendingProjectChange {
  resolve: (allowed: boolean) => void;
  isCurrent: () => boolean;
  saving: boolean;
}

export interface ProjectFileActions {
  saveStatus: ProjectSaveStatus;
  save: (options?: { silent?: boolean }) => Promise<boolean>;
  hasUnsavedChanges: boolean;
  /** 示例首次修改另存为新作品时的一次性事件，前端据此提示「已另存为你的作品」。 */
  lastSaveCreatedCopy: SavedAsCopyEvent | null;
  /** 前端展示完「已另存为你的作品」提示后调用，清除事件。 */
  acknowledgeSaveCreatedCopy: () => void;
  confirmProjectChange: () => Promise<boolean>;
  pendingProjectChange: boolean;
  resolveProjectChange: (decision: ProjectChangeDecision) => Promise<void>;
  cancelPendingProjectChange: () => void;
  cancelPendingImport: () => void;
  exportProject: () => Promise<void>;
  /** 打开了一个项目时返回 true（取消、读不出来、不是项目文件都是 false）。 */
  importProject: () => Promise<boolean>;
  /** 直接从已知文件 URI 导入 .dance（不经过文件选择器），与 importProject 走同一套解析、恢复与提示。 */
  importProjectFromUri: (uri: string) => Promise<boolean>;
}

export interface UseProjectFileActionsOptions {
  beforeProjectRestore?: () => void;
  /**
   * @deprecated 自动保存已统一上提到全局保存器 ProjectAutoSaver，此选项保留仅作兼容，现为空操作。
   */
  autoSave?: boolean;
}

/** 分享出去的文件用作品名，别人收到时认得出；去掉文件名里不允许的字符。 */
export function shareFileName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned || tx("ChoreoStage 项目");
}

export function useProjectFileActions({
  beforeProjectRestore,
}: UseProjectFileActionsOptions = {}): ProjectFileActions {
  const { state: choreography, dispatch } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const editorState = useEditorStateRef();
  const hasUnsavedChanges = useMemo(() => hasUnsavedProjectChanges(choreography), [choreography]);
  const [saveStatus, setSaveStatus] = useState<ProjectSaveStatus>(() => getProjectSaveStatus(choreography.projectId));
  const [pendingProjectChange, setPendingProjectChange] = useState(false);
  const pendingChange = useRef<PendingProjectChange | null>(null);
  const confirming = useRef<{ state: ChoreographyState; promise: Promise<boolean> } | null>(null);
  const currentProject = useRef(choreography.projectId);
  const lastSavedProjectId = useRef<string | null>(null);
  const saveRequest = useRef(0);
  const importRequest = useRef(0);
  const mounted = useRef(true);
  const latest = useRef({ choreography });
  latest.current = { choreography };
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finishProjectChange = useCallback((request: PendingProjectChange, allowed: boolean) => {
    if (pendingChange.current !== request) return;
    pendingChange.current = null;
    if (mounted.current) setPendingProjectChange(false);
    request.resolve(allowed);
  }, []);

  const cancelPendingProjectChange = useCallback(() => {
    if (pendingChange.current) finishProjectChange(pendingChange.current, false);
  }, [finishProjectChange]);

  if (currentProject.current !== choreography.projectId) {
    currentProject.current = choreography.projectId;
    saveRequest.current += 1;
    importRequest.current += 1;
  }

  useEffect(() => {
    if (lastSavedProjectId.current === choreography.projectId) {
      lastSavedProjectId.current = null;
    } else {
      setSaveStatus(getProjectSaveStatus(choreography.projectId));
    }
    return () => {
      saveRequest.current += 1;
      importRequest.current += 1;
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, [choreography.projectId]);

  useEffect(() => {
    return subscribeProjectSaveStatus((nextStatus, projectId) => {
      if (mounted.current && projectId === currentProject.current) {
        setSaveStatus(nextStatus);
      }
    });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      importRequest.current += 1;
      cancelPendingProjectChange();
    };
  }, [cancelPendingProjectChange]);

  useEffect(() => {
    if (pendingChange.current && !pendingChange.current.isCurrent()) {
      finishProjectChange(pendingChange.current, false);
    }
  }, [choreography, finishProjectChange]);

  const cancelPendingImport = useCallback(() => { importRequest.current += 1; }, []);

  const acknowledgeSaveCreatedCopy = useCallback(() => {
    dispatch({ type: "CLEAR_SAVED_AS_COPY_EVENT" });
  }, [dispatch]);

  const saveWithDetails = useCallback(async (options?: { silent?: boolean }): Promise<{ ok: boolean; savedProjectId: string | null }> => {
    const silent = options?.silent === true;
    const { choreography } = latest.current;
    const editor = editorState.current;
    const request = ++saveRequest.current;
    const projectId = choreography.projectId;
    const fallbackFingerprint = typeof choreography.revision === "number"
      ? undefined
      : projectDraftFingerprint(choreography);
    const isCurrent = () => saveRequest.current === request && currentProject.current === projectId;
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (!silent) {
      setSaveStatus("saving");
      setProjectSaveStatus("saving", projectId);
    }
    try {
      const result = await persistProjectDraft(choreography, editor);
      if (!isCurrent()) {
        // 存上了，只是期间同一个项目又来了更新的保存请求：如实报「存上了」，标记和状态留给后来那次。
        // 项目本身换了才算这次保存作废。
        return currentProject.current === projectId
          ? { ok: true, savedProjectId: result.savedProjectId }
          : { ok: false, savedProjectId: null };
      }
      if (result.savedProjectId !== projectId) {
        currentProject.current = result.savedProjectId;
        lastSavedProjectId.current = result.savedProjectId;
      }
      dispatch({
        type: "MARK_PROJECT_SAVED",
        payload: {
          projectId: result.originalProjectId,
          revision: result.revision,
          fingerprint: fallbackFingerprint,
          savedAsCopy: result.savedAsCopy,
        },
      });
      setSaveStatus("saved");
      setProjectSaveStatus("saved", result.savedProjectId);
      resetTimer.current = setTimeout(() => {
        if (mounted.current && saveRequest.current === request && currentProject.current === result.savedProjectId) {
          setSaveStatus("idle");
          setProjectSaveStatus("idle", result.savedProjectId);
        }
      }, 2000);
      return { ok: true, savedProjectId: result.savedProjectId };
    } catch (caught) {
      if (!isCurrent()) return { ok: false, savedProjectId: null };
      // 自动保存失败不弹窗打断，但一定要让界面看得到（saveStatus = "error"，可点重试）。
      setSaveStatus("error");
      setProjectSaveStatus("error", projectId);
      if (!silent) Alert.alert(tx("保存失败"), describeSaveError(caught));
      return { ok: false, savedProjectId: null };
    }
  }, [dispatch, editorState]);

  const save = useCallback(async (options?: { silent?: boolean }): Promise<boolean> => {
    const result = await saveWithDetails(options);
    return result.ok;
  }, [saveWithDetails]);

  /**
   * 用户选了「不保存继续」：存不上这件事他已经知道并且放下了，红字跟着这个决定收掉。
   * 原来状态一直停在 error：回到首页还挂着「保存失败」，下次打开同一个项目也还在（盲测第 3 轮 4.8）。
   */
  const dismissSaveError = useCallback((projectId: string) => {
    if (getProjectSaveStatus(projectId) !== "error") return;
    if (mounted.current && currentProject.current === projectId) setSaveStatus("idle");
    setProjectSaveStatus("idle", projectId);
  }, []);

  const resolveProjectChange = useCallback(async (decision: ProjectChangeDecision) => {
    const request = pendingChange.current;
    if (!request) return;
    if (decision === "cancel" || !request.isCurrent()) {
      finishProjectChange(request, false);
      return;
    }
    if (request.saving) return;
    if (decision === "discard") {
      dismissSaveError(latest.current.choreography.projectId);
      finishProjectChange(request, true);
      return;
    }
    request.saving = true;
    const saved = await save();
    finishProjectChange(request, saved && request.isCurrent());
  }, [dismissSaveError, finishProjectChange, save]);

  const confirmUnsavedChange = useCallback(async (state: ChoreographyState, saveSettled: () => void) => {
    const fallbackFingerprint = typeof state.revision === "number"
      ? undefined
      : projectDraftFingerprint(state);
    let expectedProjectId = state.projectId;
    const isCurrent = () =>
      mounted.current &&
      isSameDraftRevision(state, latest.current.choreography, expectedProjectId, fallbackFingerprint);
    // 项目是自动保存的：离开前先把最后这点改动存上，存上了就直接走，不打扰用户。
    // 只有存不上（磁盘满、存储损坏）才问：重试，还是不保存离开。
    const firstAttempt = await saveWithDetails({ silent: true }).finally(saveSettled);
    if (firstAttempt.ok) {
      if (firstAttempt.savedProjectId) expectedProjectId = firstAttempt.savedProjectId;
      return isCurrent();
    }
    if (!isCurrent()) return false;
    let decision: ProjectChangeDecision;
    if (Platform.OS === "web" && typeof window !== "undefined") {
      return new Promise<boolean>((resolve) => {
        pendingChange.current = { resolve, isCurrent, saving: false };
        setPendingProjectChange(true);
      });
    } else {
      decision = await new Promise<"cancel" | "discard" | "save">((resolve) => {
        Alert.alert(tx("未能保存"), tx("最近的修改没能存到本机。可以重试保存；选择不保存继续会丢失这些修改。"), [
          { text: tx("取消"), style: "cancel", onPress: () => resolve("cancel") },
          { text: tx("不保存继续"), style: "destructive", onPress: () => resolve("discard") },
          { text: tx("保存并继续"), onPress: () => resolve("save") },
        ], { cancelable: true, onDismiss: () => resolve("cancel") });
      });
    }
    if (decision === "cancel" || !isCurrent()) return false;
    if (decision === "save") {
      const retry = await saveWithDetails();
      if (!retry.ok) return false;
      if (retry.savedProjectId) expectedProjectId = retry.savedProjectId;
    } else {
      dismissSaveError(expectedProjectId);
    }
    return isCurrent();
  }, [dismissSaveError, saveWithDetails]);

  const confirmProjectChange = useCallback(async () => {
    const state = latest.current.choreography;
    // 上一次确认还在存盘、草稿也没再变：连点的这一次跟着它走（同一个结果），不另存一遍、不另问一遍。
    // 已经在问「未能保存」时再来的请求照旧：取消前一个，自己重新走一遍。
    const running = confirming.current;
    if (running && isSameDraftRevision(running.state, state)) return running.promise;
    cancelPendingProjectChange();
    if (!hasUnsavedProjectChanges(state) || !hasProjectContent(state)) return true;
    const entry: { state: ChoreographyState; promise: Promise<boolean> } = {
      state,
      promise: confirmUnsavedChange(state, () => { if (confirming.current === entry) confirming.current = null; }),
    };
    confirming.current = entry;
    return entry.promise;
  }, [cancelPendingProjectChange, confirmUnsavedChange]);

  const exportProject = useCallback(async () => {
    try {
      // 网页上 expo-file-system 是空壳，写不出要分享的文件，一定失败：照「这里用不了分享」说，
      // 不让它抛出一句看不懂的技术报错（盲测 3.28 的弹窗就是这么来的）。
      if (Platform.OS === "web") throw Object.assign(new Error("Sharing a file is not available on web"), { code: "ERR_UNAVAILABLE" });
      const json = exportProjectJSON(choreography, editorState.current);
      const file = new File(Paths.cache, `${shareFileName(choreography.choreography.title)}.dance`);
      file.create({ overwrite: true });
      // SDK 58 起 write() 是异步的：写完再打开分享面板，否则分享出去的是空文件。
      await file.write(json);
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert(tx("已导出"), tx("项目副本已存到 {0}", file.uri));
        return;
      }
      await Sharing.shareAsync(file.uri, {
        dialogTitle: tx("分享项目副本"),
        mimeType: "application/json",
        UTI: "com.choreostage.dance",
      });
    } catch (caught) {
      Alert.alert(tx("项目副本没有分享出去"), describeShareError(caught));
    }
  }, [choreography, editorState]);

  const restoreProjectFromUri = useCallback(async (
    uri: string,
    isCurrent: () => boolean,
  ): Promise<boolean> => {
    try {
      const projectFile = importProjectJSON(await new File(uri).text());
      if (!isCurrent()) return false;
      if (!projectFile?.editor) {
        Alert.alert(tx("导入失败"), tx("这个文件不是有效的 .dance 项目。"));
        return false;
      }

      saveRequest.current += 1;
      beforeProjectRestore?.();
      const restored = projectFileToRestoreData(projectFile, {
        videoInfo: null,
        videoStatus: projectFile.video ? "error" : "none",
        videoError: projectFile.video
          ? { code: "VIDEO_MISSING", message: tx("项目视频需要重新选。") }
          : undefined,
      });
      dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
      editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
      // 只有原来带视频的作品才提醒重新选视频；手工作品直接打开，不弹框（设计稿 M-10、R-19）。
      if (projectFile.video) {
        Alert.alert(tx("项目已导入"), tx("这个作品原来带着视频，请重新选择原视频。"));
      }
      return true;
    } catch {
      if (!isCurrent()) return false;
      Alert.alert(tx("导入失败"), tx("无法读取所选的 .dance 文件。"));
      return false;
    }
  }, [beforeProjectRestore, dispatch, editorDispatch]);

  const beginImportGuard = useCallback(async () => {
    const request = ++importRequest.current;
    if (!(await confirmProjectChange())) return null;
    if (!mounted.current || request !== importRequest.current) return null;
    const accepted = latest.current.choreography;
    const fallbackFingerprint = typeof accepted.revision === "number"
      ? undefined
      : projectDraftFingerprint(accepted);
    return () =>
      mounted.current &&
      request === importRequest.current &&
      isSameDraftRevision(accepted, latest.current.choreography, accepted.projectId, fallbackFingerprint);
  }, [confirmProjectChange]);

  const importProject = useCallback(async () => {
    const isCurrent = await beginImportGuard();
    if (!isCurrent) return false;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "application/octet-stream", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (!isCurrent() || result.canceled) return false;
      return await restoreProjectFromUri(result.assets[0].uri, isCurrent);
    } catch {
      if (!isCurrent()) return false;
      Alert.alert(tx("导入失败"), tx("无法读取所选的 .dance 文件。"));
      return false;
    }
  }, [beginImportGuard, restoreProjectFromUri]);

  const importProjectFromUri = useCallback(async (uri: string) => {
    const trimmed = typeof uri === "string" ? uri.trim() : "";
    if (!trimmed) return false;
    const isCurrent = await beginImportGuard();
    if (!isCurrent) return false;
    return await restoreProjectFromUri(trimmed, isCurrent);
  }, [beginImportGuard, restoreProjectFromUri]);

  return {
    saveStatus,
    save,
    hasUnsavedChanges,
    lastSaveCreatedCopy: choreography.savedAsCopyEvent ?? null,
    acknowledgeSaveCreatedCopy,
    confirmProjectChange,
    pendingProjectChange,
    resolveProjectChange,
    cancelPendingProjectChange,
    cancelPendingImport,
    exportProject,
    importProject,
    importProjectFromUri,
  };
}
