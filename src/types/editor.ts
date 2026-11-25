/** 播放状态：不存盘（只有 currentTime / playbackSpeed 会顺手写进项目文件，方便重开时回到原处）。 */
export interface EditorState {
  isPlaying: boolean;
  /** 当前播放倍速（默认 1） */
  playbackSpeed: number;
  /** 当前播放位置（秒），用于 UI 显示 */
  currentTime: number;
  /** Incremented on every explicit seek so the player can distinguish seeks from time updates. */
  seekRequestId?: number;
}
