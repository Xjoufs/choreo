import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { DEPTH_RING_COLOR, FormationLegend, FormationMotionStage, FormationTrack, MiniFormationStage } from "../components/FormationMotionStage";
import { shapeHintsForView } from "../cv/shapeHolds";
import { resolveRemovedSpans } from "../cv/slotOccupancy";
import BottomSheet, { SheetActions, sheetStyles } from "../components/BottomSheet";
import StageHelpSheet from "../components/StageHelpSheet";
import PressableScale from "../components/motion/PressableScale";
import { cardZoom, thumbnailZoom } from "../components/stageMarks";
import VideoPanel from "../components/VideoPanel";
import { buildReviewVideoLabels, type ReviewVideoLabel } from "../components/workflow/reviewVideoOverlay";
import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE } from "../constants/theme";
import {
  OVERVIEW_CARD_GAP,
  blockAtTime,
  buildFormationTimeline,
  emptyEndingAt,
  linkedDisplayTime,
  neighbourBlock,
  openingAt,
  overviewColumns,
  stageAtTime,
  transitionObservationAt,
  timelineDuration,
  type TimelineBlock,
} from "../cv/formationTimeline";
import { mirrorTimeline } from "../cv/mirrorView";
import { deriveIdentityPrecheckTier } from "../cv/precheckVerdict";
import { nextStepFor, routesFrom } from "../cv/nextStep";
import { summarizeDancerMove } from "../cv/transitionSummary";
import { displayProjectTitle, numberedFormationName, spokenFormationName } from "../text/displayNames";
import ProjectTitle, { useProjectTitleEdit } from "../components/ui/ProjectTitle";
import { describePrecheckReason } from "../text/identityText";
import { pendingReviewText } from "../text/pendingReviewText";
import { describeEditHere, describeMoment } from "../text/stageMomentText";
import { leaveWizardToLibrary, setPendingEditTarget, setPendingWizardAction, setReviewAtPlayhead, setReviewOrigin, takePendingPlayFrom } from "../state/pendingFormationOpen";
import { dancerDisplayColor, dancerInkColor, dancerMarkerLabel } from "../utils/dancerAppearance";
import { reviewIdentityFrames } from "../cv/unidentifiedHolds";
import { motionVideoFrames } from "../cv/motion/playback";
import { videoCards, videoStage } from "../cv/motion/camera";
import { dancerMoveText, transitionLine, transitionLines } from "../text/transitionText";
import { buildTrajectories, mirrorTrajectories } from "../cv/realTrajectories";
import { editedAt, handPlacedAt, handPlacedFormations, withPositionDoubts } from "../cv/viewOptions";
import { ALL_PROJECTS, formationsForView, useProjectViewFlag } from "../hooks/useProjectViewFlag";
import { useMirrorView } from "../hooks/useMirrorView";
import { WIDE_MAX_WIDTH } from "../utils/screenLayout";
import { advanceStageClock } from "../utils/stageClock";
import { nextPlaybackSpeed, playbackSpeedLabel, playbackSpeedText } from "../utils/playbackSpeed";
import { isManualProject } from "../utils/projectKind";
import { useVideoPicker } from "../hooks/useVideoPicker";
import { bringBackReplacedWork } from "../hooks/replacedWork";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import ProjectChangeDialog from "../components/workflow/ProjectChangeDialog";
import { showPickFailure } from "../utils/videoPickAlerts";
import { confirmVideoRelink } from "../hooks/confirmVideoRelink";
import { useScreenLayout } from "../hooks/useScreenLayout";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import { formatTime, formatTimeRange } from "../utils/formatTime";
import { tx } from "../i18n/tx";
import { formationsWithPendingMove, pendingReviewWork } from "../utils/reviewPending";

export type SyncTab = "sync" | "overview";

/** 队形自己走时钟时多久更新一次时间；两次更新之间舞台用 Animated 补间。 */
const STAGE_TICK_MS = 100;

const NO_VIDEO_LABELS: ReviewVideoLabel[] = [];

/** 一览的卡片至少这么宽才放得下「0:06–0:12」；再窄只写开始。 */
const OVERVIEW_RANGE_MIN_CARD_WIDTH = 80;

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
  const params = useLocalSearchParams<{ tab?: string; entry?: string; play?: string; from?: string; done?: string }>();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo, isLoading: isPickingVideo } = useVideoPicker();
  const relinkRequest = useRef(0);
  const pendingRelink = useRef<{
    request: number;
    projectId: typeof choreo.projectId;
    sourceRevision: number;
    videoInfo: typeof choreo.videoInfo;
  } | null>(null);
  const latestChoreo = useRef(choreo);
  latestChoreo.current = choreo;
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const projectActions = useProjectFileActions();
  const shareSession = useRef(0);
  const titleEdit = useProjectTitleEdit();
  /** 从改队形页点「播放队形」过来的：改队形页就在这一页下面。 */
  const overEditor = params.from === "editor";
  const [tab, setTab] = useState<SyncTab>(params.tab === "overview" ? "overview" : "sync");
  /** 刚识别完自动打开的：标题下面那行说一句「识别好了」（盲审第十轮 1.18：转完圈直接换了页，不知道是成功了还是跳错了）。走开过就不再说。 */
  const [justRecognised, setJustRecognised] = useState(params.done === "1");
  const [wantLinked, setWantLinked] = useState(true);
  const [stageTime, setStageTime] = useState(editor.currentTime);
  const [stagePlaying, setStagePlaying] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  /** 「…→改作品名」底部卡片里写着的名字；没打开是 null。 */
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  // 窄屏（手机都算）顶栏只留返回、页签和 …；开关和"看说明"收进 … 菜单（设计稿 M-08、R-24、第四节）。
  const [menuOpen, setMenuOpen] = useState(false);
  const [mirrored, setMirrored] = useMirrorView(choreo.projectId);
  const layout = useScreenLayout();
  // 顶栏放不下镜像、原始站位、直线走位、完整路线四个开关时，都收进「…」菜单（设计稿第四节）。
  // 英文四个开关加两个页签要将近 800 宽：以前 680 就排开，iPad mini 竖着时页签盖住了返回和「镜像」。
  const narrowHeader = layout.width > 0 && layout.width < 800;
  const [rawView, setRawView, rawLoaded] = useProjectViewFlag("raw", choreo.projectId);
  const [straightPaths, setStraightPaths, straightLoaded] = useProjectViewFlag("straight", choreo.projectId);
  // 「完整路线」默认关，选人看个人路线。打开只多画线，人站在哪、哪一刻走都不变。
  // 和其他「怎么看」开关一样按项目记住。
  const [fullPaths, setFullPaths] = useProjectViewFlag("fullPaths", choreo.projectId);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [videoBodyHeight, setVideoBodyHeight] = useState(0);
  /** 一览那一页露出来多大，卡片从多高的地方开始排：量到以前是 null。 */
  const [overviewBox, setOverviewBox] = useState<{ width: number; height: number } | null>(null);
  const [gridTop, setGridTop] = useState<number | null>(null);
  /** 正在拖一览的时间条：这时整页不跟着上下滚。 */
  const [scrubbing, setScrubbing] = useState(false);
  /**
   * 看全部时，每种说明在这么宽的卡片上有多高。只看一个人时说明只剩一行，照样给它留这么高：不然整页变矮，正在看的卡片跳走，
   * 手指下面的编号换成「去检查」，再点一下就离开了一览（盲审第十轮 4.1）。
   * 按宽度和文字记（见 noteKey）：转屏、换作品、改了队形，宽度或文字就对不上了，不会拿旧的高度去用。
   */
  const noteHeights = useRef(new Map<string, number>());
  /** 一览滚到了哪儿。切到另一个页签时一览整块拆掉，回来要放回原处（盲审第十轮 4.5）。 */
  const overviewPage = useRef<ScrollViewInstance>(null);
  const overviewScroll = useRef(0);
  /** 离开一览时窗口多大：在另一页转了屏，一排几张都变了，原来滚到的地方是别的卡片，从顶上看起。 */
  const overviewWindow = useRef("");
  /** 刚回到一览、还没放回原处：先不显示，免得看到它从顶上跳下来。 */
  const [overviewReturning, setOverviewReturning] = useState(false);
  /** 联动时最近一次跳转：视频回报的时间追上之前，舞台先显示目标。 */
  const pendingSeek = useRef<{ target: number; at: number } | null>(null);
  /** 点「改这个队形」时改的是哪个、视频停在哪：改队形页会把视频带到那个队形自己的时刻，回来要放回去（盲审第十轮 3.9）。 */
  const beforeEdit = useRef<LeftForEditor | null>(null);

  const hasVideoSource = Boolean(choreo.videoInfo?.uri && !choreo.videoInfo.uri.startsWith("mock://"));
  const videoPlayable = hasVideoSource && choreo.videoStatus !== "error";
  // 没有可播放的视频就没有东西可以联动：队形自己走。
  const linked = wantLinked && videoPlayable;
  // 只认打开这页时的那次播放请求，换作品、换视频或用户接手控制后都不补播。
  const isFocused = useIsFocused();
  const [playerReady, setPlayerReady] = useState(false);
  const pendingStart = useRef(params.play === "1" && (videoPlayable || isManualProject(choreo))
    ? { projectId: choreo.projectId, sourceRevision: choreo.sourceRevision, uri: choreo.videoInfo?.uri }
    : null);

  const preview = choreo.reviewSource === "preview" && choreo.analysisPreview && choreo.analysisPreview.formations.length > 0
    ? choreo.analysisPreview : null;
  const storedFormations = preview ? preview.formations : choreo.choreography.formations;
  const run = preview ?? choreo.autoAnalysis;
  const holds = run?.segments;
  // 「原始站位」：识别到的站位；你改过站位的队形照你改的画。没有任何原始站位的项目不出这个开关。
  const hasRaw = storedFormations.some((formation) => Boolean(formation.rawDancers));
  const showRaw = rawView && hasRaw;
  // 站位是人定的队形，只和识别结果比：手工摆的作品没有识别结果，改过的都算。
  const placedByHand = useMemo(() => handPlacedFormations(storedFormations, run?.formations ?? []), [storedFormations, run?.formations]);
  // 舞台、时间条、小图、走位线都从这一份来，所以同一套站位、同一批橙圈。
  const formations = useMemo(() => formationsForView(storedFormations, showRaw, placedByHand).map(withPositionDoubts), [storedFormations, showRaw, placedByHand]);
  const videoDuration = choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration;
  const removed = useMemo(() => resolveRemovedSpans(run), [run]);
  const sourceTimeline = useMemo(() => buildFormationTimeline(formations, holds, videoDuration, removed), [formations, holds, videoDuration, removed]);
  // 镜像只翻这一处：舞台、换位路径、一览小图都从时间线来，左右就和翻过来的视频一致。
  const timeline = useMemo(() => mirrorTimeline(sourceTimeline, mirrored), [sourceTimeline, mirrored]);
  // 真实走位：从逐帧识别结果现算；手工项目没有逐帧数据，不出「直线走位」开关，照旧直线。
  const hasFrames = Boolean(run && Array.isArray(run.frames) && run.frames.length > 1);
  const realPaths = hasFrames && !straightPaths;
  // 和「直线走位」互斥（页面保证打开一个就关掉另一个；万一两个都记成开，按直线走位）。
  const fullPathsOn = realPaths && fullPaths;
  // 两个都记成开（旧版本、别的页面同时改过）：把「完整路线」落盘改成关，免得之后关掉直线走位时它自己冒出来（审查第 1 轮建议 2）。
  useEffect(() => { if (straightPaths && fullPaths) setFullPaths(false); }, [straightPaths, fullPaths, setFullPaths]);
  // 轨迹和时间线用同一套端点（formationsForView 之后的队形）：开「原始站位」时按识别到的站位重算一次，
  // 缩放、退直线的判断都对着原始站位；不开时就是存着的站位，队形没变不重算。
  // 切「镜像」只在外面翻一层（审查建议 2）。审查第 1 轮必须改 1：原先固定按标准队形算，切原始站位后
  // 端点差被线性摊进等待区（站在原地的人漂移），差超过门槛还会把真走位退成直线。
  // 审查第 2 轮 A7：「原始站位」「直线走位」两个开关都从本机读回来以后才算（读回来之前一律按关，先按标准队形算一遍、
  // 读到原始站位开再算一遍，或者读到直线走位开就白算了）。打开这页只算一次；读回来之前那一下按直线画。
  const viewFlagsLoaded = rawLoaded && straightLoaded;
  const baseTrajectories = useMemo(() => (realPaths && run && viewFlagsLoaded ? buildTrajectories(run, formations, choreo.calibration,
    { followVideo: true, useRaw: showRaw ? "alreadyApplied" : false }) : undefined),
    [realPaths, run, formations, choreo.calibration, viewFlagsLoaded, showRaw]);
  const trajectories = useMemo(() => (baseTrajectories ? mirrorTrajectories(baseTrajectories, mirrored) : undefined),
    [baseTrajectories, mirrored]);
  // 只看一个人：一览和「跟视频看」共用同一个选择，切页签不清；换项目才清。
  useEffect(() => { setFocusId(null); }, [choreo.projectId]);
  // 全部上过场的人（按编号），一览页头的「只看一个人」用。
  const cast = useMemo(() => {
    const seen = new Map<number, (typeof timeline)[number]["dancers"][number]>();
    // "?"位不是一个人，不能"只看"它（审查第 1 轮必须改 4）。
    timeline.forEach((block) => block.dancers.forEach((dancer) => { if (!dancer.unidentified && !seen.has(dancer.id)) seen.set(dancer.id, dancer); }));
    return [...seen.values()].sort((a, b) => a.id - b.id);
  }, [timeline]);
  // 起了名字的人：圆点里照旧是编号，名字写全（舞台上最多 5 个字，这里放得下就不截）。和舞台上圆点里写的是同一个。
  // called：有自己名字的人叫什么。一两个字母或数字的短名字写在圆点里（below 是空的），也是名字，不能当编号念。
  const nameOf = (dancer: (typeof cast)[number]) => {
    const { inside, below } = dancerMarkerLabel(dancer);
    return { id: dancer.id, mark: inside, below: below ? dancer.name.trim() : null, called: below || inside !== String(dancer.id) ? dancer.name.trim() : null };
  };
  const followed = cast.find((dancer) => dancer.id === focusId);
  // 只看的那个人被从整支舞里去掉了（这一页在编辑器下面一直挂着）：回到看全部，免得全是「未上场」又没处复位。
  useEffect(() => {
    if (focusId !== null && !cast.some((dancer) => dancer.id === focusId)) setFocusId(null);
  }, [cast, focusId]);
  const pictures = useMemo(() => videoCards(timeline, trajectories), [timeline, trajectories]);
  // 小图放大几倍，整支舞一个档；每张卡再按自己那个队形收住，不出画（cardZoom）。
  const workZoom = useMemo(() => thumbnailZoom(pictures.map((block) => block.dancers)), [pictures]);
  // 每张卡片下面那几句：看全部时写这个队形相对上一个怎么换的；只看一个人时写他怎么走。
  // lines：卡片上一句一行；spoken：读屏名里接成一行。
  const changeNotes = useMemo(() => pictures.map((block, index) => {
    const previous = index > 0 ? pictures[index - 1].dancers : null;
    return { lines: transitionLines(previous, block.dancers), spoken: transitionLine(previous, block.dancers), uncertain: false };
  }), [pictures]);
  const cardNotes = useMemo(() => {
    if (focusId === null) return changeNotes;
    let appeared = false;
    let uncertain = false;
    return pictures.map((block, index) => {
      const dancer = block.dancers.find(d => d.id === focusId && !d.unidentified);
      // 上次只有旧位或匿名位，后面几张仍找不到他，也没有新证据能说「已下场」。
      const move = !dancer && uncertain ? { kind: "unconfirmed" as const }
        : summarizeDancerMove(index > 0 ? pictures[index - 1].dancers : null, block.dancers, focusId, appeared);
      if (dancer) appeared = true;
      uncertain = dancer ? dancer.trackingState === "lost" : move.kind === "unconfirmed";
      const walk = dancerMoveText(move);
      return { lines: [walk], spoken: walk, uncertain };
    });
  }, [pictures, changeNotes, focusId]);
  // 还要点「正确」的东西，和检查编号页数的是同一个数：队形，加上队形确认过、只差走到它的那段过渡的卡。
  // 以前这里只数队形：检查页写「5 个队形、1 段过渡」，这里写「5 个队形」；只剩过渡时这里干脆不提（2026-12-24 盲审第三轮）。
  const pendingTransitions = preview ? preview.formationTransitions : choreo.formationTransitions;
  const pendingWork = useMemo(() => pendingReviewWork(formations, pendingTransitions ?? []), [formations, pendingTransitions]);
  const pendingMoves = useMemo(() => formationsWithPendingMove(formations, pendingTransitions ?? []), [formations, pendingTransitions]);
  const reviewLine = pendingReviewText(pendingWork);
  // 点名后的预检不再拦：「一般 / 差」在这里提醒一次，引到检查编号（设计稿 1.3）。
  // 「知道了」按作品记在本机，下次进来不再出（设计稿：提醒一次）；读到之前整页都不出，见 overviewLoaded。
  const [tierSeen, setTierSeen, tierSeenLoaded] = useProjectViewFlag("tierSeen", choreo.projectId);
  // 第一次进编排谱的用法提示：关掉后不再出，不分作品（设计稿 2.4）。
  const [hintSeen, setHintSeen, hintSeenLoaded] = useProjectViewFlag("scoreHintSeen", ALL_PROJECTS);
  // 换了作品、换了识别结果，以前滚到哪儿就不算数了：从顶上看起。
  useEffect(() => {
    if (overviewScroll.current === 0) return;
    overviewScroll.current = 0;
    setOverviewReturning(false);
    overviewPage.current?.scrollTo({ y: 0, animated: false });
  }, [choreo.projectId, run?.processedAt]);
  const identity = run?.identity;
  const verdict = run && identity?.precheck && identity.precheck.tier !== "good"
    ? deriveIdentityPrecheckTier(run.expectedPeople, identity.precheck, { colourCues: identity.colourCues !== false }) : null;
  const tierNotice = verdict && verdict.tier !== "good" && !preview && !tierSeen ? verdict : null;
  // 一览要用的几样都从本机读回来了才画，一次出齐。以前先出半页，提示行、图例、时间条的编号晚一两拍才插进来，
  // 编号按钮在眼前往下挪了四十点，正要点的人会点到别的（盲审第十轮 1.18）。
  const overviewLoaded = viewFlagsLoaded && tierSeenLoaded && hintSeenLoaded;
  // 新识别的结果还没换上时（重新识别后「先看再换」）这里只看不改。
  const canEdit = !preview && timeline.length > 0;
  // 形状队形标记（D10o）：这两页只标出来、点一下跳到那里（停在视频那一刻）；加为队形在「检查编号」页做（那里有舞台预览和撤销）。
  // 看预览时只用预览（零卡预览也不回退到原作品的分析，D10t 审查 7）。
  const shapeHints = hasVideoSource && (choreo.reviewSource !== "preview" || preview) ? shapeHintsForView(run, choreo.calibration, storedFormations) : [];
  const selectShapeHint = () => editorDispatch({ type: "SET_PLAYING", payload: false });
  const duration = timelineDuration(timeline, videoDuration);
  // 「识别好了」写在标题下面本来就有的那一行里，紧接着下面就是还有几个待确认，不另占一行。
  const sayRecognised = justRecognised && !followed && timeline.length > 0;
  const summary = sayRecognised ? tx("识别好了：{0} 个队形 · {1}", timeline.length, formatTime(duration))
    : (followed ? `${followedText(nameOf(followed))} · ` : "") +
      (duration > 0 ? tx("{0} 个队形 · {1}", timeline.length, formatTime(duration)) : tx("{0} 个队形", timeline.length));
  const speed = editor.playbackSpeed > 0 ? editor.playbackSpeed : 1;

  // 在改队形页里（这一页在它下面）：还停在走之前的那一刻，返回滑出来时就是原来的样子。在那边换到了别的队形，就跟着视频过去。
  const resumesSameMoment = (left: LeftForEditor) => left.formationId === choreo.selectedFormationId ||
    (left.shown <= duration && openedByDeleting(left, timeline, choreo.selectedFormationId));
  const heldTime = beforeEdit.current && resumesSameMoment(beforeEdit.current) ? beforeEdit.current.time : null;
  const time = !linked ? stageTime : heldTime ?? linkedDisplayTime(editor.currentTime, pendingSeek.current, Date.now());
  const moment = useMemo(() => {
    const at = stageAtTime(timeline, time, trajectories);
    const ids = at.observed?.routeIds;
    return ids ? { ...at, moves: at.moves.filter(m => ids.includes(m.id)) } : at;
  }, [timeline, time, trajectories]);
  /** 台上的人站在（换位途中是正走向）哪个队形；开场前先摆着第一个。「改这个队形」改的是它，「完整路线」从它画起。 */
  const here = moment.phase === "move" ? moment.next : moment.block ?? moment.next;
  // 一览页签没有舞台，不画。
  const fullPathsShown = fullPathsOn && tab === "sync";
  const routeTime=trajectories?.labelCuts?.size ? time : undefined;
  const fullRoutes = useMemo(() => {
    if (!fullPathsShown || moment.opening || moment.ending || !here) return null;
    const routes = routesFrom(timeline, here.formationId, trajectories, routeTime);
    const ids = moment.observed?.routeIds;
    // 不能给暂时看不清的人画上场圈，或者借后面一张卡的路线说明他是谁。
    return routes && ids ? { formationId: routes.formationId, moves: routes.moves.filter(m => ids.includes(m.id)) } : routes;
  }, [fullPathsShown, moment.opening, moment.ending, moment.observed, timeline, here, trajectories, routeTime]);
  // 视频和队形图对不上、而且是人改的：站位改过或自己加的队形，起止时间改过、中间删过队形的那几秒。
  // 手工摆的作品没有视频可对；视频放完以后也没有。
  const drawnAsEdited = linked && Boolean(run?.formations?.length) && !(videoDuration && time > videoDuration) &&
    editedAt(moment, time, placedByHand, holds);
  // 只看一个人：站定时就告诉他下一步去哪、几点走（主人 2026-12-25 定）。
  const nextStep = useMemo(() => (focusId === null || moment.ending || (moment.observed && !moment.observed.routeIds.includes(focusId))
    ? null : nextStepFor(timeline, moment, time, focusId, trajectories, hasFrames)),
    [timeline, moment, time, focusId, trajectories, hasFrames]);
  const stage = useMemo(() => videoStage(moment,nextStep,fullRoutes,trajectories?.motion),
    [moment,nextStep,fullRoutes,trajectories]);
  // 视频上也写编号，和检查编号页同一套规则、同一份识别结果（盲审第八轮 1.17 / 2.14：换位时六个人挤成一团，对不上下面的圆点）。
  // 跟着视频自己的时间取，不跟舞台的：拆开播放时两边不在同一刻。没有识别结果的作品是空的。
  const videoFrames = useMemo(() => run && hasFrames
    ? motionVideoFrames(reviewIdentityFrames(run,formations),baseTrajectories?.motion) : run?.frames,
    [run,hasFrames,formations,baseTrajectories]);
  const videoLabels = useMemo(() => {
    if (emptyEndingAt(timeline, editor.currentTime, trajectories)) return NO_VIDEO_LABELS;
    const dancers = trajectories?.motion ? stageAtTime(timeline, editor.currentTime, trajectories).dancers :
      transitionObservationAt(timeline, editor.currentTime, trajectories)?.dancers ??
      openingAt(timeline, editor.currentTime, trajectories)?.dancers ?? blockAtTime(timeline, editor.currentTime)?.dancers;
    if (tab !== "sync" || choreo.videoStatus !== "loaded" || !hasFrames || !run || !dancers) return NO_VIDEO_LABELS;
    // 牌子上的字和下面圆点里的一样：短名字（「5」「JK」）写名字，不然两边对不上。
    const marks = new Map(dancers.filter((dancer) => !dancer.unidentified).map((dancer) => [dancer.id, dancerMarkerLabel(dancer).inside]));
    return buildReviewVideoLabels({ frames: videoFrames ?? run.frames, dancers, currentTime: editor.currentTime, sampleFps: run.sampleFps })
      .map((label) => ({ ...label, text: (marks.get(label.dancerId) ?? String(label.dancerId)) + (label.suggested ? "?" : ""),
        ...(label.dancerId === focusId ? { highlighted: true } : {}) }));
  }, [tab, choreo.videoStatus, hasFrames, run, videoFrames, timeline, trajectories, editor.currentTime, focusId]);
  // 这支舞里所有出现过的人：没设颜色的人取走位颜色时跳过其中手动选用的颜色。
  const allDancers = useMemo(() => timeline.flatMap((block) => block.dancers.filter(d => !d.unidentified)), [timeline]);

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
      if (next !== "active") {
        setStagePlaying(false);
        pendingStart.current = null;
      }
    });
    return () => { subscription?.remove?.(); };
  }, []);

  useEffect(() => {
    if (stagePlaying && stageTime >= duration) setStagePlaying(false);
  }, [stagePlaying, stageTime, duration]);

  // 从改队形页点「播放队形」过来：从走进那个队形之前播起（见 setPendingPlayFrom）。
  useFocusEffect(useCallback(() => {
    const from = takePendingPlayFrom();
    if (from === null) return;
    pendingStart.current = null;
    setTab("sync");
    setStageTime(from);
    setStagePlaying(true);
  }, []));

  // 离开这一页（返回键、iPhone 侧滑返回、切到别的页面）时两边都暂停。
  useFocusEffect(useCallback(() => () => {
    shareSession.current += 1;
    relinkRequest.current += 1;
    pendingRelink.current = null;
    pendingStart.current = null;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    setStagePlaying(false);
    setJustRecognised(false);
  }, [editorDispatch]));

  const pauseAll = () => {
    pendingStart.current = null;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    setStagePlaying(false);
  };

  const seekVideo = useCallback((target: number) => {
    pendingStart.current = null;
    pendingSeek.current = { target, at: Date.now() };
    editorDispatch({ type: "SET_CURRENT_TIME", payload: target });
  }, [editorDispatch]);

  // 没有视频时独立翻到的队形才是当前进度。只在本次重选真正写入原作品后对齐一次。
  useLayoutEffect(() => {
    const pending = pendingRelink.current;
    if (!pending || (choreo.projectId === pending.projectId && choreo.sourceRevision === pending.sourceRevision)) return;
    pendingRelink.current = null;
    if (linked && isFocused && pending.request === relinkRequest.current && pending.projectId === choreo.projectId &&
        pending.sourceRevision + 1 === choreo.sourceRevision && pending.videoInfo === choreo.videoInfo) {
      setStagePlaying(false);
      seekVideo(stageTime);
    }
  }, [choreo.projectId, choreo.sourceRevision, choreo.videoInfo, linked, isFocused, seekVideo, stageTime]);

  useEffect(() => {
    const request = pendingStart.current;
    if (!request) return;
    if (params.play !== "1" || tab !== "sync" || request.projectId !== choreo.projectId ||
        request.sourceRevision !== choreo.sourceRevision || request.uri !== choreo.videoInfo?.uri ||
        (request.uri && !linked) || AppState?.currentState === "background" || AppState?.currentState === "inactive") {
      pendingStart.current = null;
      return;
    }
    if (!isFocused || !(duration > 0)) return;
    if (request.uri) {
      // 只等本页的播放器出首帧。其他页面也会发 loaded，单看作品的状态可能播早。
      if (!playerReady || choreo.videoStatus !== "loaded") return;
      seekVideo(0);
      editorDispatch({ type: "SET_PLAYING", payload: true });
    } else {
      pendingStart.current = null;
      setStagePlaying(true);
    }
  }, [params.play, tab, choreo.projectId, choreo.sourceRevision, choreo.videoInfo?.uri, linked,
    isFocused, duration, playerReady, choreo.videoStatus, seekVideo, editorDispatch]);

  const seek = useCallback((target: number) => {
    pendingStart.current = null;
    if (linked) seekVideo(target);
    else setStageTime(target);
  }, [linked, seekVideo]);

  const toggleLink = () => {
    if (!videoPlayable) return;
    pendingStart.current = null;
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

  /**
   * 翻到一个队形、点它的卡片，都停在它刚站好的那一刻。以前停在它代表画面的那一刻，有的在开头后 1 秒，有的在 4 秒，
   * 翻一遍忽前忽后（盲审第七轮 1.9）。往里收 0.05 秒：播放器报回来的时刻差半帧时不会算成还在换位。
   */
  const enterBlock = (block: TimelineBlock) => seek(Math.min(block.start + 0.05, block.end));
  const step = (direction: -1 | 1) => {
    const target = neighbourBlock(timeline, moment, direction);
    if (target) enterBlock(target);
  };

  // 从改队形页回来：放回走之前停住的那一刻。在那边换到了别的队形，就停在那个队形刚站好的一刻：回来看的是刚改的那个。
  const resumeAfterEdit = useRef(() => {});
  resumeAfterEdit.current = () => {
    const left = beforeEdit.current;
    if (!left) return;
    beforeEdit.current = null;
    if (resumesSameMoment(left)) { seekVideo(left.time); return; }
    const opened = timeline.find((block) => block.formationId === choreo.selectedFormationId);
    if (opened) enterBlock(opened);
  };
  useFocusEffect(useCallback(() => { resumeAfterEdit.current(); }, []));

  const openBlock = (block: TimelineBlock) => {
    enterBlock(block);
    titleEdit.save();
    setJustRecognised(false);
    setTab("sync");
  };

  /** 检查编号（原复核页）就是下面压着的向导页。 */
  /** 这一页下面压着向导页；网页版刷新后直接落在这里时没有上一页，退到向导页。 */
  const leave = () => { if (router.canGoBack?.()) router.back(); else router.replace("/editor"); };
  // 这一页是自动打开的：去检查编号是往里走一层，那一页的返回键要回到这里的这个页签（主人 2026-12-25 定，见 setReviewOrigin）。
  // 下面压着的是改队形页（从那边点「播放队形」过来的）时，它和这一页一起收掉，向导页在它们下面。
  const openReview = () => {
    pauseAll();
    setMenuOpen(false);
    titleEdit.save();
    if (params.entry === "auto" || overEditor) setReviewOrigin(tab);
    if (overEditor) router.dismissTo("/editor"); else leave();
  };
  /** 检查编号：打开舞台此刻的那个队形。拆开播放、视频放不了时舞台走的是自己的时间，要告诉那一页。 */
  const checkNumbersHere = () => {
    if (!linked) editorDispatch({ type: "SET_CURRENT_TIME", payload: time });
    setReviewAtPlayhead();
    openReview();
  };
  /** 去检查待确认的队形：检查编号页跟着视频时间走，先把时间放到第一个待确认的队形上，过去就停在它那里（设计稿 2.2）。 */
  const openPendingReview = () => {
    // 只差过渡的卡也算：检查编号页会停在第一张待确认的卡上，这里把时间放到同一张。
    const pending = sourceTimeline.find((block) => block.needsReview || pendingMoves.has(block.formationId));
    if (pending) editorDispatch({ type: "SET_CURRENT_TIME", payload: pending.time });
    setReviewAtPlayhead();
    openReview();
  };
  /**
   * 左上角返回。这一页是自动打开的（作品库打开已有队形的作品、第一次识别完）时直接回作品库，不停在检查编号页
   *（主人 2026-12-05 定）；存盘和收尾由下面的向导页做。从检查编号页点进来的，照旧回检查编号页。
   */
  const goBack = () => {
    shareSession.current += 1;
    pauseAll();
    titleEdit.saveThen(() => {
      if (params.entry === "auto" && leaveWizardToLibrary()) return;
      leave();
    });
  };
  const bringBack = () => { setMenuOpen(false); pauseAll(); bringBackReplacedWork(choreo, choreoDispatch); };
  const reRecognize = () => { setPendingWizardAction("prepare-video"); openReview(); };
  /** 改队形：进编辑器，打开台上的这个队形（换位途中是走到的那个）；返回时回到这一页、这一刻。 */
  const editHere = describeEditHere(moment);
  const openEditor = () => {
    const target = here?.formationId;
    if (!target) return;
    pauseAll();
    setMenuOpen(false);
    titleEdit.save();
    // 改队形页就在下面：退回去换到这个队形，不再叠一页（两个改队形页会抢着改「选中的队形」）。
    if (overEditor) { setPendingEditTarget(target); leave(); return; }
    beforeEdit.current = { formationId: target, time: linked ? time : editor.currentTime, shown: time, order: timeline.map((block) => block.formationId) };
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: target });
    router.push({ pathname: "/formation/[formationId]", params: { formationId: target } });
  };
  // 名字还在输入框里就点了分享：先存下，等一拍，分享出去的才是新名字。
  const exportRef = useRef(projectActions.exportProject);
  exportRef.current = projectActions.exportProject;
  const shareCopy = () => {
    setMenuOpen(false);
    pauseAll();
    const session = shareSession.current;
    const { projectId, sourceRevision } = choreo;
    const stillOnPage = () => session === shareSession.current && projectId === latestChoreo.current.projectId &&
      sourceRevision === latestChoreo.current.sourceRevision;
    titleEdit.saveThen(() => {
      if (stillOnPage()) void exportRef.current(stillOnPage);
    });
  };
  /**
   * 改作品名：在这一页弹底部卡片，存下以后还在这一页、这一刻。以前会跳到一览去改，改完也不回来（盲审第九轮 4.50）。
   * 正在播就先停：打字时音乐还在响，键盘又挡着舞台。
   */
  const openRename = () => { setMenuOpen(false); pauseAll(); titleEdit.save(); setNameDraft(titleEdit.draft?.trim() || displayProjectTitle(choreo.choreography.title)); };
  const cancelRename = () => setNameDraft(null);
  const saveRename = () => {
    const name = nameDraft?.trim();
    if (!name) return;
    // 没改过就不存：默认名在英文界面里显示成英文，存下去就成了用户起的名字。
    if (name !== displayProjectTitle(choreo.choreography.title)) choreoDispatch({ type: "RENAME_PROJECT", payload: name });
    setNameDraft(null);
  };
  /** 看说明：说的是这一页的图，换页就收起；底部卡片盖着舞台，正在播就先停。 */
  const openHelp = () => { setMenuOpen(false); pauseAll(); setShowHelp(true); };
  const manualProject = isManualProject(choreo);
  const menuActions: Array<{ key: string; label: string; icon: "edit-3" | "user-check" | "refresh-cw" | "rotate-ccw" | "film" | "type" | "upload"; run: () => void }> = [
    ...(canEdit ? [{ key: "edit", label: moment.phase === "move" || moment.opening || moment.ending ? editHere.text : tx("改队形"), icon: "edit-3" as const, run: openEditor }] : []),
    // 手工作品的编号是自己摆的，没有可检查的：以前这一项点了只是回到作品页（盲审第五轮 2.7）。
    ...(manualProject ? [] : [{ key: "review", label: tx("检查编号"), icon: "user-check" as const, run: checkNumbersHere }]),
    ...(hasVideoSource ? [{ key: "again", label: !choreo.unfinishedNaming ? tx("重新识别") : choreo.unfinishedNaming.finished ? tx("接着识别") : tx("接着点名"), icon: "refresh-cw" as const, run: reRecognize }] : []),
    // 「换成新的」以后的弹窗说点右上角「···」能换回来：和检查编号页同一项。下面压着改队形页时不出：它正开着现在这一份里的一个队形，换掉就没了。
    ...(choreo.replacedWork?.formations.length && !overEditor ? [{ key: "bring-back", label: tx("换回之前的 {0} 个队形", choreo.replacedWork.formations.length), icon: "rotate-ccw" as const, run: bringBack }] : []),
    // 手工作品要导入视频来识别，以前只有作品页上有入口；首页直接进编辑页、返回回作品库以后（2026-12-25），
    // 再打开作品先到的是这一页，那个作品页平常走不到了，入口放到这里。走的路和「重新识别」一样：到视频页。
    ...(manualProject ? [{ key: "import", label: tx("导入视频"), icon: "film" as const, run: reRecognize }] : []),
    // 改名和分享以前只有检查编号页上有，手工作品要先点「导入视频」才看得到（盲审第七轮 2.16 / 4.4）。
    { key: "rename", label: tx("改作品名"), icon: "type" as const, run: openRename },
    { key: "share", label: tx("分享项目副本（.dance）"), icon: "upload" as const, run: shareCopy },
  ];

  const windowSize = `${layout.width}x${layout.height}`;
  useEffect(() => { if (tab === "overview") overviewWindow.current = windowSize; }, [tab, windowSize]);
  const selectTab = (next: SyncTab) => {
    // 一览里没有视频画面：切过去时先停下，免得视频在看不见的地方继续走。
    if (next !== tab) { pauseAll(); titleEdit.save(); setShowHelp(false); setJustRecognised(false); }
    if (next === "overview" && tab !== "overview") {
      if (overviewWindow.current !== windowSize) overviewScroll.current = 0;
      setOverviewReturning(overviewScroll.current > 0);
    }
    setTab(next);
  };

  const toggleVideoPlay = () => {
    pendingStart.current = null;
    // 到头了再点播放是从头来。联动时的「头」是最后一个队形的结束（视频放完后接着只走队形，不在视频结尾就从头重播）；
    // 拆开时视频只播它自己，到它的结尾算到头。
    const end = !linked && videoDuration && videoDuration > 0 ? videoDuration : duration;
    if (!editor.isPlaying && end > 0 && editor.currentTime >= end - 0.2) seekVideo(0);
    editorDispatch({ type: "SET_PLAYING", payload: !editor.isPlaying });
  };

  const toggleStagePlay = () => {
    pendingStart.current = null;
    if (!(duration > 0)) return;
    if (!stagePlaying && stageTime >= duration) setStageTime(0);
    setStagePlaying((value) => !value);
  };

  const cycleSpeed = () => {
    editorDispatch({ type: "SET_PLAYBACK_SPEED", payload: nextPlaybackSpeed(speed) });
  };

  const playing = linked ? editor.isPlaying : stagePlaying;
  // 没有视频时页签就叫「播放队形」，按钮只写「播放」：两个一样的名字，会去点上面那个，点了没反应。
  // 有视频、拆开播时照旧写「播放队形」，和旁边的「播放视频」分开。
  const mainLabel = linked ? (playing ? tx("暂停") : tx("一起播放"))
    : hasVideoSource ? (playing ? tx("暂停队形") : tx("播放队形")) : (playing ? tx("暂停") : tx("播放"));
  // 项目带视频但现在放不了（失效，或导入 .dance 后还没关联）：原地选视频，选好留在这一页（设计稿 M-08）。
  const needsRelink = Boolean(choreo.videoMetadata || choreo.videoInfo) && !videoPlayable;
  const relinkVideo = async () => {
    const request = ++relinkRequest.current;
    const { projectId, sourceRevision } = choreo;
    pauseAll();
    const result = await pickVideo();
    // 拷贝期间可能离开本页、重选或换了作品。过期的结果不能改眼前的视频，也不再弹出失败提示。
    const isCurrent = () => request === relinkRequest.current && projectId === latestChoreo.current.projectId &&
      sourceRevision === latestChoreo.current.sourceRevision;
    if (!isCurrent()) return;
    if (result.status === "success") {
      if (!(await confirmVideoRelink(latestChoreo.current, result.videoInfo)) || !isCurrent()) return;
      pendingRelink.current = { request, projectId, sourceRevision, videoInfo: result.videoInfo };
      choreoDispatch({ type: "RELINK_VIDEO", payload: result.videoInfo, origin: { projectId, sourceRevision } });
    } else if (result.status !== "cancel") await showPickFailure(result);
  };
  const relinkButton = needsRelink ? (
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("重新选视频")} disabled={isPickingVideo}
      style={styles.relinkButton} onPress={() => void relinkVideo()}>
      <Feather name="link" size={14} color={STUDIO_COLORS.accent} />
      <Text style={styles.relinkText}>{isPickingVideo ? tx("正在准备视频…") : tx("重新选视频")}</Text>
    </PressableScale>
  ) : null;
  const linkText = !videoPlayable ? tx("视频现在放不了：只播放队形")
    // 视频上的人和图上的圆点对不上时，在这里说清楚为什么（盲审第九轮 1.15、3.13）。用户多半是把认歪的人摆正，所以只说照谁的画，不说哪边对。
    : linked ? (drawnAsEdited ? tx("已联动：这一段你改过，照你改的画") : tx("已联动：视频和队形一起走"))
      : tx("已拆开：各播各的。联动后队形回到视频的 {0}", formatTime(editor.currentTime));
  // 作品里没有视频：这一页就是看队形自己走，页签、提示和卡片都这么叫。以前一律叫「跟视频看」，手工作品点进来找不到视频
  //（盲审第十轮 2.18、3.21）。
  const syncTabName = hasVideoSource ? tx("跟视频看") : tx("播放队形");
  // 几列按没滚动时露着的那一块算：放得下就一屏看全。说明有几行按看全部时的算，点一个编号只看一个人，卡片不跟着变大变小。
  const gridWidth = overviewBox && gridTop !== null ? overviewBox.width - 2 * STUDIO_SPACE.md : 0;
  const columns = overviewColumns(timeline.length, gridWidth, overviewBox && gridTop !== null ? overviewBox.height - gridTop - 2 * STUDIO_SPACE.xs : 0,
    Math.max(1, ...changeNotes.map(({ lines }) => lines.length)));
  const cardWidth = gridWidth > 0 ? Math.floor((gridWidth - OVERVIEW_CARD_GAP * (columns - 1)) / columns) : 0;
  // 没有视频时只有队形一栏，用不着并排。
  const sideBySide = layout.sideBySide && hasVideoSource;
  // 上下排时，视频那一半最高只到画面自己的高度，多出来的给队形图。以前两半死板对半分：横拍的视频上下各留一条黑边，
  // 手机上白占一百多点，舞台只有 285 见方（2026-12-23 走查）。竖拍的视频算出来超过一半，仍然对半。
  // 宽度用窗口宽减两边的留白，第一帧就是对的，不等量完再跳一下。只限高度，不动节点，视频不重建。
  const windowWidth = layout.width;
  const videoWidth = choreo.videoInfo?.width ?? 0;
  const videoHeight = choreo.videoInfo?.height ?? 0;
  const videoAspect = videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : 16 / 9;
  const videoHalfCap = sideBySide || !hasVideoSource || !(windowWidth > 0) ? undefined
    // +2 是视频框上下两条边线；拆开时下面多一行视频自己的时间条。
    : Math.ceil((windowWidth - 2 * STUDIO_SPACE.md) / videoAspect) + 2 + (linked ? 0 : STUDIO_TOUCH.min + STUDIO_SPACE.xxs);

  const videoHalf = hasVideoSource ? (
    <View testID="sync-video-half" style={[styles.half, videoHalfCap !== undefined && { maxHeight: videoHalfCap }]}>
      <View style={styles.videoBody} onLayout={(event) => setVideoBodyHeight(event.nativeEvent.layout.height)}>
        {/* 队形排到了视频之后：联动时视频放完接着只走队形到最后一个队形；拆开时视频只播它自己。 */}
        <VideoPanel fillHeight={videoBodyHeight} hideControls mirrored={mirrored} timelineEnd={duration} playsTail={linked}
          onPlayerReadyChange={params.play === "1" ? setPlayerReady : undefined} reviewLabels={videoLabels} reviewFrames={videoFrames} />
      </View>
      {!linked ? (
        <View style={styles.sideRow}>
          <Text style={styles.sideTag}>{tx("视频")}</Text>
          {videoPlayable ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={editor.isPlaying ? tx("暂停视频") : tx("播放视频")}
              pressedScale={0.92} style={styles.sideButton} onPress={toggleVideoPlay}>
              <Feather name={editor.isPlaying ? "pause" : "play"} size={18} color={STUDIO_COLORS.text} />
            </PressableScale>
          ) : null}
          <View style={styles.sideTrack}>
            {/* 拆开时视频只播它自己：这一条到视频结尾为止，不写最后一个队形的结束。 */}
            <FormationTrack label={tx("视频时间条")} timeline={timeline} duration={videoDuration && videoDuration > 0 ? videoDuration : duration}
              time={videoDuration && videoDuration > 0 ? Math.min(editor.currentTime, videoDuration) : editor.currentTime}
              onSeek={videoPlayable ? seekVideo : undefined} trajectories={trajectories} pendingMoves={pendingMoves} />
          </View>
        </View>
      ) : null}
    </View>
  ) : !relinkButton ? null : (
    // 原来有视频、现在找不到了：说一声，给一个重新选的地方。手工摆的作品本来就没有视频，不挂这一条：没有要做的事，还一直占着一行
    //（盲审第十轮 2.18、3.21）。
    <View testID="sync-relink" style={styles.noVideo}>
      <Feather name="video-off" size={14} color={STUDIO_COLORS.muted} />
      <Text style={styles.noVideoText}>{tx("没有可播放的视频，这一页只播放队形。")}</Text>
      {relinkButton}
    </View>
  );
  const linkBar = videoPlayable ? (
    <PressableScale accessibilityRole="switch" accessibilityState={{ checked: linked }} pressedScale={0.985}
      accessibilityHint={drawnAsEdited ? linkText : undefined}
      accessibilityLabel={linked ? tx("已联动，点一下拆开") : tx("已拆开，点一下联动，队形会回到视频的 {0}", formatTime(editor.currentTime))}
      style={[styles.linkBar, linked && styles.linkBarOn]} onPress={toggleLink}>
      <Feather name={linked ? "link-2" : "scissors"} size={16} color={linked ? STUDIO_COLORS.text : STUDIO_COLORS.warning} />
      <Text numberOfLines={2} style={styles.linkText}>{linkText}</Text>
      <Text style={styles.linkAction}>{linked ? tx("拆开") : tx("联动")}</Text>
    </PressableScale>
  ) : hasVideoSource ? (
    <View style={styles.linkBar}>
      <Feather name="alert-triangle" size={16} color={STUDIO_COLORS.warning} />
      <Text numberOfLines={2} style={styles.linkText}>{linkText}</Text>
      {relinkButton}
    </View>
  ) : null;
  // 「直线走位」和「完整路线」互斥：打开一个就关掉另一个，两个开关都一直显示（设计稿 21 审稿：不把另一个藏起来）。
  const setStraight = (on: boolean) => { setStraightPaths(on); if (on) setFullPaths(false); };
  const setFull = (on: boolean) => { setFullPaths(on); if (on) setStraightPaths(false); };
  // 顶栏 / 菜单里的"怎么看"开关（设计稿第四节）。一览页签不出「直线走位」「完整路线」；没有的东西不出开关。
  const viewToggles: Array<{ key: string; label: string; on: boolean; set: (on: boolean) => void; icon: "columns" | "layers" | "minus" | "activity"; a11yOn: string; a11yOff: string }> = [
    { key: "mirror", label: tx("镜像"), on: mirrored, set: setMirrored, icon: "columns",
      a11yOn: hasVideoSource ? tx("镜像已打开：视频和队形左右翻转，点一下恢复") : tx("镜像已打开：队形左右翻转，点一下恢复"),
      a11yOff: hasVideoSource ? tx("镜像已关闭：点一下把视频和队形一起左右翻转") : tx("镜像已关闭：点一下把队形左右翻转") },
    ...(hasRaw ? [{ key: "raw", label: tx("原始站位"), on: showRaw, set: setRawView, icon: "layers" as const,
      a11yOn: tx("原始站位已打开：正在显示识别到的原始站位，点一下切回标准队形"),
      a11yOff: tx("原始站位已关闭：正在显示标准队形，点一下看识别到的原始站位") }] : []),
    ...(hasFrames && tab === "sync" ? [{ key: "straight", label: tx("直线走位"), on: straightPaths, set: setStraight, icon: "minus" as const,
      a11yOn: tx("直线走位已打开：正在用直线显示走位，点一下切回实际走位"),
      a11yOff: tx("直线走位已关闭：正在显示视频里的实际走位，点一下换成直线") },
    { key: "full", label: tx("完整路线"), on: fullPathsOn, set: setFull, icon: "activity" as const,
      a11yOn: tx("完整路线已打开，点一下只看当前站位和选中舞者的路线"),
      a11yOff: tx("完整路线已关闭，点一下显示所有人的路线和目标位置") }] : []),
  ];
  // 「原始站位」开着、画的却是你改过的那一份：写明，免得以为视频里就这么站（盲审第十轮 1.2）。
  const rawBadge = tab === "overview" ? (placedByHand.size > 0 ? tx("原始站位（改过的队形照你摆的画）") : tx("原始站位"))
    : !moment.opening && handPlacedAt(moment, placedByHand) ? tx("你摆的站位") : tx("原始站位");
  // 没有线可以多画时说一声为什么，不然像是没点上（盲审第十轮 3.11）。只看一个人时，脚下那块牌子已经说了「最后一个队形」「后面都不动了」，
  // 这里再写长的，小手机上会折行、盖住后排的人（第十轮复查 2.3、5.2）。
  const fullBadge = focusId !== null || moment.opening || moment.phase === "move" || (fullRoutes && !fullRoutes.still) ? tx("完整路线")
    : fullRoutes ? tx("完整路线：下一个队形没人动") : tx("完整路线：后面没有队形了");
  // 舞台角上标出开着的开关；「直线走位」「完整路线」只管同步页签，一览里不标。
  const badges: Array<{ key: string; label: string }> = [
    ...(moment.observed?.missing ? [{ key: "missing", label: tx("{0} 人暂时看不清", moment.observed.missing) }] : []),
    ...(mirrored ? [{ key: "mirror", label: tx("镜像") }] : []),
    ...(showRaw ? [{ key: "raw", label: rawBadge }] : []),
    ...(hasFrames && straightPaths && tab === "sync" ? [{ key: "straight", label: tx("直线走位") }] : []),
    ...(fullPathsShown ? [{ key: "full", label: fullBadge }] : []),
  ];
  const ringOnStage = moment.dancers.some((dancer) => dancer.depthUncertain);
  const ringText = badges.length > 1 && focusId !== null && !layout.regular ? tx("没把握")
    : badges.length > 0 || focusId !== null ? tx("虚线圈＝没把握") : tx("橙色虚线圈＝位置没把握");
  const stageHalf = (
    <View style={styles.half}>
      <View style={styles.captionRow}>
        <Text accessibilityLiveRegion="polite" numberOfLines={2}
          style={[styles.caption, styles.captionFlex, !["hold", "move", "pre", "arrived"].includes(moment.phase) && styles.captionQuiet]}>
          {/* 名字长到换行时，「0:06–0:12」整个挪到下一行，不从横线那里断开。 */}
          {describeMoment(moment).replace(/(\d)–(?=\d)/g, "$1\u2060–\u2060")}
        </Text>
        {/* 还没到第一个队形（开场前）时改的是第 1 个。 */}
        {canEdit ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={editHere.label} hitSlop={6}
            style={styles.editHere} onPress={openEditor}>
            <Feather name="edit-3" size={13} color={STUDIO_COLORS.accent} />
            <Text numberOfLines={1} style={styles.editHereText}>{editHere.text}</Text>
          </PressableScale>
        ) : null}
      </View>
      {/* 舞台按父容器大小取边长（stageFit 是 flex: 1）：外面这层必须撑满，否则高度为 0、舞台整个不画（2026-11-28 起的 bug，主人 2026-12-01 在 iPad 上发现）。 */}
      <View testID="sync-stage-wrap" style={styles.stageWrap}>
        <FormationMotionStage moment={stage.moment} time={time} focusId={focusId} focusUncertain={!!moment.opening || !!moment.ending || !!moment.observed || (here ? cardNotes[here.index - 1]?.uncertain : false)} onFocus={setFocusId} allDancers={allDancers} nextStep={stage.nextStep} routes={stage.routes}
          positionsOnly={realPaths && !fullPathsOn}>
          {/* 开关收进 … 菜单以后容易忘：开着的在舞台角上并排标一下；放不下就换行，不伸到右上角「只看 X ×」那里（FormationMotionStage 把两边排在同一行里分地方）。 */}
          {badges.length > 0 || ringOnStage ? (
            <View testID="sync-badge-row" pointerEvents="none" style={styles.badgeRow}>
              {badges.map((badge) => <View key={badge.key} style={styles.mirrorBadge}><Text style={styles.mirrorBadgeText}>{badge.label}</Text></View>)}
              {/* 舞台上现在有人带橙色虚线圈：就在这儿说是什么。以前只有检查页和「…→说明」里写了（盲审第四轮 3.4）。
                  旁边还有别的牌子（右上角的「只看 X ×」也算）时写短的：小手机的舞台上长的那句会挤到第二行，正好盖住站在左后角的人。
                  手机上只看一个名字长的人、又开着两个开关时，左边只剩九十来点，短的那句也要折成两行，盖住的正好是他（第十轮复查 5.2）：
                  前面画着一模一样的橙色虚线圈，只写「没把握」，读屏照旧念全。 */}
              {ringOnStage ? (
                <View testID="sync-ring-note" style={styles.ringNote}>
                  <View style={styles.ringNoteSwatch} />
                  <Text numberOfLines={2} accessibilityLabel={tx("橙色虚线圈＝位置没把握")} style={styles.ringNoteText}>{ringText}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </FormationMotionStage>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <ProjectChangeDialog actions={projectActions} />
      <View style={styles.header}>
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("返回")} pressedScale={0.92} style={styles.headerIcon}
          onPress={goBack}>
          <Feather name="chevron-left" size={22} color={STUDIO_COLORS.accent} />
        </PressableScale>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {([["sync", syncTabName], ["overview", tx("一览")]] as const).map(([key, label]) => (
            <PressableScale key={key} accessibilityRole="tab" accessibilityLabel={label}
              accessibilityState={{ selected: tab === key }} onPress={() => selectTab(key)}
              style={[styles.tab, tab === key && styles.tabSelected]}>
              <Text style={[styles.tabText, tab === key && styles.tabTextSelected]}>{label}</Text>
            </PressableScale>
          ))}
        </View>
        {narrowHeader ? null : <>
        {viewToggles.map((toggle) => (
          // 关着时字也是亮的，只差底色：灰字看着像不能用（盲审第十轮 1.23）。
          <PressableScale key={toggle.key} accessibilityRole="switch" accessibilityState={{ checked: toggle.on }}
            accessibilityLabel={toggle.on ? toggle.a11yOn : toggle.a11yOff}
            style={[styles.mirrorToggle, toggle.on && styles.mirrorToggleOn]} onPress={() => toggle.set(!toggle.on)}>
            <Feather name={toggle.icon} size={14} color={STUDIO_COLORS.text} />
            <Text style={styles.mirrorText}>{toggle.label}</Text>
          </PressableScale>
        ))}
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("看说明")} pressedScale={0.92} style={styles.headerIcon} onPress={openHelp}>
          <Feather name="help-circle" size={20} color={STUDIO_COLORS.muted} />
        </PressableScale>
        </>}
        {/* 「更多」宽屏窄屏都有：改队形、检查编号、重新识别；窄屏上开关和说明也收在里面。 */}
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("更多")} accessibilityState={{ expanded: menuOpen }}
          pressedScale={0.92} style={styles.headerIcon} onPress={() => setMenuOpen((open) => !open)}>
          <Feather name="more-horizontal" size={20} color={STUDIO_COLORS.muted} />
        </PressableScale>
      </View>
      {/* 安全区内顶栏下方的实际余量。横屏或大字时菜单自己滚，顶栏和播放区都不动。 */}
      <View style={styles.scoreBody}>
        {menuOpen ? (
          <ScrollView testID="score-menu" style={styles.headerMenu} contentContainerStyle={styles.menuContent}
            keyboardShouldPersistTaps="handled" bounces={false}>
          {menuActions.map((item) => (
            <PressableScale key={item.key} accessibilityRole="button" accessibilityLabel={item.label} pressedScale={1} style={styles.menuRow} onPress={item.run}>
              <Feather name={item.icon} size={16} color={STUDIO_COLORS.text} />
              <Text style={styles.menuRowText}>{item.label}</Text>
            </PressableScale>
          ))}
          {/* 竖排列表：每项一行，图标 + 文字 + 开关。整行都一样亮，开没开只看右边的开关：以前关着的整行是灰的，看着像不能用（盲审第十轮 1.23）。 */}
          {(narrowHeader ? viewToggles : []).map((toggle) => (
            <PressableScale key={toggle.key} accessibilityRole="switch" accessibilityState={{ checked: toggle.on }}
              accessibilityLabel={toggle.on ? toggle.a11yOn : toggle.a11yOff}
              pressedScale={1} style={styles.menuRow} onPress={() => { toggle.set(!toggle.on); setMenuOpen(false); }}>
              <Feather name={toggle.icon} size={16} color={STUDIO_COLORS.text} />
              <Text style={styles.menuRowText}>{toggle.label}</Text>
              <View testID={`menu-switch-${toggle.key}`} style={[styles.menuSwitch, toggle.on && styles.menuSwitchOn]}><View style={styles.menuSwitchKnob} /></View>
            </PressableScale>
          ))}
          {narrowHeader ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("看说明")} pressedScale={1} style={styles.menuRow} onPress={openHelp}>
            <Feather name="help-circle" size={16} color={STUDIO_COLORS.text} />
            <Text style={styles.menuRowText}>{tx("看说明")}</Text>
          </PressableScale>
          ) : null}
          </ScrollView>
        ) : null}
      {/* … 菜单浮在页面上，不把视频和舞台往下顶；点菜单外收起（审查 C-13）。 */}
      {menuOpen ? <Pressable accessibilityRole="button" accessibilityLabel={tx("关闭菜单")} style={styles.menuBackdrop} onPress={() => setMenuOpen(false)} /> : null}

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
                <FormationTrack label={tx("队形时间条")} timeline={timeline} duration={duration} time={time} onSeek={seek} onStep={step}
                  trajectories={trajectories} pendingMoves={pendingMoves} shapeHints={shapeHints} onSelectShapeHint={selectShapeHint} />
              </View>
            </View>
            <View style={styles.transport}>
              {/* 这一排按下去都要有反应：正看着舞台或视频点，没有反应会再点一次，一下子跳过去两个队形（盲审第十轮 2.17）。 */}
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("上一个队形")} pressedScale={0.92} style={styles.transportButton} onPress={() => step(-1)}>
                <Feather name="skip-back" size={18} color={STUDIO_COLORS.text} />
              </PressableScale>
              <PressableScale accessibilityRole="button" accessibilityLabel={mainLabel}
                accessibilityState={{ disabled: !linked && !(duration > 0) }} style={styles.transportMain}
                onPress={linked ? toggleVideoPlay : toggleStagePlay}>
                <Feather name={playing ? "pause" : "play"} size={20} color={STUDIO_COLORS.text} />
                <Text style={styles.transportText}>{mainLabel}</Text>
              </PressableScale>
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("下一个队形")} pressedScale={0.92} style={styles.transportButton} onPress={() => step(1)}>
                <Feather name="skip-forward" size={18} color={STUDIO_COLORS.text} />
              </PressableScale>
              <PressableScale accessibilityRole="button" accessibilityLabel={playbackSpeedLabel(speed)} pressedScale={0.92} style={styles.transportButton} onPress={cycleSpeed}>
                <Text style={styles.speedText}>{playbackSpeedText(speed)}</Text>
              </PressableScale>
            </View>
          </View>
        </View>
      ) : !overviewLoaded ? <View style={styles.overview} /> : (
        // 一整页一起往上滚，只有编号和时间条停在顶上。以前标题、提示、图例都不动，小手机上占掉半屏，
        // 下面一次看不到两排卡片（盲审第十轮 1.17）。
        // 还没量到这一页多大、卡片从哪儿排起时先不显示：列数要按它算，量到以后再出来就不会重排。
        // 名字还在输入框里时点别的按钮要一下就管用，不是先收键盘。
        <ScrollView ref={overviewPage} testID="score-overview" style={[styles.overview, (cardWidth === 0 || overviewReturning) && styles.overviewUnmeasured]} contentContainerStyle={styles.overviewContent}
          stickyHeaderIndices={[1]} scrollEnabled={!scrubbing} keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16} onScroll={(event) => { if (!overviewReturning) overviewScroll.current = event.nativeEvent.contentOffset.y; }}
          onContentSizeChange={(_width, height) => {
            // 内容有多高知道了才放得回去；只放这一次，以后内容再变高变矮都不动它。放不到那么深就到底（iPhone 上不会自己收住）。
            if (!overviewReturning) return;
            setOverviewReturning(false);
            overviewPage.current?.scrollTo({ y: Math.max(0, Math.min(overviewScroll.current, height - (overviewBox?.height ?? 0))), animated: false });
          }}
          onLayout={(event) => setOverviewBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
          <View style={styles.overviewRows}>
            <View>
              <View style={styles.titleRow}><ProjectTitle edit={titleEdit} fontSize={16} /></View>
              <View style={styles.summaryRow}>
                {sayRecognised ? <Feather name="check-circle" size={13} color={STUDIO_COLORS.success} /> : null}
                <Text testID="score-summary" accessibilityLiveRegion="polite" style={[styles.note, followed && styles.followedNote, sayRecognised && styles.recognisedNote]}>{summary}</Text>
              </View>
            </View>
            {preview ? (
              <View testID="score-preview-notice" style={styles.notice}>
                <Text style={styles.noticeText}>{tx("这是新识别的结果，还没换上，这里只能看。到「检查编号」比一比再换。")}</Text>
                <View style={styles.noticeActions}>
                  <PressableScale accessibilityRole="button" accessibilityLabel={tx("去检查")} hitSlop={6} style={styles.noticeButton} onPress={openPendingReview}>
                    <Text style={styles.noticeButtonText}>{tx("去检查")}</Text>
                  </PressableScale>
                </View>
              </View>
            ) : tierNotice ? (
              <View accessibilityRole="alert" testID="score-tier-notice" style={styles.notice}>
                <Text style={styles.noticeText}>
                  {tierNotice.reason ? tx("这段视频可能认不太准：{0}。到「检查编号」对着视频看一遍。", describePrecheckReason(tierNotice.reason)) : tx("这段视频可能认不太准。到「检查编号」对着视频看一遍。")}
                </Text>
                {/* 首页写着「5 个队形待确认」，点进来这里也要有这个数（盲审第十轮 4.4）。 */}
                {reviewLine ? <Text style={styles.reviewLineText}>{reviewLine}</Text> : null}
                <View style={styles.noticeActions}>
                  <PressableScale accessibilityRole="button" accessibilityLabel={tx("去检查")} hitSlop={6} style={styles.noticeButton} onPress={openPendingReview}>
                    <Text style={styles.noticeButtonText}>{tx("去检查")}</Text>
                  </PressableScale>
                  <PressableScale accessibilityRole="button" accessibilityLabel={tx("知道了")} hitSlop={6} style={styles.noticeButton}
                    onPress={() => setTierSeen(true)}>
                    <Text style={styles.noticeQuietText}>{tx("知道了")}</Text>
                  </PressableScale>
                </View>
              </View>
            ) : reviewLine ? (
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("{0}，去检查", reviewLine)} hitSlop={{ top: 8, bottom: 4 }} style={styles.reviewLine} onPress={openPendingReview}>
                <Text style={styles.reviewLineText}>{reviewLine}</Text>
                <Text style={styles.noticeButtonText}>{tx("去检查")}</Text>
              </PressableScale>
            ) : null}
            {!hintSeen && timeline.length > 0 ? (
              <View testID="score-hint" style={styles.reviewLine}>
                <Text style={[styles.note, styles.hintText]}>{hasVideoSource ? tx("点卡片跟视频看；点编号只看一个人。") : tx("点卡片去播放队形；点编号只看一个人。")}</Text>
                <PressableScale accessibilityRole="button" accessibilityLabel={tx("知道了")} hitSlop={{ top: 4, bottom: 8, left: 8, right: 8 }} style={styles.noticeButton} onPress={() => setHintSeen(true)}>
                  <Text style={styles.noticeQuietText}>{tx("知道了")}</Text>
                </PressableScale>
              </View>
            ) : null}
          </View>
          {/* 真机上停在顶上的那一层会把这个 View 的 style 拿到外面一层去用：里面几行的间距要写在再里面一层。 */}
          <View testID="score-pinned" style={styles.overviewPinned}>
            <View style={styles.overviewRows}>
              {cast.length > 1 ? (
                // 只看一个人：小图里别人变淡，卡片下面那行换成他怎么走。再点一次或点「全部」恢复。
                <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.castScroll} contentContainerStyle={styles.castRow}
                  accessibilityRole="radiogroup" accessibilityLabel={tx("只看一个人")}>
                  <PressableScale accessibilityRole="radio" accessibilityLabel={tx("看全部")} accessibilityState={{ checked: focusId === null }}
                    style={[styles.castAll, focusId === null && styles.castAllOn]} onPress={() => setFocusId(null)}>
                    <Text style={styles.castAllText}>{tx("全部")}</Text>
                  </PressableScale>
                  {cast.map((dancer) => {
                    const { id, mark, below, called } = nameOf(dancer);
                    const chosen = focusId === dancer.id;
                    // 选中的才是实心，别的只描一圈他在图上的颜色。以前没选的也是实心，「全部」亮着时看着像七个都选中了（盲审第十轮 1.20）。
                    const colour = dancerDisplayColor(dancer);
                    return (
                      <PressableScale key={dancer.id} testID={`score-cast-${dancer.id}`} accessibilityRole="radio" hitSlop={4}
                        accessibilityLabel={called ? tx("只看 {0} 号 {1}", id, called) : tx("只看 {0} 号", id)} accessibilityState={{ checked: chosen }}
                        style={styles.castItem}
                        onPress={() => setFocusId(chosen ? null : dancer.id)}>
                        <View style={[styles.castDot, { borderColor: colour }, chosen && { backgroundColor: colour }, chosen && styles.castDotOn]}>
                          <Text style={[styles.castDotText, chosen && { color: dancerInkColor(colour) }]}>{mark}</Text>
                        </View>
                        {below ? <Text numberOfLines={1} style={[styles.castName, focusId !== null && !chosen && styles.castNameQuiet]}>{below}</Text> : null}
                      </PressableScale>
                    );
                  })}
                </ScrollView>
              ) : null}
              {badges.length > 0 ? <View style={styles.badgeInline}>{badges.filter((badge) => badge.key !== "straight" && badge.key !== "full").map((badge) => (
                <View key={badge.key} style={styles.mirrorBadge}><Text style={styles.mirrorBadgeText}>{badge.label}</Text></View>))}</View> : null}
              <FormationTrack label={tx("整支舞的时间条")} timeline={timeline} duration={duration} time={time} onSeek={seek} onStep={step} tall
                trajectories={trajectories} pendingMoves={pendingMoves} initialWidth={windowWidth - 2 * STUDIO_SPACE.md} onDragChange={setScrubbing}
                shapeHints={shapeHints} onSelectShapeHint={selectShapeHint} />
            </View>
          </View>
          {timeline.length === 0 ? null : <FormationLegend timeline={timeline} realPaths={realPaths} trajectories={trajectories} pendingMoves={pendingMoves} shapeHints={shapeHints} />}
          {timeline.length === 0 ? <Text style={styles.note}>{tx("还没有队形。先在上一页识别或自己摆。")}</Text> : null}
          <View testID="score-grid" style={styles.grid} onLayout={(event) => setGridTop(event.nativeEvent.layout.y)}>
            {pictures.map((block, index) => {
              const pendingMove = pendingMoves.has(block.formationId);
              const { lines, spoken } = cardNotes[index];
              const noteKey = [cardWidth, layout.width >= 700, pendingMove, ...changeNotes[index].lines].join("\n");
              return (
                <PressableScale key={block.formationId} accessibilityRole="button" pressedScale={0.985}
                  accessibilityLabel={(hasVideoSource
                    ? tx("{0}，{1}{2}，点一下跟视频看", spokenFormationName(block.name, block.index), formatTimeRange(block.start, block.end), block.needsReview ? tx("，待确认") : "")
                    : tx("{0}，{1}{2}，点一下去播放队形", spokenFormationName(block.name, block.index), formatTimeRange(block.start, block.end), block.needsReview ? tx("，待确认") : "")) +
                    (spoken ? tx("，") + spoken : "") + (pendingMove ? tx("，过渡待确认") : "")}
                  style={[styles.card, cardWidth > 0 ? { width: cardWidth } : styles.cardUnmeasured,
                    moment.block?.formationId === block.formationId && (moment.phase === "hold" || moment.phase === "arrived") && styles.cardCurrent]}
                  onPress={() => openBlock(block)}>
                  <MiniFormationStage dancers={block.dancers} previous={index > 0 ? pictures[index - 1].dancers : undefined} focusId={focusId} zoom={cardZoom(block.dancers, workZoom)} />
                  {/* 收尾 F5：名字单独截断，待确认的「?」放在旁边另一段字里，名字再长也看得见（「2-1-2（前后错开）」在手机竖屏 3 列时放不下）。 */}
                  <View style={styles.cardNameRow}>
                    <Text numberOfLines={1} style={[styles.cardName, styles.cardNameText, layout.width >= 700 && styles.cardTextWide, block.needsReview && styles.cardNameReview]}>
                      {numberedFormationName(block.name, block.index)}
                    </Text>
                    {block.needsReview ? (
                      <Text testID={`score-card-review-${block.index}`} style={[styles.cardName, styles.cardReviewMark, layout.width >= 700 && styles.cardTextWide, styles.cardNameReview]}>
                        {" ?"}
                      </Text>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={[styles.cardTime, layout.width >= 700 && styles.cardTextWide]}>
                    {/* 一个队形是一段时间，卡片上写起止；只有窄到放不下（手机上 5 列）才只写开始。以前按列数算，平板上卡片很宽也只写开始。 */}
                    {block.start !== block.end && cardWidth > 0 && cardWidth < OVERVIEW_RANGE_MIN_CARD_WIDTH
                      ? formatTime(block.start) : formatTimeRange(block.start, block.end)}
                  </Text>
                  {/* 一句一行，写不下就换行，不截断：以前全接在一行里，「谁上场、谁下场」正好在后半句，被切成「…」（盲审第十轮 2.25）。
                      只差走到这里的那段过渡没确认：这几句变黄、最后带「?」，和时间条上那段黄线是同一段（盲审第十轮 1.13、4.15）。 */}
                  {/* 看全部和只看一个人各是一块（key）：换回看全部、宽度或文字变了，都重新量一次。 */}
                  <View testID={`score-card-note-${block.index}`} key={focusId === null ? noteKey : "one"}
                    style={focusId === null ? undefined : { minHeight: noteHeights.current.get(noteKey) }}
                    onLayout={focusId === null ? (event) => { noteHeights.current.set(noteKey, event.nativeEvent.layout.height); } : undefined}>
                    {(lines.length === 0 && pendingMove ? [tx("过渡待确认")] : lines).map((line, at) => (
                      <Text key={at} style={[styles.cardNote, layout.width >= 700 && styles.cardTextWide, pendingMove && styles.cardNameReview]}>
                        {/* 「?」前面是不断开的空格：不单独掉到下一行。 */}
                        {pendingMove && at === lines.length - 1 ? `${foldAfterNumbers(line)}\u00a0?` : foldAfterNumbers(line)}
                      </Text>
                    ))}
                  </View>
                </PressableScale>
              );
            })}
          </View>
        </ScrollView>
      )}
      </View>

      <StageHelpSheet visible={showHelp} onClose={() => setShowHelp(false)} page={tab} timeline={timeline} mirrored={mirrored} tidied={hasRaw && !showRaw}
        realPaths={realPaths} fullPaths={fullPathsOn} trajectories={trajectories} focusId={focusId} pendingMoves={pendingMoves} />
      <BottomSheet visible={nameDraft !== null} title={tx("改作品名")} onCancel={cancelRename}>
        <TextInput accessibilityLabel={tx("作品名称")} style={sheetStyles.input} value={nameDraft ?? ""} onChangeText={setNameDraft} onSubmitEditing={saveRename}
          autoFocus selectTextOnFocus maxLength={40} returnKeyType="done" placeholder={tx("作品名称")} placeholderTextColor={STUDIO_COLORS.muted} />
        <SheetActions cancelText={tx("取消")} cancelLabel={tx("取消改名")} confirmText={tx("保存")} confirmLabel={tx("保存名称")}
          confirmDisabled={!nameDraft?.trim()} onCancel={cancelRename} onConfirm={saveRename} />
      </BottomSheet>
    </SafeAreaView>
  );
}

/**
 * 卡片窄，一句要折成两行时从说的是谁后面断开，不把「左右换位」拆成「左」一行、「右换位」一行。
 * 「…等 6 人上场」「JK 左右换位」也一样（盲审第十轮 4.3）。
 */
function foldAfterNumbers(line: string): string {
  return line.replace(/(号|人|[0-9A-Za-z] (?![号人]))([\u4e00-\u9fff]+)$/, (_, people: string, what: string) => people + [...what].join("\u2060"));
}

/** 点「改这个队形」离开时：改的是哪个；视频和台上各停在哪一刻（拆开播放时两边不同）；队形那时的先后。 */
interface LeftForEditor { formationId: string; time: number; shown: number; order: string[] }

/**
 * 走之前那个队形删掉了，改队形页里开着的是删完自动停到的那个（后一个；后面没有了是前一个），不是用户自己点的：返回也放回原来那一刻。
 * 以前删掉队形 5 回来跳到 9 秒以后，正好越过「队形 4 直接走到下一个」那一段（第十轮复查 2.4）。
 */
function openedByDeleting({ formationId, order }: LeftForEditor, timeline: TimelineBlock[], selected: string | null): boolean {
  const still = (id: string) => timeline.some((block) => block.formationId === id);
  if (still(formationId)) return false;
  const at = order.indexOf(formationId);
  const opened = order.slice(at + 1).find(still) ?? order.slice(0, at).reverse().find(still);
  return opened !== undefined && opened === selected;
}

/** 一览标题下面那行的开头：正在只看谁。 */
function followedText({ id, called }: { id: number; called: string | null }): string {
  return called ? tx("{0}（{1} 号）的走位", called, id) : tx("{0} 号的走位", id);
}

const styles = StyleSheet.create({
  scoreBody: { flex: 1, minHeight: 0 },
  menuBackdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 9 },
  headerMenu: {
    position: "absolute", top: 0, right: STUDIO_SPACE.md, zIndex: 12, minWidth: 200, maxWidth: "90%", maxHeight: "100%",
    flexDirection: "column", borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised,
  },
  menuContent: { padding: STUDIO_SPACE.xs, gap: 2 },
  menuRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  menuRowText: { flex: 1, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700" },
  // 只是画出来的开关，点的是整行。
  menuSwitch: { width: 36, height: 22, padding: 2, alignItems: "flex-start", borderRadius: 11, borderWidth: 1, borderColor: STUDIO_COLORS.muted, backgroundColor: STUDIO_COLORS.control },
  menuSwitchOn: { alignItems: "flex-end", borderColor: STUDIO_COLORS.accentFill, backgroundColor: STUDIO_COLORS.accentFill },
  menuSwitchKnob: { width: 16, height: 16, borderRadius: 8, backgroundColor: STUDIO_COLORS.text },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  // 和开关角标同一行，但不是开关：不用蓝底，用页面底色垫着。小手机上舞台只有两百来点宽，放不下就写成两行，不截掉「没把握」。
  ringNote: { flexShrink: 1, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: STUDIO_COLORS.background },
  ringNoteSwatch: { width: 10, height: 10, borderRadius: 5, borderWidth: 1, borderStyle: "dashed", borderColor: DEPTH_RING_COLOR },
  ringNoteText: { flexShrink: 1, color: DEPTH_RING_COLOR, fontSize: 12, fontWeight: "600" },
  badgeInline: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  captionRow: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  captionFlex: { flex: 1, minWidth: 0 },
  // 起过名字的队形写名字，长的截短，不把旁边那行字挤没。
  editHere: { maxWidth: "50%", minHeight: 32, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  editHereText: { flexShrink: 1, color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "700" },
  notice: { gap: 4, padding: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control, borderWidth: 1, borderColor: STUDIO_COLORS.warning },
  noticeText: { color: STUDIO_COLORS.text, fontSize: 13, lineHeight: 18 },
  noticeActions: { flexDirection: "row", gap: STUDIO_SPACE.md },
  noticeButton: { minHeight: 32, justifyContent: "center" },
  noticeButtonText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  noticeQuietText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  reviewLine: { minHeight: 32, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm },
  hintText: { flex: 1, minWidth: 0 },
  reviewLineText: { color: STUDIO_COLORS.warning, fontSize: 13, fontWeight: "700" },
  // 横向一排编号圆点：高度固定，不随下面的小图网格伸缩。
  castScroll: { flexGrow: 0, flexShrink: 0 },
  // 圆点上沿对齐：有人起了名字、有人没起时圆点仍在一条线上，名字在圆点下面（和舞台上一样）。
  castRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 },
  castItem: { alignItems: "center", gap: 2, minWidth: 32, maxWidth: 96 },
  castName: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: "700" },
  castNameQuiet: { color: STUDIO_COLORS.muted },
  castAll: { height: 32, justifyContent: "center", paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, borderColor: STUDIO_COLORS.outline },
  castAllOn: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  castAllText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  castDot: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2 },
  castDotOn: { borderColor: STUDIO_COLORS.text },
  castDotText: { color: "#FFFFFF", fontSize: 13, fontWeight: "800" },
  cardNote: { paddingHorizontal: 3, color: STUDIO_COLORS.accent, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: "700" },
  mirrorBadge: { flexShrink: 1, maxWidth: "100%", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: STUDIO_COLORS.accentSoft },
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
    marginLeft: STUDIO_SPACE.xxs,
    minHeight: STUDIO_TOUCH.min,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.outline,
  },
  mirrorToggleOn: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  mirrorText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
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
  overview: { flex: 1 },
  overviewContent: { paddingHorizontal: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.md },
  overviewRows: { gap: STUDIO_SPACE.xs },
  // 停在顶上时卡片从它下面过去，底色不能透。
  overviewPinned: { paddingVertical: STUDIO_SPACE.xs, backgroundColor: STUDIO_COLORS.background },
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
  followedNote: { color: STUDIO_COLORS.text, fontWeight: "700" },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  recognisedNote: { color: STUDIO_COLORS.success, fontWeight: "700" },
  titleRow: { flexDirection: "row" },
  overviewUnmeasured: { opacity: 0 },
  // 换位说明有长有短：一排里的卡片一样高，和最长的那张对齐（flexWrap 的一行默认就拉齐）。
  grid: { marginTop: STUDIO_SPACE.xs, flexDirection: "row", flexWrap: "wrap", gap: OVERVIEW_CARD_GAP },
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
  // 名字一行：名字可以缩、截断；「?」不缩（收尾 F5）。左右留白挪到这一行上。
  cardNameRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 3 },
  cardNameText: { flexShrink: 1, paddingHorizontal: 0 },
  cardReviewMark: { flexShrink: 0, paddingHorizontal: 0 },
  // 平板上看的距离远：卡片下面两行字放大（两行仍是 30 高，和卡片排版预留的一致）。
  cardTextWide: { fontSize: 12, lineHeight: 15 },
  cardTime: { paddingHorizontal: 3, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: "700" },
  pressed: { opacity: 0.76 },
});
