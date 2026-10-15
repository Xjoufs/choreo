import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import StageArtwork from "../src/components/StageArtwork";
import FormationViewerStage from "../src/components/FormationViewerStage";
import ProjectChangeDialog from "../src/components/workflow/ProjectChangeDialog";
import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../src/constants/theme";
import { useVideoPicker } from "../src/hooks/useVideoPicker";
import { useProjectFileActions } from "../src/hooks/useProjectFileActions";
import { useTranslation } from "../src/i18n/LanguageContext";
import { getProjectList, loadProject } from "../src/services/projectStorage";
import type { SavedProjectListEntry } from "../src/services/projectStorage";
import { createEditableProject, projectFileToRestoreData } from "../src/services/projectRestore";
import { resolveProjectVideo } from "../src/services/projectVideoStorage";
import { useChoreography } from "../src/state/useChoreography";
import { useEditorDispatch } from "../src/state/useEditor";
import { projectDraftFingerprint } from "../src/state/projectDraft";
import type { VideoInfo } from "../src/types/video";

function parseSavedTimestamp(value: string | undefined): number {
  if (!value) return Date.now();
  const parsedDate = Date.parse(value);
  if (Number.isFinite(parsedDate)) return parsedDate;
  const parsedNumber = Number(value);
  return Number.isFinite(parsedNumber) ? parsedNumber : Date.now();
}

function formatSavedDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "最近编辑";
  return date.toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
}

function projectStatus(project: SavedProjectListEntry): string {
  if (project.summary.unreadable) return "无法读取项目";
  if (project.summary.hasFormations) {
    return project.summary.hasPreview ? "可继续编辑 · 有待采用预览" : "可继续编辑";
  }
  return project.summary.hasPreview ? "待采用预览" : "尚未创建队形";
}

function ProjectThumbnail({ project }: { project: SavedProjectListEntry }) {
  return project.summary.formation ? (
    <FormationViewerStage dancers={project.summary.formation.dancers} />
  ) : (
    <View style={styles.emptyThumbnail}>
      <Text style={styles.emptyText}>{project.summary.unreadable ? "无法读取" : "暂无队形"}</Text>
    </View>
  );
}

export default function HomeScreen() {
  const { state, dispatch } = useChoreography();
  const projectActions = useProjectFileActions();
  const { cancelPendingProjectChange } = projectActions;
  const editorDispatch = useEditorDispatch();
  const { pickVideo, isRealPickerAvailable, isLoading } = useVideoPicker();
  const { t } = useTranslation();
  const [savedProjects, setSavedProjects] = useState<SavedProjectListEntry[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState(false);
  const listRequest = useRef(0);
  const projectRequest = useRef(0);
  const currentState = useRef(state);
  currentState.current = state;

  const refreshProjects = useCallback(async () => {
    const request = ++listRequest.current;
    setProjectsLoading(true);
    setProjectsError(false);
    try {
      const projects = await getProjectList();
      if (request === listRequest.current) setSavedProjects(projects);
    } catch {
      if (request === listRequest.current) setProjectsError(true);
    } finally {
      if (request === listRequest.current) setProjectsLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void refreshProjects();
    return () => {
      listRequest.current += 1;
      projectRequest.current += 1;
      cancelPendingProjectChange();
    };
  }, [refreshProjects, cancelPendingProjectChange]));

  const resetProjectForVideo = (videoInfo: VideoInfo) => {
    dispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: {
        videoInfo,
        videoStatus: "loaded",
        calibration: null,
        confirmedIds: [],
        correctionPointsMap: {},
        correctedPathsMap: {},
        formations: [],
        formationMarkers: [],
        autoAnalysis: null,
        formationTransitions: [],
        selectedFormationId: null,
      },
    });
    editorDispatch({
      type: "RESTORE_EDITOR",
      payload: {
        beat: 32,
        segment: "Stage",
        selectedId: 1,
        editMode: "Select",
        pathStrength: 80,
        visible: true,
        solo: false,
        currentTime: 0,
        playbackSpeed: 1,
        isPlaying: false,
        selectedPointIndex: null,
      },
    });
  };

  const handleNewProject = async () => {
    const request = ++projectRequest.current;
    const fingerprint = projectDraftFingerprint(state);
    if (!(await projectActions.confirmProjectChange()) || request !== projectRequest.current) return;
    const result = await pickVideo();
    if (request !== projectRequest.current || currentState.current.projectId !== state.projectId ||
      currentState.current.sourceRevision !== state.sourceRevision ||
      projectDraftFingerprint(currentState.current) !== fingerprint) return;
    if (result.status === "success") {
      resetProjectForVideo(result.videoInfo);
      router.push({ pathname: "/editor", params: { autoAnalyze: "1" } });
      return;
    }
    if (result.status === "permission_denied") {
      Alert.alert("需要相册权限", "请在 iPhone 设置中允许 ChoreoStage 读取视频。");
    } else if (result.status === "load_failed") {
      Alert.alert("视频读取失败", "请重新选择一个本地视频。");
    }
  };

  const handleCreateEditableProject = (kind: "demo" | "manual") => {
    const request = ++projectRequest.current;
    const create = () => {
      if (request !== projectRequest.current) return;
      const restored = createEditableProject(kind);
      dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
      editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
      router.push("/editor");
      router.push({
        pathname: "/formation/[formationId]",
        params: { formationId: restored.choreography.formations[0].formationId },
      });
    };
    if (!projectActions.hasUnsavedChanges) return create();
    return projectActions.confirmProjectChange().then((allowed) => { if (allowed) create(); });
  };

  const handleLoadProject = async (id: string) => {
    const request = ++projectRequest.current;
    if (!(await projectActions.confirmProjectChange()) || request !== projectRequest.current) return;
    const acceptedState = currentState.current;
    const fingerprint = projectDraftFingerprint(acceptedState);
    try {
    const projectFile = await loadProject(id);
    if (request !== projectRequest.current || currentState.current.projectId !== acceptedState.projectId ||
      currentState.current.sourceRevision !== acceptedState.sourceRevision ||
      projectDraftFingerprint(currentState.current) !== fingerprint) return;
    if (!projectFile) {
      Alert.alert(t("settings", "error"), t("settings", "project_not_found"));
      return;
    }

    const resolved = resolveProjectVideo(
      projectFile.video?.mediaPath,
      projectFile.video?.uri,
      projectFile.video?.format,
    );
    const videoInfo = resolved.status === "ready" && projectFile.video
      ? {
          uri: resolved.uri,
          mediaPath: resolved.mediaPath,
          duration: projectFile.video.duration,
          format: projectFile.video.format,
          fileSize: projectFile.video.fileSize,
          width: projectFile.video.width,
          height: projectFile.video.height,
          selectedAt: parseSavedTimestamp(projectFile.video.selectedAt),
        }
      : null;
    const restored = projectFileToRestoreData(projectFile, {
      projectId: id,
      videoInfo,
      videoStatus: resolved.status === "ready" ? "loaded" : projectFile.video ? "error" : "none",
    });

    dispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: restored.choreography,
    });
    dispatch({
      type: "SET_VIDEO_ERROR",
      payload: projectFile.video && resolved.status === "relink"
        ? { code: "VIDEO_MISSING", message: resolved.message }
        : undefined,
    });
    editorDispatch({
      type: "RESTORE_EDITOR",
      payload: restored.editor,
    });
    router.push("/editor");
    } catch {
      if (request !== projectRequest.current) return;
      Alert.alert("项目读取失败", "项目内容未更改，请返回首页重试。");
    }
  };

  const featuredProject = savedProjects[0];
  const remainingProjects = savedProjects.slice(1);
  const importDisabled = !isRealPickerAvailable || isLoading;

  return (
    <SafeAreaView style={styles.safeArea}>
      <ProjectChangeDialog actions={projectActions} />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <View>
            <Text style={styles.brand}>ChoreoStage</Text>
            <Text style={styles.brandHint}>iPhone 编舞工作室</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开设置"
            onPress={() => router.push("/settings")}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.pressed,
            ]}
          >
            <Feather name="settings" size={19} color={STUDIO_COLORS.text} />
          </Pressable>
        </View>

        <LinearGradient
          colors={["#1B1C29", "#0C0D13"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.hero}
        >
          <View style={styles.heroGlow} />
          <StageArtwork />
          <View style={styles.heroCopy}>
            <Text style={styles.heroTitle}>把视频变成队形</Text>
            <Text style={styles.heroSubtitle}>
              自动拆解关键队形与过渡，再由你确认和调整。
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="导入舞蹈视频并创建项目"
            disabled={importDisabled}
            onPress={handleNewProject}
            style={({ pressed }) => [
              styles.primaryButton,
              importDisabled && styles.primaryButtonDisabled,
              pressed && styles.pressed,
            ]}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={STUDIO_COLORS.text} />
            ) : (
              <Feather name="plus" size={19} color={STUDIO_COLORS.text} />
            )}
            <Text style={styles.primaryButtonText}>
              {isLoading ? "正在打开相册…" : "导入舞蹈视频"}
            </Text>
            {!isLoading && (
              <Feather name="arrow-up-right" size={18} color={STUDIO_COLORS.text} />
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="手工创建项目"
            onPress={() => handleCreateEditableProject("manual")}
            style={({ pressed }) => [styles.manualButton, pressed && styles.pressed]}
          >
            <Feather name="edit-3" size={17} color={STUDIO_COLORS.text} />
            <Text style={styles.manualButtonText}>手工创建</Text>
          </Pressable>
        </LinearGradient>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>最近项目</Text>
          {savedProjects.length > 0 && (
            <Text style={styles.sectionCount}>{savedProjects.length} 个</Text>
          )}
        </View>

        {projectsLoading && <ActivityIndicator accessibilityLabel="正在加载项目" color={STUDIO_COLORS.accent} />}
        {projectsError && (
          <View style={styles.emptyProjects}>
            <View style={styles.emptyCopy}>
              <Text style={styles.emptyTitle}>项目列表读取失败</Text>
              <Text style={styles.emptyText}>已保存的项目没有被更改。</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="重试加载项目" onPress={refreshProjects} style={styles.manualButton}>
              <Text style={styles.manualButtonText}>重试</Text>
            </Pressable>
          </View>
        )}
        {featuredProject ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`打开项目 ${featuredProject.title}`}
              onPress={() => handleLoadProject(featuredProject.id)}
              style={({ pressed }) => [
                styles.featuredProject,
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.featuredThumbnail}><ProjectThumbnail project={featuredProject} /></View>
              <View style={styles.featuredProjectCopy}>
                <View style={styles.projectStatusBadge}>
                  <View
                    style={[
                      styles.projectStatusDot,
                      featuredProject.summary.hasFormations && styles.projectStatusDotReady,
                    ]}
                  />
                  <Text style={styles.projectStatusText}>
                    {projectStatus(featuredProject)}
                  </Text>
                </View>
                <Text style={styles.featuredProjectTitle} numberOfLines={1}>
                  {featuredProject.title}
                </Text>
                <View style={styles.featuredMetaRow}>
                  <Text style={styles.featuredMeta}>
                    {featuredProject.dancerCount} 人 · {formatSavedDate(featuredProject.savedAt)}
                  </Text>
                  <Feather name="arrow-up-right" size={17} color={STUDIO_COLORS.text} />
                </View>
              </View>
            </Pressable>

            {remainingProjects.length > 0 && (
              <View style={styles.projectList}>
                {remainingProjects.map((project) => (
                  <Pressable
                    key={project.id}
                    accessibilityRole="button"
                    accessibilityLabel={`打开项目 ${project.title}`}
                    onPress={() => handleLoadProject(project.id)}
                    style={({ pressed }) => [
                      styles.projectRow,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.projectThumbnail}>
                      <ProjectThumbnail project={project} />
                    </View>
                    <View style={styles.projectCopy}>
                      <Text style={styles.projectTitle} numberOfLines={1}>
                        {project.title}
                      </Text>
                      <Text style={styles.projectMeta}>
                        {project.dancerCount} 人 · {formatSavedDate(project.savedAt)}
                      </Text>
                      <Text style={styles.projectMeta}>{projectStatus(project)}</Text>
                    </View>
                    <Feather name="chevron-right" size={19} color={STUDIO_COLORS.muted} />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        ) : !projectsLoading && !projectsError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="导入第一段舞蹈视频"
            disabled={importDisabled}
            onPress={handleNewProject}
            style={({ pressed }) => [
              styles.emptyProjects,
              importDisabled && styles.emptyProjectsDisabled,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.emptyIcon}>
              <Feather name="film" size={20} color={STUDIO_COLORS.accent} />
            </View>
            <View style={styles.emptyCopy}>
              <Text style={styles.emptyTitle}>还没有保存的项目</Text>
              <Text style={styles.emptyText}>导入第一段视频，开始标记队形。</Text>
            </View>
            <Feather name="plus" size={20} color={STUDIO_COLORS.muted} />
          </Pressable>
        ) : null}

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>先看看怎么用</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开群舞队形示例项目"
          onPress={() => handleCreateEditableProject("demo")}
          style={({ pressed }) => [styles.demoCard, pressed && styles.pressed]}
        >
          <View style={styles.demoNumber}>
            <Feather name="play" size={16} color={STUDIO_COLORS.text} />
          </View>
          <View style={styles.projectCopy}>
            <View style={styles.demoTitleRow}>
              <Text style={styles.projectTitle}>群舞队形练习</Text>
              <View style={styles.demoBadge}>
                <Text style={styles.demoBadgeText}>示例</Text>
              </View>
            </View>
            <Text style={styles.projectMeta}>6 人 · 可直接拖动和编辑</Text>
          </View>
          <Feather name="arrow-up-right" size={19} color={STUDIO_COLORS.muted} />
        </Pressable>

        <Text style={styles.footerText}>
          {Platform.OS === "web"
            ? "Windows 仅用于检查共享界面布局"
            : "适合固定机位、全舞台基本可见的视频"}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  screen: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  content: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 44,
  },
  topBar: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  brand: {
    color: STUDIO_COLORS.text,
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: -0.6,
  },
  brandHint: {
    color: STUDIO_COLORS.muted,
    fontSize: 11,
    marginTop: 2,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  hero: {
    overflow: "hidden",
    borderRadius: 28,
    padding: 12,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  heroGlow: {
    position: "absolute",
    width: 240,
    height: 240,
    top: -125,
    right: -90,
    borderRadius: 120,
    backgroundColor: "rgba(136,120,255,0.12)",
  },
  heroCopy: {
    paddingHorizontal: 6,
    paddingTop: 16,
  },
  heroTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "900",
    letterSpacing: -0.9,
  },
  heroSubtitle: {
    maxWidth: 280,
    color: STUDIO_COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
  primaryButton: {
    minHeight: 54,
    marginTop: 16,
    borderRadius: 17,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    backgroundColor: STUDIO_COLORS.accent,
    shadowColor: STUDIO_COLORS.accent,
    shadowOpacity: 0.32,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 7 },
    elevation: 6,
  },
  primaryButtonDisabled: { opacity: 0.42 },
  manualButton: { minHeight: 44, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  manualButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  primaryButtonText: {
    flex: 1,
    color: STUDIO_COLORS.text,
    fontSize: 14,
    fontWeight: "900",
    textAlign: "center",
  },
  sectionHeader: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginTop: 26,
    marginBottom: 10,
  },
  sectionTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: -0.35,
  },
  sectionCount: {
    color: STUDIO_COLORS.muted,
    fontSize: 11,
  },
  featuredProject: {
    minHeight: 164,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    overflow: "hidden",
    borderRadius: STUDIO_RADIUS.card,
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  featuredThumbnail: { width: 120, aspectRatio: 1 },
  featuredProjectCopy: {
    flex: 1,
  },
  projectStatusBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 20,
    paddingHorizontal: 9,
    paddingVertical: 5,
    backgroundColor: "rgba(20,21,28,0.78)",
  },
  projectStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: STUDIO_COLORS.warning,
  },
  projectStatusDotReady: {
    backgroundColor: STUDIO_COLORS.success,
  },
  projectStatusText: {
    flexShrink: 1,
    color: STUDIO_COLORS.text,
    fontSize: 9,
    fontWeight: "800",
  },
  featuredProjectTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 19,
    fontWeight: "900",
    marginTop: 9,
  },
  featuredMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 5,
  },
  featuredMeta: {
    color: STUDIO_COLORS.muted,
    fontSize: 11,
  },
  projectList: { gap: 9, marginTop: 9 },
  projectRow: {
    minHeight: 72,
    borderRadius: 18,
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  projectThumbnail: {
    width: 58,
    aspectRatio: 1,
    overflow: "hidden",
    borderRadius: 13,
  },
  emptyThumbnail: { width: "100%", aspectRatio: 1, alignItems: "center", justifyContent: "center", backgroundColor: STUDIO_COLORS.raised, borderRadius: 13 },
  projectCopy: { flex: 1, marginHorizontal: 11 },
  projectTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  projectMeta: {
    color: STUDIO_COLORS.muted,
    fontSize: 10.5,
    marginTop: 4,
  },
  emptyProjects: {
    minHeight: 78,
    borderRadius: 19,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  emptyProjectsDisabled: { opacity: 0.72 },
  emptyIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.raised,
  },
  emptyCopy: { flex: 1, marginLeft: 12 },
  emptyTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  emptyText: {
    color: STUDIO_COLORS.muted,
    fontSize: 10.5,
    marginTop: 4,
  },
  demoCard: {
    minHeight: 72,
    borderRadius: 18,
    padding: 11,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  demoNumber: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.accent,
  },
  demoTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  demoBadge: {
    borderRadius: 7,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: "rgba(104,221,187,0.13)",
  },
  demoBadgeText: {
    color: STUDIO_COLORS.success,
    fontSize: 8.5,
    fontWeight: "900",
  },
  footerText: {
    color: STUDIO_COLORS.muted,
    fontSize: 9.5,
    textAlign: "center",
    marginTop: STUDIO_SPACE.lg,
  },
  pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
});
