import { createContext, useReducer, type Dispatch, type ReactNode } from "react";

import type { EditMode, Segment } from "../types";

/* ─── State ───────────────────────────────────────────── */

export interface EditorState {
  segment: Segment;
  selectedId: number;
  beat: number;
  isPlaying: boolean;
  editMode: EditMode;
  pathStrength: number;
  visible: boolean;
  solo: boolean;
  selectedPointIndex: number | null;
  playbackSpeed: number;
  currentTime: number;
  seekRequestId?: number;
}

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
  | { type: "SET_SEGMENT"; payload: Segment }
  | { type: "SET_SELECTED_ID"; payload: number }
  | { type: "SET_BEAT"; payload: number }
  | { type: "TOGGLE_PLAYING" }
  | { type: "SET_PLAYING"; payload: boolean }
  | { type: "SET_EDIT_MODE"; payload: EditMode }
  | { type: "SET_STRENGTH"; payload: number }
  | { type: "TOGGLE_VISIBLE" }
  | { type: "TOGGLE_SOLO" }
  | { type: "SET_SELECTED_POINT_INDEX"; payload: number | null }
  | { type: "SET_PLAYBACK_SPEED"; payload: number }
  | { type: "SET_CURRENT_TIME"; payload: number }
  | { type: "SET_PLAYBACK_TIME"; payload: number }
  | { type: "SET_TIME_AND_BEAT"; payload: { currentTime: number; beat: number } }
  | { type: "RESTORE_EDITOR"; payload: Partial<EditorState> };

/* ─── Reducer ──────────────────────────────────────────── */

function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "SET_SEGMENT":
      return { ...state, segment: action.payload };
    case "SET_SELECTED_ID":
      return { ...state, selectedId: action.payload, selectedPointIndex: null };
    case "SET_BEAT":
      return { ...state, beat: action.payload };
    case "TOGGLE_PLAYING":
      return { ...state, isPlaying: !state.isPlaying };
    case "SET_PLAYING":
      return { ...state, isPlaying: action.payload };
    case "SET_EDIT_MODE":
      return { ...state, editMode: action.payload, selectedPointIndex: null };
    case "SET_STRENGTH":
      return { ...state, pathStrength: action.payload };
    case "TOGGLE_VISIBLE":
      return { ...state, visible: !state.visible };
    case "TOGGLE_SOLO":
      return { ...state, solo: !state.solo };
    case "SET_SELECTED_POINT_INDEX":
      return { ...state, selectedPointIndex: action.payload };
    case "SET_PLAYBACK_SPEED":
      return { ...state, playbackSpeed: action.payload };
    case "SET_CURRENT_TIME":
      return { ...state, currentTime: action.payload, seekRequestId: (state.seekRequestId ?? 0) + 1 };
    case "SET_PLAYBACK_TIME":
      return { ...state, currentTime: action.payload };
    case "SET_TIME_AND_BEAT":
      return { ...state, currentTime: action.payload.currentTime, beat: action.payload.beat, seekRequestId: (state.seekRequestId ?? 0) + 1 };
    case "RESTORE_EDITOR":
      return { ...state, ...action.payload, seekRequestId: action.payload.currentTime === undefined
        ? state.seekRequestId : (state.seekRequestId ?? 0) + 1 };
    default:
      return state;
  }
}

/* ─── Context ──────────────────────────────────────────── */

export const EditorContext = createContext<{
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
} | null>(null);

/* ─── Provider ─────────────────────────────────────────── */

export function EditorProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);

  return (
    <EditorContext.Provider value={{ state, dispatch }}>
      {children}
    </EditorContext.Provider>
  );
}
