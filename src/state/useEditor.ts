import { useContext, type Dispatch } from "react";

import {
  EditorContext,
  EditorDispatchContext,
  EditorStateRefContext,
  type EditorAction,
} from "./EditorContext";
import type { EditorState } from "../types/editor";

/**
 * Subscribes to the whole editor state. Re-renders on every playback tick, so
 * use it only where the current time is actually painted (VideoPanel, the
 * review overlay). Everything else should use the two hooks below.
 */
export function useEditor() {
  const ctx = useContext(EditorContext);
  if (!ctx) {
    throw new Error(
      "useEditor() must be used inside an <EditorProvider>",
    );
  }
  return ctx;
}

/** Dispatch only. Never re-renders the caller. */
export function useEditorDispatch(): Dispatch<EditorAction> {
  const dispatch = useContext(EditorDispatchContext);
  if (!dispatch) {
    throw new Error(
      "useEditorDispatch() must be used inside an <EditorProvider>",
    );
  }
  return dispatch;
}

/**
 * Latest editor state for reading inside event handlers / async work, without
 * subscribing to it. `ref.current` is always the state of the last render of
 * the provider, so read it at call time, not at render time.
 */
export function useEditorStateRef(): { readonly current: EditorState } {
  const ref = useContext(EditorStateRefContext);
  if (!ref) {
    throw new Error(
      "useEditorStateRef() must be used inside an <EditorProvider>",
    );
  }
  return ref;
}
