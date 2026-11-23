/**
 * T-022: Settings page — language preference toggle.
 */

import { router } from "expo-router";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS } from "../src/constants/theme";
import { useLanguage, type LanguagePreference } from "../src/i18n/LanguageContext";
import { READABLE_MAX_WIDTH } from "../src/utils/screenLayout";

const OPTIONS: { value: LanguagePreference; tKey: string }[] = [
  { value: "system", tKey: "option_system" },
  { value: "zh", tKey: "option_zh" },
  { value: "en", tKey: "option_en" },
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

export default function SettingsScreen() {
  const { preference, setPreference, t } = useLanguage();

  const handleSelect = async (value: LanguagePreference) => {
    await setPreference(value);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Language section */}
        <Text style={styles.sectionTitle}>{t("settings", "language")}</Text>
        <View style={styles.card}>
          {OPTIONS.map((opt) => (
            <LanguageRow
              key={opt.value}
              value={opt.value}
              label={t("settings", opt.tKey)}
              selected={preference === opt.value}
              onSelect={handleSelect}
            />
          ))}
        </View>

        {/* Footer */}
        <Text style={styles.footer}>
          英文界面还没有翻译完：现在选 English，只有这一页会变成英文，其余页面仍是中文。{"\n"}
          English is not fully translated yet: only this page changes for now.
        </Text>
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
  footer: {
    marginTop: 16,
    fontSize: 12,
    lineHeight: 18,
    color: STUDIO_COLORS.muted,
    textAlign: "center",
  },
});
