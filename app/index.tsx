import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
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

import { useChoreography } from "../src/state/useChoreography";
import { useEditor } from "../src/state/useEditor";
import { useVideoPicker, useWebVideoPicker } from "../src/hooks/useVideoPicker";
import { useTranslation } from "../src/i18n/LanguageContext";
import { INK, MUTED } from "../src/constants/theme";
import { MOCK_VIDEO_INFO } from "../src/types";
import { getProjectList, loadProject } from "../src/services/projectStorage";
import type { SavedProjectEntry } from "../src/services/projectStorage";

interface WorkItem {
  id: number;
  title: string;
  subtitle: string;
  beatCount: number;
}

const MOCK_WORKS: WorkItem[] = [
  { id: 1, title: "Spring Rehearsal", subtitle: "Contemporary · 4 dancers", beatCount: 32 },
  { id: 2, title: "Duet Study", subtitle: "Partner work · 2 dancers", beatCount: 48 },
  { id: 3, title: "Group Formation", subtitle: "Ensemble · 6 dancers", beatCount: 64 },
];

function parseSavedTimestamp(value: string | undefined): number {
  if (!value) return Date.now();
  const parsedDate = Date.parse(value);
  if (Number.isFinite(parsedDate)) return parsedDate;
  const parsedNumber = Number(value);
  return Number.isFinite(parsedNumber) ? parsedNumber : Date.now();
}

export default function HomeScreen() {
  const works = useMemo(() => MOCK_WORKS, []);
  const { dispatch } = useChoreography();
  const { dispatch: editorDispatch } = useEditor();
  // T-047B: Web 端使用 useWebVideoPicker（DOM-based file input），原生使用 expo-image-picker
  const nativePicker = useVideoPicker();
  const webPicker = useWebVideoPicker();
  const isWeb = Platform.OS === "web";
  const { pickVideo, isRealPickerAvailable, isLoading } = isWeb
    ? ({
        pickVideo: webPicker.pickVideo,
        isRealPickerAvailable: webPicker.isRealPickerAvailable,
        isLoading: webPicker.isLoading,
      })
    : nativePicker;
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const [savedProjects, setSavedProjects] = useState<SavedProjectEntry[]>([]);

  /* ── Load saved projects on mount ── */
  useEffect(() => {
    getProjectList().then(setSavedProjects).catch(() => {});
  }, []);

  const handleNewChoreography = async () => {
    setPicking(true);
    const result = await pickVideo();
    setPicking(false);

    // T-047B: useWebVideoPicker 只返回 success/cancel/load_failed，兼容两种形状
    if (result.status === "success") {
      dispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
      router.push("/editor");
    } else if (result.status === "cancel") {
      Alert.alert("已取消", "未选择视频，已留在首页");
    } else if (result.status === "permission_denied") {
      Alert.alert("需要权限", "请在系统设置中允许访问相册");
    } else {
      // load_failed / unsupported
      Alert.alert("加载失败", "视频选择出错，请重试或使用演示模式");
    }
  };

  const handleDemoMode = () => {
    dispatch({ type: "SET_VIDEO_INFO", payload: MOCK_VIDEO_INFO });
    dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
    router.push("/editor");
  };

  const handleOpenWork = () => {
    // Open existing work — auto-set mock video if none loaded
    dispatch({ type: "SET_VIDEO_INFO", payload: MOCK_VIDEO_INFO });
    dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
    router.push("/editor");
  };

  /** Load a saved project from persistent project storage (T-019). */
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
        selectedFormationId: formations.length > 0 ? formations[formations.length - 1].formationId : null,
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

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
      >
        {/* Settings gear button */}
        <View style={styles.headerRow}>
          <Text style={styles.heading}>{t("home", "heading")}</Text>
          <Pressable
            style={styles.settingsBtn}
            onPress={() => router.push("/settings")}
          >
            <Feather name="settings" size={22} color={INK} />
          </Pressable>
        </View>

        {/* Saved projects (T-019) — visually distinct: bordered card with date */}
        {savedProjects.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>{t("home", "section_saved")}</Text>
            <View style={styles.list}>
              {savedProjects.map((proj) => (
                <Pressable
                  key={proj.id}
                  style={styles.savedCard}
                  onPress={() => handleLoadProject(proj.id)}
                >
                  <View style={styles.savedCardBody}>
                    <Text style={styles.savedCardTitle}>{proj.title}</Text>
                    <Text style={styles.savedCardSubtitle}>
                      {proj.dancerCount} {t("home", "dancers")} · {proj.hasVideo ? "📹" : "🎭"} {proj.hasCalibration ? "📐" : ""}
                    </Text>
                  </View>
                  <View style={styles.savedCardMeta}>
                    <Feather name="clock" size={14} color={MUTED} />
                    <Text style={styles.savedCardDate}>{new Date(proj.savedAt).toLocaleDateString()}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          </>
        )}

        {/* Demo projects — visually distinct: dashed border + badge */}
        <Text style={styles.sectionTitle}>{t("home", "section_demo")}</Text>
        <View style={styles.list}>
          {works.map((work) => (
            <Pressable
              key={work.id}
              style={styles.demoCard}
              onPress={handleOpenWork}
            >
              <View style={styles.demoCardBody}>
                <View style={styles.demoCardTitleRow}>
                  <Text style={styles.demoCardTitle}>{work.title}</Text>
                  <View style={styles.demoBadge}>
                    <Text style={styles.demoBadgeText}>{t("home", "demo_badge")}</Text>
                  </View>
                </View>
                <Text style={styles.demoCardSubtitle}>{work.subtitle}</Text>
              </View>
              <View style={styles.demoCardMeta}>
                <Feather name="music" size={14} color={MUTED} />
                <Text style={styles.demoCardBeat}>{work.beatCount} {t("home", "beats")}</Text>
              </View>
            </Pressable>
          ))}
        </View>

        <Text style={styles.sectionTitle}>单人跟拍</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="开始单人跟拍视频处理"
          onPress={() => router.push("/focus-video")}
          style={styles.focusVideoCard}
        >
          <View style={styles.focusVideoCopy}>
            <Text style={styles.focusVideoTitle}>单人跟拍</Text>
            <Text style={styles.focusVideoSubtitle}>
              自动跟随本人，并给其他人的脸打码
            </Text>
          </View>
          <View style={styles.focusVideoAction}>
            <Text style={styles.focusVideoActionText}>开始处理</Text>
            <Feather name="chevron-right" size={18} color="#ffffff" />
          </View>
        </Pressable>

        {/* New choreography buttons */}
        <Text style={styles.sectionTitle}>{t("home", "section_create")}</Text>

        {/* Import video button */}
        <Pressable
          style={[styles.newButton, (!isRealPickerAvailable || picking) && styles.newButtonDisabled]}
          onPress={handleNewChoreography}
          disabled={!isRealPickerAvailable || picking}
        >
          {picking ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Feather name="plus" size={20} color="#ffffff" />
          )}
          <Text style={styles.newButtonText}>
            {picking ? t("home", "preparing") : t("home", "new_choreography")}
          </Text>
        </Pressable>

        {/* Demo mode button */}
        <Pressable
          style={styles.demoButton}
          onPress={handleDemoMode}
        >
          <Feather name="play-circle" size={20} color="#6366f1" />
          <Text style={styles.demoButtonText}>
            {t("home", "demo_mode")}
          </Text>
        </Pressable>

        {/* Availability note */}
        {isRealPickerAvailable ? (
          <Text style={styles.videoNote}>{t("home", "video_note_picker")}</Text>
        ) : (
          <Text style={styles.videoNoteWarning}>
            {t("home", "video_note_fallback")}
          </Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#f7f8f7",
  },
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 24,
    paddingBottom: 40,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 24,
  },
  heading: {
    fontSize: 22,
    fontWeight: "700",
    color: "#1f2937",
  },
  settingsBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 20,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: "#6b7280",
    marginBottom: 10,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  list: {
    gap: 12,
    marginBottom: 24,
  },
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 10,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  cardBody: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#1f2937",
    marginBottom: 4,
  },
  cardSubtitle: {
    fontSize: 13,
    color: "#6b7280",
  },
  cardMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: 12,
  },
  cardBeat: {
    fontSize: 12,
    color: "#6b7280",
  },
  focusVideoCard: {
    minHeight: 86,
    marginBottom: 24,
    borderRadius: 12,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1f2937",
  },
  focusVideoCopy: {
    flex: 1,
    minWidth: 0,
    marginRight: 12,
  },
  focusVideoTitle: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "700",
  },
  focusVideoSubtitle: {
    color: "#d1d5db",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  focusVideoAction: {
    maxWidth: 82,
    flexDirection: "row",
    alignItems: "center",
  },
  focusVideoActionText: {
    flexShrink: 1,
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
  },
  newButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#6366f1",
    borderRadius: 10,
    paddingVertical: 14,
  },
  newButtonDisabled: {
    opacity: 0.6,
  },
  newButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#ffffff",
  },
  demoButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#ffffff",
    borderRadius: 10,
    paddingVertical: 14,
    marginTop: 10,
    borderWidth: 1.5,
    borderColor: "#6366f1",
  },
  demoButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#6366f1",
  },
  videoNote: {
    marginTop: 12,
    fontSize: 12,
    color: "#9ca3af",
    textAlign: "center",
    lineHeight: 18,
  },
  videoNoteWarning: {
    marginTop: 12,
    fontSize: 12,
    color: "#dc2626",
    textAlign: "center",
    fontWeight: "600",
    lineHeight: 18,
  },

  /* ── Saved project card (solid, premium) ── */
  savedCard: {
    backgroundColor: "#ffffff",
    borderRadius: 10,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1.5,
    borderColor: "#00877e",
    borderLeftWidth: 4,
    borderLeftColor: "#00877e",
  },
  savedCardBody: {
    flex: 1,
  },
  savedCardTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1f2937",
    marginBottom: 4,
  },
  savedCardSubtitle: {
    fontSize: 13,
    color: MUTED,
  },
  savedCardMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: 12,
  },
  savedCardDate: {
    fontSize: 12,
    color: MUTED,
  },

  /* ── Demo project card (dashed border + badge) ── */
  demoCard: {
    backgroundColor: "#fafafc",
    borderRadius: 10,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderStyle: "dashed",
  },
  demoCardBody: {
    flex: 1,
  },
  demoCardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  demoCardTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#6b7280",
  },
  demoBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "#f3f4f6",
  },
  demoBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: MUTED,
  },
  demoCardSubtitle: {
    fontSize: 13,
    color: MUTED,
  },
  demoCardMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: 12,
  },
  demoCardBeat: {
    fontSize: 12,
    color: MUTED,
  },
});
