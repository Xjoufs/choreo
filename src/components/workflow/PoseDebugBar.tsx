import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useEffect, useRef, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE } from "../../constants/theme";
import { isPoseDebugEnabled, readPoseDebugSnapshot } from "../../native/ChoreoPose";
import { formatPoseDebugLine, poseDebugFilePath } from "../../native/poseDebugFormat";
import { tx } from "../../i18n/tx";
import { describeShareError } from "../../text/shareErrorText";

const POLL_MS = 500;

/**
 * Temporary Core ML verification strip (EXPO_PUBLIC_CHOREO_DEBUG=1 only): one
 * scrollable monospace line plus an export button that shares debug-pose.json.
 */
export default function PoseDebugBar() {
  if (!isPoseDebugEnabled()) return null;
  return <PoseDebugBarInner />;
}

function PoseDebugBarInner() {
  const [line, setLine] = useState(() => safeFormat());
  const snapshotRef = useRef<unknown>(null);

  useEffect(() => {
    const timer = setInterval(() => {
      const next = safeFormat(snapshotRef);
      setLine((previous) => (previous === next ? previous : next));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  const exportLog = async () => {
    try {
      const snapshot = readPoseDebugSnapshot();
      snapshotRef.current = snapshot;
      let uri = poseDebugFilePath(snapshot);
      if (!uri || !new File(uri).exists) {
        // 原生端还没写文件（例如没开始分析）：由 JS 写一份同名文件，内容为当前快照。
        const file = new File(Paths.cache, "debug-pose.json");
        file.create({ overwrite: true });
        await file.write(JSON.stringify(snapshot ?? {}, null, 2));
        uri = file.uri;
      }
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert(tx("调试日志"), tx("已保存到 {0}", uri));
        return;
      }
      await Sharing.shareAsync(uri, {
        dialogTitle: tx("导出调试日志"),
        mimeType: "application/json",
        UTI: "public.json",
      });
    } catch (error) {
      Alert.alert(tx("导出失败"), describeShareError(error));
    }
  };

  return (
    <View style={styles.bar}>
      <ScrollView horizontal style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <Text selectable numberOfLines={1} style={styles.text}>{line}</Text>
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("导出调试日志")}
        style={styles.button} onPress={() => void exportLog()}>
        <Text style={styles.buttonText}>{tx("导出调试日志")}</Text>
      </Pressable>
    </View>
  );
}

function safeFormat(ref?: { current: unknown }): string {
  try {
    const snapshot = readPoseDebugSnapshot();
    if (ref) ref.current = snapshot;
    return formatPoseDebugLine(snapshot);
  } catch (error) {
    return tx("调试：读取快照失败 {0}", error instanceof Error ? error.message : String(error));
  }
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.xs,
    paddingVertical: STUDIO_SPACE.xxs,
    backgroundColor: STUDIO_COLORS.raised,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: STUDIO_COLORS.hairline,
  },
  scroll: { flex: 1 },
  scrollContent: { alignItems: "center" },
  text: {
    color: STUDIO_COLORS.warning,
    fontSize: 11,
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
  },
  button: {
    paddingHorizontal: STUDIO_SPACE.xs,
    paddingVertical: STUDIO_SPACE.xxs,
    borderRadius: 8,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  buttonText: { color: STUDIO_COLORS.onAccent, fontSize: 12, fontWeight: "700" },
});
