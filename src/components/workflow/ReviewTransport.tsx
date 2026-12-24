import { Feather } from "@expo/vector-icons";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE } from "../../constants/theme";
import { blockAtTime, type TimelineBlock } from "../../cv/formationTimeline";
import { useEditor } from "../../state/useEditor";
import { FormationTrack } from "../FormationMotionStage";
import { tx } from "../../i18n/tx";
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
  /** 读屏的"增加 / 减少"：下一个 / 上一个队形。 */
  onStep?: (direction: -1 | 1) => void;
}

/**
 * 复核页的播放条：播放键 + 全曲队形时间条。蓝色块是识别到的队形，深色空白是没有队形的时段；
 * 点一下或拖动就跳过去，漏掉的队形一眼看得出在哪。
 * 整个复核页只有这里和视频标签跟着播放头每秒刷新十次。
 */
export default function ReviewTransport({ timeline, duration, canPlay, timelineOnly = false, onPlayheadFormation, onStep }: ReviewTransportProps) {
  const { state: editor, dispatch } = useEditor();
  const time = editor.currentTime;
  const currentId = blockAtTime(timeline, time)?.formationId ?? null;
  useEffect(() => {
    if (currentId) onPlayheadFormation?.(currentId);
    // 只在播放头换了队形时通知；回调本身换了不重发。
  }, [currentId]);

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
