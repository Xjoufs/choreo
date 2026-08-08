import { Feather } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import {
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import FormationEditor from "../components/FormationEditor";
import Header from "../components/Header";
import VideoPanel from "../components/VideoPanel";
import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../constants/theme";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import type { Formation } from "../types/formation";

export default function FormationEditorScreen() {
  const params = useLocalSearchParams<{ formationId?: string | string[] }>();
  const formationId = Array.isArray(params.formationId)
    ? params.formationId[0]
    : params.formationId;
  const { state: choreo, dispatch } = useChoreography();
  const { dispatch: editorDispatch } = useEditor();
  const projectActions = useProjectFileActions();
  const [videoExpanded, setVideoExpanded] = useState(false);

  const formations = choreo.choreography.formations;
  const currentFormation = formations.find(
    (item) => item.formationId === formationId,
  );
  const currentIndex = formations.findIndex(
    (item) => item.formationId === formationId,
  );
  const previousFormation = currentIndex > 0 ? formations[currentIndex - 1] : null;
  const nextFormation =
    currentIndex >= 0 && currentIndex < formations.length - 1
      ? formations[currentIndex + 1]
      : null;

  useEffect(() => {
    if (
      !currentFormation ||
      choreo.selectedFormationId === currentFormation.formationId
    ) {
      return;
    }
    dispatch({
      type: "SET_SELECTED_FORMATION_ID",
      payload: currentFormation.formationId,
    });
  }, [choreo.selectedFormationId, currentFormation, dispatch]);

  useEffect(() => {
    return () => {
      editorDispatch({ type: "SET_PLAYING", payload: false });
    };
  }, [editorDispatch]);

  if (!currentFormation) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.invalidState}>
          <Feather name="alert-circle" size={34} color={STUDIO_COLORS.muted} />
          <Text accessibilityRole="header" style={styles.invalidTitle}>
            队形不存在
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回复核"
            style={({ pressed }) => [
              styles.returnButton,
              pressed && styles.buttonPressed,
            ]}
            onPress={() => router.replace("/editor")}
          >
            <Feather name="arrow-left" size={18} color={STUDIO_COLORS.text} />
            <Text style={styles.returnButtonText}>返回复核</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const canUndo =
    choreo.formationEditHistoryPast.at(-1)?.selectedFormationId ===
    currentFormation.formationId;
  const canRedo =
    choreo.formationEditHistoryFuture[0]?.selectedFormationId ===
    currentFormation.formationId;

  const handleVideoDisclosure = () => {
    if (videoExpanded) {
      editorDispatch({ type: "SET_PLAYING", payload: false });
      setVideoExpanded(false);
      return;
    }
    setVideoExpanded(true);
  };

  const returnToVideoRelink = () => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    router.replace("/editor");
  };

  const handleUndo = () => {
    if (!canUndo) return;
    dispatch({ type: "UNDO_FORMATION_EDIT" });
  };

  const handleRedo = () => {
    if (!canRedo) return;
    dispatch({ type: "REDO_FORMATION_EDIT" });
  };

  const navigateToFormation = (formation: Formation | null) => {
    if (!formation) return;
    dispatch({
      type: "SET_SELECTED_FORMATION_ID",
      payload: formation.formationId,
    });
    router.replace({
      pathname: "/formation/[formationId]",
      params: { formationId: formation.formationId },
    });
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <Header
        title={String(currentFormation.name ?? "")}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSave={() => void projectActions.save()}
        saveStatus={projectActions.saveStatus}
      />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={videoExpanded ? "收起视频参考" : "展开视频参考"}
        accessibilityState={{ expanded: videoExpanded }}
        style={({ pressed }) => [
          styles.videoDisclosure,
          pressed && styles.videoDisclosurePressed,
        ]}
        onPress={handleVideoDisclosure}
      >
        <View style={styles.videoDisclosureLabel}>
          <Feather name="video" size={17} color={STUDIO_COLORS.accent} />
          <Text style={styles.videoDisclosureText}>视频参考</Text>
        </View>
        <Feather
          name={videoExpanded ? "chevron-up" : "chevron-down"}
          size={19}
          color={STUDIO_COLORS.muted}
        />
      </Pressable>

      {videoExpanded ? (
        <VideoPanel variant="compact" onRelinkVideo={returnToVideoRelink} />
      ) : null}

      <View style={styles.editorArea}>
        {choreo.selectedFormationId === currentFormation.formationId ? (
          <FormationEditor showToolbar={false} showFooter={false} />
        ) : null}
      </View>

      <View style={styles.navigationBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一个队形"
          accessibilityState={{ disabled: !previousFormation }}
          disabled={!previousFormation}
          style={({ pressed }) => [
            styles.navigationButton,
            !previousFormation && styles.navigationButtonDisabled,
            pressed && previousFormation && styles.buttonPressed,
          ]}
          onPress={() => navigateToFormation(previousFormation)}
        >
          <Feather name="chevron-left" size={18} color={STUDIO_COLORS.text} />
          <Text style={styles.navigationButtonText}>上一个</Text>
        </Pressable>

        <Text style={styles.positionText}>
          {currentIndex + 1} / {formations.length}
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一个队形"
          accessibilityState={{ disabled: !nextFormation }}
          disabled={!nextFormation}
          style={({ pressed }) => [
            styles.navigationButton,
            !nextFormation && styles.navigationButtonDisabled,
            pressed && nextFormation && styles.buttonPressed,
          ]}
          onPress={() => navigateToFormation(nextFormation)}
        >
          <Text style={styles.navigationButtonText}>下一个</Text>
          <Feather name="chevron-right" size={18} color={STUDIO_COLORS.text} />
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
  },
  invalidState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.lg,
  },
  invalidTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 18,
    fontWeight: "800",
  },
  returnButton: {
    minHeight: 44,
    marginTop: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accent,
  },
  returnButtonText: {
    color: STUDIO_COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  videoDisclosure: {
    minHeight: 44,
    marginHorizontal: STUDIO_SPACE.sm,
    paddingHorizontal: STUDIO_SPACE.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.surface,
  },
  videoDisclosurePressed: {
    borderColor: STUDIO_COLORS.accent,
    backgroundColor: STUDIO_COLORS.raised,
  },
  videoDisclosureLabel: {
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
  },
  videoDisclosureText: {
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  editorArea: {
    flex: 1,
    minHeight: 0,
  },
  navigationBar: {
    minHeight: 60,
    paddingHorizontal: STUDIO_SPACE.sm,
    paddingVertical: STUDIO_SPACE.xs,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  navigationButton: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACE.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xxs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  navigationButtonDisabled: {
    opacity: 0.3,
  },
  navigationButtonText: {
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "700",
  },
  positionText: {
    color: STUDIO_COLORS.muted,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  buttonPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.98 }],
  },
});
