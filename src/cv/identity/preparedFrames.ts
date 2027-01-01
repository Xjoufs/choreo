// 整理后的检测（prepare.prepareFrames 的输出）：跟踪、外观、拼接共用的底层数据，所以单独放，不依赖管线里别的文件。

/** 外观模式：colour = 关键点分区颜色直方图；osnet = 外观特征向量余弦；fused = 两者 z 分加权。 */
export type AppearanceMode = "colour" | "osnet" | "fused";

/** 邻帧取位和识别纠错共用的最大取位时差（秒）。 */
export const NEIGHBOUR_SECONDS = 0.25;

/** 按自身框高计算的遮挡前后深度差，排除同一人的微小框底抖动。 */
export const OCCLUDED_DEPTH_MARGIN = 0.01;

export interface PreparedFrames {
  frameCount: number;
  detectionCount: number;
  frameIndex: Int32Array;
  pts: Float64Array;
  /** length frameCount + 1 */
  frameStart: Int32Array;
  /** per prepared detection */
  detPos: Int32Array;
  /** index of the detection in the raw frame it came from */
  detRawIndex: Int32Array;
  bbox: Float64Array;
  score: Float64Array;
  overlapped: Uint8Array;
  clean: Uint8Array;
  /** 1 when the detection has a usable colour descriptor (python `col is not None`) */
  hasColour: Uint8Array;
  /** bit r set = region r valid */
  validMask: Uint8Array;
  hist: (Float32Array | null)[];
  /** 每条检测的髋到踝像素长度（bodyLengthOf）；无关键点或不可信时为 NaN */
  bodyLength: Float64Array;
  /** 外观模式；不设 = colour（没有特征向量时 prepareFrames 不设这几项，对象与以前相同） */
  appearanceMode?: AppearanceMode;
  /** 1 = 这条检测有外观特征向量 */
  hasEmbedding?: Uint8Array;
  /** L2 归一化后的特征向量；没有为 null */
  embedding?: (Float32Array | null)[];
  /** fused：有特征或有颜色；osnet：同 hasEmbedding（makeSamples 用它筛样本） */
  hasAppearance?: Uint8Array;
  /**
   * 截图质量档（派活单 E 返工）：0 好 / 1 一般 / 2 差 / 3 不干净，见 appearance.shotGrades。
   * 只有特征路径统一分段后的 video 带（pipeline.unifyVideo）；有足够好图时，取样与标定优先使用好图。
   */
  shotGrade?: Uint8Array;
}
