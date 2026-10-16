export type Segment = "Video" | "Stage" | "Sync";

export type EditMode = "Select" | "Move" | "Add Point" | "Delete Point" | "Split";

/**
 * Editor UI state. Only isPlaying / playbackSpeed / currentTime / seekRequestId are
 * driven by the current app; the other fields are retained as constants because they
 * are written into the project file format.
 */
export interface EditorState {
  segment: Segment;
  selectedId: number;
  beat: number;
  isPlaying: boolean;
  editMode: EditMode;
  pathStrength: number;
  visible: boolean;
  solo: boolean;
  /** Index of the currently selected correction point, or null when none selected. */
  selectedPointIndex: number | null;

  /** 当前播放倍速（默认 1） */
  playbackSpeed: number;
  /** 当前播放位置（秒），用于 UI 显示 */
  currentTime: number;
  /** Incremented on every explicit seek so the player can distinguish seeks from time updates. */
  seekRequestId?: number;
}
