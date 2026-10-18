import { Feather } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import FormationEditor from "../components/FormationEditor";
import VideoPanel from "../components/VideoPanel";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch } from "../state/useEditor";
import type { Formation } from "../types/formation";

export default function FormationEditorScreen() {
  const params = useLocalSearchParams<{ formationId?: string | string[] }>();
  const formationId = Array.isArray(params.formationId) ? params.formationId[0] : params.formationId;
  const { state: choreo, dispatch } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const projectActions = useProjectFileActions();
  const [videoExpanded, setVideoExpanded] = useState(false);
  const stripRef = useRef<ScrollView>(null);
  const synchronizedFormationId = useRef<string | null>(null);
  const formations = [...choreo.choreography.formations].sort((a, b) => a.videoTime - b.videoTime);
  const currentIndex = formations.findIndex(item => item.formationId === formationId);
  const currentFormation = formations[currentIndex];
  const [timeInput, setTimeInput] = useState("");
  const [timeError, setTimeError] = useState("");
  const videoDuration = choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration;

  useEffect(() => {
    setTimeInput(currentFormation ? String(currentFormation.videoTime) : "");
    setTimeError("");
  }, [currentFormation?.formationId, currentFormation?.videoTime]);

  useEffect(() => {
    if (!currentFormation || synchronizedFormationId.current === currentFormation.formationId) return;
    synchronizedFormationId.current = currentFormation.formationId;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: currentFormation.videoTime });
  }, [currentFormation, editorDispatch]);

  useEffect(() => {
    if (!currentFormation || choreo.selectedFormationId === currentFormation.formationId) return;
    dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: currentFormation.formationId });
  }, [choreo.selectedFormationId, currentFormation, dispatch]);

  useEffect(() => () => { editorDispatch({ type: "SET_PLAYING", payload: false }); }, [editorDispatch]);
  useEffect(() => { stripRef.current?.scrollTo?.({ x: Math.max(0, currentIndex * 116 - 116), animated: true }); }, [currentIndex]);

  const returnToVideoRelink = () => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    router.replace("/editor");
  };
  const navigateToFormation = (formation: Formation) => {
    synchronizedFormationId.current = formation.formationId;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: formation.videoTime });
    dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formation.formationId });
    router.replace({ pathname: "/formation/[formationId]", params: { formationId: formation.formationId } });
  };
  const handleVideoDisclosure = () => {
    if (videoExpanded) editorDispatch({ type: "SET_PLAYING", payload: false });
    setVideoExpanded(!videoExpanded);
  };
  const addFormation = () => {
    if (!currentFormation) return;
    const lastTime = Math.max(0, ...formations.map(f => f.videoTime));
    const maximum = Number.isFinite(videoDuration) ? videoDuration! : Number.POSITIVE_INFINITY;
    if (lastTime >= maximum) {
      setTimeError("末尾已到视频终点，请先调早末尾队形的时间，再添加新时间点。");
      return;
    }
    const copy: Formation = {
      formationId: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: `队形 ${formations.length + 1}`,
      videoTime: Math.min(lastTime + 1, lastTime + (maximum - lastTime) / 2),
      dancers: currentFormation.dancers.map(d => ({ ...d })),
      isAIGenerated: false,
      isManuallyEdited: true,
    };
    dispatch({ type: "ADD_FORMATION", payload: copy });
    navigateToFormation(copy);
  };
  const applyFormationTime = () => {
    if (!currentFormation) return;
    const time = Number(timeInput);
    const previousTime = formations[currentIndex - 1]?.videoTime ?? -1;
    const nextTime = formations[currentIndex + 1]?.videoTime ?? Number.POSITIVE_INFINITY;
    if (!timeInput.trim() || !Number.isFinite(time) || time < 0 || time <= previousTime || time >= nextTime || (Number.isFinite(videoDuration) && time > videoDuration!)) {
      setTimeError("请输入视频范围内的秒数，且不能与相邻队形重合或跨过它，以保留原有过渡。");
      return;
    }
    dispatch({ type: "SET_FORMATION_TIME", payload: { formationId: currentFormation.formationId, videoTime: time } });
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: time });
    setTimeError("");
  };
  const restoreHistory = (direction: "undo" | "redo") => {
    const snapshot = direction === "undo" ? choreo.formationEditHistoryPast.at(-1) : choreo.formationEditHistoryFuture[0];
    if (!snapshot) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    dispatch({ type: direction === "undo" ? "UNDO_FORMATION_EDIT" : "REDO_FORMATION_EDIT" });
    const restoredId = snapshot.selectedFormationId ?? snapshot.formations[0]?.formationId;
    const restoredFormation = snapshot.formations.find(item => item.formationId === restoredId);
    if (restoredFormation) {
      synchronizedFormationId.current = restoredFormation.formationId;
      editorDispatch({ type: "SET_CURRENT_TIME", payload: restoredFormation.videoTime });
    }
    if (!restoredId) router.replace("/editor");
    else if (restoredId !== formationId) router.replace({ pathname: "/formation/[formationId]", params: { formationId: restoredId } });
  };

  if (!currentFormation) return <SafeAreaView style={styles.root}>
    <View style={styles.invalidState}><Text style={styles.title}>队形不存在</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="返回复核" onPress={returnToVideoRelink} style={styles.button}><Text style={styles.text}>返回复核</Text></Pressable>
    </View>
  </SafeAreaView>;

  const formationStrip = <ScrollView ref={stripRef} horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
    {formations.map((formation, index) => <Pressable key={formation.formationId} accessibilityRole="button" accessibilityLabel={`切换到队形 ${index + 1}：${formation.name}`} accessibilityState={{ selected: formation.formationId === formationId }}
      onPress={() => navigateToFormation(formation)} style={[styles.pill, formation.formationId === formationId && styles.pillSelected]}>
      <Text numberOfLines={1} style={styles.pillText}>{formation.name || `队形 ${index + 1}`}</Text>
    </Pressable>)}
    <Pressable accessibilityRole="button" accessibilityLabel="添加队形" onPress={addFormation} style={[styles.pill, styles.addPill]}><Feather name="plus" size={15} color="#EEEEEE" /><Text style={styles.pillText}>添加队形</Text></Pressable>
  </ScrollView>;

  return <SafeAreaView style={styles.root}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回复核" style={styles.button} onPress={returnToVideoRelink}><Feather name="arrow-left" size={25} color="white" /></Pressable>
      <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{choreo.choreography.title || currentFormation.name}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={videoExpanded ? "收起视频参考" : "展开视频参考"} accessibilityState={{ expanded: videoExpanded }} style={styles.button} onPress={handleVideoDisclosure}><Feather name="video" size={21} color={videoExpanded ? "#2F80ED" : "white"} /></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="保存项目" disabled={projectActions.saveStatus === "saving"} style={styles.button} onPress={() => void projectActions.save()}><Feather name="save" size={21} color="white" /></Pressable>
    </View>
    <Text accessibilityLiveRegion="polite" style={styles.saveStatus}>{({ idle: "", saving: "保存中…", saved: "已保存", error: "保存失败，请重试" })[projectActions.saveStatus]}</Text>
    <View style={styles.timeRow}>
      <Text style={styles.timeLabel}>时间（秒）</Text>
      <TextInput accessibilityLabel="队形时间（秒）" keyboardType="decimal-pad" value={timeInput} onChangeText={setTimeInput} onSubmitEditing={applyFormationTime} style={styles.timeInput} />
      <Pressable accessibilityRole="button" accessibilityLabel="应用队形时间" onPress={applyFormationTime} style={styles.button}><Text style={styles.text}>应用</Text></Pressable>
      <Text style={styles.timeNote}>添加：复制站位到末尾新时间点。调时后相邻过渡需复核。</Text>
    </View>
    {Boolean(timeError) && <Text accessibilityRole="alert" style={styles.timeError}>{timeError}</Text>}
    {videoExpanded && <Modal visible animationType="slide" onRequestClose={handleVideoDisclosure}><SafeAreaView style={styles.root}>
      <View style={styles.header}><Text style={styles.title}>视频参考</Text><Pressable accessibilityRole="button" accessibilityLabel="关闭视频参考" onPress={handleVideoDisclosure} style={styles.button}><Feather name="x" size={24} color="white" /></Pressable></View>
      <ScrollView contentContainerStyle={styles.video}><VideoPanel onRelinkVideo={returnToVideoRelink} /></ScrollView>
    </SafeAreaView></Modal>}
    {choreo.selectedFormationId === currentFormation.formationId && <FormationEditor workspace showToolbar={false} showFooter={false} formationStrip={formationStrip} onVideoPress={handleVideoDisclosure} onUndo={() => restoreHistory("undo")} onRedo={() => restoreHistory("redo")}
      onPreviousFormation={currentIndex > 0 ? () => navigateToFormation(formations[currentIndex - 1]) : undefined}
      onNextFormation={currentIndex < formations.length - 1 ? () => navigateToFormation(formations[currentIndex + 1]) : undefined} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#262626" },
  header: { height: 52, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#3B3B3B", paddingHorizontal: 6 },
  button: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: 17, color: "white", textAlign: "center", fontWeight: "600" },
  text: { fontSize: 15, color: "white" },
  invalidState: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 },
  saveStatus: { color: "#BBBBBB", textAlign: "center", fontSize: 11, height: 18 },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12 },
  timeLabel: { color: "#BBBBBB", fontSize: 12 },
  timeInput: { width: 60, minHeight: 44, color: "white", borderBottomWidth: 1, borderBottomColor: "#888888", textAlign: "center" },
  timeNote: { flex: 1, color: "#BBBBBB", fontSize: 10 },
  timeError: { color: "#F2C94C", fontSize: 12, paddingHorizontal: 12, paddingVertical: 4 },
  video: { flexGrow: 1, justifyContent: "center" },
  strip: { flexGrow: 0, marginVertical: 8 },
  stripContent: { paddingHorizontal: 12, gap: 8 },
  pill: { width: 108, minHeight: 44, borderRadius: 22, backgroundColor: "#24466B", alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4, paddingHorizontal: 10 },
  pillSelected: { backgroundColor: "#2F80ED" },
  addPill: { borderWidth: 1, borderColor: "#2F80ED", backgroundColor: "transparent" },
  pillText: { color: "#EEEEEE", fontSize: 13, flexShrink: 1 },
});
