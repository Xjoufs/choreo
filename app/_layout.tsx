import { Stack } from "expo-router";

import { LanguageProvider } from "../src/i18n/LanguageContext";
import { ChoreographyProvider } from "../src/state/ChoreographyContext";
import { EditorProvider } from "../src/state/EditorContext";

export default function RootLayout() {
  return (
    <LanguageProvider>
      <ChoreographyProvider>
        <EditorProvider>
          <Stack>
            <Stack.Screen name="index" options={{ title: "Works" }} />
            <Stack.Screen
              name="settings"
              options={{ title: "Settings", headerBackTitle: "Back" }}
            />
            <Stack.Screen
              name="editor"
              options={{ title: "Studio Editor", headerBackTitle: "Back" }}
            />
            <Stack.Screen
              name="formation-viewer"
              options={{ title: "队形查看", headerBackTitle: "Back" }}
            />
          </Stack>
        </EditorProvider>
      </ChoreographyProvider>
    </LanguageProvider>
  );
}
