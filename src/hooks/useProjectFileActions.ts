import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";

import { useTranslation } from "../i18n/LanguageContext";
import { projectFileToRestoreData } from "../services/projectRestore";
import {
  exportProjectJSON,
  importProjectJSON,
  saveProject,
} from "../services/projectStorage";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import { hasProjectContent, hasUnsavedProjectChanges, projectDraftFingerprint } from "../state/projectDraft";
import { tx } from "../i18n/tx";

export type ProjectChangeDecision = "cancel" | "discard" | "save";

interface PendingProjectChange {
  resolve: (allowed: boolean) => void;
  isCurrent: () => boolean;
  saving: boolean;
}

export interface ProjectFileActions {
  saveStatus: "idle" | "saving" | "saved" | "error";
  save: () => Promise<boolean>;
  hasUnsavedChanges: boolean;
  confirmProjectChange: () => Promise<boolean>;
  pendingProjectChange: boolean;
  resolveProjectChange: (decision: ProjectChangeDecision) => Promise<void>;
  cancelPendingProjectChange: () => void;
  cancelPendingImport: () => void;
  exportProject: () => Promise<void>;
  /** 打开了一个项目时返回 true（取消、读不出来、不是项目文件都是 false）。 */
  importProject: () => Promise<boolean>;
}

export interface UseProjectFileActionsOptions {
  beforeProjectRestore?: () => void;
  /**
   * 项目始终自动保存到本机：任何会进项目文件的改动（手工项目、还没识别的项目也一样），
   * 隔一小会儿静默存一次；切到后台时立刻存。失败会把 saveStatus 置为 "error"，界面上提示重试。
   */
  autoSave?: boolean;
}

const AUTO_SAVE_DELAY_MS = 1500;

/** 分享出去的文件用作品名，别人收到时认得出；去掉文件名里不允许的字符。 */
export function shareFileName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned || tx("ChoreoStage 项目");
}

export function useProjectFileActions({
  beforeProjectRestore,
  autoSave = false,
}: UseProjectFileActionsOptions = {}): ProjectFileActions {
  const { state: choreography, dispatch } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const editorState = useEditorStateRef();
  const { t } = useTranslation();
  const hasUnsavedChanges = useMemo(() => hasUnsavedProjectChanges(choreography), [choreography]);
  const [saveStatus, setSaveStatus] = useState<ProjectFileActions["saveStatus"]>("idle");
  const [pendingProjectChange, setPendingProjectChange] = useState(false);
  const pendingChange = useRef<PendingProjectChange | null>(null);
  const currentProject = useRef(choreography.projectId);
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
    setSaveStatus("idle");
    return () => {
      saveRequest.current += 1;
      importRequest.current += 1;
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, [choreography.projectId]);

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

  const save = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    const { choreography } = latest.current;
    const editor = editorState.current;
    const request = ++saveRequest.current;
    const projectId = choreography.projectId;
    const fingerprint = projectDraftFingerprint(choreography);
    const isCurrent = () => saveRequest.current === request && currentProject.current === projectId;
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (!silent) setSaveStatus("saving");
    try {
      await saveProject(choreography, editor);
      if (!isCurrent()) return false;
      dispatch({ type: "MARK_PROJECT_SAVED", payload: { projectId, fingerprint } });
      setSaveStatus("saved");
      resetTimer.current = setTimeout(() => {
        if (isCurrent()) setSaveStatus("idle");
      }, 2000);
      return true;
    } catch {
      if (!isCurrent()) return false;
      // 自动保存失败不弹窗打断，但一定要让界面看得到（saveStatus = "error"，可点重试）。
      setSaveStatus("error");
      if (!silent) Alert.alert(t("settings", "save_error"), t("settings", "save_failed"));
      return false;
    }
  }, [dispatch, t]);

  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushAutoSave = useCallback(() => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = null;
    const state = latest.current.choreography;
    if (!mounted.current || !hasUnsavedProjectChanges(state) || !hasProjectContent(state)) return;
    void save({ silent: true });
  }, [save]);
  // 节流而不是防抖：播放、拖动时状态一直在变，防抖会让保存一直往后推。
  useEffect(() => {
    if (!autoSave || !hasUnsavedChanges || !hasProjectContent(choreography)) return;
    if (autoSaveTimer.current) return;
    autoSaveTimer.current = setTimeout(flushAutoSave, AUTO_SAVE_DELAY_MS);
  }, [autoSave, hasUnsavedChanges, choreography, flushAutoSave]);
  useEffect(() => () => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = null;
  }, []);
  // 切到后台（或来电、锁屏）时马上写盘：之后系统随时可能杀掉应用。
  useEffect(() => {
    if (!autoSave || typeof AppState?.addEventListener !== "function") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background" || next === "inactive") flushAutoSave();
    });
    return () => subscription?.remove?.();
  }, [autoSave, flushAutoSave]);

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
    const saved = await save();
    finishProjectChange(request, saved && request.isCurrent());
  }, [finishProjectChange, save]);

  const confirmProjectChange = useCallback(async () => {
    cancelPendingProjectChange();
    const state = latest.current.choreography;
    if (!hasUnsavedProjectChanges(state)) return true;
    const fingerprint = projectDraftFingerprint(state);
    const isCurrent = () => mounted.current && latest.current.choreography.projectId === state.projectId &&
      latest.current.choreography.sourceRevision === state.sourceRevision &&
      projectDraftFingerprint(latest.current.choreography) === fingerprint;
    // 项目是自动保存的：离开前先把最后这点改动存上，存上了就直接走，不打扰用户。
    // 只有存不上（磁盘满、存储损坏）才问：重试，还是不保存离开。
    if (await save({ silent: true })) return isCurrent();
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
    if (decision === "save" && !(await save())) return false;
    return isCurrent();
  }, [cancelPendingProjectChange, save]);

  const exportProject = useCallback(async () => {
    try {
      const json = exportProjectJSON(choreography, editorState.current);
      const file = new File(Paths.cache, `${shareFileName(choreography.choreography.title)}.dance`);
      file.create({ overwrite: true });
      // SDK 58 起 write() 是异步的：写完再打开分享面板，否则分享出去的是空文件。
      await file.write(json);
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert(t("settings", "exported"), tx("项目副本已存到 {0}", file.uri));
        return;
      }
      await Sharing.shareAsync(file.uri, {
        dialogTitle: tx("分享项目副本"),
        mimeType: "application/json",
        UTI: "public.json",
      });
    } catch {
      Alert.alert(t("settings", "error"), t("settings", "export_failed"));
    }
  }, [choreography, editorState, t]);

  const importProject = useCallback(async () => {
    const request = ++importRequest.current;
    const state = latest.current.choreography;
    const fingerprint = projectDraftFingerprint(state);
    const isCurrent = () => mounted.current && request === importRequest.current &&
      latest.current.choreography.projectId === state.projectId &&
      latest.current.choreography.sourceRevision === state.sourceRevision &&
      projectDraftFingerprint(latest.current.choreography) === fingerprint;
    if (!(await confirmProjectChange()) || !isCurrent()) return false;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "application/octet-stream", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (!isCurrent() || result.canceled) return false;

      const projectFile = importProjectJSON(
        await new File(result.assets[0].uri).text(),
      );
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
          ? { code: "VIDEO_MISSING", message: tx("项目视频需要重新关联。") }
          : undefined,
      });
      dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
      editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
      Alert.alert(
        tx("项目已导入"),
        tx(".dance 项目已恢复。视频文件不会嵌入项目，请重新选择原视频。"),
      );
      return true;
    } catch {
      if (!isCurrent()) return false;
      Alert.alert(tx("导入失败"), tx("无法读取所选的 .dance 文件。"));
      return false;
    }
  }, [beforeProjectRestore, confirmProjectChange, dispatch, editorDispatch]);

  return { saveStatus, save, exportProject, importProject,
    hasUnsavedChanges, confirmProjectChange, pendingProjectChange, resolveProjectChange,
    cancelPendingProjectChange, cancelPendingImport };
}
