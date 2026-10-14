import { createContext, useReducer, type Dispatch, type ReactNode } from "react";

import type { Choreography, StagePoint, StageCalibration, VideoInfo, VideoRect, VideoStatus, VideoError } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type { AutoFormationAnalysisRun, FormationTransition } from "../types/nativePose";
import {
  applyDancerColor,
  normalizeDancerColor,
} from "../utils/dancerAppearance";
import {
  applyFormationEditSnapshot,
  takeFormationEditSnapshot,
  type FormationEditSnapshot,
} from "./formationEditHistory";
import {
  resolveAllReviewIssues,
  resolveFormationReviewIssue,
  resolveReviewIssue,
  type ResolveFormationReviewIssuePayload,
} from "./formationReview";
import { createLocalProjectIdentity } from "./projectIdentity";
import type { VideoMeta } from "../types/project";
import { projectDraftFingerprint } from "./projectDraft";

export type ReviewSource = "current" | "preview";
export interface AnalysisTicket {
  sourceRevision: number;
  requestId: string;
}
export interface ReviewTarget {
  source: ReviewSource;
  processedAt?: string;
}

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
  projectId: string;
  projectCreatedAt: string;
  savedDraftFingerprint?: string | null;
  sourceRevision: number;
  activeAnalysisRequestId: string | null;
  analysisPreview: AutoFormationAnalysisRun | null;
  reviewSource: ReviewSource;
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
  /** Persistent description retained when the playable video is unavailable. */
  videoMetadata?: VideoMeta | null;
  /** 视频加载状态 */
  videoStatus: VideoStatus;
  /** 错误详情 */
  videoError: VideoError | undefined;

  /** 舞台校准数据（视频→舞台坐标映射，T-018） */
  calibration: StageCalibration | null;

  /** Undo history for manual edit operations. */
  editHistoryPast: EditableSnapshot[];
  /** Redo history for manual edit operations. */
  editHistoryFuture: EditableSnapshot[];

  /** 当前选中的队形 ID（T-051） */
  selectedFormationId: string | null;
  /** Last offline native auto-analysis run used to create formations. */
  autoAnalysis: AutoFormationAnalysisRun | null;
  /** Transition intervals between adjacent generated formations. */
  formationTransitions: FormationTransition[];
  /** Undo history for formation edits (snapshots of formations array). */
  formationEditHistoryPast: FormationEditSnapshot[];
  /** Redo history for formation edits. */
  formationEditHistoryFuture: FormationEditSnapshot[];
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

export const initialChoreographyState: ChoreographyState = {
  ...createLocalProjectIdentity(),
  sourceRevision: 0,
  activeAnalysisRequestId: null,
  analysisPreview: null,
  reviewSource: "current",
  choreography: initialChoreography,
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  extraPoints: [],
  videoRect: null,
  videoInfo: null,
  videoMetadata: null,
  savedDraftFingerprint: null,
  videoStatus: "none",
  videoError: undefined,
  calibration: null,
  editHistoryPast: [],
  editHistoryFuture: [],
  selectedFormationId: null,
  autoAnalysis: null,
  formationTransitions: [],
  formationEditHistoryPast: [],
  formationEditHistoryFuture: [],
};
initialChoreographyState.savedDraftFingerprint = projectDraftFingerprint(initialChoreographyState);

/* ─── Actions ──────────────────────────────────────────── */

export type ChoreographyAction =
  | { type: "MARK_PROJECT_SAVED"; payload: { projectId: string; fingerprint: string } }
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
  | { type: "REPLACE_VIDEO"; payload: VideoInfo }
  | { type: "RELINK_VIDEO"; payload: VideoInfo }
  | { type: "SET_VIDEO_DURATION"; payload: { uri: string; duration: number } }
  | { type: "SET_VIDEO_STATUS"; payload: VideoStatus }
  | { type: "SET_VIDEO_ERROR"; payload: VideoError | undefined }
  | { type: "SET_CALIBRATION"; payload: StageCalibration }
  | { type: "CLEAR_CALIBRATION" }
  | { type: "APPLY_EDIT_PATCH"; payload: EditablePatch }
  | { type: "UNDO_EDIT" }
  | { type: "REDO_EDIT" }
  | { type: "BULK_ADD_FORMATIONS"; payload: Formation[] }
  | { type: "ADD_FORMATION"; payload: Formation }
  | { type: "UPDATE_FORMATION_DANCERS"; payload: { formationId: string; dancers: FormationDancer[] } }
  | { type: "SET_FORMATION_TIME"; payload: { formationId: string; videoTime: number } }
  | { type: "SET_DANCER_COLOR"; payload: { dancerId: number; color: string } }
  | { type: "SET_DANCER_COLORS"; payload: { dancerIds: number[]; color: string } }
  | { type: "DELETE_FORMATION"; payload: string }
  | { type: "ADD_FORMATION_MARKER"; payload: FormationMarker }
  | { type: "UPDATE_FORMATION_MARKER"; payload: { markerId: string; patch: Partial<FormationMarker> } }
  | { type: "DELETE_FORMATION_MARKER"; payload: string }
  | { type: "SET_FORMATION_MARKERS"; payload: FormationMarker[] }
  | { type: "BEGIN_AUTO_FORMATION_ANALYSIS"; payload: AnalysisTicket }
  | { type: "CANCEL_AUTO_FORMATION_ANALYSIS"; payload: string }
  | { type: "SET_AUTO_FORMATION_ANALYSIS"; payload: AutoFormationAnalysisRun | null; ticket?: AnalysisTicket }
  | { type: "SET_REVIEW_SOURCE"; payload: ReviewSource }
  | { type: "SET_FORMATION_TRANSITIONS"; payload: FormationTransition[] }
  | {
      type: "APPLY_AUTO_FORMATION_ANALYSIS";
      payload: AutoFormationAnalysisRun;
      replaceExisting?: boolean;
      sourceRevision?: number;
      expectedPreview?: AutoFormationAnalysisRun;
    }
  | { type: "CONFIRM_FORMATION_REVIEW"; payload: string; target?: ReviewTarget }
  | {
      type: "RESOLVE_FORMATION_REVIEW_ISSUE";
      payload: ResolveFormationReviewIssuePayload;
      target?: ReviewTarget;
    }
  | { type: "CONFIRM_TRANSITION_REVIEW"; payload: string; target?: ReviewTarget }
  | {
      type: "REBIND_FORMATION_TRACK";
      payload: { formationId: string; trackId: string; dancerId: number };
      target?: ReviewTarget;
    }
  | { type: "SET_SELECTED_FORMATION_ID"; payload: string | null }
  | { type: "UNDO_FORMATION_EDIT" }
  | { type: "REDO_FORMATION_EDIT" }
  | {
      type: "RESTORE_PROJECT_DATA";
      payload: {
        projectId?: string;
        projectCreatedAt?: string;
        isSaved?: boolean;
        project?: Pick<Choreography, "title" | "bpm" | "timeSignature">;
        beatMarkers?: number[];
        analysisPreview?: AutoFormationAnalysisRun | null;
        reviewSource?: ReviewSource;
        videoInfo: VideoInfo | null;
        videoMetadata?: VideoMeta | null;
        videoStatus: VideoStatus;
        calibration: StageCalibration | null;
        confirmedIds: number[];
        correctionPointsMap: Record<number, StagePoint[]>;
        correctedPathsMap: Record<number, string[]>;
        formations: Formation[];
        formationMarkers: FormationMarker[];
        autoAnalysis?: AutoFormationAnalysisRun | null;
        formationTransitions?: FormationTransition[];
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
      { ...takeFormationEditSnapshot(state), previewOnly: Object.keys(patch).every((key) => key === "analysisPreview") },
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

export function choreographyReducer(
  state: ChoreographyState,
  action: ChoreographyAction,
): ChoreographyState {
  // Reuse the linked-analysis edits against exactly one selected data set.
  if ("target" in action && action.target) {
    const analysis = action.target.source === "preview" ? state.analysisPreview : state.autoAnalysis;
    if (action.target.processedAt !== undefined && analysis?.processedAt !== action.target.processedAt) return state;
    if (action.target.source === "preview") {
      if (!analysis) return state;
      const previewState = {
        ...state,
        choreography: { ...state.choreography, formations: analysis.formations, formationMarkers: analysis.formationMarkers },
        autoAnalysis: analysis,
        analysisPreview: null,
        formationTransitions: analysis.formationTransitions,
      };
      const updated = choreographyReducer(previewState, { ...action, target: undefined });
      if (updated === previewState) return state;
      return withFormationEditHistory(state, { analysisPreview: updated.autoAnalysis });
    }
  }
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
      return { ...state, videoInfo: action.payload,
        videoMetadata: action.payload ? null : state.videoMetadata };
    case "REPLACE_VIDEO":
      return {
        ...state,
        videoInfo: action.payload,
        videoMetadata: null,
        videoStatus: "loading",
        videoError: undefined,
        videoRect: null,
        sourceRevision: state.sourceRevision + 1,
        activeAnalysisRequestId: null,
        analysisPreview: null,
        reviewSource: "current",
        calibration: null,
        selectedFormationId: null,
        autoAnalysis: null,
        formationTransitions: [],
      };
    case "RELINK_VIDEO":
      return {
        ...state,
        videoInfo: action.payload,
        videoMetadata: null,
        videoStatus: "loading",
        videoError: undefined,
        videoRect: null,
        sourceRevision: state.sourceRevision + 1,
        activeAnalysisRequestId: null,
      };
    case "SET_VIDEO_DURATION":
      if (
        state.videoInfo?.uri !== action.payload.uri ||
        !Number.isFinite(action.payload.duration) ||
        action.payload.duration <= 0 ||
        state.videoInfo.duration === action.payload.duration
      ) {
        return state;
      }
      return {
        ...state,
        videoInfo: { ...state.videoInfo, duration: action.payload.duration },
      };
    case "SET_VIDEO_STATUS":
      return { ...state, videoStatus: action.payload };
    case "SET_VIDEO_ERROR":
      return { ...state, videoError: action.payload };
    case "SET_CALIBRATION":
      return withEditHistory(state, { calibration: action.payload });
    case "CLEAR_CALIBRATION":
      return withEditHistory(state, { calibration: null });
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
    case "SET_FORMATION_TIME": {
      const { formationId, videoTime } = action.payload;
      const ordered = [...state.choreography.formations].sort((a, b) => a.videoTime - b.videoTime);
      const index = ordered.findIndex((formation) => formation.formationId === formationId);
      const duration = state.videoInfo?.duration ?? state.videoMetadata?.duration;
      if (index < 0 || !Number.isFinite(videoTime) || videoTime < 0 ||
        ordered[index].videoTime === videoTime ||
        (index > 0 && videoTime <= ordered[index - 1].videoTime) ||
        (index < ordered.length - 1 && videoTime >= ordered[index + 1].videoTime) ||
        (duration != null && duration > 0 && videoTime > duration)) return state;
      const formations = ordered.map((formation) => formation.formationId === formationId
        ? { ...formation, videoTime, isManuallyEdited: true } : formation);
      const retimeTransition = (transition: FormationTransition): FormationTransition => {
        if (transition.fromFormationId !== formationId && transition.toFormationId !== formationId) return transition;
        const from = formations.find((formation) => formation.formationId === transition.fromFormationId);
        const to = formations.find((formation) => formation.formationId === transition.toFormationId);
        if (!from || !to) return transition;
        return { ...transition, startTime: from.videoTime, endTime: to.videoTime,
          duration: to.videoTime - from.videoTime, needsReview: true };
      };
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations,
        },
        formationTransitions: state.formationTransitions.map(retimeTransition),
        autoAnalysis: state.autoAnalysis ? {
          ...state.autoAnalysis,
          formationTransitions: state.autoAnalysis.formationTransitions.map(retimeTransition),
        } : null,
      });
    }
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
    case "SET_DANCER_COLOR":
    case "SET_DANCER_COLORS": {
      const { color } = action.payload;
      const dancerIds = action.type === "SET_DANCER_COLOR"
        ? [action.payload.dancerId] : action.payload.dancerIds;
      const normalizedColor = normalizeDancerColor(color);
      if (!normalizedColor) return state;

      const colorFormations = (formations: Formation[]) => dancerIds.reduce(
        (current, dancerId) => applyDancerColor(current, dancerId, normalizedColor), formations,
      );
      const formations = colorFormations(state.choreography.formations);
      const analysisFormations = state.autoAnalysis
        ? colorFormations(state.autoAnalysis.formations)
        : null;
      let segmentChanged = false;
      const analysisSegments = state.autoAnalysis?.segments.map((segment) => {
        let dancerChanged = false;
        const dancers = segment.dancers.map((dancer) => {
          if (!dancerIds.includes(dancer.id) || dancer.color === normalizedColor) return dancer;
          dancerChanged = true;
          segmentChanged = true;
          return { ...dancer, color: normalizedColor };
        });
        return dancerChanged ? { ...segment, dancers } : segment;
      });
      if (
        formations === state.choreography.formations &&
        (!state.autoAnalysis || analysisFormations === state.autoAnalysis.formations) &&
        !segmentChanged
      ) {
        return state;
      }

      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations,
        },
        autoAnalysis: state.autoAnalysis && analysisFormations && analysisSegments
          ? {
              ...state.autoAnalysis,
              formations: analysisFormations,
              segments: analysisSegments,
            }
          : state.autoAnalysis,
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
    case "BEGIN_AUTO_FORMATION_ANALYSIS":
      return action.payload.sourceRevision === state.sourceRevision
        ? { ...state, activeAnalysisRequestId: action.payload.requestId }
        : state;
    case "CANCEL_AUTO_FORMATION_ANALYSIS":
      return action.payload === state.activeAnalysisRequestId
        ? { ...state, activeAnalysisRequestId: null }
        : state;
    case "SET_AUTO_FORMATION_ANALYSIS":
      if (action.ticket && (
        action.ticket.sourceRevision !== state.sourceRevision ||
        action.ticket.requestId !== state.activeAnalysisRequestId
      )) return state;
      if (action.payload && action.payload.formations.length === 0 && !action.payload.targetCoverage) return state;
      if (action.payload?.applicationStatus === "applied") {
        return { ...state, autoAnalysis: action.payload };
      }
      // New candidates supersede previous preview edits, while current-work undo stays usable.
      const rebaseHistory = (history: FormationEditSnapshot[]) => history
        .filter((snapshot) => !snapshot.previewOnly)
        .map((snapshot) => ({ ...snapshot, analysisPreview: action.payload }));
      return {
        ...state, analysisPreview: action.payload, reviewSource: action.payload ? "preview" : "current",
        activeAnalysisRequestId: null,
        formationEditHistoryPast: rebaseHistory(state.formationEditHistoryPast),
        formationEditHistoryFuture: rebaseHistory(state.formationEditHistoryFuture),
      };
    case "SET_REVIEW_SOURCE":
      return action.payload === "preview" && !state.analysisPreview
        ? state : { ...state, reviewSource: action.payload };
    case "SET_FORMATION_TRANSITIONS":
      return { ...state, formationTransitions: action.payload };
    case "APPLY_AUTO_FORMATION_ANALYSIS": {
      if (action.sourceRevision !== undefined && action.sourceRevision !== state.sourceRevision) return state;
      if (action.expectedPreview && action.expectedPreview !== state.analysisPreview) return state;
      if (action.payload.formations.length === 0) return state;
      if (
        state.choreography.formations.length > 0 &&
        action.replaceExisting !== true
      ) {
        return {
          ...state,
          reviewSource: "preview",
          analysisPreview: {
            ...action.payload,
            applicationStatus: "preview",
          },
        };
      }
      const appliedAnalysis: AutoFormationAnalysisRun = {
        ...action.payload,
        applicationStatus: "applied",
      };
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: appliedAnalysis.formations,
          formationMarkers: appliedAnalysis.formationMarkers,
        },
        selectedFormationId:
          appliedAnalysis.formations[0]?.formationId ?? null,
        autoAnalysis: appliedAnalysis,
        analysisPreview: null,
        reviewSource: "current",
        formationTransitions: appliedAnalysis.formationTransitions,
      });
    }
    case "RESOLVE_FORMATION_REVIEW_ISSUE": {
      const { formationId } = action.payload;
      const formations = resolveFormationReviewIssue(
        state.choreography.formations,
        action.payload,
      );
      const analysisFormations = state.autoAnalysis
        ? resolveFormationReviewIssue(state.autoAnalysis.formations, action.payload)
        : null;
      let segmentChanged = false;
      const mappedSegments = state.autoAnalysis?.segments.map((segment) => {
        if (segment.linkedFormationId !== formationId) return segment;
        const next = resolveReviewIssue(segment, action.payload);
        segmentChanged ||= next !== segment;
        return next;
      }) ?? null;
      const analysisSegments = segmentChanged
        ? mappedSegments
        : state.autoAnalysis?.segments ?? null;
      const changed =
        formations !== state.choreography.formations ||
        (state.autoAnalysis !== null &&
          (analysisFormations !== state.autoAnalysis.formations || segmentChanged));
      if (!changed) return state;

      const reviewables = [
        formations.find((formation) => formation.formationId === formationId),
        analysisFormations?.find((formation) => formation.formationId === formationId),
        ...(analysisSegments?.filter(
          (segment) => segment.linkedFormationId === formationId,
        ) ?? []),
      ].filter((item) => item !== undefined);
      const hasOpenReview = reviewables.some(
        (item) =>
          item.needsReview === true ||
          item.reviewIssues?.some((issue) => issue.status === "open") === true,
      );
      const updateMarker = (marker: FormationMarker): FormationMarker =>
        marker.linkedFormationId === formationId
          ? {
              ...marker,
              status: hasOpenReview
                ? marker.status === "done" ? "draft" as const : marker.status
                : "done" as const,
              lastRun: marker.lastRun
                ? { ...marker.lastRun, needsReview: hasOpenReview }
                : marker.lastRun,
            }
          : marker;
      const formationMarkers = state.choreography.formationMarkers.map(updateMarker);
      const analysisFormationMarkers = state.autoAnalysis?.formationMarkers.map(
        updateMarker,
      ) ?? null;

      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations,
          formationMarkers,
        },
        autoAnalysis: state.autoAnalysis
          ? {
              ...state.autoAnalysis,
              formations: analysisFormations!,
              segments: analysisSegments!,
              formationMarkers: analysisFormationMarkers!,
            }
          : null,
      });
    }
    case "CONFIRM_FORMATION_REVIEW": {
      const formationId = action.payload;
      const resolveFormation = (formation: Formation): Formation =>
        formation.formationId === formationId
          ? resolveAllReviewIssues(formation)
          : formation;
      const formations = state.choreography.formations.map(resolveFormation);
      const resolveMarker = (marker: FormationMarker): FormationMarker =>
        marker.linkedFormationId === formationId
          ? {
              ...marker,
              status: "done" as const,
              lastRun: marker.lastRun
                ? { ...marker.lastRun, needsReview: false }
                : marker.lastRun,
            }
          : marker;
      const formationMarkers = state.choreography.formationMarkers.map(resolveMarker);
      const analysisFormationMarkers = state.autoAnalysis?.formationMarkers.map(
        resolveMarker,
      ) ?? null;
      const autoAnalysis = state.autoAnalysis
        ? {
            ...state.autoAnalysis,
            formations: state.autoAnalysis.formations.map(resolveFormation),
            segments: state.autoAnalysis.segments.map((segment) =>
              segment.linkedFormationId === formationId
                ? resolveAllReviewIssues(segment)
                : segment,
            ),
            formationMarkers: analysisFormationMarkers!,
          }
        : null;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations,
          formationMarkers,
        },
        autoAnalysis,
      });
    }
    case "CONFIRM_TRANSITION_REVIEW": {
      const transitionId = action.payload;
      const resolveTransition = (transition: FormationTransition): FormationTransition =>
        transition.transitionId === transitionId
          ? { ...transition, needsReview: false }
          : transition;
      const formationTransitions = state.formationTransitions.map(resolveTransition);
      return withFormationEditHistory(state, {
        formationTransitions,
        autoAnalysis: state.autoAnalysis
          ? {
              ...state.autoAnalysis,
              formationTransitions: state.autoAnalysis.formationTransitions.map(
                resolveTransition,
              ),
            }
          : null,
      });
    }
    case "REBIND_FORMATION_TRACK": {
      const { formationId, trackId, dancerId } = action.payload;
      const startIndex = state.autoAnalysis?.formations.findIndex(
        (formation) => formation.formationId === formationId,
      ) ?? -1;
      const rebindFormation = (formation: Formation, index: number): Formation => {
        if (startIndex >= 0 && index < startIndex) return formation;
        const candidate = formation.unassignedTracks?.find(
          (item) => item.trackId === trackId,
        );
        if (!candidate) return formation;
        return {
          ...formation,
          dancers: formation.dancers.map((dancer) =>
            dancer.id === dancerId
              ? {
                  ...dancer,
                  x: candidate.x,
                  y: candidate.y,
                  trackId: candidate.trackId,
                  trackingState: candidate.trackingState,
                  identityConfidence: candidate.identityConfidence,
                  depthUncertain: candidate.confidence < 0.5,
                }
              : dancer,
          ),
          unassignedTracks: formation.unassignedTracks?.filter(
            (item) => item.trackId !== trackId,
          ),
          needsReview: true,
          isManuallyEdited: true,
        };
      };
      const analysisFormations = state.autoAnalysis?.formations.map(rebindFormation);
      const analysisSegments = state.autoAnalysis?.segments.map((segment, index) => {
        if (startIndex >= 0 && index < startIndex) return segment;
        const candidate = segment.unassignedTracks?.find(
          (item) => item.trackId === trackId,
        );
        if (!candidate) return segment;
        return {
          ...segment,
          dancers: segment.dancers.map((dancer) =>
            dancer.id === dancerId
              ? {
                  ...dancer,
                  x: candidate.x,
                  y: candidate.y,
                  trackId: candidate.trackId,
                  trackingState: candidate.trackingState,
                  identityConfidence: candidate.identityConfidence,
                  depthUncertain: candidate.confidence < 0.5,
                }
              : dancer,
          ),
          unassignedTracks: segment.unassignedTracks?.filter(
            (item) => item.trackId !== trackId,
          ),
          needsReview: true,
        };
      });
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: state.choreography.formations.map(rebindFormation),
        },
        autoAnalysis: state.autoAnalysis && analysisFormations && analysisSegments
          ? {
              ...state.autoAnalysis,
              formations: analysisFormations,
              segments: analysisSegments,
            }
          : state.autoAnalysis,
      });
    }
    case "SET_SELECTED_FORMATION_ID":
      return { ...state, selectedFormationId: action.payload };
    case "UNDO_FORMATION_EDIT": {
      if (state.formationEditHistoryPast.length === 0) return state;
      const previous =
        state.formationEditHistoryPast[
          state.formationEditHistoryPast.length - 1
        ];
      const restored = applyFormationEditSnapshot(state, previous);
      return {
        ...restored,
        formationEditHistoryPast:
          state.formationEditHistoryPast.slice(0, -1),
        formationEditHistoryFuture: [
          { ...takeFormationEditSnapshot(state), previewOnly: previous.previewOnly },
          ...state.formationEditHistoryFuture,
        ],
      };
    }
    case "REDO_FORMATION_EDIT": {
      if (state.formationEditHistoryFuture.length === 0) return state;
      const next = state.formationEditHistoryFuture[0];
      const restored = applyFormationEditSnapshot(state, next);
      return {
        ...restored,
        formationEditHistoryPast: [
          ...state.formationEditHistoryPast,
          { ...takeFormationEditSnapshot(state), previewOnly: next.previewOnly },
        ],
        formationEditHistoryFuture:
          state.formationEditHistoryFuture.slice(1),
      };
    }
    case "MARK_PROJECT_SAVED":
      return action.payload.projectId === state.projectId
        ? { ...state, savedDraftFingerprint: action.payload.fingerprint }
        : state;
    case "RESTORE_PROJECT_DATA": {
      const restored: ChoreographyState = {
        ...state,
        ...createLocalProjectIdentity(),
        ...(action.payload.projectId ? { projectId: action.payload.projectId } : {}),
        ...(action.payload.projectCreatedAt ? { projectCreatedAt: action.payload.projectCreatedAt } : {}),
        sourceRevision: state.sourceRevision + 1,
        activeAnalysisRequestId: null,
        videoError: undefined,
        videoRect: null,
        extraPoints: [],
        videoInfo: action.payload.videoInfo,
        videoMetadata: action.payload.videoMetadata ?? null,
        savedDraftFingerprint: null,
        videoStatus: action.payload.videoStatus,
        calibration: action.payload.calibration,
        confirmedIds: action.payload.confirmedIds,
        correctionPointsMap: action.payload.correctionPointsMap,
        correctedPathsMap: action.payload.correctedPathsMap,
        editHistoryPast: [],
        editHistoryFuture: [],
        choreography: {
          ...initialChoreography,
          ...action.payload.project,
          beatMarkers: action.payload.beatMarkers ?? [],
          waveform: [],
          dancers: [],
          formations: action.payload.formations,
          formationMarkers: action.payload.formationMarkers,
        },
        selectedFormationId: action.payload.selectedFormationId,
        autoAnalysis: action.payload.autoAnalysis?.applicationStatus === "preview" ? null : action.payload.autoAnalysis ?? null,
        analysisPreview: action.payload.analysisPreview ?? (action.payload.autoAnalysis?.applicationStatus === "preview" ? action.payload.autoAnalysis : null),
        reviewSource: action.payload.reviewSource ?? (action.payload.analysisPreview || action.payload.autoAnalysis?.applicationStatus === "preview" ? "preview" : "current"),
        formationTransitions: action.payload.formationTransitions ?? [],
        formationEditHistoryPast: [],
        formationEditHistoryFuture: [],
      };
      return action.payload.isSaved
        ? { ...restored, savedDraftFingerprint: projectDraftFingerprint(restored) }
        : restored;
    }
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

  return (
    <ChoreographyContext.Provider value={{ state, dispatch }}>
      {children}
    </ChoreographyContext.Provider>
  );
}
