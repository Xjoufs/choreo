import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_MOTION, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import type { NativePoseFrameDetection } from "../../types/nativePose";
import type { VideoRect } from "../../types/video";
import { easeMove } from "../motion/easings";
import { useReducedMotion } from "../motion/useReducedMotion";
import { REVIEW_TAG_SIZE, planTagSides, reviewTagPositions, type ReviewVideoLabel, type TagSide } from "./reviewVideoOverlay";

/** 画面停住这么久（毫秒）才算停下来看。拖时间条时手指会停一下又走，每停一下就重挑一次的话牌子又来回跳。 */
const STILL_MS = 250;
/** 一步跨过这么多秒是跳到了别处：牌子直接画在该在的地方，不滑过去。 */
const JUMP_SECONDS = 0.6;

/** 画面是不是停住了，正在看这一刻。 */
function useStill(time: number, playing: boolean): boolean {
  const [stillAt, setStillAt] = useState<number | null>(playing ? null : time);
  useEffect(() => {
    if (playing) { setStillAt(null); return undefined; }
    const timer = setTimeout(() => setStillAt(time), STILL_MS);
    return () => clearTimeout(timer);
  }, [time, playing]);
  return !playing && stillAt === time;
}

/**
 * 视频上每个人的编号牌。贴脚下还是贴头顶按整段视频事先定好（planTagSides）；真的要换边时沿着这个人滑过去，
 * 看得出还是他那一块（盲审第九轮 3.15：以前一下子出现在另一头，像是号码换了人）。
 */
export default function ReviewPersonOverlay({ labels, videoRect, time, playing, frames }: {
  labels: ReviewVideoLabel[];
  videoRect: VideoRect | null;
  /** 视频现在的时刻，和是不是正在放。 */
  time: number;
  playing: boolean;
  /** 编号是照哪一份逐帧结果画的。 */
  frames?: readonly NativePoseFrameDetection[];
}) {
  const still = useStill(time, playing);
  const reduceMotion = useReducedMotion();
  const sidesAt = useMemo(() => (frames && videoRect ? planTagSides(frames, videoRect) : null), [frames, videoRect]);
  const spots = videoRect ? reviewTagPositions(labels, videoRect, sidesAt?.(time, still)) : [];
  /** 每块牌子现在画在哪一头：1 是脚下，0 是头顶，中间是正在滑。 */
  const ends = useRef(new Map<string, Animated.Value>()).current;
  const drawn = useRef<{ time: number; frames: typeof frames; sides: Map<string, TagSide> }>({ time, frames, sides: new Map() });
  const endOf = (trackId: string, side: TagSide) => {
    let end = ends.get(trackId);
    if (!end) { end = new Animated.Value(side === "feet" ? 1 : 0); ends.set(trackId, end); }
    return end;
  };

  // 排版落定、画出来之前：要滑的从原来那一头起步，不滑的直接摆好，都不会先闪一下。
  useLayoutEffect(() => {
    const last = drawn.current;
    const jumped = reduceMotion || last.frames !== frames || Math.abs(time - last.time) > JUMP_SECONDS;
    const sides = new Map(spots.map((spot, index) => [labels[index].trackId, spot.side]));
    sides.forEach((side, trackId) => {
      const before = last.sides.get(trackId);
      if (before === side) return;
      const end = endOf(trackId, side);
      const toValue = side === "feet" ? 1 : 0;
      if (before && !jumped) Animated.timing(end, { toValue, duration: STUDIO_MOTION.base, easing: easeMove, useNativeDriver: false }).start();
      else { end.stopAnimation(); end.setValue(toValue); }
    });
    drawn.current = { time, frames, sides };
  });
  useEffect(() => () => ends.forEach((end) => end.stopAnimation()), [ends]);

  if (spots.length === 0) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {labels.map((label, index) => {
        const { left, top, side, travel } = spots[index];
        const translateY = endOf(label.trackId, side).interpolate({ inputRange: [0, 1], outputRange: side === "feet" ? [-travel, 0] : [0, travel] });
        return (
          <Animated.View
            key={`${label.trackId}-${label.dancerId}`}
            // 选中的编号放大一圈。
            style={[styles.label, { left, top, transform: [{ translateY }, { scale: label.highlighted ? 1.35 : 1 }] }, label.highlighted && styles.labelPicked]}
          >
            <Text allowFontScaling={false} numberOfLines={1} style={[styles.text, label.highlighted && styles.textPicked]}>{label.text ?? label.dancerId}</Text>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    position: "absolute",
    // 10–15 号两位数：最小宽度不变，按字撑开（设计稿 R-16）。
    minWidth: REVIEW_TAG_SIZE,
    height: REVIEW_TAG_SIZE,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.onAccent,
    borderRadius: REVIEW_TAG_SIZE / 2,
    backgroundColor: STUDIO_COLORS.accentFill,
    zIndex: 18,
  },
  // 选中的编号：白底蓝字（再放大一圈），在一排蓝牌子里一眼找得到。不用黄色：黄色只表示「待确认」。
  labelPicked: { backgroundColor: STUDIO_COLORS.onAccent, borderColor: STUDIO_COLORS.accentFill, borderWidth: 2, zIndex: 19 },
  textPicked: { color: STUDIO_COLORS.accentFill },
  text: {
    color: STUDIO_COLORS.onAccent,
    fontSize: STUDIO_TYPE.caption,
    lineHeight: 14,
    fontWeight: STUDIO_WEIGHT.strong,
    fontVariant: ["tabular-nums"],
  },
});
