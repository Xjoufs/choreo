import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Animated, Easing, Platform, Pressable, StyleSheet, Text, View,
  type AccessibilityActionEvent, type GestureResponderEvent, type LayoutChangeEvent, type ViewInstance,
} from "react-native";
import Svg, { Circle, G, Line, Rect, Text as SvgText } from "react-native-svg";

import { STAGE_COLORS, STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TYPE } from "../constants/theme";
import {
  assignLabelLanes, isTimeJump, legendTrackKinds, snapTimeToBlock, stageBadges, timelineSegments, trackPointerX, trackTimeAt,
  type StageMoment, type TimelineBlock,
} from "../cv/formationTimeline";
import type { FormationDancer } from "../types/formation";
import type { ShapeFormationHint } from "../types/nativePose";
import { dancerDisplayColor, dancerInkColor, dancerMarkerLabel, routeColorKey, routeColorPicker } from "../utils/dancerAppearance";
import { GUESSED_IDENTITY_CONFIDENCE } from "../cv/identityFrames";
import { formatTime } from "../utils/formatTime";
import { summarizeCastChange, summarizeDancerMove } from "../cv/transitionSummary";
import { miniSpacing } from "./miniSpacing";
import { nextStepText } from "../text/nextStepText";
import type { NextStep, StageRoutes } from "../cv/nextStep";
import type { TrajectoryMap } from "../cv/realTrajectories";
import { backToFront, dancerAtPoint, stagePointAt } from "../cv/viewOptions";
import FormationStageBackdrop, { STAGE_FRONT_LINE_FROM_BOTTOM } from "./FormationStageBackdrop";
import FadeInView from "./motion/FadeInView";
import PressableScale from "./motion/PressableScale";
import { useReducedMotion } from "./motion/useReducedMotion";
import { tx } from "../i18n/tx";
import { pressPoint } from "../utils/pressPoint";
import { stageGlideMs } from "./stageFollow";
import { routeLine, routeTarget } from "./stageRoute";
import { aroundDot, stepLabelSpot } from "./stepLabelSpot";
import { MOTION_STAGE_INSET, wingWidth, zoomedSpots } from "./stageMarks";

/** 没认出来、沿用上次位置的人画成半透明（舞台、小图、图例、说明共用）。 */
export const LOST_OPACITY = 0.45;
/** 圆点半径占舞台边长的比例（和编辑页 100×100 画布里 r=4 的圆点一样大）。 */
const DOT_RADIUS_RATIO = 0.04;
/** 舞台坐标 0–100 画在四边留空以内（MOTION_STAGE_INSET）：站在最边上、站进侧幕的人整个露出来（盲审第九轮 2.13）。点人时按同一个数换回去。 */
const INSET = MOTION_STAGE_INSET;
const SPREAD = (100 - 2 * INSET) / 100;
/** 舞台坐标换成画布上的位置（都是 0–100）。 */
const onCanvas = (value: number) => INSET + value * SPREAD;
const targetSpot = (to: { x: number; y: number }) => ({ x: onCanvas(to.x), y: onCanvas(to.y) });
const STAGE_TO_CANVAS = `translate(${INSET} ${INSET}) scale(${SPREAD})`;
/** 网页上没有原生动画驱动。 */
const USE_NATIVE_DRIVER = Platform.OS !== "web";
/** 这个舞台上「位置没把握」那圈虚线的颜色：说明它的文字用同一个颜色。 */
export const DEPTH_RING_COLOR = "#f2a122";
/** 「只看某人」时别人的走位线、终点圈和编号牌淡到这么多。 */
const FOCUS_FADED = 0.15;
/** 站定时预告的下一步、「完整路线」画的下一段（舞台和说明的小样共用）：看得清去哪，又一眼分得出「还没走」。 */
export const AHEAD_STRENGTH = 0.45;

interface StageDancerProps {
  dancer: FormationDancer;
  suggested: boolean;
  position: Animated.ValueXY;
  side: number;
  badge?: { x: number; y: number; radius: number };
  dim: boolean;
  /** 圆点外一圈细实线描边的颜色：和这个人的走位线、终点圈同色，一眼连上（圆点填色不变）。没有画着他的走位线时是 null，不套圈。 */
  ring: string | null;
}

/** 舞台上的一个人：位置由 Animated 驱动，时间每跳一格只改动画目标，圆点本身不重画。 */
const StageDancer = memo(function StageDancer({ dancer, position, side, dim, ring, badge, suggested }: StageDancerProps) {
  const radius = badge?.radius ?? side * DOT_RADIUS_RATIO;
  const compact = badge && radius < 9;
  const border = compact ? 1 : Math.max(1, radius * (badge ? 0.22 : 0.3));
  const inset = side * DOT_RADIUS_RATIO - radius;
  // 描边圈：贴着圆点外面一小圈，比前后不确定的橙色虚线环（直径 3.5 个半径）小得多，实线，两者一眼分得开。
  const ringGap = Math.max(1.5, radius * 0.3);
  const ringWidth = Math.max(1, side * 0.006);
  const ringSize = radius * 2 + ringGap * 2;
  const transform = useMemo(() => {
    // 插值区间只随画布变。跨帧修改区间时旧的动画回调可能用上一帧的避让量。
    const range = { inputRange: [0, 100], outputRange: [onCanvas(0), onCanvas(100)].map((at) => (at / 100) * side - side * DOT_RADIUS_RATIO) };
    return [{ translateX: position.x.interpolate(range) }, { translateY: position.y.interpolate(range) }];
  }, [position, side]);
  const lost = dancer.trackingState === "lost";
  const label = dancerMarkerLabel(dancer);
  const text = suggested ? label.inside + "?" : label.inside;
  const fontSize = suggested ? Math.max(8, radius * (label.inside.length > 1 ? .73 : .93))
    : badge ? Math.max(10, radius * 1.15) : Math.max(9, radius);
  return (
    <Animated.View pointerEvents="none" style={[styles.dancer, {
      left: inset, top: inset, width: radius * 2, height: radius * 2, borderRadius: radius, borderWidth: border,
      backgroundColor: dancerDisplayColor(dancer), opacity: (lost ? LOST_OPACITY : 1) * (dim ? 0.45 : 1), transform,
    }]}>
      {/* 绝对定位的子视图从边框内侧算起：圈心对准圆点中心（radius − border）。橙色虚线圈也一样，以前少减了边框，偏右下 3 点（盲审第七轮 3.13）。 */}
      {ring ? <View testID={`route-ring-${dancer.id}`} style={[styles.routeRing, {
        top: radius - border - ringSize / 2, left: radius - border - ringSize / 2,
        width: ringSize, height: ringSize, borderRadius: ringSize / 2, borderWidth: ringWidth, borderColor: ring,
      }]} /> : null}
      {dancer.depthUncertain ? (
        <View style={[styles.depthRing, { top: radius - border - radius * 1.75, left: radius - border - radius * 1.75, width: radius * 3.5, height: radius * 3.5, borderRadius: radius * 1.75 }]} />
      ) : null}
      {/* 和编辑页一样：圆点里是编号（或一两个字符的名字），起的名字写在圆点下面。 */}
      <Text numberOfLines={1} allowFontScaling={false}
        style={[styles.dancerText, { color: dancerInkColor(dancerDisplayColor(dancer)), fontSize, width: radius * 8, marginHorizontal: -radius * 3 },
          // 窄屏仍用完整行高居中。单行文本的默认最大宽度会把 10 显示成 1…。
          compact && { flexShrink: 0, lineHeight: fontSize, maxWidth: radius * 8,
            transform: [{ scaleX: Math.min(1, (radius - border) * 2 / (fontSize * text.length * .75)) }] }]}>
        {text}
      </Text>
      {label.below ? (
        <Text numberOfLines={1} allowFontScaling={false}
          // left 要减掉边框：绝对定位从边框内侧算起，不减的话名字比圆点中心偏右一个边框宽。
          // maxWidth 要写明：网页上单行文字自带 max-width: 100%（这里的 100% 是圆点的宽），名字框被压成圆点那么窄，
          // 「小雨」显示成「小..」，还画在圆点左下方老远（盲审第五轮，三个评审都报了）。
          style={[styles.dancerCaption, { top: radius * 2 + 1, left: -radius * 4 - border, width: radius * 10, maxWidth: radius * 10, fontSize: Math.max(9, radius * 0.85) }]}>
          {label.below}
        </Text>
      ) : null}
    </Animated.View>
  );
}, (a, b) => a.position === b.position && a.side === b.side && a.dim === b.dim && a.ring === b.ring && a.dancer.id === b.dancer.id &&
  a.badge?.radius === b.badge?.radius && a.suggested === b.suggested && a.dancer.name === b.dancer.name && a.dancer.color === b.dancer.color &&
  a.dancer.trackingState === b.dancer.trackingState && a.dancer.depthUncertain === b.dancer.depthUncertain);

/** 舞台上的字（「0:19.3 走」「观众」）多大：平板上舞台大一倍多，人也离得远，字跟着舞台长大一点。 */
const stageTextSize = (side: number) => Math.max(12, Math.min(18, Math.round(side * 0.024)));
/** 一行字大约多宽（宁可多估一点）：汉字一个字宽，空格和标点三成半，其它六成。要先知道多宽才好挑位置的地方用。 */
const textWidth = (text: string, fontSize: number) =>
  Math.ceil([...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e80 ? 1 : " :.".includes(char) ? 0.35 : 0.6), 0) * fontSize);

/**
 * 牌子上怎么叫这个人：起了名字的叫名字，没起的叫「4 号」。排练时大家只叫名字，写编号每次都要换算（盲审第十轮 3.16）。
 * name 是名字的全文，没起是 null；tag 和圆点里、圆点下面写的一样长；numbered 编号在前、名字在后，放不下时截掉的是名字，读屏也念这一个。
 */
function stageNames(dancer: FormationDancer): { id: number; name: string | null; tag: string; numbered: string } {
  const { id } = dancer;
  const { inside, below } = dancerMarkerLabel(dancer);
  if (below === null && inside === String(id)) return { id, name: null, tag: tx("{0} 号", id), numbered: tx("{0} 号", id) };
  const name = dancer.name.trim();
  return { id, name, tag: below ?? inside, numbered: tx("{0} 号 {1}", id, name) };
}

/** 右上角「只看 X ×」最多占舞台宽度的这么多。剩下的给左上角的牌子：最小的舞台上「虚线圈＝没把握」折成两行也写得完。 */
const FOCUS_CHIP_SHARE = 0.52;
const CHIP_TEXT_SIZE = 12;
const CHIP_CLOSE = " ×";
const CHIP_PADDING = 8;

/** 角上的牌子离舞台框的边多远。 */
const CORNER_INSET = 6;

/**
 * 「0:19.3 走」那块牌子：要走的挨着要去的位置，不动、下场的挨着他自己。
 * target 为 null 就是挨着他自己；人在台上找不到、又没有要去的位置时不写。
 * corners：右上角「只看 X ×」多宽，左上角那几块牌子一共占多大（小手机上会排成好几行，照实量）。
 */
function placeStepLabel(text: string, target: { x: number; y: number } | null, self: FormationDancer | undefined, dancers: FormationDancer[], side: number,
  corners: { chip: number; badges: { width: number; height: number } }) {
  const spot = target ?? self;
  if (!spot) return null;
  const px = (value: number) => (onCanvas(value) / 100) * side;
  const dot = side * DOT_RADIUS_RATIO;
  const fontSize = stageTextSize(side);
  const width = textWidth(text, fontSize) + 16;
  const height = Math.ceil(fontSize * 1.3) + 4;
  const captioned = self && dancerMarkerLabel(self).below;
  const others = dancers.filter((dancer) => dancer.id !== self?.id || dancer.unidentified);
  const place = stepLabelSpot({
    anchor: { x: px(spot.x), y: px(spot.y) }, radius: Math.max(side * 0.05, dot * 1.5), width, height, side,
    obstacles: [
      ...(self ? [aroundDot(px(self.x), px(self.y), dot * 1.3, 100)] : []),
      // 起的名字写在圆点下面。
      ...(self && captioned ? [{ left: px(self.x) - dot * 2, right: px(self.x) + dot * 2, top: px(self.y), bottom: px(self.y) + dot * 2.2, weight: 100 }] : []),
      ...others.map((dancer) => aroundDot(px(dancer.x), px(dancer.y), dot, 2)),
      // 右上角「只看 X ×」「X 不在台上 ×」，左上角「镜像」「橙色虚线圈＝…」。
      { left: side - corners.chip - 2 * CORNER_INSET, right: side, top: 0, bottom: 34, weight: 50 },
      ...(corners.badges.height > 0 ? [{ left: 0, right: CORNER_INSET + corners.badges.width, top: 0, bottom: 2 * CORNER_INSET + corners.badges.height, weight: 50 }] : []),
    ],
  });
  return { ...place, width, fontSize, text };
}

/**
 * 会动的舞台：站定时显示队形；换位时每个人沿直线从上一个队形走到下一个，
 * 同时画出位移路径（虚线）和要去的位置（带编号的空心圆，画在人的下面）。
 * 时间大约每 0.1 秒更新一次；两次更新之间用 Animated 补间，所以人是连续移动的。
 * 舞台是正方形，取所在区域里放得下的最大边长。
 * 走位线、终点圈和圆点外的细描边用同一个「走位颜色」（routeColorPicker：设了颜色用设的，没设的按编号从 8 色里取）。
 */
export function FormationMotionStage({ moment, time, focusId = null, focusUncertain = false, onFocus, allDancers, nextStep = null, routes = null, positionsOnly = false, children }: {
  moment: StageMoment;
  /** 同步播放默认突出此刻位置。选中舞者才画他的路线，打开完整路线可显示所有人。 */
  positionsOnly?: boolean;
  time: number;
  /** 只看这个人的走位线（点舞台上的人选中，点空白恢复）。 */
  focusId?: number | null;
  focusUncertain?: boolean;
  onFocus?: (id: number | null) => void;
  /** 这支舞里所有出现过的舞者：没设颜色的人取色时跳过其中手动选用的颜色。不给时只看此刻台上的人。 */
  allDancers?: FormationDancer[];
  /** 只看的那个人接下来做什么（nextStepFor）：几点走、去哪、还是先不动。看全部时不给，免得画面乱。 */
  nextStep?: NextStep | null;
  /** 「完整路线」开着：从眼前（换位途中是正走向）的队形到下一个队形，所有人的路线、谁要上场（routesFrom）。 */
  routes?: StageRoutes | null;
  /** 舞台框里左上角的几块牌子（「镜像」「橙色虚线圈＝…」），给右上角「只看 X ×」留出位置。舞台是方的、在外框里居中，贴着外框放会骑在舞台边线上。 */
  children?: ReactNode;
}) {
  // 按用到的颜色缓存（routeColorKey）：没传 allDancers 时台上的人每帧是新数组，也不每帧重建。
  const colorSource = allDancers ?? moment.dancers;
  const colorKey = routeColorKey(colorSource);
  const routeColor = useMemo(() => routeColorPicker(colorSource), [colorKey]);
  // 只看一个人：从一览带过来的选择一直有效，他站定时也调淡别人（.workflow/dec-delivery/20-design.md 2.3）。
  // 这一刻台上没有他（未上场、已下场）时不调淡，标签留着、写明他不在台上：以前标签也没了，看不出还在只看他，也没处取消（第七轮复查 b）。
  const focusDancer = focusId !== null ? moment.dancers.find((dancer) => !dancer.unidentified && dancer.id === focusId) : undefined;
  const focusMoving = focusDancer !== undefined;
  const focusKnown = focusDancer ?? allDancers?.find((dancer) => dancer.id === focusId);
  const focusNames = focusId === null ? null : stageNames(focusKnown ?? { id: focusId, name: "", x: 0, y: 0 });
  // 有没认出来的人时，名单里没有他不等于他不在台上：只写「只看」。
  const focusOffStage = !focusMoving && !focusUncertain && !moment.dancers.some((dancer) => dancer.unidentified);
  // 靠近观众的画在上面，正在只看的那个人最上面；路线和要去的位置按去的地方排，也是他的最上面。
  const followed = ({ id, unidentified }: { id: number; unidentified?: boolean }) => id === focusId && !unidentified;
  const drawn = backToFront(moment.dancers, followed);
  const moves = backToFront(positionsOnly ? moment.moves.filter(followed) : moment.moves, followed);
  const laterStrength = (id: number) => (focusMoving && focusId !== id ? FOCUS_FADED : AHEAD_STRENGTH);
  /** 某个要挪的人的走位颜色：按此刻台上的他取（设了颜色用他的）；还没上场的按他在别的队形里的取，都找不到时按编号取。 */
  const moveColour = (id: number) => {
    const him = (dancer: FormationDancer) => dancer.id === id && !dancer.unidentified;
    return routeColor(moment.dancers.find(him) ?? allDancers?.find(him) ?? { id });
  };
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [badges, setBadges] = useState({ width: 0, height: 0 });
  const side = Math.floor(Math.min(box.width, box.height));
  // 只排布编号。动画和命中共用同一组圆心，走位线与前后层次始终取实测坐标。
  const spreadBadges = positionsOnly || (moment.opening === "observed" && moment.dancers.some(d => d.unidentified));
  const badgesByDancer = useMemo(() => {
    const full = side * DOT_RADIUS_RATIO;
    const radius = spreadBadges ? Math.min(full, Math.max(9, side * .03)) : full;
    const places = stageBadges(moment.dancers, side * SPREAD / 100, radius, spreadBadges);
    return places && new Map(moment.dancers.map((d, i) => [d, places[i]]));
  }, [spreadBadges, side, moment.dancers]);
  const reduceMotion = useReducedMotion();
  const positions = useRef(new Map<number | string, Animated.ValueXY>()).current;
  // "?"位的 id 只是占位：用负号单独记它的动画位置，不能从同号真舞者的位置滑过来（等于暗示"?"是他）。
  const keyOf = (dancer: FormationDancer) => dancer.unidentified ? `?${dancer.id}` : dancer.id;
  const allUnknown = moment.dancers.length > 0 && moment.dancers.every((dancer) => dancer.unidentified);
  const tick = useRef({ from: time, fromAt: 0, to: time, toAt: 0 });
  // 新出现的人直接放在自己的位置上。
  moment.dancers.forEach((dancer) => {
    if (!positions.has(keyOf(dancer))) {
      const { x, y } = badgesByDancer?.get(dancer) ?? dancer;
      positions.set(keyOf(dancer), new Animated.ValueXY({ x, y }));
    }
  });

  useEffect(() => {
    tick.current = { from: tick.current.to, fromAt: tick.current.toAt, to: time, toAt: Date.now() };
  }, [time]);

  useEffect(() => {
    const { from, fromAt, to, toAt } = tick.current;
    // 手指拖着时间走（两次更新挨得很近）时不滑，人跟着手指；见 stageGlideMs。
    const duration = reduceMotion ? 0 : stageGlideMs(from, to, toAt - fromAt);
    const easing = isTimeJump(from, to) ? Easing.out(Easing.cubic) : Easing.linear;
    const present = new Set(moment.dancers.map((dancer) => keyOf(dancer)));
    positions.forEach((_, id) => { if (!present.has(id)) positions.delete(id); });
    moment.dancers.forEach((dancer) => {
      const value = positions.get(keyOf(dancer));
      if (!value) return;
      const { x, y } = badgesByDancer?.get(dancer) ?? dancer;
      if (duration <= 0) { value.stopAnimation(); value.setValue({ x, y }); return; }
      Animated.timing(value, { toValue: { x, y }, duration, easing, useNativeDriver: USE_NATIVE_DRIVER }).start();
    });
  }, [moment.dancers, positions, reduceMotion, badgesByDancer]);

  useEffect(() => () => { positions.forEach((value) => value.stopAnimation()); }, [positions]);

  // 换位已经开始、他自己还没起步时，路线和终点上面已经画着，只留「几点走」那块牌子。
  const step = focusId !== null ? nextStep : null;
  const ahead = step && focusId !== null && moment.phase !== "move" && (step.kind === "move" || step.kind === "enter")
    ? { id: focusId, move: step.kind === "move" ? step.move : null, to: step.kind === "move" ? step.move.to : step.to } : null;
  // 只看的那个人的下一步 ahead 里已经画了，不画第二遍。
  const later = backToFront(routes?.moves.filter((move) => move.id !== ahead?.id) ?? [], followed);
  const entering = backToFront(routes?.enters?.filter((dancer) => dancer.id !== ahead?.id) ?? [], followed);
  // 彩圈只套给此刻画着走位线的人，和那条线、那个终点圈对得上。以前站着不动也套着，看着像衣服的颜色：
  // 4 号穿蓝衣套着黄圈，被认成穿黄衣的人（盲审第八轮 1.17）。
  const routed = new Set([...moves, ...later, ...(ahead ? [ahead] : [])].map((move) => move.id));
  // 右上角的牌子。名字写全放不下（起了长名字、小手机）时写「只看 4 号 亚历山…」，截的是名字，× 总在。
  const calling = (name: string) => (focusOffStage ? tx("{0}不在台上", name) : tx("只看 {0}", name));
  const widthOf = (text: string) => textWidth(text, CHIP_TEXT_SIZE) + 2 * CHIP_PADDING;
  const chipMax = side * FOCUS_CHIP_SHARE;
  const chipText = !focusNames ? "" : focusNames.name === null ? (focusOffStage ? tx("{0} 号不在台上 ×", focusNames.id) : tx("只看 {0} 号 ×", focusNames.id))
    : calling(widthOf(calling(focusNames.name) + CHIP_CLOSE) <= chipMax ? focusNames.name : focusNames.numbered) + CHIP_CLOSE;
  const stepLabel = step && focusNames && side > 0
    ? placeStepLabel(nextStepText(step, focusNames.tag), step.kind === "move" ? step.move.to : step.kind === "enter" ? step.to : null, focusDancer, moment.dancers, side,
      { chip: Math.min(widthOf(chipText), chipMax), badges }) : null;
  // 前沿那道线在「观众」两个字那里断开，和检查页的舞台一样。
  const frontText = tx("观众");
  const frontSize = stageTextSize(side);
  const frontGap = side > 0 ? (textWidth(frontText, frontSize) + 12) / side * 100 : 0;

  return (
    <View style={styles.stageFit} onLayout={(event: LayoutChangeEvent) => setBox(event.nativeEvent.layout)}>
      {side > 0 ? (
        <View style={[styles.stage, { width: side, height: side }]}>
          {/* 地面单独一层裁成圆角；人在它上面，最边上的人外面那圈虚线、写在下面的名字伸出框一点也不裁。 */}
          <View pointerEvents="none" style={styles.stageFloor}>
            <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
              <FormationStageBackdrop inset={INSET} frontGap={frontGap} />
            </Svg>
            {/* 哪边是观众写在图上：只有一条灰线，前后看反整支舞就排反了（盲审第十轮 1.8）。写在地面上，站到前沿的人盖住它，不是它盖住人。 */}
            <Text testID="motion-stage-front-label" numberOfLines={1} allowFontScaling={false}
              style={[styles.frontLabel, { fontSize: frontSize, lineHeight: frontSize * 1.4, marginBottom: -frontSize * 0.7 }]}>{frontText}</Text>
          </View>
          <View pointerEvents="none" style={styles.stageEdge} />
          {/* 「完整路线」的下一段：和预告同样画法、同样深浅，压在正在走的那一段下面。从换位走到站定还是同一段，不重新淡入。 */}
          {later.length + entering.length > 0 ? (
            <FadeInView key={`routes-${routes?.formationId}`} testID="full-routes" offset={0} style={StyleSheet.absoluteFill}>
              <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
                <G transform={STAGE_TO_CANVAS}>{later.map((move) => routeLine(move, moveColour(move.id), laterStrength(move.id)))}</G>
                {/* 要上场的人台上还没有圆点，只画他要站的位置，和只看他一个人时一样。 */}
                {[...entering, ...later].map((move) => routeTarget(move.id, targetSpot(move.to), moveColour(move.id), laterStrength(move.id)))}
              </Svg>
            </FadeInView>
          ) : null}
          <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
            <G transform={STAGE_TO_CANVAS}>
              {moves.map((move) => routeLine(move, moveColour(move.id), focusMoving && focusId !== move.id ? FOCUS_FADED : 1))}
            </G>
            {allUnknown ? (
              <SvgText x="50" y="90" fontSize="3.2" fill={STUDIO_COLORS.muted} textAnchor="middle" fontWeight="600">
                {moment.observed ? tx("这一帧暂时认不出编号") : tx("这段还没编号，暂不画走位线")}
              </SvgText>
            ) : null}
            {moment.phase === "empty" ? (
              <SvgText x="50" y="50" fontSize="4" fill={STUDIO_COLORS.muted} textAnchor="middle" fontWeight="600">
                {tx("还没有队形")}
              </SvgText>
            ) : null}
          </Svg>
          {moves.length > 0 ? (
            // 要去的位置画在人的下面：圈比圆点大一圈，别人站在那里时照样露出边来。以前画在最上面，圈和小编号牌压在正走过去的人身上，
            // 6 号身上盖着一块「5」，看着像有两个 5 号、没有 6 号（盲审第七轮 4.2）。
            <Svg pointerEvents="none" viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
              {/* 「只看某人」时别人的终点圈和编号牌跟走位线一样淡下去。 */}
              {moves.map((move) => routeTarget(move.id, targetSpot(move.to), moveColour(move.id), focusMoving && focusId !== move.id ? FOCUS_FADED : 1))}
            </Svg>
          ) : null}
          {/* 只看一个人、还站着：他下一步去哪先淡淡画出来，换位一开始就换成上面那份全亮的，位置和路线是同一份。 */}
          {ahead ? (
            <FadeInView key={`ahead-${focusId}-${moment.block?.formationId}`} testID="next-step-route" offset={0} style={StyleSheet.absoluteFill}>
              <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
                {ahead.move ? <G transform={STAGE_TO_CANVAS}>{routeLine(ahead.move, moveColour(ahead.id), AHEAD_STRENGTH)}</G> : null}
                {routeTarget(ahead.id, targetSpot(ahead.to), moveColour(ahead.id), AHEAD_STRENGTH)}
              </Svg>
            </FadeInView>
          ) : null}
          {/* 换了先后也还是同一个圆点（key 不变），正在走的动画不断。 */}
          {drawn.map((dancer) => (
            <StageDancer key={keyOf(dancer)} dancer={dancer} position={positions.get(keyOf(dancer))!} side={side} ring={!dancer.unidentified && routed.has(dancer.id) ? routeColor(dancer) : null}
              badge={badgesByDancer?.get(dancer)}
              suggested={dancer.identityConfidence === GUESSED_IDENTITY_CONFIDENCE && !dancer.unidentified &&
                (!!moment.observed || !!moment.block?.needsReview)}
              dim={(moment.phase === "before" && !moment.opening) || (focusMoving && dancer.id !== focusId)} />
          ))}
          {stepLabel ? (
            <View pointerEvents="none" style={[styles.stepLabelBox, { left: stepLabel.left, top: stepLabel.top, width: stepLabel.width }]}>
              <View testID="next-step-label" style={styles.stepLabel}>
                <Text numberOfLines={1} allowFontScaling={false} style={[styles.stepLabelText, { fontSize: stepLabel.fontSize, lineHeight: stepLabel.fontSize * 1.3 }]}>{stepLabel.text}</Text>
              </View>
            </View>
          ) : null}
          {onFocus ? (
            // 点人只看他的走位线，点空白恢复；圆点小、还在动，所以按最近的人判断，命中范围至少 44 点。
            <Pressable accessibilityRole="button" accessibilityLabel={tx("点舞台上的人只看他的走位线")}
              style={StyleSheet.absoluteFill}
              onPress={(event) => {
                const point = pressPoint(event);
                if (!point || !(side > 0)) return;
                const { x, y } = stagePointAt(point.x, point.y, side, INSET);
                // 与显示共用编号中心和半径。点问号不穿透到旁人。
                const targets = badgesByDancer ? drawn.map(d => ({ ...d, ...badgesByDancer.get(d) })) : drawn;
                const radius = badgesByDancer?.get(drawn[0])?.radius ?? side * DOT_RADIUS_RATIO;
                const hit = dancerAtPoint(targets, x, y, side * SPREAD, radius * 100 / (side * SPREAD));
                if (hit !== null && targets.some(d => d.id === hit && d.unidentified)) return;
                // 点谁就只看谁（别人调淡，所以站定时也看得出选中了谁）；再点他或点空白恢复。
                onFocus(hit === null || hit === focusId ? null : hit);
              }} />
          ) : null}
          {/* 两个角上的牌子在同一行里分地方：名字长了，左边的牌子换行让开。 */}
          <View pointerEvents="box-none" style={styles.corners}>
            <View testID="motion-stage-badges" pointerEvents="none" style={styles.cornerBadges} onLayout={(event: LayoutChangeEvent) => {
              const { width, height } = event.nativeEvent.layout;
              setBadges((was) => (Math.abs(was.width - width) < 1 && Math.abs(was.height - height) < 1 ? was : { width, height }));
            }}>{children}</View>
            {focusNames && onFocus && moment.phase !== "empty" ? (
              <PressableScale accessibilityRole="button" accessibilityLabel={focusOffStage ? tx("{0} 这时不在台上，点一下恢复全部", focusNames.numbered) : tx("只看 {0} 的走位线，点一下恢复全部", focusNames.numbered)}
                onPress={() => onFocus(null)} style={styles.focusChip} hitSlop={12}>
                <Text numberOfLines={1} style={[styles.focusChipText, styles.focusChipName]}>{chipText.slice(0, -CHIP_CLOSE.length)}</Text>
                <Text style={[styles.focusChipText, styles.focusChipClose]}>{CHIP_CLOSE}</Text>
              </PressableScale>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** 小图里圆点的半径；相距不到一个直径的人会被稍微推开，编号不互相盖住。 */
const MINI_DOT_RADIUS = 6;

/** 一览里的小舞台：只画站位和编号。 */
/**
 * 小图上「从哪来」的线（.workflow/dec-delivery/20-design.md 2.2、2.3）。
 * 看全部：只给这一次动了的人画一小段尾巴指向来的方向（画全了人多会糊成一团）。
 * 只看一个人：画他从上一个队形的位置到这里的整条线，起点画一个空心圈。
 */
export function miniMoveMarks(shown: ReadonlyArray<FormationDancer>, previous: ReadonlyArray<FormationDancer> | undefined,
  focusId: number | null, current = shown, zoom = 1, radius = MINI_DOT_RADIUS): MiniMoveMark[] {
  if (!previous) return [];
  // "?"位（没认出来的人）不和任何人配对：两头都不画"从哪来"（审查第 1 轮必须改 4）。
  const before = new Map(previous.filter((dancer) => !dancer.unidentified).map((dancer) => [dancer.id, dancer]));
  const now = new Map(current.filter(dancer => !dancer.unidentified).map(dancer => [dancer.id, dancer]));
  return shown.flatMap((dancer): MiniMoveMark[] => {
    if (dancer.unidentified || (focusId !== null && dancer.id !== focusId)) return [];
    const start = before.get(dancer.id), end = now.get(dancer.id);
    if (!start || !end || summarizeDancerMove(previous, current, dancer.id).kind !== "move") return [];
    // 只看一人的线和说明使用同一对站位。圆点避让和整张卡放大都不能制造一步。
    const [from, to] = zoomedSpots([start, end], zoom);
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const distance = Math.hypot(dx, dy);
    if (focusId !== null) {
      const badge = Math.hypot(to.x - dancer.x, to.y - dancer.y) > radius ? dancer : undefined;
      return [{ id: dancer.id, ...insideMini(from, to), x2: to.x, y2: to.y, full: true, badge }];
    }
    // 尾巴从圆点边上起，最长 MINI_TAIL，不超过实际走的距离。
    const length = Math.min(MINI_TAIL, distance - radius);
    if (length <= 1) return [];
    const ux = dx / distance;
    const uy = dy / distance;
    return [{ id: dancer.id, x1: dancer.x + ux * (radius + length), y1: dancer.y + uy * (radius + length),
      x2: dancer.x + ux * radius, y2: dancer.y + uy * radius, full: false }];
  });
}
export interface MiniMoveMark { id: number; x1: number; y1: number; x2: number; y2: number; full: boolean; badge?: { x: number; y: number } }
/** 这张卡按这个队形自己放大，他上一个队形可能站到画外去了：起点停在画的边上，线还是朝那个方向，空心圈看得见。 */
function insideMini(from: { x: number; y: number }, to: { x: number; y: number }): { x1: number; y1: number } {
  const [low, high] = [MINI_DOT_RADIUS, 100 - MINI_DOT_RADIUS];
  const share = (start: number, end: number) => (start < low ? (end - low) / (end - start) : start > high ? (high - end) / (start - end) : 1);
  const keep = Math.max(0, Math.min(share(from.x, to.x), share(from.y, to.y)));
  return { x1: to.x + (from.x - to.x) * keep, y1: to.y + (from.y - to.y) * keep };
}
const MINI_TAIL = 9;
const MINI_FADED = 0.22;
/** 刚上场的人圆点外面那一圈，半径是圆点的几倍（一览小图、「看说明」的小样共用）：和圆点隔开一条缝，才看得出是另外一圈。 */
export const ENTER_RING_RATIO = 1.5;

export const MiniFormationStage = memo(function MiniFormationStage({ dancers, previous, focusId = null, zoom = 1 }: {
  dancers: FormationDancer[];
  /** 上一个队形的站位：有它才画「从哪来」。 */
  previous?: FormationDancer[];
  /** 只看这个人：别人调淡。 */
  focusId?: number | null;
  /** 这张卡画几倍（cardZoom）；「从哪来」的上一个队形也用这个倍数。 */
  zoom?: number;
}) {
  const { spots, radius } = useMemo(() => miniSpacing(zoomedSpots(dancers, zoom), MINI_DOT_RADIUS), [dancers, zoom]);
  const shown = useMemo(() => backToFront(spots, dancer => dancer.id === focusId && !dancer.unidentified), [spots, focusId]);
  const marks = useMemo(() => miniMoveMarks(shown, previous, focusId, dancers, zoom, radius), [shown, previous, focusId, dancers, zoom, radius]);
  // 谁刚上场，和卡片下面那行「2 号上场」同一个算法。只看一个人时只给他画，和尾巴一样；第一张卡那行写的是「上场：左侧」，也画。
  const entered = useMemo(() => (focusId === null ? summarizeCastChange(previous ?? null, dancers).entered
    : summarizeCastChange(previous ?? [], dancers).entered.filter((id) => id === focusId)), [dancers, previous, focusId]);
  const wing = wingWidth(0, zoom);
  const colours = new Map(shown.map((dancer) => [dancer.id, dancerDisplayColor(dancer)]));
  const fade = (id: number) => (focusId !== null && id !== focusId ? MINI_FADED : 1);
  return (
    <View style={styles.mini}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        {/* 侧幕：放大以后跟着往外挪，挪出画面就不画。 */}
        {wing > 0 ? <>
          <Rect width={wing} height="100" fill={STAGE_COLORS.wing} />
          <Rect x={100 - wing} width={wing} height="100" fill={STAGE_COLORS.wing} />
        </> : null}
        <Rect x="1" y="1" width="98" height="98" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
        <Line x1="22" y1="97" x2="78" y2="97" stroke="rgba(247,245,240,0.5)" strokeWidth="1.6" />
        {marks.map((mark) => (
          <Line key={`m-${mark.id}`} x1={mark.x1} y1={mark.y1} x2={mark.x2} y2={mark.y2} stroke={colours.get(mark.id)}
            strokeWidth={mark.full ? "2" : "2.4"} strokeLinecap="round" strokeDasharray={mark.full ? "4 3" : undefined} opacity={0.85} />
        ))}
        {/* 密集时编号可能离开原位。虚线止于站位，再用细实线指到它的编号。 */}
        {marks.map(mark => mark.badge && (
          <Line key={`a-${mark.id}`} testID={`mini-anchor-${mark.id}`} x1={mark.x2} y1={mark.y2} x2={mark.badge.x} y2={mark.badge.y}
            stroke={colours.get(mark.id)} strokeWidth="1" opacity={0.85} />
        ))}
        {marks.filter((mark) => mark.full).map((mark) => (
          <Circle key={`o-${mark.id}`} cx={mark.x1} cy={mark.y1} r={MINI_DOT_RADIUS - 1} fill="none" stroke={colours.get(mark.id)}
            strokeWidth="1.4" opacity={0.85} />
        ))}
        {/* 上一个队形里没有他，就没有「从哪来」可画。不画点什么的话，看着像一直站在这里没动（盲审第十轮 2.11）。 */}
        {shown.filter((dancer) => !dancer.unidentified && entered.includes(dancer.id)).map((dancer) => (
          <Circle key={`e-${dancer.id}`} testID={`mini-enter-${dancer.id}`} cx={dancer.x} cy={dancer.y} r={MINI_DOT_RADIUS * ENTER_RING_RATIO} fill="none" stroke={colours.get(dancer.id)}
            strokeWidth="1.4" opacity={0.85} />
        ))}
        {shown.map((dancer) => (
          <Circle key={dancer.id} cx={dancer.x} cy={dancer.y} r={radius} fill={dancerDisplayColor(dancer)}
            opacity={(dancer.trackingState === "lost" ? LOST_OPACITY : 1) * fade(dancer.id)} />
        ))}
        {shown.map((dancer) => (
          <SvgText key={`n-${dancer.id}`} x={dancer.x} y={dancer.y + 2.8} fontSize="8" fill={dancerInkColor(dancerDisplayColor(dancer))}
            textAnchor="middle" fontWeight="700" opacity={fade(dancer.id)}>{dancerMarkerLabel(dancer).inside}</SvgText>
        ))}
      </Svg>
    </View>
  );
});

/** 时间条上几种时段的小样：一览里常在的那行图例和「看说明」共用。 */
export const TRACK_SWATCH = StyleSheet.create({
  hold: { backgroundColor: STUDIO_COLORS.accentFill },
  estimated: { backgroundColor: STUDIO_COLORS.accentLine },
  review: { backgroundColor: STUDIO_COLORS.warningBlock },
  move: { height: 4, backgroundColor: STUDIO_COLORS.accent, opacity: 0.6 },
  // 细细一条，用压暗的黄在深色底上找不到：用和「?」、黄字一样的亮黄。
  moveReview: { height: 4, backgroundColor: STUDIO_COLORS.warning, opacity: 1 },
  still: { height: 2, backgroundColor: STUDIO_COLORS.muted, opacity: 0.35 },
  gap: { backgroundColor: STUDIO_COLORS.raised, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  // 形状队形标记（D10o）：虚线空心感色块，一眼看出「还不是卡」（站定是实心蓝、待确认是实心黄）。
  shapeHint: { backgroundColor: STUDIO_COLORS.accentSoft, borderWidth: 1, borderStyle: "dashed", borderColor: STUDIO_COLORS.accent },
});

/**
 * 图例：一览时间条上的几种颜色，以及半透明的人是什么意思。只列当前用得上的；小图上不画的（橙色虚线圈）不列。
 * 真实轨迹时「原地」「空档」按时间条同一套时段判断（legendTrackKinds）：只把真正走动的几秒画成换位，
 * 其余画成"原地"；没人有走动段的过渡照样有空档（审查第 2 轮 A6）。
 */
export function FormationLegend({ timeline, realPaths = false, trajectories, pendingMoves, shapeHints }: {
  timeline: TimelineBlock[];
  realPaths?: boolean;
  trajectories?: TrajectoryMap;
  pendingMoves?: ReadonlySet<string>;
  /** 时间条上画着的形状队形标记（D10o）：有就多列一项。 */
  shapeHints?: readonly ShapeFormationHint[];
}) {
  const kinds = useMemo(() => legendTrackKinds(timeline, { realPaths, trajectories }), [realPaths, timeline, trajectories]);
  const items: Array<[string, object]> = [[tx("站定"), TRACK_SWATCH.hold]];
  if (timeline.some((block) => block.estimated)) items.push([tx("按时间推算的站定（手工队形）"), TRACK_SWATCH.estimated]);
  if (timeline.some((block) => block.needsReview)) items.push([tx("待确认"), TRACK_SWATCH.review]);
  items.push([tx("换位"), TRACK_SWATCH.move]);
  if (pendingMoves?.size) items.push([tx("过渡待确认"), TRACK_SWATCH.moveReview]);
  if (kinds.still) items.push([tx("原地：这几秒没人在走"), TRACK_SWATCH.still]);
  if (kinds.gap) items.push([tx("空档：没有识别到站定的队形"), TRACK_SWATCH.gap]);
  if (shapeHints?.length) items.push([tx("可能是队形（点选添加）"), TRACK_SWATCH.shapeHint]);
  const hasLost = timeline.some((block) => block.dancers.some((dancer) => dancer.trackingState === "lost"));
  return (
    <View style={styles.legend}>
      {items.map(([label, swatch]) => (
        <View key={label} style={styles.legendItem}>
          <View style={[styles.legendSwatch, swatch]} />
          <Text style={styles.legendText}>{label}</Text>
        </View>
      ))}
      {hasLost ? (
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { opacity: LOST_OPACITY }]} />
          <Text style={styles.legendText}>{tx("半透明表示这张队形里的人物编号或位置待核对")}</Text>
        </View>
      ) : null}
    </View>
  );
}

export interface FormationTrackProps {
  timeline: TimelineBlock[];
  duration: number;
  time: number;
  onSeek?: (time: number) => void;
  /** 读屏的"增加 / 减少"：去下一个 / 上一个队形。 */
  onStep?: (direction: -1 | 1) => void;
  /** 一览用的高时间条：每个队形的编号摆在块的正上方。 */
  tall?: boolean;
  /** 读屏用的名字，区分"视频"和"队形"两条。 */
  label?: string;
  /** 有真实轨迹时：只把真正走动的几秒画成换位，其余画成"原地"。 */
  trajectories?: TrajectoryMap;
  /**
   * 走到哪几个队形的那段换位还待确认（formationsWithPendingMove）：那几段细线画成黄的。
   * 以前只有上面写着「1 段过渡待确认」，条上和别的换位一样是蓝的，找不到是哪一段（盲审第十轮 1.13、4.15）。
   */
  pendingMoves?: ReadonlySet<string>;
  /** 量到宽度之前先按这么宽画，第一帧就有色块和编号。以前编号那一行晚一帧才撑开，下面的卡片跟着往下挪（盲审第十轮 1.18）。 */
  initialWidth?: number;
  /** 开始拖、拖完各通知一次：放在能上下滚的页面里时，拖着的这段时间那一页先别滚。 */
  onDragChange?: (dragging: boolean) => void;
  /** 形状队形标记（D10o，visibleShapeHints 已筛过）：画成虚线块，还不是卡。 */
  shapeHints?: readonly ShapeFormationHint[];
  /** 选中的那条标记加粗边框。 */
  activeHintId?: string | null;
  /** 轻点（不是拖）点中一条标记：跳到它的代表时刻并通知（由页面出「加为队形」条）。点在已有卡的吸附范围里照旧落到卡上。 */
  onSelectShapeHint?: (hint: ShapeFormationHint) => void;
}

/** 队形块在屏幕上至少这么宽，再短的站定也看得见。 */
const MIN_BLOCK_PX = 4;
/** 点在块外、离块不超过这么多像素，就算点中那个队形。 */
const SNAP_PX = 14;
/** 手指移动超过这么多像素算拖动，不再吸附。 */
const DRAG_PX = 4;
/** 两位数的编号最宽 16.2（「48」），放不下会写成「2..」；再宽一点，小手机上 20 个均匀排开的队形就要错成两行（第十轮复查 4.6）。 */
const LABEL_WIDTH_PX = 17;
// 字号提到 12 以后，每条标签道跟着加高到 16，免得上下两条的编号叠在一起（设计稿 P-M6）。
const LABEL_LANE_PX = 16;
const LABEL_LANES = 3;

/**
 * 全曲时间条：蓝色块是站定的队形，块前面的粗线是换位，更细更淡的线是原地（还没换位或已经到位），黄色的块和线待确认，
 * 深色空白是没有识别到站定队形的空档；竖线是当前时刻。
 * 点一下跳到那里（点在块旁边会落到那个队形上；点在换位线上就停在那里），也可以按住拖动。
 */
export function FormationTrack({ timeline, duration, time, onSeek, onStep, tall = false, label = tx("队形时间条"), trajectories, pendingMoves, initialWidth = 0, onDragChange, shapeHints, activeHintId, onSelectShapeHint }: FormationTrackProps) {
  const [width, setWidth] = useState(initialWidth);
  const [held, setHeld] = useState(false);
  const trackRef = useRef<ViewInstance | null>(null);
  const drag = useRef({ startX: 0, startY: 0, moved: false });
  const segments = useMemo(() => timelineSegments(timeline, duration, trajectories), [timeline, duration, trajectories]);
  const px = (value: number) => (duration > 0 ? Math.max(0, Math.min(1, value / duration)) * width : 0);
  const lanes = useMemo(() => (tall && width > 0
    ? assignLabelLanes(timeline.map((block) => px((block.start + block.end) / 2)), LABEL_WIDTH_PX, LABEL_LANES) : []),
  [tall, width, timeline, duration]);
  const laneCount = lanes.length ? Math.max(...lanes) + 1 : 0;
  const handleLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);

  // 网页上的事件没有 locationX：用 clientX 减去时间条的左边缘。
  const pointerX = (event: GestureResponderEvent) => {
    const node = trackRef.current as unknown as { getBoundingClientRect?: () => { left: number } } | null;
    return trackPointerX(event.nativeEvent as { locationX?: number; clientX?: number }, node?.getBoundingClientRect?.().left);
  };
  const handleGrant = (event: GestureResponderEvent) => {
    drag.current = { startX: pointerX(event), startY: event.nativeEvent.pageY, moved: false };
    setHeld(true);
  };
  const handleMove = (event: GestureResponderEvent) => {
    const x = pointerX(event);
    const across = Math.abs(x - drag.current.startX);
    const upDown = Math.abs(event.nativeEvent.pageY - drag.current.startY);
    // 从时间条上起手往上划是要滚页面，不算拖。
    if (!drag.current.moved && across > DRAG_PX && !(upDown > across)) {
      drag.current.moved = true;
      onDragChange?.(true);
    }
    const target = drag.current.moved ? trackTimeAt(x, width, duration) : null;
    if (target !== null) onSeek?.(target);
  };
  /** 手指离开了，或者页面滚起来把这一下拿走了（那就不跳）。 */
  const letGo = () => {
    setHeld(false);
    if (drag.current.moved) onDragChange?.(false);
  };
  const handleRelease = (event: GestureResponderEvent) => {
    const target = trackTimeAt(pointerX(event), width, duration);
    const hint = target !== null && !drag.current.moved ? shapeHintAt(timeline, shapeHints, target, SNAP_PX / width * duration, MIN_BLOCK_PX / width * duration) : undefined;
    if (hint && onSelectShapeHint) {
      onSeek?.(hint.representativeTime);
      onSelectShapeHint(hint);
    } else if (target !== null) onSeek?.(drag.current.moved ? target : snapTimeToBlock(timeline, target, (SNAP_PX / width) * duration, segments));
    letGo();
  };
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "increment") onStep?.(1);
    if (event.nativeEvent.actionName === "decrement") onStep?.(-1);
  };

  return (
    // 还没量到宽度时整条先不显示：以前第一帧是一条空的灰条，下一帧才涂上色段，每次切过来都闪一下。
    <View style={width > 0 ? undefined : styles.trackUnmeasured}>
      {laneCount > 0 ? (
        <View pointerEvents="none" style={{ height: laneCount * LABEL_LANE_PX }}>
          {timeline.map((block, index) => (lanes[index] >= 0 ? (
            <Text key={block.formationId} numberOfLines={1} allowFontScaling={false}
              style={[styles.laneLabel, block.needsReview && styles.laneLabelReview, {
                left: px((block.start + block.end) / 2) - LABEL_WIDTH_PX / 2,
                top: (laneCount - 1 - lanes[index]) * LABEL_LANE_PX,
              }]}>{block.index}</Text>
          ) : null))}
        </View>
      ) : null}
      <View ref={trackRef} style={[styles.track, tall && styles.trackTall]} onLayout={handleLayout}
        accessible={Boolean(onSeek)} accessibilityRole="adjustable"
        accessibilityLabel={tx("{0}，点一下或拖动跳到那个时刻", label)}
        accessibilityValue={{ text: tx("{0}，共 {1}", formatTime(time), formatTime(duration)) }}
        accessibilityActions={[{ name: "increment", label: tx("下一个队形") }, { name: "decrement", label: tx("上一个队形") }]}
        onAccessibilityAction={handleAccessibilityAction}
        hitSlop={{ top: 12, bottom: 12 }}
        onStartShouldSetResponder={() => Boolean(onSeek)} onMoveShouldSetResponder={() => Boolean(onSeek)}
        onResponderTerminationRequest={() => !drag.current.moved} onResponderTerminate={letGo}
        onResponderGrant={handleGrant} onResponderMove={handleMove} onResponderRelease={handleRelease}>
        {width > 0 ? segments.map((segment) => {
          // 拆开时视频自己的时间条只到视频结尾：排在视频之后的队形不在这一条上。
          if (segment.start >= duration) return null;
          // 一段过渡里可能有好几次走动：key 带上开始时刻。
          if (segment.kind === "move" || segment.kind === "still") {
            const pending = segment.kind === "move" && segment.next !== null && pendingMoves?.has(segment.next.formationId) === true;
            // 要去找的那一段再短也看得见，和队形块一样至少 MIN_BLOCK_PX 宽。
            return <View key={`${segment.kind}-${segment.block?.formationId}-${segment.start}`} testID={pending ? `track-pending-move-${segment.next?.formationId}` : undefined} pointerEvents="none"
              style={[segment.kind === "move" ? styles.moveBar : styles.stillBar, pending && TRACK_SWATCH.moveReview,
                { left: px(segment.start), width: Math.max(pending ? MIN_BLOCK_PX : 1, px(segment.end) - px(segment.start)) }]} />;
          }
          return null;
        }) : null}
        {/* 形状队形标记（D10o）：画在空档层之上、实心卡之下。 */}
        {width > 0 ? (shapeHints ?? []).map((hint) => {
          if (hint.startTime >= duration) return null;
          const hintWidth = Math.max(MIN_BLOCK_PX, px(hint.endTime) - px(hint.startTime));
          return <View key={hint.hintId} testID={`track-shape-hint-${hint.hintId}`} pointerEvents="none" style={[
            styles.block, TRACK_SWATCH.shapeHint, hint.hintId === activeHintId && styles.shapeHintActive,
            { left: Math.min(px(hint.startTime), Math.max(0, width - hintWidth)), width: hintWidth }]} />;
        }) : null}
        {/* 一个造型可以跨过走动段，队形标记始终按卡片画一次。 */}
        {width > 0 ? timeline.map((block) => {
          if (block.start >= duration || !(block.end > block.start)) return null;
          const blockWidth = Math.max(MIN_BLOCK_PX, px(block.end) - px(block.start));
          return <View key={block.formationId} pointerEvents="none" style={[
            styles.block, block.estimated && TRACK_SWATCH.estimated, block.needsReview && TRACK_SWATCH.review,
            { left: Math.min(px(block.start), Math.max(0, width - blockWidth)), width: blockWidth }]} />;
        }) : null}
        <View pointerEvents="none" style={[styles.cursor, { left: px(time) }]} />
        {/* 按下去就描一圈：跳过去要等松手，不描的话按着没有反应（盲审第十轮 2.17）。 */}
        {held ? <View testID="track-held" pointerEvents="none" style={styles.trackHeld} /> : null}
      </View>
      {/* 现在几分几秒 / 一共多长，写在一起。以前当前时刻单独写在左端、总长在右端，停在 0:44 时看着像这一条从 0:44 开始、
          只有 4 秒（盲审第十轮 1.21、4.23）。不跟着竖线走：拖的时候手指正好盖住竖线下面，读不到。 */}
      <Text style={styles.trackLabel}><Text style={styles.trackNow}>{formatTime(time)}</Text>{` / ${formatTime(duration)}`}</Text>
    </View>
  );
}

/**
 * 轻点落在哪条形状队形标记上（D10o）：已有卡的吸附范围（snap）优先，不抢；标记本身再短也按 minSpan 宽算命中。
 */
export function shapeHintAt(timeline: readonly TimelineBlock[], hints: readonly ShapeFormationHint[] | undefined, time: number,
  snap: number, minSpan: number): ShapeFormationHint | undefined {
  if (!hints?.length || !Number.isFinite(time)) return;
  if (timeline.some((block) => time >= block.start - snap && time <= block.end + snap)) return;
  return hints.find((hint) => {
    const pad = Math.max(0, (minSpan - (hint.endTime - hint.startTime)) / 2);
    return time >= hint.startTime - pad && time <= hint.endTime + pad;
  });
}

const styles = StyleSheet.create({
  shapeHintActive: { borderWidth: 1.5 },
  stageFit: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  trackUnmeasured: { opacity: 0 },
  dancer: {
    position: "absolute",
    left: 0,
    top: 0,
    alignItems: "center",
    justifyContent: "center",
    borderColor: "rgba(255,255,255,0.76)",
  },
  dancerText: { color: "#FFFFFF", fontWeight: "800", textAlign: "center" },
  dancerCaption: { position: "absolute", color: "#FFFFFF", fontWeight: "800", textAlign: "center", textShadowColor: "#090A0F", textShadowRadius: 3, textShadowOffset: { width: 0, height: 0 } },
  depthRing: { position: "absolute", borderWidth: 1, borderStyle: "dashed", borderColor: DEPTH_RING_COLOR },
  routeRing: { position: "absolute", borderStyle: "solid" },
  stage: { borderRadius: STUDIO_RADIUS.compact },
  stageFloor: { ...StyleSheet.absoluteFill, borderRadius: STUDIO_RADIUS.compact, backgroundColor: STAGE_COLORS.floor, overflow: "hidden" },
  frontLabel: { position: "absolute", left: 0, right: 0, bottom: `${STAGE_FRONT_LINE_FROM_BOTTOM}%`, color: STAGE_COLORS.label, fontWeight: "600", textAlign: "center" },
  stageEdge: { ...StyleSheet.absoluteFill, borderRadius: STUDIO_RADIUS.compact, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  mini: { width: "100%", aspectRatio: 1, borderRadius: 8, overflow: "hidden", backgroundColor: STAGE_COLORS.floor },
  track: {
    height: 18,
    borderRadius: 6,
    backgroundColor: STUDIO_COLORS.raised,
    overflow: "hidden",
  },
  trackTall: { height: 26 },
  block: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: STUDIO_COLORS.accentFill,
    borderRightWidth: 1,
    borderRightColor: STUDIO_COLORS.background,
  },
  moveBar: { position: "absolute", top: "50%", height: 4, marginTop: -2, borderRadius: 2, backgroundColor: STUDIO_COLORS.accent, opacity: 0.6 },
  // 原地：比换位线细、颜色淡，看得出"这里人没在走"。
  stillBar: { position: "absolute", top: "50%", height: 2, marginTop: -1, borderRadius: 1, backgroundColor: STUDIO_COLORS.muted, opacity: 0.35 },
  laneLabel: {
    position: "absolute",
    width: LABEL_WIDTH_PX,
    height: LABEL_LANE_PX,
    color: STUDIO_COLORS.text,
    fontSize: STUDIO_TYPE.caption,
    lineHeight: LABEL_LANE_PX,
    fontWeight: "800",
    textAlign: "center",
  },
  laneLabelReview: { color: STUDIO_COLORS.warning },
  // 牌子的宽是按字数估的（要先知道多宽才好挑位置），字在里面居中。
  stepLabelBox: { position: "absolute", alignItems: "center" },
  stepLabel: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, backgroundColor: "rgba(0,0,0,0.72)" },
  stepLabelText: { color: STUDIO_COLORS.text, fontWeight: "700" },
  corners: { position: "absolute", top: CORNER_INSET, left: CORNER_INSET, right: CORNER_INSET, flexDirection: "row", alignItems: "flex-start", gap: CORNER_INSET },
  cornerBadges: { flex: 1, minWidth: 0 },
  focusChip: { maxWidth: `${FOCUS_CHIP_SHARE * 100}%`, flexDirection: "row", paddingHorizontal: CHIP_PADDING, paddingVertical: 4, borderRadius: 12, backgroundColor: "rgba(0,0,0,0.6)" },
  focusChipText: { color: STUDIO_COLORS.text, fontSize: CHIP_TEXT_SIZE, fontWeight: "700" },
  focusChipName: { flexShrink: 1 },
  // 网页上的字默认会被挤窄、折到下一行。
  focusChipClose: { flexShrink: 0 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: STUDIO_SPACE.sm, rowGap: 2 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  legendSwatch: { width: 12, height: 10, borderRadius: 2 },
  legendDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: STUDIO_COLORS.accent },
  legendText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  cursor: { position: "absolute", top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: STUDIO_COLORS.text },
  trackHeld: { ...StyleSheet.absoluteFill, borderRadius: 6, borderWidth: 2, borderColor: STUDIO_COLORS.text },
  trackLabel: { marginTop: 2, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "700", fontVariant: ["tabular-nums"] },
  trackNow: { color: STUDIO_COLORS.text },
});
