import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LanguageProvider, useLanguage } from "../src/i18n/LanguageContext";
import { ChoreographyProvider } from "../src/state/ChoreographyContext";
import { EditorProvider } from "../src/state/EditorContext";
import { STUDIO_COLORS } from "../src/constants/theme";
import { tx } from "../src/i18n/tx";
import WebAlertHost from "../src/components/WebAlertHost";
import PauseOnBackground from "../src/components/PauseOnBackground";
import ProjectAutoSaver from "../src/state/ProjectAutoSaver";
import ExternalProjectOpener from "../src/components/ExternalProjectOpener";
import SavedAsCopyNotice from "../src/components/SavedAsCopyNotice";

/**
 * 导航栈跟着界面语言整体重建（key = 语言）：界面文字用 tx("中文") 取当前语言，不逐个订阅，
 * 所以语言一变要让所有页面重新渲染。项目内容在上面的 Provider 里，不受影响。
 */
function LocalizedStack() {
  const { locale } = useLanguage();
  return (
    <Stack
      key={locale}
      screenOptions={{
        contentStyle: { backgroundColor: STUDIO_COLORS.background },
        headerStyle: { backgroundColor: STUDIO_COLORS.surface },
        headerTintColor: STUDIO_COLORS.text,
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen
        name="settings"
        options={{ title: tx("设置"), headerBackTitle: tx("返回") }}
      />
      <Stack.Screen
        name="editor"
        options={{ headerShown: false }}
      />
      {/* Switching formations replaces this route; a cross-fade lets the dancers' walk read as one stage. */}
      <Stack.Screen name="formation/[formationId]" options={{ headerShown: false, animation: "fade", animationDuration: 200 }} />
      <Stack.Screen name="formation-sync" options={{ headerShown: false }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LanguageProvider>
        <ChoreographyProvider>
          <EditorProvider>
            {/* 整个 App 是深色底：状态栏用白字（app.json 的 userInterfaceStyle 也是 dark）。 */}
            <StatusBar style="light" />
            <PauseOnBackground />
            {/* 全 App 唯一的自动保存（设计稿 H-10），以及用 ChoreoStage 打开外部 .dance（M-12）。 */}
            <ProjectAutoSaver />
            <LocalizedStack />
            <ExternalProjectOpener />
            <SavedAsCopyNotice />
            <WebAlertHost />
          </EditorProvider>
        </ChoreographyProvider>
      </LanguageProvider>
    </SafeAreaProvider>
  );
}
