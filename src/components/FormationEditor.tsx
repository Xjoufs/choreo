import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  PanResponder,
  Platform,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewInstance,
} from "react-native";
import { getFormationStageSize, WORKSPACE_GRID_DIVISIONS, WORKSPACE_STAGE_ASPECT, nearestDancerGap, workspaceMarkerScale } from "./formationStageSizing";
import { DOT_RADIUS, WORKSPACE_DOT_RADIUS } from "./stageMarks";
import Svg, { Circle, G, Line, Rect, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STAGE_COLORS, STUDIO_COLORS, STUDIO_TYPE } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import { cornerIsClear, markerLayers, textWidth } from "./markerLayers";
import { workspaceMarkAt } from "./stageMarks";
import FormationStageBackdrop from "./FormationStageBackdrop";
import { useMirroredFormationEditor } from "../hooks/useMirroredFormationEditor";
import { useFormationRefit, type RefitSession } from "../hooks/useFormationRefit";
import { ALL_PROJECTS, useProjectViewFlag } from "../hooks/useProjectViewFlag";
import RefitBar, { refitOptionLabel } from "./RefitBar";
import type { RefitScope } from "../cv/formationRefit";
import { backToFront, dancerUnder, withPositionDoubts } from "../cv/viewOptions";
import FadeInView from "./motion/FadeInView";
import PressableScale from "./motion/PressableScale";
import { useTweenedDancers } from "./motion/useTweenedDancers";
import { DANCER_COLOR_PALETTE, dancerDisplayColor, dancerInkColor } from "../utils/dancerAppearance";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { workspaceLayout } from "../utils/screenLayout";
import { subscribePencilGestures } from "../native/pencil";
import {
  createPenTracker,
  kindAt,
  notePointer,
  penActive,
  PEN_HIT_RADIUS,
  pickPenTouch,
  pointerKind,
  type PointerKind,
  type PointerPhase,
} from "./stagePen";
import { tx, txList, txMark } from "../i18n/tx";
import { displayShapeLabel } from "../text/displayNames";
import { callDancers, NO_DANCER_NAMES } from "../text/dancerNames";
import { describeRefit } from "../text/refitNoticeText";
import { presetPlacement, type FormationPreset } from "../cv/formationPresets";
import { tidiedAtOwnSize } from "../cv/recognisedSize";
import { MOVE_EPSILON } from "../cv/formationTimeline";
import { MAX_TEMPLATE_PEOPLE, mirroredVariantLabel } from "../cv/formationTemplates";
import BottomSheet, { SheetActions, sheetStyles } from "./BottomSheet";
import { clampStagePan, zoomOutPan } from "./stagePan";

/* ─── 常量 ──────────────────────────────────────────────── */

/** 点击/触摸舞者点位的判定阈值（viewBox 坐标单位） */
const HIT_THRESHOLD = 6;
/** 两个人的位置差不到这么多（舞台格）就算叠在一起：圆点几乎完全盖住，看起来像少了一个人。 */
const STACKED_DISTANCE = 2.5;
/** 长按判定时间（ms） */
const LONG_PRESS_DELAY = 600;
/** 判定为拖拽的最小移动距离（viewBox 坐标单位） */
const DRAG_THRESHOLD = 1.5;
/** 一次触摸里用得到的位置字段（GestureResponderEvent.nativeEvent 和其中 touches 的每一项都有）。 */
interface StageTouchPoint {
  pageX: number;
  pageY: number;
  locationX: number;
  locationY: number;
  identifier?: number | string;
  clientX?: number;
  clientY?: number;
}

/** 舞台上的指针事件（W3C Pointer Events）里用得到的字段。 */
interface StagePointerEvent {
  nativeEvent: {
    pointerId: number;
    pointerType?: string;
    pageX?: number;
    pageY?: number;
    clientX?: number;
    clientY?: number;
    offsetX?: number;
    offsetY?: number;
    buttons?: number;
  };
}

/* ─── 组件 ──────────────────────────────────────────────── */

interface FormationEditorProps {
  showToolbar?: boolean;
  showFooter?: boolean;
  workspace?: boolean;
  formationStrip?: React.ReactNode;
  onVideoPress?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** 换摆法条上「原来的」：撤的一定是换摆法那一步，外层还有没落定的东西也不先撤那个。不给就用 onUndo。 */
  onUndoArrangement?: () => void;
  /** 手指按着撤销、重做、「原来的」的这一会儿告诉外层：网页上时间框会先失去光标，框里的数不能抢在前面存下。 */
  historyPress?: { onPressIn: () => void; onPressOut: () => void };
  /** 由外层决定撤销是否可用（编辑页不让撤销越过进入本页时的历史位置）；不传时按历史是否为空。 */
  undoEnabled?: boolean;
  redoEnabled?: boolean;
  onPreviousFormation?: () => void;
  onNextFormation?: () => void;
  /** Dancers animate from the last stage shown in the same scope (project), even across remounts. */
  transitionScope?: string;
  /** 「对齐网格」「显示上一队形」这几个开关按作品记在本机，离开再进来照旧。 */
  projectId: string;
  /**
   * 整队操作的结果提示（编辑页的提示条）；undoable 时提示条带「撤销」。
   * "same-step"：这次改动换掉了上一步的结果（增减人 / 换摆法之后再换一种、改范围），撤销仍是那一步。
   * "done"：做成了，但没有可撤销的一步；false：没做，text 说的是为什么。
   * 提示条前面的绿勾只给真的做成了的（盲审第十轮 2.5）：没做的是中性的 info；做了但有要留神的，mark 传 "info"。
   */
  onNotice?: (text: string, undoable: boolean | "same-step" | "done", mark?: "info") => void;
  /**
   * 舞台上方那一行这会儿有没有按钮或要看完的话（选了人、正在加人、刚冒出一句说明）。
   * 有的时候这一行不能被盖，舞台也不能被盖：外层据此把提示条挪到自己的标题栏里。
   */
  onStageRowBusy?: (busy: boolean) => void;
  /** 这个作品开着「镜像」：舞台左右翻过来，摸到的也是翻过来的左右；存下来的站位不变。 */
  mirrored?: boolean;
  /**
   * 浮在舞台上方那一行上的提示条（外层给内容）；那一行有按钮时这里不画（见 onStageRowBusy）。
   * 来历：放在舞台这一块里、「N 人已选」那一行下面：
   * 以前由外层浮在这一栏最上面，正好盖住「N 人已选」和改名、换色、去掉那几个按钮；有视频时盖住参考视频里后排的人（盲审第四轮 1.14 / 2.15 / 3.11）。
   */
  stageNotices?: React.ReactNode;
}

/** 一组人一起平移时，把位移收到「谁都不出舞台」为止（舞台坐标 0–100）。本来就在舞台外的人不卡住别人。 */
function keepGroupOnStage(group: FormationDancer[], dx: number, dy: number): [number, number] {
  const limit = (delta: number, values: number[]) => {
    const inside = values.filter(v => v >= 0 && v <= 100);
    if (!inside.length) return delta;
    return Math.max(-Math.min(...inside), Math.min(100 - Math.max(...inside), delta));
  };
  return [limit(dx, group.map(d => d.x)), limit(dy, group.map(d => d.y))];
}

const GRID_CELL = 100 / WORKSPACE_GRID_DIVISIONS;
/**
 * 对齐网格：手指按住的那个人落到格线交点上，整组跟着他走同样的距离。
 * 几个人一起拖时，差得不到半格的那个方向不动（两个方向都不到半格时，挪得多的那个方向照样对齐）。
 */
function snapDrag(held: FormationDancer, group: boolean, dx: number, dy: number): [number, number] {
  const toLine = (from: number, delta: number) => Math.round((from + delta) / GRID_CELL) * GRID_CELL - from;
  const still = (delta: number, other: number) => group && Math.abs(delta) < GRID_CELL / 2 && Math.abs(delta) < Math.abs(other);
  return [still(dx, dy) ? 0 : toLine(held.x, dx), still(dy, dx) ? 0 : toLine(held.y, dy)];
}
/**
 * 「位置」面板上微调一下挪半格，按着不放就半格半格地一直走（盲审第十轮 1.15、2.23）。
 * 以前一下是 0.5 个舞台单位，只有一格的二十分之一，按住也不接着走。
 * 按住 NUDGE_HOLD_MS 才开始连着走，普通点一下不会多走；每 NUDGE_REPEAT_MS 走半格，看着格子数得过来、想停就停得住
 *（一秒走十几下的话，不到两秒就从台这边冲到那边）。
 */
const NUDGE_STEP = GRID_CELL / 2;
const NUDGE_HOLD_MS = 300;
const NUDGE_REPEAT_MS = 200;
/** 这几个人一起往这边挪半格；到了台边就停在边上，一点都挪不动（或者人已经在台外、还要往外）时是 null。 */
function nudged(people: FormationDancer[], toX: number, toY: number): FormationDancer[] | null {
  const [dx, dy] = keepGroupOnStage(people, toX * NUDGE_STEP, toY * NUDGE_STEP);
  const outside = (value: number) => Math.max(0, -value, value - 100);
  if (Math.abs(dx) + Math.abs(dy) < 0.01 || people.some(d => outside(d.x + dx) + outside(d.y + dy) > outside(d.x) + outside(d.y) + 0.01)) return null;
  return people.map(d => ({ ...d, x: d.x + dx, y: d.y + dy }));
}
/**
 * 一个人站在哪，按台上画的格子说。以前写「X 29.95 · Y 29.95」，没有单位，也和台上的格子对不上（盲审第十轮 2.23）。
 * spot 是眼前的位置：开着镜像时左右跟着看到的走。
 */
function stageSpotText(spot: { x: number; y: number }): { across: string; depth: string } {
  const cells = (distance: number) => Math.round(Math.abs(distance) / GRID_CELL * 10) / 10;
  const side = cells(spot.x - 50);
  const front = cells(100 - spot.y);
  return {
    across: side === 0 ? tx("在中线上") : spot.x < 50 ? tx("中线左边 {0} 格", side) : tx("中线右边 {0} 格", side),
    depth: front === 0 ? tx("在前沿上") : tx("离前沿 {0} 格", front),
  };
}
/** 这一页怎么称呼一个人：和检查页、一览一样写「大伟（4 号）」（盲审第十轮复查 5.8）。"?"位的 id 只是占位，不能露出来（cards-snap 设计稿第六节）。 */
function dancerLabel(d: Pick<FormationDancer, "id" | "name" | "unidentified">): string {
  const named = d.name.trim() && d.name.trim() !== String(d.id);
  return d.unidentified ? tx("\"?\"") : callDancers([d.id], named ? new Map([[d.id, d.name.trim()]]) : NO_DANCER_NAMES);
}
/** 一次去掉的几个人怎么称呼：都写出来，超过三个写前两个和总数。以前只写「2 人」，多去掉了一个也看不出来（盲审第十轮图 25）。 */
function peopleLabel(people: readonly FormationDancer[]): string {
  const names = [...people].sort((a, b) => a.id - b.id).map(dancerLabel);
  return names.length > 3 ? tx("{0}等 {1} 人", txList(names.slice(0, 2)), names.length) : txList(names);
}
/** 舞台上下各留一点边。「舞台后方 / 观众」现在写在舞台里面（贴着上下边），不再在外面各占一行。 */
const STAGE_VERTICAL_MARGIN = 8;

export default function FormationEditor({
  showToolbar = true,
  showFooter = true,
  workspace = false,
  formationStrip,
  onVideoPress,
  onUndo,
  onRedo,
  onUndoArrangement = onUndo,
  historyPress,
  undoEnabled,
  redoEnabled,
  onPreviousFormation,
  onNextFormation,
  transitionScope,
  projectId,
  onNotice,
  onStageRowBusy,
  mirrored = false,
  stageNotices,
}: FormationEditorProps) {
  const stageRef = useRef<ViewInstance | HTMLDivElement | null>(null);
  const { width: windowWidth, height: windowHeight, fontScale = 1 } = useWindowDimensions();
  const stageSize = getFormationStageSize(windowWidth, windowHeight);
  // iPad 等宽窗口：底部工具条放得下全部工具，居中排，不贴左边。
  // 又宽又横着的窗口（iPad 横屏、iPhone Duo 打开后横拿）高度最紧：工具栏改成右侧竖排，把高度让给舞台。
  const { width: availableWidth, regular, sideBySide: toolRail, compactSplit } =
    workspaceLayout(windowWidth, windowHeight, useSafeAreaInsets());

  // 从这里往下，站位说的都是眼前的左右；开着镜像时翻过来、翻回去都在这个 hook 里。
  const editor = useMirroredFormationEditor(stageRef, { onUndo, onRedo }, mirrored);
  // 增减人 / 换摆法后的自动重排（设计稿 dec-delivery 第三节）。
  const refit = useFormationRefit();
  const finishRefitRef = useRef(refit.finish);
  finishRefitRef.current = refit.finish;
  /** 这次重排加的 / 去掉的是谁，换摆法、改范围时的提示还要用。 */
  const refitWho = useRef({ who: "", unknown: false });

  const {
    selectedFormation,
    selectedFormationId,
    canUndo: historyCanUndo,
    canRedo: historyCanRedo,
    stageLayoutRef,
    screenToViewBox,
    addDancer,
    moveDancer,
    updateDancers,
    swapDancers,
    deleteDancer,
    renameDancer,
    setDancerDepthLayer,
    canRevertDancerDepthLayer,
    revertDancerDepthLayer,
    setDancerColor,
    setDancerColors,
    copyFormation,
    undo,
    redo,
  } = editor;

  const canUndo = undoEnabled ?? historyCanUndo;
  const canRedo = redoEnabled ?? historyCanRedo;

  /* ── 本地状态 ────────────────────────────────────────── */

  const [selectedDancerId, setSelectedDancerId] = useState<number | null>(null);
  const [editingDancerId, setEditingDancerId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [nameInputPos, setNameInputPos] = useState({ x: 0, y: 0 });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [tool, setTool] = useState<string | null>(null);
  /** 工具面板横向滚到哪了、能看到多宽、内容多宽：右边还有没露出来的就标一下。 */
  const [panelScroll, setPanelScroll] = useState({ x: 0, view: 0, content: 0 });
  const panelScrollRef = useRef<ScrollViewInstance>(null);
  /** 面板开着的这一回里换过几次工具：0 是刚打开，整块一起出现；换工具时底和边框不动，只有里面的内容淡入。 */
  const panelRef = useRef<{ tool: string | null; swaps: number }>({ tool: null, swaps: 0 });
  if (panelRef.current.tool !== tool) panelRef.current = { tool, swaps: tool && panelRef.current.tool ? panelRef.current.swaps + 1 : 0 };
  const panelSwaps = panelRef.current.swaps;
  // 换一个工具，面板是重新挂上去的（从头排起、内容宽度重新量）：上一个面板的数不留着。
  useEffect(() => { setPanelScroll(current => current.x === 0 && current.content === 0 ? current : { x: 0, view: current.view, content: 0 }); }, [tool]);
  /**
   * 刚「用过」的选中：被拖了一下才选中的那个人、刚自动加进来的那个人，或者刚改完名、改完颜色、交换完位置的那几个人（见 begin）。
   * 这时再点别人是去选下一个人，不是把他加进来；手指一碰舞台这个记号就清掉。
   */
  const usedSelectionRef = useRef<number[] | null>(null);
  /**
   * 现在选中的这几个人是特意凑成一组的：长按框选、「全选」、开着「位置 / 队形 / 翻转」面板时点选（之后加人减人仍算一组）。
   * 只有成组的才一起拖。平常一个一个点出来的不算：点一下 1 号、再点 6 号去拖，多半只想挪 6 号，
   * 以前 1 号也跟着走，把已经站好的人弄歪了（盲审第九轮 3.8）。选空了就不算一组。
   */
  const groupedRef = useRef(false);
  /** 换成选这几个人。grouped：他们是特意凑成一组的。 */
  const select = useCallback((ids: number[], grouped = false) => {
    groupedRef.current = grouped && ids.length > 0;
    setSelectedIds(ids);
  }, []);
  const [adding, setAdding] = useState(false);
  // 提示行里临时顶替常规提示的一句话（例如「已结束添加」），几秒后自己消失。
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFlash = useCallback((text: string) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setFlash(text);
    flashTimer.current = setTimeout(() => { flashTimer.current = null; setFlash(null); }, 4000);
  }, []);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);
  const showFlashRef = useRef(showFlash);
  showFlashRef.current = showFlash;
  // 默认不吸附：识别出来的站位一拖就跳到网格交点上，前后排关系会变。
  const [snap, setSnap] = useProjectViewFlag("snapToGrid", projectId);
  const [gridHidden, setGridHidden] = useProjectViewFlag("gridHidden", projectId);
  const [ghosts, setGhosts] = useProjectViewFlag("ghostPrevious", projectId);
  // 淡色底图显示识别到的原始站位；和「上一队形」二选一（设计稿第四节）。
  const [rawGhost, setRawGhost] = useProjectViewFlag("ghostRaw", projectId);
  const [hapticsOff, setHapticsOff] = useProjectViewFlag("hapticsOff", ALL_PROJECTS);
  const hapticsEnabled = !hapticsOff;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [viewport, setViewport] = useState({ width: windowWidth, height: Math.max(160, windowHeight - 310) });
  const [groupPreview, setGroupPreview] = useState<FormationDancer[] | null>(null);
  const [selectionBox, setSelectionBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const workspaceWidth = Math.max(100, Math.min(availableWidth - 24, viewport.width - 24, (viewport.height - STAGE_VERTICAL_MARGIN) * WORKSPACE_STAGE_ASPECT, 900));
  const pinchRef = useRef<{ distance: number; zoom: number; x: number; y: number; centerX: number; centerY: number; pan: typeof pan; baseWidth: number; baseHeight: number } | null>(null);
  /** 舞台上正接触 / 刚用过的笔、手指和鼠标（见 stagePen.ts）。没有 pointer 事件时一直是空的。 */
  const penRef = useRef(createPenTracker());
  /** 笔或鼠标悬停在舞台上方的位置（0–100）；不悬停时 null。 */
  const [hover, setHover] = useState<{ x: number; y: number; kind: PointerKind } | null>(null);
  /** Pencil 双击 / 捏一下要做的事；每次渲染更新，订阅只建一次。 */
  const pencilActionsRef = useRef<{ tap: () => void; squeeze: () => void }>({ tap: () => {}, squeeze: () => {} });

  const dancers = selectedFormation?.dancers ?? [];
  /**
   * 舞台上方那一行这会儿不只是一句操作提示：有按钮（选了人、正在加人），或刚冒出一句要看完的话。
   * 这时外层的提示条既不盖这一行，也不盖舞台（小手机上舞台只有 160 点高，后排的人会被盖住），由外层挪到标题栏。
   */
  const stageRowBusy = adding || Boolean(flash) || dancers.some(d => selectedIds.includes(d.id));
  /** 外层的提示条正盖着这一行：下面那句先不画，不然两句话的字叠在一起（盲审第九轮 3.24）。 */
  const stageRowCovered = Boolean(stageNotices) && !stageRowBusy;
  const onStageRowBusyRef = useRef(onStageRowBusy);
  onStageRowBusyRef.current = onStageRowBusy;
  useEffect(() => { onStageRowBusyRef.current?.(stageRowBusy); }, [stageRowBusy]);
  // 圆点按存下来的站位定大小（拖动途中不跟着变），挤的队形自动小一点。
  const markerScale = workspaceMarkerScale(workspaceWidth * zoom, nearestDancerGap(dancers));
  const stageDancers = useTweenedDancers(
    // 橙色虚线圈和检查页、跟视频看套同一批人。只在画的这一份上加：dancers 是要存回去的那一份。
    withPositionDoubts({ ...selectedFormation, dancers: dancers.map(d => groupPreview?.find(preview => preview.id === d.id) ?? d) }).dancers,
    // 镜像和不镜像是两幅画：一个翻过来，人直接在那儿，不从对面走过来。
    { animate: workspace && groupPreview === null, scope: transitionScope && `${transitionScope}${mirrored ? ":mirrored" : ""}` },
  );
  const selectedDancer = dancers.find((d) => d.id === selectedDancerId) ?? null;
  /**
   * 颜色面板打开时，选中的人用着、现在的色板里没有的颜色（老作品里的橙、红、黄）：也放一个，不然看不出他现在是什么颜色。
   * 只在开面板、换选人时算：改了颜色它还留在原处，别的色块不跟着挪位置。
   */
  const formerColors = useMemo(
    () => tool === "colors" ? [...new Set(dancers.filter(d => selectedIds.includes(d.id)).map(dancerDisplayColor))].filter(color => !DANCER_COLOR_PALETTE.some(choice => choice.color === color)) : [],
    [tool, selectedIds],
  );

  /** 画在最上面的人：选中的、正拖着的（按下去就选中了）。没选时按谁靠近观众排（backToFront）。 */
  const onTop = useCallback((dancer: FormationDancer) => (workspace ? selectedIds.includes(dancer.id) : dancer.id === selectedDancerId),
    [workspace, selectedIds, selectedDancerId]);

  /* ── 查找附近舞者 ────────────────────────────────────── */

  const findNearestDancer = useCallback(
    /** radius：工作区判定半径（屏幕点），默认 22（手指）；用笔时小一些。 */
    (vx: number, vy: number, radius?: number): FormationDancer | null => {
      const bounds = (stageRef.current as HTMLDivElement | null)?.getBoundingClientRect?.() ?? stageLayoutRef.current;
      const [scaleX, scaleY] = workspace ? [bounds.width / 100, bounds.height / 100] : [1, 1];
      return dancerUnder(backToFront(dancers, onTop), (d) => Math.hypot((d.x - vx) * scaleX, (d.y - vy) * scaleY),
        workspace ? WORKSPACE_DOT_RADIUS * markerScale * scaleX : DOT_RADIUS, workspace ? radius ?? 22 : HIT_THRESHOLD);
    },
    [dancers, workspace, stageLayoutRef, onTop, markerScale],
  );

  /* ── 布局测量 ────────────────────────────────────────── */

  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const stage = stageRef.current as ViewInstance | null;
      stage?.measureInWindow?.(
        (x: number, y: number, width: number, height: number) => {
          stageLayoutRef.current = { x, y, width, height };
        },
      );
      const { width, height } = e.nativeEvent.layout;
      if (width > 0 && height > 0) {
        const cur = stageLayoutRef.current;
        stageLayoutRef.current = { ...cur, width, height };
      }
    },
    [stageLayoutRef],
  );

  /* ── 拖拽状态 ────────────────────────────────────────── */

  interface DragState {
    formationId: string;
    dancer: FormationDancer | null;
    startX: number;
    startY: number;
    startPageX: number;
    startPageY: number;
    stageWidth: number;
    stageHeight: number;
    hasMoved: boolean;
    group: FormationDancer[];
    wasSelected: boolean;
    /** 按下时除了他还特意选着别人：只挪了他一个的话要说一声。 */
    othersPicked: boolean;
    box: boolean;
    consumed: boolean;
    /** 带动这次操作的触点（几个触点同时在屏幕上时用来认出笔）。 */
    touchId?: number | string;
    /** 这次操作是 Apple Pencil 发起的。 */
    pen: boolean;
    /** 放大时按在空白处：拖动就是平移视口（设计稿 M-05）。记下按下时的平移量。 */
    startPan?: { x: number; y: number };
    /** 这一下已经当平移用了：松手时不清空选中、不添加舞者。 */
    panned?: boolean;
  }

  const dragRef = useRef<DragState | null>(null);
  /** 笔在用时落下、还没认清是笔还是手掌的触点。 */
  const pendingStartRef = useRef<StageTouchPoint | null>(null);
  /** 这次触摸认定是手掌 / 手指（笔在用时）：整次触摸都不算操作。 */
  const rejectedRef = useRef(false);
  /** 指针事件到了以后，让还在等的触点马上认清（由 PanResponder 里设置）。 */
  const resolvePendingRef = useRef<() => void>(() => {});
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    formationId: string; dancerId: number; x: number; y: number;
  } | null>(null);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const cancelGesture = useCallback(() => {
    clearLongPress();
    dragRef.current = null;
    pendingStartRef.current = null;
    rejectedRef.current = false;
    setDragPreview(null);
    setGroupPreview(null);
    setSelectionBox(null);
    pinchRef.current = null;
  }, [clearLongPress]);

  // 换队形是原地换的（页面不重建）：上一个队形里选中的人、做到一半的手势、加人状态和开着的面板不带到下一个队形。
  // 对齐网格、幽灵舞者这些开关和缩放留着，不用每换一个队形重开一次。
  useEffect(() => {
    cancelGesture();
    setSelectedDancerId(null);
    setEditingDancerId(null);
    select([]);
    usedSelectionRef.current = null;
    setAdding(false);
    setTool(null);
    setHover(null);
    // 上一个队形里冒出来的那句话（「松手在舞台外，已放回原位」）也不带过来：它说的不是眼前这个队形（盲审第六轮 2.18）。
    if (flashTimer.current) { clearTimeout(flashTimer.current); flashTimer.current = null; }
    setFlash(null);
  }, [selectedFormationId, cancelGesture, select]);

  // 镜像的选择是从本机读回来的，可能晚一拍才到：手指已经按下的那一下是照翻之前的左右算的，作废。
  useEffect(() => { cancelGesture(); setHover(null); }, [mirrored, cancelGesture]);

  // 选中的人已经不在这个队形里了（撤销了刚加的人、被别处去掉）：编号不留在选中里。
  useEffect(() => {
    // 按最新的选中算，不用这次渲染里的旧值：同一拍里别处刚清空的选中不能被盖回去（审查 42 建议 1）。
    setSelectedIds(current => {
      const present = current.filter(id => dancers.some(d => d.id === id));
      return present.length === current.length ? current : present;
    });
  }, [dancers, selectedIds]);

  useEffect(() => () => {
    clearLongPress();
    dragRef.current = null;
  }, [clearLongPress]);

  /** 「位置」面板上正按着的那个方向：moved 是按住以后已经挪到的地方（还没存），没开始连着走时是 null；held 是这一下已经连着走过。 */
  const nudgeRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; moved: FormationDancer[] | null; held: boolean }>({ timer: null, moved: null, held: false });
  const stopNudge = useCallback(() => {
    if (nudgeRef.current.timer !== null) clearTimeout(nudgeRef.current.timer);
    nudgeRef.current = { timer: null, moved: null, held: false };
  }, []);
  // 按着的时候面板收了、队形换了：松手那一下不会再送到，这里停下来，没存的不算。
  useEffect(() => () => {
    if (nudgeRef.current.moved) setGroupPreview(null);
    stopNudge();
  }, [tool, selectedFormationId, stopNudge]);

  // Apple Pencil 双击 / 捏一下（只在编辑页的工作区）：双击切换「放舞者」，捏一下开关工具面板。
  useEffect(() => {
    if (!workspace) return undefined;
    return subscribePencilGestures({
      onTap: () => pencilActionsRef.current.tap(),
      onSqueeze: () => pencilActionsRef.current.squeeze(),
    });
  }, [workspace]);

  const interactionRef = useRef<{
    screenToViewBox: typeof screenToViewBox;
    findNearestDancer: typeof findNearestDancer;
    selectedFormationId: typeof selectedFormationId;
    addDancer: typeof addDancer;
    moveDancer: typeof moveDancer;
    confirmDelete: (dancerId: number) => void;
    workspace: boolean;
    /** 开着要凑一组人的面板（位置、队形、翻转）：点人一律是往组里加。 */
    groupPanel: boolean;
    selectedIds: number[];
    dancers: FormationDancer[];
    adding: boolean;
    snap: boolean;
    hapticsEnabled: boolean;
    zoom: number;
    pan: typeof pan;
    updateDancers: typeof updateDancers;
    onNotice: typeof onNotice;
  } | null>(null);

  /* ── PanResponder ────────────────────────────────────── */

  const panResponder = useMemo(
    () => {
      const pinch = (evt: GestureResponderEvent) => {
        const touches = evt.nativeEvent.touches;
        if (!interactionRef.current!.workspace || !touches || touches.length < 2) return false;
        // 笔正在用时，两个触点多半是笔加手掌，不是双指缩放。
        if (penActive(penRef.current, Date.now())) return false;
        const [a, b] = touches;
        const distance = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
        const x = (a.pageX + b.pageX) / 2;
        const y = (a.pageY + b.pageY) / 2;
        if (!Number.isFinite(distance) || distance <= 0) return true;
        if (!pinchRef.current) {
          cancelGesture();
          const current = interactionRef.current!;
          const bounds = (stageRef.current as HTMLDivElement | null)?.getBoundingClientRect?.() ?? stageLayoutRef.current;
          const scrollX = Platform.OS === "web" ? window.scrollX : 0;
          const scrollY = Platform.OS === "web" ? window.scrollY : 0;
          // Ancestor translation does not trigger the empty touch layer's onLayout.
          const originX = Platform.OS !== "web" && Number.isFinite(a.locationX) ? a.pageX - a.locationX : bounds.x + scrollX;
          const originY = Platform.OS !== "web" && Number.isFinite(a.locationY) ? a.pageY - a.locationY : bounds.y + scrollY;
          // 1× 时舞台的大小：捏放过程中舞台框会跟着变大，平移上限要按手势开始时量好的 1× 尺寸算（审查 D-02）。
          pinchRef.current = { distance, zoom: current.zoom, x, y, pan: current.pan,
            baseWidth: bounds.width / current.zoom, baseHeight: bounds.height / current.zoom,
            centerX: originX + bounds.width / 2, centerY: originY + bounds.height / 2 };
        } else {
          const start = pinchRef.current;
          const nextZoom = Math.max(1, Math.min(3, start.zoom * distance / start.distance));
          setZoom(nextZoom);
          const ratio = nextZoom / start.zoom;
          setPan(nextZoom === 1 ? { x: 0, y: 0 } : clampStagePan({
            x: start.pan.x + x - start.x + (1 - ratio) * (start.x - start.centerX),
            y: start.pan.y + y - start.y + (1 - ratio) * (start.y - start.centerY),
          }, nextZoom, start.baseWidth, start.baseHeight));
        }
        return true;
      };
      const pointFrom = (point: StageTouchPoint, allowOutside = false) =>
        interactionRef.current!.screenToViewBox(
          point.pageX, point.pageY, (point as any).clientX, (point as any).clientY,
          { locationX: point.locationX, locationY: point.locationY, allowOutside },
        );
      /** follow：几个触点同时在屏幕上时，只跟着笔的那一个（手掌不算）。 */
      const updateGesture = (evt: GestureResponderEvent, follow?: StageTouchPoint) => {
        const drag = dragRef.current;
        if (!drag || drag.formationId !== interactionRef.current!.selectedFormationId || (!follow && evt.nativeEvent.touches?.length > 1)) {
          cancelGesture();
          return null;
        }
        const point = follow ?? evt.nativeEvent;
        const { pageX, pageY } = point;
        // Selection can move/resize the stage by showing controls or scrollbars.
        // Freeze its scale at grant; only the pointer's global movement is a drag.
        const pt = [pageX, pageY, drag.startPageX, drag.startPageY].every(Number.isFinite)
          && drag.stageWidth > 0 && drag.stageHeight > 0
          ? {
            x: drag.startX + (pageX - drag.startPageX) / drag.stageWidth,
            y: drag.startY + (pageY - drag.startPageY) / drag.stageHeight,
          }
          : pointFrom(point, true);
        if (!pt) return null;
        if (Math.hypot(pt.x - drag.startX, pt.y - drag.startY) * 100 > DRAG_THRESHOLD) {
          drag.hasMoved = true;
          clearLongPress();
        }
        const position = drag.dancer && drag.hasMoved ? {
          x: Math.max(0, Math.min(100, drag.dancer.x + (pt.x - drag.startX) * 100)),
          y: Math.max(0, Math.min(100, drag.dancer.y + (pt.y - drag.startY) * 100)),
        } : null;
        return { drag, pt, position };
      };
      /** 一次操作从这个触点开始：选中、准备拖动、长按计时。pen = 用的是 Apple Pencil，判定半径小一些。 */
      const begin = (point: StageTouchPoint, pen: boolean) => {
        const current = interactionRef.current!;
        const pt = pointFrom(point);
        if (!pt || !current.selectedFormationId) return;
        const nearest = current.findNearestDancer(pt.x * 100, pt.y * 100, pen ? PEN_HIT_RADIUS : undefined);
        // 拖了一下没选中的人，他只是「顺手选中」：接着点别人是换成那个人，不是两人一起选（以前想换 2 号和 5 号，刚拖过的 3 号也混进来）。
        // 刚改完名、改完颜色、交换完位置也一样：这几个人的事办完了，再点别人是去办下一个人的事
        // （盲审第四轮 2.5：给 5 号改完名点 6 号，成了「2 人已选」，铅笔的位置换成「交换位置」，一点两人就对调了）。
        // 开着「位置」「队形」「翻转」面板时是在凑一组人，点谁都是加进来（4.13：拖过的人在凑组时被悄悄丢掉）。
        const used = usedSelectionRef.current;
        usedSelectionRef.current = null;
        /** 上一个（几个）人的事办完了，手指换到了另一个人身上。 */
        const movedOn = !!nearest && used !== null && !used.includes(nearest.id)
          && used.length === current.selectedIds.length && used.every(id => current.selectedIds.includes(id));
        const kept = movedOn && !current.groupPanel ? [] : current.selectedIds;
        const ids = nearest ? kept.includes(nearest.id) ? kept : [...kept, nearest.id] : [];
        // 这一组人一起拖：手指按在组里的人身上才算。开着凑组面板时，这一下（没拖的话）就是往组里加减人。
        const wholeGroup = !!nearest && groupedRef.current && kept.includes(nearest.id);
        // 开着面板只点过一个人不算凑成了一组：关掉面板再点别人去拖，前面那个人不跟着走。
        if (nearest) groupedRef.current = current.groupPanel || (kept.length > 1 && groupedRef.current);
        const bounds = (stageRef.current as HTMLDivElement | null)?.getBoundingClientRect?.()
          ?? stageLayoutRef.current;
        dragRef.current = {
          formationId: current.selectedFormationId,
          dancer: nearest,
          startX: pt.x,
          startY: pt.y,
          startPageX: point.pageX,
          startPageY: point.pageY,
          stageWidth: bounds.width,
          stageHeight: bounds.height,
          hasMoved: false,
          // 成组的：整组一起拖。不成组、或者按的人不在组里：只拖这一个，别人不动。
          group: wholeGroup ? current.dancers.filter(d => ids.includes(d.id)) : nearest ? [nearest] : [],
          wasSelected: nearest ? kept.includes(nearest.id) : false,
          othersPicked: !!nearest && !movedOn && kept.some(id => id !== nearest.id),
          box: false,
          consumed: false,
          touchId: point.identifier,
          pen,
        };
        setSelectedDancerId(nearest?.id ?? null);
        // 按在空白处先不清空选中：松手时没有平移、没有框选才清（放大后平移看旁边，选中不丢）。
        // 点人不关工具面板：「位置」「翻转」「队形」都是先开面板、再点人，以前一点人面板就没了。
        if (current.workspace && nearest) setSelectedIds(ids);
        if (current.workspace && !nearest && current.zoom > 1) dragRef.current!.startPan = current.pan;
        if (nearest) {
          if (current.workspace) {
            // 添加途中点到了已有的舞者：照旧结束添加（这一下是去选他、拖他），但要说一声，不然用户以为还在添加。
            if (current.adding) showFlashRef.current(tx("已结束添加：点到了已有的舞者。要继续放人，再点「{0} → {1}」", tx("舞者"), tx("点舞台加人")));
            setAdding(false);
          }
          if (Platform.OS === "ios" && current.hapticsEnabled) {
            // Haptic availability must not block selection or dragging.
            void Haptics.selectionAsync().catch(() => {});
          }
          longPressTimerRef.current = setTimeout(() => {
            if (dragRef.current && !dragRef.current.hasMoved) {
              if (interactionRef.current!.workspace) {
                dragRef.current.consumed = true;
                setTool("dancers");
                return;
              }
              // Consume the gesture before the asynchronous delete dialog.
              dragRef.current = null;
              interactionRef.current!.confirmDelete(nearest.id);
            }
          }, LONG_PRESS_DELAY);
        } else if (current.workspace && !current.adding) {
          longPressTimerRef.current = setTimeout(() => {
            if (dragRef.current && !dragRef.current.hasMoved) {
              dragRef.current.box = true;
              // 进入框选时轻震一下，手指知道已经换成框选了（设计稿 L-05）。
              if (Platform.OS === "ios" && interactionRef.current!.hapticsEnabled) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              select([]);
              setSelectionBox({ x: pt.x * 100, y: pt.y * 100, width: 0, height: 0 });
            }
          }, LONG_PRESS_DELAY);
        }
      };
      /**
       * 笔在用时落下的触点：等指针事件说清是笔还是手掌再开始（指针事件和触摸几乎同时到）。
       * final = 已经松手，再对不上就当手掌。返回 false 表示还没有结论、继续等。
       */
      const resolvePending = (final: boolean) => {
        const pending = pendingStartRef.current;
        if (!pending) return true;
        const kind = kindAt(penRef.current, pending.pageX, pending.pageY);
        if (!kind && !final) return false;
        pendingStartRef.current = null;
        if (kind === "pen" || kind === "mouse") begin(pending, kind === "pen");
        else rejectedRef.current = true;
        return true;
      };
      resolvePendingRef.current = () => { resolvePending(false); };
      /** 松手（或笔抬起）：按最后的位置落下拖动 / 框选 / 添加。 */
      const finish = (evt: GestureResponderEvent, follow?: StageTouchPoint) => {
        const update = updateGesture(evt, follow);
        cancelGesture();
        if (!update) return;
        const { drag, pt, position } = update;
        const current = interactionRef.current!;
        if (current.workspace) {
          if (drag.panned) return;
          if (!drag.dancer && !drag.box && !drag.hasMoved && !current.adding) { select([]); setTool(null); finishRefitRef.current(); }
          if (drag.box) {
            select(current.dancers.filter(d => d.x >= Math.min(drag.startX, pt.x) * 100 && d.x <= Math.max(drag.startX, pt.x) * 100 && d.y >= Math.min(drag.startY, pt.y) * 100 && d.y <= Math.max(drag.startY, pt.y) * 100).map(d => d.id), true);
          } else if (drag.dancer && drag.hasMoved) {
            let dx = (pt.x - drag.startX) * 100;
            let dy = (pt.y - drag.startY) * 100;
            if (current.snap) [dx, dy] = snapDrag(drag.dancer, drag.group.length > 1, dx, dy);
            const alone = drag.group.length === 1;
            // 单拖：拖完选中的只有他，而且只是「顺手选中」，不管他原来是不是已经选着。
            if (alone) { select([drag.dancer.id]); usedSelectionRef.current = [drag.dancer.id]; }
            // 整组里有人到了舞台边：大家一起停在边上，而不是这一下白拖。手指松在舞台外仍然算放弃。
            [dx, dy] = keepGroupOnStage(drag.group, dx, dy);
            const shifted = (value: number, delta: number) => delta ? Math.round((value + delta) * 100) / 100 : value;
            const moved = drag.group.map(d => ({ ...d, x: shifted(d.x, dx), y: shifted(d.y, dy) }));
            if (pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1) {
              if (moved.some((d, i) => d.x !== drag.group[i].x || d.y !== drag.group[i].y)) {
                current.updateDancers(moved);
                // 刚才还选着别人：他们没跟着动，说一声，顺便告诉他怎么一起挪。
                if (alone && drag.othersPicked) current.onNotice?.(tx("只挪了 {0}。要几个人一起挪，长按空白处框选", dancerLabel(drag.dancer)), true, "info");
              }
            } else {
              // 松手在舞台外：放回原位（这是有意的「放弃这一下」），但要说一声，不然像是没拖动。
              showFlashRef.current(tx("松手在舞台外，已放回原位。要放到边上，松手时手指留在舞台里"));
            }
          } else if (drag.dancer && drag.wasSelected && !drag.consumed) {
            setSelectedIds(current.selectedIds.filter(id => id !== drag.dancer!.id));
          } else if (!drag.dancer && !drag.hasMoved && current.adding) {
            current.addDancer(current.snap ? Math.round(pt.x * WORKSPACE_GRID_DIVISIONS) / WORKSPACE_GRID_DIVISIONS : pt.x, current.snap ? Math.round(pt.y * WORKSPACE_GRID_DIVISIONS) / WORKSPACE_GRID_DIVISIONS : pt.y);
          }
          return;
        }
        if (drag.dancer && position) {
          current.moveDancer(drag.dancer.id, position.x / 100, position.y / 100);
        } else if (!drag.dancer && !drag.hasMoved && pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1) {
          if (!current.findNearestDancer(pt.x * 100, pt.y * 100)) {
            current.addDancer(pt.x, pt.y);
          }
        }
      };
      return PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,

        onPanResponderGrant: (evt: GestureResponderEvent) => {
          cancelGesture();
          // 键盘弹着时点舞台只收键盘，不选人、不拖、不添加（设计稿 M-06、R-22）。
          if (Keyboard?.isVisible?.()) {
            Keyboard.dismiss();
            rejectedRef.current = true;
            return;
          }
          if (penActive(penRef.current, Date.now())) {
            // 笔正在用：这一下可能是笔落下，也可能是手掌碰到。先认清再开始。
            const touch = evt.nativeEvent;
            pendingStartRef.current = {
              pageX: touch.pageX, pageY: touch.pageY, locationX: touch.locationX, locationY: touch.locationY,
              identifier: touch.identifier, clientX: (touch as any).clientX, clientY: (touch as any).clientY,
            };
            resolvePending(false);
            return;
          }
          if (pinch(evt)) return;
          if (evt.nativeEvent.touches?.length > 1) return;
          begin(evt.nativeEvent, false);
        },

        onPanResponderMove: (evt: GestureResponderEvent) => {
          if (pendingStartRef.current && !resolvePending(false)) return;
          const touches = evt.nativeEvent.touches;
          const penTouch = pickPenTouch(penRef.current, touches);
          if (rejectedRef.current) {
            // 手掌先压着、笔后落下：从笔的位置重新开始，手掌继续不算。
            if (!penTouch) return;
            rejectedRef.current = false;
            begin(penTouch, true);
            return;
          }
          const follow = touches?.length > 1 ? penTouch : null;
          if (follow && dragRef.current && dragRef.current.touchId !== follow.identifier) {
            // 先落下的是手指 / 手掌，笔后来才到：改由笔重新开始。
            cancelGesture();
            begin(follow, true);
            return;
          }
          if (!follow && (pinch(evt) || pinchRef.current)) return;
          const update = updateGesture(evt, follow ?? undefined);
          if (interactionRef.current!.workspace && update) {
            const { drag, pt } = update;
            if (!drag.dancer && !drag.box && drag.hasMoved && drag.startPan) {
              const current = interactionRef.current!;
              drag.panned = true;
              // 笔和手掌同时在屏幕上时跟着笔走；舞台量到的是放大后的大小，除回 1×（审查 C-08）。
              const point = follow ?? evt.nativeEvent;
              setPan(clampStagePan({
                x: drag.startPan.x + (point.pageX - drag.startPageX),
                y: drag.startPan.y + (point.pageY - drag.startPageY),
              }, current.zoom, drag.stageWidth / current.zoom, drag.stageHeight / current.zoom));
              return;
            }
            if (drag.box) setSelectionBox({ x: Math.min(drag.startX, pt.x) * 100, y: Math.min(drag.startY, pt.y) * 100, width: Math.abs(pt.x - drag.startX) * 100, height: Math.abs(pt.y - drag.startY) * 100 });
            else if (drag.dancer && drag.hasMoved) {
              // 只拖一个人：选择换成只有他，圈和实际会动的人一致。
              if (drag.group.length === 1) select([drag.dancer.id]);
              const [dx, dy] = keepGroupOnStage(drag.group, (pt.x - drag.startX) * 100, (pt.y - drag.startY) * 100);
              setGroupPreview(drag.group.map(d => ({ ...d, x: d.x + dx, y: d.y + dy })));
            }
            return;
          }
          if (update?.position && update.drag.dancer) {
            setDragPreview({
              formationId: update.drag.formationId,
              dancerId: update.drag.dancer.id,
              ...update.position,
            });
          }
        },

        onPanResponderEnd: (evt: GestureResponderEvent) => {
          // 笔抬起、手掌还压着：不等手掌离开，就按笔最后的位置结束这一下；之后这只手掌不再算操作。
          const drag = dragRef.current;
          const lifted = evt.nativeEvent;
          if (!drag?.pen || !(lifted.touches?.length > 0) || lifted.identifier !== drag.touchId) return;
          finish(evt, lifted);
          rejectedRef.current = true;
        },

        onPanResponderRelease: (evt: GestureResponderEvent) => {
          if (pinchRef.current) { cancelGesture(); return; }
          if (pendingStartRef.current) resolvePending(true);
          if (rejectedRef.current) { cancelGesture(); return; }
          finish(evt);
        },

        onPanResponderTerminate: cancelGesture,
        // 认出是手掌（或还没认清）时让出去：手掌压在舞台上时，笔仍然点得到旁边的按钮。
        onPanResponderTerminationRequest: () => rejectedRef.current || pendingStartRef.current !== null,
      });
    },
    [cancelGesture, clearLongPress, select],
  );

  /* ── 删除确认 ────────────────────────────────────────── */

  const handleDeleteConfirm = useCallback(
    (dancerId: number) => {
      const dancer = dancers.find((d) => d.id === dancerId);
      const label = dancer?.name ?? String(dancerId);

      if (Platform.OS === "web") {
        const confirmed = window.confirm(tx("确定删除舞者 {0}？", label));
        if (confirmed) {
          deleteDancer(dancerId);
          if (selectedDancerId === dancerId) {
            setSelectedDancerId(null);
          }
        }
      } else {
        Alert.alert(tx("删除舞者"), tx("确定删除舞者 {0}？", label), [
          { text: tx("取消"), style: "cancel" },
          {
            text: tx("删除"),
            style: "destructive",
            onPress: () => {
              deleteDancer(dancerId);
              if (selectedDancerId === dancerId) {
                setSelectedDancerId(null);
              }
            },
          },
        ]);
      }
    },
    [dancers, deleteDancer, selectedDancerId],
  );

  interactionRef.current = {
    screenToViewBox, findNearestDancer, selectedFormationId,
    addDancer, moveDancer, confirmDelete: handleDeleteConfirm,
    workspace, groupPanel: tool === "positions" || tool === "presets" || tool === "actions",
    selectedIds, dancers, adding, snap, hapticsEnabled, zoom, pan, updateDancers, onNotice,
  };

  /* ── 指针事件：分清笔 / 手指 / 鼠标，悬停预览 ─────────────── */

  const stagePointer = (phase: PointerPhase) => (event: StagePointerEvent) => {
    const e = event.nativeEvent;
    const kind = pointerKind(e.pointerType);
    if (!kind) return;
    const x = typeof e.pageX === "number" && Number.isFinite(e.pageX) ? e.pageX : e.clientX ?? Number.NaN;
    const y = typeof e.pageY === "number" && Number.isFinite(e.pageY) ? e.pageY : e.clientY ?? Number.NaN;
    notePointer(penRef.current, phase, { id: e.pointerId, kind, x, y }, Date.now());
    if (phase === "down") resolvePendingRef.current();
    const touching = penRef.current.down.has(e.pointerId) || (e.buttons ?? 0) > 0;
    if (phase === "move" && kind !== "touch" && !touching) {
      // 笔悬停（支持悬停的 iPad）或鼠标移动：标出会点到谁、要放下的位置。
      const pt = screenToViewBox(x, y, e.clientX ?? Number.NaN, e.clientY ?? Number.NaN, { locationX: e.offsetX, locationY: e.offsetY });
      const next = pt ? { x: Math.round(pt.x * 1000) / 10, y: Math.round(pt.y * 1000) / 10, kind } : null;
      setHover(current => current?.x === next?.x && current?.y === next?.y && current?.kind === next?.kind ? current : next);
    } else if (phase !== "move") {
      setHover(current => current ? null : current);
    }
  };
  const hoverDancer = hover ? findNearestDancer(hover.x, hover.y, hover.kind === "pen" ? PEN_HIT_RADIUS : undefined) : null;

  /* ── 右键删除（Web） ──────────────────────────────────── */

  useEffect(() => {
    if (Platform.OS !== "web") return;

    const el = stageRef.current;
    if (!el) return;

    const onContextMenu = (e: MouseEvent) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const vx = ((e.clientX - rect.left) / rect.width) * 100;
      const vy = ((e.clientY - rect.top) / rect.height) * 100;

      const nearest = findNearestDancer(vx, vy);
      if (nearest) {
        e.preventDefault();
        if (workspace) { select([nearest.id]); setSelectedDancerId(nearest.id); setTool("dancers"); return; }
        handleDeleteConfirm(nearest.id);
      }
    };

    (el as HTMLElement).addEventListener("contextmenu", onContextMenu);
    return () =>
      (el as HTMLElement).removeEventListener("contextmenu", onContextMenu);
  }, [findNearestDancer, handleDeleteConfirm, workspace, select]);

  /* ── 名称编辑提交 ────────────────────────────────────── */

  // 改名只在点"保存"或键盘"完成"时提交；点蒙层、"取消"都不保存。留空则恢复成编号。
  const submitRename = useCallback(() => {
    if (editingDancerId !== null) {
      renameDancer(editingDancerId, editName.trim() || String(editingDancerId));
      usedSelectionRef.current = [editingDancerId];
    }
    setEditingDancerId(null);
  }, [editingDancerId, editName, renameDancer]);
  const cancelRename = useCallback(() => { setEditingDancerId(null); }, []);

  const beginRename = useCallback((dancer: FormationDancer) => {
    setEditingDancerId(dancer.id);
    setEditName(dancer.name);
    setNameInputPos({
      x: 12 + (dancer.x / 100) * stageSize,
      y: 12 + (dancer.y / 100) * stageSize,
    });
  }, [stageSize]);

  /* ── 空状态 ──────────────────────────────────────────── */

  if (!selectedFormation) {
    return (
      <View style={styles.container}>
        <EmptyState
          message={tx("请先创建一个队形")}
          onAction={editor.addFormation}
          actionLabel={tx("+ 新建队形")}
        />
      </View>
    );
  }

  /* ── 渲染 ────────────────────────────────────────────── */

  // 改舞者名：底部卡片（随键盘抬起，不被键盘盖住）。工作台和经典布局共用。
  const nameSheet = (
    <BottomSheet visible={editingDancerId !== null} title={tx("舞者名称")} onCancel={cancelRename}>
      <TextInput accessibilityLabel={tx("舞者名称")} style={sheetStyles.input} value={editName} onChangeText={setEditName}
        onSubmitEditing={submitRename} autoFocus selectTextOnFocus maxLength={12} returnKeyType="done"
        placeholder={editingDancerId !== null ? String(editingDancerId) : undefined} placeholderTextColor={STUDIO_COLORS.muted} />
      <Text style={sheetStyles.note}>{tx("留空则显示编号")}</Text>
      <SheetActions cancelText={tx("取消")} cancelLabel={tx("取消改名")} confirmText={tx("保存")} confirmLabel={tx("保存名称")}
        onCancel={cancelRename} onConfirm={submitRename} />
    </BottomSheet>
  );

  if (workspace) {
    const selection = dancers.filter(d => selectedIds.includes(d.id));
    const previousFormation = editor.formations[editor.formations.findIndex(f => f.formationId === selectedFormationId) - 1];
    const rawDancers = editor.formations.find(f => f.formationId === selectedFormationId)?.rawDancers;
    // 「整理成标准」：整个队形按当前站位找最像的标准队形，排整齐，大小不变；不像就不动（设计稿第四节，大小 2026-12-25 改）。
    const tidyFormation = () => {
      if (dancers.length > MAX_TEMPLATE_PEOPLE) { onNotice?.(tx("超过 {0} 人的队形没法自动整理。", MAX_TEMPLATE_PEOPLE), false); return; }
      const fitted = tidiedAtOwnSize(dancers);
      if (!fitted) { onNotice?.(tx("站位不太像常见队形，没有整理。可以试试「换一种摆法」。"), false); return; }
      const changed = fitted.dancers.some((point, index) => Math.abs(point.x - dancers[index].x) > 1e-6 || Math.abs(point.y - dancers[index].y) > 1e-6);
      if (!changed) { onNotice?.(tx("已经是「{0}」了。", displayShapeLabel(fitted.label)), false); return; }
      updateDancers(fitted.dancers);
      onNotice?.(tx("已整理成「{0}」，可撤销。", displayShapeLabel(fitted.label)), true);
    };
    // 「恢复原始站位」：回到识别到的站位；后来加的人不在原始站位里，留在原处。
    const restoreRaw = () => {
      if (!rawDancers) return;
      const byId = new Map(rawDancers.map(raw => [raw.id, raw]));
      const restored = dancers.map(dancer => { const raw = byId.get(dancer.id); return raw ? { ...dancer, x: raw.x, y: raw.y } : dancer; });
      if (restored.every((dancer, index) => dancer.x === dancers[index].x && dancer.y === dancers[index].y)) {
        onNotice?.(tx("当前已是原始站位。"), false);
        return;
      }
      updateDancers(restored);
      onNotice?.(tx("已恢复为原始站位，可撤销。"), true);
    };
    const tools = [
      { id: "dancers", label: tx("舞者"), icon: "account-group" },
      { id: "positions", label: tx("位置"), icon: "map-marker-radius-outline" },
      { id: "presets", label: tx("队形"), icon: "circle-outline" },
      { id: "actions", label: tx("翻转"), icon: "flip-horizontal" },
      { id: "ghosts", label: tx("幽灵舞者"), icon: "ghost" },
      { id: "settings", label: tx("设置"), icon: "cog" },
    ] as const;
    const activeTool = tool;
    const action = (label: string, icon: string, onPress: () => void, disabled = false, active = false, a11yLabel = label) => (
      <PressableScale key={label} accessibilityRole="button" accessibilityLabel={a11yLabel} accessibilityState={{ disabled, selected: active }} disabled={disabled} onPress={onPress}
        style={[workspaceStyles.action, disabled && workspaceStyles.selectionActionOff]}>
        <View style={[workspaceStyles.actionIcon, active && workspaceStyles.actionIconActive]}>
          {icon.startsWith("mci:") ? <MaterialCommunityIcons name={icon.slice(4) as any} size={20} color="#FFFFFF" /> : <Feather name={icon as any} size={18} color="#FFFFFF" />}
        </View>
        <Text style={workspaceStyles.actionText}>{label}</Text>
      </PressableScale>
    );
    // 「位置」面板的四个方向：点一下挪半格；按住先等一下，再半格半格地走，松手才存成一步撤销。
    // 松手（onPressOut）和点到（onPress）谁先送到两边不一样：held 记着「这一下是按住走的」，onPress 看到就不再多挪一次。
    const startNudge = (toX: number, toY: number) => {
      const step = () => {
        const hold = nudgeRef.current;
        const next = nudged(hold.moved ?? selection, toX, toY);
        hold.timer = next ? setTimeout(step, NUDGE_REPEAT_MS) : null;
        if (!next) return;
        hold.moved = next;
        hold.held = true;
        setGroupPreview(next);
      };
      stopNudge();
      nudgeRef.current.timer = setTimeout(step, NUDGE_HOLD_MS);
    };
    const endNudge = () => {
      const { moved, held } = nudgeRef.current;
      stopNudge();
      nudgeRef.current.held = held;
      if (!moved) return;
      updateDancers(moved);
      setGroupPreview(null);
    };
    const nudgeOnce = (toX: number, toY: number) => {
      if (nudgeRef.current.held) return;
      const next = nudged(selection, toX, toY);
      if (next) updateDancers(next);
    };
    const nudgeButton = (label: string, icon: "arrow-left" | "arrow-right" | "arrow-up" | "arrow-down", toX: number, toY: number) => {
      const atEdge = !nudged(selection, toX, toY);
      return <PressableScale key={icon} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={tx("按住会一直挪")} accessibilityState={{ disabled: atEdge }} disabled={atEdge}
        onPressIn={() => startNudge(toX, toY)} onPressOut={endNudge} onPress={() => nudgeOnce(toX, toY)}
        style={[workspaceStyles.action, workspaceStyles.nudge, atEdge && workspaceStyles.selectionActionOff]}>
        <View style={workspaceStyles.actionIcon}><Feather name={icon} size={18} color="#FFFFFF" /></View>
        <Text numberOfLines={1} style={workspaceStyles.actionText}>{label}</Text>
      </PressableScale>;
    };
    const changeSelection = (transform: (d: FormationDancer, index: number) => FormationDancer) => {
      const result = selection.map(transform);
      if (result.every(d => Number.isFinite(d.x) && Number.isFinite(d.y) && d.x >= 0 && d.x <= 100 && d.y >= 0 && d.y <= 100)) updateDancers(result);
    };
    /**
     * 翻转：选了人只翻转选中的，没选人翻转整个队形。做完说一句翻的是谁。
     * 以前选着一个人点「左右翻转」，只有他被翻到对面，正好压在对面那个人的位置上，舞台上像少了一个人，也没有任何说明
     *（2026-12-24 盲审第三轮 1.1、3.5：照着排练就错了）。叠住时把是谁压在谁身上写出来。
     */
    const flip = (axis: "x" | "y") => {
      const targets = selection.length ? selection : dancers;
      if (!targets.length) return;
      const flipped = targets.map(d => ({ ...d, [axis]: 100 - d[axis] }));
      updateDancers(flipped);
      const movedIds = new Set(flipped.map(d => d.id));
      const stacked = selection.length ? flipped.flatMap(d => {
        const under = dancers.find(other => !movedIds.has(other.id) && Math.hypot(other.x - d.x, other.y - d.y) < STACKED_DISTANCE);
        return under ? [{ moved: d, under }] : [];
      }) : [];
      onNotice?.(!selection.length ? (axis === "x" ? tx("已把整个队形左右翻转，可撤销。") : tx("已把整个队形前后翻转，可撤销。"))
        : stacked.length ? tx("只翻转了选中的 {0} 人：{1} 落在 {2} 的位置上，两个人叠在一起了。可撤销。", selection.length, dancerLabel(stacked[0].moved), dancerLabel(stacked[0].under))
        : axis === "x" ? tx("只左右翻转了选中的 {0} 人，可撤销。", selection.length) : tx("只前后翻转了选中的 {0} 人，可撤销。", selection.length), true, stacked.length ? "info" : undefined);
    };
    // 预设是「把这几个人排整齐」，不是按编号重排：谁在左、谁在前，排完还是那样。
    // 三个预设的落位在 cv/formationPresets：全选摆在舞台正中，只选一部分人时围着这几个人原来的位置摆。
    const preset = (kind: FormationPreset) => {
      const placed = presetPlacement(kind, selection, selection.length === dancers.length);
      changeSelection((d) => ({ ...d, ...placed.get(d.id) }));
    };
    const selectionHasUnknown = selection.some(d => d.unidentified);
    // 匿名位只属于本卡，不能参与编号交换。底层会忽略这种交换，不应提示成功或引导撤销上一步。
    const canSwapSelection = selection.length === 2 && !selectionHasUnknown;
    // 候选摆法是照存着的站位算的：开着镜像时「前排偏左 / 偏右」要说成眼前的左右。
    const seenRefit = (session: RefitSession): RefitSession => !mirrored ? session : { ...session,
      options: session.options.map(option => option.variant ? { ...option, variant: mirroredVariantLabel(option.variant) } : option) };
    const refitWhoRef = refitWho;
    // 重排后说一声改成了什么（设计稿 3.1 / 3.2），加的、去掉的是谁一起说。
    const refitNotice = (done: RefitSession): string => {
      const session = seenRefit(done);
      const option = session.options.find(item => item.key === session.chosenKey) ?? session.options[0];
      return describeRefit({ ...session, optionKey: option.key, optionLabel: refitOptionLabel(option) }, refitWhoRef.current.who);
    };
    // 只有一个候选、又没有别的队形可以一起改时，没什么可选的，不出换摆法条。
    // 还有别的队形就照出：自由站位、只剩一两个人时候选只有一个，但「从此往后 / 整支舞」那一行要用（审查 41-1b 必须改 2）。
    const nothingToChoose = (session: RefitSession) => session.options.length < 2 && editor.formations.length < 2;
    const autoAddDancer = () => {
      cancelGesture(); setAdding(false);
      if (dancers.length >= MAX_TEMPLATE_PEOPLE) { onNotice?.(tx("最多 {0} 人。", MAX_TEMPLATE_PEOPLE), false); return; }
      const joining = editor.nextDancer;
      const started = refit.startAdd(joining);
      if (!started) return;
      refitWhoRef.current = { who: dancerLabel(joining), unknown: false };
      select([joining.id]);
      // 加好了，这件事就办完了：接着点别人是重新选。以前是加进来，再点「去掉」，新来的也一起没了（盲审第十轮图 25）。
      usedSelectionRef.current = [joining.id];
      // 「舞者」面板留着，能连着点「自动加一人」：以前头两个人每加一个它就收起，要重新点开（盲审第十轮 2.13）。
      // 换摆法条盖在它那块地方上时（手机、竖着的 iPad）才让开，条上原来那个位置就是「再加一人」。
      if (nothingToChoose(started)) refit.finish();
      else if (!toolRail) setTool(null);
      onNotice?.(refitNotice(started), true);
    };
    // 去掉选中的人：不再弹确认框（可撤销），其余的人自动收拢（设计稿 3.2）。工具面板和舞台上方选中条是同一个动作。
    const removeSelection = () => {
      if (!selection.length) return;
      // 只带这个队形里真正选中的人：残留的编号（比如撤销了刚加的人）不能跟着去别的队形删人（审查 41-1b 必须改 1）。
      const started = refit.startRemove(selection.map(d => d.id));
      select([]); setTool(null);
      if (!started) return;
      refitWhoRef.current = { who: peopleLabel(selection), unknown: selectionHasUnknown };
      if (nothingToChoose(started)) refit.finish();
      onNotice?.(refitNotice(started), true);
    };
    const rearrangeFormation = () => {
      setTool(null);
      const started = refit.startRearrange();
      if (!started) { onNotice?.(tx("没有别的摆法可换。"), false); return; }
      refitWhoRef.current = { who: "", unknown: false };
      onNotice?.(refitNotice(started), true);
    };
    // 换摆法、改范围：结果换掉上一次的，撤销仍是一步回到重排之前。
    // 提示写着「可撤销」，提示条上就要有「撤销」：这一步换掉的是上一步的结果，历史深度没变（盲审第四轮 3.12 / 2.14）。
    const chooseRefit = (key: string) => { const next = refit.choose(key); if (next) onNotice?.(refitNotice(next), "same-step"); };
    const scopeRefit = (scope: RefitScope) => {
      // 去掉的人里有"?"位：它的 id 是占位，别的队形里同号的是真舞者，只能在这一张里去掉。
      if (scope !== "this" && refitWhoRef.current.unknown) { onNotice?.(tx("没认出来的人只能在这一个队形里去掉。"), false); return; }
      const next = refit.setScope(scope); if (next) onNotice?.(refitNotice(next), "same-step"); };
    // 交换完说一句是谁和谁换了：两个圆点同色时，光看舞台分不出换没换。
    const swapSelected = (scope: "formation" | "fromHere") => {
      if (!canSwapSelection) return;
      const [a, b] = selection;
      swapDancers(a.id, b.id, scope);
      usedSelectionRef.current = [a.id, b.id];
      // 这两个人选来是为了换位置，换完就不是一组：接着拖其中一个，另一个不跟着走。
      groupedRef.current = false;
      onNotice?.(scope === "formation" ? tx("{0}和 {1}已交换位置，可撤销。", dancerLabel(a), dancerLabel(b)) : tx("从这个队形起，{0}和 {1}已对调，可撤销。", dancerLabel(a), dancerLabel(b)), true);
    };
    // 工具栏被换摆法条盖着的时候，连着加人不用先点「完成」再回工具里找。
    // 「换一种摆法」一点就换了，候选里没有原来那种，想回去只能找撤销（盲审第四轮 1.6）。条上第一个放「原来的」：撤销这一步、收起条。
    const restoreArrangement = onUndoArrangement && undoEnabled !== false ? () => { refit.finish(); onUndoArrangement(); onNotice?.(tx("已换回原来的摆法。"), "done"); } : undefined;
    const refitBar = (session: RefitSession) => <RefitBar session={seenRefit(session)} onChoose={chooseRefit} onScope={scopeRefit} onDone={refit.finish}
      title={session.kind === "remove" ? tx("去掉 {0}", refitWhoRef.current.who) : session.kind === "add" ? tx("加上 {0}", refitWhoRef.current.who) : tx("换一种摆法")}
      onRestore={session.kind === "rearrange" ? restoreArrangement : undefined} restorePress={historyPress}
      // 「舞者」面板还开着（横着的 iPad）：面板上就有「自动加一人」，条上不再放一个。
      onAddAnother={session.kind === "add" && tool !== "dancers" && dancers.length < MAX_TEMPLATE_PEOPLE ? () => { refit.finish(); autoAddDancer(); } : undefined} />;
    const startAdding = () => { cancelGesture(); refit.finish(); setAdding(true); select([]); setTool(null); };
    pencilActionsRef.current = {
      // 双击笔杆：在「放舞者」和平常的点选 / 拖动之间切换（相当于换工具，不改任何站位）。
      tap: () => { if (adding) { setAdding(false); cancelGesture(); } else startAdding(); },
      // 捏一下（Pencil Pro）：开关工具面板。
      squeeze: () => setTool(current => current ? null : "dancers"),
    };
    const hoverSpot = hoverDancer && !adding && !selection.length && !selectionBox ? stageSpotText(hoverDancer) : null;
    const hoverLabel = hoverDancer && hoverSpot
      ? `${hoverDancer.unidentified ? "?" : dancerLabel(hoverDancer)} · ${hoverSpot.across} · ${hoverSpot.depth}`
      : null;
    // 「位置」面板上写的是眼前的位置：拖着、按着方向键的时候跟着变。
    const spotDancer = selection.length === 1 ? stageDancers.find(d => d.id === selection[0].id) ?? selection[0] : null;
    const spot = spotDancer && stageSpotText(spotDancer);
    // 选中的人现在用着哪几种颜色：面板上打勾（盲审第十轮 2.22）。
    const colorsInUse = new Set(selection.map(dancerDisplayColor));
    const swatches = [...formerColors.map(color => ({ color, name: txMark("原来的颜色") })), ...DANCER_COLOR_PALETTE];
    // 手机上颜色分两排、盖住队形条和工具栏那一整块，一眼看全；够宽就排一排。
    const colorRows = !toolRail && viewport.width < PANEL_CLOSE_WIDTH + swatches.length * SWATCH_CELL ? 2 : 1;
    const colorPanelTall = tool === "colors" && colorRows === 2;
    const swatchColumns = Math.ceil(swatches.length / colorRows);
    const swatchWidth = Math.max(SWATCH_CELL, Math.min(64, Math.floor((viewport.width - PANEL_CLOSE_WIDTH - 5) / swatchColumns)));
    // off：这个位置留着、按钮变暗、点了没反应。位置不让给别的按钮，手指记住的地方不会换成另一件事。
    // text：光看图标会认错的，图标旁边再写两个字。
    const selectionAction = (label: string, icon: string, onPress: () => void, { off, text }: { off?: string; text?: string } = {}) => (
      <PressableScale key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={off} accessibilityState={off ? { disabled: true } : undefined}
        disabled={!!off} onPress={off ? undefined : onPress}
        style={[workspaceStyles.selectionAction, off && workspaceStyles.selectionActionOff]}>
        <Feather name={icon as any} size={20} color="white" />
        {text ? <Text numberOfLines={1} style={workspaceStyles.selectionActionText}>{text}</Text> : null}
      </PressableScale>
    );
    // 左右是翻过来的：和「跟视频看」舞台角上那块牌子一个样。小手机上舞台只有一百多点宽、两边空着，
    // 牌子挂在左上角外面，不和「后」、虚线圈那句挤在一起（英文的会叠上）。
    const mirrorBadge = mirrored ? <View testID="formation-mirror-badge" style={workspaceStyles.mirrorBadge}><Text numberOfLines={1} style={workspaceStyles.mirrorBadgeText}>{tx("镜像")}</Text></View> : null;
    // 台上的淡色圆点是谁：开关是记住的，过几天再进来没有一处说（盲审第十轮复查 1.7）。写在台面右下角，放得下、那一块没有人才写；
    // 小手机的台太小、或者那儿站着人，台右边又空着，就挂到台外面去（和「镜像」牌子一样）。都放不下就不写。
    const fadedPeople = rawGhost && rawDancers ? rawDancers : ghosts && previousFormation ? previousFormation.dancers : [];
    const fadedNote = fadedPeople.length === 0 ? "" : rawGhost ? tx("淡色＝原始站位") : tx("淡色＝上一队形");
    const stageWidth = workspaceWidth * zoom;
    const captionWidth = (text: string) => textWidth(text) * STUDIO_TYPE.caption * fontScale;
    const fadedNoteInside = stageWidth >= 240 * fontScale && cornerIsClear([...dancers, ...(groupPreview ?? []), ...fadedPeople], markerScale, {
      left: 100 * (1 - (STAGE_NOTE_INSET + captionWidth(fadedNote)) / stageWidth), top: 100 * (1 - (STAGE_NOTE_INSET + STUDIO_TYPE.caption * fontScale) / stageWidth),
    });
    const besideStage = (viewport.width - stageWidth) / 2 - STAGE_NOTE_GAP;
    const fadedNotePlace = !fadedNote ? null : fadedNoteInside ? workspaceStyles.fadedLegend
      : besideStage >= captionWidth(fadedNote) + 2 ? [workspaceStyles.fadedLegend, { right: -STAGE_NOTE_GAP - besideStage, width: besideStage }] : null;
    const mirrorBadgeOutside = mirrored && workspaceWidth * zoom < 240 && viewport.width - workspaceWidth * zoom >= 128;
    const toolbar = <ScrollView testID="formation-main-toolbar" horizontal={!toolRail} style={toolRail ? workspaceStyles.toolsRail : workspaceStyles.tools} contentContainerStyle={toolRail ? workspaceStyles.toolsRailContent : [workspaceStyles.toolbarContent, regular && workspaceStyles.toolsCentered]} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
        {tools.map(item => {
          const active = activeTool === item.id;
          return <PressableScale key={item.id} accessibilityRole="button" accessibilityLabel={item.label}
            accessibilityHint={tx("打开工具面板")}
            accessibilityState={{ selected: active }}
            onPress={() => setTool(active ? null : item.id)}
            style={[workspaceStyles.mainAction, toolRail ? workspaceStyles.mainActionRail : regular ? workspaceStyles.mainActionFixed : workspaceStyles.mainActionShare]}>
            <View style={[workspaceStyles.actionIcon, workspaceStyles.mainIcon, active && workspaceStyles.actionIconActive]}>
              <MaterialCommunityIcons name={item.icon} size={22} color="white" />
            </View>
            <Text style={[workspaceStyles.actionText, active && workspaceStyles.actionTextActive]}>{item.label}</Text>
          </PressableScale>;
        })}
      </ScrollView>;
    // 侧栏占去一部分宽度后，操作仍有完整的触摸范围。滚动行不包舞台，拖人时不抢手势。
    const actionRow = (row: React.ReactNode, hasActions = true) => compactSplit && hasActions ? <ScrollView horizontal style={workspaceStyles.actionScroll}
      contentContainerStyle={workspaceStyles.actionContent} keyboardShouldPersistTaps="handled">{row}</ScrollView> : row;
    const compactRefit = compactSplit && refit.session && !adding;
    return <View style={[workspaceStyles.root, toolRail && workspaceStyles.rootRail]}>
      {/* 舞台这一栏一直包在同一个容器里：工具栏换到侧边或换回底部时，舞台、缩放、选中都不重建。 */}
      <View style={workspaceStyles.main}>
      {/* 舞台上方这一行高度固定：选了人显示「N 人已选」和能做的事，添加中显示放谁，其余时候是一句操作提示或刚发生的事。
          提示以前单独占舞台下面一行（24 点），手机上舞台因此更小。 */}
      {actionRow(<View testID="formation-selection-row" style={[workspaceStyles.selectionRow, compactSplit && selection.length > 0 && workspaceStyles.actionContent]}>
        {stageRowCovered ? null : !adding && flash ? <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[workspaceStyles.hint, workspaceStyles.hintFlash]}>{flash}</Text>
          : !adding && !selection.length && !selectionBox && !hoverLabel ? <Text numberOfLines={2} style={[workspaceStyles.hint, availableWidth >= 700 && workspaceStyles.hintWide]}>
            {dancers.length ? tx("点选 · 拖动 · 长按空白框选 · 双指缩放和平移") : tx("点「{0}」，再点舞台上要站的位置", tx("点舞台加人"))}</Text>
          : selection.length && !adding ? <View style={workspaceStyles.selectionBar}>
            {/* 左边是选了几个人，右边是能做的事。右边三个按钮的位置不随人数变：选了两个人时「交换位置」加在它们左边，
                不占铅笔的位置（盲审第四轮 2.5：手指回到铅笔原来的地方，点到的是「交换位置」）。 */}
            <Text numberOfLines={selectionHasUnknown ? 2 : 1} style={workspaceStyles.selectionNote}>
              {selectionBox ? tx("拖动框选舞者") : hoverLabel ?? (selectionHasUnknown ? tx("还没编号，要补号请回到检查编号那一步。") : tx("{0} 人已选", selection.length))}
            </Text>
            <View style={workspaceStyles.selectionRight}>
              {/* 正好选了两个已编号的人：交换位置就在手边，不用开「位置」面板再往右滑着找。 */}
              {canSwapSelection && <PressableScale testID="formation-selection-swap" accessibilityRole="button" accessibilityLabel={tx("交换这两人的位置")} accessibilityHint={tx("只换这个队形里的站位")} onPress={() => swapSelected("formation")}
                style={workspaceStyles.selectionSwap}>
                <Feather name="shuffle" size={18} color="white" /><Text numberOfLines={1} style={workspaceStyles.selectionSwapText}>{tx("交换位置")}</Text>
              </PressableScale>}
              <View testID="formation-selection-actions" style={workspaceStyles.selectionActions}>
                {/* "?"位不能改名、改色：改色按编号改全曲，会改到同号的真舞者（cards-snap 设计稿第六节）。 */}
                {!selectionHasUnknown && selectionAction(tx("编辑名称"), "edit-3", () => { setEditingDancerId(selection[0].id); setEditName(selection[0].name); setTool(null); },
                  selection.length === 1 ? undefined : { off: tx("一次只能给一个人改名") })}
                {!selectionHasUnknown && selectionAction(tx("选中舞者颜色"), "droplet", () => setTool("colors"))}
                {/* 不用垃圾桶：删整个队形的那个就在它上面四十来点的地方，长得一样会按错（盲审第十轮 1.7）。 */}
                {selectionAction(tx("去掉选中"), "user-minus", removeSelection, { text: tx("去掉") })}
              </View>
            </View>
          </View>
          : <>
        <Text numberOfLines={1} style={workspaceStyles.selectionNote}>
          {adding ? tx("点舞台放下 {0}", dancerLabel(editor.nextDancer)) : selectionBox ? tx("拖动框选舞者") : hoverLabel}
        </Text>
        {/* 「结束添加」放在舞台上方这一行（高度固定）：以前加在舞台下面，一进添加模式舞台就被挤着上移。 */}
        {adding && <PressableScale accessibilityRole="button" accessibilityLabel={tx("结束添加")} onPress={() => { setAdding(false); cancelGesture(); }} style={workspaceStyles.done}><Text style={workspaceStyles.doneText}>{tx("结束添加")}</Text></PressableScale>}
        </>}
      </View>, adding || selection.length > 0)}
      <View testID="formation-workspace-viewport" style={workspaceStyles.viewport} onLayout={e => setViewport(e.nativeEvent.layout)}>
        <View testID="formation-stage-frame" style={{ width: workspaceWidth * zoom, height: workspaceWidth * zoom / WORKSPACE_STAGE_ASPECT, transform: [{ translateX: pan.x }, { translateY: pan.y }] }}>
          {mirrorBadgeOutside ? <View pointerEvents="none" style={workspaceStyles.mirrorBadgeOutside}>{mirrorBadge}</View> : null}
          <View pointerEvents="none" style={workspaceStyles.backCorner}>
            {mirrorBadgeOutside ? null : mirrorBadge}
            <Text numberOfLines={1} style={workspaceStyles.backLabel}>{workspaceWidth * zoom < 200 ? tx("后") : tx("舞台后方")}</Text>
          </View>
          {/* 橙色虚线圈在这一页也要说是什么：以前只有检查页写了，这里看着像「已选中」（盲审第四轮 3.4）。 */}
          {workspaceWidth * zoom >= 150 && stageDancers.some(d => d.depthUncertain && !d.unidentified)
            ? <Text testID="formation-ring-legend" pointerEvents="none" numberOfLines={1} style={workspaceStyles.ringLegend}>
              {workspaceWidth * zoom < (mirrored ? 320 : 240) ? tx("虚线圈＝没把握") : tx("橙色虚线圈＝位置没把握")}</Text> : null}
          <View style={workspaceStyles.stage}>
            <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={StyleSheet.absoluteFill}>
              <FormationStageBackdrop workspace grid={!gridHidden} />
              {rawGhost && rawDancers && <G testID="formation-raw-ghost-layer" opacity={0.45} pointerEvents="none">
                {rawDancers.map(d => <DancerMarker key={`raw-${d.id}`} dancer={d} isSelected={false} workspace reference scale={markerScale} />)}
              </G>}
              {ghosts && previousFormation && <G testID="formation-ghost-layer" opacity={0.45} pointerEvents="none">
                {/* 从上一队形的位置连一条细线到现在的位置：谁从哪来，不用两边对编号（盲审第十轮 3.19）。拖着人的时候跟着走。 */}
                {previousFormation.dancers.map(was => {
                  const now = was.unidentified ? undefined : stageDancers.find(d => d.id === was.id && !d.unidentified);
                  return now && Math.hypot(now.x - was.x, now.y - was.y) >= MOVE_EPSILON ? <Line key={`from-${was.id}`}
                    x1={workspaceMarkAt(was.x, markerScale)} y1={workspaceMarkAt(was.y, markerScale)} x2={workspaceMarkAt(now.x, markerScale)} y2={workspaceMarkAt(now.y, markerScale)}
                    stroke={dancerDisplayColor(now)} strokeWidth={0.35 * markerScale} strokeDasharray={`${1.2 * markerScale} ${0.9 * markerScale}`} /> : null;
                })}
                {previousFormation.dancers.map(d => <DancerMarker key={`ghost-${d.id}`} dancer={d} isSelected={false} workspace reference scale={markerScale} />)}
              </G>}
              {markerLayers(stageDancers, onTop, markerScale).map(({ dancer: d, part }) => <DancerMarker key={part && part !== "dot" ? `${d.id}-${part}` : d.id} dancer={d} part={part} isSelected={selectedIds.includes(d.id)} workspace scale={markerScale} />)}
              {hoverDancer && !adding && <G testID="formation-hover-ring" pointerEvents="none"
                transform={`translate(${hoverDancer.x} ${hoverDancer.y}) scale(${markerScale}) translate(${-hoverDancer.x} ${-hoverDancer.y})`}>
                <Circle cx={hoverDancer.x} cy={hoverDancer.y} r={4.2} fill="none" stroke="#FFFFFF" strokeWidth={0.35} strokeDasharray="1 0.8" />
              </G>}
              {adding && hover && <G testID="formation-hover-ghost" opacity={0.45} pointerEvents="none">
                <DancerMarker dancer={{ ...editor.nextDancer, x: hover.x, y: hover.y }} isSelected={false} workspace scale={markerScale} />
              </G>}
              {selectionBox && <Rect {...selectionBox} fill="#2F80ED" fillOpacity={0.18} stroke="#FFFFFF" strokeWidth={0.3} />}
            </Svg>
            <View testID="formation-stage-touch" ref={stageRef as any} onLayout={handleLayout} style={StyleSheet.absoluteFill} {...panResponder.panHandlers}
              onPointerDown={stagePointer("down")} onPointerMove={stagePointer("move")} onPointerUp={stagePointer("up")}
              onPointerCancel={stagePointer("cancel")} onPointerLeave={stagePointer("leave")} />
          </View>
          <Text pointerEvents="none" numberOfLines={1} style={workspaceStyles.frontLabel}>{tx("观众")}</Text>
          {fadedNotePlace ? <Text testID="formation-faded-legend" pointerEvents="none" numberOfLines={1} style={fadedNotePlace}>{fadedNote}</Text> : null}
        </View>
        {!dancers.length && !adding && <View testID="formation-empty-stage" pointerEvents="box-none" style={workspaceStyles.emptyStage}>
          <Text style={workspaceStyles.emptyTitle}>{tx("这个队形还没有舞者")}</Text>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("点舞台加人")} onPress={startAdding}
            style={[workspaceStyles.emptyAction, workspaceStyles.emptyActionPrimary]}>
            <Feather name="user-plus" size={16} color={STUDIO_COLORS.onAccent} /><Text style={workspaceStyles.emptyActionPrimaryText}>{tx("点舞台加人")}</Text>
          </PressableScale>
          {editor.adjacentSource && <PressableScale accessibilityRole="button"
            accessibilityLabel={editor.adjacentSource.relation === "previous" ? tx("带入上一个队形的全部舞者") : tx("带入下一个队形的全部舞者")}
            onPress={editor.addDancersFromAdjacent}
            style={workspaceStyles.emptyAction}>
            <Feather name="copy" size={16} color={STUDIO_COLORS.accent} />
            <Text style={workspaceStyles.emptyActionText}>{editor.adjacentSource.relation === "previous" ? tx("带入上一个队形的全部舞者（{0} 人）", editor.adjacentSource.count) : tx("带入下一个队形的全部舞者（{0} 人）", editor.adjacentSource.count)}</Text>
          </PressableScale>}
        </View>}
      </View>
      {/* 外层给的提示和报错：浮着，不占排版位置，盖在舞台上方那一行上（那一行只是一句操作提示时），刚改完的结果紧挨着舞台。
          那一行有按钮（选了人、正在加人）或有话要说时这里不画，外层把提示挪到标题栏：「N 人已选」和它的按钮照样点得到，舞台上的人也不被盖。
          以前这种时候落在舞台上沿：小手机上舞台只有 160 点高，后排的圆点被盖住上半边（盲审第五轮 1.6 和它的复查）。 */}
      {stageRowCovered ? <View testID="formation-notice-layer" pointerEvents="box-none"
        style={workspaceStyles.stageNotices}>{stageNotices}</View> : null}
      {actionRow(<View style={[workspaceStyles.transport, compactSplit && workspaceStyles.actionContent]}>
        <View style={workspaceStyles.undoGroup}>
          {[[tx("撤销"), "rotate-ccw", onUndo ?? undo, onUndo ? canUndo : editor.canUndoHere], [tx("重做"), "rotate-cw", onRedo ?? redo, onRedo ? canRedo : editor.canRedoHere]].map(([label, icon, callback, enabled]) => <PressableScale key={String(label)} accessibilityRole="button" accessibilityLabel={String(label)} disabled={!enabled} {...historyPress} onPress={() => { if (enabled) (callback as () => void)(); }} pressedScale={0.92} style={workspaceStyles.iconButton}><Feather name={icon as any} size={22} color={enabled ? "white" : "rgba(247,245,240,0.28)"} /></PressableScale>)}
        </View>
        {/* 左边两个、右边三个按钮和缩放的数字宽度都是定的，中间剩多少就写多长：放不下全名写短的，再窄只留图标（开着是蓝底）。
            以前照写全名，SE 上最右边的「适合屏幕」被屏幕边切掉，英文的整个在屏幕外面（盲审第九轮 1.25）。 */}
        <PressableScale accessibilityRole="switch" accessibilityLabel={snap ? tx("关闭对齐网格") : tx("开启对齐网格")} accessibilityState={{ checked: snap }}
          onPress={() => setSnap(!snap)} style={[workspaceStyles.snapToggle, snap && workspaceStyles.snapToggleOn]}>
          <Feather name="crosshair" size={16} color="white" />{viewport.width >= SNAP_LABEL_MIN_WIDTH ? <Text numberOfLines={1} style={workspaceStyles.snapText}>{viewport.width >= SNAP_FULL_LABEL_MIN_WIDTH ? tx("对齐网格") : tx("对齐")} {snap ? tx("开") : tx("关")}</Text> : null}
        </PressableScale>
        <View style={workspaceStyles.zoomGroup}>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("缩小舞台")} onPress={() => { const next = Math.max(1, zoom - 0.25); setZoom(next); setPan(zoomOutPan(pan, zoom, next)); }} pressedScale={0.92} style={workspaceStyles.iconButton}><Feather name="minus" size={18} color="white" /></PressableScale>
          <Text accessibilityLabel={tx("缩放 {0}%", Math.round(zoom * 100))} style={workspaceStyles.zoomText}>{Math.round(zoom * 100)}%</Text>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("放大舞台")} onPress={() => setZoom(Math.min(3, zoom + 0.25))} pressedScale={0.92} style={workspaceStyles.iconButton}><Feather name="plus" size={18} color="white" /></PressableScale>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("适合屏幕")} onPress={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} pressedScale={0.92} style={workspaceStyles.iconButton}><Feather name="maximize" size={22} color="white" /></PressableScale>
        </View>
      </View>)}
      {/* 工具面板锚在这个容器的顶部、和队形条一样高：只盖住队形条，盖不到上面的撤销 / 重做，也盖不到下面的工具栏。 */}
      {/* 侧栏布局（横着的 iPad）底部只有队形条，放不下两行的换摆法条，照旧排在队形条上面：放在容器外面，开着的面板不盖它。 */}
      {toolRail && refit.session && !adding ? compactRefit
        ? <ScrollView testID="formation-compact-refit" style={workspaceStyles.compactRefit} keyboardShouldPersistTaps="handled">{refitBar(refit.session)}</ScrollView>
        : refitBar(refit.session) : null}
      <View testID="formation-tool-dock" style={[workspaceStyles.dock, toolRail && (!compactSplit || tool) && workspaceStyles.dockRail, compactRefit && workspaceStyles.dockHidden]}>
      {formationStrip}
      {toolRail ? null : toolbar}
      {/* 换工具时不重新挂这一块：以前旧面板先没了、新的半透明地升上来，下面的队形标签和它的字叠在一起闪一下（盲审第九轮 3.24）。 */}
      {tool && <FadeInView offset={-10} testID="formation-tool-panel" style={colorPanelTall ? [workspaceStyles.toolPanel, workspaceStyles.toolPanelTall] : workspaceStyles.toolPanel}>
        {/* 「×」不跟着滚：以前翻到后面它也滚走了，原来的地方变成「恢复原始站位」「向右微调」，照习惯去点关闭就把队形改了（第七轮复查 a）。 */}
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("关闭工具面板")} onPress={() => setTool(null)} pressedScale={0.92} style={[workspaceStyles.panelClose, workspaceStyles.panelCloseFixed]}><Feather name="x" size={20} color="white" /></PressableScale>
        <PanelContent key={panelSwaps} swapped={panelSwaps > 0}>
        <ScrollView ref={panelScrollRef} horizontal contentContainerStyle={workspaceStyles.toolsContent} keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
          onLayout={e => { const view = e.nativeEvent.layout.width; setPanelScroll(current => current.view === view ? current : { ...current, view }); }}
          onContentSizeChange={content => setPanelScroll(current => current.content === content ? current : { ...current, content })}
          onScroll={e => { const x = e.nativeEvent.contentOffset.x; setPanelScroll(current => Math.abs(current.x - x) < 4 ? current : { ...current, x }); }} scrollEventThrottle={48}>
        {tool === "dancers" && <>
          {action(tx("自动加一人"), "user-plus", autoAddDancer, dancers.length >= MAX_TEMPLATE_PEOPLE, false, dancers.length >= MAX_TEMPLATE_PEOPLE ? tx("自动加一人（最多 {0} 人）", MAX_TEMPLATE_PEOPLE) : tx("自动加一人"))}
          {action(tx("点舞台加人"), "map-pin", startAdding)}
          {action(tx("全选"), "users", () => select(dancers.map(d => d.id), true), !dancers.length)}
          {action(tx("取消选择"), "x-circle", () => select([]), !selection.length)}
          {action(tx("去掉选中"), "user-minus", removeSelection, !selection.length)}
        </>}
        {tool === "positions" && <>
          {!selection.length && <Text style={workspaceStyles.panelNote}>{tx("先在舞台上点选舞者\n选 1 人可以微调，选 2 人可以交换")}</Text>}
          {/* 四个方向排在最前面、一页放得下：以前「上」「下」在小手机上要翻页才看得见（盲审第十轮 1.15）。
              说法照台上的「后」「前（观众）」，不说上、下。 */}
          {!!selection.length && <>
            {nudgeButton(tx("往左半格"), "arrow-left", -1, 0)}
            {nudgeButton(tx("往右半格"), "arrow-right", 1, 0)}
            {nudgeButton(tx("往后半格"), "arrow-up", 0, -1)}
            {nudgeButton(tx("往前半格"), "arrow-down", 0, 1)}
          </>}
          {spot && <Text testID="formation-spot" style={[workspaceStyles.spot, regular && workspaceStyles.spotWide]}>{tx("{0}\n{1}", spot.across, spot.depth)}</Text>}
          {canSwapSelection && <>
            <View style={workspaceStyles.panelDivider} />
            {action(tx("交换位置（仅此队形）"), "shuffle", () => swapSelected("formation"))}
            {action(tx("从此起对调编号"), "repeat", () => swapSelected("fromHere"))}
          </>}
          {(selection.length > 2 || (selection.length === 1 && regular)) && <Text style={workspaceStyles.panelNote}>{tx("交换位置 / 对调编号\n要正好选 2 位舞者")}</Text>}
        </>}
        {tool === "presets" && <>
          {/* 两组：整队整理（不用选人）｜把选中的人排成横排 / 竖排 / 圆形。 */}
          {action(tx("整理成标准"), "align-center", tidyFormation, dancers.length < 2 || dancers.length > MAX_TEMPLATE_PEOPLE, false, tx("把整个队形整理成标准队形"))}
          {action(tx("换一种摆法"), "shuffle", rearrangeFormation, dancers.length < 2 || dancers.length > MAX_TEMPLATE_PEOPLE, false, tx("给这个队形换一种摆法"))}
          {rawDancers && action(tx("恢复原始站位"), "rotate-ccw", restoreRaw, false, false, tx("恢复成识别到的原始站位"))}
          <View style={workspaceStyles.panelDivider} />
          {action(tx("横排"), "minus", () => preset("line"), selection.length < 2)}{action(tx("竖排"), "more-vertical", () => preset("column"), selection.length < 2)}{action(tx("圆形"), "circle", () => preset("circle"), selection.length < 2)}
          {/* 说明放在三个按钮后面：以前排在前面，横屏 iPad 上把「竖排」挤掉一半、「圆形」挤到看不见（盲审第四轮 4.12）。 */}
          {selection.length < 2 && <Text style={workspaceStyles.panelNote}>{tx("横排 / 竖排 / 圆形\n先选 2 人")}</Text>}
        </>}
        {tool === "actions" && <>
          <Text style={workspaceStyles.panelNote}>{selection.length ? tx("只翻转选中的 {0} 人\n点空白取消选择后翻转整个队形", selection.length) : tx("翻转整个队形\n先选人就只翻转选中的")}</Text>
          {/* 两个图标一个左右对折、一个上下对折：以前都是「方框里一条竖线」，只能靠下面的小字分（盲审第四轮 3.15）。 */}
          {action(tx("左右翻转"), "mci:flip-horizontal", () => flip("x"), !dancers.length)}
          {action(tx("前后翻转"), "mci:flip-vertical", () => flip("y"), !dancers.length)}
        </>}
        {tool === "ghosts" && <>
          {action(ghosts ? tx("隐藏上一队形") : tx("显示上一队形"), "copy", () => { setGhosts(!ghosts); setRawGhost(false); }, !previousFormation, ghosts)}
          {rawDancers && action(rawGhost ? tx("隐藏原始站位") : tx("显示原始站位"), "layers", () => { setRawGhost(!rawGhost); setGhosts(false); }, false, rawGhost)}
          <Text style={workspaceStyles.panelNote}>{rawGhost && rawDancers ? tx("淡色显示识别到的原始站位\n不会修改舞者位置")
            : previousFormation ? tx("淡色是上一队形，不会改动\n细线连到每个人现在的位置") : tx("当前是第一套队形\n还没有上一队形")}</Text>
        </>}
        {tool === "settings" && <>
          {action(gridHidden ? tx("显示网格") : tx("隐藏网格"), "grid", () => setGridHidden(!gridHidden), false, !gridHidden)}
          {action(hapticsOff ? tx("开启选中震动") : tx("关闭选中震动"), "smartphone", () => setHapticsOff(!hapticsOff), false, !hapticsOff)}
          <Text style={workspaceStyles.panelNote}>{tx("对齐网格的开关在舞台下方\n打开后松手落到网格交点")}</Text>
        </>}
        {tool === "colors" && <View style={[workspaceStyles.swatches, { width: swatchColumns * swatchWidth }]}>
          {swatches.map(({ color, name }) => {
            const used = colorsInUse.has(color);
            return <PressableScale key={color} accessibilityRole="button" accessibilityLabel={tx("设置选中颜色 {0}", tx(name))} accessibilityState={{ selected: used }}
              onPress={() => { setDancerColors(selection.map(d => d.id), color); usedSelectionRef.current = selection.map(d => d.id); }} pressedScale={0.92} style={[workspaceStyles.swatchCell, { width: swatchWidth }]}>
              <View style={[workspaceStyles.swatch, { backgroundColor: color }, used && workspaceStyles.swatchUsed]}>
                {used ? <Feather name="check" size={18} color={dancerInkColor(color)} /> : null}
              </View>
            </PressableScale>;
          })}
        </View>}
        </ScrollView>
        {/* 右边还有内容没露出来：盖一条带箭头的边，不让最后一个按钮半截停在面板边上像是坏了（盲审第四轮 1.15 / 3.13）。
            箭头本身就能点，点了往后翻。以前它只是画上去的，点它点到的是压在下面的「向上微调」，人一次往后挪 0.5（盲审第七轮 3.7）。
            翻过去以后左边也有一个，点了翻回来。 */}
        {panelScroll.x > 12 && <PressableScale testID="formation-tool-panel-back" accessibilityRole="button" accessibilityLabel={tx("看前面的工具")}
          onPress={() => panelScrollRef.current?.scrollTo?.({ x: Math.max(0, panelScroll.x - panelScroll.view * 0.7), animated: true })} style={[workspaceStyles.panelMore, workspaceStyles.panelBack]}>
          <Feather name="chevron-left" size={18} color={STUDIO_COLORS.text} />
        </PressableScale>}
        {panelScroll.content - panelScroll.view - panelScroll.x > 12 && <PressableScale testID="formation-tool-panel-more" accessibilityRole="button" accessibilityLabel={tx("看后面的工具")}
          onPress={() => panelScrollRef.current?.scrollTo?.({ x: Math.min(panelScroll.x + panelScroll.view * 0.7, panelScroll.content - panelScroll.view), animated: true })} style={workspaceStyles.panelMore}>
          <Feather name="chevron-right" size={18} color={STUDIO_COLORS.text} />
        </PressableScale>}
        </PanelContent>
      </FadeInView>}
      {/* 换摆法条顶替队形条和工具栏那一块，不再插进排版里：以前它一出现，舞台当场缩小三分之一、所有圆点换位置，
          正要看「加进来以后站哪」的时候分不清是队形变了还是画面缩了（2026-12-24 盲审第二轮，3 位都报了）。 */}
      {!toolRail && refit.session && !adding ? <View testID="formation-refit-cover" style={workspaceStyles.refitCover}>{refitBar(refit.session)}</View> : null}
      </View>
      </View>
      {toolRail ? toolbar : null}
      {nameSheet}
    </View>;
  }

  return (
    <View style={styles.container}>
      {/* ── 工具栏 ── */}
      {showToolbar && (
        <View style={styles.toolbar}>
          <Text style={styles.formationName} numberOfLines={1}>
            {String(selectedFormation.name ?? '')}
          </Text>
          <Text style={styles.dancerCount}>
            {dancers.length} {tx("人")}
          </Text>
          <View style={styles.toolbarActions}>
            <ToolButton
              icon="copy"
              label={tx("复制")}
              onPress={copyFormation}
            />
            <ToolButton
              icon="rotate-ccw"
              label={tx("撤销")}
              disabled={!canUndo}
              onPress={undo}
            />
            <ToolButton
              icon="rotate-cw"
              label={tx("重做")}
              disabled={!canRedo}
              onPress={redo}
            />
          </View>
        </View>
      )}

      {/* ── SVG 舞台 ── */}
      <View
        style={[styles.stageWrapper, { width: stageSize, height: stageSize }]}
      >
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          <FormationStageBackdrop />

          {/* 舞者点位 */}
          {backToFront(dancers, onTop).map((dancer) => (
            <DancerMarker
              key={dancer.id}
              dancer={dragPreview?.formationId === selectedFormationId && dragPreview.dancerId === dancer.id
                ? { ...dancer, x: dragPreview.x, y: dragPreview.y } : dancer}
              isSelected={selectedDancerId === dancer.id}
            />
          ))}

          {/* 操作提示 */}
          {dancers.length === 0 && (
            <SvgText
              x="50"
              y="45"
              fontSize="4"
              fill="#9699A8"
              textAnchor="middle"
              fontWeight="600"
            >
              {tx("点击舞台添加舞者")}
            </SvgText>
          )}
        </Svg>

        {/* ── 触摸层（PanResponder） ── */}
        <View
          testID="formation-stage-touch"
          ref={stageRef as any}
          onLayout={handleLayout}
          style={StyleSheet.absoluteFill}
          {...panResponder.panHandlers}
        />
      </View>

      {selectedDancer && (
        <View style={styles.depthControls}>
          <PressableScale
            accessibilityRole="button"
            style={styles.nameButton}
            disabled={selectedDancer.unidentified === true}
            onPress={() => beginRename(selectedDancer)}
          >
            <Text style={styles.depthLabel}>
              {selectedDancer.unidentified ? tx("还没编号，要补号请回到检查编号那一步。") : selectedDancer.name || selectedDancer.id}
              {selectedDancer.depthUncertain ? tx(" · 深度待定") : ""}
            </Text>
          </PressableScale>
          <Text style={styles.depthLabel}>
            X {selectedDancer.x.toFixed(2)} · Y {selectedDancer.y.toFixed(2)}
          </Text>
          {([
            [tx("左"), -0.5, 0], [tx("右"), 0.5, 0], [tx("上"), 0, -0.5], [tx("下"), 0, 0.5],
          ] as const).map(([direction, dx, dy]) => (
            <PressableScale
              key={direction}
              accessibilityRole="button"
              accessibilityLabel={tx("向{0}微调 0.5", direction)}
              style={styles.depthBtn}
              onPress={() => moveDancer(selectedDancer.id,
                Math.max(0, Math.min(100, selectedDancer.x + dx)) / 100,
                Math.max(0, Math.min(100, selectedDancer.y + dy)) / 100)}
            >
              <Text style={styles.depthBtnText}>{direction} 0.5</Text>
            </PressableScale>
          ))}
          {selectedDancer.unidentified ? null : <View style={styles.colorChoices}>
            {DANCER_COLOR_PALETTE.map(({ color, name }) => (
              <PressableScale
                key={color}
                accessibilityRole="button"
                accessibilityLabel={tx("设置舞者颜色 {0}", tx(name))}
                accessibilityState={{ selected: dancerDisplayColor(selectedDancer) === color }}
                style={styles.colorButton}
                onPress={() => setDancerColor(selectedDancer.id, color)}
              >
                <View style={[styles.colorSwatch, { backgroundColor: color }]} />
              </PressableScale>
            ))}
          </View>}
          {(["back", "middle", "front"] as const).map((layer) => (
            <PressableScale
              key={layer}
              style={[
                styles.depthBtn,
                selectedDancer.depthLayer === layer && styles.depthBtnActive,
              ]}
              onPress={() => setDancerDepthLayer(selectedDancer.id, layer)}
            >
              <Text
                style={[
                  styles.depthBtnText,
                  selectedDancer.depthLayer === layer && styles.depthBtnTextActive,
                ]}
              >
                {layer === "back" ? tx("后") : layer === "middle" ? tx("中") : tx("前")}
              </Text>
            </PressableScale>
          ))}
          {/* 手设的前后层可单独撤回到识别值；旧档识别结果没有前后层时就回到缺省（审查 D10k 第 2 轮建议 1）。 */}
          {canRevertDancerDepthLayer(selectedDancer.id) && (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={tx("撤回手设的前后层，回到识别结果")}
              style={styles.depthBtn}
              onPress={() => revertDancerDepthLayer(selectedDancer.id)}
            >
              <Text style={styles.depthBtnText}>{tx("撤回前后")}</Text>
            </PressableScale>
          )}
        </View>
      )}

      {/* ── 底部操作提示 ── */}
      {showFooter && (
        <View style={styles.footer}>
          <Text style={styles.footerText}>
            {tx("点击空白添加 · 拖拽移动 ·")} {Platform.OS === "web" ? tx("右键") : tx("长按")}{tx("删除 · 点击编号改名")}
          </Text>
        </View>
      )}

      {/* ── 名称编辑：底部卡片 ── */}
      {nameSheet}

    </View>
  );
}

/* ─── 子组件 ────────────────────────────────────────────── */

interface ToolButtonProps {
  icon: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}

function ToolButton({ icon, label, disabled, onPress }: ToolButtonProps) {
  return (
    <PressableScale
      style={[styles.toolBtn, disabled && styles.toolBtnDisabled]}
      onPress={onPress}
      disabled={disabled}
    >
      <Feather
        name={icon as any}
        size={16}
        color={disabled ? "rgba(247,245,240,0.28)" : STUDIO_COLORS.text}
      />
      <Text
        style={[styles.toolBtnLabel, disabled && styles.toolBtnLabelDisabled]}
      >
        {label}
      </Text>
    </PressableScale>
  );
}

/** 工具面板里「×」右边那一段。swapped：面板本来就开着、换了个工具，内容淡入；刚打开时跟着整块面板一起出现，自己不再淡一次。 */
function PanelContent({ swapped, children }: { swapped: boolean; children: React.ReactNode }) {
  return swapped ? <FadeInView offset={0} style={workspaceStyles.panelTools}>{children}</FadeInView> : <View style={workspaceStyles.panelTools}>{children}</View>;
}

interface EmptyStateProps {
  message: string;
  onAction: () => void;
  actionLabel: string;
}

function EmptyState({ message, onAction, actionLabel }: EmptyStateProps) {
  return (
    <View style={styles.emptyState}>
      <Feather name="users" size={40} color={STUDIO_COLORS.muted} />
      <Text style={styles.emptyText}>{message}</Text>
      <PressableScale style={styles.createBtn} onPress={() => onAction()}>
        <Feather name="plus" size={18} color="#fff" />
        <Text style={styles.createBtnText}>{actionLabel}</Text>
      </PressableScale>
    </View>
  );
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
    minHeight: 300,
  },

  /* ── 工具栏 ── */
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
    gap: 8,
  },
  formationName: {
    fontSize: 15,
    fontWeight: "700",
    color: STUDIO_COLORS.text,
    flex: 1,
  },
  dancerCount: {
    fontSize: 13,
    fontWeight: "600",
    color: STUDIO_COLORS.muted,
    marginRight: 4,
  },
  toolbarActions: {
    flexDirection: "row",
    gap: 4,
  },
  toolBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 9,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  toolBtnDisabled: {
    opacity: 0.5,
    backgroundColor: STUDIO_COLORS.surface,
  },
  toolBtnLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: STUDIO_COLORS.text,
  },
  toolBtnLabelDisabled: {
    color: "rgba(247,245,240,0.28)",
  },

  /* ── 舞台 ── */
  stageWrapper: {
    margin: 12,
    aspectRatio: 1,
    alignSelf: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: 24,
    backgroundColor: "#0D0E15",
    position: "relative",
    overflow: "hidden",
  },

  /* ── 底部提示 ── */
  footer: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  footerText: {
    fontSize: STUDIO_TYPE.caption,
    color: STUDIO_COLORS.muted,
    textAlign: "center",
    fontWeight: "500",
  },
  depthControls: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: 14,
    backgroundColor: STUDIO_COLORS.surface,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  nameButton: {
    minHeight: 44,
    minWidth: 56,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  colorChoices: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  colorButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  colorSwatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.82)",
  },
  depthLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: STUDIO_COLORS.text,
    marginRight: 4,
  },
  depthBtn: {
    minWidth: 34,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.raised,
  },
  depthBtnActive: {
    borderColor: STUDIO_COLORS.accent,
    backgroundColor: STUDIO_COLORS.accentSoft,
  },
  depthBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: STUDIO_COLORS.muted,
  },
  depthBtnTextActive: {
    color: STUDIO_COLORS.accent,
  },

  /* ── 空状态 ── */
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
    padding: 32,
  },
  emptyText: {
    fontSize: 15,
    color: STUDIO_COLORS.muted,
    fontWeight: "500",
    textAlign: "center",
  },
  createBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 13,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  createBtnText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
  },

  /* ── 名称编辑 ── */
  nameInputOverlay: {
    position: "absolute",
    width: 120,
    zIndex: 100,
  },
  nameInput: {
    backgroundColor: STUDIO_COLORS.raised,
    borderWidth: 2,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 14,
    fontWeight: "600",
    color: STUDIO_COLORS.text,
    textAlign: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 4,
  },

});

const WORKSPACE_CONTROL = "#232633";

/** 舞台上方那一行（操作提示 / 「N 人已选」）的固定高度。 */
const SELECTION_ROW_HEIGHT = 44;
/** 舞台下面那一排（撤销、对齐、缩放）有多宽才写得下「对齐网格 关」/「Snap to grid off」；再窄写「对齐 关」。 */
const SNAP_FULL_LABEL_MIN_WIDTH = 430;
/** 窄到连短的也写不下（放大显示的小手机，320 点宽）：只留图标。 */
const SNAP_LABEL_MIN_WIDTH = 350;

/** 淡色圆点的说明：写在台里时离台边多远，挂在台外面时离台多远。 */
const STAGE_NOTE_INSET = 10;
const STAGE_NOTE_GAP = 8;

/** 颜色面板里每个颜色至少占多大（触区）；地方够就排开一些。 */
const SWATCH_CELL = 44;
/** 工具面板左边的「×」连着边线有多宽。 */
const PANEL_CLOSE_WIDTH = 51;

const workspaceStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: STUDIO_COLORS.background, minHeight: 0 },
  rootRail: { flexDirection: "row" },
  actionScroll: { flexGrow: 0, flexShrink: 0 },
  actionContent: { flexGrow: 1 },
  compactRefit: { flexGrow: 0, flexShrink: 1, minHeight: 44, maxHeight: "38%" },
  dockHidden: { display: "none" },
  main: { flex: 1, minWidth: 0, minHeight: 0 },
  selectionRow: { height: SELECTION_ROW_HEIGHT, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  // 「1 人已选」「点舞台放下 2 号」只是说明，不能点：不画成蓝底胶囊，那是旁边「结束添加」的样子（盲审第十轮 2.20）。
  selectionNote: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "600" },
  // 选了人的那一行：两头对齐，最宽 480（平板上不拉到整栏那么开）。
  selectionBar: { flex: 1, maxWidth: 480, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 8 },
  selectionRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  selectionActions: { flexDirection: "row", borderRadius: 22, backgroundColor: WORKSPACE_CONTROL },
  selectionActionOff: { opacity: 0.3 },
  // 小手机（375 点宽）选了两个人时这一行最挤：「2 selected」、交换位置、两个图标、「Remove」要正好放下。
  selectionAction: { minWidth: 44, height: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 10 },
  selectionActionText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "600" },
  selectionSwap: { height: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 22, backgroundColor: WORKSPACE_CONTROL },
  selectionSwapText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "600" },
  emptyStage: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 16 },
  emptyTitle: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "600" },
  emptyAction: { minHeight: 44, maxWidth: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 16, borderRadius: 22, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine, backgroundColor: STUDIO_COLORS.raised },
  emptyActionPrimary: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  emptyActionPrimaryText: { color: STUDIO_COLORS.onAccent, fontSize: 14, fontWeight: "700" },
  emptyActionText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "600", flexShrink: 1 },
  viewport: { flex: 1, minHeight: 100 + STAGE_VERTICAL_MARGIN, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  // 提示条：盖在舞台上沿，不占排版位置（出现、消失时舞台不动）。
  // 正好盖住舞台上方那一行，提示条在这一行里上下居中：带「撤销」的那种比这一行高 2 点，上下各出去 1 点，碰不到舞台框（隔着 4 点）。
  stageNotices: { position: "absolute", top: 0, left: 0, right: 0, height: SELECTION_ROW_HEIGHT, justifyContent: "center", zIndex: 6 },
  stage: { flex: 1, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine, borderRadius: 14, overflow: "hidden" },
  ringLegend: { position: "absolute", top: 5, right: 10, zIndex: 1, color: STAGE_COLORS.uncertain, fontSize: STUDIO_TYPE.caption, fontWeight: "600", opacity: 0.9 },
  backCorner: { position: "absolute", top: 5, left: 10, zIndex: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  mirrorBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: STUDIO_COLORS.accentSoft },
  mirrorBadgeOutside: { position: "absolute", top: 5, left: -64, width: 58, alignItems: "flex-end" },
  mirrorBadgeText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  backLabel: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "600", opacity: 0.8 },
  frontLabel: { position: "absolute", bottom: 5, left: 10, zIndex: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "600", opacity: 0.8 },
  fadedLegend: { position: "absolute", bottom: 5, right: STAGE_NOTE_INSET, zIndex: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "600", opacity: 0.8 },
  hint: { flexShrink: 1, textAlign: "center", color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16, paddingHorizontal: 16 },
  dock: { flexShrink: 0 },
  refitCover: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 11, backgroundColor: STUDIO_COLORS.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: STUDIO_COLORS.hairline },
  // 工具栏挪到侧边后，底部只剩提示和队形条；留够工具面板（约 90 高）的位置，面板不伸出屏幕。
  dockRail: { minHeight: 68 },
  snapToggle: { minWidth: 44, height: 44, flexShrink: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 10, borderRadius: 22, backgroundColor: WORKSPACE_CONTROL },
  snapToggleOn: { backgroundColor: STUDIO_COLORS.accentFill },
  snapText: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "600" },
  transport: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 52 },
  undoGroup: { flexShrink: 0, flexDirection: "row", borderRadius: 22, backgroundColor: WORKSPACE_CONTROL },
  zoomGroup: { flexShrink: 0, flexDirection: "row", alignItems: "center", borderRadius: 22, backgroundColor: WORKSPACE_CONTROL },
  zoomText: { color: STUDIO_COLORS.text, fontSize: 12, width: 36, textAlign: "center", fontVariant: ["tabular-nums"] },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  tools: { flexGrow: 0, flexShrink: 0, height: 76, backgroundColor: STUDIO_COLORS.surface, borderTopWidth: 1, borderTopColor: STUDIO_COLORS.hairline },
  // 工具面板和队形条一样高（60）：按钮 50 高，触区够 44。
  // 375 点宽的手机上「舞者」面板五个按钮加关闭要正好放下：按钮之间不再留空（按钮本身没有底色，看不出差别）。
  toolsContent: { paddingRight: 5, paddingVertical: 4, gap: 0 },
  toolbarContent: { flexGrow: 1, width: "100%", paddingHorizontal: 4, paddingTop: 6, paddingBottom: 6 },
  toolsCentered: { flexGrow: 1, justifyContent: "center", gap: 2 },
  toolsRail: { flexGrow: 0, flexShrink: 0, width: 80, backgroundColor: STUDIO_COLORS.surface, borderLeftWidth: 1, borderLeftColor: STUDIO_COLORS.hairline },
  toolsRailContent: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingVertical: 8, gap: 4 },
  // 高度跟着内容走，间隔处处一样。以前写死 60：英文的名字折成两行就伸出去，盖住下一个的字（盲审第十轮 4.22）。
  // 6 个竖排约 450 高：横着的 iPad 都放得下，再矮就在侧栏里上下滑。
  mainActionRail: { width: 72, paddingVertical: 5 },
  mainAction: { alignItems: "center", justifyContent: "center", gap: 4 },
  mainActionFixed: { width: 72, height: 64 },
  // 手机：6 个工具按字的长短分宽度，不用左右滑着找，英文的长名字也不折行。
  mainActionShare: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 52, height: 64, paddingHorizontal: 1 },
  toolPanel: { position: "absolute", top: 0, left: 0, right: 0, height: 60, zIndex: 10, flexDirection: "row", backgroundColor: STUDIO_COLORS.raised, borderRadius: 18, borderWidth: 1, borderColor: STUDIO_COLORS.hairline, elevation: 8, shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
  toolPanelTall: { height: "100%" },
  panelClose: { minWidth: 44, minHeight: 44, alignSelf: "center", alignItems: "center", justifyContent: "center" },
  panelCloseFixed: { marginLeft: 5 },
  /** 「×」右边会滚的那一段；两头的箭头盖在它的边上。 */
  panelTools: { flex: 1, minWidth: 0 },
  panelBack: { left: 0, right: undefined, borderTopRightRadius: 0, borderBottomRightRadius: 0, borderLeftWidth: 0, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: STUDIO_COLORS.hairline },
  panelMore: { position: "absolute", top: 0, right: 0, bottom: 0, width: 44, alignItems: "center", justifyContent: "center", backgroundColor: STUDIO_COLORS.raised,
    borderTopRightRadius: 17, borderBottomRightRadius: 17, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: STUDIO_COLORS.hairline },
  panelDivider: { width: StyleSheet.hairlineWidth, alignSelf: "stretch", marginVertical: 8, marginHorizontal: 4, backgroundColor: STUDIO_COLORS.hairline },
  panelNote: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 18, alignSelf: "center", paddingHorizontal: 8 },
  action: { minWidth: 60, minHeight: 50, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 4 },
  actionIcon: { width: 32, height: 32, borderRadius: 16, backgroundColor: WORKSPACE_CONTROL, alignItems: "center", justifyContent: "center" },
  mainIcon: { width: 38, height: 38, borderRadius: 19 },
  actionIconActive: { backgroundColor: STUDIO_COLORS.accentFill },
  actionText: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16, textAlign: "center" },
  // 只换颜色，不加粗：加粗会变宽，开一个工具别的跟着挪。
  actionTextActive: { color: STUDIO_COLORS.text },
  // 375 点宽的手机上四个方向和「他站在哪」正好一页：4 × 52 ＋ 112，加上左边的「×」。
  nudge: { minWidth: 52, paddingHorizontal: 0 },
  spot: { width: 112, alignSelf: "center", textAlign: "center", color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 14, fontVariant: ["tabular-nums"] },
  spotWide: { width: 170, lineHeight: 18 },
  swatches: { flexDirection: "row", flexWrap: "wrap", alignSelf: "center" },
  swatchCell: { height: SWATCH_CELL, alignItems: "center", justifyContent: "center" },
  swatch: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  // 正在用的：大一圈、白边、打勾。
  swatchUsed: { width: 36, height: 36, borderRadius: 18, borderWidth: 3, borderColor: STUDIO_COLORS.text },
  done: { height: 36, justifyContent: "center", borderRadius: 18, paddingHorizontal: 18, backgroundColor: STUDIO_COLORS.accentFill },
  hintWide: { fontSize: 14, lineHeight: 20 },
  hintFlash: { color: STUDIO_COLORS.warning, fontWeight: "700" },
  doneText: { color: STUDIO_COLORS.onAccent, fontSize: 14, fontWeight: "700" },
  nameInput: { minHeight: 44, width: 180, padding: 10, color: STUDIO_COLORS.text, backgroundColor: WORKSPACE_CONTROL, borderRadius: 10, fontSize: 16 },
});
