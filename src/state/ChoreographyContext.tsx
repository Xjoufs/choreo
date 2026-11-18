import { createContext, useReducer, type Dispatch, type ReactNode } from "react";

import type { Choreography, StagePoint, StageCalibration, VideoInfo, VideoStatus, VideoError } from "../types";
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
import { describeRows, regularizeFormation } from "../cv/formationShape";
import { withoutFormation } from "../cv/identityAnalysis";

export type ReviewSource = "current" | "preview";
export interface AnalysisTicket {
  sourceRevision: number;
  requestId: string;
}
export interface ReviewTarget {
  source: ReviewSource;
  processedAt?: string;
}

type EditablePatch = Partial<
  Pick<ChoreographyState, "confirmedIds" | "correctionPointsMap" | "correctedPathsMap" | "calibration">
>;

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
  videoInfo: null,
  videoMetadata: null,
  savedDraftFingerprint: null,
  videoStatus: "none",
  videoError: undefined,
  calibration: null,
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
  | { type: "REPLACE_VIDEO"; payload: VideoInfo }
  | { type: "RELINK_VIDEO"; payload: VideoInfo }
  | { type: "SET_VIDEO_DURATION"; payload: { uri: string; duration: number } }
  | { type: "SET_VIDEO_STATUS"; payload: VideoStatus }
  | { type: "SET_VIDEO_ERROR"; payload: VideoError | undefined }
  | { type: "SET_CALIBRATION"; payload: StageCalibration }
  | { type: "CLEAR_CALIBRATION" }
  | { type: "APPLY_EDIT_PATCH"; payload: EditablePatch }
  | { type: "ADD_FORMATION"; payload: Formation }
  /** 按时间插入一个队形；离已有队形不到 FORMATION_MIN_GAP 秒时不插入。 */
  | { type: "INSERT_FORMATION"; payload: Formation }
  | { type: "RENAME_FORMATION"; payload: { formationId: string; name: string } }
  | { type: "UPDATE_FORMATION_DANCERS"; payload: { formationId: string; dancers: FormationDancer[] } }
  /**
   * 对调两个编号：从 time 起的所有队形（或只对 formationId 这一个队形），a 号与 b 号互换站位。
   * 只换位置相关的字段，编号、名字、颜色留在原编号上；其他手动改动都保留。可用 UNDO_FORMATION_EDIT 撤销。
   */
  | { type: "SWAP_DANCERS_FROM"; payload: { time: number; a: number; b: number; formationId?: string } }
  | { type: "SET_FORMATION_TIME"; payload: { formationId: string; videoTime: number } }
  | { type: "SET_DANCER_COLOR"; payload: { dancerId: number; color: string } }
  | { type: "SET_DANCER_COLORS"; payload: { dancerIds: number[]; color: string } }
  | { type: "DELETE_FORMATION"; payload: string }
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
        /** Set when the project's video is known to be missing at restore time. */
        videoError?: VideoError;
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

/** 两个队形的时间至少相差这么多秒；更近就当作同一时刻。 */
export const FORMATION_MIN_GAP = 0.5;

const SHAPE_LABELS: Partial<Record<NonNullable<Formation["shape"]>, string>> = {
  row: "一排", column: "一列", diagonal: "斜线", triangle: "三角形", v: "V 字形", "inverted-v": "倒 V 字形", free: "自由队形",
};
const NAME_SHAPE_SEPARATOR = " · ";

/**
 * 站位变了以后，让识别出来的队形的形状信息跟上：重算 shape / shapeRows，
 * 名字还是「队形 3 · 2-1-2」这种自动格式时只换 " · " 后面的部分。
 * 没有形状信息的（手动建的）队形、后缀已被用户改掉的名字都不动。
 */
/** a 号与 b 号互换站位（位置、前后层、跟踪信息）；编号、名字、颜色不动。两人缺一个时原样返回。 */
export function swapDancerPlacement(dancers: FormationDancer[], a: number, b: number): FormationDancer[] {
  const da = dancers.find((d) => d.id === a);
  const db = dancers.find((d) => d.id === b);
  if (!da || !db) return dancers;
  const placement = (d: FormationDancer) => ({
    x: d.x, y: d.y, depthLayer: d.depthLayer, depthUncertain: d.depthUncertain,
    trackId: d.trackId, trackingState: d.trackingState, identityConfidence: d.identityConfidence,
  });
  const clean = (d: FormationDancer) => {
    const out = { ...d } as Record<string, unknown>;
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out as unknown as FormationDancer;
  };
  return dancers.map((d) => d.id === a ? clean({ ...d, ...placement(db) })
    : d.id === b ? clean({ ...d, ...placement(da) }) : d);
}

function withShapeOfDancers(formation: Formation, dancers: FormationDancer[]): Formation {
  const next = { ...formation, dancers, isManuallyEdited: true };
  if (formation.shape === undefined) return next;
  const fitted = regularizeFormation(dancers);
  const previousLabel = formation.shape === "rows"
    ? describeRows(formation.shapeRows ?? []) : SHAPE_LABELS[formation.shape];
  const separator = formation.name.lastIndexOf(NAME_SHAPE_SEPARATOR);
  const automaticName = separator >= 0 &&
    formation.name.slice(separator + NAME_SHAPE_SEPARATOR.length) === previousLabel;
  return {
    ...next,
    shape: fitted.shape,
    shapeRows: fitted.rows,
    name: automaticName
      ? formation.name.slice(0, separator + NAME_SHAPE_SEPARATOR.length) + fitted.label
      : formation.name,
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
    case "REPLACE_VIDEO":
      return {
        ...state,
        videoInfo: action.payload,
        videoMetadata: null,
        videoStatus: "loading",
        videoError: undefined,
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
      return { ...state, calibration: action.payload };
    case "CLEAR_CALIBRATION":
      return { ...state, calibration: null };
    case "APPLY_EDIT_PATCH":
      return { ...state, ...action.payload };
    case "ADD_FORMATION":
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: [...state.choreography.formations, action.payload],
        },
      });
    case "INSERT_FORMATION": {
      const { videoTime, formationId } = action.payload;
      const duration = state.videoInfo?.duration ?? state.videoMetadata?.duration;
      const existing = state.choreography.formations;
      if (!Number.isFinite(videoTime) || videoTime < 0 ||
        (duration != null && duration > 0 && videoTime > duration) ||
        existing.some((formation) => formation.formationId === formationId ||
          Math.abs(formation.videoTime - videoTime) < FORMATION_MIN_GAP)) return state;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: [...existing, action.payload].sort((a, b) => a.videoTime - b.videoTime),
        },
      });
    }
    case "RENAME_FORMATION": {
      const name = action.payload.name.trim();
      const target = state.choreography.formations.find((formation) => formation.formationId === action.payload.formationId);
      if (!name || !target || target.name === name) return state;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: state.choreography.formations.map((formation) =>
            formation === target ? { ...formation, name, isManuallyEdited: true } : formation),
        },
      });
    }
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
              ? withShapeOfDancers(f, dancers)
              : f,
          ),
        },
      });
    }
    case "SWAP_DANCERS_FROM": {
      const { time, a, b, formationId } = action.payload;
      if (a === b) return state;
      let changed = false;
      const formations = state.choreography.formations.map((formation) => {
        const inScope = formationId !== undefined
          ? formation.formationId === formationId
          : formation.videoTime >= time - 0.02;
        if (!inScope) return formation;
        const swapped = swapDancerPlacement(formation.dancers, a, b);
        if (swapped === formation.dancers) return formation;
        changed = true;
        return { ...formation, dancers: swapped, isManuallyEdited: true };
      });
      if (!changed) return state;
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations },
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
      // 连同它的时间标记、进出它的过渡一起去掉，否则会留下一段永远确认不掉的过渡；
      // 「队形 N · 形状」这种自动起的名字按顺序重排。
      const renumbered = filtered.map((formation, index) => /^队形 \d+ · /.test(formation.name)
        ? { ...formation, name: formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) } : formation);
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: renumbered,
          formationMarkers: state.choreography.formationMarkers.filter((marker) => marker.linkedFormationId !== action.payload),
        },
        formationTransitions: state.formationTransitions.filter((transition) =>
          transition.fromFormationId !== action.payload && transition.toFormationId !== action.payload),
        autoAnalysis: state.autoAnalysis ? withoutFormation(state.autoAnalysis, action.payload) : state.autoAnalysis,
        selectedFormationId: nextSelected,
      });
    }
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
        videoError: action.payload.videoError,
        videoInfo: action.payload.videoInfo,
        videoMetadata: action.payload.videoMetadata ?? null,
        savedDraftFingerprint: null,
        videoStatus: action.payload.videoStatus,
        calibration: action.payload.calibration,
        confirmedIds: action.payload.confirmedIds,
        correctionPointsMap: action.payload.correctionPointsMap,
        correctedPathsMap: action.payload.correctedPathsMap,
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
