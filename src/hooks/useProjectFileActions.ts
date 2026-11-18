import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";

import { useTranslation } from "../i18n/LanguageContext";
import { projectFileToRestoreData } from "../services/projectRestore";
import {
  exportProjectJSON,
  importProjectJSON,
  saveProject,
} from "../services/projectStorage";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import { hasUnsavedProjectChanges, projectDraftFingerprint } from "../state/projectDraft";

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
  importProject: () => Promise<void>;
}

export interface UseProjectFileActionsOptions {
  beforeProjectRestore?: () => void;
  /**
   * 有识别结果的项目自动保存：识别结果、确认、改错、队形有变化后隔一小会儿静默存一次。
   * 检测加点名要等几分钟，不能只存在内存里（应用被杀掉就全没了）。
   */
  autoSave?: boolean;
}

const AUTO_SAVE_DELAY_MS = 1500;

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
      const id = await saveProject(choreography, editor);
      if (!isCurrent()) return false;
      dispatch({ type: "MARK_PROJECT_SAVED", payload: { projectId, fingerprint } });
      setSaveStatus("saved");
      if (!silent) Alert.alert(
        t("settings", "save_success"),
        t("settings", "project_saved", { id: id.slice(-8) }),
      );
      resetTimer.current = setTimeout(() => {
        if (isCurrent()) setSaveStatus("idle");
      }, 2000);
      return true;
    } catch {
      if (!isCurrent()) return false;
      if (silent) return false; // 自动保存失败不打扰；下一次改动或手动保存时再试。
      setSaveStatus("error");
      Alert.alert(t("settings", "save_error"), t("settings", "save_failed"));
      return false;
    }
  }, [dispatch, t]);

  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analysisPreview = choreography.analysisPreview;
  const autoAnalysis = choreography.autoAnalysis;
  const savedFormations = choreography.choreography.formations;
  const savedTransitions = choreography.formationTransitions;
  useEffect(() => {
    if (!autoSave || (!analysisPreview && !autoAnalysis)) return;
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(() => {
      autoSaveTimer.current = null;
      if (mounted.current && hasUnsavedProjectChanges(latest.current.choreography)) void save({ silent: true });
    }, AUTO_SAVE_DELAY_MS);
    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = null;
    };
  }, [autoSave, analysisPreview, autoAnalysis, savedFormations, savedTransitions, save]);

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
    let decision: ProjectChangeDecision;
    if (Platform.OS === "web" && typeof window !== "undefined") {
      return new Promise<boolean>((resolve) => {
        pendingChange.current = { resolve, isCurrent, saving: false };
        setPendingProjectChange(true);
      });
    } else {
      decision = await new Promise<"cancel" | "discard" | "save">((resolve) => {
        Alert.alert("未保存的修改", "请先保存，或明确放弃当前修改。", [
          { text: "取消", style: "cancel", onPress: () => resolve("cancel") },
          { text: "不保存继续", style: "destructive", onPress: () => resolve("discard") },
          { text: "保存并继续", onPress: () => resolve("save") },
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
      const file = new File(Paths.cache, `choreostage-${Date.now()}.dance`);
      file.create({ overwrite: true });
      file.write(json);
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert(t("settings", "exported"), `项目文件已保存到 ${file.uri}`);
        return;
      }
      await Sharing.shareAsync(file.uri, {
        dialogTitle: "导出 ChoreoStage 项目",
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
    if (!(await confirmProjectChange()) || !isCurrent()) return;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "application/octet-stream", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (!isCurrent() || result.canceled) return;

      const projectFile = importProjectJSON(
        await new File(result.assets[0].uri).text(),
      );
      if (!isCurrent()) return;
      if (!projectFile?.editor) {
        Alert.alert("导入失败", "这个文件不是有效的 .dance 项目。");
        return;
      }

      saveRequest.current += 1;
      beforeProjectRestore?.();
      const restored = projectFileToRestoreData(projectFile, {
        videoInfo: null,
        videoStatus: projectFile.video ? "error" : "none",
        videoError: projectFile.video
          ? { code: "VIDEO_MISSING", message: "项目视频需要重新关联。" }
          : undefined,
      });
      dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
      editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
      Alert.alert(
        "项目已导入",
        ".dance 项目已恢复。视频文件不会嵌入项目，请重新选择原视频。",
      );
    } catch {
      if (!isCurrent()) return;
      Alert.alert("导入失败", "无法读取所选的 .dance 文件。");
    }
  }, [beforeProjectRestore, confirmProjectChange, dispatch, editorDispatch]);

  return { saveStatus, save, exportProject, importProject,
    hasUnsavedChanges, confirmProjectChange, pendingProjectChange, resolveProjectChange,
    cancelPendingProjectChange, cancelPendingImport };
}
