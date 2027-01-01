/**
 * Settings page — language preference and iOS video backup.
 */

import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { projectVideoBackup } from "../src/services/projectMediaBackup";
import { STUDIO_COLORS } from "../src/constants/theme";
import { ENGLISH_READY, useLanguage, type LanguagePreference } from "../src/i18n/LanguageContext";
import { READABLE_MAX_WIDTH } from "../src/utils/screenLayout";
import { tx, txMark } from "../src/i18n/tx";

const OPTIONS: { value: LanguagePreference; label: string }[] = [
  { value: "system", label: txMark("跟随系统") },
  { value: "zh", label: txMark("简体中文") },
  { value: "en", label: txMark("English") },
];

function LanguageRow({
  value,
  label,
  selected,
  onSelect,
}: {
  value: LanguagePreference;
  label: string;
  selected: boolean;
  onSelect: (v: LanguagePreference) => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={[styles.option, selected && styles.optionSelected]}
      onPress={() => onSelect(value)}
    >
      <View style={styles.radioOuter}>
        {selected && <View style={styles.radioInner} />}
      </View>
      <Text style={[styles.optionText, selected && styles.optionTextSelected]}>
        {label}
      </Text>
    </Pressable>
  );
}

function VideoBackupSetting() {
  const [value, setValue] = useState<boolean | null | undefined>(undefined);
  const update = (include?: boolean) => {
    try {
      setValue(projectVideoBackup(include));
    } catch {
      setValue(null);
    }
  };
  useEffect(() => { update(); }, []);
  const label = tx("允许系统备份项目视频");
  return (
    <>
      <Text style={styles.sectionTitle}>{tx("设备备份")}</Text>
      <Text style={styles.footer}>
        {tx("作品、编号、编辑记录和偏好设置可随设备备份。存档可能包含旧缩略图和本机文件路径。识别缓存不参与备份。")}
      </Text>
      <View style={styles.card}>
        <View style={styles.option}>
          <Text style={styles.optionText}>{label}</Text>
          {typeof value === "boolean" && (
            <Switch accessibilityLabel={label} value={value} onValueChange={update} />
          )}
        </View>
        {value === null && (
          <>
            <Pressable accessibilityRole="button" style={styles.option} onPress={() => update()}>
              <Text style={styles.optionText}>{tx("无法确认备份设置，点此重试")}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.option} onPress={() => update(false)}>
              <Text style={styles.optionText}>{tx("关闭视频备份并重试")}</Text>
            </Pressable>
          </>
        )}
      </View>
      <Text style={styles.footer}>
        {tx("默认关闭，适用于此设备上的所有项目视频。实际备份由 iOS 决定。关闭不会删除本机视频或已完成的备份。")}
      </Text>
    </>
  );
}

export default function SettingsScreen() {
  const { preference, setPreference } = useLanguage();

  const handleSelect = async (value: LanguagePreference) => {
    await setPreference(value);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Language section */}
        <Text style={styles.sectionTitle}>{tx("语言")}</Text>
        {ENGLISH_READY ? null : (
          // 英文还没翻译完：不摆一个选了也基本没变化的开关，只说明现在的语言。
          <View style={styles.card}>
            <View style={styles.option}>
              <Text style={styles.optionText}>{tx("简体中文")}</Text>
            </View>
          </View>
        )}
        <View style={[styles.card, !ENGLISH_READY && styles.hidden]}>
          {(ENGLISH_READY ? OPTIONS : []).map((opt) => (
            <LanguageRow
              key={opt.value}
              value={opt.value}
              label={tx(opt.label)}
              selected={preference === opt.value}
              onSelect={handleSelect}
            />
          ))}
        </View>

        {/* Footer */}
        <Text style={styles.footer}>
          {ENGLISH_READY ? "" : tx("英文界面还在翻译，完成后会在这里提供选择。")}
        </Text>
        {Platform.OS === "ios" && <VideoBackupSetting />}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
  },
  content: {
    width: "100%",
    maxWidth: READABLE_MAX_WIDTH,
    alignSelf: "center",
    paddingHorizontal: 18,
    paddingTop: 24,
    paddingBottom: 40,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: STUDIO_COLORS.muted,
    marginBottom: 10,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: STUDIO_COLORS.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    overflow: "hidden",
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: STUDIO_COLORS.hairline,
  },
  optionSelected: {
    backgroundColor: STUDIO_COLORS.accentSoft,
  },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: STUDIO_COLORS.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: STUDIO_COLORS.accent,
  },
  optionText: {
    flex: 1,
    fontSize: 16,
    color: STUDIO_COLORS.text,
    fontWeight: "500",
  },
  optionTextSelected: {
    color: STUDIO_COLORS.accent,
    fontWeight: "700",
  },
  hidden: { display: "none" },
  footer: {
    marginTop: 16,
    fontSize: 12,
    lineHeight: 18,
    color: STUDIO_COLORS.muted,
    textAlign: "center",
  },
});
