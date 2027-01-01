import { Modal, Platform, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import type { ProjectFileActions } from "../../hooks/useProjectFileActions";
import { tx } from "../../i18n/tx";
import PressableScale from "../motion/PressableScale";

export default function ProjectChangeDialog({ actions }: { actions: ProjectFileActions }) {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  const saving = actions.saveStatus === "saving";
  const conflict = actions.saveConflict;
  const message = conflict === "copy-error"
    ? tx("另存失败。本页修改仍未保存，请保持页面打开后重试。")
    : tx("另一页已更新或删除这部作品。本页修改未保存。");
  if (!actions.pendingProjectChange) {
    if (conflict) return (
      <View style={styles.conflict}>
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.errorText, styles.conflictText]}>{message}</Text>
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("另存为新作品")}
          style={[styles.button, styles.saveButton]} onPress={() => void actions.saveAsCopy()}>
          <Text style={[styles.buttonText, styles.saveText]}>{tx("另存为新作品")}</Text>
        </PressableScale>
      </View>
    );
    // 和 iPhone 上项目页那一条说同一句话、同一个动作（GuidedProjectEditor）：自动保存失败时没有人要离开项目，
    // 原来写「当前项目未离开…再次选择不保存继续」，上面也没有能点的东西（盲测第 3 轮 4.9）。
    return actions.saveStatus === "error" ? (
      <PressableScale accessibilityRole="alert" accessibilityLabel={tx("未能保存到本机，点此重试")} style={styles.error}
        onPress={() => void actions.save()}>
        <Text style={styles.errorText}>{tx("未能保存到本机：最近的修改还没存上。点此重试。")}</Text>
      </PressableScale>
    ) : null;
  }
  return (
    <Modal visible transparent animationType="fade" accessibilityLabel={tx("未能保存")} onRequestClose={() => void actions.resolveProjectChange("cancel")}>
      <View style={styles.overlay}>
        <View accessibilityViewIsModal accessibilityLabel={tx("未能保存")} style={styles.dialog}>
          <Text accessibilityRole="header" style={styles.title}>{tx("未能保存")}</Text>
          <Text style={styles.message}>{saving ? tx("正在保存，请稍候…") : conflict
            ? message + tx("另存后会留在本页继续编辑副本。不保存继续会丢失本页修改。")
            : tx("最近的修改没能存到本机。可以重试保存；选择不保存继续会丢失这些修改。")}</Text>
          <View style={styles.buttons}>
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("取消")} disabled={saving}
              accessibilityState={{ disabled: saving }} style={[styles.button, saving && styles.disabled]}
              onPress={() => void actions.resolveProjectChange("cancel")}>
              <Text style={styles.buttonText}>{tx("取消")}</Text>
            </PressableScale>
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("不保存继续")} disabled={saving}
              accessibilityState={{ disabled: saving }} style={[styles.button, saving && styles.disabled]}
              onPress={() => void actions.resolveProjectChange("discard")}>
              <Text style={styles.discardText}>{tx("不保存继续")}</Text>
            </PressableScale>
            <PressableScale accessibilityRole="button" accessibilityLabel={conflict ? tx("另存为新作品") : tx("保存并继续")} disabled={saving}
              accessibilityState={{ disabled: saving }} style={[styles.button, styles.saveButton, saving && styles.disabled]}
              onPress={() => conflict ? void actions.saveAsCopy() : void actions.resolveProjectChange("save")}>
              <Text style={[styles.buttonText, styles.saveText]}>{conflict ? tx("另存为新作品") : tx("保存并继续")}</Text>
            </PressableScale>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "center", alignItems: "center", padding: STUDIO_SPACE.lg, backgroundColor: "rgba(0,0,0,0.65)" },
  dialog: { width: "100%", maxWidth: 460, padding: STUDIO_SPACE.lg, borderRadius: STUDIO_RADIUS.compact, backgroundColor: STUDIO_COLORS.surface },
  title: { color: STUDIO_COLORS.text, fontSize: 20, fontWeight: "700" },
  message: { color: STUDIO_COLORS.muted, fontSize: 14, lineHeight: 22, marginTop: STUDIO_SPACE.sm },
  buttons: { gap: STUDIO_SPACE.xs, marginTop: STUDIO_SPACE.lg },
  button: { minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: STUDIO_SPACE.md, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  saveButton: { backgroundColor: STUDIO_COLORS.accentFill },
  buttonText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700" },
  saveText: { color: STUDIO_COLORS.onAccent },
  discardText: { color: STUDIO_COLORS.warning, fontSize: 14, fontWeight: "700" },
  disabled: { opacity: 0.45 },
  error: { padding: STUDIO_SPACE.md, backgroundColor: STUDIO_COLORS.surface },
  conflict: { flexDirection: "row", alignItems: "center", paddingHorizontal: STUDIO_SPACE.md, paddingVertical: STUDIO_SPACE.xs, gap: STUDIO_SPACE.sm, backgroundColor: STUDIO_COLORS.surface },
  conflictText: { flex: 1 },
  errorText: { color: STUDIO_COLORS.error, fontSize: 14, lineHeight: 22 },
});
