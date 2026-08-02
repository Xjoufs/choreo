import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { useEffect, useState } from "react";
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
import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../src/constants/theme";
import { useVideoPicker } from "../src/hooks/useVideoPicker";
import { useTranslation } from "../src/i18n/LanguageContext";
import { getProjectList, loadProject } from "../src/services/projectStorage";
import type { SavedProjectEntry } from "../src/services/projectStorage";
import { useChoreography } from "../src/state/useChoreography";
import { useEditor } from "../src/state/useEditor";
import { MOCK_VIDEO_INFO } from "../src/types";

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

export default function HomeScreen() {
  const { dispatch } = useChoreography();
  const { dispatch: editorDispatch } = useEditor();
  const { pickVideo, isRealPickerAvailable, isLoading } = useVideoPicker();
  const { t } = useTranslation();
  const [savedProjects, setSavedProjects] = useState<SavedProjectEntry[]>([]);

  useEffect(() => {
    getProjectList().then(setSavedProjects).catch(() => setSavedProjects([]));
  }, []);

  const resetProjectForVideo = (videoInfo: typeof MOCK_VIDEO_INFO) => {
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
    dispatch({ type: "SET_RECOGNITION_RESULT", payload: null });
    dispatch({ type: "SET_RECOGNITION_STATUS", payload: "idle" });
    dispatch({ type: "SET_RECOGNITION_ERROR", payload: undefined });
    dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] });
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
    const result = await pickVideo();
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

  const handleDemoMode = () => {
    resetProjectForVideo(MOCK_VIDEO_INFO);
    router.push("/editor");
  };

  const handleLoadProject = async (id: string) => {
    const projectFile = await loadProject(id);
    if (!projectFile) {
      Alert.alert(t("settings", "error"), t("settings", "project_not_found"));
      return;
    }

    const videoInfo = projectFile.video
      ? {
          uri: projectFile.video.uri,
          duration: projectFile.video.duration,
          format: projectFile.video.format,
          fileSize: projectFile.video.fileSize,
          width: projectFile.video.width,
          height: projectFile.video.height,
          selectedAt: parseSavedTimestamp(projectFile.video.selectedAt),
        }
      : MOCK_VIDEO_INFO;
    const formations = projectFile.formations ?? [];

    dispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: {
        videoInfo,
        videoStatus: "loaded",
        calibration: projectFile.calibration,
        confirmedIds: projectFile.editor.confirmedIds,
        correctionPointsMap: projectFile.editor.correctionPointsMap,
        correctedPathsMap: projectFile.editor.correctedPathsMap,
        formations,
        formationMarkers: projectFile.formationMarkers ?? [],
        autoAnalysis: projectFile.autoAnalysis ?? null,
        formationTransitions: projectFile.formationTransitions ?? [],
        selectedFormationId: formations[0]?.formationId ?? null,
      },
    });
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
    router.push("/editor");
  };

  const featuredProject = savedProjects[0];
  const remainingProjects = savedProjects.slice(1);
  const importDisabled = !isRealPickerAvailable || isLoading;

  return (
    <SafeAreaView style={styles.safeArea}>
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
        </LinearGradient>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>视频工具</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="开始单人跟拍视频处理"
          onPress={() => router.push("/focus-video")}
          style={({ pressed }) => [
            styles.focusVideoCard,
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.focusVideoIcon}>
            <Feather name="crosshair" size={20} color={STUDIO_COLORS.text} />
          </View>
          <View style={styles.focusVideoCopy}>
            <Text style={styles.focusVideoTitle}>单人跟拍</Text>
            <Text style={styles.focusVideoSubtitle}>
              自动跟随本人，并给其他人的脸打码
            </Text>
          </View>
          <View style={styles.focusVideoAction}>
            <Text style={styles.focusVideoActionText}>开始处理</Text>
            <Feather
              name="chevron-right"
              size={17}
              color={STUDIO_COLORS.text}
            />
          </View>
        </Pressable>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>最近项目</Text>
          {savedProjects.length > 0 && (
            <Text style={styles.sectionCount}>{savedProjects.length} 个</Text>
          )}
        </View>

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
              <StageArtwork compact active={false} />
              <LinearGradient
                pointerEvents="none"
                colors={["transparent", "rgba(9,10,15,0.94)"]}
                style={styles.projectCoverShade}
              />
              <View style={styles.featuredProjectCopy}>
                <View style={styles.projectStatusBadge}>
                  <View
                    style={[
                      styles.projectStatusDot,
                      featuredProject.hasCalibration && styles.projectStatusDotReady,
                    ]}
                  />
                  <Text style={styles.projectStatusText}>
                    {featuredProject.hasCalibration ? "可以继续编辑" : "等待校正"}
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
                      <StageArtwork compact active={false} />
                    </View>
                    <View style={styles.projectCopy}>
                      <Text style={styles.projectTitle} numberOfLines={1}>
                        {project.title}
                      </Text>
                      <Text style={styles.projectMeta}>
                        {project.dancerCount} 人 · {formatSavedDate(project.savedAt)}
                      </Text>
                    </View>
                    <Feather name="chevron-right" size={19} color={STUDIO_COLORS.muted} />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        ) : (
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
        )}

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>先看看怎么用</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开群舞队形示例项目"
          onPress={handleDemoMode}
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
  focusVideoCard: {
    minHeight: 92,
    borderRadius: 20,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  focusVideoIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.accent,
  },
  focusVideoCopy: {
    flex: 1,
    minWidth: 0,
    marginHorizontal: 12,
  },
  focusVideoTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 15,
    fontWeight: "900",
  },
  focusVideoSubtitle: {
    color: STUDIO_COLORS.muted,
    fontSize: 10.5,
    lineHeight: 16,
    marginTop: 4,
  },
  focusVideoAction: {
    maxWidth: 74,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  focusVideoActionText: {
    flexShrink: 1,
    color: STUDIO_COLORS.text,
    fontSize: 10,
    fontWeight: "800",
  },
  featuredProject: {
    height: 190,
    overflow: "hidden",
    borderRadius: STUDIO_RADIUS.card,
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  projectCoverShade: {
    ...StyleSheet.absoluteFillObject,
  },
  featuredProjectCopy: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 14,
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
    height: 50,
    overflow: "hidden",
    borderRadius: 13,
  },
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
