export type Segment = "Video" | "Stage" | "Sync";

export type CorrectionTool = "Correct" | "Erase" | "Smooth";

export type EditMode = "Select" | "Move" | "Add Point" | "Delete Point" | "Split";

/** Snapshot of all interactive UI state in the StudioEditor. */
export interface EditorState {
  segment: Segment;
  selectedId: number;
  beat: number;
  isPlaying: boolean;
  editMode: EditMode;
  correctionTool: CorrectionTool;
  pathStrength: number;
  visible: boolean;
  solo: boolean;
  /** Index of the currently selected correction point, or null when none selected. */
  selectedPointIndex: number | null;

  /** 当前播放倍速（默认 1） */
  playbackSpeed: number;
  /** 当前播放位置（秒），用于 UI 显示 */
  currentTime: number;
}
