import { useRef, useState } from "react";
import { StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";

import { trackPointerX, trackTimeAt } from "../../cv/formationTimeline";
import { tx } from "../../i18n/tx";

interface CompactScrubberProps {
  time: number;
  duration: number;
  onSeek: (time: number) => void;
}

/**
 * 小播放条上的进度条：点一下或按住拖动，视频跳到那个时刻。
 * 编辑页的参考视频以前只有播放键，要到某一刻只能播放后掐着暂停（2026-11-24 盲审）。
 * 触摸区 24pt 高，看得见的只是中间一条细线；自己不占排版高度，由外面决定叠在哪里。
 */
export default function CompactScrubber({ time, duration, onSeek }: CompactScrubberProps) {
  const [width, setWidth] = useState(0);
  // RN 0.88 新架构和网页上 ref 都有 getBoundingClientRect；网页的指针事件没有 locationX，要靠它换算。
  const track = useRef<any>(null);
  const seekTo = (event: GestureResponderEvent) => {
    const x = trackPointerX(event.nativeEvent as { locationX?: number; clientX?: number }, track.current?.getBoundingClientRect?.().left);
    const target = trackTimeAt(x, width, duration);
    if (target !== null) onSeek(Math.round(target * 100) / 100);
  };
  const played = duration > 0 ? Math.max(0, Math.min(1, time / duration)) : 0;
  return (
    <View
      ref={track}
      testID="compact-video-scrubber"
      accessibilityRole="adjustable"
      accessibilityLabel={tx("视频进度，点一下或拖动跳到那个时刻")}
      accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(time) }}
      style={styles.touch}
      onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={seekTo}
      onResponderMove={seekTo}
    >
      <View pointerEvents="none" style={styles.line}>
        <View style={[styles.played, { width: `${played * 100}%` }]} />
      </View>
      <View pointerEvents="none" style={[styles.knob, { left: `${played * 100}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  // 可拖的高度 36pt（iOS 上子视图的 hitSlop 出不了父视图，所以直接把这一层做高；审查 C-13、D-05）。
  touch: { height: 36, justifyContent: "center" },
  line: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.28)", overflow: "hidden" },
  played: { height: 4, backgroundColor: "#2F80ED" },
  knob: { position: "absolute", top: 12, width: 12, height: 12, marginLeft: -6, borderRadius: 6, backgroundColor: "#FFFFFF" },
});
