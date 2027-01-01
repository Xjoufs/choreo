import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import StageArtwork from "../src/components/StageArtwork";
import { showPickFailure } from "../src/utils/videoPickAlerts";
import { setPendingFormationOpen, setPendingWizardAction } from "../src/state/pendingFormationOpen";
import FadeInView from "../src/components/motion/FadeInView";
import PressableScale from "../src/components/motion/PressableScale";
import FormationViewerStage from "../src/components/FormationViewerStage";
import ProjectChangeDialog from "../src/components/workflow/ProjectChangeDialog";
import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
  STUDIO_TYPE,
} from "../src/constants/theme";
import { useVideoPicker } from "../src/hooks/useVideoPicker";
import { useProjectFileActions } from "../src/hooks/useProjectFileActions";
import { deleteProject, fillPendingCounts, getProjectList, getStorageMigrationStatus, loadProject, ProjectChangedError, retryStorageMigration } from "../src/services/projectStorage";
import type { SavedProjectListEntry } from "../src/services/projectStorage";
import { nextProjectTitle } from "../src/services/projectIdentity";
import { createEditableProject, projectFileToRestoreData } from "../src/services/projectRestore";
import { resolveProjectVideo } from "../src/services/projectVideoStorage";
import { useChoreography } from "../src/state/useChoreography";
import { useEditorDispatch } from "../src/state/useEditor";
import { hasUnsavedProjectChanges, isSameDraftRevision, projectDraftFingerprint } from "../src/state/projectDraft";
import type { VideoInfo } from "../src/types/video";
import { READABLE_MAX_WIDTH } from "../src/utils/screenLayout";
import { tx } from "../src/i18n/tx";
import { displayProjectTitle } from "../src/text/displayNames";
import {
  deleteProjectLabel,
  deleteProjectQuestion,
  isUnfinishedProject,
  openProjectLabel,
  pendingInProject,
  projectCardLines,
  projectNotice,
  projectStatus,
} from "../src/text/projectCardText";

function parseSavedTimestamp(value: string | undefined): number {
  if (!value) return Date.now();
  const parsedDate = Date.parse(value);
  if (Number.isFinite(parsedDate)) return parsedDate;
  const parsedNumber = Number(value);
  return Number.isFinite(parsedNumber) ? parsedNumber : Date.now();
}

function ProjectThumbnail({ project }: { project: SavedProjectListEntry }) {
  if (project.summary.replacedCount && !project.summary.formation && !project.summary.unreadable) {
    return <View style={styles.emptyThumbnail}><Feather name="rotate-ccw" size={22} color={STUDIO_COLORS.muted} /></View>;
  }
  if (isUnfinishedProject(project)) {
    return <View testID="unfinished-thumbnail" style={styles.emptyThumbnail}><Feather name="film" size={22} color={STUDIO_COLORS.muted} /></View>;
  }
  return project.summary.formation ? (
    // 小图只画地面和人站的位置，不写字：58 点宽的图里「舞台后方 / 舞台前方」占掉一半，「舞台前方」还被裁掉半截，
    // 圆点里的编号小到看不清（盲审第六轮 1.23 / 2.10 / 3.22 / 4.18）。
    <FormationViewerStage dancers={project.summary.formation.dancers} compact />
  ) : (
    <View style={styles.emptyThumbnail}>
      <Text style={styles.emptyText}>{project.summary.unreadable ? tx("无法读取") : tx("暂无队形")}</Text>
    </View>
  );
}

/** 新作品的名字，按此刻存着的算：离开上一支时可能刚把它存上，手里那份列表还没有它。列表读不出来就不带号。 */
async function newProjectTitle(): Promise<string> {
  try {
    return nextProjectTitle((await getProjectList()).map((project) => project.title));
  } catch {
    return nextProjectTitle([]);
  }
}

export default function HomeScreen() {
  const { state, dispatch } = useChoreography();
  const projectActions = useProjectFileActions();
  const { cancelPendingImport, cancelPendingProjectChange } = projectActions;
  const editorDispatch = useEditorDispatch();
  const { pickVideo, isRealPickerAvailable, isLoading } = useVideoPicker();
  const [savedProjects, setSavedProjects] = useState<SavedProjectListEntry[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState(false);
  const [migrationPending, setMigrationPending] = useState(false);
  // 正在打开作品或 .dance 文件：入口转圈、不能连点（设计稿 L-01、审查 C-02）。
  // 记的是正在打开哪一个（作品 id，或 "file" = .dance 文件）：「正在打开」写在被点的那一个上，
  // 以前点作品卡，这四个字却出现在「打开 .dance 文件」按钮上（走查 A-2）。
  const [opening, setOpening] = useState<string | null>(null);
  // 新建要先保存、读列表排号，视频还要等选片。删除期间也不能从旧列表重新打开作品。
  const [starting, setStarting] = useState(false);
  const deleting = useRef(false);
  // 正在准备视频、正在打开：这时别的入口都先不能点。以前还能点，点了刚选的视频就被悄悄丢掉，
  // 没有任何提示（长视频要准备十几秒，很容易手痒去点别的；走查 A-9）。
  const busy = isLoading || starting || opening !== null;
  const listRequest = useRef(0);
  const projectRequest = useRef(0);
  const currentState = useRef(state);
  currentState.current = state;

  // 同一次渲染里可能已经点了两个入口。让后一次作废前一次，包括还在选文件、读文件的请求。
  const beginProjectRequest = () => {
    cancelPendingImport();
    return ++projectRequest.current;
  };
  // 保存确认之后再记下这份草稿。正常状态有版本号，不必反复序列化整段逐帧结果。
  const guardDraft = () => {
    const accepted = currentState.current;
    const fingerprint = typeof accepted.revision === "number" ? undefined : projectDraftFingerprint(accepted);
    return () => isSameDraftRevision(accepted, currentState.current, accepted.projectId, fingerprint);
  };

  const refreshProjects = useCallback(async () => {
    const request = ++listRequest.current;
    setProjectsLoading(true);
    setProjectsError(false);
    try {
      const projects = await getProjectList();
      if (request === listRequest.current) {
        setSavedProjects(projects);
        // 旧版存储没升级成功：首页提示一下，原内容还在（设计稿 H-10、R-26）。
        setMigrationPending(getStorageMigrationStatus() === "pending-retry");
      }
      // 旧摘要里没有「还有几个待确认」：列表先照旧说法出来，读完存档再换上。
      if (await fillPendingCounts() && request === listRequest.current) {
        const updated = await getProjectList();
        if (request === listRequest.current) setSavedProjects(updated);
      }
    } catch {
      if (request === listRequest.current) setProjectsError(true);
    } finally {
      if (request === listRequest.current) setProjectsLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void refreshProjects();
    // 停在首页放了一夜，第二天点亮手机，「今天 20:41」就不对了：回到 App 时重新写一遍。
    const appState = AppState?.addEventListener?.("change", (next) => { if (next === "active") void refreshProjects(); });
    return () => {
      appState?.remove();
      listRequest.current += 1;
      projectRequest.current += 1;
      cancelPendingImport();
      cancelPendingProjectChange();
    };
  }, [refreshProjects, cancelPendingImport, cancelPendingProjectChange]));

  const resetProjectForVideo = (videoInfo: VideoInfo, title: string) => {
    dispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: {
        project: { title },
        videoInfo,
        videoStatus: "loaded",
        calibration: null,
        formations: [],
        autoAnalysis: null,
        formationTransitions: [],
        selectedFormationId: null,
      },
    });
    editorDispatch({
      type: "RESTORE_EDITOR",
      payload: {
        currentTime: 0,
        playbackSpeed: 1,
        isPlaying: false,
      },
    });
  };

  const handleNewProject = async () => {
    if (busy || deleting.current) return;
    setStarting(true);
    try { await startNewProject(); } finally { if (!deleting.current) setStarting(false); }
  };
  const startNewProject = async () => {
    const request = beginProjectRequest();
    if (!(await projectActions.confirmProjectChange()) || request !== projectRequest.current) return;
    const unchanged = guardDraft();
    const title = await newProjectTitle();
    if (request !== projectRequest.current || !unchanged()) return;
    const result = await pickVideo();
    if (request !== projectRequest.current || !unchanged()) return;
    if (result.status === "success") {
      resetProjectForVideo(result.videoInfo, title);
      // 选好视频就直接开始识别（先逐帧找人，找完问人数），不用到下一页再点一次。
      setPendingWizardAction("start-recognition");
      router.push("/editor");
      return;
    }
    if (result.status === "permission_denied" || result.status === "load_failed") await showPickFailure(result);
  };

  /** 删除一个存着的项目：先问清楚（删了找不回来），删完留在首页，列表当场更新。 */
  const handleDeleteProject = async (project: SavedProjectListEntry) => {
    if (busy || deleting.current) return;
    const request = beginProjectRequest();
    // 原生读正文不排在删除写入后面。按钮变灰之前已经送来的点击也要拦住。
    deleting.current = true;
    setStarting(true);
    try {
      await confirmAndDelete(project, request);
    } finally {
      deleting.current = false;
      setStarting(false);
    }
  };
  const confirmAndDelete = async (project: SavedProjectListEntry, request: number) => {
    const unchanged = guardDraft();
    const { title, detail } = deleteProjectQuestion(project, new Date());
    const confirmed = Platform.OS === "web"
      ? Boolean(globalThis.confirm?.(`${title}\n${detail}`))
      : await new Promise<boolean>((resolve) => Alert.alert(title, detail, [
          { text: tx("取消"), style: "cancel", onPress: () => resolve(false) },
          { text: tx("删除"), style: "destructive", onPress: () => resolve(true) },
        ], { cancelable: true, onDismiss: () => resolve(false) }));
    if (!confirmed || request !== projectRequest.current) return;
    try {
      const active = currentState.current;
      if (!unchanged() || (active.projectId === project.id && hasUnsavedProjectChanges(active))) {
        throw new ProjectChangedError();
      }
      await deleteProject(project.id, project);
      // 只清掉确认时那一版干净草稿。同 ID 重新打开、继续编辑后，不能让迟到的删除回调抹掉新内容。
      if (active.projectId === project.id && unchanged()) {
        dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
          isSaved: true, videoInfo: null, videoStatus: "none", calibration: null,
          formations: [],
          autoAnalysis: null, formationTransitions: [], selectedFormationId: null,
        } });
      }
    } catch (error) {
      const detail = error instanceof ProjectChangedError
        ? tx("作品已更新，没有删除。请核对最新内容后再决定。")
        : tx("项目没有删掉，请再试一次。");
      if (Platform.OS === "web") globalThis.alert?.(detail);
      else Alert.alert(tx("删除失败"), detail);
    }
    await refreshProjects();
  };

  const handleCreateEditableProject = async (kind: "demo" | "manual") => {
    if (busy || deleting.current) return;
    const request = beginProjectRequest();
    setStarting(true);
    try {
      if (projectActions.hasUnsavedChanges && !(await projectActions.confirmProjectChange())) return;
      if (request !== projectRequest.current) return;
      const unchanged = guardDraft();
      const title = kind === "manual" ? await newProjectTitle() : undefined;
      if (request !== projectRequest.current || !unchanged()) return;
      const restored = createEditableProject(kind, title);
      dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
      editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
      // 只推一次 /editor，由向导页挂载后再进编辑页（审查 C-07、D-01）。
      setPendingFormationOpen(restored.choreography.formations[0].formationId);
      router.push("/editor");
    } finally { if (!deleting.current) setStarting(false); }
  };

  const handleLoadProject = async (id: string) => {
    if (busy) return;
    if (deleting.current) return;
    setOpening(id);
    try { await loadProjectById(id); } finally { setOpening(null); }
  };
  const loadProjectById = async (id: string) => {
    const request = beginProjectRequest();
    if (!(await projectActions.confirmProjectChange()) || request !== projectRequest.current) return;
    const unchanged = guardDraft();
    try {
    let acceptOpen: (() => void) | undefined;
    const projectFile = await loadProject(id, accept => { acceptOpen = accept; });
    if (request !== projectRequest.current || !unchanged()) return;
    if (!projectFile) {
      Alert.alert(tx("错误"), tx("未找到项目"));
      // 另一页可能刚删了作品。只按最新索引刷新，正文读不出的卡片仍然保留。
      void refreshProjects();
      return;
    }

    const resolved = await resolveProjectVideo(
      projectFile.video?.mediaPath,
      projectFile.video?.uri,
      projectFile.video?.format,
    );
    // 找视频（旧项目还要拷贝）可能要一会儿：这期间用户点了别的作品或新建了作品，就不要再用这个迟到的结果（审查 C-02）。
    if (request !== projectRequest.current || !unchanged()) return;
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
          // 上次逐帧找完人的记号：带回来，识别那一步才知道可以接着填人数（架构线 2026-12-25）。
          ...(projectFile.video.scanned === true ? { scanned: true } : {}),
        }
      : null;
    const restored = projectFileToRestoreData(projectFile, {
      projectId: id,
      videoInfo,
      videoStatus: resolved.status === "ready" ? "loaded" : projectFile.video ? "error" : "none",
      videoError: projectFile.video && resolved.status === "relink"
        ? { code: "VIDEO_MISSING", message: resolved.message }
        : undefined,
    });

    acceptOpen?.();
    dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
    editorDispatch({ type: "RESTORE_EDITOR", payload: restored.editor });
    // 已经有队形的项目直接看编排谱；没有队形的进向导。
    setPendingWizardAction(restored.choreography.formations.length > 0 ? "open-score" : null);
    router.push("/editor");
    } catch {
      if (request !== projectRequest.current || !unchanged()) return;
      Alert.alert(tx("项目读取失败"), tx("项目内容未更改，请返回首页重试。"));
    }
  };

  const featuredProject = savedProjects[0];
  const remainingProjects = savedProjects.slice(1);
  const importDisabled = !isRealPickerAvailable || busy;
  const now = new Date();
  const featuredLines = featuredProject && projectCardLines(featuredProject, now);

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
            <Text style={styles.brandHint}>{tx("编舞工作室")}</Text>
          </View>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={tx("打开设置")}
            disabled={busy}
            onPress={() => router.push("/settings")}
            style={[styles.iconButton, busy && styles.entryBusy]}
          >
            <Feather name="settings" size={19} color={STUDIO_COLORS.text} />
          </PressableScale>
        </View>

        <FadeInView>
        <LinearGradient
          colors={["#171A24", "#0B0C12"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.hero}
        >
          <StageArtwork />
          <View style={styles.heroCopy}>
            <Text style={styles.heroTitle}>{tx("把视频变成队形")}</Text>
            <Text style={styles.heroSubtitle}>
              {tx("自动拆解关键队形与过渡，再由你确认和调整。")}
            </Text>
          </View>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={tx("导入舞蹈视频并创建项目")}
            disabled={importDisabled}
            onPress={handleNewProject}
            style={[styles.primaryButton, importDisabled && styles.primaryButtonDisabled]}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={STUDIO_COLORS.onAccent} />
            ) : (
              <Feather name="plus" size={19} color={STUDIO_COLORS.onAccent} />
            )}
            <Text style={styles.primaryButtonText}>
              {isLoading ? tx("正在准备视频…") : tx("导入舞蹈视频")}
            </Text>
            {!isLoading && (
              <Feather name="arrow-up-right" size={18} color={STUDIO_COLORS.onAccent} />
            )}
          </PressableScale>
          {/* 准备长视频要十几秒：说一声要等，也说清楚这时离开这一页，刚选的视频就不算了。 */}
          {isLoading ? <Text accessibilityLiveRegion="polite" style={styles.busyHint}>{tx("长视频要多等一会儿，先别离开这一页。")}</Text> : null}
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={tx("手工创建项目")}
            disabled={busy}
            onPress={() => handleCreateEditableProject("manual")}
            style={[styles.manualButton, busy && styles.entryBusy]}
          >
            <Feather name="edit-3" size={17} color={STUDIO_COLORS.text} />
            <Text style={styles.manualButtonText}>{tx("手工创建")}</Text>
          </PressableScale>
          {/* 别人发来的 .dance：在首页直接打开，不用先建一个项目再从它的菜单里找。 */}
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={tx("打开 .dance 项目文件")}
            accessibilityState={{ disabled: busy, busy: opening === "file" }}
            disabled={busy}
            onPress={async () => {
              if (busy || deleting.current) return;
              const request = beginProjectRequest();
              setOpening("file");
              try {
                // 和从作品库打开一样：有队形就直接看编排谱（向导页自己看有没有队形）。
                if (await projectActions.importProject() && request === projectRequest.current) {
                  setPendingWizardAction("open-score");
                  router.push("/editor");
                }
              } finally { setOpening(null); }
            }}
            style={[styles.manualButton, busy && opening !== "file" && styles.entryBusy]}
          >
            {opening === "file"
              ? <ActivityIndicator size="small" color={STUDIO_COLORS.text} />
              : <Feather name="download" size={17} color={STUDIO_COLORS.text} />}
            <Text style={styles.manualButtonText}>{opening === "file" ? tx("正在打开…") : tx("打开 .dance 文件")}</Text>
          </PressableScale>
        </LinearGradient>
        </FadeInView>

        <FadeInView index={1}>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{tx("最近项目")}</Text>
          {savedProjects.length > 0 && (
            <Text style={styles.sectionCount}>{savedProjects.length} {tx("个")}</Text>
          )}
        </View>

        {/* 列表已经有东西时，回到首页刷新不再插一个加载圈把整页顶跳（设计稿 L-01）。 */}
        {projectsLoading && savedProjects.length === 0 && <ActivityIndicator accessibilityLabel={tx("正在加载项目")} color={STUDIO_COLORS.accent} />}
        {migrationPending ? (
          <View accessibilityRole="alert" style={styles.emptyProjects}>
            <View style={styles.emptyCopy}>
              <Text style={styles.emptyTitle}>{tx("有些旧作品还没整理好，原内容都在。")}</Text>
            </View>
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("重试整理旧作品")} style={styles.manualButton}
              onPress={async () => { await retryStorageMigration(); await refreshProjects(); }}>
              <Text style={styles.manualButtonText}>{tx("重试")}</Text>
            </PressableScale>
          </View>
        ) : null}
        {projectsError && (
          <View style={styles.emptyProjects}>
            <View style={styles.emptyCopy}>
              <Text style={styles.emptyTitle}>{tx("项目列表读取失败")}</Text>
              <Text style={styles.emptyText}>{tx("已保存的项目没有被更改。")}</Text>
            </View>
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("重试加载项目")} onPress={refreshProjects} style={styles.manualButton}>
              <Text style={styles.manualButtonText}>{tx("重试")}</Text>
            </PressableScale>
          </View>
        )}
        {featuredProject ? (
          <>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={openProjectLabel(featuredProject, now)}
              accessibilityState={{ disabled: busy, busy: opening === featuredProject.id }}
              disabled={busy}
              onPress={() => handleLoadProject(featuredProject.id)}
              pressedScale={0.98}
            style={[styles.featuredProject, busy && opening !== featuredProject.id && styles.entryBusy]}
            >
              <View style={styles.featuredThumbnail}><ProjectThumbnail project={featuredProject} /></View>
              <View style={styles.featuredProjectCopy}>
                <View style={styles.projectStatusBadge}>
                  <View
                    style={[
                      styles.projectStatusDot,
                      featuredProject.summary.hasFormations && !pendingInProject(featuredProject) && styles.projectStatusDotReady,
                    ]}
                  />
                  <Text style={styles.projectStatusText}>
                    {opening === featuredProject.id ? tx("正在打开…") : projectStatus(featuredProject)}
                  </Text>
                </View>
                {/* 「第一版 / 第二版」这类区别常在名字末尾：写两行，不截掉。 */}
                <Text style={styles.featuredProjectTitle} numberOfLines={2}>
                  {displayProjectTitle(featuredProject.title)}
                </Text>
                {featuredLines?.content ? <Text style={styles.featuredContent}>{featuredLines.content}</Text> : null}
                <View style={styles.featuredMetaRow}>
                  <Text style={styles.featuredMeta}>
                    {featuredLines?.when}
                  </Text>
                  {opening === featuredProject.id ? (
                    <View style={[styles.projectDelete, styles.featuredDelete]}><ActivityIndicator size="small" color={STUDIO_COLORS.text} /></View>
                  ) : (
                    <PressableScale accessibilityRole="button" accessibilityLabel={deleteProjectLabel(featuredProject, now)}
                      disabled={busy} onPress={() => handleDeleteProject(featuredProject)} style={[styles.projectDelete, styles.featuredDelete]}>
                      <Feather name="trash-2" size={17} color={STUDIO_COLORS.muted} />
                    </PressableScale>
                  )}
                </View>
              </View>
            </PressableScale>

            {remainingProjects.length > 0 && (
              <View style={styles.projectList}>
                {remainingProjects.map((project, index) => {
                  const { content, when } = projectCardLines(project, now);
                  const notice = projectNotice(project);
                  const lines = [content, when, notice].filter(Boolean);
                  // 「正在打开…」顶替最后一行，不另加一行：卡片一变高，下面的都跟着往下跳。
                  if (opening === project.id) lines[lines.length - 1] = tx("正在打开…");
                  const pending = Boolean(pendingInProject(project)) && opening !== project.id;
                  return (
                  <FadeInView key={project.id} index={index + 2}>
                  <PressableScale
                    pressedScale={0.98}
                    accessibilityRole="button"
                    accessibilityLabel={openProjectLabel(project, now)}
                    accessibilityState={{ disabled: busy, busy: opening === project.id }}
                    disabled={busy}
                    onPress={() => handleLoadProject(project.id)}
                    style={[styles.projectRow, busy && opening !== project.id && styles.entryBusy]}
                  >
                    <View style={styles.projectThumbnail}>
                      <ProjectThumbnail project={project} />
                    </View>
                    <View style={styles.projectCopy}>
                      <Text style={styles.projectTitle} numberOfLines={2}>
                        {displayProjectTitle(project.title)}
                      </Text>
                      {lines.map((line, at) => <Text key={at} style={[styles.projectMeta, pending && line === notice && styles.projectMetaPending]}>{line}</Text>)}
                    </View>
                    {opening === project.id ? (
                      <View style={styles.projectDelete}><ActivityIndicator size="small" color={STUDIO_COLORS.text} /></View>
                    ) : (
                      <PressableScale accessibilityRole="button" accessibilityLabel={deleteProjectLabel(project, now)}
                        disabled={busy} onPress={() => handleDeleteProject(project)} style={styles.projectDelete}>
                        <Feather name="trash-2" size={17} color={STUDIO_COLORS.muted} />
                      </PressableScale>
                    )}
                  </PressableScale>
                  </FadeInView>
                  );
                })}
              </View>
            )}
          </>
        ) : !projectsLoading && !projectsError ? (
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={tx("导入第一段舞蹈视频")}
            disabled={importDisabled}
            onPress={handleNewProject}
            style={[styles.emptyProjects, importDisabled && styles.emptyProjectsDisabled]}
          >
            <View style={styles.emptyIcon}>
              <Feather name="film" size={20} color={STUDIO_COLORS.accent} />
            </View>
            <View style={styles.emptyCopy}>
              <Text style={styles.emptyTitle}>{tx("还没有保存的项目")}</Text>
              <Text style={styles.emptyText}>{tx("导入第一段视频，开始标记队形。")}</Text>
            </View>
            <Feather name="plus" size={20} color={STUDIO_COLORS.muted} />
          </PressableScale>
        ) : null}
        </FadeInView>

        <FadeInView index={2}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{tx("先看看怎么用")}</Text>
        </View>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={tx("打开群舞队形示例项目")}
          disabled={busy}
          onPress={() => handleCreateEditableProject("demo")}
          pressedScale={0.98}
            style={[styles.demoCard, busy && styles.entryBusy]}
        >
          <View style={styles.demoNumber}>
            <Feather name="play" size={16} color={STUDIO_COLORS.onAccent} />
          </View>
          <View style={styles.projectCopy}>
            <View style={styles.demoTitleRow}>
              <Text style={styles.projectTitle}>{tx("群舞队形练习")}</Text>
              <View style={styles.demoBadge}>
                <Text style={styles.demoBadgeText}>{tx("示例")}</Text>
              </View>
            </View>
            <Text style={styles.projectMeta}>{tx("6 人 · 可直接拖动和编辑")}</Text>
          </View>
          <Feather name="arrow-up-right" size={19} color={STUDIO_COLORS.muted} />
        </PressableScale>
        </FadeInView>

        <Text style={styles.footerText}>
          {Platform.OS === "web"
            ? tx("Windows 仅用于检查共享界面布局")
            : tx("适合固定机位、全舞台基本可见的视频")}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  screen: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  content: {
    width: "100%",
    // iPad 上一列内容不铺满整屏：居中、限宽。
    maxWidth: READABLE_MAX_WIDTH,
    alignSelf: "center",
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
    fontSize: STUDIO_TYPE.caption,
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
    fontSize: 13,
    lineHeight: 19,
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
    backgroundColor: STUDIO_COLORS.accentFill,
    shadowColor: STUDIO_COLORS.accent,
    shadowOpacity: 0.3,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 7 },
    elevation: 6,
  },
  primaryButtonDisabled: { opacity: 0.42 },
  // 正忙着别的事时暂时不能点的入口。
  entryBusy: { opacity: 0.5 },
  busyHint: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 17, textAlign: "center" },
  manualButton: { minHeight: 44, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  manualButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  primaryButtonText: {
    flex: 1,
    color: STUDIO_COLORS.onAccent,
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
    fontSize: STUDIO_TYPE.caption,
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
    fontSize: STUDIO_TYPE.caption,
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
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginTop: 4,
  },
  // 44 点高的按钮往上提一截：图标和那一行字对齐，又不把两行字撑开。
  featuredDelete: { marginTop: -14 },
  featuredContent: {
    color: STUDIO_COLORS.muted,
    fontSize: 12,
    marginTop: 6,
  },
  featuredMeta: {
    flexShrink: 1,
    color: STUDIO_COLORS.muted,
    fontSize: 12,
  },
  projectDelete: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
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
    fontSize: 12,
    marginTop: 4,
  },
  projectMetaPending: { color: STUDIO_COLORS.warning },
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
    fontSize: 14,
    fontWeight: "800",
  },
  emptyText: {
    color: STUDIO_COLORS.muted,
    fontSize: 12,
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
    backgroundColor: STUDIO_COLORS.accentFill,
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
    fontSize: STUDIO_TYPE.caption,
    fontWeight: "900",
  },
  footerText: {
    color: STUDIO_COLORS.muted,
    fontSize: STUDIO_TYPE.caption,
    textAlign: "center",
    marginTop: STUDIO_SPACE.lg,
  },
});
