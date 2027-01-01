import { Feather } from "@expo/vector-icons";
import { useIsFocused } from "expo-router";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE } from "../../constants/theme";
import { blockAtTime, type TimelineBlock } from "../../cv/formationTimeline";
import { useEditor } from "../../state/useEditor";
import { FormationTrack } from "../FormationMotionStage";
import { tx } from "../../i18n/tx";
import type { ShapeFormationHint } from "../../types/nativePose";
import { nextPlaybackSpeed, playbackSpeedLabel, playbackSpeedText } from "../../utils/playbackSpeed";

export interface ReviewTransportProps {
  timeline: TimelineBlock[];
  duration: number;
  canPlay: boolean;
  /**
   * 手工 / 示例作品没有视频：不摆一个点不动的播放键和用不上的倍速（三轮盲审都有人以为「这个作品不能播放」）。
   * 只留时间条；看队形怎么换，由复核页底部的「播放队形」去编排谱。
   */
  timelineOnly?: boolean;
  /** 视频走到（或被拖到）另一个队形的时段时通知一次，复核页据此换下面的队形图。 */
  onPlayheadFormation?: (formationId: string) => void;
  /**
   * 正在等用户确认的队形（页面停在它上面、还待确认）。视频播到它站定段的最后一刻就停下，不带着页面走到下一个队形：
   * 以前接着播，页面悄悄换成后面的队形，这时点「正确」确认的是没看过的那个，要确认的这个还留着（盲审第五轮 4.7）。
   * 停下以后再点播放就接着往下走，和以前一样跟着换。
   */
  holdFormationId?: string | null;
  /** 在待确认队形的末尾停下时通知一次：哪个队形、停在哪一刻。 */
  onHeldAtEnd?: (formationId: string, time: number) => void;
  /** 读屏的"增加 / 减少"：下一个 / 上一个队形。 */
  onStep?: (direction: -1 | 1) => void;
  /** 时间条上哪几段换位画成待确认（见 FormationTrack）。 */
  pendingMoves?: ReadonlySet<string>;
  /** 形状队形标记（D10o）与选中的那条、点中标记的回调，原样交给 FormationTrack。 */
  shapeHints?: readonly ShapeFormationHint[];
  activeHintId?: string | null;
  onSelectShapeHint?: (hint: ShapeFormationHint) => void;
}

/** 这一次播放至少要在队形的站定段里走过这么久，才在末尾停：本来就从末尾起播的，是用户要接着往下看。 */
const HOLD_MIN_RUN_SECONDS = 0.4;
/** 两次时间更新隔得比这久是跳转，不是播过去的。 */
const PLAYBACK_STEP_SECONDS = 1;

/**
 * 复核页的播放条：播放键 + 全曲队形时间条。蓝色块是识别到的队形，深色空白是没有队形的时段；
 * 点一下或拖动就跳过去，漏掉的队形一眼看得出在哪。
 * 整个复核页只有这里和视频标签跟着播放头每秒刷新十次。
 */
export default function ReviewTransport({ timeline, duration, canPlay, timelineOnly = false, onPlayheadFormation, holdFormationId = null, onHeldAtEnd, onStep, pendingMoves, shapeHints, activeHintId, onSelectShapeHint }: ReviewTransportProps) {
  const { state: editor, dispatch } = useEditor();
  const time = editor.currentTime;
  const currentId = blockAtTime(timeline, time)?.formationId ?? null;
  /** 这一次播放是从哪一刻起的（点了播放，或者播着的时候跳到了别处）；没在播是 null。 */
  const playStart = useRef<number | null>(null);
  useEffect(() => {
    playStart.current = editor.isPlaying ? editor.currentTime : null;
  }, [editor.isPlaying, editor.seekRequestId]);
  const lastTime = useRef(time);
  const notifiedId = useRef<string | null>(null);
  /**
   * 这一页是不是正被看着。「跟视频看」盖在检查页上面时检查页还挂着，播放状态又是全 App 共用的：
   * 那一页在播的时候，这里不能替它在待确认队形的末尾停下（盲审第六轮 2.6 / 3.1 / 4.8：
   * 「一起播放」播到 0:12 自己停住，没有一句说明）。
   */
  const isFocused = useIsFocused();
  useEffect(() => {
    const before = lastTime.current;
    lastTime.current = time;
    const held = holdFormationId ? timeline.find((block) => block.formationId === holdFormationId) : undefined;
    // 最后一个队形后面没有别的队形可换，不用停。
    if (isFocused && held && held !== timeline[timeline.length - 1] && editor.isPlaying && playStart.current !== null &&
      playStart.current <= held.end - HOLD_MIN_RUN_SECONDS && before < held.end && time >= held.end && time - before < PLAYBACK_STEP_SECONDS) {
      dispatch({ type: "SET_PLAYING", payload: false });
      let stoppedAt = time;
      if (currentId !== held.formationId) {
        // 下一个队形紧接着开始时，播放头这一格已经在它的时段里：拨回这个队形的最后一刻，页面和视频都还是它。
        stoppedAt = Math.max(held.start, held.end - 0.05);
        lastTime.current = stoppedAt;
        dispatch({ type: "SET_CURRENT_TIME", payload: stoppedAt });
      }
      onHeldAtEnd?.(held.formationId, stoppedAt);
      return;
    }
    // 只在播放头换了队形时通知；回调本身换了不重发。
    if (currentId && currentId !== notifiedId.current) {
      notifiedId.current = currentId;
      onPlayheadFormation?.(currentId);
    }
  }, [time, currentId, editor.isPlaying]);

  const togglePlay = () => {
    if (!editor.isPlaying && duration > 0 && time >= duration - 0.2) {
      dispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    }
    dispatch({ type: "SET_PLAYING", payload: !editor.isPlaying });
  };

  return (
    <View style={styles.row}>
      {timelineOnly ? null : <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={editor.isPlaying ? tx("暂停视频") : tx("播放视频")}
        accessibilityState={{ disabled: !canPlay }}
        disabled={!canPlay}
        onPress={togglePlay}
        style={({ pressed }) => [styles.play, !canPlay && styles.disabled, pressed && styles.pressed]}
      >
        <Feather name={editor.isPlaying ? "pause" : "play"} size={20} color={STUDIO_COLORS.onAccent} />
      </Pressable>
      {/* 播放速度：看串号时慢放（设计稿 M-09）。暂停时只改设置，开始播放时才生效。 */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playbackSpeedLabel(editor.playbackSpeed)}
        onPress={() => dispatch({ type: "SET_PLAYBACK_SPEED", payload: nextPlaybackSpeed(editor.playbackSpeed) })}
        style={({ pressed }) => [styles.speed, pressed && styles.pressed]}
      >
        <Text style={styles.speedText}>{playbackSpeedText(editor.playbackSpeed)}</Text>
      </Pressable>
      </>}
      <View style={styles.track}>
        <FormationTrack
          timeline={timeline}
          duration={duration}
          time={time}
          onSeek={(target) => dispatch({ type: "SET_CURRENT_TIME", payload: target })}
          onStep={onStep}
          pendingMoves={pendingMoves}
          shapeHints={shapeHints}
          activeHintId={activeHintId}
          onSelectShapeHint={onSelectShapeHint}
          label={timelineOnly ? tx("队形时间条") : tx("视频与队形时间条")}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm },
  play: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  track: { flex: 1, paddingTop: 12 },
  speed: { minWidth: 44, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 6, borderRadius: 22, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  speedText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  disabled: { opacity: 0.38 },
  pressed: { opacity: 0.74 },
});
