import { useMemo, useRef, useState } from "react";
import {
  Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View,
  type GestureResponderEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle,
} from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import type { NativePoseBBox, NativePosePoint } from "../../types/nativePose";
import {
  fitBoxes, framePointToImage, FULL_FRAME, MAX_FRAME_ZOOM, panBy, pinchView, TAP_SLOP, zoomAbout, ZOOM_STEP,
  type FramePoint, type FrameView,
} from "./anchorFrameZoom";
import { tx } from "../../i18n/tx";

export interface AnchorFrameProps {
  imageUri: string | null;
  imageSize: { width: number; height: number };
  boxes: NativePoseBBox[];
  points: Array<NativePosePoint | null | undefined>;
  /** 给了就可以点；不给是只读的对照图。 */
  onPoint?: (point: NativePosePoint) => void;
  accessibilityLabel: string;
  /** 正在双指缩放或拖动放大后的画面（外层的滚动要让开）。 */
  onGestureActive?: (active: boolean) => void;
}

/** 把点击位置换成画面内的归一化坐标；点在画面外返回 null。 */
export function locateAnchorPoint(
  locationX: number,
  locationY: number,
  layout: { width: number; height: number },
): NativePosePoint | null {
  if (!(layout.width > 0) || !(layout.height > 0)) return null;
  const x = locationX / layout.width;
  const y = locationY / layout.height;
  return [x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ? { x, y } : null;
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
export function DancerCrops({ reference, activeDancer, onSelect }: {
  reference: { imageUri: string | null; imageSize: { width: number; height: number };
    boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> };
  activeDancer?: number;
  onSelect?: (dancer: number) => void;
}) {
  return (
    <View style={styles.crops}>
      {reference.points.map((point, index) => {
        const dancer = index + 1;
        const box = point ? boxForPoint(reference.boxes, point) : null;
        const layout = box ? cropLayout(box, reference.imageSize, CROP_HEIGHT) : null;
        return (
          <Pressable key={dancer} accessibilityRole="button"
            accessibilityLabel={tx("{0} 号第一次的样子{1}，点一下现在标 {2} 号", dancer, point ? "" : "（第一次没看见）", dancer)}
            onPress={() => onSelect?.(dancer)}
            style={[styles.crop, dancer === activeDancer && styles.cropActive]}>
            <View style={[styles.cropImage, { width: layout?.cropWidth ?? 48, height: CROP_HEIGHT }]}>
              {layout && reference.imageUri ? (
                <Image source={{ uri: reference.imageUri }} resizeMode="stretch"
                  style={{ position: "absolute", width: layout.imageWidth, height: layout.imageHeight, left: layout.left, top: layout.top }} />
              ) : (
                <Text style={styles.cropMissing}>{point ? "?" : "×"}</Text>
              )}
            </View>
            <Text style={styles.cropNumber}>{dancer}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * 一个点名时刻的画面：底图是被检测的那一帧，叠检测框（提示）和已点的编号。
 *
 * 可以点的画面（给了 onPoint）能放大：一打开就自动对准所有人框（舞者离镜头远时人框只有指甲盖大，点不准）；
 * 双指缩放，放大后单指拖动，下面一排按钮做同样的事（网页上没有双指）。单击照常是点人，
 * 点到的位置换回整幅画面上的归一化坐标，所以放大不影响记下来的点。
 * 全景下单指上下拖仍然是滚动页面；放大后或双指时由画面接手，并通过 onGestureActive 让外层停止滚动。
 */
export function AnchorFrame({ imageUri, imageSize, boxes, points, onPoint, accessibilityLabel, onGestureActive }: AnchorFrameProps) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  // 用户自己调过的视图，只对这一组人框（这一个时刻）有效；换了时刻回到自动对准。
  const [chosen, setChosen] = useState<{ boxes: NativePoseBBox[]; view: FrameView } | null>(null);
  const fitted = useMemo(() => (onPoint ? fitBoxes(boxes) : FULL_FRAME), [boxes, onPoint]);
  const view = chosen && chosen.boxes === boxes ? chosen.view : fitted;
  const aspectRatio = imageSize.width > 0 && imageSize.height > 0 ? imageSize.width / imageSize.height : 16 / 9;
  const live = useRef({ view, layout, boxes, onPoint, onGestureActive });
  live.current = { view, layout, boxes, onPoint, onGestureActive };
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
          const point = framePointToImage(live.current.view,
            { x: current.startLocation.x / width, y: current.startLocation.y / height });
          if (point) live.current.onPoint?.(point);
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
    setLayout({ width, height });
  };
  const zoomed = view.zoom > 1.001;
  return (
    <View style={styles.frameBlock}>
      <View
        style={[styles.frame, { aspectRatio }]}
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
          {boxes.map((box, index) => (
            <View
              key={`box-${index}`}
              style={[styles.box, {
                left: `${box.x1 * 100}%`, top: `${box.y1 * 100}%`,
                width: `${Math.max(0, box.x2 - box.x1) * 100}%`, height: `${Math.max(0, box.y2 - box.y1) * 100}%`,
              }]}
            />
          ))}
          {points.map((point, index) => {
            if (!point) return null;
            const anchor = markerAnchor(boxes, point);
            return (
              <View
                key={`point-${index}`}
                style={[styles.marker, anchor.above && styles.markerAbove,
                  { left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }]}
              >
                <Text style={styles.markerText}>{index + 1}</Text>
              </View>
            );
          })}
        </View>
      </View>
      {onPoint ? (
        <View style={styles.zoomRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("缩小画面")} disabled={!zoomed}
            onPress={() => setChosen({ boxes, view: zoomAbout(view, view.zoom / ZOOM_STEP) })}
            style={[styles.zoomButton, !zoomed && styles.disabled]}>
            <Text style={styles.zoomButtonText}>－</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("放大画面")} disabled={view.zoom >= MAX_FRAME_ZOOM}
            onPress={() => setChosen({ boxes, view: zoomAbout(view, view.zoom * ZOOM_STEP) })}
            style={[styles.zoomButton, view.zoom >= MAX_FRAME_ZOOM && styles.disabled]}>
            <Text style={styles.zoomButtonText}>＋</Text>
          </Pressable>
          {zoomed ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("看全景")} onPress={() => setChosen({ boxes, view: FULL_FRAME })}
              style={styles.zoomButton}>
              <Text style={styles.secondaryButtonText}>{tx("看全景")}</Text>
            </Pressable>
          ) : fitted.zoom > 1 ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("对准舞者")} onPress={() => setChosen(null)}
              style={styles.zoomButton}>
              <Text style={styles.secondaryButtonText}>{tx("对准舞者")}</Text>
            </Pressable>
          ) : null}
          <Text style={styles.zoomHint}>
            {zoomed ? tx("已放大 {0} 倍 · 双指缩放，单指拖动画面", view.zoom.toFixed(1)) : tx("双指可放大画面")}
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
    boxes: NativePoseBBox[];
    /** 按编号存放：点 = 已点，null = 看不见，undefined = 还没标。 */
    points: Array<NativePosePoint | null | undefined>;
    /** 现在要标的编号；缺省为第一个还没标的。 */
    activeDancer?: number;
    /** 第一次点名时应用已按从左到右编好了号。 */
    autoNumbered?: boolean;
    /** 每个编号的点有没有问题（没问题为 null）。 */
    problems?: Array<string | null>;
    hints: string[];
    canChangeMoment?: boolean;
    reference: { imageUri: string | null; imageSize: { width: number; height: number };
      boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> } | null;
  };
  /** 选择现在要标几号。 */
  onSelectDancer?: (dancer: number) => void;
  onPoint: (point: NativePosePoint) => void;
  onUndo: () => void;
  onSkip: () => void;
  onChangeMoment?: () => void;
  /** 清空自动编好的号，自己点。 */
  onClear?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** 正在缩放或拖动点名画面：外层的滚动视图这时要停住。 */
  onFrameGestureActive?: (active: boolean) => void;
  /** 「下一个时刻」和「取消」由外层固定在屏幕底部（AnchorNamingScroll），面板里不再重复画。 */
  actionsPinned?: boolean;
}

/** 这次点名能不能往下走、往下走的按钮叫什么。面板里的按钮和固定在底部的按钮用同一个判断。 */
function namingActionState(naming: AnchorNamingPanelProps["naming"]) {
  const complete = naming.points.slice(0, naming.expectedPeople).length === naming.expectedPeople &&
    Array.from({ length: naming.expectedPeople }, (_, index) => naming.points[index]).every((point) => point !== undefined);
  const hasProblem = (naming.problems ?? []).some((problem) => problem !== null);
  const last = naming.anchorIndex + 1 === naming.anchorCount;
  return { canConfirm: complete && !hasProblem, last };
}

function NamingActions({ naming, onConfirm, onCancel, pinned }: Pick<AnchorNamingPanelProps, "naming" | "onConfirm" | "onCancel"> & { pinned: boolean }) {
  const { canConfirm, last } = namingActionState(naming);
  const confirm = (
    <Pressable accessibilityRole="button" accessibilityLabel={last ? tx("开始识别") : tx("下一个时刻")}
      disabled={!canConfirm} onPress={onConfirm}
      style={[styles.primaryButton, pinned && styles.pinnedPrimary, !canConfirm && styles.disabled]}>
      <Text style={styles.primaryButtonText}>{last ? tx("开始识别") : tx("下一个时刻")}</Text>
    </Pressable>
  );
  const cancel = (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("取消点名")} onPress={onCancel}
      style={[styles.secondaryButton, pinned && styles.pinnedCancel]}>
      <Text style={styles.secondaryButtonText}>{tx("取消")}</Text>
    </Pressable>
  );
  // 固定在底部时排成一行（取消在左、主按钮在右），少占一行高度；在面板里时照旧上下排。
  return pinned ? <View style={styles.pinnedActions}>{cancel}{confirm}</View> : <>{confirm}{cancel}</>;
}

export default function AnchorNamingPanel({ naming, onSelectDancer, onPoint, onUndo, onSkip, onChangeMoment, onClear, onConfirm, onCancel, onFrameGestureActive, actionsPinned }: AnchorNamingPanelProps) {
  const numbers = Array.from({ length: naming.expectedPeople }, (_, index) => index + 1);
  const done = numbers.filter((id) => naming.points[id - 1] !== undefined).length;
  const complete = done === naming.expectedPeople;
  const firstUnmarked = numbers.find((id) => naming.points[id - 1] === undefined) ?? naming.expectedPeople;
  const nextNumber = naming.activeDancer ?? firstUnmarked;
  const last = naming.anchorIndex + 1 === naming.anchorCount;
  const hasProblem = (naming.problems ?? []).some((problem) => problem !== null);
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{tx("点出每位舞者（第 {0}/{1} 次）", naming.anchorIndex + 1, naming.anchorCount)}</Text>
      <Text style={styles.text}>
        {naming.anchorIndex === 0 && naming.autoNumbered
          ? tx("已按从左到右编好号。编号只是角色代号，不用和真人对应，直接点「下一个时刻」就行；想换某人的编号，先选编号，再点这个人。")
          : naming.anchorIndex === 0
          ? tx("应用选了画面清楚的时刻。先选编号，再点这个人的身体中间；可以从任意编号开始，点错了选回那个编号重点。")
          : tx("按第一次的编号标同一批人：对照下方小图，选一个编号，再点这个人。顺序随意。")}
      </Text>
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {numbers.map((id) => {
          const mark = naming.points[id - 1];
          const active = id === nextNumber;
          return (
            <Pressable key={id} accessibilityRole="button"
              accessibilityLabel={tx("标 {0} 号{1}", id, mark === undefined ? "" : mark === null ? tx("（已标看不见）") : tx("（已点）"))}
              accessibilityState={{ selected: active }} onPress={() => onSelectDancer?.(id)}
              style={[styles.chip, mark !== undefined && styles.chipDone, naming.problems?.[id - 1] ? styles.chipProblem : null, active && styles.chipActive]}>
              <Text style={styles.chipText}>{id}{mark === null ? " ×" : mark ? (naming.problems?.[id - 1] ? " !" : " ✓") : ""}</Text>
            </Pressable>
          );
        })}
      </View>
      {naming.hints.map((hint) => (
        <Text key={hint} style={styles.hint}>{tx("提示：")}{hint}</Text>
      ))}
      <AnchorFrame
        imageUri={naming.imageUri}
        imageSize={naming.imageSize}
        boxes={naming.boxes}
        points={naming.points}
        onPoint={onPoint}
        onGestureActive={onFrameGestureActive}
        accessibilityLabel={tx("在 {0} 秒的画面上点 {1} 号舞者", naming.time.toFixed(1), nextNumber)}
      />
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        {tx("已标")} {done}/{naming.expectedPeople} · {complete ? tx("都标完了；要重点某个人，先选他的编号") : tx("现在点 {0} 号", nextNumber)} {tx("· 画面时刻")} {naming.time.toFixed(1)} {tx("秒")}
      </Text>
      {(naming.problems ?? []).map((problem, index) => problem ? (
        <Text key={index} accessibilityRole="alert" style={styles.problem}>{tx("{0} 号：{1}。选 {0} 号重新点。", index + 1, problem)}</Text>
      ) : null)}
      {naming.reference ? (
        <View style={styles.reference}>
          <Text style={styles.referenceLabel}>{tx("第一次你标的每个人（点小图可以直接选这个编号）")}</Text>
          <DancerCrops reference={naming.reference} activeDancer={nextNumber} onSelect={onSelectDancer} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销上一位舞者")}
          disabled={done === 0} onPress={onUndo}
          style={[styles.secondaryButton, done === 0 && styles.disabled]}>
          <Text style={styles.secondaryButtonText}>{tx("撤销上一人")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("{0} 号这个时刻看不见", nextNumber)}
          onPress={onSkip}
          style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>{nextNumber} {tx("号看不见")}</Text>
        </Pressable>
      </View>
      {naming.autoNumbered && onClear ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tx("清空编号，自己点")} onPress={onClear} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>{tx("清空编号，自己点")}</Text>
        </Pressable>
      ) : null}
      {onChangeMoment ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tx("换一个时刻")}
          disabled={!naming.canChangeMoment} onPress={onChangeMoment}
          style={[styles.secondaryButton, !naming.canChangeMoment && styles.disabled]}>
          <Text style={styles.secondaryButtonText}>{tx("有人被挡住或不在画面里？换一个时刻")}</Text>
        </Pressable>
      ) : null}
      {actionsPinned ? null : <NamingActions naming={naming} onConfirm={onConfirm} onCancel={onCancel} pinned={false} />}
    </View>
  );
}

/**
 * 点名页：点名面板放在可滚动的页面里。点名画面在缩放 / 拖动时停住整页滚动，免得两边抢同一根手指。
 * 「下一个时刻 / 开始识别」和「取消」固定在底部不跟着滚：第二、三次点名多了一排对照小图，
 * 以前手机上主按钮在一屏之外，点完人要往下滚才找得到（2026-11-25 走查，用户同意固定）。
 */
export function AnchorNamingScroll({ style, contentContainerStyle, ...panel }: Omit<AnchorNamingPanelProps, "onFrameGestureActive"> & {
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const [frameGesture, setFrameGesture] = useState(false);
  return (
    <View style={style}>
      <ScrollView style={styles.pinnedScroll} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled"
        scrollEnabled={!frameGesture}>
        <AnchorNamingPanel {...panel} onFrameGestureActive={setFrameGesture} actionsPinned />
      </ScrollView>
      <NamingActions naming={panel.naming} onConfirm={panel.onConfirm} onCancel={panel.onCancel} pinned />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: STUDIO_SPACE.sm },
  pinnedScroll: { flex: 1 },
  pinnedActions: {
    flexDirection: "row", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.md, paddingTop: STUDIO_SPACE.xs, paddingBottom: STUDIO_SPACE.xs,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.background,
  },
  pinnedCancel: { flex: 1 },
  pinnedPrimary: { flex: 2 },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  text: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 18 },
  hint: { color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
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
  zoomHint: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: 11, fontWeight: "700" },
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
    width: 18,
    height: 18,
    marginLeft: -9,
    marginTop: -9,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  // 贴在头顶上方：整个标签在框顶之上，不挡脸和衣服。
  markerAbove: { marginTop: -20 },
  markerText: { color: STUDIO_COLORS.text, fontSize: 11, fontWeight: "800" },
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
  cropImage: { overflow: "hidden", borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: STUDIO_COLORS.raised },
  cropMissing: { color: STUDIO_COLORS.muted, fontSize: 18, fontWeight: "800" },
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
  reference: { gap: STUDIO_SPACE.xxs },
  referenceLabel: { color: STUDIO_COLORS.muted, fontSize: 11, fontWeight: "700" },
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
  secondaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  primaryButton: {
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
  disabled: { opacity: 0.38 },
});
