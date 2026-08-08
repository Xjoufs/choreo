import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useState } from "react";
import { Alert } from "react-native";

import { useTranslation } from "../i18n/LanguageContext";
import {
  exportProjectJSON,
  importProjectJSON,
  saveProject,
} from "../services/projectStorage";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";

export interface ProjectFileActions {
  saveStatus: "idle" | "saving" | "saved" | "error";
  save: () => Promise<void>;
  exportProject: () => Promise<void>;
  importProject: () => Promise<void>;
}

export interface UseProjectFileActionsOptions {
  beforeProjectRestore?: () => void;
}

export function useProjectFileActions({
  beforeProjectRestore,
}: UseProjectFileActionsOptions = {}): ProjectFileActions {
  const { state: choreography, dispatch } = useChoreography();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { t } = useTranslation();
  const [saveStatus, setSaveStatus] = useState<ProjectFileActions["saveStatus"]>("idle");

  const save = useCallback(async () => {
    setSaveStatus("saving");
    try {
      const id = await saveProject(choreography, editor);
      setSaveStatus("saved");
      Alert.alert(
        t("settings", "save_success"),
        t("settings", "project_saved", { id: id.slice(-8) }),
      );
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch {
      setSaveStatus("error");
      Alert.alert(t("settings", "save_error"), t("settings", "save_failed"));
    }
  }, [choreography, editor, t]);

  const exportProject = useCallback(async () => {
    try {
      const json = exportProjectJSON(choreography, editor);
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
  }, [choreography, editor, t]);

  const importProject = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "application/octet-stream", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;

      const projectFile = importProjectJSON(
        await new File(result.assets[0].uri).text(),
      );
      if (!projectFile?.editor) {
        Alert.alert("导入失败", "这个文件不是有效的 .dance 项目。");
        return;
      }

      beforeProjectRestore?.();
      const selectedFormationId = projectFile.formations[0]?.formationId ?? null;
      dispatch({
        type: "RESTORE_PROJECT_DATA",
        payload: {
          videoInfo: null,
          videoStatus: projectFile.video?.requiresRelink ? "error" : "none",
          calibration: projectFile.calibration,
          confirmedIds: projectFile.editor.confirmedIds ?? [],
          correctionPointsMap: projectFile.editor.correctionPointsMap ?? {},
          correctedPathsMap: projectFile.editor.correctedPathsMap ?? {},
          formations: projectFile.formations,
          formationMarkers: projectFile.formationMarkers ?? [],
          autoAnalysis: projectFile.autoAnalysis ?? null,
          formationTransitions: projectFile.formationTransitions ?? [],
          selectedFormationId,
        },
      });
      if (projectFile.video?.requiresRelink) {
        dispatch({
          type: "SET_VIDEO_ERROR",
          payload: {
            code: "VIDEO_MISSING",
            message: "项目视频需要重新关联。",
          },
        });
      }
      editorDispatch({
        type: "RESTORE_EDITOR",
        payload: {
          beat: projectFile.editor.lastBeat,
          segment: projectFile.editor.lastSegment,
          selectedId: projectFile.editor.selectedId,
          editMode: projectFile.editor.editMode,
          pathStrength: projectFile.editor.pathStrength,
          visible: projectFile.editor.visible,
          solo: projectFile.editor.solo,
          currentTime: projectFile.editor.currentTime,
          playbackSpeed: projectFile.editor.playbackSpeed,
        },
      });
      Alert.alert(
        "项目已导入",
        ".dance 项目已恢复。视频文件不会嵌入项目，请重新选择原视频。",
      );
    } catch {
      Alert.alert("导入失败", "无法读取所选的 .dance 文件。");
    }
  }, [beforeProjectRestore, dispatch, editorDispatch]);

  return { saveStatus, save, exportProject, importProject };
}
