import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { FormationLegend, FormationMotionStage, FormationTrack, MiniFormationStage } from "../components/FormationMotionStage";
import VideoPanel from "../components/VideoPanel";
import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE } from "../constants/theme";
import {
  OVERVIEW_CARD_GAP,
  buildFormationTimeline,
  describeMoment,
  linkedDisplayTime,
  neighbourBlock,
  overviewColumns,
  stageAtTime,
  timelineDuration,
  type TimelineBlock,
} from "../cv/formationTimeline";
import { mirrorTimeline } from "../cv/mirrorView";
import { buildTrajectories, mirrorTrajectories } from "../cv/realTrajectories";
import { formationsForView, useProjectViewFlag } from "../hooks/useProjectViewFlag";
import { useMirrorView } from "../hooks/useMirrorView";
import { WIDE_MAX_WIDTH } from "../utils/screenLayout";
import { advanceStageClock } from "../utils/stageClock";
import { nextPlaybackSpeed, playbackSpeedLabel, playbackSpeedText } from "../utils/playbackSpeed";
import { useVideoPicker } from "../hooks/useVideoPicker";
import { showPickFailure } from "../utils/videoPickAlerts";
import { useScreenLayout } from "../hooks/useScreenLayout";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import { formatTime, formatTimeRange } from "../utils/formatTime";
import { tx } from "../i18n/tx";

export type SyncTab = "sync" | "overview";

/** 队形自己走时钟时多久更新一次时间；两次更新之间舞台用 Animated 补间。 */
const STAGE_TICK_MS = 100;

/**
 * 同步播放 + 全曲一览。
 * - 同步：不滚动的上下两半，上半屏视频，下半屏会动的队形，中间是联动条，底部是固定的播放栏。
 *   联动时队形跟着视频的时间走，只有一套播放控制；拆开后两边各自播放，各有一条标了名字的时间条。
 *   没有可播放的视频（手工项目、导入别人的文件、视频待重新关联或放不了）时，队形自己走时钟。
 * - 一览：整支舞的时间条和每个队形的小图，点一下跳过去。
 * - 镜像：右上角的开关让视频和队形一起左右翻转（像对着镜子跟跳）。只改显示，不改存下来的队形；按项目记住。
 * - 横着的大窗口（iPad 横屏）：视频和队形左右并排，联动条和播放栏在下面横跨两边。
 */
export default function FormationSyncScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo, isLoading: isPickingVideo } = useVideoPicker();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const [tab, setTab] = useState<SyncTab>(params.tab === "overview" ? "overview" : "sync");
  const [wantLinked, setWantLinked] = useState(true);
  const [stageTime, setStageTime] = useState(editor.currentTime);
  const [stagePlaying, setStagePlaying] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // 窄屏（< 680pt，手机都算）顶栏只留返回、页签和 …；开关和"看说明"收进 … 菜单（设计稿 M-08、R-24、第四节）。
  const [menuOpen, setMenuOpen] = useState(false);
  const [mirrored, setMirrored] = useMirrorView(choreo.projectId);
  const layout = useScreenLayout();
  // 顶栏放不下镜像、原始站位、直线走位三个开关：手机宽度都收进「…」菜单（设计稿第四节）。
  const narrowHeader = layout.width > 0 && layout.width < 680;
  const [rawView, setRawView] = useProjectViewFlag("raw", choreo.projectId);
  const [straightPaths, setStraightPaths] = useProjectViewFlag("straight", choreo.projectId);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [videoBodyHeight, setVideoBodyHeight] = useState(0);
  const [gridBox, setGridBox] = useState({ width: 0, height: 0 });
  /** 联动时最近一次跳转：视频回报的时间追上之前，舞台先显示目标。 */
  const pendingSeek = useRef<{ target: number; at: number } | null>(null);

  const hasVideoSource = Boolean(choreo.videoInfo?.uri && !choreo.videoInfo.uri.startsWith("mock://"));
  const videoPlayable = hasVideoSource && choreo.videoStatus !== "error";
  // 没有可播放的视频就没有东西可以联动：队形自己走。
  const linked = wantLinked && videoPlayable;

  const preview = choreo.reviewSource === "preview" && choreo.analysisPreview && choreo.analysisPreview.formations.length > 0
    ? choreo.analysisPreview : null;
  const storedFormations = preview ? preview.formations : choreo.choreography.formations;
  const run = preview ?? choreo.autoAnalysis;
  const holds = run?.segments;
  // 「原始站位」：识别到的站位（手动改过的队形仍是你改的）；没有任何原始站位的项目不出这个开关。
  const hasRaw = storedFormations.some((formation) => Boolean(formation.rawDancers));
  const showRaw = rawView && hasRaw;
  const formations = useMemo(() => formationsForView(storedFormations, showRaw), [storedFormations, showRaw]);
  const sourceTimeline = useMemo(() => buildFormationTimeline(formations, holds), [formations, holds]);
  // 镜像只翻这一处：舞台、换位路径、一览小图都从时间线来，左右就和翻过来的视频一致。
  const timeline = useMemo(() => mirrorTimeline(sourceTimeline, mirrored), [sourceTimeline, mirrored]);
  // 真实走位：从逐帧识别结果现算；手工项目没有逐帧数据，不出「直线走位」开关，照旧直线。
  const hasFrames = Boolean(run && Array.isArray(run.frames) && run.frames.length > 1);
  const realPaths = hasFrames && !straightPaths;
  // 轨迹只按存着的队形算一次：切「原始站位」时端点由时间线重新分摊，切「镜像」只在外面翻一层（审查建议 2）。
  const baseTrajectories = useMemo(() => (realPaths && run ? buildTrajectories(run, storedFormations, choreo.calibration) : undefined),
    [realPaths, run, storedFormations, choreo.calibration]);
  const trajectories = useMemo(() => (baseTrajectories ? mirrorTrajectories(baseTrajectories, mirrored) : undefined),
    [baseTrajectories, mirrored]);
  // 点人只看他的线：换项目、换页签、换回直线时清掉。
  useEffect(() => { setFocusId(null); }, [choreo.projectId, tab, realPaths]);
  const videoDuration = choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration;
  const duration = timelineDuration(timeline, videoDuration);
  const speed = editor.playbackSpeed > 0 ? editor.playbackSpeed : 1;

  const time = linked ? linkedDisplayTime(editor.currentTime, pendingSeek.current, Date.now()) : stageTime;
  const moment = useMemo(() => stageAtTime(timeline, time, trajectories), [timeline, time, trajectories]);

  useEffect(() => {
    if (linked || !stagePlaying) return undefined;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = (now - last) * speed;
      last = now;
      // 单步有上限：计时 100 ms 一跳，上限放到 0.25 s，正常卡顿不减速；计时器被系统挂起（切后台、锁屏）后回来，不会一下跳到很后面（设计稿 H-08）。
      setStageTime((value) => advanceStageClock(value, 0, elapsed, true, duration, 0.25 * Math.max(1, speed)).time);
    }, STAGE_TICK_MS);
    return () => clearInterval(timer);
  }, [linked, stagePlaying, duration, speed]);

  // 队形自己走（无视频或"拆开播放"）时，App 一离开前台就停，回来停在离开那一刻。
  useEffect(() => {
    const subscription = AppState?.addEventListener?.("change", (next) => {
      if (next !== "active") setStagePlaying(false);
    });
    return () => { subscription?.remove?.(); };
  }, []);

  useEffect(() => {
    if (stagePlaying && stageTime >= duration) setStagePlaying(false);
  }, [stagePlaying, stageTime, duration]);

  // 离开这一页（返回键、iPhone 侧滑返回、切到别的页面）时两边都暂停。
  useFocusEffect(useCallback(() => () => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    setStagePlaying(false);
  }, [editorDispatch]));

  const pauseAll = () => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    setStagePlaying(false);
  };

  const seekVideo = useCallback((target: number) => {
    pendingSeek.current = { target, at: Date.now() };
    editorDispatch({ type: "SET_CURRENT_TIME", payload: target });
  }, [editorDispatch]);

  const seek = useCallback((target: number) => {
    if (linked) seekVideo(target);
    else setStageTime(target);
  }, [linked, seekVideo]);

  const toggleLink = () => {
    if (!videoPlayable) return;
    if (linked) {
      // 拆开：队形从当前的位置起自己走，视频不受影响。
      setStageTime(time);
      setStagePlaying(false);
      setWantLinked(false);
    } else {
      // 合上：队形回到视频的时间（联动条上写着会回到几分几秒）。
      setStagePlaying(false);
      setWantLinked(true);
    }
  };

  const step = (direction: -1 | 1) => {
    const target = neighbourBlock(timeline, moment, direction);
    if (target) seek(target.time);
  };

  const openBlock = (block: TimelineBlock) => {
    seek(block.time);
    setTab("sync");
  };

  const selectTab = (next: SyncTab) => {
    // 一览里没有视频画面：切过去时先停下，免得视频在看不见的地方继续走。
    if (next !== tab) pauseAll();
    setTab(next);
  };

  const toggleVideoPlay = () => {
    const end = videoDuration && videoDuration > 0 ? videoDuration : duration;
    if (!editor.isPlaying && end > 0 && editor.currentTime >= end - 0.2) seekVideo(0);
    editorDispatch({ type: "SET_PLAYING", payload: !editor.isPlaying });
  };

  const toggleStagePlay = () => {
    if (!(duration > 0)) return;
    if (!stagePlaying && stageTime >= duration) setStageTime(0);
    setStagePlaying((value) => !value);
  };

  const cycleSpeed = () => {
    editorDispatch({ type: "SET_PLAYBACK_SPEED", payload: nextPlaybackSpeed(speed) });
  };

  const playing = linked ? editor.isPlaying : stagePlaying;
  // 说明是看的时候才盖在舞台上的一页纸：一开始播放就自己收起，不挡着正在看的队形。
  useEffect(() => { if (playing) setShowHelp(false); }, [playing]);
  const mainLabel = linked ? (playing ? tx("暂停") : tx("一起播放")) : (playing ? tx("暂停队形") : tx("播放队形"));
  // 项目带视频但现在放不了（失效，或导入 .dance 后还没关联）：原地选视频，选好留在这一页（设计稿 M-08）。
  const needsRelink = Boolean(choreo.videoMetadata || choreo.videoInfo) && !videoPlayable;
  const relinkVideo = async () => {
    pauseAll();
    const result = await pickVideo();
    if (result.status === "success") choreoDispatch({ type: "RELINK_VIDEO", payload: result.videoInfo });
    else if (result.status !== "cancel") await showPickFailure(result);
  };
  const relinkButton = needsRelink ? (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("重新关联视频")} disabled={isPickingVideo}
      style={({ pressed }) => [styles.relinkButton, pressed && styles.pressed]} onPress={() => void relinkVideo()}>
      <Feather name="link" size={14} color={STUDIO_COLORS.accent} />
      <Text style={styles.relinkText}>{isPickingVideo ? tx("正在准备视频…") : tx("重新关联视频")}</Text>
    </Pressable>
  ) : null;
  const linkText = !hasVideoSource ? tx("没有可播放的视频：只播放队形")
    : !videoPlayable ? tx("视频现在放不了：只播放队形")
      : linked ? tx("已联动：视频和队形一起走")
        : tx("已拆开：各播各的。联动后队形回到视频的 {0}", formatTime(editor.currentTime));
  const columns = overviewColumns(timeline.length, gridBox.width, gridBox.height - 8);
  const cardWidth = gridBox.width > 0 ? Math.floor((gridBox.width - OVERVIEW_CARD_GAP * (columns - 1)) / columns) : 0;
  // 没有视频时只有队形一栏，用不着并排。
  const sideBySide = layout.sideBySide && hasVideoSource;

  const videoHalf = hasVideoSource ? (
    <View style={styles.half}>
      <View style={styles.videoBody} onLayout={(event) => setVideoBodyHeight(event.nativeEvent.layout.height)}>
        <VideoPanel fillHeight={videoBodyHeight} hideControls mirrored={mirrored} />
      </View>
      {!linked ? (
        <View style={styles.sideRow}>
          <Text style={styles.sideTag}>{tx("视频")}</Text>
          {videoPlayable ? (
            <Pressable accessibilityRole="button" accessibilityLabel={editor.isPlaying ? tx("暂停视频") : tx("播放视频")}
              style={styles.sideButton} onPress={toggleVideoPlay}>
              <Feather name={editor.isPlaying ? "pause" : "play"} size={18} color={STUDIO_COLORS.text} />
            </Pressable>
          ) : null}
          <View style={styles.sideTrack}>
            <FormationTrack label={tx("视频时间条")} timeline={timeline} duration={duration} time={editor.currentTime}
              onSeek={videoPlayable ? seekVideo : undefined} trajectories={trajectories} />
          </View>
        </View>
      ) : null}
    </View>
  ) : (
    <View style={styles.noVideo}>
      <Feather name="video-off" size={14} color={STUDIO_COLORS.muted} />
      <Text style={styles.noVideoText}>{tx("没有可播放的视频，这一页只播放队形。")}</Text>
      {relinkButton}
    </View>
  );
  const linkBar = videoPlayable ? (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: linked }}
      accessibilityLabel={linked ? tx("已联动，点一下拆开") : tx("已拆开，点一下联动，队形会回到视频的 {0}", formatTime(editor.currentTime))}
      style={[styles.linkBar, linked && styles.linkBarOn]} onPress={toggleLink}>
      <Feather name={linked ? "link-2" : "scissors"} size={16} color={linked ? STUDIO_COLORS.text : STUDIO_COLORS.warning} />
      <Text numberOfLines={2} style={styles.linkText}>{linkText}</Text>
      <Text style={styles.linkAction}>{linked ? tx("拆开") : tx("联动")}</Text>
    </Pressable>
  ) : hasVideoSource ? (
    <View style={styles.linkBar}>
      <Feather name="alert-triangle" size={16} color={STUDIO_COLORS.warning} />
      <Text numberOfLines={2} style={styles.linkText}>{linkText}</Text>
      {relinkButton}
    </View>
  ) : null;
  // 顶栏 / 菜单里的"怎么看"开关（设计稿第四节）。一览页签不出「直线走位」；没有的东西不出开关。
  const viewToggles: Array<{ key: string; label: string; on: boolean; set: (on: boolean) => void; icon: "columns" | "layers" | "minus"; a11yOn: string; a11yOff: string }> = [
    { key: "mirror", label: tx("镜像"), on: mirrored, set: setMirrored, icon: "columns",
      a11yOn: tx("镜像已打开：视频和队形左右翻转，点一下恢复"), a11yOff: tx("镜像已关闭：点一下把视频和队形一起左右翻转") },
    ...(hasRaw ? [{ key: "raw", label: tx("原始站位"), on: showRaw, set: setRawView, icon: "layers" as const,
      a11yOn: tx("原始站位已打开：正在显示识别到的原始站位，点一下切回标准队形"),
      a11yOff: tx("原始站位已关闭：正在显示标准队形，点一下看识别到的原始站位") }] : []),
    ...(hasFrames && tab === "sync" ? [{ key: "straight", label: tx("直线走位"), on: straightPaths, set: setStraightPaths, icon: "minus" as const,
      a11yOn: tx("直线走位已打开：正在用直线显示走位，点一下切回实际走位"),
      a11yOff: tx("直线走位已关闭：正在显示视频里的实际走位，点一下换成直线") }] : []),
  ];
  const badges = [
    ...(mirrored ? [tx("镜像")] : []),
    ...(showRaw ? [tx("原始站位")] : []),
    ...(hasFrames && straightPaths && tab === "sync" ? [tx("直线走位")] : []),
  ];
  const stageHalf = (
    <View style={styles.half}>
      <Text accessibilityLiveRegion="polite" numberOfLines={2}
        style={[styles.caption, moment.phase !== "hold" && moment.phase !== "move" && styles.captionQuiet]}>
        {describeMoment(moment)}
      </Text>
      {/* 舞台按父容器大小取边长（stageFit 是 flex: 1）：外面这层必须撑满，否则高度为 0、舞台整个不画（2026-11-28 起的 bug，主人 2026-12-01 在 iPad 上发现）。 */}
      <View testID="sync-stage-wrap" style={styles.stageWrap}>
        <FormationMotionStage moment={moment} time={time} focusId={realPaths ? focusId : null}
          onFocus={realPaths ? setFocusId : undefined} />
        {/* 开关收进 … 菜单以后容易忘：开着的在舞台角上并排标一下。 */}
        {badges.length > 0 ? (
          <View pointerEvents="none" style={styles.badgeRow}>
            {badges.map((label) => <View key={label} style={styles.mirrorBadge}><Text style={styles.mirrorBadgeText}>{label}</Text></View>)}
          </View>
        ) : null}
      </View>
      {showHelp ? (
        <View style={styles.help}>
          <ScrollView style={styles.helpScroll}>
            <Text style={styles.note}>
              {hasFrames
                ? tx("识别出的常见队形会自动整理成标准队形（左右对称、间距相等、在舞台正中），手动改过的和自由队形保持原样；打开「原始站位」看识别到的原始站位。走位线是视频里每个人实际走的路：实线是看到的，虚线是被挡住时补的或不太确定的；点舞者只看他的线，点空白恢复。打开「直线走位」看简化的直线。「镜像」把视频和队形一起左右翻转。这些开关只改显示，这个项目会记住你的选择。")
                : tx("队形之间的移动是按两个队形的站位算出来的直线走位（虚线是路径，带编号的空心圆是要去的位置），不是视频里每一步的实际轨迹。换位只画在下一个队形站定前的最后几秒；更早的空档里没有识别到站定的队形，舞台停在上一个队形。「镜像」把视频和队形一起左右翻转，像对着镜子跟跳；只改变显示，不改队形，这个项目会记住你的选择。")}
            </Text>
            <FormationLegend timeline={timeline} realPaths={realPaths} />
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("收起说明")} onPress={() => setShowHelp(false)}
            style={({ pressed }) => [styles.helpClose, pressed && { opacity: 0.7 }]}>
            <Text style={styles.helpCloseText}>{tx("收起说明")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("返回")} style={styles.headerIcon}
          onPress={() => { pauseAll(); router.back(); }}>
          <Feather name="chevron-left" size={22} color={STUDIO_COLORS.accent} />
        </Pressable>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {([["sync", tx("同步播放")], ["overview", tx("队形一览")]] as const).map(([key, label]) => (
            <Pressable key={key} accessibilityRole="tab" accessibilityLabel={label}
              accessibilityState={{ selected: tab === key }} onPress={() => selectTab(key)}
              style={[styles.tab, tab === key && styles.tabSelected]}>
              <Text style={[styles.tabText, tab === key && styles.tabTextSelected]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {narrowHeader ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tx("更多")} accessibilityState={{ expanded: menuOpen }}
            style={styles.headerIcon} onPress={() => setMenuOpen((open) => !open)}>
            <Feather name="more-horizontal" size={20} color={STUDIO_COLORS.muted} />
          </Pressable>
        ) : <>
        {viewToggles.map((toggle) => (
          <Pressable key={toggle.key} accessibilityRole="switch" accessibilityState={{ checked: toggle.on }}
            accessibilityLabel={toggle.on ? toggle.a11yOn : toggle.a11yOff}
            style={[styles.mirrorToggle, toggle.on && styles.mirrorToggleOn]} onPress={() => toggle.set(!toggle.on)}>
            <Feather name={toggle.icon} size={14} color={toggle.on ? STUDIO_COLORS.text : STUDIO_COLORS.muted} />
            <Text style={[styles.mirrorText, toggle.on && styles.mirrorTextOn]}>{toggle.label}</Text>
          </Pressable>
        ))}
        <Pressable accessibilityRole="button" accessibilityLabel={showHelp ? tx("收起说明") : tx("看说明")}
          accessibilityState={{ expanded: showHelp }} style={styles.headerIcon} onPress={() => setShowHelp((value) => !value)}>
          <Feather name={showHelp ? "x" : "help-circle"} size={20} color={STUDIO_COLORS.muted} />
        </Pressable>
        </>}
        {/* 菜单放在顶栏里、贴着顶栏下沿：不受安全区留白影响（审查 D-04）。 */}
        {narrowHeader && menuOpen ? (
          <View style={styles.headerMenu}>
          {/* 竖排列表：每项一行，图标 + 文字 + 开 / 关。 */}
          {viewToggles.map((toggle) => (
            <Pressable key={toggle.key} accessibilityRole="switch" accessibilityState={{ checked: toggle.on }}
              accessibilityLabel={toggle.on ? toggle.a11yOn : toggle.a11yOff}
              style={styles.menuRow} onPress={() => { toggle.set(!toggle.on); setMenuOpen(false); }}>
              <Feather name={toggle.icon} size={16} color={toggle.on ? STUDIO_COLORS.text : STUDIO_COLORS.muted} />
              <Text style={[styles.menuRowText, toggle.on && styles.mirrorTextOn]}>{toggle.label}</Text>
              <Text style={styles.menuRowState}>{toggle.on ? tx("开") : tx("关")}</Text>
            </Pressable>
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel={showHelp ? tx("收起说明") : tx("看说明")}
            accessibilityState={{ expanded: showHelp }} style={styles.menuRow} onPress={() => { setShowHelp((value) => !value); setMenuOpen(false); }}>
            <Feather name={showHelp ? "x" : "help-circle"} size={16} color={STUDIO_COLORS.muted} />
            <Text style={styles.menuRowText}>{showHelp ? tx("收起说明") : tx("看说明")}</Text>
          </Pressable>
          </View>
        ) : null}
      </View>
      {/* … 菜单浮在页面上，不把视频和舞台往下顶；点菜单外收起（审查 C-13）。 */}
      {narrowHeader && menuOpen ? <Pressable accessibilityRole="button" accessibilityLabel={tx("关闭菜单")} style={styles.menuBackdrop} onPress={() => setMenuOpen(false)} /> : null}

      {tab === "sync" ? (
        <View style={[styles.syncBody, sideBySide && styles.syncBodyWide]}>
          {/* 两种排法用同一套节点，只换方向：旋转、分屏、折叠屏开合时视频播放器和舞台不重建，播放不中断。 */}
          <View testID={sideBySide ? "sync-side-by-side" : undefined} style={[styles.panes, sideBySide && styles.panesRow]}>
            {videoHalf}
            {sideBySide ? null : linkBar}
            {stageHalf}
          </View>
          {sideBySide ? linkBar : null}
          <View style={styles.bottomBar}>
            <View style={styles.sideRow}>
              {hasVideoSource && !linked ? <Text style={styles.sideTag}>{tx("队形")}</Text> : null}
              <View style={styles.sideTrack}>
                <FormationTrack label={tx("队形时间条")} timeline={timeline} duration={duration} time={time} onSeek={seek} onStep={step} trajectories={trajectories} />
              </View>
            </View>
            <View style={styles.transport}>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("上一个队形")} style={styles.transportButton} onPress={() => step(-1)}>
                <Feather name="skip-back" size={18} color={STUDIO_COLORS.text} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={mainLabel}
                accessibilityState={{ disabled: !linked && !(duration > 0) }} style={styles.transportMain}
                onPress={linked ? toggleVideoPlay : toggleStagePlay}>
                <Feather name={playing ? "pause" : "play"} size={20} color={STUDIO_COLORS.text} />
                <Text style={styles.transportText}>{mainLabel}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("下一个队形")} style={styles.transportButton} onPress={() => step(1)}>
                <Feather name="skip-forward" size={18} color={STUDIO_COLORS.text} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={playbackSpeedLabel(speed)} style={styles.transportButton} onPress={cycleSpeed}>
                <Text style={styles.speedText}>{playbackSpeedText(speed)}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.overview}>
          <Text style={styles.sectionTitle}>{tx("整支舞 ·")} {timeline.length} {tx("个队形")}</Text>
          {badges.length > 0 ? <View style={styles.badgeInline}>{badges.filter((label) => label !== tx("直线走位")).map((label) => (
            <View key={label} style={styles.mirrorBadge}><Text style={styles.mirrorBadgeText}>{label}</Text></View>))}</View> : null}
          <FormationTrack label={tx("整支舞的时间条")} timeline={timeline} duration={duration} time={time} onSeek={seek} onStep={step} tall
            trajectories={trajectories} />
          {showHelp || timeline.length === 0 ? null : <FormationLegend timeline={timeline} realPaths={realPaths} />}
          {showHelp ? (
            <View style={styles.helpInline}>
              <Text style={styles.note}>
                {hasRaw
                  ? tx("时间条上方的数字是队形编号，点一张小图去同步播放。打开「镜像」或「原始站位」时，小图也跟着变。")
                  : tx("时间条上方的数字是队形编号，点一张小图去同步播放。打开「镜像」时，小图也跟着变。")}
              </Text>
              <FormationLegend timeline={timeline} realPaths={realPaths} />
            </View>
          ) : null}
          {timeline.length === 0 ? <Text style={styles.note}>{tx("还没有队形。先在上一页识别或手动创建。")}</Text> : null}
          <ScrollView style={styles.gridScroll} contentContainerStyle={styles.grid}
            onLayout={(event) => setGridBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
            {cardWidth > 0 || gridBox.width === 0 ? timeline.map((block) => (
              <Pressable key={block.formationId} accessibilityRole="button"
                accessibilityLabel={tx("{0}，{1}{2}，点一下去同步播放", block.name, formatTimeRange(block.start, block.end), block.needsReview ? "，待确认" : "")}
                style={({ pressed }) => [styles.card, cardWidth > 0 ? { width: cardWidth } : styles.cardUnmeasured,
                  moment.block?.formationId === block.formationId && moment.phase === "hold" && styles.cardCurrent, pressed && styles.pressed]}
                onPress={() => openBlock(block)}>
                <MiniFormationStage dancers={block.dancers} />
                <Text numberOfLines={1} style={[styles.cardName, layout.width >= 700 && styles.cardTextWide, block.needsReview && styles.cardNameReview]}>
                  {block.name.replace(/^队形 (?=\d+ · )/, "")}{block.needsReview ? " ?" : ""}
                </Text>
                <Text numberOfLines={1} style={[styles.cardTime, layout.width >= 700 && styles.cardTextWide]}>
                  {columns >= 5 ? formatTime(block.start) : formatTimeRange(block.start, block.end)}
                </Text>
              </Pressable>
            )) : null}
          </ScrollView>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  menuBackdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 9 },
  headerMenu: {
    position: "absolute", top: "100%", right: STUDIO_SPACE.md, zIndex: 12, padding: STUDIO_SPACE.xs, gap: 2, minWidth: 200,
    flexDirection: "column", borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised,
  },
  menuRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  menuRowText: { flex: 1, color: STUDIO_COLORS.muted, fontSize: 14, fontWeight: "700" },
  menuRowState: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  badgeRow: { position: "absolute", top: 6, left: 6, flexDirection: "row", gap: 4 },
  badgeInline: { flexDirection: "row", gap: 4 },
  helpScroll: { maxHeight: 220 },
  mirrorBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: STUDIO_COLORS.accentSoft },
  mirrorBadgeText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  relinkButton: {
    minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine,
  },
  relinkText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "700" },
  safeArea: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: STUDIO_SPACE.xs, paddingVertical: STUDIO_SPACE.xxs, zIndex: 11 },
  headerIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  mirrorToggle: {
    minHeight: STUDIO_TOUCH.min,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  mirrorToggleOn: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  mirrorText: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "800" },
  mirrorTextOn: { color: STUDIO_COLORS.text },
  tabs: { flex: 1, flexDirection: "row", justifyContent: "center", gap: STUDIO_SPACE.xs },
  tab: {
    minHeight: STUDIO_TOUCH.min,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.md,
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  tabSelected: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  tabText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "800" },
  tabTextSelected: { color: STUDIO_COLORS.text },
  // 同步页不滚动：视频和舞台各占一半（flex: 1），联动条夹在中间，播放栏固定在底部。
  syncBody: { flex: 1, gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.xs },
  // 宽屏上整页最多这么宽，超大外接屏两边留白。
  syncBodyWide: { width: "100%", maxWidth: WIDE_MAX_WIDTH, alignSelf: "center" },
  panes: { flex: 1, minHeight: 0, gap: STUDIO_SPACE.xs },
  panesRow: { flexDirection: "row", gap: STUDIO_SPACE.md },
  half: { flex: 1, minHeight: 0, minWidth: 0, gap: STUDIO_SPACE.xxs },
  stageWrap: { flex: 1, minHeight: 0, minWidth: 0 },
  videoBody: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  noVideo: {
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.surface,
  },
  noVideoText: { flex: 1, color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  sideRow: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  sideTag: {
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    color: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.raised,
    fontSize: STUDIO_TYPE.caption,
    fontWeight: "800",
  },
  sideButton: {
    width: 44,
    height: STUDIO_TOUCH.min,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  sideTrack: { flex: 1 },
  bottomBar: { gap: STUDIO_SPACE.xxs },
  helpClose: { alignSelf: "flex-end", minHeight: 44, justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm },
  helpCloseText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "800" },
  help: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    gap: STUDIO_SPACE.xxs,
    padding: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: "rgba(20,21,28,0.96)",
  },
  helpInline: { gap: STUDIO_SPACE.xxs },
  overview: { flex: 1, gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.xs },
  gridScroll: { flex: 1 },
  linkBar: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.warning,
    backgroundColor: STUDIO_COLORS.raised,
  },
  linkBarOn: { borderColor: STUDIO_COLORS.accentLine, backgroundColor: STUDIO_COLORS.accentSoft },
  linkText: { flex: 1, color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  linkAction: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  caption: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  captionQuiet: { color: STUDIO_COLORS.muted },
  speedText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  transport: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  transportButton: {
    width: 52,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  transportMain: {
    flex: 1,
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  transportText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  note: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  sectionTitle: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: OVERVIEW_CARD_GAP },
  // 卡片 = 正方形小图 + 两行字（两行各 13 高，加上下留白一共 OVERVIEW_CARD_EXTRA）；列数按屏幕放得下来定。
  card: {
    overflow: "hidden",
    paddingBottom: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  cardUnmeasured: { width: "31.5%" },
  cardCurrent: { borderColor: STUDIO_COLORS.accent },
  cardName: { paddingHorizontal: 3, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: "800" },
  cardNameReview: { color: STUDIO_COLORS.warning },
  // 平板上看的距离远：卡片下面两行字放大（两行仍是 30 高，和卡片排版预留的一致）。
  cardTextWide: { fontSize: 12, lineHeight: 15 },
  cardTime: { paddingHorizontal: 3, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: "700" },
  pressed: { opacity: 0.76 },
});
