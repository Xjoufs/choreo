import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useChoreography } from "../src/state/useChoreography";
import { useEditor } from "../src/state/useEditor";
import { useVideoPicker } from "../src/hooks/useVideoPicker";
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
  const { pickVideo, isRealPickerAvailable, isLoading } = useVideoPicker();
  const [picking, setPicking] = useState(false);
  const [savedProjects, setSavedProjects] = useState<SavedProjectEntry[]>([]);

  /* ── Load saved projects on mount ── */
  useEffect(() => {
    getProjectList().then(setSavedProjects).catch(() => {});
  }, []);

  const handleNewChoreography = async () => {
    setPicking(true);

    // Try to pick a real video (falls back to mock when expo-image-picker not available)
    const result = await pickVideo();

    // Set video info in state
    if (result.videoInfo) {
      dispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
    }

    setPicking(false);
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
      Alert.alert("Error", "Project not found");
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

    dispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: {
        videoInfo,
        videoStatus: "loaded",
        calibration: projectFile.calibration,
        confirmedIds: projectFile.editor.confirmedIds,
        correctionPointsMap: projectFile.editor.correctionPointsMap,
        correctedPathsMap: projectFile.editor.correctedPathsMap,
      },
    });
    editorDispatch({
      type: "RESTORE_EDITOR",
      payload: {
        beat: projectFile.editor.lastBeat,
        segment: projectFile.editor.lastSegment,
        selectedId: projectFile.editor.selectedId,
        editMode: projectFile.editor.editMode,
        correctionTool: projectFile.editor.correctionTool,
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
        <Text style={styles.heading}>Visualizing Dance Choreography</Text>

        {/* Saved projects (T-019) */}
        {savedProjects.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Saved Projects</Text>
            <View style={styles.list}>
              {savedProjects.map((proj) => (
                <Pressable
                  key={proj.id}
                  style={styles.card}
                  onPress={() => handleLoadProject(proj.id)}
                >
                  <View style={styles.cardBody}>
                    <Text style={styles.cardTitle}>{proj.title}</Text>
                    <Text style={styles.cardSubtitle}>
                      {proj.dancerCount} dancers · {proj.hasVideo ? "📹" : "🎭"} {proj.hasCalibration ? "📐" : ""}
                    </Text>
                  </View>
                  <View style={styles.cardMeta}>
                    <Feather name="clock" size={14} color="#6b7280" />
                    <Text style={styles.cardBeat}>{new Date(proj.savedAt).toLocaleDateString()}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          </>
        )}

        {/* Works list */}
        <Text style={styles.sectionTitle}>Recent Works</Text>
        <View style={styles.list}>
          {works.map((work) => (
            <Pressable
              key={work.id}
              style={styles.card}
              onPress={handleOpenWork}
            >
              <View style={styles.cardBody}>
                <Text style={styles.cardTitle}>{work.title}</Text>
                <Text style={styles.cardSubtitle}>{work.subtitle}</Text>
              </View>
              <View style={styles.cardMeta}>
                <Feather name="music" size={14} color="#6b7280" />
                <Text style={styles.cardBeat}>{work.beatCount} beats</Text>
              </View>
            </Pressable>
          ))}
        </View>

        {/* New choreography buttons */}
        <Text style={styles.sectionTitle}>Create New</Text>

        <Pressable
          style={[styles.newButton, picking && styles.newButtonDisabled]}
          onPress={handleNewChoreography}
          disabled={picking}
        >
          {picking ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Feather name="plus" size={20} color="#ffffff" />
          )}
          <Text style={styles.newButtonText}>
            {picking ? "Preparing..." : "New Choreography"}
          </Text>
        </Pressable>

        {/* Availability note */}
        <Text style={styles.videoNote}>
          {isRealPickerAvailable
            ? "Select a video from your library to get started."
            : "No video library available. Mock video will be used for preview."}
        </Text>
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
  heading: {
    fontSize: 22,
    fontWeight: "700",
    color: "#1f2937",
    marginBottom: 24,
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
  videoNote: {
    marginTop: 12,
    fontSize: 12,
    color: "#9ca3af",
    textAlign: "center",
    lineHeight: 18,
  },
});
