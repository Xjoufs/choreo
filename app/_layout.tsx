import { Stack } from "expo-router";

import { LanguageProvider } from "../src/i18n/LanguageContext";
import { ChoreographyProvider } from "../src/state/ChoreographyContext";
import { EditorProvider } from "../src/state/EditorContext";
import { STUDIO_COLORS } from "../src/constants/theme";
import { tx } from "../src/i18n/tx";

export default function RootLayout() {
  return (
    <LanguageProvider>
      <ChoreographyProvider>
        <EditorProvider>
          <Stack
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
            <Stack.Screen
              name="formation-viewer"
              options={{ title: tx("队形查看"), headerBackTitle: tx("返回") }}
            />
          </Stack>
        </EditorProvider>
      </ChoreographyProvider>
    </LanguageProvider>
  );
}
