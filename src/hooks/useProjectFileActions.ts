import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";

import { projectFileToRestoreData } from "../services/projectRestore";
import { createLocalProjectIdentity } from "../services/projectIdentity";
import { portableVideo } from "../services/portableProject";
import {
  exportProjectJSON,
  importProjectJSON,
  projectShareProblem,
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
  beginSaveDecision,
  getProjectSaveStatus,
  isAwaitingSaveDecision,
  isProjectSourceOpen,
  isSavingProjectCopy,
  persistProjectDraft,
  setProjectSaveStatus,
  subscribeProjectSaveStatus,
  type ProjectSaveStatus,
} from "../state/projectSaveService";
import { tx } from "../i18n/tx";
import { confirmAsync } from "../utils/confirm";
import { displayProjectTitle } from "../text/displayNames";
import { describeSaveError } from "../text/saveErrorText";
import { describeShareError } from "../text/shareErrorText";

export type ProjectChangeDecision = "cancel" | "discard" | "save";

interface PendingProjectChange {
  resolve: (allowed: boolean) => void;
  isCurrent: () => boolean;
  acceptCopy: (projectId: string) => void;
  saving: boolean;
}

export interface ProjectFileActions {
  saveStatus: Exclude<ProjectSaveStatus, "conflict" | "copy-error">;
  saveConflict?: "conflict" | "copy-error";
  saveAsCopy: () => Promise<boolean>;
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
  exportProject: (stillOnPage?: () => boolean) => Promise<void>;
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
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, 60).join("") || tx("ChoreoStage 项目");
}

// 系统面板可能稍后才读取文件。同名作品用独立的临时目录，保留用户认得的附件名。
const completedIOSShares: Directory[] = [];
function removeShareDirectory(directory: Directory | undefined) {
  try { directory?.delete(); } catch { /* 缓存已由系统释放或暂不可写，不影响作品。 */ }
}

function confirmRepairCopy(problem: NonNullable<ReturnType<typeof projectShareProblem>>) {
  const source = problem.preview ? tx("新识别结果") : tx("当前队形");
  const where = problem.number == null ? source : tx("{0} · 第 {1} 张", source, problem.number);
  const reason = {
    duplicate: tx("有舞者编号重复。"),
    time: tx("队形时间缺失或无效。"),
    cards: tx("队形列表已损坏。"),
    dancers: tx("舞者数据不完整。"),
  }[problem.reason];
  return confirmAsync({
    title: tx("这份副本暂时无法导入"),
    message: `${where}\n${reason}\n\n${tx("可以取消并回到作品核对，或仍导出文件留作修复。")}`,
    confirmText: tx("仍导出文件"),
  });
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
  const confirmingRepairCopy = useRef(false);
  const saveRequest = useRef(0);
  const importRequest = useRef(0);
  const mounted = useRef(true);
  const decisions = useRef(new Set<() => void>());
  const latest = useRef({ choreography });
  latest.current = { choreography };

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
    setSaveStatus(getProjectSaveStatus(choreography.projectId));
  }, [choreography.projectId]);

  useEffect(() => {
    // 重新打开原作时 ID 没变，但这是新的干净草稿，不能继承旧页的保存进度或冲突。
    const state = latest.current.choreography;
    if (state.revision !== 0 || state.savedRevision !== 0) return;
    const status = getProjectSaveStatus(state.projectId);
    if (status !== "idle" && status !== "saved") {
      setProjectSaveStatus("idle", state.projectId);
      setSaveStatus("idle");
    }
  }, [choreography.projectId, choreography.sourceRevision]);

  useEffect(() => {
    return subscribeProjectSaveStatus((nextStatus, projectId) => {
      if (mounted.current && projectId === currentProject.current) {
        setSaveStatus(nextStatus);
      }
    }, () => latest.current.choreography);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const release of decisions.current) release();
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

  const saveWithDetails = useCallback(async (
    options?: { silent?: boolean; asCopy?: boolean },
    acceptCopy?: (projectId: string) => void,
  ): Promise<{ ok: boolean; savedProjectId: string | null }> => {
    const silent = options?.silent === true;
    const { choreography } = latest.current;
    const editor = editorState.current;
    const request = ++saveRequest.current;
    const projectId = choreography.projectId;
    const fallbackFingerprint = typeof choreography.revision === "number"
      ? undefined
      : projectDraftFingerprint(choreography);
    const sameSource = () => currentProject.current === projectId &&
      latest.current.choreography.sourceRevision === choreography.sourceRevision &&
      (mounted.current || isProjectSourceOpen(choreography));
    if (!silent) {
      setSaveStatus("saving");
      setProjectSaveStatus("saving", projectId);
    }
    try {
      const copyTitle = options?.asCopy ? tx("{0}（副本）", displayProjectTitle(choreography.choreography.title)) : undefined;
      const result = await persistProjectDraft(choreography, editor, copyTitle);
      if (!sameSource()) return { ok: false, savedProjectId: null };
      if (saveRequest.current !== request ||
          (choreography.isDemo && !options?.asCopy && latest.current.choreography.revision !== choreography.revision)) {
        // 示例的下一次保存也可能来自根自动保存器，提前换项目号会让它无法接收回执。
        return { ok: true, savedProjectId: result.savedProjectId };
      }
      if (result.savedProjectId !== projectId) {
        currentProject.current = result.savedProjectId;
        acceptCopy?.(result.savedProjectId);
      }
      dispatch({
        type: "MARK_PROJECT_SAVED",
        payload: {
          projectId: result.originalProjectId,
          sourceRevision: choreography.sourceRevision,
          revision: result.revision,
          fingerprint: fallbackFingerprint,
          savedAsCopy: result.savedAsCopy,
        },
      });
      if (mounted.current) setSaveStatus("saved");
      setProjectSaveStatus("saved", result.savedProjectId);
      return { ok: true, savedProjectId: result.savedProjectId };
    } catch (caught) {
      if (!sameSource() || saveRequest.current !== request) return { ok: false, savedProjectId: null };
      // 自动保存失败不弹窗打断，但一定要让界面看得到（saveStatus = "error"，可点重试）。
      setProjectSaveStatus(options?.asCopy ? "copy-error" : "error", projectId, caught);
      if (mounted.current) {
        setSaveStatus(getProjectSaveStatus(projectId));
        if (!silent && !options?.asCopy && getProjectSaveStatus(projectId) === "error") Alert.alert(tx("保存失败"), describeSaveError(caught));
      }
      return { ok: false, savedProjectId: null };
    }
  }, [dispatch, editorState]);

  const save = useCallback(async (options?: { silent?: boolean }): Promise<boolean> => {
    if (isSavingProjectCopy(latest.current.choreography)) return false;
    const result = await saveWithDetails(options);
    return result.ok;
  }, [saveWithDetails]);

  const saveAsCopy = useCallback(async () => {
    if (isSavingProjectCopy(latest.current.choreography) || !hasUnsavedProjectChanges(latest.current.choreography)) return false;
    // 用户选择保留这一页的工作。取消离开请求，保存后继续编辑这份新稿。
    cancelPendingProjectChange();
    return (await saveWithDetails({ asCopy: true })).ok;
  }, [cancelPendingProjectChange, saveWithDetails]);

  const resolveProjectChange = useCallback(async (decision: ProjectChangeDecision) => {
    const request = pendingChange.current;
    if (!request) return;
    if (decision === "cancel" || !request.isCurrent()) {
      finishProjectChange(request, false);
      return;
    }
    if (request.saving) return;
    if (decision === "discard") {
      finishProjectChange(request, true);
      return;
    }
    request.saving = true;
    const saved = await saveWithDetails(undefined, request.acceptCopy);
    finishProjectChange(request, saved.ok && request.isCurrent());
  }, [finishProjectChange, saveWithDetails]);

  const confirmUnsavedChange = useCallback(async (state: ChoreographyState, saveSettled: () => void) => {
    const fallbackFingerprint = typeof state.revision === "number"
      ? undefined
      : projectDraftFingerprint(state);
    let expectedProjectId = state.projectId;
    const isCurrent = () => {
      if (!mounted.current) return false;
      const current = latest.current.choreography;
      // 示例第一次存盘后，React 可能还没画出副本，也可能已在重试回调前画完。
      // 只接受原示例或本次存下的副本，来源、修订号仍须一致。
      const id = state.isDemo && current.projectId === state.projectId ? state.projectId : expectedProjectId;
      return isSameDraftRevision(state, current, id, fallbackFingerprint);
    };
    // 项目是自动保存的：离开前先把最后这点改动存上，存上了就直接走，不打扰用户。
    // 只有存不上（磁盘满、存储损坏）才问：重试，还是不保存离开。
    const firstAttempt = await saveWithDetails({ silent: true }).finally(saveSettled);
    if (firstAttempt.ok) {
      if (firstAttempt.savedProjectId) expectedProjectId = firstAttempt.savedProjectId;
      return isCurrent();
    }
    if (!isCurrent()) return false;
    const release = beginSaveDecision(state, decisions.current);
    if (!release) return false;
    try {
      let decision: ProjectChangeDecision;
      if (Platform.OS === "web" && typeof window !== "undefined") {
        return await new Promise<boolean>((resolve) => {
          pendingChange.current = {
            resolve, isCurrent, saving: false,
            acceptCopy: (projectId) => { expectedProjectId = projectId; },
          };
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
      }
      return isCurrent();
    } finally {
      release();
    }
  }, [saveWithDetails]);

  const confirmProjectChange = useCallback(async () => {
    const state = latest.current.choreography;
    if (isSavingProjectCopy(state) || (!pendingChange.current && isAwaitingSaveDecision(state))) return false;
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

  const exportProject = useCallback(async (stillOnPage?: () => boolean) => {
    // 菜单收起、确认、写缓存文件和查询系统面板都可能让出控制权。旧页面不能替新页面打开面板。
    const canPresent = () => mounted.current && (!stillOnPage || stillOnPage()) && AppState?.currentState !== "background" &&
      AppState?.currentState !== "inactive" && isSameDraftRevision(choreography, latest.current.choreography);
    if (!canPresent()) return;
    let staging: Directory | undefined;
    try {
      // 网页上 expo-file-system 是空壳，写不出要分享的文件，一定失败：照「这里用不了分享」说，
      // 不让它抛出一句看不懂的技术报错（盲测 3.28 的弹窗就是这么来的）。
      if (Platform.OS === "web") throw Object.assign(new Error("Sharing a file is not available on web"), { code: "ERR_UNAVAILABLE" });
      const problem = projectShareProblem(choreography);
      if (problem) {
        // 空间不足时，导出可能是留住未保存内容的唯一办法。先说明具体问题，仍允许留存原数据。
        if (confirmingRepairCopy.current) return;
        confirmingRepairCopy.current = true;
        try {
          if (!(await confirmRepairCopy(problem)) || !canPresent()) return;
        } finally {
          confirmingRepairCopy.current = false;
        }
      }
      const json = exportProjectJSON(choreography, editorState.current);
      for (const completed of completedIOSShares.splice(0)) removeShareDirectory(completed);
      const directory = new Directory(Paths.cache, `choreo-share-${createLocalProjectIdentity().projectId}`);
      directory.create();
      staging = directory;
      const file = new File(directory, `${shareFileName(displayProjectTitle(choreography.choreography.title))}.dance`);
      file.create();
      // SDK 58 起 write() 是异步的：写完再打开分享面板，否则分享出去的是空文件。
      await file.write(json);
      if (!canPresent()) return;
      const available = await Sharing.isAvailableAsync();
      if (!canPresent()) return;
      if (!available) {
        staging = undefined; // 提示里给了文件地址，保留这份导出。
        Alert.alert(tx("已导出"), tx("项目副本已存到 {0}", file.uri));
        return;
      }
      await Sharing.shareAsync(file.uri, {
        dialogTitle: tx("分享项目副本"),
        mimeType: "application/json",
        UTI: "com.choreostage.dance",
      });
      // iOS 关闭分享面板后才返回，下一次分享开始时再释放。其他平台由系统管理缓存。
      if (Platform.OS === "ios") completedIOSShares.push(directory);
      staging = undefined;
    } catch (caught) {
      if (canPresent()) Alert.alert(tx("项目副本没有分享出去"), describeShareError(caught));
    } finally {
      removeShareDirectory(staging);
    }
  }, [choreography, editorState]);

  const restoreProjectFromFile = useCallback(async (
    source: { uri: string; file?: { text(): Promise<string> } },
    isCurrent: () => boolean,
  ): Promise<boolean> => {
    try {
      // Web 选片器返回浏览器 File。Expo 原生文件接口在 Web 上无法读取 blob 地址。
      const file = Platform.OS === "web" && source.file ? source.file : new File(source.uri);
      const projectFile = importProjectJSON(await file.text(), "external");
      if (!isCurrent()) return false;
      if (typeof projectFile === "string") {
        const reason = {
          duplicate: tx("同一队形内有舞者编号重复，请核对原作品后重新导出。"),
          time: tx("有队形的时间缺失或无效，请核对原作品后重新导出。"),
          cards: tx("文件里的队形列表已损坏，请从原作品重新导出。"),
          dancers: tx("队形里的舞者数据不完整，请从原作品重新导出。"),
        };
        Alert.alert(tx("导入失败"), reason[projectFile]);
        return false;
      }
      if (!projectFile?.editor) {
        Alert.alert(tx("导入失败"), tx("这个文件不是有效的 .dance 项目。"));
        return false;
      }

      // 外来的 .dance 只带视频描述。设备路径可能恰好指向本机别的作品，逐帧缓存也不能沿用。
      if (projectFile.video) {
        projectFile.video = portableVideo(projectFile.video);
      }
      const restored = projectFileToRestoreData(projectFile, {
        videoInfo: null,
        videoStatus: projectFile.video ? "error" : "none",
        videoError: projectFile.video
          ? { code: "VIDEO_MISSING", message: tx("项目视频需要重新选。") }
          : undefined,
      });
      // 只有损坏的视频描述时，换过去的草稿不会入库。先按自动保存的同一规则判断，保留当前作品。
      if (projectFile.video && !hasProjectContent(restored.choreography)) {
        Alert.alert(tx("导入失败"), tx("文件里只有不完整的视频信息，请从原作品重新导出。"));
        return false;
      }
      saveRequest.current += 1;
      beforeProjectRestore?.();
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
    // 示例首次存盘可能先于界面更新。文件面板关闭时只接受当时已存下的那一个副本。
    const acceptedId = accepted.isDemo ? currentProject.current : accepted.projectId;
    const fallbackFingerprint = typeof accepted.revision === "number"
      ? undefined
      : projectDraftFingerprint(accepted);
    return () => {
      const current = latest.current.choreography;
      const id = current.projectId === accepted.projectId ? accepted.projectId : acceptedId;
      return mounted.current && request === importRequest.current &&
        isSameDraftRevision(accepted, current, id, fallbackFingerprint);
    };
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
      if (result.canceled) return false;
      const source = result.assets[0];
      try {
        if (!isCurrent()) return false;
        return await restoreProjectFromFile(source, isCurrent);
      } finally {
        if (Platform.OS === "web" && source.uri.startsWith("blob:")) URL.revokeObjectURL(source.uri);
      }
    } catch {
      if (!isCurrent()) return false;
      Alert.alert(tx("导入失败"), tx("无法读取所选的 .dance 文件。"));
      return false;
    }
  }, [beginImportGuard, restoreProjectFromFile]);

  const importProjectFromUri = useCallback(async (uri: string) => {
    const trimmed = typeof uri === "string" ? uri.trim() : "";
    if (!trimmed) return false;
    const isCurrent = await beginImportGuard();
    if (!isCurrent) return false;
    return await restoreProjectFromFile({ uri: trimmed }, isCurrent);
  }, [beginImportGuard, restoreProjectFromFile]);

  return {
    // 「保存失败」说的是眼前这份修改还没存上：没有没存的修改，就没有这回事。
    // 存盘服务按项目记着上一回的状态：人选了不保存并离开（草稿作废）、或者同一个项目重新从存储里读出来以后，
    // 不能把那一回的红字带到首页或带回项目里（盲测第 3 轮 4.8）。选了不保存却没走成的，修改还在屏幕上，红字照旧留着。
    saveStatus: saveStatus === "error" || saveStatus === "conflict" || saveStatus === "copy-error"
      ? hasUnsavedChanges ? "error" : "idle"
      : saveStatus === "saved" && hasUnsavedChanges ? "idle" : saveStatus,
    saveConflict: hasUnsavedChanges && (saveStatus === "conflict" || saveStatus === "copy-error") ? saveStatus : undefined,
    saveAsCopy,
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
