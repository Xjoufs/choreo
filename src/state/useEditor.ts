import { useContext } from "react";

import { EditorContext } from "./EditorContext";

export function useEditor() {
  const ctx = useContext(EditorContext);
  if (!ctx) {
    throw new Error(
      "useEditor() must be used inside an <EditorProvider>",
    );
  }
  return ctx;
}
