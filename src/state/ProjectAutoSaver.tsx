import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import { setActiveDraftMediaPaths } from "../services/activeDraftMedia";
import { cleanupUnusedProjectVideos } from "../services/projectStorage";
import { hasWatchableVideo } from "../utils/addFormation";
import { hasProjectContent, hasUnsavedProjectChanges } from "./projectDraft";
import { persistProjectDraft, setProjectSaveStatus } from "./projectSaveService";
import { useChoreography } from "./useChoreography";
import { useEditorStateRef } from "./useEditor";

export const AUTO_SAVE_DELAY_MS = 1500;
const SAVED_STATUS_RESET_MS = 2000;

/**
 * 全局唯一的自动保存器：挂在根布局的 ChoreographyProvider + EditorProvider 之内。
 * - 内容改动后按 AUTO_SAVE_DELAY_MS 节流静默写盘（不因连续拖动/播放无限推迟）。
 * - 切到后台 / inactive 时立刻落盘。
 * - 登记当前草稿引用的视频（全 App 只在这里登记），清理孤儿视频时不会删到它。
 * - 换视频（RELINK_VIDEO / REPLACE_VIDEO）导致草稿引用的视频路径变化时，清理孤儿视频文件。
 */
export default function ProjectAutoSaver() {
  const { state: choreography, dispatch } = useChoreography();
  const editorState = useEditorStateRef();
  const hasUnsavedChanges = hasUnsavedProjectChanges(choreography);

  const mounted = useRef(true);
  const latest = useRef({ choreography });
  latest.current = { choreography };
  const currentProject = useRef(choreography.projectId);
  const lastSavedProjectId = useRef<string | null>(null);
  const saveRequest = useRef(0);
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousMediaPath = useRef<string | undefined>(choreography.videoInfo?.mediaPath);
  const lastVideoSource = useRef<number | null>(null);

  if (currentProject.current !== choreography.projectId) {
    currentProject.current = choreography.projectId;
    saveRequest.current += 1;
  }

  const activeVideoMediaPath = choreography.videoInfo?.mediaPath;
  const activeMetaMediaPath = choreography.videoMetadata?.mediaPath;
  useEffect(() => {
    setActiveDraftMediaPaths([activeVideoMediaPath, activeMetaMediaPath]);
  }, [activeVideoMediaPath, activeMetaMediaPath]);

  // When relinking/replacing video swaps out a mediaPath on an unsaved draft, sweep unreferenced files.
  useEffect(() => {
    const prev = previousMediaPath.current;
    previousMediaPath.current = activeVideoMediaPath;
    if (prev && prev !== activeVideoMediaPath) {
      void cleanupUnusedProjectVideos().catch(() => {});
    }
  }, [activeVideoMediaPath]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      saveRequest.current += 1;
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = null;
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = null;
      setActiveDraftMediaPaths([]);
    };
  }, []);

  useEffect(() => () => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = null;
    if (lastSavedProjectId.current === currentProject.current) {
      lastSavedProjectId.current = null;
      return;
    }
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = null;
  }, [choreography.projectId]);

  const flushAutoSave = useCallback(() => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = null;
    const state = latest.current.choreography;
    if (!mounted.current || !hasUnsavedProjectChanges(state) || !hasProjectContent(state)) {
      return;
    }

    const request = ++saveRequest.current;
    const projectId = state.projectId;
    const editor = editorState.current;
    if (resetTimer.current) clearTimeout(resetTimer.current);

    const isStillCurrent = () =>
      mounted.current && saveRequest.current === request && currentProject.current === projectId;

    void (async () => {
      try {
        const result = await persistProjectDraft(state, editor);
        if (!isStillCurrent()) return;
        if (result.savedProjectId !== projectId) {
          currentProject.current = result.savedProjectId;
          lastSavedProjectId.current = result.savedProjectId;
        }
        dispatch({
          type: "MARK_PROJECT_SAVED",
          payload: {
            projectId: result.originalProjectId,
            revision: result.revision,
            savedAsCopy: result.savedAsCopy,
          },
        });
        setProjectSaveStatus("saved", result.savedProjectId);
        resetTimer.current = setTimeout(() => {
          if (mounted.current && saveRequest.current === request && currentProject.current === result.savedProjectId) {
            setProjectSaveStatus("idle", result.savedProjectId);
          }
        }, SAVED_STATUS_RESET_MS);
      } catch {
        if (!isStillCurrent()) return;
        setProjectSaveStatus("error", projectId);
      }
    })();
  }, [dispatch, editorState]);

  // 节流而不是防抖：拖动或连续编辑时每隔 AUTO_SAVE_DELAY_MS 落一次盘。
  useEffect(() => {
    // 新选的视频随即入库。换视频沿用同一项目，旧视频清理由成功写盘后的引用检查负责。
    // 只在来源变化时跳过节流，后续校准、点名等编辑和失败重试仍走原来的保存流程。
    const changedSource = lastVideoSource.current !== choreography.sourceRevision;
    lastVideoSource.current = choreography.sourceRevision;
    if (!hasUnsavedChanges || !hasProjectContent(choreography)) {
      if (autoSaveTimer.current) {
        clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = null;
      }
      return;
    }
    if (changedSource && hasWatchableVideo(choreography.videoInfo?.uri) &&
        !choreography.choreography.formations.length && !choreography.autoAnalysis && !choreography.analysisPreview) {
      flushAutoSave();
      return;
    }
    if (autoSaveTimer.current) return;
    autoSaveTimer.current = setTimeout(flushAutoSave, AUTO_SAVE_DELAY_MS);
  }, [hasUnsavedChanges, choreography, flushAutoSave]);

  // 切到后台（或来电、锁屏）时马上写盘：之后系统随时可能杀掉应用。
  useEffect(() => {
    if (typeof AppState?.addEventListener !== "function") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background" || next === "inactive") flushAutoSave();
    });
    return () => subscription?.remove?.();
  }, [flushAutoSave]);

  return null;
}
