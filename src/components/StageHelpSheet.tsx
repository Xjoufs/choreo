/**
 * 「看说明」：底部卡片，一条一句，左边是照着画的小样，和图上的一模一样。
 * 只列这一页这支舞里真的会出现的东西：没有人带橙色圈就不讲橙色圈（盲审第九轮 1.22、2.19、3.23：
 * 以前是一整段小灰字，盖住它要解释的舞台，在一览里又几乎看不出有变化）。
 */
import { Feather } from "@expo/vector-icons";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle, G, Line, Rect, Text as SvgText } from "react-native-svg";

import { STAGE_COLORS, STUDIO_COLORS, STUDIO_SPACE, STUDIO_TYPE, STUDIO_WEIGHT } from "../constants/theme";
import { MOVE_EPSILON, legendTrackKinds, type TimelineBlock } from "../cv/formationTimeline";
import type { TrajectoryMap } from "../cv/realTrajectories";
import { summarizeCastChange } from "../cv/transitionSummary";
import { tx } from "../i18n/tx";
import { UNIDENTIFIED_DANCER_COLOR } from "../utils/dancerAppearance";
import BottomSheet from "./BottomSheet";
import { AHEAD_STRENGTH, DEPTH_RING_COLOR, ENTER_RING_RATIO, LOST_OPACITY, TRACK_SWATCH } from "./FormationMotionStage";
import Button from "./ui/Button";

const BLUE = STUDIO_COLORS.accentFill;
const ROUTE = STUDIO_COLORS.accent;
/** 小样的画布：40 宽 28 高，和一条文字的第一行对齐。 */
const Sample = ({ children }: { children: ReactNode }) => (
  <Svg viewBox="0 0 40 28" width={40} height={28} style={styles.sample}>{children}</Svg>
);
const Dot = ({ x = 20, mark = "3", colour = BLUE, opacity = 1 }: { x?: number; mark?: string; colour?: string; opacity?: number }) => (
  <G opacity={opacity}>
    <Circle cx={x} cy="14" r="7" fill={colour} stroke={STAGE_COLORS.markerOutline} strokeWidth="1.2" />
    <SvgText x={x} y="17.4" fontSize="9.5" fontWeight="700" fill={STAGE_COLORS.markerText} textAnchor="middle">{mark}</SvgText>
  </G>
);
/** 小样只有 40 宽：英文界面写 L 和 R，两个整词放不下。 */
const initial = (word: string) => word.slice(0, 1).toUpperCase();
const Bar = ({ look }: { look: object }) => (
  <View style={styles.barSample}><View style={[styles.bar, look]} /></View>
);

interface StageHelpProps {
  /** 从哪一页打开的：跟视频看，还是一览。 */
  page: "sync" | "overview";
  timeline: TimelineBlock[];
  mirrored: boolean;
  /** 有识别到的原始站位可以看，而且现在看的是摆整齐以后的。 */
  tidied: boolean;
  /** 走位线画的是视频里实际走的路；不是就是两个位置之间的直线。 */
  realPaths: boolean;
  /** 「完整路线」开着：下一段的线和圈先淡淡画出来，换位途中同一个编号会有两个圈。 */
  fullPaths?: boolean;
  trajectories?: TrajectoryMap;
  /** 正在只看几号；看全部是 null。小图上只画他的来路，别人的不画，也就不讲。 */
  focusId?: number | null;
  /** 走到哪几个队形的那段过渡还待确认（时间条上的黄细线、换位说明后面的「?」）。 */
  pendingMoves?: ReadonlySet<string>;
}

/** 这一页要讲的几条。 */
function stageHelp({ page, timeline, mirrored, tidied, realPaths, fullPaths = false, trajectories, focusId = null, pendingMoves }: StageHelpProps) {
  const sync = page === "sync";
  const some = (test: (dancer: TimelineBlock["dancers"][number]) => boolean) => timeline.some((block) => block.dancers.some(test));
  const drawn = (id: number) => sync || focusId === null || id === focusId;
  // 有人从一个队形走到下一个：都没动过的作品，图上没有线、圈和尾巴。
  const walks = timeline.some((block, index) => index > 0 && block.dancers.some((dancer) => !dancer.unidentified && drawn(dancer.id) &&
    timeline[index - 1].dancers.some((was) => !was.unidentified && was.id === dancer.id && Math.hypot(was.x - dancer.x, was.y - dancer.y) >= MOVE_EPSILON)));
  // 只看一个人时，第一张卡上他也算上场（小图同一个规矩，见 MiniFormationStage）。
  const enters = timeline.some((block, index) => (index > 0 || focusId !== null) && summarizeCastChange(timeline[index - 1]?.dancers ?? [], block.dancers).entered.some(drawn));
  // 真实走位里有没有看得清的一段：全是推算的就没有实线。
  const solid = sync && walks && realPaths && [...(trajectories?.values() ?? [])].some((paths) => [...paths.values()].some((path) => !path.fallback && path.activePoints?.some((point) => point.kind === "seen")));
  const kinds = legendTrackKinds(timeline, { realPaths, trajectories });
  const stage: Array<[string, ReactNode, string]> = [[
    "sides",
    <Sample key="s">
      <SvgText x="9" y="15" fontSize="12" fontWeight="700" fill={STUDIO_COLORS.text} textAnchor="middle">{initial(tx("左"))}</SvgText>
      <SvgText x="31" y="15" fontSize="12" fontWeight="700" fill={STUDIO_COLORS.text} textAnchor="middle">{initial(tx("右"))}</SvgText>
      <Line x1="4" x2="36" y1="23" y2="23" stroke={STAGE_COLORS.front} strokeWidth="2" strokeLinecap="round" />
    </Sample>,
    mirrored ? tx("亮线那边是观众。现在开着镜像，左右和从观众看过去的相反。") : tx("亮线那边是观众，左右是从观众看过去的左右。开了镜像就反过来。"),
  ]];
  if (sync) {
    stage.push(["wing",
      <Sample key="s">
        <Rect x="2" y="3" width="36" height="22" fill={STAGE_COLORS.floor} stroke={STAGE_COLORS.front} strokeWidth="0.8" />
        <Rect x="2" y="3" width="9" height="22" fill={STUDIO_COLORS.outline} />
        <Rect x="29" y="3" width="9" height="22" fill={STUDIO_COLORS.outline} />
      </Sample>, tx("两边稍亮的窄条是侧幕。")]);
    if (solid) stage.push(["solid", <Sample key="s"><Line x1="4" x2="36" y1="14" y2="14" stroke={ROUTE} strokeWidth="2.4" strokeLinecap="round" /></Sample>,
      tx("实线：视频里看到他这样走。")]);
    if (walks) {
      stage.push(["dashed", <Sample key="s"><Line x1="4" x2="36" y1="14" y2="14" stroke={ROUTE} strokeWidth="1.8" strokeDasharray="4 3.4" /></Sample>,
        realPaths ? tx("虚线：这一段被挡住了或看不准，路线是估的。") : tx("虚线：从现在的位置直着连到下一个位置，不是他实际走的路。")]);
      stage.push(["target",
        <Sample key="s">
          <Circle cx="18" cy="16" r="8" fill="none" stroke={ROUTE} strokeWidth="1.8" />
          <Circle cx="27" cy="8" r="5" fill={STUDIO_COLORS.background} stroke={ROUTE} strokeWidth="1" />
          <SvgText x="27" y="10.8" fontSize="7.5" fontWeight="700" fill={STUDIO_COLORS.text} textAnchor="middle">3</SvgText>
        </Sample>, tx("空心圈：这个编号的人要走到这里。线和圈同一个颜色的是同一个人，和衣服颜色没关系。")]);
      if (fullPaths) stage.push(["ahead",
        <Sample key="s"><G opacity={AHEAD_STRENGTH}>
          <Line x1="3" x2="19" y1="14" y2="14" stroke={ROUTE} strokeWidth="2.4" strokeLinecap="round" />
          <Circle cx="28" cy="14" r="8" fill="none" stroke={ROUTE} strokeWidth="1.8" />
        </G></Sample>, tx("淡的线和圈：还没开始走，是接下来那一段要走的路。")]);
    }
    stage.push(["focus", <Sample key="s"><Dot x={11} mark="1" opacity={LOST_OPACITY} /><Dot x={29} mark="2" /></Sample>,
      tx("点台上的人，只看他：站着时写他几点走、去哪。点空白处恢复。")]);
  } else {
    if (walks && focusId !== null) stage.push(["from",
      <Sample key="s">
        <Line x1="10" x2="24" y1="14" y2="14" stroke={ROUTE} strokeWidth="1.8" strokeDasharray="3.4 2.6" />
        <Circle cx="7" cy="14" r="5" fill="none" stroke={ROUTE} strokeWidth="1.6" />
        <Dot x={30} />
      </Sample>, tx("虚线连着的空心圈：他上一个队形站在那里。")]);
    else if (walks) stage.push(["tail",
      <Sample key="s"><Line x1="6" x2="20" y1="14" y2="14" stroke={ROUTE} strokeWidth="3" strokeLinecap="round" /><Dot x={27} /></Sample>,
      // 刚上场的人也没有尾巴：以前照「没有尾巴就是没动」看，会以为他一直站在这里（盲审第十轮 2.11）。
      enters ? tx("圆点后面的短尾巴：他从那边走过来。没有尾巴、外面也没有圈，就是没动。") : tx("圆点后面的短尾巴：他从那边走过来。没有尾巴就是没动。")]);
    if (enters) stage.push(["enter",
      <Sample key="s"><Circle cx="20" cy="14" r={7 * ENTER_RING_RATIO} fill="none" stroke={ROUTE} strokeWidth="1.6" /><Dot /></Sample>,
      tx("圆点外面多一圈：他这时刚上场。")]);
    if (timeline.some((block) => block.needsReview)) stage.push(["review",
      <Text key="s" style={[styles.sample, styles.question]}>?</Text>, tx("队形名后面的「?」：识别得没把握，还等你确认。")]);
    if (pendingMoves?.size) stage.push(["move-review",
      <Text key="s" style={[styles.sample, styles.question]}>?</Text>, tx("换位说明后面的「?」：走到这个队形的那段过渡还等你确认。")]);
  }
  if (some((dancer) => dancer.trackingState === "lost" && !dancer.unidentified)) stage.push(["lost", <Sample key="s"><Dot opacity={LOST_OPACITY} /></Sample>,
    tx("半透明的人：这一段没认出他，先放在上次的位置。")]);
  if (some((dancer) => dancer.unidentified === true)) stage.push(["unknown", <Sample key="s"><Dot mark="?" colour={UNIDENTIFIED_DANCER_COLOR} /></Sample>,
    tx("灰色的「?」：有人站在这里，还不知道是几号。")]);
  // 小图上不画这个圈。
  if (sync && some((dancer) => dancer.depthUncertain === true)) stage.push(["ring",
    <Sample key="s"><Dot /><Circle cx="20" cy="14" r="12" fill="none" stroke={DEPTH_RING_COLOR} strokeWidth="1.4" strokeDasharray="3 2.4" /></Sample>,
    tx("橙色虚线圈：这个人的位置没把握，可能站偏了。")]);
  if (tidied) stage.push(["tidied",
    <Sample key="s">{[8, 20, 32].map((x) => <Circle key={x} cx={x} cy="14" r="4" fill={BLUE} />)}</Sample>,
    tx("识别出的队形会摆整齐：左右对称、间距相等。想看原来的，打开「原始站位」。")]);

  const track: typeof stage = [];
  if (!sync && timeline.length > 0) track.push(["number", <Text key="s" style={[styles.sample, styles.number]}>3</Text>, tx("上面的数字：第几个队形，和小图上的一样。")]);
  if (timeline.some((block) => !block.estimated && !block.needsReview)) track.push(["hold", <Bar key="s" look={TRACK_SWATCH.hold} />, tx("蓝色块：站定的队形。")]);
  if (timeline.some((block) => block.estimated)) track.push(["estimated", <Bar key="s" look={TRACK_SWATCH.estimated} />, tx("暗蓝色块：手工摆的队形，站多久是按时间推算的。")]);
  if (timeline.some((block) => block.needsReview)) track.push(["pending", <Bar key="s" look={TRACK_SWATCH.review} />, tx("黄色块：等你确认的队形。")]);
  if (timeline.length > 1) track.push(["move", <Bar key="s" look={TRACK_SWATCH.move} />, tx("蓝色细线：正在换位。")]);
  if (pendingMoves?.size) track.push(["move-pending", <Bar key="s" look={TRACK_SWATCH.moveReview} />, tx("黄色细线：这段过渡还等你确认。")]);
  if (kinds.still) track.push(["still", <Bar key="s" look={TRACK_SWATCH.still} />, tx("灰色细线：这几秒没人在走。")]);
  if (kinds.gap) track.push(["gap", <Bar key="s" look={TRACK_SWATCH.gap} />, tx("空着的地方：没有识别到站定的队形。")]);
  return { stage, track };
}

export default function StageHelpSheet({ visible, onClose, ...props }: StageHelpProps & { visible: boolean; onClose: () => void }) {
  const { height } = useWindowDimensions();
  const { stage, track } = useMemo(() => (visible ? stageHelp(props) : { stage: [], track: [] }),
    [visible, props.page, props.timeline, props.mirrored, props.tidied, props.realPaths, props.fullPaths, props.trajectories, props.focusId, props.pendingMoves]);
  // 小手机上正好露出整五条、下面就是「知道了」，看着像只有五条（盲审第九轮合并后复查）：没滑到底时，底边写一句下面还有。
  const box = useRef({ view: 0, content: 0, y: 0 });
  const [more, setMore] = useState(false);
  // 关上就从头量起：再打开时又在最上面，不能还当它滑到了底。
  useEffect(() => { if (!visible) { box.current = { view: 0, content: 0, y: 0 }; setMore(false); } }, [visible]);
  const measured = (part: Partial<typeof box.current>) => {
    Object.assign(box.current, part);
    const { view, content, y } = box.current;
    setMore(view > 0 && content - y - view > STUDIO_SPACE.sm);
  };
  const row = ([key, sample, words]: (typeof stage)[number]) => (
    <View key={key} testID={`stage-help-${key}`} style={styles.row}>
      {sample}
      <Text style={styles.words}>{words}</Text>
    </View>
  );
  return (
    <BottomSheet visible={visible} title={props.page === "sync" ? tx("怎么看队形图") : tx("怎么看一览")} onCancel={onClose}>
      {/* 连标题和按钮一共占窗口的六成左右，后面的舞台还露着一截（小手机上多占一点）；再多就在里面滚动。 */}
      <View>
        <ScrollView style={{ maxHeight: Math.max(180, Math.min(300, height - 330), Math.round(height * 0.6) - 150) }} contentContainerStyle={styles.list}
          onLayout={(event) => measured({ view: event.nativeEvent.layout.height })} onContentSizeChange={(_width, content) => measured({ content })}
          onScroll={(event) => measured({ y: event.nativeEvent.contentOffset.y })} scrollEventThrottle={32}>
          {stage.map(row)}
          {track.length > 0 ? <Text accessibilityRole="header" style={styles.group}>{tx("时间条")}</Text> : null}
          {track.map(row)}
        </ScrollView>
        {more ? (
          <View testID="stage-help-more" pointerEvents="none" aria-hidden style={styles.more}>
            <Feather name="chevron-down" size={14} color={STUDIO_COLORS.muted} /><Text style={styles.moreText}>{tx("往下滑还有")}</Text>
          </View>
        ) : null}
      </View>
      <Button label={tx("知道了")} accessibilityLabel={tx("关闭说明")} onPress={onClose} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: { gap: STUDIO_SPACE.sm, paddingBottom: STUDIO_SPACE.xs },
  more: { position: "absolute", left: 0, right: 0, bottom: 0, height: 28, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: STUDIO_COLORS.surface },
  moreText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption },
  row: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm },
  sample: { width: 40, height: 28 },
  words: { flex: 1, minWidth: 0, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, lineHeight: 21 },
  group: { marginTop: STUDIO_SPACE.xs, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.strong },
  question: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.subheading, lineHeight: 28, fontWeight: STUDIO_WEIGHT.strong, textAlign: "center" },
  number: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, lineHeight: 28, fontWeight: STUDIO_WEIGHT.strong, textAlign: "center" },
  // 时间条的一小段：底色和高度同时间条，色块画在中间。
  barSample: { width: 40, height: 18, justifyContent: "center", borderRadius: 6, overflow: "hidden", backgroundColor: STUDIO_COLORS.raised },
  bar: { width: 28, height: 18, alignSelf: "center" },
});
