import { useMemo, useRef, useState } from "react";
import { Image, PanResponder, StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";
import Svg, { Line, Polygon } from "react-native-svg";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TYPE } from "../../constants/theme";
import { boxInMirror, extendLine, mirrorCoversMost, mirrorSideTooThin, type NormalizedBox } from "../../cv/mirrorExclusion";
import { mirrorSidePolygon } from "./mirrorShadeGeometry";
import { tx } from "../../i18n/tx";
import type { MirrorExclusion } from "../../types";
import PressableScale from "../motion/PressableScale";

type Point = { x: number; y: number };

/** 拖得比这个短（点）不算一条线：轻点一下不该生成一条随便朝哪的线（新视频适配设计稿第七节）。 */
export const MIRROR_MIN_DRAG_POINTS = 20;

/** 镜子那一侧的灰色斜纹层（点名画面、划线时共用）。画面坐标 0–1。 */
export function MirrorShade({ mirror }: { mirror: MirrorExclusion }) {
  const polygon = mirrorSidePolygon(mirror);
  const ends = extendLine(mirror.a, mirror.b);
  if (polygon.length < 3 || !ends) return null;
  return (
    <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox="0 0 1 1" preserveAspectRatio="none">
      <Polygon points={polygon.map((p) => `${p.x},${p.y}`).join(" ")} fill="rgba(60,64,72,0.55)" />
      <Line x1={ends[0].x} y1={ends[0].y} x2={ends[1].x} y2={ends[1].y} stroke="#FFFFFF" strokeWidth={0.006} strokeDasharray="0.02 0.012" />
    </Svg>
  );
}

export interface MirrorLineEditorProps {
  imageUri: string | null;
  imageSize: { width: number; height: number };
  boxes: NormalizedBox[];
  /** 已经划过的线：再进来改时用。 */
  current: MirrorExclusion | null;
  onUse: (mirror: MirrorExclusion) => void;
  onCancel: () => void;
  /** 已有线时才给：「清除镜子线」。 */
  onClear?: () => void;
  /** 拖线时停住外层滚动（和点名画面同一个开关）。 */
  onGestureActive?: (active: boolean) => void;
  /** 和点名画面同一个限高：进出划镜子线时画面不变大小。 */
  maxHeight?: number;
}

/**
 * 划镜子线（新视频适配设计稿第四、七节）：全景画面上拖出一条线 → 点镜子在哪一边 → 「用这条线」。
 * 拖线时整块画框接手触摸、外层不滚；任意方向都能划，线自动延长贯穿画面；确认前点另一边直接换边。
 */
export default function MirrorLineEditor({ imageUri, imageSize, boxes, current, onUse, onCancel, onClear, onGestureActive, maxHeight }: MirrorLineEditorProps) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [line, setLine] = useState<{ a: Point; b: Point } | null>(current ? { a: current.a, b: current.b } : null);
  const [drag, setDrag] = useState<{ a: Point; b: Point } | null>(null);
  const [sidePoint, setSidePoint] = useState<Point | null>(current ? current.sidePoint : null);
  const [hint, setHint] = useState<string | null>(null);
  const aspectRatio = imageSize.width > 0 && imageSize.height > 0 ? imageSize.width / imageSize.height : 16 / 9;
  const live = useRef({ layout, line, onGestureActive });
  live.current = { layout, line, onGestureActive };
  const start = useRef<{ page: Point; at: Point } | null>(null);

  const responder = useMemo(() => {
    const toImage = (event: GestureResponderEvent, from: { page: Point; at: Point }): Point => {
      const { width, height } = live.current.layout;
      const x = from.at.x + (event.nativeEvent.pageX - from.page.x);
      const y = from.at.y + (event.nativeEvent.pageY - from.page.y);
      return { x: Math.min(1, Math.max(0, x / width)), y: Math.min(1, Math.max(0, y / height)) };
    };
    const finish = () => { start.current = null; live.current.onGestureActive?.(false); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // 划线时不把手指让给外层滚动。
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        const { pageX, pageY, locationX, locationY } = event.nativeEvent;
        start.current = { page: { x: pageX, y: pageY }, at: { x: locationX, y: locationY } };
        live.current.onGestureActive?.(true);
      },
      onPanResponderMove: (event) => {
        const from = start.current;
        if (!from || live.current.line) return;
        const a = { x: from.at.x / live.current.layout.width, y: from.at.y / live.current.layout.height };
        setDrag({ a, b: toImage(event, from) });
      },
      onPanResponderRelease: (event) => {
        const from = start.current;
        const { width, height } = live.current.layout;
        finish();
        if (!from || !(width > 0) || !(height > 0)) return;
        const moved = Math.hypot(event.nativeEvent.pageX - from.page.x, event.nativeEvent.pageY - from.page.y);
        const tap = { x: from.at.x / width, y: from.at.y / height };
        if (live.current.line) {
          // 已经有线：轻点哪一边，镜子就在哪一边（点另一边即换边）。
          if (moved < MIRROR_MIN_DRAG_POINTS) { setSidePoint(tap); setHint(null); }
          return;
        }
        setDrag(null);
        if (moved < MIRROR_MIN_DRAG_POINTS) { setHint(tx("拖出一条长一点的线")); return; }
        const end = toImage(event, from);
        if (!extendLine(tap, end)) { setHint(tx("拖出一条长一点的线")); return; }
        setLine({ a: tap, b: end });
        setHint(null);
      },
      onPanResponderTerminate: () => { finish(); setDrag(null); },
    });
  }, []);

  const mirror: MirrorExclusion | null = line && sidePoint ? { a: line.a, b: line.b, sidePoint } : null;
  const thin = mirror ? mirrorSideTooThin(mirror) : false;
  const coversMost = mirror ? mirrorCoversMost(boxes, mirror) : false;
  const shown = drag ?? line;
  const ends = shown ? extendLine(shown.a, shown.b) : null;
  const prompt = !line ? tx("沿着镜子边缘拖出一条线。")
    : !sidePoint ? tx("再点一下镜子在哪一边。")
    : tx("灰色这边不算人，确认后继续点名。");

  return (
    <View style={styles.block}>
      {/* 写在画面上面、不占高度：进出划线时画面都在原处不动。上面那块地方是点名页收起来的说明和编号留出来的。 */}
      <View pointerEvents="none" style={styles.heading}>
        <Text accessibilityRole="header" style={styles.title}>{current ? tx("改镜子线") : tx("标镜子")}</Text>
      </View>
      <View
        style={[styles.frame, { aspectRatio }, maxHeight ? { maxWidth: Math.round(maxHeight * aspectRatio) } : null]}
        onLayout={(event: LayoutChangeEvent) => setLayout(event.nativeEvent.layout)}
        accessible
        accessibilityLabel={tx("划镜子线的画面")}
        {...responder.panHandlers}
      >
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {imageUri ? <Image source={{ uri: imageUri }} style={StyleSheet.absoluteFill} resizeMode="stretch" /> : null}
          {boxes.map((box, index) => {
            const gray = mirror ? boxInMirror(box, mirror) : false;
            return (
              <View key={`box-${index}`} style={[styles.box, gray && styles.boxMirror, {
                left: `${box.x1 * 100}%`, top: `${box.y1 * 100}%`,
                width: `${Math.max(0, box.x2 - box.x1) * 100}%`, height: `${Math.max(0, box.y2 - box.y1) * 100}%`,
              }]} />
            );
          })}
          {mirror ? <MirrorShade mirror={mirror} /> : ends ? (
            <Svg style={StyleSheet.absoluteFill} viewBox="0 0 1 1" preserveAspectRatio="none">
              <Line x1={ends[0].x} y1={ends[0].y} x2={ends[1].x} y2={ends[1].y} stroke="#FFFFFF" strokeWidth={0.006} strokeDasharray="0.02 0.012" />
            </Svg>
          ) : null}
        </View>
      </View>
      {/* 现在该做什么写在画面下面、按钮上面：「标镜子」在画面下面，小屏上要往下滚才点得到，写在画面上面就在屏幕外了。 */}
      <Text accessibilityLiveRegion="polite" style={styles.prompt}>{prompt}</Text>
      {hint ? <Text accessibilityRole="alert" style={styles.warning}>{hint}</Text> : null}
      {thin ? <Text accessibilityRole="alert" style={styles.warning}>{tx("镜子这一边太窄了，请沿着镜子边缘重划。")}</Text> : null}
      {coversMost && !thin ? <Text accessibilityRole="alert" style={styles.warning}>{tx("这边框住了画面里大部分人，是不是选反了？")}</Text> : null}
      <View style={styles.row}>
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("用这条线")} accessibilityState={{ disabled: !mirror || thin }}
          disabled={!mirror || thin} onPress={() => mirror && onUse(mirror)} style={[styles.primary, (!mirror || thin) && styles.disabled]}>
          <Text style={styles.primaryText}>{tx("用这条线")}</Text>
        </PressableScale>
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("重划")} disabled={!line}
          onPress={() => { setLine(null); setSidePoint(null); setHint(null); }} style={[styles.secondary, !line && styles.disabled]}>
          <Text style={styles.secondaryText}>{tx("重划")}</Text>
        </PressableScale>
        {/* 不写「取消」：那是取消整个点名的按钮的叫法，写一样的字会以为点过的人都没了（盲审第九轮 4.30）。 */}
        <PressableScale accessibilityRole="button" accessibilityLabel={current ? tx("不改了，回去点名") : tx("不画了，回去点名")} onPress={onCancel} style={styles.secondary}>
          <Text style={styles.secondaryText}>{current ? tx("不改了") : tx("不画了")}</Text>
        </PressableScale>
      </View>
      {onClear ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("清除镜子线")} onPress={onClear} style={styles.secondary}>
          <Text style={styles.secondaryText}>{tx("清除镜子线")}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: STUDIO_SPACE.sm },
  heading: { position: "absolute", left: 0, right: 0, bottom: "100%", paddingBottom: STUDIO_SPACE.sm },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  prompt: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: "700" },
  frame: { width: "100%", overflow: "hidden", borderRadius: STUDIO_RADIUS.control, backgroundColor: "#000" },
  box: { position: "absolute", borderWidth: 1, borderColor: "rgba(255,255,255,0.7)" },
  boxMirror: { borderStyle: "dashed", borderColor: "rgba(160,160,160,0.9)" },
  warning: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  row: { flexDirection: "row", gap: STUDIO_SPACE.xs, flexWrap: "wrap" },
  primary: { minHeight: 44, paddingHorizontal: STUDIO_SPACE.md, justifyContent: "center", borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.accent },
  primaryText: { color: "#FFFFFF", fontWeight: "800" },
  secondary: { minHeight: 44, paddingHorizontal: STUDIO_SPACE.md, justifyContent: "center", borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  secondaryText: { color: STUDIO_COLORS.text, fontWeight: "700" },
  disabled: { opacity: 0.35 },
});
