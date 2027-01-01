import { Feather } from "@expo/vector-icons";
import { takeEditorEntryEdit, takeEditorEntryNotice } from "./editorEntryNotice";
import { router, useFocusEffect, useLocalSearchParams, usePreventRemove } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance, type TextInputInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import FormationEditor from "../components/FormationEditor";
import FadeInView from "../components/motion/FadeInView";
import PressableScale from "../components/motion/PressableScale";
import VideoPanel from "../components/VideoPanel";
import ProjectTitle, { useProjectTitleEdit } from "../components/ui/ProjectTitle";
import { STUDIO_COLORS, STUDIO_TOUCH, STUDIO_TYPE } from "../constants/theme";
import { useMirrorView } from "../hooks/useMirrorView";
import { useProjectViewFlag } from "../hooks/useProjectViewFlag";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import ProjectChangeDialog from "../components/workflow/ProjectChangeDialog";
import { useScreenLayout } from "../hooks/useScreenLayout";
import { COMPACT_VIDEO_WIDTH, COMPACT_WORKSPACE_WIDTH, phoneEditorVideoHeights } from "../utils/screenLayout";
import { addedFormationEffect, planFormationRange, planManualExtension, planOrderSwap, timeGivenBack, withFormationAdded } from "../cv/planFormationRange";
import { hasWatchableVideo, planAddedFormation } from "../utils/addFormation";
import { measuredFormationForAddition } from "../cv/runCorrections";
import { clockLabel, formatTimeRange, roundToHundredths as round2, snapToTenth } from "../utils/formatTime";
import { buildFormationTimeline, formationRangeProblem, timelineDuration } from "../cv/formationTimeline";
import { handPlacedFormations, rawDiffers } from "../cv/viewOptions";
import { confirmationStep, formationChangePart, formationHistoryStep, onlyConfirmedSince, takeFormationEditSnapshot } from "../state/formationEditHistory";
import { leaveWizardToLibrary, setPendingPlayFrom, takePendingEditTarget } from "../state/pendingFormationOpen";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import type { Formation } from "../types/formation";
import { tx } from "../i18n/tx";
import { displayFormationName, displayFormationNameIn, formationShortName, numberedFormationName } from "../text/displayNames";
import { addedFormationText, timeEffectText } from "../text/formationTimeText";

interface Notice {
  id: number;
  text: string;
  /** 这条提示对应的那一步编辑完成后的历史深度；还停在这里时才给“撤销”。 */
  undoDepth?: number;
  /**
   * 不是刚做成了什么：没做成（盲审第八轮 3.22 / 4.25）、和原来一样没变（第十轮 2.5「时间还是 …」）、做成了但有要留神的、
   * 从别的页带进来的说明。绿勾只给真的做成了的，这些用中性的 info。
   */
  info?: boolean;
}

/**
 * 提示留多久。长的（加在哪、站位从哪来、谁的时间跟着改到几秒）留 10 秒，和「添加」没加成的那几句一样：
 * 以前不带「撤销」的一律 4 秒，六十多个字没看完就没了，别处也不再说（盲审第九轮合并后复查）。英文字母窄，两个算一个字。
 */
function noticeMilliseconds({ text, undoDepth }: Notice): number {
  const length = [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 0x2000 ? 0.5 : 1), 0);
  return length > 30 ? 10_000 : undoDepth === undefined ? 4000 : 8000;
}

/**
 * 一次编辑会话里要跨队形切换保留的界面状态。
 * 放在模块级：这一页被重新挂载（比如从别处再进来）时还找得到；从别处重新进入时重置。
 * 切换队形是原地换（router.setParams），页面和视频都不重建。
 */
const editSession = {
  projectId: null as string | null,
  /** 进入本页时的撤销历史深度；本页的撤销不越过它。 */
  historyFloor: 0,
  /** 进入本页时「重做」里已经有几步：那是别的页面撤销过的（检查编号页的对调），本页不重做它们。本页撤销的排在它们前面。 */
  redoFloor: 0,
  /**
   * 离开本页那一刻撤销历史的样子（多深、最上面是哪一步）。再进来时历史一点没变，说明中间没有别的页面改过东西，
   * 就接着用原来的底线：刚才在这一页做的改动还能撤销（盲审第六轮 1.5 / 2.19 / 3.6：改完返回再进来，「撤销」是灰的）。
   * 中间只在检查页点过「正确」的也一样：那没有改排好的东西，一览用黄字催人去确认，照做了反而退不回去（盲审第九轮 3.9）。
   */
  left: null as { depth: number; top: unknown; redoDepth: number; redoTop: unknown } | null,
  videoCollapsed: false,
  /** 手机上把视频参考放大（队形名和时间两行收起来，高度让给视频）。 */
  videoLarge: false,
  /** 暂停时把视频画面放大到舞者所在的那一块。 */
  focusDancers: true,
  notice: null as Notice | null,
  /** 本页自己发起的队形切换，下一次挂载沿用会话。 */
  carry: false,
  /**
   * 会挪视频的那几步（加队形、删队形、改时间、重做）：做之前视频停在哪（from）、做完停在哪（to）、当时开着哪个队形。
   * 撤销就回到做之前的样子，视频也放回去：以前一律拨到队形自己的那一刻，和点之前停的不是一处（盲审第十轮 1.3 / 4.9）。
   * 钥匙是做之前的那张队形表，撤销回到的就是同一个对象。
   */
  videoMoves: new WeakMap<readonly Formation[], { formationId: string; from: number; to: number }>(),
};

/** 播放器停下的时刻和叫它停的时刻差不到这么多（秒），就算没人动过它。 */
const SAME_MOMENT = 0.1;

/** 竖着的 iPad 上视频参考最多占窗口高度的这么多（手机上是 96 的小条）。 */
const REGULAR_VIDEO_HEIGHT_SHARE = 0.22;
/**
 * 横屏大屏（iPad 横屏、Duo 打开横拿）左右两栏：左边一张卡片放「这个队形」——名字、时间、视频参考、全部队形列表，
 * 从顶到底铺满；右边整栏是舞台画布（舞台在画布里居中，撤销 / 吸附 / 缩放贴底），最右是工具竖栏。
 * 两栏上下边对齐，左栏下面不再空出一大块（2026-11-22 用户反馈 iPad 编辑页左右没对齐、空白太大）。
 * 左栏宽度：窗口宽的这么多，限制在 [SIDE_PANEL_MIN, SIDE_PANEL_MAX] 点之间（够放一行时间输入和两个按钮）。
 */
const SIDE_PANEL_SHARE = 0.34;
const SIDE_PANEL_MIN = 340;
const SIDE_PANEL_MAX = 440;
/** 左栏里视频最多占这一栏高度的这么多（竖拍的视频也不会把队形列表挤没）。 */
const SIDE_VIDEO_HEIGHT_SHARE = 0.42;
const EDITOR_HEADER_HEIGHT = 56;
// 短横屏左栏预留名字和时间、播放控制、横向队形条、卡片边线；其余高度给视频。
const SIDE_FIXED_HEIGHT = 52 + 56 + 60 + 4;
// 上下排时给选择行、可拖动的舞台、缩放行、队形条和工具栏留出空间。
const STACK_EDITOR_MIN_HEIGHT = 44 + 128 + 52 + 60 + 76;
/** 选中提示、舞台含边距、撤销栏和至少一行可滚动的重排操作。 */
const COMPACT_EDITOR_MIN_HEIGHT = 44 + 108 + 52 + 44;
/** 左栏队形列表每一行的高度（点）；自动滚到当前队形时按它算位置。 */
const LIST_ROW_HEIGHT = 48;

/** 认 “2:14”“2:14.5”（全角冒号也行）和纯秒数 “134.5”；其余返回 null。 */
function parseClock(text: string): number | null {
  const value = text.trim().replace(/：/g, ":");
  if (/^\d+(\.\d+)?$/.test(value)) return round2(Number(value));
  const match = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(value);
  if (!match || Number(match[2]) >= 60) return null;
  return round2(Number(match[1]) * 60 + Number(match[2]));
}

export default function FormationEditorScreen() {
  const params = useLocalSearchParams<{ formationId?: string | string[]; entry?: string }>();
  const formationId = Array.isArray(params.formationId) ? params.formationId[0] : params.formationId;
  const { state: choreo, dispatch } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const editorStateRef = useEditorStateRef();
  const projectActions = useProjectFileActions();
  const titleEdit = useProjectTitleEdit();
  const [mirrored] = useMirrorView(choreo.projectId);
  const [rawView, , rawViewLoaded] = useProjectViewFlag("raw", choreo.projectId);
  const layout = useScreenLayout();
  const [sidePane, setSidePane] = useState({ width: 0, height: 0 });
  const historyDepth = choreo.formationEditHistoryPast.length;
  const historyTop = choreo.formationEditHistoryPast[historyDepth - 1];
  const redoDepth = choreo.formationEditHistoryFuture.length;
  const redoTop = choreo.formationEditHistoryFuture[0];
  const [session] = useState(() => {
    if (!editSession.carry || editSession.projectId !== choreo.projectId) {
      // 同一个作品、离开后历史没动过：底线不动，上一次在这一页做的改动接着能撤销。
      // 多出来的几步全是点「正确」也不动：撤到那几步时说出撤的是什么（见 restoreHistory）。
      // 中间别的页面改过东西（多了一步、少了一步、换了一批识别结果）就从现在算起：那些不是这一页的操作，在这里撤掉用户看不出撤的是什么。
      const left = editSession.left;
      const resumed = editSession.projectId === choreo.projectId && left !== null
        && left.depth <= historyDepth && left.top === choreo.formationEditHistoryPast[left.depth - 1] && editSession.historyFloor <= left.depth
        && onlyConfirmedSince(choreo.formationEditHistoryPast, left.depth, takeFormationEditSnapshot(choreo));
      // 「重做」同一条：别的页面撤销过一步时「撤销」那边一点没变，所以要另外看。
      const redoResumed = resumed && left.redoDepth === redoDepth && left.redoTop === redoTop;
      // 上一页刚加好这个队形就把人带进来的，那一步在这里也能撤销。
      const entryFloor = Math.max(0, historyDepth - (takeEditorEntryEdit() ? 1 : 0));
      Object.assign(editSession, { projectId: choreo.projectId, historyFloor: resumed ? editSession.historyFloor : entryFloor, redoFloor: redoResumed ? editSession.redoFloor : redoDepth, videoCollapsed: false, videoLarge: false, focusDancers: true, notice: null });
      // 从别的页面带进来的一句话（例如复核页替用户采用了识别结果）。
      const entry = takeEditorEntryNotice();
      if (entry) editSession.notice = { id: 1, text: entry, info: true };
    }
    editSession.left = null;
    return editSession;
  });
  const historyNow = useRef<NonNullable<typeof editSession.left>>({ depth: historyDepth, top: historyTop, redoDepth, redoTop });
  historyNow.current = { depth: historyDepth, top: historyTop, redoDepth, redoTop };
  useEffect(() => () => { editSession.left = historyNow.current; }, []);
  // 历史被别处清空 / 缩短后，底线跟着降，不会卡成永远不能撤销之外的状态。
  if (historyDepth < session.historyFloor) session.historyFloor = historyDepth;
  const undoEnabled = historyDepth > session.historyFloor;
  // 本页改了东西，「重做」就清空了：底线跟着降，之后在本页撤销的照样能重做。
  if (redoDepth < session.redoFloor) session.redoFloor = redoDepth;
  const redoEnabled = redoDepth > session.redoFloor;
  const [videoExpanded, setVideoExpanded] = useState(!session.videoCollapsed);
  const [videoLarge, setVideoLargeState] = useState(session.videoLarge);
  const [focusDancers, setFocusDancersState] = useState(session.focusDancers);
  const [notice, setNoticeState] = useState<Notice | null>(session.notice);
  /** 舞台上方那一行这会儿有按钮或要看完的话（FormationEditor 报上来）：提示条不能盖它，挪到标题栏。 */
  const [stageRowBusy, setStageRowBusy] = useState(false);
  const stripRef = useRef<ScrollViewInstance>(null);
  const listRef = useRef<ScrollViewInstance>(null);
  const synchronizedFormationId = useRef<string | null>(null);
  /** 这一页自己刚发起、页面参数还没跟上的那次换队形（见 navigateToFormation）。 */
  const pendingSwitch = useRef<string | null>(null);
  const formations = [...choreo.choreography.formations].sort((a, b) => a.videoTime - b.videoTime);
  // 眼前的队形刚没了（删掉、撤销添加），页面参数还没跟上：先按马上要换到的那个画，不整页换成「队形不存在」闪一下。
  const routeIndex = formations.findIndex(item => item.formationId === formationId);
  const currentIndex = routeIndex >= 0 ? routeIndex : formations.findIndex(item => item.formationId === pendingSwitch.current);
  const currentFormation = formations[currentIndex];
  // 一个队形是从几秒到几秒的一段，不是一个时刻（Winter 2026-12-25）。起止取自时间线：人定过的以人定的为准，
  // 否则是识别出来的站定段，手工队形按前后队形推算。存着的 videoTime 只是代表画面的那一刻，不当「这个队形的时间」写出来。
  const videoDuration = choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration;
  // 传视频长度：最后一个队形推算出来的结束不超过视频末尾（盲审第六轮 2.7）。
  const timeline = useMemo(() => buildFormationTimeline(choreo.choreography.formations, choreo.autoAnalysis?.segments, videoDuration),
    [choreo.choreography.formations, choreo.autoAnalysis?.segments, videoDuration]);
  const rangeOf = (formation: Formation) => {
    const block = timeline.find(item => item.formationId === formation.formationId);
    return block ? { start: block.start, end: block.end } : { start: formation.videoTime, end: formation.videoTime };
  };
  // 草稿和报错都记着是给哪个队形、哪一段起止的，换队形或起止变了就自动作废。
  const [timeDraft, setTimeDraft] = useState<{ formationId: string; base: string; start: string; end: string } | null>(null);
  /**
   * passing：不是「框里这个值要接着改」的报错，过几秒自己收起，做了下一步也收起。两种：人已经离开输入框、时间没改成时说的那一句
   * （框里已经恢复成真正的时间）；点「添加」没加成时说的那一句（它和时间框没关系，以前一直挂着盖住作品名，盲审第六轮 3.11）。
   * leaving：填的时间用不了，人点了返回、播放、换队形、添加、删除。先停在这里说清楚，再点一次才丢掉它接着走（见 settleTimeFields）。
   * 这时只说 why（为什么不行）和「再点一次就不改了」，不再教怎么改：全写上，小手机上要四行，盖住下面正在填的时间。
   */
  const [problem, setProblem] = useState<{ formationId: string; text: string; why: string; passing?: boolean; ms?: number; leaving?: boolean } | null>(null);
  const [nameDraft, setNameDraft] = useState<{ formationId: string; text: string } | null>(null);
  // 手机上时间收成名字行里的一个小按钮，点开才换成输入框（和改名一样占同一行，不挤舞台）。这里记是哪个队形开着。
  const [timeOpenFor, setTimeOpenFor] = useState<string | null>(null);
  /**
   * 手指正按在会自己处理这两个框的按钮上（「此刻」「确定」×，还有返回、播放、换队形、添加、删除、撤销、重做）：网页上输入框会先失焦，
   * 这一下不能抢在它们前面把框里的字当成要存的时间，也不能把填错的先丢掉（按得久一点就没机会停下来说了）。
   */
  const holdTimeRef = useRef(false);
  const videoUri = choreo.videoInfo?.uri;
  const hasVideo = hasWatchableVideo(videoUri);
  const range = currentFormation ? rangeOf(currentFormation) : { start: 0, end: 0 };
  const latestRange = useRef({ choreo, currentFormation, timeDraft });
  latestRange.current = { choreo, currentFormation, timeDraft };
  const rangeBase = `${range.start}:${range.end}`;
  const liveDraft = currentFormation && timeDraft?.formationId === currentFormation.formationId && timeDraft.base === rangeBase ? timeDraft : null;
  const startInput = liveDraft ? liveDraft.start : currentFormation ? clockLabel(range.start) : "";
  const endInput = liveDraft ? liveDraft.end : currentFormation ? clockLabel(range.end) : "";
  const shownProblem = problem && problem.formationId === currentFormation?.formationId ? problem : null;
  const timeError = !shownProblem ? "" : shownProblem.leaving ? shownProblem.why + tx("再点一次就不改了。") : shownProblem.text;
  /** 框里写了一个和存着的不一样的数，还没落定。 */
  const timeTyped = liveDraft !== null && (startInput.trim() !== clockLabel(range.start) || endInput.trim() !== clockLabel(range.end));
  const renaming = Boolean(currentFormation && nameDraft?.formationId === currentFormation.formationId);
  const setRangeInput = (field: "start" | "end", text: string) => {
    if (!currentFormation) return;
    // 又开始写了：上一次「时间没改：…」那句不再挂着；「再点一次就不改了」也不算说过，写的是新的数。
    if (problem?.passing) setProblem(null);
    else if (problem?.leaving) setProblem({ ...problem, leaving: false });
    // 正在打字，光标就在这个框里：落定过一次以后光标没动过地方，不会再报一次「得到光标」，第二次写的时间就没人管了。
    focusedTimeField.current = field;
    setTimeDraft({ formationId: currentFormation.formationId, base: rangeBase, start: field === "start" ? text : startInput, end: field === "end" ? text : endInput });
  };
  /** 光标在哪个时间框里；两个框之间来回点不算离开。 */
  const focusedTimeField = useRef<"start" | "end" | null>(null);
  const leaveTimeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimeFieldsRef = useRef(() => {});
  /**
   * 要去做别的事（返回、播放、换队形、加队形、删队形）：先把框里刚写的时间落定，再做后面的事。
   * 不然点得快时刚改的时间悄悄丢掉、点得慢时又算数，同一个动作两种结果。
   * 真机上点按钮不一定让输入框先失焦：光标还在时间框里的也算。
   * saved：能用，已经存下。held：用不了，第一次点先停在这一页，框开着、填的数留着、写清为什么，叫的人这一下就不往下做了；
   * 以前返回和播放照走，填的数一声不响就没了（盲审第十轮 2.8）。none：没有要落定的，或者说过了又点一次，已经照说的丢掉。
   * keepVideo：只存时间，视频留在人停的地方（见 applyFormationRange）。
   */
  const settleTimeFields = (keepVideo = false): "none" | "saved" | "held" => {
    if (!liveDraft && !leaveTimeTimer.current && focusedTimeField.current === null) return "none";
    if (leaveTimeTimer.current) clearTimeout(leaveTimeTimer.current);
    leaveTimeTimer.current = null;
    focusedTimeField.current = null;
    if (liveDraft && !problem?.leaving) {
      if (applyFormationRange(undefined, false, keepVideo)) return "saved";
      setProblem(current => current && { ...current, leaving: true });
      return "held";
    }
    if (liveDraft) { setTimeDraft(null); setProblem(null); }
    setTimeOpenFor(null);
    return "none";
  };
  /**
   * 加队形、删队形前先落定时间，落定过就等页面照新的时间画完再做：这两件都要看各队形现在的起止和撤销历史，
   * 同一拍里看到的还是改之前的（新队形会放错地方，「已删除 · 撤销」那条出不来）。
   * 一画完就接着做，中间不留空（所以不用定时器）：播放器停着也每 0.1 秒报一次时刻，插在「加队形」和拨视频的中间，
   * 就把要拨到的时刻盖成原来停的那一刻，新队形开着、画面没跟过去（盲审第十轮复查 1.1）。
   */
  const latestActions = useRef({ add: () => {}, remove: () => {}, play: () => {} });
  const nextAction = useRef<"add" | "remove" | "play" | null>(null);
  useLayoutEffect(() => {
    const action = nextAction.current;
    nextAction.current = null;
    if (action) latestActions.current[action]();
  });
  const settledFirst = (action: "add" | "remove" | "play"): boolean => {
    const settled = settleTimeFields(true);
    if (settled === "saved") nextAction.current = action;
    return settled !== "none";
  };
  /**
   * 刚刚没改成的那一次时间：哪个队形、想改成什么、为什么不行。填错了就去点别的队形时，这句话跟到新队形上说；
   * 以前它随旧队形一起收掉，填的东西一声不响就没了（盲审第七轮 4.22）。
   */
  const refusedTime = useRef<{ formationId: string; text: string; at: number } | null>(null);
  const startTimeRef = useRef<TextInputInstance>(null);
  const endTimeRef = useRef<TextInputInstance>(null);
  const clearNotice = () => { session.notice = null; setNoticeState(null); };
  const setTimeError = (text: string, passing = false, ms = 6000, why = text) => {
    // 报错时把上一条「已改好」收掉，免得一条报错和一条成功同时挂着。
    if (text) clearNotice();
    setProblem(text && currentFormation ? { formationId: currentFormation.formationId, text, why, passing, ms } : null);
  };
  /** 点「添加」没加成：说清为什么，过一会儿自己收起。这几句长（要读完再去拖视频），多留几秒。 */
  const refuseAdd = (text: string) => setTimeError(text, true, 10000);
  useEffect(() => {
    if (!problem?.passing) return;
    const timer = setTimeout(() => setProblem(current => current === problem ? null : current), problem.ms ?? 6000);
    return () => clearTimeout(timer);
  }, [problem]);
  // 换到别的队形：上一个队形没写完的时间和它的报错不留着。以前填了「abc」再切走、切回来，框里还是「abc」，
  // 提示也还在，这个队形真正的时间哪儿都看不到（盲审第五轮 2.1）。
  useEffect(() => {
    setTimeDraft(null);
    setProblem(current => current && current.formationId === formationId ? current : null);
    focusedTimeField.current = null;
    if (leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
  }, [formationId]);
  // 右滑返回和安卓返回键不经过下面的 goBack：框里有还没落定的字就先拦下，和点返回一样办。
  const letGo = usePreventRemove(Boolean(liveDraft) && !problem?.leaving, ({ repeat }) => { if (settleTimeFields() !== "held") repeat(); });
  // 页面从别的路关掉时，还没落定的时间也算数。
  const settleTimeFieldsRef = useRef(settleTimeFields);
  settleTimeFieldsRef.current = settleTimeFields;
  useEffect(() => () => { settleTimeFieldsRef.current(); }, []);
  const showNotice = (text: string, undoDepth?: number, info = false) => {
    session.notice = { id: (session.notice?.id ?? 0) + 1, text, undoDepth, info };
    setNoticeState(session.notice);
  };

  // 刚才在别的页面开着「原始站位」看，这里打开的是摆整齐以后的那一份，人悄悄换了位置：说一声（盲审第十轮 1.2）。
  // 带着别的话进来时不说；在这一页里换队形不再说。
  const mayTellTidied = useRef(!session.notice && !session.carry);
  useEffect(() => {
    if (!rawViewLoaded || !mayTellTidied.current || !currentFormation) return;
    mayTellTidied.current = false;
    if (!rawView || !rawDiffers(currentFormation) || handPlacedFormations([currentFormation], choreo.autoAnalysis?.formations ?? []).size > 0) return;
    showNotice(tx("这里是摆整齐的站位，不是「原始站位」。要从原始的改起，点「队形」里的「恢复原始站位」。"), undefined, true);
  }, [rawViewLoaded, rawView, currentFormation]);

  useEffect(() => { editSession.carry = false; pendingSwitch.current = null; }, [formationId]);

  // 带「撤销」的横幅只属于它说的那一次操作：历史一往前或往后走（撤销了、又改了别的），就收起，
  // 否则横幅还写着「已删除」，点它的撤销撤掉的却是后来的操作。
  const noticeStale = notice?.undoDepth !== undefined && notice.undoDepth !== historyDepth;
  useEffect(() => {
    if (!noticeStale) return;
    if (session.notice?.id === notice?.id) session.notice = null;
    setNoticeState(current => current?.id === notice?.id ? null : current);
  }, [noticeStale, notice, session]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      if (session.notice?.id === notice.id) session.notice = null;
      setNoticeState(current => current?.id === notice.id ? null : current);
    }, noticeMilliseconds(notice));
    return () => clearTimeout(timer);
  }, [notice, session]);

  useEffect(() => {
    if (!currentFormation || synchronizedFormationId.current === currentFormation.formationId) return;
    // 自己发起的换队形，页面参数还没到，这一拍画的仍是上一个：不把视频拨回它那儿去（撤销「删除」时会，等参数到了又拨一次）。
    if (pendingSwitch.current !== null && pendingSwitch.current !== currentFormation.formationId) return;
    synchronizedFormationId.current = currentFormation.formationId;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: currentFormation.videoTime });
  }, [currentFormation, editorDispatch]);

  useEffect(() => {
    if (!currentFormation || choreo.selectedFormationId === currentFormation.formationId) return;
    // 自己发起的换队形：选中的队形先变，页面参数随后才到。这时不能把选中的改回旧队形，
    // 不然来回倒一次，舞台整块空一帧（2026-12-24 盲审第二轮）。
    if (pendingSwitch.current !== null && pendingSwitch.current === choreo.selectedFormationId) return;
    dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: currentFormation.formationId });
  }, [choreo.selectedFormationId, currentFormation, dispatch]);

  useEffect(() => () => { editorDispatch({ type: "SET_PLAYING", payload: false }); }, [editorDispatch]);
  useEffect(() => {
    stripRef.current?.scrollTo?.({ x: Math.max(0, currentIndex * 116 - 116), animated: true });
    listRef.current?.scrollTo?.({ y: Math.max(0, (currentIndex - 1) * LIST_ROW_HEIGHT), animated: true });
  }, [currentIndex, layout.sideBySide, layout.compactSplit]);

  const returnToVideoRelink = () => {
    if (settleTimeFields() === "held") return;
    letGo();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    // 复核页就在栈里：退回到它，而不是再叠一份。
    router.dismissTo("/editor");
  };
  // 返回：回到来的那一页（从编排谱来就回编排谱，从检查编号来就回检查编号）。切换队形只改这一页的参数，栈里只有这一层。
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (leaveTimer.current) clearTimeout(leaveTimer.current); }, []);
  const goBack = () => {
    if (settleTimeFields() === "held") return;
    // 上面已经落定过了：拦右滑返回的那一道放开，不然这一下自己也被拦住。
    letGo();
    titleEdit.save();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    const back = () => { if (router.canGoBack?.()) router.back(); else router.dismissTo("/editor"); };
    if (params.entry !== "auto") { back(); return; }
    // 首页点「手工创建 / 示例」直接进来的：下面压着的作品页用户没见过，返回回作品库（主人 2026-12-25 定；盲审第六轮 4.26 B）。
    // 存盘和收尾交给下面的向导页，和自动打开的编排谱一样。等一拍再走：上面刚落定的时间要先进到向导页手里，
    // 它存的才是最新的这一份（它读的是自己上一次渲染时的作品）。等的这一拍里再点一次不重复走。
    if (leaveTimer.current) return;
    leaveTimer.current = setTimeout(() => { leaveTimer.current = null; if (!leaveWizardToLibrary()) back(); }, 0);
  };
  const openFormationRoute = (targetId: string) => {
    if (targetId === formationId) return;
    editSession.carry = true;
    // 原地换：只改这一页的参数。以前用 replace 换一页，整页连视频一起重建，
    // 每切一次舞台先空一帧、再按没量过的大小闪一帧，视频也要重新载入（2026-12-24 盲审第二轮）。
    // 栈里还是只有这一层，返回键的去向不变。
    router.setParams({ formationId: targetId });
  };
  /**
   * 换到另一个队形。上一个队形留下的提示（「时间已改为 0:00–0:08」）不带过去：它说的不是眼前这个队形，
   * 用户会以为新队形的时间被改了（盲审第六轮 1.22 / 2.18）。这次换队形自己的那一句（刚删了谁、新队形加在哪）要留着，
   * 调用的地方传 keepNotice。
   */
  const navigateToFormation = (formation: Formation, keepNotice = false) => {
    if (settleTimeFields() === "held") return;
    if (!keepNotice && formation.formationId !== formationId) clearNotice();
    const refused = refusedTime.current;
    refusedTime.current = null;
    // 1 秒：手指按住再松开时，「离开时间框」那一下已经先走完了。
    if (refused && refused.formationId === formationId && formation.formationId !== formationId && Date.now() - refused.at < 1000) {
      setProblem({ formationId: formation.formationId, text: refused.text, why: refused.text, passing: true, ms: 10000 });
    }
    synchronizedFormationId.current = formation.formationId;
    pendingSwitch.current = formation.formationId;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: formation.videoTime });
    dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formation.formationId });
    openFormationRoute(formation.formationId);
  };
  /**
   * 没有视频的作品：在这里就能看大家怎么走（盲审第七轮 4.3：以前这一页没有播放，返回直接回首页，要再点一次作品才看得到）。
   * 从走进眼前这个队形之前一点播起。一律把编排谱盖在上面，它的返回键回到这里，撤销还在。
   * 以前从编排谱进来的是退回去播：那一页是自动打开的，再点返回就回了作品库，撤销历史跟着没了（盲审第八轮 4.2）。
   */
  const playFormations = () => {
    // 时间框里刚填的先算数：它可能把这个队形挪到了别的位置，从哪播起要照挪完以后的算。
    if (settledFirst("play")) return;
    titleEdit.save();
    const before = timeline[currentIndex - 1];
    setPendingPlayFrom(before ? Math.max(before.start, before.end - 0.5) : range.start);
    router.push({ pathname: "/formation-sync", params: { tab: "sync", from: "editor" } });
  };
  // 从盖在上面的编排谱点「改这个队形」退回来：换到那个队形。
  const onFocusRef = useRef(() => {});
  onFocusRef.current = () => {
    const wanted = takePendingEditTarget();
    const target = wanted === null ? undefined : formations.find(item => item.formationId === wanted);
    if (target && target.formationId !== formationId) navigateToFormation(target);
  };
  useFocusEffect(useCallback(() => { onFocusRef.current(); }, []));
  /** 正在做的这一步会把视频挪到 to：记下它原来停在哪，撤销时放回去（见 editSession.videoMoves）。 */
  const rememberVideo = (to: number) => {
    session.videoMoves.set(choreo.choreography.formations, { formationId: currentFormation.formationId, from: editorStateRef.current.currentTime, to });
  };
  const handleVideoDisclosure = () => {
    if (videoExpanded) editorDispatch({ type: "SET_PLAYING", payload: false });
    session.videoCollapsed = videoExpanded;
    setVideoExpanded(!videoExpanded);
  };
  const toggleVideoLarge = () => { session.videoLarge = !videoLarge; setVideoLargeState(!videoLarge); };
  const toggleFocusDancers = () => { session.focusDancers = !focusDancers; setFocusDancersState(!focusDancers); };
  const addFormation = () => {
    if (!currentFormation || settledFirst("add")) return;
    // 放在哪、叫什么由 planAddedFormation 定（有视频加在视频此刻，没有就接在末尾）；这里只管怎么告诉用户。
    const plan = planAddedFormation({
      formations, ranges: timeline,
      videoUri, videoTime: snapToTenth(editorStateRef.current.currentTime, videoDuration), videoDuration,
      copyFrom: hasVideo ? undefined : currentFormation,
      measure: choreo.videoStatus === "loaded"
        ? (at, source) => measuredFormationForAddition(choreo.autoAnalysis, formations, choreo.calibration, choreo.videoInfo, at, source)
        : undefined,
      formationId: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
    if (plan.kind === "out-of-range") {
      refuseAdd(tx("视频当前的时刻不在视频范围内，请先把视频拖到要加队形的位置。"));
      return;
    }
    if (plan.kind === "no-room") {
      if (!videoExpanded) { session.videoCollapsed = false; setVideoExpanded(true); }
      const short = (item: Formation) => formationShortName(item.name, formations.indexOf(item) + 1);
      refuseAdd(tx("“{0}”和“{1}”挨得太近，中间放不下一个队形（走过来、站住、走开至少要 3 秒）。先把后一个往后挪。", short(plan.previous), short(plan.next)));
      return;
    }
    if (plan.placement === "insert") {
      dispatch({ type: "INSERT_FORMATION", payload: plan.formation });
      setTimeError("");
      // 加在哪、别的队形的时间跟着变了、这里只够站一小会儿，都当场说。
      const after = withFormationAdded(formations, plan.formation, timeline);
      const effect = addedFormationEffect(timeline, after, choreo.autoAnalysis?.segments, videoDuration, plan.formation.formationId);
      // 「站位复制自“队形 6”」：几个队形都按加完以后的顺序数，和下面的队形条对得上（新的排在它前面时，它往后挪了一个）。
      const source = plan.copiedFrom;
      showNotice(addedFormationText(plan, effect, formationShortName, source ? formationShortName(source.name, 1 + after.findIndex(item => item.formationId === source.formationId)) : ""));
    } else dispatch({ type: "ADD_FORMATION", payload: plan.formation });
    rememberVideo(plan.formation.videoTime);
    navigateToFormation(plan.formation, plan.placement === "insert");
  };
  /** 框里的字没动过（还是存着的那个值写出来的样子）就用存着的精确值，免得只改一头时另一头被悄悄取整。 */
  const typedTime = (text: string, stored: number) => text.trim() === clockLabel(stored) ? stored : parseClock(text);
  /** 这一段起止不能用时的一句话，和该回到哪个框去改；能用返回 null。 */
  const rangeProblem = (start: number | null, end: number | null): { text: string; why?: string; field: "start" | "end" } | null => {
    if (start === null || !Number.isFinite(start) || start < 0) return { field: "start", text: tx("没看懂开始时间。可以填 2:14（分:秒），也可以填 134.5（秒）。") };
    if (end === null || !Number.isFinite(end) || end < 0) return { field: "end", text: tx("没看懂结束时间。可以填 2:14（分:秒），也可以填 134.5（秒）。") };
    const found = formationRangeProblem(timeline, currentFormation.formationId, start, end);
    if (!found) return null;
    if (found.kind === "too-short") return { field: "end", text: tx("结束（{0}）要比开始（{1}）晚。", clockLabel(end), clockLabel(start)) };
    // 拦住的是填过、又让出一段给大家走位的结束：页面上写的都是让出以后的（0:19.9），照说「站到 0:20.9」哪里也找不到这个数。
    const walked = found.kind === "before-previous" ? timeline.find(item => item.formationId !== currentFormation.formationId && item.endBeforeWalk !== undefined && item.endBeforeWalk === found.limit) : undefined;
    // 想排到它前面，它却整段占着：改早它的结束没有用，得先把它挪开（盲审第十轮 2.2：照提示做反而走不通）。
    if (walked && start <= walked.start + 1e-6) return { field: "start", text: tx("“{0}”站在这里（{1}）。想排到它前面，先把它挪到一段空着的时间。",
      formationShortName(walked.name, walked.index), `${clockLabel(walked.start)}–${clockLabel(walked.end)}`) };
    if (walked) {
      const why = tx("“{0}”的结束填的是 {1}（最后 {2} 秒留给走位）。", formationShortName(walked.name, walked.index), clockLabel(walked.endBeforeWalk!), String(Math.round((walked.endBeforeWalk! - walked.end) * 10) / 10));
      return { field: "start", why, text: why + tx("想更早开始，先把它的结束改早。") };
    }
    // 手工队形可以排到别的队形前面或后面，「最早只能」「最晚只能」都不对：说撞上了哪一个，换一段空着的就行。
    if (timeline[currentIndex]?.byHand && (found.kind === "before-previous" || (found.kind === "after-next" && start >= found.limit - 1e-6))) {
      const hit = timeline.find(item => item.formationId !== currentFormation.formationId && (found.kind === "after-next" ? item.start === found.limit
        : found.previousStart === undefined ? item.end === found.limit : item.start === found.previousStart));
      if (hit) {
        const name = displayFormationName(hit.name, hit.index);
        // 它前面还空着多少：不到 1 秒就不说能排到前面去（开场那个队形前面没有时间）。
        const before = timeline.filter(item => item.formationId !== currentFormation.formationId && item.start < hit.start).at(-1);
        const roomBefore = hit.start - (before?.end ?? 0) >= 1;
        // 结束时间只是推算的那种会让开，真正撞上的是它开始的那一刻：把它整段都说成占着，会少说能用的时间。
        const why = hit.estimated ? tx("这段时间盖住了“{0}”开始的那一刻（{1}）。", name, clockLabel(hit.start))
          : tx("这段时间和“{0}”（{1}）撞上了。", name, `${clockLabel(hit.start)}–${clockLabel(hit.end)}`);
        return { field: "start", why, text: why +
          (roomBefore ? tx("换一段空着的时间，排在它前面或后面都行。") : tx("它前面没空了：排到它后面，或先把它往后挪。")) };
      }
    }
    // 前一个队形的结束只是推算的、会让开：拦住的是它的开始，照实说，不然和列表上写的结束时间对不上。
    if (found.kind === "before-previous") return { field: "start", text: found.previousStart === undefined
      ? tx("最早只能从 {0} 开始：前一个队形站到那时。", clockLabel(found.limit))
      : tx("最早只能从 {0} 开始：前一个队形是 {1} 开始的。", clockLabel(found.limit), clockLabel(found.previousStart)) };
    // 开始就填到了下一个队形开始之后：错的是开始，不是没动过的结束（盲审第九轮 1.11）。
    if (found.kind === "after-next" && start >= found.limit - 1e-6) return { field: "start", text: tx("开始（{0}）太晚了：下一个队形 {1} 就开始了。", clockLabel(start), clockLabel(found.limit)) };
    // 盖过了整个后一个：是想排到它后面去，真正挡住的是再后面那个（盲审第十轮复查：副歌填 0:36–0:56，挡着的是 0:52 的最后副歌）。
    const beyond = timeline[currentIndex + 2];
    if (found.kind === "after-next" && beyond && end > beyond.start && planOrderSwap(formations, choreo.autoAnalysis?.segments, videoDuration,
      { formationId: currentFormation.formationId, startTime: start, endTime: beyond.start })) {
      return { field: "end", text: tx("最晚只能到 {0}：“{1}”从那时开始。", clockLabel(beyond.start), formationShortName(beyond.name, beyond.index)) };
    }
    if (found.kind === "after-next") return { field: "end", text: tx("最晚只能到 {0}：下一个队形从那时开始。", clockLabel(found.limit)) };
    return { field: "start", text: tx("没看懂这个时间。可以填 2:14（分:秒），也可以填 134.5（秒）。") };
  };
  /**
   * 填的那一段正被紧挨着的那个手工队形占着：问要不要两个对调先后，答应了一步改两个（盲审第十轮 2.2：两边互相挡着，先改哪一个都不行）。
   * 不是这种情形返回 false。为什么改不成照旧写在框下面，不答应时看得到。endTouched：结束框里的数是人填的；没填过就照这个队形现在的长短挪。
   */
  const offerOrderSwap = (start: number, end: number, endTouched: boolean): boolean => {
    const own = timeline[currentIndex];
    const ends = endTouched ? [end] : [start + (own.endBeforeWalk ?? own.end) - own.start, end];
    for (const endTime of ends) {
      const change = { formationId: currentFormation.formationId, startTime: start, endTime };
      const plan = planOrderSwap(formations, choreo.autoAnalysis?.segments, videoDuration, change);
      if (!plan) continue;
      const span = (item: { start: number; end: number }) => `${clockLabel(item.start)}–${clockLabel(item.end)}`;
      const other = timeline[plan.own.index < own.index ? currentIndex - 1 : currentIndex + 1];
      const title = tx("两个队形对调先后？");
      const message = tx("“{0}”改到 {1}，“{2}”就要挪到 {3}。", formationShortName(own.name, own.index), span(plan.own), formationShortName(other.name, other.index), span(plan.swapped));
      const swap = () => {
        setTimeError("");
        setTimeDraft(null);
        setTimeOpenFor(null);
        dispatch({ type: "SET_FORMATION_RANGE", payload: change, swapOrder: true });
        editorDispatch({ type: "SET_PLAYING", payload: false });
        rememberVideo(start);
        editorDispatch({ type: "SET_CURRENT_TIME", payload: start });
        showNotice(tx("时间已改为 {0}，现在是第 {1} 个队形", span(plan.own), plan.own.index) + timeEffectText(plan, formationShortName));
      };
      if (Platform.OS === "web") { if (window.confirm(`${title}\n${message}`)) swap(); }
      else Alert.alert(title, message, [{ text: tx("不改了"), style: "cancel" }, { text: tx("对调"), onPress: swap }]);
      return true;
    }
    return false;
  };
  /**
   * 把这个队形改成框里写的起止。take：「此刻」只改一头，另一头用框里写的（看不懂就用存着的）。
   * leaving：人已经离开输入框。这时改不成不把看不懂的字留在框里：恢复成真正的时间，说一句为什么没改。
   * keepVideo：后面接着就加队形、删队形、播放，这里只存时间，不拨视频：人停好的那一刻就是「加在哪」（盲审第十轮复查 1.1）。
   */
  const applyFormationRange = (take?: { field: "start" | "end"; time: number }, leaving = false, keepVideo = false): boolean => {
    if (!currentFormation) return false;
    // 点「此刻」不算离开这一行：网页上手指一按，输入框先失焦，「离开」的那一下已经在等着了。不取消它，
    // 轻点一下（不到 120 毫秒）之后它照样把这一行收起，等于「此刻」又把自己关掉了。
    if (take && leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
    const typedStart = typedTime(startInput, range.start);
    const typedEnd = typedTime(endInput, range.end);
    const start = take?.field === "start" ? take.time : take ? typedStart ?? range.start : typedStart;
    // 结束是替人挪的，而且后面放不下、挪完比原来短：只够站一小会儿时要说一声（盲审第九轮复查：只改开始，变成只站 0.6 秒没有提醒）。
    let cramped = false;
    let end = take?.field === "end" ? take.time : take ? typedEnd ?? range.end : typedEnd;
    // 只改了开始，而且改到了原来的结束之后，或者改到了前一个队形的前面：这是把这一段整个挪走，结束跟着走（长度不变，不伸进后一个队形）。
    // 视频多长不管：队形可以排到视频结束之后（主人 2026-12-25，盲审第六轮 2.1）。
    // 不然刚加的手工队形（0:24–0:25）想挪到 0:30，得先被拦一次、再去改结束。结束框自己动过就不替人挪。
    const endTouched = take?.field === "end" || endInput.trim() !== clockLabel(range.end);
    const others = timeline.filter(item => item.formationId !== currentFormation.formationId);
    const passed = start === null ? undefined : others.find(item => item.start > start && item.start < range.start);
    if (!endTouched && start !== null && Number.isFinite(start) && start >= 0 &&
      (passed || formationRangeProblem(timeline, currentFormation.formationId, start, range.end)?.kind === "too-short")) {
      const ceiling = others.find(item => item.start > start)?.start ?? Infinity;
      const moved = start + (range.end - range.start);
      // 后面那个队形开始之前留出走过去的时间（1 秒，空不出来就留一半）：顶到它开始的那一刻，大家会一下跳过去，不走。
      const walk = Math.min(1, (ceiling - start) / 2);
      const roomy = ceiling === Infinity ? moved : Math.min(moved, Math.round((ceiling - walk) * 10) / 10);
      const capped = formationRangeProblem(timeline, currentFormation.formationId, start, roomy) ? Math.min(moved, ceiling) : roomy;
      // 挪过去以后连最短的一段都放不下：照没封顶的算，下面会说清是撞上了下一个队形。
      end = formationRangeProblem(timeline, currentFormation.formationId, start, capped) ? moved : capped;
      cramped = end < moved - 1e-6;
    }
    const found = rangeProblem(start, end);
    if (found || start === null || end === null) {
      if (leaving) {
        setTimeDraft(null);
        setTimeOpenFor(null);
        setTimeError(tx("时间没改：{0}", found?.text ?? ""), true);
        refusedTime.current = { formationId: currentFormation.formationId, at: Date.now(),
          text: tx("{0} 的时间没改成 {1}：{2}", formationShortName(currentFormation.name, currentIndex + 1), `${startInput}–${endInput}`, found?.text ?? "") };
      } else {
        setTimeError(found?.text ?? "", false, undefined, found?.why);
        if (start !== null && end !== null && offerOrderSwap(start, end, endTouched)) return false;
        // 光标回到要改的那个框里，接着改。
        (found?.field === "end" ? endTimeRef : startTimeRef).current?.focus?.();
      }
      return false;
    }
    setTimeError("");
    setTimeDraft(null);
    // 「此刻」改完不收起手机上的那一行：收起的话，手指下「确定」的位置一下换成「添加」，顺手一点就是另一件事，
    // 也没机会接着改另一头（盲审第六轮 3.5）。这一行等点「确定」、点 × 或去做别的事再收。
    if (!take) setTimeOpenFor(null);
    const startMoved = Math.abs(start - range.start) > 1e-6;
    if (!startMoved && Math.abs(end - range.end) <= 1e-6) return true;
    const change = { formationId: currentFormation.formationId, startTime: start, endTime: end };
    const plan = planFormationRange(choreo.choreography.formations, choreo.autoAnalysis?.segments, videoDuration, change);
    // 没有 plan：和存着的一样，只是最后一小会儿让给了走位。别的队形跟着变了、自己的结尾让出了走位的时间，都接在提示后面说。
    const effect = plan ?? { own: timeline[currentIndex], next: timeline[currentIndex + 1] ?? null, neighbours: [] };
    dispatch({ type: "SET_FORMATION_RANGE", payload: change });
    // 视频停到刚改的那一头：一眼看出这一刻是不是真的刚站好 / 刚要走。
    editorDispatch({ type: "SET_PLAYING", payload: false });
    if (!keepVideo) {
      if (plan) rememberVideo(startMoved ? start : effect.own.end);
      editorDispatch({ type: "SET_CURRENT_TIME", payload: startMoved ? start : effect.own.end });
    }
    const span = `${clockLabel(effect.own.start)}–${clockLabel(effect.own.end)}`;
    // 手工队形可以挪到别的队形前面或后面：标题上的序号跟着变，说一声现在是第几个。
    const place = 1 + others.filter(item => item.start < start).length;
    showNotice((!plan ? tx("时间还是 {0}", span) : place === currentIndex + 1 ? tx("时间已改为 {0}", span) : tx("时间已改为 {0}，现在是第 {1} 个队形", span, place)) +
      timeEffectText({ ...effect, cramped }, formationShortName), undefined, !plan);
    return true;
  };
  const submitFormationRange = () => {
    if (!applyFormationRange()) return;
    // 改成了就算离开这两个框：手机上输入框随这一行一起收掉，不一定会报「失去光标」。
    focusedTimeField.current = null;
    startTimeRef.current?.blur?.();
    endTimeRef.current?.blur?.();
  };
  leaveTimeFieldsRef.current = () => {
    // 改完去点别处也算数；没改就点了别处，手机上把输入框收回去。
    if (liveDraft) applyFormationRange(undefined, true);
    else setTimeOpenFor(null);
  };
  const onTimeFieldFocus = (field: "start" | "end") => {
    focusedTimeField.current = field;
    // 光标进了框，手指就不在那些按钮上了。按完就从页面上消失的按钮（「确定」「原来的」），松手那一下手机上可能不送到。
    holdTimeRef.current = false;
    if (leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
  };
  const onTimeFieldBlur = () => {
    focusedTimeField.current = null;
    if (holdTimeRef.current) return;
    // 从一个框点到另一个框，中间会先失焦一下：等一等，确实两个框都离开了才算数。
    if (leaveTimeTimer.current) clearTimeout(leaveTimeTimer.current);
    leaveTimeTimer.current = setTimeout(() => {
      leaveTimeTimer.current = null;
      if (focusedTimeField.current === null && !holdTimeRef.current) leaveTimeFieldsRef.current();
    }, 120);
  };
  const cancelNameRef = useRef(false);
  const shownName = currentFormation ? displayFormationName(currentFormation.name, currentIndex + 1) : "";
  const saveFormationName = () => {
    // 框里写的是标题上的样子（序号跟着位置走，英文界面里是英文）；没改过就不存，不然自动名变成了用户起的名字。
    if (currentFormation && nameDraft && nameDraft.text.trim() !== shownName) {
      dispatch({ type: "RENAME_FORMATION", payload: { formationId: currentFormation.formationId, name: nameDraft.text } });
    }
    setNameDraft(null);
  };
  const deleteFormation = () => {
    if (!currentFormation || settledFirst("remove")) return;
    const target = currentFormation;
    const neighbour = formations[currentIndex + 1] ?? formations[currentIndex - 1];
    if (!neighbour) {
      // 最后一个队形不删：删了以后作品是空的，会被送回「准备舞蹈视频」页，这一页连同撤销一起没了。
      const title = tx("这是最后一个队形");
      const reason = tx("作品里至少留一个队形，所以这个删不了。想重新摆，可以删掉里面的舞者，或者先加一个新队形再删它。");
      if (Platform.OS === "web") window.alert(`${title}\n${reason}`);
      else Alert.alert(title, reason, [{ text: tx("知道了"), style: "cancel" }]);
      return;
    }
    const remove = () => {
      editorDispatch({ type: "SET_PLAYING", payload: false });
      dispatch({ type: "DELETE_FORMATION", payload: target.formationId });
      // 加它时让出过时间的那个队形，结束跟着改回来：说一声，不然时间条上它自己变长了。
      const returned = timeGivenBack(timeline, formations.filter(item => item !== target), choreo.autoAnalysis?.segments, videoDuration);
      showNotice(tx("已删除“{0}”", displayFormationName(target.name, currentIndex + 1)) +
        (returned ? tx("，{0} 的时间改回来了", formationShortName(returned.name, returned.index)) : ""), historyDepth + 1);
      refusedTime.current = null;
      rememberVideo(neighbour.videoTime);
      navigateToFormation(neighbour, true);
    };
    const message = tx("删除“{0}”（{1}，{2} 人）？删除后可以撤销。", displayFormationName(target.name, currentIndex + 1), formatTimeRange(rangeOf(target).start, rangeOf(target).end), target.dancers.length);
    if (Platform.OS === "web") { if (window.confirm(message)) remove(); }
    else Alert.alert(tx("删除这个队形"), message, [{ text: tx("取消"), style: "cancel" }, { text: tx("删除"), style: "destructive", onPress: remove }]);
  };
  latestActions.current = { add: addFormation, remove: deleteFormation, play: playFormations };
  /**
   * 撤销 / 重做没有让队形增减时说的一句话。只有眼前这个队形的站位变了就不说：舞台上看得见。
   * 变的在别的队形、是时间或名字、或者一次好几个队形，舞台上看不全，要说出动了哪里（盲审第八轮 3.3）。
   */
  const changeNoticeText = (direction: "undo" | "redo", changed: Formation[], next: readonly Formation[]): string | null => {
    const undo = direction === "undo";
    if (changed.length === 0) return null;
    if (changed.length > 1) return undo ? tx("已撤销，{0} 个队形改回去了", changed.length) : tx("已重做，{0} 个队形又改了", changed.length);
    const [target] = changed;
    const here = target.formationId === formationId;
    const old = formations.find(item => item.formationId === target.formationId);
    const part = old ? formationChangePart(old, target) : "places";
    if (here && part === "places") return null;
    const what = { time: tx("时间"), name: tx("名字"), places: tx("站位"), look: tx("舞者的名字或颜色") }[part];
    const nameOf = (formation: Formation) => formationShortName(formation.name, 1 + next.filter(item => item.videoTime < formation.videoTime).length);
    if (here || !currentFormation) return undo ? tx("已撤销“{0}”的{1}", nameOf(target), what) : tx("已重做“{0}”的{1}", nameOf(target), what);
    return undo ? tx("已撤销“{0}”的{1}，“{2}”没动", nameOf(target), what, nameOf(currentFormation))
      : tx("已重做“{0}”的{1}，“{2}”没动", nameOf(target), what, nameOf(currentFormation));
  };
  /**
   * 撤销 / 重做的那一步是在检查页点的「正确」：舞台上一点变化也没有，要说出撤的是什么，
   * 不然像是没撤动，再点一下才撤到自己拖的那一步（盲审第九轮 3.9）。
   */
  const confirmNoticeText = (direction: "undo" | "redo", confirmed: NonNullable<ReturnType<typeof confirmationStep>>, list: readonly Formation[]): string => {
    const undo = direction === "undo";
    if (confirmed.formations.length === 1) {
      const [target] = confirmed.formations;
      const name = formationShortName(target.name, 1 + list.filter(item => item.videoTime < target.videoTime).length);
      return undo ? tx("已撤销“{0}”的确认", name) : tx("已重做“{0}”的确认", name);
    }
    if (confirmed.transitions.length === 1) {
      const [from, to] = [confirmed.transitions[0].fromFormationId, confirmed.transitions[0].toFormationId].map(id => {
        const target = list.find(item => item.formationId === id);
        return target ? formationShortName(target.name, 1 + list.filter(item => item.videoTime < target.videoTime).length) : "";
      });
      if (from && to) return undo ? tx("已撤销“{0}”到“{1}”过渡的确认", from, to) : tx("已重做“{0}”到“{1}”过渡的确认", from, to);
    }
    return undo ? tx("已撤销刚才的确认") : tx("已重做刚才的确认");
  };
  const restoreHistory = (direction: "undo" | "redo") => {
    // 撤销不越过进入本页时的位置：再往前是“采用分析结果”之类不属于本页的操作。
    // 重做也只重做在本页撤销过的（键盘的 Ctrl+Y 也走这里）。
    if (!(direction === "undo" ? undoEnabled : redoEnabled)) return;
    const snapshot = direction === "undo" ? choreo.formationEditHistoryPast.at(-1) : choreo.formationEditHistoryFuture[0];
    if (!snapshot) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    // 上一条提示说的是刚被撤销 / 重做盖过去的那一步（「时间已改为…」刚撤掉还挂着）：收掉，下面有话要说再说。
    clearNotice();
    // 「再点一次就不改了」也收掉：起止可能正好被换掉，框里已经是真正的时间。
    if (problem?.passing || problem?.leaving) setProblem(null);
    dispatch({ type: direction === "undo" ? "UNDO_FORMATION_EDIT" : "REDO_FORMATION_EDIT" });
    const now = takeFormationEditSnapshot(choreo);
    const undo = direction === "undo";
    const confirmed = undo ? confirmationStep(snapshot, now) : confirmationStep(now, snapshot);
    if (confirmed) {
      // 检查页点一下「正确」记两步：队形一步、走进它的过渡一步。按一下算一步，在这里也一起退、一起重做，只说队形那一句。
      const beyond = undo ? (historyDepth - 1 > session.historyFloor ? choreo.formationEditHistoryPast.at(-2) : undefined)
        : (redoDepth - 1 > session.redoFloor ? choreo.formationEditHistoryFuture[1] : undefined);
      // 重新识别的卡片 ID 可以和现有作品相同。两份结果各点了一次，不能只按终点把它们合成一步。
      const other = beyond && beyond.previewOnly === snapshot.previewOnly
        ? (undo ? confirmationStep(beyond, snapshot) : confirmationStep(snapshot, beyond)) : null;
      const [formationStep, transitionStep] = undo ? [other, confirmed] : [confirmed, other];
      const together = formationStep?.formations.length === 1 && transitionStep?.formations.length === 0 && transitionStep.transitions.length === 1
        && transitionStep.transitions[0].toFormationId === formationStep.formations[0].formationId;
      if (together) dispatch({ type: undo ? "UNDO_FORMATION_EDIT" : "REDO_FORMATION_EDIT" });
      // 只是确认，没有哪个队形的站位变了：人留在眼前的队形，视频也不动。
      const list = snapshot.previewOnly ? snapshot.analysisPreview?.formations ?? [] : snapshot.formations;
      showNotice(confirmNoticeText(direction, together ? formationStep : confirmed, list), undo ? undefined : historyDepth + (together ? 2 : 1));
      if (snapshot.selectedFormationId !== currentFormation.formationId) dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: currentFormation.formationId });
      return;
    }
    const { removed, restored, changed, landing } = formationHistoryStep(direction, formations, snapshot, formationId);
    // 这一步让队形没了或回来了，要说出是哪个：不说的话用户只看到舞台变了，以为是眼前的队形被改坏了（2026-12-23 盲审 3.3）。
    if (removed.length + restored.length > 0) {
      const name = restored.length ? displayFormationNameIn(restored[0], snapshot.formations) : displayFormationNameIn(removed[0], formations);
      const text = removed.length + restored.length > 1
        ? (undo ? tx("已撤销，队形少了 {0} 个，多了 {1} 个", removed.length, restored.length) : tx("已重做，队形少了 {0} 个，多了 {1} 个", removed.length, restored.length))
        : restored.length
          ? (undo ? tx("已撤销，“{0}”回来了", name) : tx("已重做，“{0}”回来了", name))
          : (undo ? tx("已撤销，“{0}”删掉了", name) : tx("已重做，“{0}”删掉了", name));
      // 重做出来的可以在横幅上直接撤销；撤销出来的不带这个按钮，再点一次撤销撤的是更早的一步。
      showNotice(text, undo ? undefined : historyDepth + 1);
    } else {
      const text = changeNoticeText(direction, changed, snapshot.formations);
      if (text) showNotice(text, direction === "undo" ? undefined : historyDepth + 1);
    }
    if (!landing) { router.dismissTo("/editor"); return; }
    // 和 navigateToFormation 一样先记下：页面参数晚一拍才到，这一拍里不把选中的队形改回去，也不拆掉舞台和队形条
    //（拆掉重来，队形条从头排起，自动滚到当前队形的那一下也早过了：盲审第八轮 3.15）。
    if (landing.formationId !== formationId) pendingSwitch.current = landing.formationId;
    synchronizedFormationId.current = landing.formationId;
    // 视频和眼前的队形要对得上。撤掉的那一步挪过视频、之后没人动它：放回做之前停的地方。
    // 不然的话，已经停在这个队形里就不动它（人自己拖到那儿的），不在才带到它的那一刻。
    const playhead = editorStateRef.current.currentTime;
    const moved = undo ? session.videoMoves.get(snapshot.formations) : undefined;
    session.videoMoves.delete(snapshot.formations);
    const block = buildFormationTimeline(snapshot.formations, snapshot.autoAnalysis?.segments, videoDuration).find(item => item.formationId === landing.formationId);
    const inside = block !== undefined && playhead >= block.start - SAME_MOMENT && playhead <= block.end + SAME_MOMENT;
    const back = moved?.formationId === landing.formationId && Math.abs(playhead - moved.to) <= SAME_MOMENT ? moved.from : inside ? playhead : landing.videoTime;
    if (!undo) rememberVideo(back);
    if (back !== playhead) editorDispatch({ type: "SET_CURRENT_TIME", payload: back });
    // reducer 把「选中的队形」恢复成了快照里记的那个；停的不是它时当场改过来，否则舞台先被卸掉，等下一轮同步才装回来。
    if (landing.formationId !== snapshot.selectedFormationId) dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: landing.formationId });
    openFormationRoute(landing.formationId);
  };

  /**
   * 撤销、重做的按钮和键盘。框里写了数还没落定时，这一下撤的就是那个数：框收起来，别的都不动，再按一下才撤上一步。
   * 以前点得快，先撤掉的是刚拖好的位置，接着这个数又存成新的一步、把「重做」清空，拖的位置找不回来；按得久一点，撤的是刚存下的时间
   *（盲审第十轮复查 1.2：同一个动作两种结果）。
   * named：按的那个「撤销」写明了撤的是什么（提示条上的、换摆法条上「原来的」），撤的就是它，框里写着的数留着不动。
   */
  const stepHistory = (direction: "undo" | "redo", named = false) => {
    if (!(named && timeTyped)) {
      focusedTimeField.current = null;
      startTimeRef.current?.blur?.();
      endTimeRef.current?.blur?.();
      setTimeDraft(null);
      setTimeOpenFor(null);
    }
    // 离开时间框的那一下还在等着存：不停掉它，撤完以后这个数又存成新的一步。
    if (leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
    if (timeTyped && !named) { setProblem(null); return; }
    restoreHistory(direction);
  };

  if (!currentFormation) return <SafeAreaView style={styles.root}>
    <View style={styles.invalidState}><Text style={styles.title}>{tx("队形不存在")}</Text>
      <PressableScale accessibilityRole="button" accessibilityLabel={tx("返回")} onPress={goBack} style={styles.button}><Text style={styles.text}>{tx("返回")}</Text></PressableScale>
    </View>
  </SafeAreaView>;

  const holdTimePress = { onPressIn: () => { holdTimeRef.current = true; }, onPressOut: () => { holdTimeRef.current = false; } };
  // 横屏大屏：左卡片（这个队形 + 视频 + 全部队形）| 舞台画布 | 工具竖栏。其余（手机、竖着的 iPad）上下排，和以前一样。
  const { sideBySide: side, compactSplit } = layout;
  // 键盘开着时点队形条和队形列表，第一下就算点到（handled）：不然那一下只收键盘，填错的时间先被当成「点了别处」丢掉。
  const formationStrip = side && !compactSplit ? null : <ScrollView ref={stripRef} horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
    {formations.map((formation, index) => <PressableScale key={formation.formationId} accessibilityRole="button" accessibilityLabel={tx("切换到队形 {0}：{1}", index + 1, displayFormationName(formation.name, index + 1))} accessibilityState={{ selected: formation.formationId === formationId }}
      {...holdTimePress} onPress={() => navigateToFormation(formation)} style={[styles.pill, formation.formationId === formationId && styles.pillSelected]}>
      <Text numberOfLines={1} style={[styles.pillText, formation.formationId === formationId && styles.pillTextSelected]}>{numberedFormationName(formation.name, index + 1) || tx("队形 {0}", index + 1)}</Text>
    </PressableScale>)}
  </ScrollView>;
  const formationList = compactSplit ? formationStrip : side ? <View testID="formation-side-list" style={styles.list}>
    <Text style={styles.listTitle}>{tx("全部队形 ·")} {formations.length}</Text>
    <ScrollView ref={listRef} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.listScroll} contentContainerStyle={styles.listContent}>
      {formations.map((formation, index) => {
        const selected = formation.formationId === formationId;
        return <PressableScale key={formation.formationId} accessibilityRole="button" accessibilityLabel={tx("切换到队形 {0}：{1}", index + 1, displayFormationName(formation.name, index + 1))} accessibilityState={{ selected }}
          {...holdTimePress} onPress={() => navigateToFormation(formation)} style={[styles.listRow, selected && styles.listRowSelected]}>
          <Text style={[styles.listIndex, selected && styles.listTextSelected]}>{index + 1}</Text>
          <Text numberOfLines={1} style={[styles.listName, selected && styles.listTextSelected]}>{displayFormationName(formation.name, index + 1).replace(/^(?:队形|Formation) \d+ · /, "") || tx("队形 {0}", index + 1)}</Text>
          {formation.needsReview ? <View accessibilityLabel={tx("待确认")} style={styles.listPending} /> : null}
          <Text style={[styles.listTime, selected && styles.listTextSelected]}>{formatTimeRange(rangeOf(formation).start, rangeOf(formation).end)}</Text>
        </PressableScale>;
      })}
    </ScrollView>
  </View> : null;
  const noticeUndoable = notice?.undoDepth !== undefined && notice.undoDepth === historyDepth && undoEnabled;
  const videoAspect = choreo.videoInfo?.width && choreo.videoInfo?.height ? choreo.videoInfo.width / choreo.videoInfo.height : 16 / 9;
  const showVideo = videoExpanded && hasVideo;
  // 报错和提示。上下排时浮在舞台上沿（不占排版高度）：以前它们排在名字和时间下面，一出现下面的视频和舞台整体下移，
  // 手指正要点的人挪了位置；没有视频时直接把舞台挤小，SE 上舞台从 321 缩到 279（2026-12-24 盲审第三轮 1.18）。
  // 浮在哪，只有两处，都不盖舞台上的人、不挡按钮：
  // · 改完的结果（提示条）：舞台上方那一行只是一句操作提示时，盖在那一行上（由 FormationEditor 摆），紧挨着舞台；
  //   那一行有按钮（选了人、正在加人）时，盖在这一页标题上。标题只是字，盖几秒不耽误事。
  // · 时间填错的报错：一律盖在标题上，就在时间那一行的正上方（以前和提示条一起浮在舞台上方，离时间框隔着一个视频）。
  // 标题上一次只放一条：两条都有时放提示条（刚做的事），它走了报错还在。
  // 走过的弯路：浮在名字和时间那一条的下沿，盖住「N 人已选」和它的按钮、有视频时盖住参考视频里后排的人（盲审第四轮 1.14 / 2.15 / 3.11）；
  // 落到舞台上沿，小手机上舞台只有 160 点高，后排圆点的上半边被盖住（盲审第五轮 1.6 和它的复查）。
  // 左右并排时它们在左栏里，本来就不影响舞台，照旧排在名字和时间下面。
  const floatNotices = !side || compactSplit;
  type NoticePlace = "side" | "row" | "header";
  const noticeAlive = Boolean(notice && !noticeStale);
  const noticeInHeader = floatNotices && stageRowBusy && noticeAlive;
  const errorInHeader = floatNotices && Boolean(timeError) && !noticeInHeader;
  const errorNode = (place: NoticePlace) => timeError ? <Text accessibilityRole="alert" style={place === "side" ? styles.timeError : [styles.timeError, styles.timeErrorFloating, styles.timeErrorInHeader]}>{timeError}</Text> : null;
  const noticeNode = (place: NoticePlace) => notice && !noticeStale ? <FadeInView key={notice.id} offset={-6} style={[styles.notice, place === "row" && styles.noticeOnRow, place === "header" && styles.noticeInHeader]}>
    {notice.info ? <Feather name="info" size={14} color={STUDIO_COLORS.muted} /> : <Feather name="check-circle" size={14} color={STUDIO_COLORS.success} />}
    {/* 最长的那几句（翻转后两人叠在一起、加在别的队形后面又挪了它的结束）在小手机上和 iPad 左栏里要三行：舞台上方那一行里上下留白收窄，三行也只比那一行高一点，不挡舞台里的字。 */}
    <Text accessibilityLiveRegion="polite" numberOfLines={3} style={[styles.noticeText, place === "row" && styles.noticeTextOnRow, place === "header" && styles.noticeTextInHeader]}>{notice.text}</Text>
    {noticeUndoable && <PressableScale accessibilityRole="button" accessibilityLabel={tx("撤销这次修改")} {...holdTimePress} onPress={() => stepHistory("undo", true)} style={styles.noticeUndo}><Text style={styles.applyText}>{tx("撤销")}</Text></PressableScale>}
  </FadeInView> : null;
  const sideWidth = compactSplit ? Math.max(COMPACT_VIDEO_WIDTH, Math.min(SIDE_PANEL_MIN, layout.width - COMPACT_WORKSPACE_WIDTH))
    : Math.round(Math.min(SIDE_PANEL_MAX, Math.max(SIDE_PANEL_MIN, layout.width * SIDE_PANEL_SHARE)));
  // 手机（上下排的窄窗口）：视频按窗口高度给两档，点「放大」时把队形名和时间两行收起来、高度让给视频，舞台大小不变。
  const regularVideo = Math.round(Math.min(layout.width / videoAspect, layout.height * REGULAR_VIDEO_HEIGHT_SHARE));
  const regularTop = EDITOR_HEADER_HEIGHT + 98 + (showVideo ? 62 + regularVideo : 0);
  const phone = !side && (!layout.regular || layout.height < regularTop + STACK_EDITOR_MIN_HEIGHT);
  const phoneVideo = phoneEditorVideoHeights(layout.width, layout.height, videoAspect);
  const canEnlargeVideo = phone && showVideo && phoneVideo.large - phoneVideo.standard >= 24;
  const videoEnlarged = canEnlargeVideo && videoLarge;
  // 手机：名字、时间、添加、删除排成一行；时间平时只是个小按钮。平板和并排时地方够，时间照旧单独一行。
  const compactMeta = phone || compactSplit;
  // 紧凑侧栏也可能只有 320 宽。用「0:00 到 0:07」留出完整的取消按钮，读屏名保留。
  const narrowTimeRow = compactMeta && (side ? sideWidth : layout.width) < 360;
  const timeOpen = compactMeta && timeOpenFor === currentFormation.formationId;
  const timeField = (field: "start" | "end") => {
    const first = field === "start";
    return <View style={styles.timeField}>
      {(!first || !narrowTimeRow) && <Text style={styles.timeFieldLabel}>{first ? tx("从") : tx("到")}</Text>}
      <TextInput ref={first ? startTimeRef : endTimeRef} accessibilityLabel={first ? tx("队形开始时间（分:秒）") : tx("队形结束时间（分:秒）")}
        keyboardType="numbers-and-punctuation" returnKeyType="done" submitBehavior="submit"
        value={first ? startInput : endInput} onChangeText={text => setRangeInput(field, text)} onSubmitEditing={submitFormationRange}
        autoFocus={compactMeta && first} onFocus={() => onTimeFieldFocus(field)} onBlur={onTimeFieldBlur} selectTextOnFocus style={styles.timeInput} />
      {hasVideo && <PressableScale accessibilityRole="button" accessibilityLabel={first ? tx("开始取视频此刻") : tx("结束取视频此刻")}
        accessibilityHint={first ? tx("把这个队形的开始改成视频现在停的位置") : tx("把这个队形的结束改成视频现在停的位置")}
        hitSlop={{ top: 0, bottom: 0, left: 0, right: 4 }} {...holdTimePress}
        onPress={() => applyFormationRange({ field, time: snapToTenth(editorStateRef.current.currentTime, videoDuration) })} style={styles.takeNow}>
        <Text style={styles.takeNowText}>{tx("此刻")}</Text>
      </PressableScale>}
    </View>;
  };
  const typedEnd = typedTime(endInput, range.end);
  const extension = timeTyped && !choreo.videoInfo && !choreo.videoMetadata && !choreo.autoAnalysis &&
    typedTime(startInput, range.start) === range.start && typedEnd !== null
    ? { formationId: currentFormation.formationId, startTime: range.start, endTime: typedEnd } : null;
  const shift = extension && planManualExtension(choreo.choreography.formations, extension);
  const offerShift = () => {
    if (!shift || !extension) return;
    // 网页轻点顺延时，输入框可能先失焦。不能在弹窗期间或取消后把它当成单卡提交。
    if (leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
    const title = tx("顺延后续队形");
    const message = tx("后面 {0} 个队形各推迟 {1} 秒。下一个从 {2} 开始，最后一个从 {3} 开始。可一次撤销。",
      shift.count, round2(shift.delta), clockLabel(shift.first), clockLabel(shift.last));
    const finish = (confirmed: boolean) => {
      const latest = latestRange.current;
      if (latest.choreo.choreography.formations !== choreo.choreography.formations || latest.currentFormation !== currentFormation ||
          latest.timeDraft !== timeDraft || latest.choreo.videoInfo || latest.choreo.videoMetadata || latest.choreo.autoAnalysis) return;
      setTimeDraft(null);
      setTimeError("");
      focusedTimeField.current = null;
      if (!confirmed) return;
      dispatch({ type: "SET_FORMATION_RANGE", payload: extension, shiftFollowing: choreo.choreography.formations });
      setTimeOpenFor(null);
      editorDispatch({ type: "SET_PLAYING", payload: false });
      editorDispatch({ type: "SET_CURRENT_TIME", payload: extension.endTime });
      showNotice(tx("已顺延后面 {0} 个队形", shift.count));
    };
    if (Platform.OS === "web") finish(window.confirm(title + "\n" + message));
    else Alert.alert(title, message, [{ text: tx("不改了"), style: "cancel", onPress: () => finish(false) }, { text: tx("顺延"), onPress: () => finish(true) }]);
  };
  const timeControls = <>
    {timeField("start")}
    {timeField("end")}
    {shift && <PressableScale accessibilityRole="button" accessibilityLabel={tx("顺延后续队形")} {...holdTimePress}
      onPressIn={() => {
        holdTimePress.onPressIn();
        if (leaveTimeTimer.current) { clearTimeout(leaveTimeTimer.current); leaveTimeTimer.current = null; }
      }} onPress={offerShift} style={styles.takeNow}>
      <Text style={styles.takeNowText}>{tx("顺延")}</Text>
    </PressableScale>}
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("确定队形时间")} {...holdTimePress} onPress={submitFormationRange} style={styles.applyButton}><Text style={styles.applyText}>{tx("确定")}</Text></PressableScale>
  </>;
  // 左栏里视频铺满卡片宽度（竖拍的视频按高度封顶）；竖着的 iPad 视频放大一些。
  const videoFillHeight = compactSplit ? Math.round(Math.min(sideWidth / videoAspect, Math.max(48, sidePane.height - SIDE_FIXED_HEIGHT))) : side
    ? (sidePane.width > 0 ? Math.round(Math.min(sidePane.width / videoAspect, sidePane.height * SIDE_VIDEO_HEIGHT_SHARE)) : undefined)
    : !phone ? regularVideo
    : videoEnlarged ? phoneVideo.large : phoneVideo.standard;
  // 暂停时把画面放大到舞者所在的那一块：用采用后的识别结果里每一帧的人框；手工项目没有，就不显示这个开关。
  const focusFrames = choreo.autoAnalysis?.frames;
  const dancerFocus = focusFrames?.length && choreo.autoAnalysis?.sampleFps
    ? { frames: focusFrames, sampleFps: choreo.autoAnalysis.sampleFps, enabled: focusDancers, onToggle: toggleFocusDancers } : undefined;
  const videoSizeToggle = canEnlargeVideo ? <PressableScale accessibilityRole="button" accessibilityLabel={videoEnlarged ? tx("缩小视频") : tx("放大视频")}
    accessibilityHint={videoEnlarged ? tx("恢复队形名和时间两行") : tx("把队形名和时间两行收起来，高度让给视频")}
    onPress={toggleVideoLarge} style={styles.videoSizeToggle}>
    <Feather name={videoEnlarged ? "minimize-2" : "maximize-2"} size={15} color="white" />
    <Text style={styles.videoSizeToggleText}>{videoEnlarged ? tx("缩小") : tx("放大")}</Text>
  </PressableScale> : null;
  // timelineEnd：打开排在视频之后的队形时，时间停在那个队形上（回到一览还是它），画面写明视频已放完。
  // 这一页的舞台不跟时间走，所以不接着播（不给 playsTail）：视频放完就停，再点播放从头看。
  const videoPanel = <VideoPanel variant="compact" fillHeight={videoFillHeight && videoFillHeight > 0 ? videoFillHeight : undefined} onRelinkVideo={returnToVideoRelink} mirrored={mirrored} dancerFocus={dancerFocus} compactTrailing={videoSizeToggle} timelineEnd={timelineDuration(timeline, videoDuration)} />;
  // 页面参数还没跟上自己发起的换队形时照样画着（舞台已经是新队形），不拆掉重来。
  const editorInStep = choreo.selectedFormationId === currentFormation.formationId ||
    (pendingSwitch.current !== null && pendingSwitch.current === choreo.selectedFormationId);
  const editorPane = editorInStep && <FormationEditor workspace showToolbar={false} showFooter={false} formationStrip={side ? null : formationStrip} transitionScope={choreo.projectId ?? "unsaved"} projectId={choreo.projectId ?? "unsaved"} onNotice={(text, undoable, mark) => showNotice(text, undoable === "same-step" ? historyDepth : undoable === true ? historyDepth + 1 : undefined, undoable === false || mark === "info")}
      onStageRowBusy={setStageRowBusy}
      // 「跟视频看」「一览」里开着镜像：这里的舞台和参考视频也是翻过来的左右，看到往哪边就往哪边拖（盲审第九轮 3.6）。
      mirrored={mirrored}
      stageNotices={floatNotices && noticeAlive ? <View testID="formation-floating-notices" pointerEvents="box-none">{noticeNode("row")}</View> : undefined} onVideoPress={hasVideo ? handleVideoDisclosure : undefined} undoEnabled={undoEnabled || timeTyped} redoEnabled={redoEnabled}
      onUndo={() => stepHistory("undo")} onRedo={() => stepHistory("redo")} onUndoArrangement={() => stepHistory("undo", true)} historyPress={holdTimePress}
      onPreviousFormation={currentIndex > 0 ? () => navigateToFormation(formations[currentIndex - 1]) : undefined}
      onNextFormation={currentIndex < formations.length - 1 ? () => navigateToFormation(formations[currentIndex + 1]) : undefined} />;

  return <SafeAreaView style={styles.root}>
    {projectActions.saveConflict && <ProjectChangeDialog actions={projectActions} />}
    <View style={styles.header}>
      <PressableScale accessibilityRole="button" accessibilityLabel={tx("返回")} {...holdTimePress} pressedScale={0.92} style={styles.button} onPress={goBack}><Feather name="arrow-left" size={25} color="white" /></PressableScale>
      <View style={styles.titleBlock}>
        {/* 报错盖在标题上、自己不挡手指（下面是别的按钮）：这时点它不能点到底下的作品名，看不见的输入框会接着收字。 */}
        <View pointerEvents={errorInHeader ? "none" : "auto"} style={styles.titleLine}><ProjectTitle edit={titleEdit} centered /></View>
        {/* 正在改作品名时输入框占满标题栏：下面这一行先让开，不然输入框的上边会顶出屏幕。 */}
        {titleEdit.draft !== null || projectActions.saveConflict ? null : projectActions.saveStatus === "error"
          ? <PressableScale accessibilityRole="button" accessibilityLabel={tx("未能保存到本机，点此重试")} hitSlop={8} onPress={() => void projectActions.save()}>
            <Text accessibilityLiveRegion="polite" style={[styles.saveStatus, styles.saveError]}>{tx("未能保存 · 点此重试")}</Text>
          </PressableScale>
          : <Text accessibilityLiveRegion="polite" style={styles.saveStatus}>{({ idle: tx("队形 {0} / {1}", currentIndex + 1, formations.length), saving: tx("保存中…"), saved: tx("已自动保存到本机") })[projectActions.saveStatus]}</Text>}
        {noticeInHeader || errorInHeader ? <View testID="formation-header-notices" pointerEvents={noticeInHeader ? "auto" : "none"} style={styles.headerNotices}>{noticeInHeader ? noticeNode("header") : errorNode("header")}</View> : null}
      </View>
      {!hasVideo && formations.length > 1 && <PressableScale accessibilityRole="button" accessibilityLabel={tx("播放队形")} accessibilityHint={tx("看大家怎么走到这个队形")} style={styles.playButton} {...holdTimePress} onPress={playFormations}>
        <Feather name="play" size={15} color={STUDIO_COLORS.accent} /><Text style={styles.applyText}>{tx("播放")}</Text>
      </PressableScale>}
      {hasVideo && <PressableScale accessibilityRole="button" accessibilityLabel={videoExpanded ? tx("收起视频参考") : tx("展开视频参考")} accessibilityState={{ expanded: videoExpanded }} pressedScale={0.92} style={styles.button} onPress={handleVideoDisclosure}><Feather name={videoExpanded ? "video-off" : "video"} size={21} color={videoExpanded ? STUDIO_COLORS.accent : "white"} /></PressableScale>}
    </View>
    {/* 所有排法用同一套节点，只换方向和样式：旋转、分屏、折叠屏开合时视频播放器和编辑区不重建（播放位置、缩放、选中都还在）。 */}
    <ScrollView testID="formation-editor-content" scrollEnabled={!side || compactSplit} bounces={false} keyboardShouldPersistTaps="handled"
      contentContainerStyle={side ? styles.splitContent : styles.stackContent}>
    <View testID={side ? "formation-editor-split" : undefined} style={compactSplit ? styles.compactSplit : side ? styles.split : styles.stack}>
      <View testID={side ? "formation-side-panel" : undefined} style={side ? [styles.sidePanel, compactSplit && styles.compactPanel, { width: sideWidth }] : styles.stackTop}
        onLayout={event => {
          const { width, height } = event.nativeEvent.layout;
          setSidePane(current => current.width === width && current.height === height ? current : { width, height });
        }}>
        <View testID="formation-meta">
          {/* 手机上放大视频时名字和时间收起来（点「缩小」回来）；报错和提示照常显示。 */}
          {videoEnlarged ? null : <View style={[styles.formationRow, side && styles.formationRowSide, timeOpen && styles.formationRowTime]}>
            {renaming ? <>
              <TextInput accessibilityLabel={tx("队形名称")} value={nameDraft!.text} onChangeText={text => setNameDraft({ formationId: currentFormation.formationId, text })}
                onSubmitEditing={saveFormationName} autoFocus selectTextOnFocus maxLength={40} returnKeyType="done" style={styles.nameInput}
                // 点舞台收起键盘也算保存（审查 C-09）；按下"×"取消时先记一笔，失焦就不存。
                onBlur={() => { if (cancelNameRef.current) { cancelNameRef.current = false; return; } if (nameDraft?.text.trim()) saveFormationName(); }} />
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("保存队形名称")} onPress={saveFormationName} style={styles.applyButton}><Text style={styles.applyText}>{tx("保存")}</Text></PressableScale>
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("取消修改队形名称")} onPressIn={() => { cancelNameRef.current = true; }} onPress={() => { cancelNameRef.current = false; setNameDraft(null); }} pressedScale={0.92} style={styles.button}><Feather name="x" size={20} color={STUDIO_COLORS.muted} /></PressableScale>
            </> : timeOpen ? <>
              {timeControls}
              <View style={styles.rowSpacer} />
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("不改时间了")} {...holdTimePress}
                onPress={() => { setTimeDraft(null); setTimeError(""); setTimeOpenFor(null); }} pressedScale={0.92} style={styles.button}><Feather name="x" size={20} color={STUDIO_COLORS.muted} /></PressableScale>
            </> : <>
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("修改队形名称")} accessibilityHint={tx("当前名称：{0}", shownName)}
                onPress={() => setNameDraft({ formationId: currentFormation.formationId, text: shownName })} style={styles.nameButton}>
                <Text numberOfLines={1} style={styles.nameText}>{numberedFormationName(currentFormation.name, currentIndex + 1) || tx("队形 {0}", currentIndex + 1)}</Text>
                <Feather name="edit-2" size={14} color={STUDIO_COLORS.muted} />
              </PressableScale>
              {compactMeta && <PressableScale accessibilityRole="button" accessibilityLabel={tx("修改队形时间")} accessibilityHint={tx("当前时间：{0}", `${clockLabel(range.start)}–${clockLabel(range.end)}`)}
                onPress={() => { if (problem?.passing) setProblem(null); setTimeOpenFor(currentFormation.formationId); }} style={styles.timeChip}>
                <Feather name="clock" size={14} color={STUDIO_COLORS.muted} /><Text style={styles.timeChipText}>{formatTimeRange(range.start, range.end)}</Text>
              </PressableScale>}
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("添加队形")}
                accessibilityHint={hasVideo ? tx("优先使用视频此刻的可靠站位。时段已占用就加在后面，无法实测时复制最近的队形") : tx("复制当前站位，加在这个队形后面")}
                {...holdTimePress} onPress={addFormation} style={styles.addButton}>
                <Feather name="plus" size={15} color={STUDIO_COLORS.accent} /><Text style={styles.applyText}>{compactMeta ? tx("添加") : tx("添加队形")}</Text>
              </PressableScale>
              <PressableScale accessibilityRole="button" accessibilityLabel={tx("删除这个队形")} {...holdTimePress} onPress={deleteFormation} pressedScale={0.92} style={styles.button}><Feather name="trash-2" size={19} color={STUDIO_COLORS.muted} /></PressableScale>
            </>}
          </View>}
          {videoEnlarged || compactMeta ? null : <View style={[styles.timeRow, side && styles.timeRowSide]}>
            {timeControls}
            <Text style={[styles.timeNote, side && styles.timeNoteSide]}>{hasVideo ? tx("写成 分:秒，或只写秒数；「此刻」取视频现在停的位置") : tx("写成 分:秒，或只写秒数")}</Text>
          </View>}
          {floatNotices ? null : <>{errorNode("side")}{noticeNode("side")}</>}
        </View>
        {showVideo ? <View style={side ? styles.sideVideo : styles.video}>{videoPanel}</View> : null}
        {formationList}
      </View>
      <View style={side ? styles.splitEditor : styles.stackEditor}>{editorPane}</View>
    </View>
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  header: { height: EDITOR_HEADER_HEIGHT, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: STUDIO_COLORS.hairline, paddingHorizontal: 6, zIndex: 1 },
  // 盖在标题上的提示：只占返回和右边按钮中间这一块，底色和页面一样，标题不从提示条四周露出一截。
  headerNotices: { position: "absolute", left: 0, right: 0, top: 0, minHeight: 56, justifyContent: "center", backgroundColor: STUDIO_COLORS.background },
  button: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  // 撑满标题栏的高度（字照旧居中）：盖在标题上的提示从标题栏顶上算起。
  titleLine: { alignSelf: "stretch" },
  titleBlock: { flex: 1, alignItems: "center", alignSelf: "stretch", justifyContent: "center" },
  title: { flex: 1, fontSize: 17, color: STUDIO_COLORS.text, textAlign: "center", fontWeight: "700" },
  text: { fontSize: 15, color: STUDIO_COLORS.text },
  invalidState: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 },
  saveStatus: { color: STUDIO_COLORS.muted, textAlign: "center", fontSize: STUDIO_TYPE.caption, marginTop: 1 },
  saveError: { color: STUDIO_COLORS.error },
  formationRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 12, paddingRight: 4, paddingTop: 6 },
  // 小手机上改时间的一行：英文的「From … to … OK ×」挤一点才放得下，不然「×」被屏幕边切掉一截。
  formationRowTime: { gap: 4, paddingLeft: 8, paddingRight: 0 },
  nameButton: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  nameText: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "700" },
  nameInput: { flex: 1, height: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine, color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "700" },
  playButton: { marginLeft: 6, height: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  addButton: { height: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  rowSpacer: { flex: 1 },
  timeChip: { height: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, borderRadius: 12, backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  timeChipText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingTop: 4 },
  // 一个框：「从 / 到」、时间、「此刻」。两个框加「确定」和「×」要在 375 点宽的手机上排成一行。
  timeField: { flexDirection: "row", alignItems: "center", gap: 3, height: 44, paddingLeft: 8, paddingRight: 2, borderRadius: 12, backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  timeFieldLabel: { color: STUDIO_COLORS.muted, fontSize: 13 },
  timeInput: { width: 54, minHeight: 40, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700", textAlign: "center", fontVariant: ["tabular-nums"] },
  takeNow: { height: 40, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  takeNowText: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "700" },
  applyButton: { minWidth: 52, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12, paddingHorizontal: 10, backgroundColor: STUDIO_COLORS.accentSoft },
  notice: { flexDirection: "row", alignItems: "center", gap: 6, marginHorizontal: 12, marginTop: 6, paddingLeft: 10, paddingRight: 4, minHeight: 36, borderRadius: 10, backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  noticeText: { flex: 1, color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 16, paddingVertical: 4 },
  // 宽窗口（平板竖着）上标题栏有七八百点宽：提示条不跟着拉满，否则那句话在最左、「撤销」在最右，离得太远。
  noticeInHeader: { marginHorizontal: 0, marginTop: 0, width: "100%", maxWidth: 440, alignSelf: "center" },
  noticeTextInHeader: { paddingVertical: 2 },
  noticeTextOnRow: { paddingVertical: 1 },
  // 盖在舞台上方那一行上时由那一层上下居中，自己不再留上边距（留着会往下压到舞台框上沿 4 点）。
  noticeOnRow: { marginTop: 0 },
  noticeUndo: { minWidth: 52, minHeight: 44, alignItems: "center", justifyContent: "center" },
  applyText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "700" },
  timeNote: { flex: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  timeError: { color: STUDIO_COLORS.error, fontSize: 12, paddingHorizontal: 12, paddingTop: 6 },
  timeErrorFloating: { marginHorizontal: 12, marginTop: 6, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 10, backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.errorLine, overflow: "hidden" },
  // 行高写死 16：三行正好是标题栏的高度（56）。不写的话网页上一行 18，三行就比标题栏高出 7 点，压到下面那一行的上边缘。
  // 报错只是一句话，不接手指（见用它的地方的 pointerEvents）：万一名字长到四行，下面那一行的按钮照样点得到。
  timeErrorInHeader: { marginHorizontal: 0, marginTop: 0, paddingVertical: 4, lineHeight: 16, width: "100%", maxWidth: 440, alignSelf: "center" },
  video: { flexShrink: 0, marginTop: 6 },
  videoSizeToggle: { height: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.10)" },
  videoSizeToggleText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  stackContent: { flexGrow: 1 },
  splitContent: { flex: 1 },
  stack: { flexGrow: 1 },
  // zIndex：浮着的提示会伸到下面的舞台上沿，这一块要画在舞台那一块的上面。
  stackTop: { flexShrink: 0, zIndex: 2 },
  stackEditor: { flex: 1, minHeight: STACK_EDITOR_MIN_HEIGHT },
  // 横屏大屏：左卡片和右边的舞台画布从同一条线开始、到同一条线结束。
  split: { flex: 1, minHeight: 0, flexDirection: "row", gap: 12, paddingTop: 12, paddingLeft: 12 },
  compactSplit: { flex: 1, minHeight: COMPACT_EDITOR_MIN_HEIGHT, flexDirection: "row" },
  compactPanel: { marginBottom: 0, borderRadius: 0 },
  sidePanel: { flexShrink: 0, minHeight: 0, marginBottom: 12, borderRadius: 18, overflow: "hidden", backgroundColor: STUDIO_COLORS.surface, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  splitEditor: { flex: 1, minWidth: 0 },
  formationRowSide: { paddingTop: 8, paddingLeft: 14 },
  timeRowSide: { flexWrap: "wrap", paddingHorizontal: 14, paddingBottom: 10, rowGap: 4 },
  timeNoteSide: { flexBasis: "100%", paddingLeft: 2 },
  sideVideo: { flexShrink: 0, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: STUDIO_COLORS.hairline },
  list: { flex: 1, minHeight: 0, paddingTop: 10 },
  listTitle: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700", paddingHorizontal: 16, paddingBottom: 6 },
  listScroll: { flex: 1 },
  listContent: { paddingHorizontal: 8, paddingBottom: 8 },
  listRow: { height: LIST_ROW_HEIGHT, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, borderRadius: 12 },
  listRowSelected: { backgroundColor: STUDIO_COLORS.accentFill },
  listIndex: { width: 24, color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700", textAlign: "right", fontVariant: ["tabular-nums"] },
  listName: { flex: 1, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "600" },
  listPending: { width: 8, height: 8, borderRadius: 4, backgroundColor: STUDIO_COLORS.warning },
  listTime: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  listTextSelected: { color: STUDIO_COLORS.onAccent },
  strip: { flexGrow: 0, marginVertical: 8 },
  stripContent: { paddingHorizontal: 12, gap: 8 },
  pill: { width: 108, minHeight: 44, borderRadius: 22, backgroundColor: STUDIO_COLORS.raised, borderWidth: 1, borderColor: STUDIO_COLORS.hairline, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4, paddingHorizontal: 10 },
  pillSelected: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  pillText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "600", flexShrink: 1 },
  pillTextSelected: { color: STUDIO_COLORS.onAccent },
});
