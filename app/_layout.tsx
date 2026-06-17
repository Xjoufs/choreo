import { Stack } from "expo-router";

import { ChoreographyProvider } from "../src/state/ChoreographyContext";
import { EditorProvider } from "../src/state/EditorContext";

export default function RootLayout() {
  return (
    <ChoreographyProvider>
      <EditorProvider>
        <Stack>
          <Stack.Screen name="index" options={{ title: "Works" }} />
          <Stack.Screen
            name="editor"
            options={{ title: "Studio Editor", headerBackTitle: "Back" }}
          />
        </Stack>
      </EditorProvider>
    </ChoreographyProvider>
  );
}
