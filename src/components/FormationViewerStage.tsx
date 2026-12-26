import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { G } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STAGE_COLORS, STUDIO_COLORS, STUDIO_RADIUS, STUDIO_TYPE, STUDIO_WEIGHT } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import FormationStageBackdrop, { STAGE_FRONT_LINE_FROM_BOTTOM } from "./FormationStageBackdrop";
import { tx } from "../i18n/tx";
import { unidentifiedHitAt } from "../cv/viewOptions";
import { backToFront } from "../cv/viewOptions";
import { cardZoom, thumbnailZoom, viewerInset, viewerMarkerScale, zoomedSpots } from "./stageMarks";
import { pressPoint } from "../utils/pressPoint";

interface FormationViewerStageProps {
  dancers: FormationDancer[];
  /** 要标出来的编号（复核页「几号是谁」里选中的人）。 */
  highlightIds?: number[];
  /** 舞台边长（点）。用来把圆点和编号放大到看得清，也用来算点中了谁；不给就按画布比例画。 */
  side?: number;
  /** 小图（首页项目卡）：只有地面和圆点，没有字、没有边框。 */
  compact?: boolean;
  /** 点到"?"位（没认出来的人）时调用；不给时舞台只读（cards-snap 设计稿第六节）。 */
  onPressUnidentified?: () => void;
}

/** 小图（首页项目卡）里，舞台坐标的 0 和 100 离画布边的距离（画布单位）。小图上只有圆点。 */
const COMPACT_INSET = 6;

/** 舞台不到这么大时不写「舞台后方」：和橙圈的说明挤在一起，还会盖住后排的人。 */
const LABEL_MIN_SIDE = 200;
/** 「观众」写在人下面，小一点的舞台也写：最小的手机上检查页那张约 180 点，以前看不出哪边是前（盲审第十轮 5.4）。 */
const FRONT_LABEL_MIN_SIDE = 160;
/** 舞台不到这么大时，橙圈的说明用短的写法。 */
const FULL_LEGEND_MIN_SIDE = 240;
/** 「观众」的行高，和它两边各留给前沿线的空（点）。 */
const FRONT_LABEL_LINE_HEIGHT = 16;
const FRONT_LABEL_GAP = 6;

/** 还没量到实际宽度时先估一个：汉字一个字宽，其它半个字多一点。 */
function estimatedLabelWidth(text: string): number {
  let width = 0;
  for (const char of text) width += char.charCodeAt(0) > 0x2e7f ? STUDIO_TYPE.caption : STUDIO_TYPE.caption * 0.58;
  return width;
}

export default function FormationViewerStage({ dancers, highlightIds, side = 0, compact = false, onPressUnidentified }: FormationViewerStageProps) {
  const scale = viewerMarkerScale(side);
  const zoom = compact ? cardZoom(dancers, thumbnailZoom([dancers])) : 1;
  const highlighted = (dancer: FormationDancer) => !dancer.unidentified && (highlightIds?.includes(dancer.id) ?? false);
  const drawn = backToFront(compact ? zoomedSpots(dancers, zoom) : dancers, highlighted);
  const inset = compact ? COMPACT_INSET : viewerInset(side);
  const labels = !compact && (side === 0 || side >= LABEL_MIN_SIDE);
  const frontLabel = !compact && (side === 0 || side >= FRONT_LABEL_MIN_SIDE);
  // 「观众」写在前沿线上，线在字那里断开：以前字贴着底边写，舞台 240–480 点宽时线正好从字中间划过去（盲审第四轮 2.12 / 4.8）。
  const frontText = tx("观众");
  const [measured, setMeasured] = useState({ side: 0, label: 0 });
  const stageSide = measured.side || side;
  const frontGap = frontLabel && stageSide > 0
    ? Math.min(60, ((measured.label || estimatedLabelWidth(frontText)) + FRONT_LABEL_GAP * 2) / stageSide * 100) : 0;
  const unknown = onPressUnidentified ? dancers.filter((dancer) => dancer.unidentified) : [];
  const handlePress = (event: GestureResponderEvent) => {
    const point = pressPoint(event);
    if (onPressUnidentified && point && unidentifiedHitAt(unknown, point.x, point.y, side, inset)) onPressUnidentified();
  };
  const stage = (
    <View style={[styles.wrapper, compact && styles.compact]}
      onLayout={frontLabel ? (event) => { const width = event.nativeEvent.layout.width; setMeasured((current) => Math.abs(current.side - width) < 1 ? current : { ...current, side: width }); } : undefined}>
      {/* 只有地面裁成圆角；人在它上面，角落里的人写在下面的名字不被圆角切掉。 */}
      <View pointerEvents="none" style={[styles.floor, compact && styles.floorCompact]}>
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          <FormationStageBackdrop plain={compact} frontGap={frontGap} inset={inset} zoom={zoom} />
        </Svg>
      </View>
      {/* 写在地面上：站到前沿的人盖住字，不是字盖住人。 */}
      {frontLabel ? (
        <View pointerEvents="none" style={frontGap > 0 ? styles.frontOnLine : styles.frontRow}>
          <Text testID="viewer-stage-front-label" numberOfLines={1} style={styles.frontText}
            onLayout={(event) => { const width = event.nativeEvent.layout.width; setMeasured((current) => Math.abs(current.label - width) < 1 ? current : { ...current, label: width }); }}>
            {frontText}
          </Text>
        </View>
      ) : null}
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        {/* 人的位置整体往里收一点：站在舞台最边上、站进侧幕的人，圆点、圈和名字都完整，不被边框切掉。 */}
        <G transform={`translate(${inset} ${inset}) scale(${(100 - 2 * inset) / 100})`}>
          {drawn.map((dancer) => (
            // "?"位的 id 只是占位：选中某个编号时不能把"?"一起标出来（否则等于告诉用户"?"是几号）。
            <DancerMarker key={dancer.id} dancer={dancer} isSelected={highlighted(dancer)} scale={scale} compact={compact} />
          ))}
        </G>
      </Svg>
      {labels ? <Text pointerEvents="none" style={[styles.label, styles.back]}>{tx("舞台后方")}</Text> : null}
      {/* 橙圈是什么，和编辑页一样写在舞台框里：以前在检查页的队形名下面另占一行，那一行要留给舞台（盲审第十轮 1.5）。
          「舞台后方」在正中，窄的舞台上并排放不下，写在它下面一行。 */}
      {!compact && dancers.some((dancer) => dancer.depthUncertain && !dancer.unidentified) ? (
        <Text testID="viewer-stage-ring-legend" pointerEvents="none" numberOfLines={1} style={[styles.ringLegend, labels && styles.ringLegendBelow]}>
          {stageSide > 0 && stageSide < FULL_LEGEND_MIN_SIDE ? tx("虚线圈＝没把握") : tx("橙色虚线圈＝位置没把握")}
        </Text>
      ) : null}
      {dancers.length === 0 && !compact ? <View pointerEvents="none" style={styles.empty}><Text style={styles.emptyText}>{tx("此队形暂无舞者")}</Text></View> : null}
    </View>
  );
  if (unknown.length === 0) return stage;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("点\"?\"补点名")} onPress={handlePress}>
      {stage}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
    aspectRatio: 1,
    alignSelf: "center",
    maxWidth: 760,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
  },
  // 在 1 点宽的边框里面：圆角小 1。
  floor: { ...StyleSheet.absoluteFill, borderRadius: STUDIO_RADIUS.compact - 1, backgroundColor: STAGE_COLORS.floor, overflow: "hidden" },
  floorCompact: { borderRadius: STUDIO_RADIUS.small },
  compact: { borderWidth: 0, borderRadius: STUDIO_RADIUS.small },
  label: { position: "absolute", left: 0, right: 0, textAlign: "center", color: STAGE_COLORS.label, fontSize: STUDIO_TYPE.caption, fontWeight: STUDIO_WEIGHT.medium },
  back: { top: 6 },
  ringLegend: { position: "absolute", top: 5, right: 10, color: STAGE_COLORS.uncertain, fontSize: STUDIO_TYPE.caption, fontWeight: STUDIO_WEIGHT.medium },
  ringLegendBelow: { top: 24 },
  // 字的正中对在前沿线上（线离底边 5%）；量不到舞台多大时（side 没给、也还没排版）先照旧贴着底边。
  frontOnLine: { position: "absolute", left: 0, right: 0, bottom: `${STAGE_FRONT_LINE_FROM_BOTTOM}%`, marginBottom: -FRONT_LABEL_LINE_HEIGHT / 2, alignItems: "center" },
  frontRow: { position: "absolute", left: 0, right: 0, bottom: 8, alignItems: "center" },
  frontText: { color: STAGE_COLORS.label, fontSize: STUDIO_TYPE.caption, lineHeight: FRONT_LABEL_LINE_HEIGHT, fontWeight: STUDIO_WEIGHT.medium },
  empty: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  emptyText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label },
});
