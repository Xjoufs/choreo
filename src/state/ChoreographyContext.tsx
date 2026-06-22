import { createContext, useReducer, useEffect, type Dispatch, type ReactNode } from "react";
import { Platform } from "react-native";

import type { Choreography, StagePoint, StageCalibration, VideoInfo, VideoRect, VideoStatus, VideoError } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type { RecognitionStatus, RecognitionResult } from "../types/recognition";
import { mockRecognitionSource } from "../data/MockRecognitionSource";
import { CVPipelineSource } from "../cv/CVPipelineSource";
import { recognitionResultToDancers } from "../utils/recognitionAdapter";

type EditableSnapshot = Pick<
  ChoreographyState,
  | "confirmedIds"
  | "correctionPointsMap"
  | "correctedPathsMap"
  | "extraPoints"
  | "calibration"
>;

type EditablePatch = Partial<EditableSnapshot>;

/* ─── State ───────────────────────────────────────────── */

export interface ChoreographyState {
  choreography: Choreography;
  confirmedIds: number[];
  /** Per-dancer editable correction points (overrides dancer.correctionPoints). */
  correctionPointsMap: Record<number, StagePoint[]>;
  /** Per-dancer multi-segment corrected paths (for Split mode). */
  correctedPathsMap: Record<number, string[]>;
  extraPoints: StagePoint[];

  /** object-fit: contain 渲染区域（视频点击坐标映射用） */
  videoRect: VideoRect | null;

  /** 视频元数据 */
  videoInfo: VideoInfo | null;
  /** 视频加载状态 */
  videoStatus: VideoStatus;
  /** 错误详情 */
  videoError: VideoError | undefined;

  /** 识别结果生命周期状态 */
  recognitionStatus: RecognitionStatus;
  /** 识别结果数据（成功时非 null） */
  recognitionResult: RecognitionResult | null;
  /** 识别错误信息 */
  recognitionError: string | undefined;

  /** 舞台校准数据（视频→舞台坐标映射，T-018） */
  calibration: StageCalibration | null;

  /** Undo history for manual edit operations. */
  editHistoryPast: EditableSnapshot[];
  /** Redo history for manual edit operations. */
  editHistoryFuture: EditableSnapshot[];

  /** 数据源切换：mock（默认）或真实 CV pipeline */
  recognitionSource: "none" | "mock" | "cv";

  /** 当前选中的队形 ID（T-051） */
  selectedFormationId: string | null;
  /** Undo history for formation edits (snapshots of formations array). */
  formationEditHistoryPast: Formation[][];
  /** Redo history for formation edits. */
  formationEditHistoryFuture: Formation[][];
}

/** 初始节拍标记（非识别数据，直接硬编码） */
const INITIAL_BEAT_MARKERS: number[] = [24, 28, 32, 36, 40];

/** 初始波形数据（非识别数据，直接硬编码） */
const INITIAL_WAVEFORM: number[] = [
  24, 32, 18, 42, 28, 36, 22, 48, 30, 26, 44, 34, 20, 38, 46, 24, 31, 40,
  27, 35, 50, 29, 21, 37, 45, 33, 25, 41, 30, 23, 47, 36, 28, 39, 44, 32,
  19, 43, 26, 34, 49, 31, 22, 38, 46, 29, 24, 40, 35, 27, 42, 30, 21, 37,
];

const initialChoreography: Choreography = {
  title: "Contemporary Piece",
  bpm: 120,
  timeSignature: "4/4",
  dancers: [],
  beatMarkers: INITIAL_BEAT_MARKERS,
  waveform: INITIAL_WAVEFORM,
  formations: [],
  formationMarkers: [],
};

const initialChoreographyState: ChoreographyState = {
  choreography: initialChoreography,
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  extraPoints: [],
  videoRect: null,
  videoInfo: null,
  videoStatus: "none",
  videoError: undefined,
  recognitionStatus: "idle",
  recognitionResult: null,
  recognitionError: undefined,
  calibration: null,
  editHistoryPast: [],
  editHistoryFuture: [],
  recognitionSource: "none" as "none" | "mock" | "cv",
  selectedFormationId: null,
  formationEditHistoryPast: [],
  formationEditHistoryFuture: [],
};

/* ─── Actions ──────────────────────────────────────────── */

export type ChoreographyAction =
  | { type: "CONFIRM_DANCER"; payload: number }
  | { type: "UNCONFIRM_DANCER"; payload: number }
  | { type: "ADD_EXTRA_POINT"; payload: StagePoint }
  | { type: "REMOVE_EXTRA_POINT" }
  | { type: "SET_CORRECTION_POINTS"; payload: { dancerId: number; points: StagePoint[] } }
  | { type: "UPDATE_CORRECTION_POINT"; payload: { dancerId: number; index: number; point: StagePoint } }
  | { type: "ADD_CORRECTION_POINT"; payload: { dancerId: number; point: StagePoint } }
  | { type: "DELETE_CORRECTION_POINT"; payload: { dancerId: number; index: number } }
  | { type: "SPLIT_CORRECTION_POINTS"; payload: { dancerId: number; index: number; first: string; second: string } }
  | { type: "SET_CORRECTED_PATHS"; payload: { dancerId: number; paths: string[] } }
  | { type: "SET_VIDEO_RECT"; payload: VideoRect | null }
  | { type: "SET_VIDEO_INFO"; payload: VideoInfo | null }
  | { type: "SET_VIDEO_STATUS"; payload: VideoStatus }
  | { type: "SET_VIDEO_ERROR"; payload: VideoError | undefined }
  | { type: "SET_RECOGNITION_STATUS"; payload: RecognitionStatus }
  | { type: "SET_RECOGNITION_RESULT"; payload: RecognitionResult | null }
  | { type: "SET_RECOGNITION_ERROR"; payload: string | undefined }
  | { type: "SET_CALIBRATION"; payload: StageCalibration }
  | { type: "CLEAR_CALIBRATION" }
  | { type: "SET_CHOREOGRAPHY_DANCERS"; payload: Choreography["dancers"] }
  | { type: "SET_RECOGNITION_SOURCE"; payload: "none" | "mock" | "cv" }
  | { type: "APPLY_EDIT_PATCH"; payload: EditablePatch }
  | { type: "UNDO_EDIT" }
  | { type: "REDO_EDIT" }
  | { type: "BULK_ADD_FORMATIONS"; payload: Formation[] }
  | { type: "ADD_FORMATION"; payload: Formation }
  | { type: "UPDATE_FORMATION_DANCERS"; payload: { formationId: string; dancers: FormationDancer[] } }
  | { type: "DELETE_FORMATION"; payload: string }
  | { type: "ADD_FORMATION_MARKER"; payload: FormationMarker }
  | { type: "UPDATE_FORMATION_MARKER"; payload: { markerId: string; patch: Partial<FormationMarker> } }
  | { type: "DELETE_FORMATION_MARKER"; payload: string }
  | { type: "SET_FORMATION_MARKERS"; payload: FormationMarker[] }
  | { type: "SET_SELECTED_FORMATION_ID"; payload: string | null }
  | { type: "UNDO_FORMATION_EDIT" }
  | { type: "REDO_FORMATION_EDIT" }
  | {
      type: "RESTORE_PROJECT_DATA";
      payload: {
        videoInfo: VideoInfo | null;
        videoStatus: VideoStatus;
        calibration: StageCalibration | null;
        confirmedIds: number[];
        correctionPointsMap: Record<number, StagePoint[]>;
        correctedPathsMap: Record<number, string[]>;
        formations: Formation[];
        formationMarkers: FormationMarker[];
        selectedFormationId: string | null;
      };
    };

function takeEditableSnapshot(state: ChoreographyState): EditableSnapshot {
  return {
    confirmedIds: state.confirmedIds,
    correctionPointsMap: state.correctionPointsMap,
    correctedPathsMap: state.correctedPathsMap,
    extraPoints: state.extraPoints,
    calibration: state.calibration,
  };
}

function applyEditableSnapshot(
  state: ChoreographyState,
  snapshot: EditableSnapshot,
): ChoreographyState {
  return {
    ...state,
    confirmedIds: snapshot.confirmedIds,
    correctionPointsMap: snapshot.correctionPointsMap,
    correctedPathsMap: snapshot.correctedPathsMap,
    extraPoints: snapshot.extraPoints,
    calibration: snapshot.calibration,
  };
}

function withFormationEditHistory(
  state: ChoreographyState,
  patch: Partial<ChoreographyState>,
): ChoreographyState {
  return {
    ...state,
    ...patch,
    formationEditHistoryPast: [
      ...state.formationEditHistoryPast,
      state.choreography.formations,
    ],
    formationEditHistoryFuture: [],
  };
}

function withEditHistory(
  state: ChoreographyState,
  patch: EditablePatch,
): ChoreographyState {
  return {
    ...state,
    ...patch,
    editHistoryPast: [...state.editHistoryPast, takeEditableSnapshot(state)],
    editHistoryFuture: [],
  };
}

/* ─── Reducer ──────────────────────────────────────────── */

function choreographyReducer(
  state: ChoreographyState,
  action: ChoreographyAction,
): ChoreographyState {
  switch (action.type) {
    case "CONFIRM_DANCER":
      return withEditHistory(state, {
        confirmedIds: state.confirmedIds.includes(action.payload)
          ? state.confirmedIds
          : [...state.confirmedIds, action.payload],
      });
    case "UNCONFIRM_DANCER":
      return withEditHistory(state, {
        confirmedIds: state.confirmedIds.filter((id) => id !== action.payload),
      });
    case "ADD_EXTRA_POINT":
      return withEditHistory(state, {
        extraPoints: [...state.extraPoints, action.payload],
      });
    case "REMOVE_EXTRA_POINT":
      return withEditHistory(state, {
        extraPoints: state.extraPoints.slice(0, -1),
      });
    case "SET_CORRECTION_POINTS": {
      const { dancerId, points } = action.payload;
      return withEditHistory(state, {
        correctionPointsMap: { ...state.correctionPointsMap, [dancerId]: points },
      });
    }
    case "UPDATE_CORRECTION_POINT": {
      const { dancerId, index, point } = action.payload;
      const current = state.correctionPointsMap[dancerId];
      if (!current || index < 0 || index >= current.length) return state;
      const updated = [...current];
      updated[index] = point;
      return withEditHistory(state, {
        correctionPointsMap: { ...state.correctionPointsMap, [dancerId]: updated },
      });
    }
    case "ADD_CORRECTION_POINT": {
      const { dancerId, point } = action.payload;
      const current = state.correctionPointsMap[dancerId] ?? [];
      return withEditHistory(state, {
        correctionPointsMap: {
          ...state.correctionPointsMap,
          [dancerId]: [...current, point],
        },
      });
    }
    case "DELETE_CORRECTION_POINT": {
      const { dancerId, index } = action.payload;
      const current = state.correctionPointsMap[dancerId];
      if (!current || index < 0 || index >= current.length) return state;
      const updated = current.filter((_, i) => i !== index);
      // Instead of leaving an empty array, delete the key so fallback to mock data works
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [dancerId]: _, ...rest } = state.correctionPointsMap;
      return withEditHistory(state, {
        correctionPointsMap: updated.length > 0
          ? { ...state.correctionPointsMap, [dancerId]: updated }
          : rest,
      });
    }
    case "SPLIT_CORRECTION_POINTS": {
      const { dancerId, first, second } = action.payload;
      const current = state.correctedPathsMap[dancerId] ?? [];
      return withEditHistory(state, {
        correctedPathsMap: {
          ...state.correctedPathsMap,
          [dancerId]: [...current, first, second],
        },
      });
    }
    case "SET_CORRECTED_PATHS": {
      const { dancerId, paths } = action.payload;
      return withEditHistory(state, {
        correctedPathsMap: { ...state.correctedPathsMap, [dancerId]: paths },
      });
    }
    case "SET_VIDEO_RECT":
      return { ...state, videoRect: action.payload };
    case "SET_VIDEO_INFO":
      return { ...state, videoInfo: action.payload };
    case "SET_VIDEO_STATUS":
      return { ...state, videoStatus: action.payload };
    case "SET_VIDEO_ERROR":
      return { ...state, videoError: action.payload };
    case "SET_RECOGNITION_STATUS":
      return { ...state, recognitionStatus: action.payload };
    case "SET_RECOGNITION_RESULT":
      return { ...state, recognitionResult: action.payload };
    case "SET_CALIBRATION":
      return withEditHistory(state, { calibration: action.payload });
    case "CLEAR_CALIBRATION":
      return withEditHistory(state, { calibration: null });
    case "SET_RECOGNITION_ERROR":
      return { ...state, recognitionError: action.payload };
    case "SET_CHOREOGRAPHY_DANCERS":
      return {
        ...state,
        choreography: { ...state.choreography, dancers: action.payload },
      };
    case "APPLY_EDIT_PATCH":
      return withEditHistory(state, action.payload);
    case "UNDO_EDIT": {
      if (state.editHistoryPast.length === 0) return state;
      const previous =
        state.editHistoryPast[state.editHistoryPast.length - 1];
      const base = applyEditableSnapshot(state, previous);
      return {
        ...base,
        editHistoryPast: state.editHistoryPast.slice(0, -1),
        editHistoryFuture: [
          takeEditableSnapshot(state),
          ...state.editHistoryFuture,
        ],
      };
    }
    case "REDO_EDIT": {
      if (state.editHistoryFuture.length === 0) return state;
      const next = state.editHistoryFuture[0];
      const base = applyEditableSnapshot(state, next);
      return {
        ...base,
        editHistoryPast: [
          ...state.editHistoryPast,
          takeEditableSnapshot(state),
        ],
        editHistoryFuture: state.editHistoryFuture.slice(1),
      };
    }
    case "BULK_ADD_FORMATIONS":
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: [...state.choreography.formations, ...action.payload],
        },
      });
    case "ADD_FORMATION":
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: [...state.choreography.formations, action.payload],
        },
      });
    case "UPDATE_FORMATION_DANCERS": {
      const { formationId, dancers } = action.payload;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: state.choreography.formations.map((f) =>
            f.formationId === formationId
              ? { ...f, dancers, isManuallyEdited: true }
              : f,
          ),
        },
      });
    }
    case "DELETE_FORMATION": {
      const filtered = state.choreography.formations.filter(
        (f) => f.formationId !== action.payload,
      );
      const nextSelected =
        state.selectedFormationId === action.payload
          ? filtered.length > 0
            ? filtered[filtered.length - 1].formationId
            : null
          : state.selectedFormationId;
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations: filtered },
        selectedFormationId: nextSelected,
      });
    }
    case "ADD_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: [
            ...state.choreography.formationMarkers,
            action.payload,
          ].sort((a, b) => a.time - b.time),
        },
      };
    case "UPDATE_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: state.choreography.formationMarkers
            .map((marker) =>
              marker.markerId === action.payload.markerId
                ? { ...marker, ...action.payload.patch }
                : marker,
            )
            .sort((a, b) => a.time - b.time),
        },
      };
    case "DELETE_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: state.choreography.formationMarkers.filter(
            (marker) => marker.markerId !== action.payload,
          ),
        },
      };
    case "SET_FORMATION_MARKERS":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: action.payload.sort((a, b) => a.time - b.time),
        },
      };
    case "SET_SELECTED_FORMATION_ID":
      return { ...state, selectedFormationId: action.payload };
    case "UNDO_FORMATION_EDIT": {
      if (state.formationEditHistoryPast.length === 0) return state;
      const previous =
        state.formationEditHistoryPast[
          state.formationEditHistoryPast.length - 1
        ];
      return {
        ...state,
        choreography: { ...state.choreography, formations: previous },
        formationEditHistoryPast:
          state.formationEditHistoryPast.slice(0, -1),
        formationEditHistoryFuture: [
          state.choreography.formations,
          ...state.formationEditHistoryFuture,
        ],
      };
    }
    case "REDO_FORMATION_EDIT": {
      if (state.formationEditHistoryFuture.length === 0) return state;
      const next = state.formationEditHistoryFuture[0];
      return {
        ...state,
        choreography: { ...state.choreography, formations: next },
        formationEditHistoryPast: [
          ...state.formationEditHistoryPast,
          state.choreography.formations,
        ],
        formationEditHistoryFuture:
          state.formationEditHistoryFuture.slice(1),
      };
    }
    case "SET_RECOGNITION_SOURCE":
      return { ...state, recognitionSource: action.payload };
    case "RESTORE_PROJECT_DATA":
      return {
        ...state,
        videoInfo: action.payload.videoInfo,
        videoStatus: action.payload.videoStatus,
        calibration: action.payload.calibration,
        confirmedIds: action.payload.confirmedIds,
        correctionPointsMap: action.payload.correctionPointsMap,
        correctedPathsMap: action.payload.correctedPathsMap,
        editHistoryPast: [],
        editHistoryFuture: [],
        choreography: {
          ...state.choreography,
          formations: action.payload.formations,
          formationMarkers: action.payload.formationMarkers,
        },
        selectedFormationId: action.payload.selectedFormationId,
        formationEditHistoryPast: [],
        formationEditHistoryFuture: [],
      };
    default:
      return state;
  }
}

/* ─── Context ──────────────────────────────────────────── */

export const ChoreographyContext = createContext<{
  state: ChoreographyState;
  dispatch: Dispatch<ChoreographyAction>;
} | null>(null);

/* ─── Provider ─────────────────────────────────────────── */

export function ChoreographyProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(
    choreographyReducer,
    initialChoreographyState,
  );

  /* ── 加载识别结果 ────────────────────────────────────── */

  useEffect(() => {
    let cancelled = false;

    if (state.recognitionSource === "none") {
      dispatch({ type: "SET_RECOGNITION_STATUS", payload: "idle" });
      dispatch({ type: "SET_RECOGNITION_RESULT", payload: null });
      dispatch({ type: "SET_RECOGNITION_ERROR", payload: undefined });
      dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] });
    } else if (state.recognitionSource === "mock") {
      dispatch({ type: "SET_RECOGNITION_STATUS", payload: "loading" });

      mockRecognitionSource
        .load()
        .then((result) => {
          if (cancelled) return;

          dispatch({ type: "SET_RECOGNITION_STATUS", payload: "success" });
          dispatch({ type: "SET_RECOGNITION_RESULT", payload: result });

          // 将识别结果中的舞者数据写入 choreography.dancers
          const dancers = recognitionResultToDancers(result);

          dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: dancers });
        })
        .catch((err: Error) => {
          if (cancelled) return;

          dispatch({ type: "SET_RECOGNITION_STATUS", payload: "failed" });
          dispatch({
            type: "SET_RECOGNITION_ERROR",
            payload: err.message ?? "加载识别结果失败",
          });
        });
    } else {
      // CV pipeline: 使用 CVPipelineSource 进行单帧 MediaPipe 检测

      // T-047E: CV pipeline only supported on Web
      if (Platform.OS !== "web") {
        if (!cancelled) {
          dispatch({ type: "SET_RECOGNITION_STATUS", payload: "failed" });
          dispatch({ type: "SET_RECOGNITION_ERROR", payload: "真实识别当前仅支持 Web 端，请在电脑浏览器中使用。" });
        }
        return;
      }

      dispatch({ type: "SET_RECOGNITION_STATUS", payload: "loading" });

      // T-047B: CV 启动时清空 mock 舞者，防止失败时 fallback 到假数据
      dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] });

      const runCVPipeline = async () => {
        const videoInfo = state.videoInfo;
        if (!videoInfo) {
          if (!cancelled) {
            dispatch({ type: "SET_RECOGNITION_STATUS", payload: "failed" });
            dispatch({
              type: "SET_RECOGNITION_ERROR",
              payload: "无法启动 CV Pipeline：无视频信息。请先导入视频。",
            });
          }
          return;
        }

        const source = new CVPipelineSource({
          videoUri: videoInfo.uri,
          videoDuration: videoInfo.duration,
          calibration: state.calibration,
        });

        try {
          const result = await source.load();
          if (cancelled) return;

          // T-047G: 使用质量报告进行门控
          if (!cancelled && result.quality) {
            const q = result.quality;

            if (q.status === "no_data") {
              dispatch({ type: "SET_RECOGNITION_STATUS", payload: "no_data" });
              dispatch({
                type: "SET_RECOGNITION_ERROR",
                payload: "未检测到舞者：" + q.warnings.join("; "),
              });
              return;
            }

            // 仍然将结果写入 state（低质量时用户可看到但 UI 会提示）
            dispatch({ type: "SET_RECOGNITION_RESULT", payload: result });
            const dancers = recognitionResultToDancers(result);
            dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: dancers });

            if (q.status === "low_confidence") {
              dispatch({
                type: "SET_RECOGNITION_STATUS",
                payload: "low_confidence",
              });
              dispatch({
                type: "SET_RECOGNITION_ERROR",
                payload: "检测置信度偏低：" + q.warnings.join("; "),
              });
            } else {
              dispatch({ type: "SET_RECOGNITION_STATUS", payload: "success" });
            }
          } else if (!cancelled) {
            // Fallback: 无 quality 字段（例如 mock 数据），使用原有逻辑
            if (!result || result.dancers.length === 0) {
              dispatch({ type: "SET_RECOGNITION_STATUS", payload: "no_data" });
              dispatch({
                type: "SET_RECOGNITION_ERROR",
                payload: "未检测到舞者",
              });
              return;
            }

            const hasLowConf = result.dancers.every(
              (d) => d.averageConfidence < 0.3,
            );
            if (hasLowConf) {
              dispatch({
                type: "SET_RECOGNITION_STATUS",
                payload: "low_confidence",
              });
              dispatch({
                type: "SET_RECOGNITION_ERROR",
                payload: "检测置信度过低，请重新识别",
              });
              return;
            }

            dispatch({ type: "SET_RECOGNITION_STATUS", payload: "success" });
            dispatch({ type: "SET_RECOGNITION_RESULT", payload: result });
            const dancers = recognitionResultToDancers(result);
            dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: dancers });
          }
        } catch (err) {
          if (!cancelled) {
            dispatch({ type: "SET_RECOGNITION_STATUS", payload: "failed" });
            dispatch({
              type: "SET_RECOGNITION_ERROR",
              payload:
                err instanceof Error
                  ? err.message
                  : "CV Pipeline 加载识别结果失败",
            });
          }
        }
      };

      runCVPipeline();
    }

    return () => {
      cancelled = true;
    };
  }, [state.recognitionSource]);

  return (
    <ChoreographyContext.Provider value={{ state, dispatch }}>
      {children}
    </ChoreographyContext.Provider>
  );
}
