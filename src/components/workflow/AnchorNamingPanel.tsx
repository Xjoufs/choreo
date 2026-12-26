import { useMemo, useRef, useState } from "react";
import {
  Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
  type GestureResponderEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle,
} from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TYPE } from "../../constants/theme";
import type { NativePoseBBox, NativePosePoint } from "../../types/nativePose";
import {
  fitBoxes, framePointToImage, snapTapToBox, FULL_FRAME, MAX_FRAME_ZOOM, panBy, pinchView, TAP_SLOP, zoomAbout, ZOOM_STEP,
  type FramePoint, type FrameView,
} from "./anchorFrameZoom";
import { NO_DANCER_NAMES, callDancers, numberAndName, shortDancerName, type DancerNames } from "../../text/dancerNames";
import { tx, txList } from "../../i18n/tx";
import { formatTime } from "../../utils/formatTime";
import { everyoneApart, type AnchorReason } from "../../cv/anchorChoice";
import { onlyMirrorHit, type NormalizedBox } from "../../cv/mirrorExclusion";
import type { MirrorExclusion } from "../../types";
import PressableScale from "../motion/PressableScale";
import MirrorLineEditor, { MirrorShade } from "./MirrorLineEditor";

export interface AnchorFrameProps {
  imageUri: string | null;
  imageSize: { width: number; height: number };
  boxes: NativePoseBBox[];
  points: Array<NativePosePoint | null | undefined>;
  /** 给了就可以点；不给是只读的对照图。 */
  onPoint?: (point: NativePosePoint) => void;
  /** 这一下离谁都远，没算数（不落编号、不跳到下一位）：外面据此说一句「没点到人」。 */
  onMiss?: () => void;
  accessibilityLabel: string;
  /** 正在双指缩放或拖动放大后的画面（外层的滚动要让开）。 */
  onGestureActive?: (active: boolean) => void;
  /** 镜子线：镜子那一侧盖灰（新视频适配设计稿第四节）。 */
  mirror?: MirrorExclusion | null;
  /** 画面最高多高（见 namingFrameMaxHeight）；不给就按宽度排满。 */
  maxHeight?: number;
}

/** 点落在哪个人的框里（落在多个框里取最小的那个）；不在任何框里返回 null。 */
export function boxForPoint(boxes: NativePoseBBox[], point: NativePosePoint): NativePoseBBox | null {
  let best: NativePoseBBox | null = null;
  for (const box of boxes) {
    if (point.x < box.x1 || point.x > box.x2 || point.y < box.y1 || point.y > box.y2) continue;
    if (!best || (box.x2 - box.x1) * (box.y2 - box.y1) < (best.x2 - best.x1) * (best.y2 - best.y1)) best = box;
  }
  return best;
}

/**
 * 编号标签贴在哪：点在某个人的框里时，贴在这个人头顶上方（不挡脸和衣服）；否则贴在点的位置。
 * 返回归一化坐标，above 表示标签整体在这个点的上方。
 */
export function markerAnchor(boxes: NativePoseBBox[], point: NativePosePoint): { x: number; y: number; above: boolean } {
  const box = boxForPoint(boxes, point);
  return box ? { x: (box.x1 + box.x2) / 2, y: box.y1, above: true } : { x: point.x, y: point.y, above: false };
}

/**
 * 编号牌最终摆在哪（设计稿 M-03、R-16）：贴在头顶上方，但离画面顶边太近时改贴在人框顶边内侧，
 * 左右夹在画面里，两位数（10–15 号）也不会被画框切掉一半。返回归一化坐标。
 *
 * body：这个编号的人占的地方（点没落在谁的框里时就是那个点）。放大后整个人都在画面外时返回 null，不画他的牌子：
 * 以前牌子照样夹在画面边上，看着像旁边那个人的号（盲审第九轮 4.4）。露出一部分的照旧夹在边内。
 */
export function markerPlacement(
  anchor: { x: number; y: number; above: boolean },
  view: { zoom: number; cx: number; cy: number } = { zoom: 1, cx: 0.5, cy: 0.5 },
  body: NativePoseBBox = { x1: anchor.x, y1: anchor.y, x2: anchor.x, y2: anchor.y },
): { x: number; y: number; inside: boolean } | null {
  // 放大以后看得到的只是画面的一块：边界按这一块算（审查 C-10）。
  const zoom = view.zoom > 0 ? view.zoom : 1;
  const half = 0.5 / zoom;
  const top = view.cy - half;
  const left = view.cx - half;
  const right = view.cx + half;
  if (body.x2 < left || body.x1 > right || body.y2 < top || body.y1 > view.cy + half) return null;
  const inside = anchor.above && anchor.y - top < MARKER_TOP_ROOM / zoom;
  const side = MARKER_SIDE_ROOM / zoom;
  // 头在画面上边以外、身子还看得见：牌子贴着画面顶边。
  return { x: Math.max(left + side, Math.min(right - side, anchor.x)), y: inside ? Math.max(top, anchor.y) : anchor.y, inside };
}
/** 头顶上方放编号牌至少要留的高度（占画面高度的比例，约 28pt）。 */
const MARKER_TOP_ROOM = 0.08;
/** 编号牌离左右边至少留的宽度（占画面宽度的比例）。 */
const MARKER_SIDE_ROOM = 0.04;

/**
 * 把画面裁到某个人身上需要的图片尺寸与偏移：按框高把人放满裁剪框，保持画面比例，左右以框中心对齐。
 */
export function cropLayout(
  box: NativePoseBBox,
  imageSize: { width: number; height: number },
  cropHeight: number,
): { cropWidth: number; imageWidth: number; imageHeight: number; left: number; top: number } | null {
  const boxHeight = box.y2 - box.y1;
  const boxWidth = box.x2 - box.x1;
  if (!(boxHeight > 0) || !(boxWidth > 0) || !(imageSize.width > 0) || !(imageSize.height > 0)) return null;
  const imageHeight = cropHeight / boxHeight;
  const imageWidth = imageHeight * (imageSize.width / imageSize.height);
  const cropWidth = Math.max(36, Math.min(96, boxWidth * imageWidth));
  return {
    cropWidth, imageWidth, imageHeight,
    left: cropWidth / 2 - ((box.x1 + box.x2) / 2) * imageWidth,
    top: -box.y1 * imageHeight,
  };
}

const CROP_HEIGHT = 120;

/**
 * 第一次点名时每个编号对应的人：一人一张裁出来的小图，编号写在图的下面，不挡人。
 * 后两次点名时对照着认人；当前要点的编号会高亮。
 */
export function DancerCrops({ reference, activeDancer, onSelect, marks, problems, names = NO_DANCER_NAMES, cropHeight = CROP_HEIGHT }: {
  reference: { imageUri: string | null; imageSize: { width: number; height: number };
    boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> };
  activeDancer?: number;
  onSelect?: (dancer: number) => void;
  /**
   * 这一刻每个编号点了没有（undefined 没点、null 看不见、有点＝已点）。给了它，这排小图同时就是选编号的那排按钮：
   * 编号后面带 ✓ × !，点过的蓝边，正在点的白边蓝底。
   */
  marks?: Array<NativePosePoint | null | undefined>;
  problems?: Array<string | null | undefined>;
  /** 自己起的名字：写在编号下面一行。 */
  names?: DancerNames;
  cropHeight?: number;
}) {
  return (
    <View accessibilityRole={marks ? "radiogroup" : undefined} style={styles.crops}>
      {reference.points.map((point, index) => {
        const dancer = index + 1;
        const box = point ? boxForPoint(reference.boxes, point) : null;
        const layout = box ? cropLayout(box, reference.imageSize, cropHeight) : null;
        const mark = marks?.[index];
        const problem = Boolean(problems?.[index]);
        const active = dancer === activeDancer;
        const state = !marks || mark === undefined ? "" : mark === null ? " ×" : problem ? " !" : " ✓";
        return (
          <PressableScale key={dancer} accessibilityRole="button"
            accessibilityLabel={tx("{0} 号第一次的样子{1}，点一下现在标 {2} 号", dancer, point ? "" : tx("（第一次没看见）"), dancer)}
            accessibilityState={marks ? { selected: active } : undefined}
            accessibilityValue={marks ? { text: mark === undefined ? tx("还没点") : mark === null ? tx("已标看不见") : tx("已点") } : undefined}
            onPress={() => onSelect?.(dancer)}
            style={[styles.crop, marks && styles.cropPick, marks && mark !== undefined && styles.cropDone, problem && styles.cropProblem,
              active && (marks ? styles.cropPicking : styles.cropActive)]}>
            <View style={[styles.cropImage, { width: layout?.cropWidth ?? 48, height: cropHeight }]}>
              {layout && reference.imageUri ? (
                <Image source={{ uri: reference.imageUri }} resizeMode="stretch"
                  style={{ position: "absolute", width: layout.imageWidth, height: layout.imageHeight, left: layout.left, top: layout.top }} />
              ) : (
                <Text style={styles.cropMissing}>{point ? "?" : "×"}</Text>
              )}
            </View>
            <Text style={styles.cropNumber}>{dancer}{state}</Text>
            {names.size > 0 ? <Text numberOfLines={1} style={[styles.cropName, { maxWidth: Math.max(48, layout?.cropWidth ?? 48) }]}>{shortDancerName(dancer, names) ?? ""}</Text> : null}
          </PressableScale>
        );
      })}
    </View>
  );
}

/** 点名页里和画面放在一起的对照小图的高度：比单独看时矮，画面和小图能在一屏里。 */
const PICK_CROP_HEIGHT = 80;

/** 点名页上画面以外要占的高度：顶栏、步骤条、标题和说明、选编号那一排、画面下面的状态和出错说明、底部按钮栏。 */
const NAMING_CHROME_HEIGHT = 506;
/**
 * 宽而矮的窗口（横屏 iPad）上点名画面最高多高。按宽度排满时画面有 520 点高，前排的人下半身压在底栏下面，
 * 「点在了同一个人身上」的说明更在屏幕外（盲审第四轮 4.6）。限高以后人、状态和说明在一屏里。
 * 手机不限：画面本来就矮，再缩人就点不准了。
 */
function namingFrameMaxHeight(windowWidth: number, windowHeight: number): number | undefined {
  if (windowWidth < 700) return undefined;
  return Math.max(280, windowHeight - NAMING_CHROME_HEIGHT);
}

/**
 * 一个点名时刻的画面：底图是被检测的那一帧，叠检测框（提示）和已点的编号。
 *
 * 可以点的画面（给了 onPoint）能放大：一打开就自动对准所有人框（舞者离镜头远时人框只有指甲盖大，点不准）；
 * 双指缩放，放大后单指拖动，下面一排按钮做同样的事（网页上没有双指）。单击照常是点人，
 * 点到的位置换回整幅画面上的归一化坐标，所以放大不影响记下来的点。
 * 全景下单指上下拖仍然是滚动页面；放大后或双指时由画面接手，并通过 onGestureActive 让外层停止滚动。
 */
export function AnchorFrame({ imageUri, imageSize, boxes, points, onPoint, onMiss, accessibilityLabel, onGestureActive, mirror, maxHeight }: AnchorFrameProps) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  // 用户自己调过的视图，只对这一组人框（这一个时刻）有效；换了时刻回到自动对准。
  const [chosen, setChosen] = useState<{ boxes: NativePoseBBox[]; view: FrameView } | null>(null);
  const fitted = useMemo(() => (onPoint ? fitBoxes(boxes) : FULL_FRAME), [boxes, onPoint]);
  const view = chosen && chosen.boxes === boxes ? chosen.view : fitted;
  const aspectRatio = imageSize.width > 0 && imageSize.height > 0 ? imageSize.width / imageSize.height : 16 / 9;
  const live = useRef({ view, layout, boxes, onPoint, onMiss, onGestureActive });
  live.current = { view, layout, boxes, onPoint, onMiss, onGestureActive };
  const gesture = useRef<{
    origin: FramePoint; startPage: FramePoint; startLocation: FramePoint; startView: FrameView;
    moved: boolean; pinch: { view: FrameView; distance: number; focus: FramePoint } | null;
  } | null>(null);
  const active = useRef(false);

  const responder = useMemo(() => {
    const show = (next: FrameView) => {
      live.current = { ...live.current, view: next };
      setChosen({ boxes: live.current.boxes, view: next });
    };
    const setActive = (value: boolean) => {
      if (active.current === value) return;
      active.current = value;
      live.current.onGestureActive?.(value);
    };
    const end = () => {
      gesture.current = null;
      setActive(false);
    };
    /** 两指的间距和中点（中点按画框归一化）；不足两指或量不出来返回 null。 */
    const twoFingers = (event: GestureResponderEvent, origin: FramePoint) => {
      const touches = event.nativeEvent.touches;
      const { width, height } = live.current.layout;
      if (!touches || touches.length < 2 || !(width > 0) || !(height > 0)) return null;
      const [a, b] = touches;
      const distance = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
      if (!Number.isFinite(distance) || distance <= 0) return null;
      return { distance, focus: {
        x: ((a.pageX + b.pageX) / 2 - origin.x) / width,
        y: ((a.pageY + b.pageY) / 2 - origin.y) / height,
      } };
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event: GestureResponderEvent) => {
        const { pageX, pageY, locationX, locationY } = event.nativeEvent;
        gesture.current = {
          origin: { x: pageX - locationX, y: pageY - locationY },
          startPage: { x: pageX, y: pageY }, startLocation: { x: locationX, y: locationY },
          startView: live.current.view, moved: false, pinch: null,
        };
        if (live.current.view.zoom > 1) setActive(true);
      },
      onPanResponderMove: (event: GestureResponderEvent) => {
        const current = gesture.current;
        const { width, height } = live.current.layout;
        if (!current || !(width > 0) || !(height > 0)) return;
        const fingers = twoFingers(event, current.origin);
        if (fingers) {
          current.moved = true;
          setActive(true);
          if (!current.pinch) current.pinch = { view: live.current.view, ...fingers };
          else show(pinchView(current.pinch, fingers));
          return;
        }
        const { pageX, pageY } = event.nativeEvent;
        if (current.pinch) {
          // 抬起了一根手指：缩放结束，剩下的那根手指从现在的位置接着拖。
          current.pinch = null;
          current.startPage = { x: pageX, y: pageY };
          current.startView = live.current.view;
          return;
        }
        const dx = pageX - current.startPage.x;
        const dy = pageY - current.startPage.y;
        if (!current.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
        current.moved = true;
        if (current.startView.zoom > 1) show(panBy(current.startView, dx / width, dy / height));
      },
      onPanResponderRelease: () => {
        const current = gesture.current;
        const { width, height } = live.current.layout;
        if (current && !current.moved && width > 0 && height > 0) {
          const { view: shown, boxes: people } = live.current;
          const point = framePointToImage(shown,
            { x: current.startLocation.x / width, y: current.startLocation.y / height });
          // 点偏一点算点中最近的人；离谁都远就不算，不落编号也不跳号。
          const hit = point ? snapTapToBox(point, people, { x: width * shown.zoom, y: height * shown.zoom }) : null;
          if (hit) live.current.onPoint?.(hit);
          else if (point) live.current.onMiss?.();
        }
        end();
      },
      onPanResponderTerminate: end,
      // 全景下的单指拖动让给外层滚动；放大后或双指缩放时不让。
      onPanResponderTerminationRequest: () => !active.current,
    });
  }, []);

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // 转屏、分屏改了画框大小：进行中的拖动 / 缩放按旧尺寸算的，直接作废，外层滚动恢复（设计稿 R-15、审查 C-10）。
    if ((width !== layout.width || height !== layout.height) && gesture.current) {
      gesture.current = null;
      if (active.current) { active.current = false; onGestureActive?.(false); }
    }
    setLayout({ width, height });
  };
  const zoomed = view.zoom > 1.001;
  const markers = points.map((point) => {
    if (!point) return null;
    const anchor = markerAnchor(boxes, point);
    return { above: anchor.above, place: markerPlacement(anchor, view, boxForPoint(boxes, point) ?? undefined) };
  });
  /** 点过的编号里有几个人整个在画面外：说一声，不然像是编号丢了。 */
  const outOfView = markers.filter((marker) => marker !== null && marker.place === null).length;
  return (
    <View style={styles.frameBlock}>
      <View
        style={[styles.frame, { aspectRatio }, maxHeight ? { maxWidth: Math.round(maxHeight * aspectRatio) } : null]}
        onLayout={handleLayout}
        {...(onPoint ? { ...responder.panHandlers, accessible: true, accessibilityLabel } : {})}
      >
        {/* 整块内容不接触摸：触摸都落在画框上，locationX / locationY 就是相对画框的位置。 */}
        <View
          pointerEvents="none"
          style={[styles.frameContent, {
            left: `${(0.5 - view.cx * view.zoom) * 100}%`, top: `${(0.5 - view.cy * view.zoom) * 100}%`,
            width: `${view.zoom * 100}%`, height: `${view.zoom * 100}%`,
          }]}
        >
          {imageUri ? (
            <Image source={{ uri: imageUri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
          ) : null}
          {mirror ? <MirrorShade mirror={mirror} /> : null}
          {boxes.map((box, index) => (
            <View
              key={`box-${index}`}
              style={[styles.box, (box as { inMirror?: boolean }).inMirror && styles.boxMirror, {
                left: `${box.x1 * 100}%`, top: `${box.y1 * 100}%`,
                width: `${Math.max(0, box.x2 - box.x1) * 100}%`, height: `${Math.max(0, box.y2 - box.y1) * 100}%`,
              }]}
            />
          ))}
          {markers.map((marker, index) => {
            if (!marker?.place) return null;
            const { above, place } = marker;
            return (
              <View
                key={`point-${index}`}
                pointerEvents="none"
                style={[styles.marker, above && (place.inside ? styles.markerInside : styles.markerAbove),
                  { left: `${place.x * 100}%`, top: `${place.y * 100}%` }]}
              >
                <Text numberOfLines={1} style={styles.markerText}>{index + 1}</Text>
              </View>
            );
          })}
        </View>
      </View>
      {onPoint ? (
        <View style={styles.zoomRow}>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("缩小画面")} disabled={!zoomed}
            onPress={() => setChosen({ boxes, view: zoomAbout(view, view.zoom / ZOOM_STEP) })}
            style={[styles.zoomButton, !zoomed && styles.disabled]}>
            <Text style={styles.zoomButtonText}>－</Text>
          </PressableScale>
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("放大画面")} disabled={view.zoom >= MAX_FRAME_ZOOM}
            onPress={() => setChosen({ boxes, view: zoomAbout(view, view.zoom * ZOOM_STEP) })}
            style={[styles.zoomButton, view.zoom >= MAX_FRAME_ZOOM && styles.disabled]}>
            <Text style={styles.zoomButtonText}>＋</Text>
          </PressableScale>
          {zoomed ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("看全景")} onPress={() => setChosen({ boxes, view: FULL_FRAME })}
              style={styles.zoomButton}>
              <Text style={styles.secondaryButtonText}>{tx("看全景")}</Text>
            </PressableScale>
          ) : fitted.zoom > 1 ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("对准舞者")} onPress={() => setChosen(null)}
              style={styles.zoomButton}>
              <Text style={styles.secondaryButtonText}>{tx("对准舞者")}</Text>
            </PressableScale>
          ) : null}
          <Text style={styles.zoomHint}>
            {zoomed && outOfView > 0 ? tx("已放大 {0} 倍 · {1} 个编号在画面外，单指拖动看", view.zoom.toFixed(1), outOfView)
              : zoomed ? tx("已放大 {0} 倍 · 双指缩放，单指拖动画面", view.zoom.toFixed(1)) : tx("双指可放大画面")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export interface AnchorNamingPanelProps {
  naming: {
    expectedPeople: number;
    anchorIndex: number;
    anchorCount: number;
    time: number;
    imageUri: string | null;
    imageSize: { width: number; height: number };
    boxes: NormalizedBox[];
    /** 按编号存放：点 = 已点，null = 看不见，undefined = 还没标。 */
    points: Array<NativePosePoint | null | undefined>;
    /** 现在要标的编号；缺省为第一个还没标的。 */
    activeDancer?: number;
    /** 第一次点名时应用已按从左到右编好了号。 */
    autoNumbered?: boolean;
    /** 每个编号的点有没有问题（没问题为 null）。 */
    problems?: Array<string | null>;
    hints: string[];
    canChangeAnchor?: boolean;
    /** 用户主动选了某个编号要重点；全部标完时只有这时才高亮编号。 */
    explicit?: boolean;
    /** 这次点名有可以撤销的一步。 */
    canUndo?: boolean;
    reference: { imageUri: string | null; imageSize: { width: number; height: number };
      boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> } | null;
    /** 为什么挑这一刻（第 2 次起）。 */
    reason?: AnchorReason;
    /** 用已有点名推断时，大约多少比例的画面能确定每个人是谁。 */
    coverage?: number | null;
    /** 这一页点完后可以「就用这几次开始推断」。 */
    canFinishEarly?: boolean;
    /** 复核页「此处补点名」。 */
    repair?: boolean;
    /** 回到了第一次点名，后面还有点过的几次。 */
    leadsLater?: boolean;
  };
  /** 镜子线（新视频适配设计稿第四、七节）；不给时不出「标镜子」入口。 */
  mirror?: {
    line: MirrorExclusion | null;
    suggestion: "left" | "right" | null;
    /** 去掉镜子后画面里常见几个人。 */
    typicalCount: number | null;
    onSet: (mirror: MirrorExclusion | null) => Promise<{ removedMarks: number } | null>;
  };
  /** 选择现在要标几号。 */
  onSelectDancer?: (dancer: number) => void;
  onPoint: (point: NativePosePoint) => void;
  onUndo: () => void;
  onSkip: () => void;
  onChangeAnchor?: () => void;
  /** 清空自动编好的号，自己点。 */
  onClear?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** 回上一个时刻去看、去改（第 2 次起才有）。 */
  onPrevious?: () => void;
  /** 正在缩放或拖动点名画面：外层的滚动视图这时要停住。 */
  onFrameGestureActive?: (active: boolean) => void;
  /** 「下一个时刻」和「取消」由外层固定在屏幕底部（AnchorNamingScroll），面板里不再重复画。 */
  actionsPinned?: boolean;
  /** 点名页"改人数"：当前人数；不传 onChangePeople 时不显示按钮。 */
  expectedPeople?: number | null;
  onChangePeople?: () => void;
  /** 第 3 次起这一页点完后，就用已点的几次开始推断。 */
  onFinishEarly?: () => void;
  /** 作品里现在几号叫什么（自己起的名字）。补点名时编号不变，名字跟着编号写；重新点一遍时编号是新的，只在第一次写一行供对照。 */
  names?: DancerNames;
  /** 这个作品开着镜像看（检查页、跟视频看都翻过来了）。点名的画面不翻，要说一声，免得左右认反。 */
  viewMirrored?: boolean;
  /** 开始、结束划镜子线：外层把底部固定的「取消点名 / 下一个时刻」收起来、放回去。 */
  onDrawingMirror?: (drawing: boolean) => void;
}

/**
 * 点名页"为什么是这一刻"（设计稿 R-5）。交叉的两人编号来自中间推断，可能已串号，所以写"约"。
 * 「这一刻刚分开 / 大家分开了」只在这一刻的框真的两两不相叠时才说（盲测第 2 轮 4.7：挑时刻只保证可点，
 * 一前一后叠着的两个人也会被挑中，页面却写着大家分开了）；frame 是这一页正画着的框和人数。
 * 句首的时间段是出问题的那一段，画面停在它之后（anchorChoice 挑的时刻不早于 to）。原来接着写「请在这一刻确认」，
 * 读起来像是说 0:33–0:35 这一刻，画面时刻却是 0:40（盲测第 4 轮）：分成两句，写明是这之后的画面。
 */
export function describeAnchorReason(
  reason: AnchorReason | undefined,
  frame: { boxes: ReadonlyArray<NativePoseBBox & { inMirror?: boolean }>; expectedPeople: number },
): string | null {
  if (!reason || reason.kind === "first") return null;
  const from = formatTime(reason.from);
  const to = formatTime(reason.to);
  const apart = everyoneApart(frame.boxes.filter((box) => !box.inMirror), frame.expectedPeople);
  if (reason.kind === "after-crossing") {
    const pair = [...new Set(reason.dancers)].sort((a, b) => a - b);
    if (!apart) {
      return pair.length === 2
        ? tx("{0}–{1} 刚有交叉（约 {2}、{3} 号）。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。", from, to, pair[0], pair[1])
        : tx("{0}–{1} 有舞者交叉走位。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。", from, to);
    }
    return pair.length === 2
      ? tx("{0}–{1} 刚有交叉（约 {2}、{3} 号），这一刻刚分开，请确认谁是谁。", from, to, pair[0], pair[1])
      : tx("{0}–{1} 有舞者交叉走位，这一刻刚分开，请确认谁是谁。", from, to);
  }
  if (reason.kind === "after-missing") return tx("{0}–{1} 有人没认清，这一刻大家都看得到，点一下接上编号。", from, to);
  if (reason.kind === "after-crowding") {
    // 同号矛盾来的候选：不一定是挤在一起，写"编号前后对不上"；知道是谁就写出来（修串号第 4 步）。
    if (!apart) {
      if (reason.conflict) return tx("{0}–{1} 编号前后对不上。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。", from, to);
      if (reason.dancers && reason.dancers.length > 0) return tx("{0}–{1} 约 {2} 号挤在一起。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。", from, to, txList(reason.dancers));
      return tx("{0}–{1} 有人挤在一起或被挡住。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。", from, to);
    }
    if (reason.conflict) return tx("{0}–{1} 编号前后对不上，这一刻大家分开了，请确认谁是谁。", from, to);
    if (reason.dancers && reason.dancers.length > 0) return tx("{0}–{1} 约 {2} 号挤在一起，这一刻大家分开了，请确认谁是谁。", from, to, txList(reason.dancers));
    return tx("{0}–{1} 有人挤在一起或被挡住，这一刻大家分开了，请确认谁是谁。", from, to);
  }
  return tx("{0}–{1} 隔得比较久还没点过名，点一下这一刻能减少后面认串。", from, to);
}

/** 这次点名能不能往下走、往下走的按钮叫什么。面板里的按钮和固定在底部的按钮用同一个判断。 */
function namingActionState(naming: AnchorNamingPanelProps["naming"]) {
  const complete = naming.points.slice(0, naming.expectedPeople).length === naming.expectedPeople &&
    Array.from({ length: naming.expectedPeople }, (_, index) => naming.points[index]).every((point) => point !== undefined);
  const problems = (naming.problems ?? []).filter((problem) => problem !== null).length;
  const last = naming.anchorIndex + 1 === naming.anchorCount;
  const missing = Array.from({ length: naming.expectedPeople }, (_, index) => naming.points[index]).filter((point) => point === undefined).length;
  // 还不能往下走时，按钮上直接写差什么（以前只是灰着，原因在屏幕下方的小字里）。先说要重点的，再说还差几人。
  const blocked = problems > 0 ? tx("有 {0} 处要重点", problems) : missing > 0 ? tx("还差 {0} 人没点", missing) : null;
  return { canConfirm: complete && problems === 0, last, blocked };
}

function NamingActions({ naming, onConfirm, onCancel, onPrevious, pinned }: Pick<AnchorNamingPanelProps, "naming" | "onConfirm" | "onCancel" | "onPrevious"> & { pinned: boolean }) {
  const { canConfirm, last, blocked } = namingActionState(naming);
  const confirm = (
    <Pressable accessibilityRole="button" accessibilityLabel={last ? tx("开始推断编号") : tx("下一个时刻")}
      accessibilityHint={canConfirm ? undefined : blocked ?? undefined} accessibilityState={{ disabled: !canConfirm }}
      disabled={!canConfirm} onPress={onConfirm}
      style={({ pressed }) => [styles.primaryButton, pinned && styles.pinnedPrimary, !canConfirm && styles.primaryButtonOff, pressed && canConfirm && styles.primaryButtonPressed]}>
      <Text numberOfLines={2} style={[styles.primaryButtonText, !canConfirm && styles.primaryButtonTextOff]}>
        {!canConfirm && blocked ? blocked : last ? tx("开始推断编号") : tx("下一个时刻")}
      </Text>
    </Pressable>
  );
  const cancel = (
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("取消点名")} onPress={onCancel}
      style={[styles.secondaryButton, pinned && styles.pinnedCancel]}>
      <Text style={styles.secondaryButtonText}>{tx("取消")}</Text>
    </PressableScale>
  );
  // 点了下一步才想起刚才点错了：以前只能取消整个点名（盲审第十轮 1.10）。这一页点到一半也能回，点过的都留着。
  const previous = onPrevious && naming.anchorIndex > 0 ? (
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("上一个时刻")} onPress={onPrevious}
      style={[styles.secondaryButton, pinned && styles.pinnedPrevious]}>
      <Text style={styles.secondaryButtonText}>{tx("上一个时刻")}</Text>
    </PressableScale>
  ) : null;
  // 固定在底部时排成一行（取消在左、主按钮在右），少占一行高度；在面板里时照旧上下排。
  return pinned ? <View style={styles.pinnedBar}><View style={styles.pinnedActions}>{cancel}{previous}{confirm}</View></View> : <>{confirm}{previous}{cancel}</>;
}

/** 先收起来、但还占着地方的一块：看不见、点不到、读屏也不念。 */
function setAside(on: boolean) {
  return on ? { pointerEvents: "none" as const, "aria-hidden": true, accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants" as const } : {};
}

export default function AnchorNamingPanel({ naming, onSelectDancer, onPoint, onUndo, onSkip, onChangeAnchor, onClear, onConfirm, onCancel, onPrevious, onFrameGestureActive, actionsPinned, expectedPeople, onChangePeople, onFinishEarly, mirror, names = NO_DANCER_NAMES, viewMirrored, onDrawingMirror }: AnchorNamingPanelProps) {
  const [editingMirror, setEditing] = useState(false);
  const setEditingMirror = (editing: boolean) => { setEditing(editing); onDrawingMirror?.(editing); };
  const [mirrorNote, setMirrorNote] = useState<string | null>(null);
  // 点到镜子侧的灰框：点不到，说一声（不然像是点了没反应）。
  const placePoint = (point: NativePosePoint) => {
    if (mirror?.line && onlyMirrorHit(point, naming.boxes)) { setMirrorNote(tx("这个人在镜子线里，点不到；线划歪了点「改镜子线」调整。")); return; }
    setMirrorNote(null);
    onPoint(point);
  };
  // 这句话留到下一次点中为止（不计时消失）。
  const missed = () => setMirrorNote(tx("没点到人：点蓝框里的人。"));
  const setMirror = async (next: MirrorExclusion | null) => {
    setEditingMirror(false);
    const result = mirror ? await mirror.onSet(next) : null;
    setMirrorNote(result && result.removedMarks > 0 ? tx("已去掉镜子里的编号。") : null);
  };
  const numbers = Array.from({ length: naming.expectedPeople }, (_, index) => index + 1);
  const done = numbers.filter((id) => naming.points[id - 1] !== undefined).length;
  const complete = done === naming.expectedPeople;
  const firstUnmarked = numbers.find((id) => naming.points[id - 1] === undefined) ?? naming.expectedPeople;
  const nextNumber = naming.activeDancer ?? firstUnmarked;
  const last = naming.anchorIndex + 1 === naming.anchorCount;
  const problemCount = (naming.problems ?? []).filter((problem) => problem !== null).length;
  const hasProblem = problemCount > 0;
  // 全部标完、用户也没主动选编号时，不高亮任何编号，"看不见"也不能点（免得把已点好的人误标成看不见）。
  const picking = !complete || naming.explicit === true;
  const canUndo = naming.canUndo ?? done > 0;
  const people = expectedPeople ?? naming.expectedPeople;
  const called = naming.repair ? names : NO_DANCER_NAMES;
  /** 重新识别时编号从头编：把原来几号是谁列出来，想让同一个人还是同一个号就照着点（盲审第十轮 4.12）。 */
  const formerNames = !naming.repair && naming.anchorIndex === 0
    ? txList([...names].sort(([a], [b]) => a - b).map(([id, name]) => `${id} ${name}`)) : "";
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const frameMaxHeight = namingFrameMaxHeight(windowWidth, windowHeight);
  const frameWidth = frameMaxHeight === undefined ? undefined
    : Math.round(frameMaxHeight * (naming.imageSize.width > 0 && naming.imageSize.height > 0 ? naming.imageSize.width / naming.imageSize.height : 16 / 9));
  // 划镜子线时只留和这条线有关的话和按钮：以前底部还有「取消点名」「撤销上一人」「看不见」，一屏两个「取消」
  //（盲审第九轮 4.30）。收起来的几块照旧占着地方，画面在手指下面不动，页面也不会因为变短自己滚一下。
  const drawing = editingMirror && Boolean(mirror);
  const aside = setAside(drawing);
  return (
    <View style={styles.container}>
      <View {...aside} style={[styles.container, drawing && styles.setAside]}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, styles.titleText]}>{naming.repair
          ? tx("补点这一刻的舞者（{0}）", formatTime(naming.time))
          : tx("点出每位舞者（第 {0}/{1} 次）", naming.anchorIndex + 1, naming.anchorCount)}</Text>
        {onChangePeople ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={tx("改人数（{0} 人）", people)} onPress={onChangePeople}
            hitSlop={6} style={styles.changePeople}>
            <Text numberOfLines={1} style={styles.changePeopleText}>{tx("改人数（{0} 人）", people)}</Text>
          </PressableScale>
        ) : null}
      </View>
      {naming.anchorIndex === 0 && naming.anchorCount > 1 && !naming.repair ? (
        <Text style={styles.text}>{tx("大约要点 {0} 个时刻，App 会挑容易认错的地方请你确认。", naming.anchorCount)}</Text>
      ) : null}
      {describeAnchorReason(naming.reason, naming) ? (
        <Text style={styles.reason}>{describeAnchorReason(naming.reason, naming)}</Text>
      ) : null}
      <Text style={styles.text}>
        {naming.anchorIndex === 0 && naming.autoNumbered
          ? tx("已按从左到右编好号。编号只是角色代号，不用和真人对应，直接点「下一个时刻」就行；想换某人的编号，先选编号，再点这个人。")
          : naming.anchorIndex === 0
          ? tx("已挑好画面清楚的时刻。先选编号，再点这个人的身体中间；可以从任意编号开始，点错了选回那个编号重点。")
          : naming.reference
          ? tx("照着第一次的样子认人：点小图选编号，再点画面里的这个人。顺序随意。")
          : tx("先选编号，再点这个人；顺序随意。")}
      </Text>
      {naming.leadsLater ? <Text style={styles.text}>{tx("在这里换了谁的编号，后面点过的几次跟着换。")}</Text> : null}
      {formerNames ? <Text testID="naming-former-names" style={styles.formerNames}>{tx("原来的编号：{0}", formerNames)}</Text> : null}
      {/* 第二次起：选编号的那排按钮直接带上第一次的人像，紧贴在画面上面，认人不用上下翻。
          以前人像排在画面、缩放、镜子、状态之后，小屏上在屏幕外面（2026-12-23 走查）。 */}
      {naming.reference ? (
        <DancerCrops reference={naming.reference} activeDancer={picking ? nextNumber : undefined} onSelect={onSelectDancer}
          marks={numbers.map((id) => naming.points[id - 1])} problems={naming.problems} names={called} cropHeight={PICK_CROP_HEIGHT} />
      ) : (
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {numbers.map((id) => {
          const mark = naming.points[id - 1];
          const active = picking && id === nextNumber;
          return (
            <PressableScale key={id} accessibilityRole="button"
              accessibilityLabel={tx("标 {0} 号{1}", id, mark === undefined ? "" : mark === null ? tx("（已标看不见）") : tx("（已点）"))}
              accessibilityState={{ selected: active }} onPress={() => onSelectDancer?.(id)}
              style={[styles.chip, mark !== undefined && styles.chipDone, naming.problems?.[id - 1] ? styles.chipProblem : null, active && styles.chipActive]}>
              <Text style={styles.chipText}>{numberAndName(id, called)}{mark === null ? " ×" : mark ? (naming.problems?.[id - 1] ? " !" : " ✓") : ""}</Text>
            </PressableScale>
          );
        })}
      </View>
      )}
      {naming.hints.map((hint) => (
        <Text key={hint} style={styles.hint}>{tx("提示：")}{hint}</Text>
      ))}
      {/* 点名的画面一律不翻：点到哪就记哪。检查页已经翻过来了，从那边过来补点名时左右是反的（盲审第九轮 3.7）。 */}
      {viewMirrored ? <Text testID="naming-not-mirrored" style={styles.text}>{tx("这张画面没有镜像，左右和原视频一样。")}</Text> : null}
      </View>
      {/* 画面和它下面的状态、出错说明、撤销。宽而矮的窗口（横屏 iPad）上画面限了高，右边空出来的地方放这几样，
          「点在了同一个人身上」就在画面旁边，不在屏幕外（盲审第四轮 4.6）。放不下时自己折到画面下面。 */}
      <View style={[styles.pictureArea, frameWidth !== undefined && styles.pictureAreaWide]}>
        <View style={frameWidth !== undefined ? { width: frameWidth, maxWidth: "100%" } : undefined}>
          {drawing && mirror ? (
            <MirrorLineEditor
              imageUri={naming.imageUri}
              imageSize={naming.imageSize}
              boxes={naming.boxes}
              current={mirror.line}
              onUse={(line) => { void setMirror(line); }}
              onCancel={() => setEditingMirror(false)}
              onClear={mirror.line ? () => { void setMirror(null); } : undefined}
              onGestureActive={onFrameGestureActive}
              maxHeight={frameMaxHeight}
            />
          ) : (
            <AnchorFrame
              imageUri={naming.imageUri}
              imageSize={naming.imageSize}
              boxes={naming.boxes}
              points={naming.points}
              onPoint={placePoint}
              onMiss={missed}
              onGestureActive={onFrameGestureActive}
              mirror={mirror?.line ?? null}
              maxHeight={frameMaxHeight}
              accessibilityLabel={tx("在 {0} 的画面上点 {1} 号舞者", formatTime(naming.time), nextNumber)}
            />
          )}
        </View>
        <View testID="naming-under-picture" {...aside} style={[styles.underPicture, frameWidth !== undefined && styles.besidePicture, drawing && styles.setAside]}>
          <Text accessibilityLiveRegion="polite" style={styles.status}>
            {/* 有要重点的编号时不说「都点好了」：以前这句下面紧跟着两行「点在了同一个人身上」，按钮又是灰的（盲审第四轮 1.2）。 */}
            {tx("已标")} {done}/{naming.expectedPeople} · {complete
              ? (picking ? tx("现在重点 {0}", callDancers([nextNumber], called))
                : hasProblem ? tx("有 {0} 处要重点：先点上面带「!」的编号，再在画面上点对的人", problemCount)
                : last ? tx("都点好了，可以开始推断编号") : tx("都点好了，点“下一个时刻”继续"))
              : tx("现在点 {0}", callDancers([nextNumber], called))} {tx("· 画面时刻")} {formatTime(naming.time)}
            {typeof naming.coverage === "number" ? tx(" · 目前约 {0}% 的画面能确定每个人是谁", Math.round(naming.coverage * 100)) : ""}
          </Text>
          {onFinishEarly && naming.canFinishEarly && complete && !hasProblem && !last ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("点好了，就用这 {0} 次开始推断", naming.anchorIndex + 1)}
              onPress={onFinishEarly} hitSlop={6} style={styles.finishEarly}>
              <Text style={styles.finishEarlyText}>{tx("点好了，就用这 {0} 次开始推断", naming.anchorIndex + 1)}</Text>
            </PressableScale>
          ) : null}
          {(naming.problems ?? []).map((problem, index) => problem ? (
            <Text key={index} accessibilityRole="alert" style={styles.problem}>{tx("{0} 号：{1}。选 {0} 号重新点。", index + 1, problem)}</Text>
          ) : null)}
          <View style={styles.row}>
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("撤销上一位舞者")}
              accessibilityState={{ disabled: !canUndo }} disabled={!canUndo} onPress={onUndo}
              style={[styles.secondaryButton, styles.halfButton, !canUndo && styles.disabled]}>
              <Text style={styles.secondaryButtonText}>{tx("撤销上一人")}</Text>
            </PressableScale>
            <PressableScale accessibilityRole="button" accessibilityLabel={picking ? tx("{0} 号这个时刻看不见", nextNumber) : tx("先选编号再标看不见")}
              accessibilityState={{ disabled: !picking }} disabled={!picking} onPress={onSkip}
              style={[styles.secondaryButton, styles.halfButton, !picking && styles.disabled]}>
              <Text style={styles.secondaryButtonText}>{picking ? `${nextNumber} ${tx("号看不见")}` : tx("先选编号再标看不见")}</Text>
            </PressableScale>
          </View>
          {mirror ? (
            <View style={styles.mirrorRow}>
              <PressableScale accessibilityRole="button" accessibilityLabel={mirror.line ? tx("改镜子线") : tx("标镜子")}
                onPress={() => { setMirrorNote(null); setEditingMirror(true); }} style={styles.secondaryButton}>
                <Text style={styles.secondaryButtonText}>{mirror.line ? tx("改镜子线") : tx("标镜子")}</Text>
              </PressableScale>
              {!mirror.line && mirror.suggestion ? (
                <Text style={styles.mirrorHint}>{mirror.suggestion === "left"
                  ? tx("画面左边像有镜子倒影，点「标镜子」划掉。")
                  : tx("画面右边像有镜子倒影，点「标镜子」划掉。")}</Text>
              ) : null}
            </View>
          ) : null}
          {mirrorNote ? <Text accessibilityRole="alert" style={styles.mirrorHint}>{mirrorNote}</Text> : null}
          {mirror?.line && typeof mirror.typicalCount === "number" && mirror.typicalCount < naming.expectedPeople && onChangePeople ? (
            <Text style={styles.mirrorHint}>{tx("去掉镜子后画面里常见约 {0} 人，点右上角「改人数」可调小。", mirror.typicalCount)}</Text>
          ) : null}
        </View>
      </View>
      {(naming.autoNumbered && onClear) || onChangeAnchor ? <View {...aside} style={[styles.container, drawing && styles.setAside]}>
      {naming.autoNumbered && onClear ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("清空编号，自己点")} onPress={onClear} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>{tx("清空编号，自己点")}</Text>
        </PressableScale>
      ) : null}
      {onChangeAnchor ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("换一个时刻")}
          disabled={!naming.canChangeAnchor} onPress={onChangeAnchor}
          style={[styles.secondaryButton, !naming.canChangeAnchor && styles.disabled]}>
          <Text style={styles.secondaryButtonText}>{tx("有人被挡住或不在画面里？换一个时刻")}</Text>
        </PressableScale>
      ) : null}
      </View> : null}
      {actionsPinned || drawing ? null : <NamingActions naming={naming} onConfirm={onConfirm} onCancel={onCancel} onPrevious={onPrevious} pinned={false} />}
    </View>
  );
}

/**
 * 点名页：点名面板放在可滚动的页面里。点名画面在缩放 / 拖动时停住整页滚动，免得两边抢同一根手指。
 * 「下一个时刻 / 开始识别」和「取消」固定在底部不跟着滚：第二、三次点名多了一排对照小图，
 * 以前手机上主按钮在一屏之外，点完人要往下滚才找得到（2026-11-25 走查，用户同意固定）。
 * 页边距和最大宽度也在这里定：第一次点名和「此处补点名」是同一页，以前由外面各给各的，补点名那边漏了，
 * 内容全贴着屏幕边（盲审第九轮 4.48）。
 */
export function AnchorNamingScroll({ style, ...panel }: Omit<AnchorNamingPanelProps, "onFrameGestureActive" | "onDrawingMirror" | "actionsPinned"> & {
  style?: StyleProp<ViewStyle>;
}) {
  const [frameGesture, setFrameGesture] = useState(false);
  const [drawingMirror, setDrawingMirror] = useState(false);
  const drawing = drawingMirror && Boolean(panel.mirror);
  return (
    <View style={style}>
      <ScrollView style={styles.pinnedScroll} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
        scrollEnabled={!frameGesture}>
        <AnchorNamingPanel {...panel} onFrameGestureActive={setFrameGesture} onDrawingMirror={setDrawingMirror} actionsPinned />
      </ScrollView>
      <View {...setAside(drawing)} style={drawing && styles.setAside}>
        <NamingActions naming={panel.naming} onConfirm={panel.onConfirm} onCancel={panel.onCancel} onPrevious={panel.onPrevious} pinned />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: STUDIO_SPACE.sm },
  setAside: { opacity: 0 },
  // 和视频准备页（VideoStep 的 content）一样的边距和最大宽度。
  page: { width: "100%", maxWidth: 960, alignSelf: "center", gap: STUDIO_SPACE.md, padding: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.xl },
  pictureArea: { gap: STUDIO_SPACE.sm },
  pictureAreaWide: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: STUDIO_SPACE.md },
  underPicture: { gap: STUDIO_SPACE.sm },
  besidePicture: { flexGrow: 1, flexBasis: 280, minWidth: 280 },
  mirrorRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  mirrorHint: { flexShrink: 1, color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  boxMirror: { borderStyle: "dashed", borderColor: "rgba(160,160,160,0.9)" },
  pinnedScroll: { flex: 1 },
  pinnedBar: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.background },
  // 和上面的内容左右对齐。
  pinnedActions: {
    width: "100%", maxWidth: 960, alignSelf: "center",
    flexDirection: "row", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.md, paddingTop: STUDIO_SPACE.xs, paddingBottom: STUDIO_SPACE.xs,
  },
  // flexGrow 要写出来：secondaryButton 里的 flexGrow: 1 会压过 flex，只写 flex 的话这两个一样宽，
  // 「上一个时刻」最后一个字掉到第二行（盲审第十轮 3.8）。英文的「Previous moment」本来就是两行，「Work out numbers」还是一行。
  pinnedCancel: { flex: 1, flexGrow: 0.85 },
  pinnedPrevious: { flex: 1, flexGrow: 1.15 },
  pinnedPrimary: { flex: 2.3 },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  titleRow: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  titleText: { flex: 1 },
  changePeople: { minHeight: 32, justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm, borderRadius: 16, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  changePeopleText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "700" },
  text: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 18 },
  formerNames: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.caption, lineHeight: 18 },
  hint: { color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
  reason: { color: STUDIO_COLORS.text, fontSize: 13, lineHeight: 18, fontWeight: "700" },
  finishEarly: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  finishEarlyText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  problem: { color: STUDIO_COLORS.warning, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  chipProblem: { borderColor: STUDIO_COLORS.warning },
  status: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "700" },
  frameBlock: { gap: STUDIO_SPACE.xs },
  frameContent: { position: "absolute" },
  zoomRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  zoomButton: {
    minWidth: 48,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  zoomButtonText: { color: STUDIO_COLORS.text, fontSize: 18, fontWeight: "800" },
  zoomHint: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "700" },
  frame: {
    width: "100%",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.raised,
  },
  box: {
    position: "absolute",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: 2,
    opacity: 0.7,
  },
  marker: {
    position: "absolute",
    minWidth: 24,
    height: 24,
    paddingHorizontal: 4,
    marginLeft: -12,
    marginTop: -12,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  // 贴在头顶上方：整个标签在框顶之上，不挡脸和衣服。
  markerAbove: { marginTop: -28 },
  // 离画面顶边太近：贴在人框顶边内侧。
  markerInside: { marginTop: 2 },
  markerText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  crops: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  crop: {
    alignItems: "center",
    gap: 2,
    padding: 3,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: STUDIO_COLORS.surface,
  },
  cropActive: { borderColor: STUDIO_COLORS.accent },
  // 兼作选编号按钮时：够 44 点宽；点过的蓝边，有问题的黄边，正在点的白边蓝底（和没有人像时的编号按钮一个样）。
  cropPick: { minWidth: 44 },
  cropDone: { borderColor: STUDIO_COLORS.accent },
  cropProblem: { borderColor: STUDIO_COLORS.warning },
  cropPicking: { borderWidth: 2, borderColor: STUDIO_COLORS.text, backgroundColor: STUDIO_COLORS.accentFill },
  cropImage: { overflow: "hidden", borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: STUDIO_COLORS.raised },
  cropMissing: { color: STUDIO_COLORS.muted, fontSize: 18, fontWeight: "800" },
  cropName: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  cropNumber: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  chip: {
    minWidth: 48,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  chipDone: { borderColor: STUDIO_COLORS.accent },
  chipActive: { borderWidth: 2, borderColor: STUDIO_COLORS.text, backgroundColor: STUDIO_COLORS.accentFill },
  chipText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  row: { flexDirection: "row", gap: STUDIO_SPACE.xs },
  secondaryButton: {
    flexGrow: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  // 一行两个按钮平分宽度，字长的那个折行，不把整行撑出屏幕（盲审第九轮 4.49）。
  halfButton: { flexShrink: 1, flexBasis: 0, minWidth: 0 },
  secondaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700", textAlign: "center" },
  primaryButton: {
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800", textAlign: "center" },
  // 不能点时不用整体变透明（字和底一起淡，对比只有 2:1）：换成灰底灰字，字读得清。
  primaryButtonOff: { backgroundColor: STUDIO_COLORS.raised },
  primaryButtonTextOff: { color: STUDIO_COLORS.muted },
  primaryButtonPressed: { opacity: 0.72 },
  disabled: { opacity: 0.38 },
});
