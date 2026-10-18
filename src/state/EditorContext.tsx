import {
  createContext,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
} from "react";

import type { EditorState } from "../types/editor";

export type { EditorState } from "../types/editor";

/* ─── State ───────────────────────────────────────────── */

const initialEditorState: EditorState = {
  segment: "Stage",
  selectedId: 4,
  beat: 32,
  isPlaying: false,
  editMode: "Select",
  pathStrength: 80,
  visible: true,
  solo: false,
  selectedPointIndex: null,
  playbackSpeed: 1,
  currentTime: 0,
  seekRequestId: 0,
};

/* ─── Actions ──────────────────────────────────────────── */

export type EditorAction =
  | { type: "SET_PLAYING"; payload: boolean }
  | { type: "SET_PLAYBACK_SPEED"; payload: number }
  | { type: "SET_CURRENT_TIME"; payload: number }
  | { type: "SET_PLAYBACK_TIME"; payload: number }
  | { type: "RESTORE_EDITOR"; payload: Partial<EditorState> };

/* ─── Reducer ──────────────────────────────────────────── */

function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "SET_PLAYING":
      return { ...state, isPlaying: action.payload };
    case "SET_PLAYBACK_SPEED":
      return { ...state, playbackSpeed: action.payload };
    case "SET_CURRENT_TIME":
      return { ...state, currentTime: action.payload, seekRequestId: (state.seekRequestId ?? 0) + 1 };
    case "SET_PLAYBACK_TIME":
      return { ...state, currentTime: action.payload };
    case "RESTORE_EDITOR":
      return { ...state, ...action.payload, seekRequestId: action.payload.currentTime === undefined
        ? state.seekRequestId : (state.seekRequestId ?? 0) + 1 };
    default:
      return state;
  }
}

/* ─── Context ──────────────────────────────────────────── */

/**
 * Full-state context. Anything that reads from it re-renders on every playback
 * tick (SET_PLAYBACK_TIME fires ~10×/s while the video plays), so only the
 * components that paint the current time should subscribe — see useEditor.ts.
 */
export const EditorContext = createContext<{
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
} | null>(null);

/** Stable dispatch only — never causes a re-render. */
export const EditorDispatchContext = createContext<Dispatch<EditorAction> | null>(null);

/**
 * Always-current snapshot for event handlers that need the latest editor state
 * (e.g. "create a formation at the current time") without subscribing to it.
 */
export const EditorStateRefContext = createContext<MutableRefObject<EditorState> | null>(null);

/* ─── Provider ─────────────────────────────────────────── */

export function EditorProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const value = useMemo(() => ({ state, dispatch }), [state]);

  return (
    <EditorDispatchContext.Provider value={dispatch}>
      <EditorStateRefContext.Provider value={stateRef}>
        <EditorContext.Provider value={value}>
          {children}
        </EditorContext.Provider>
      </EditorStateRefContext.Provider>
    </EditorDispatchContext.Provider>
  );
}
