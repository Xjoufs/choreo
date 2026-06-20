/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-032 — 数据源切换 UI 组件
 *
 * 允许用户在 mock 和真实 CV pipeline 之间切换。
 * 当前数据源高亮显示，点击切换后通过 dispatch 设置。
 *
 * 使用方式：
 *   import { RecognitionSourceSwitch } from "../components/RecognitionSourceSwitch";
 *
 *   // 在 View 层任意位置放置
 *   <RecognitionSourceSwitch />
 */

import { useContext } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ChoreographyContext } from "../state/ChoreographyContext";
import { LINE, MUTED, TEAL, TEAL_DARK } from "../constants/theme";

const SOURCES: { key: "none" | "mock" | "cv"; label: string }[] = [
  { key: "none", label: "None" },
  { key: "mock", label: "Mock" },
  { key: "cv", label: "CV Pipeline" },
];

export function RecognitionSourceSwitch() {
  const ctx = useContext(ChoreographyContext);
  if (!ctx) return null;

  const { state, dispatch } = ctx;

  return (
    <View style={styles.container}>
      <Text style={styles.label}>Data Source:</Text>
      {SOURCES.map((source) => {
        const active = state.recognitionSource === source.key;
        return (
          <Pressable
            key={source.key}
            style={[styles.toggle, active && styles.toggleActive]}
            onPress={() =>
              dispatch({
                type: "SET_RECOGNITION_SOURCE",
                payload: source.key,
              })
            }
          >
            <Text style={[styles.toggleText, active && styles.toggleTextActive]}>
              {source.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: MUTED,
    marginRight: 4,
  },
  toggle: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#ffffff",
  },
  toggleActive: {
    borderColor: "#c8e6e2",
    backgroundColor: "#f3fbfa",
  },
  toggleText: {
    fontSize: 13,
    fontWeight: "700",
    color: MUTED,
  },
  toggleTextActive: {
    color: TEAL_DARK,
  },
});
