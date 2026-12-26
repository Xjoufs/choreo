import { anonymousIdRegistry } from "../cv/anonymousIds";
import { createContext, useReducer, type Dispatch, type ReactNode } from "react";

import type { Choreography, StageCalibration, VideoInfo, VideoStatus, VideoError } from "../types";
import type { Formation, FormationDancer, VacatedSpots } from "../types/formation";
import type { AutoFormationAnalysisRun, FormationTransition } from "../types/nativePose";
import {
  applyDancerColor,
  dancerNames,
  normalizeDancerColor,
} from "../utils/dancerAppearance";
import {
  applyFormationEditSnapshot,
  takeFormationEditSnapshot,
  type FormationEditSnapshot,
} from "./formationEditHistory";
import { createLocalProjectIdentity, DEFAULT_PROJECT_TITLE } from "../services/projectIdentity";
import type { ProjectDraft, ProjectRestoreData, ReplacedWork, ReviewSource, UnfinishedNaming } from "../types/project";
import { withShapeOfDancers } from "../cv/formationShape";
import { confirmedFormation, formationWithSwap, placedBack, reviewReasonsAmong, runRenumberedFrom, swapKeepingEdits, swappedBackHere, transitionsFromNeighbours, undoesLatestSwap, withoutConfirmation, withoutFormation, withPeopleMoved } from "../cv/runCorrections";
import { ADDED_FORMATION_NAME, FORMATION_MIN_GAP } from "../utils/addFormation";
import { withoutSettledDepthDoubts } from "../utils/depthUncertainty";
import { buildFormationTimeline } from "../cv/formationTimeline";
import { planFormationRange, planOrderSwap, withFormationAdded } from "../cv/planFormationRange";

export interface AnalysisTicket {
  sourceRevision: number;
  requestId: string;
}
export interface ReviewTarget {
  source: ReviewSource;
  processedAt?: string;
}
export interface SavedAsCopyEvent {
  projectId: string;
  title: string;
  seq: number;
}
export interface SavedAsCopyPayload {
  projectId: string;
  projectCreatedAt: string;
  title: string;
  originalTitle: string;
}

type EditablePatch = Partial<Pick<ChoreographyState, "calibration">>;

/* ─── State ───────────────────────────────────────────── */

export interface ChoreographyState extends ProjectDraft {
  /** 项目内容版本号：每个修改项目内容的 action 递增 1；选中、播放状态等非内容 action 不递增。 */
  revision: number;
  /** 最近一次成功存盘对应的版本号；null 表示尚未保存。 */
  savedRevision: number | null;
  /** 当前草稿是否来自尚未另存的示例模板；首次修改保存后另存为新作品并置为 false。 */
  isDemo?: boolean;
  /** 示例首次修改另存为新作品时的一次性事件，供前端据此提示「已另存为你的作品」。 */
  savedAsCopyEvent?: SavedAsCopyEvent | null;
  /** @deprecated Kept optional only for backward compatibility with legacy test stubs. */
  savedDraftFingerprint?: string | null;
  sourceRevision: number;
  activeAnalysisRequestId: string | null;

  /** 视频加载状态 */
  videoStatus: VideoStatus;
  /** 错误详情 */
  videoError: VideoError | undefined;

  /** 当前选中的队形 ID（T-051） */
  selectedFormationId: string | null;
  /** Undo history for formation edits (snapshots of formations array). */
  formationEditHistoryPast: FormationEditSnapshot[];
  /** Redo history for formation edits. */
  formationEditHistoryFuture: FormationEditSnapshot[];
}

const initialChoreography: Choreography = {
  title: DEFAULT_PROJECT_TITLE,
  formations: [],
};

export const initialChoreographyState: ChoreographyState = {
  ...createLocalProjectIdentity(),
  revision: 0,
  savedRevision: 0,
  isDemo: false,
  savedAsCopyEvent: null,
  sourceRevision: 0,
  activeAnalysisRequestId: null,
  analysisPreview: null,
  reviewSource: "current",
  choreography: initialChoreography,
  videoInfo: null,
  videoMetadata: null,
  videoStatus: "none",
  videoError: undefined,
  calibration: null,
  selectedFormationId: null,
  autoAnalysis: null,
  formationTransitions: [],
  formationEditHistoryPast: [],
  formationEditHistoryFuture: [],
};

/* ─── Actions ──────────────────────────────────────────── */

type ChoreographyAction =
  | { type: "DISCARD_UNSAVED_CHANGES"; payload: { projectId: string; revision: number } }
  | {
      type: "MARK_PROJECT_SAVED";
      payload: {
        projectId: string;
        revision?: number;
        fingerprint?: string;
        savedAsCopy?: SavedAsCopyPayload;
      };
    }
  | { type: "CLEAR_SAVED_AS_COPY_EVENT" }
  | { type: "RENAME_PROJECT"; payload: string }
  | { type: "REPLACE_VIDEO"; payload: VideoInfo }
  | { type: "RELINK_VIDEO"; payload: VideoInfo }
  | { type: "SET_VIDEO_DURATION"; payload: { uri: string; duration: number } }
  /** 这段视频逐帧找完人了。见 VideoInfo.scanned。 */
  | { type: "MARK_VIDEO_SCANNED"; payload: { uri: string } }
  /** 点名点完一次就记下来（naming 是到现在为止的全部）；null 是不要了、从头点。 */
  | { type: "SAVE_NAMING"; payload: { uri: string; naming: UnfinishedNaming | null } }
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
   * 软件排好的站位（增减人、换摆法、用视频此刻替换）：一次换掉若干个队形的，算一步可撤销的修改。点过的「正确」不再算。
   * replaceLast：先退回上一步修改之前再套这次的（同一次重排里换摆法、改范围，撤销时一步回到重排之前）。
   * 只有上一步就是同一次重排时才能传 true，由 useFormationRefit 保证。
   */
  | { type: "REFIT_FORMATIONS"; payload: { patches: Array<{ formationId: string; dancers: FormationDancer[]; vacated?: VacatedSpots }>; replaceLast?: boolean } }
  /**
   * 对调两个编号：从 time 起的所有队形（或只对 formationId 这一个队形），a 号与 b 号互换站位。
   * 只换位置相关的字段，编号、名字、颜色留在原编号上；其他手动改动都保留。可用 UNDO_FORMATION_EDIT 撤销。
   */
  | { type: "SWAP_DANCERS_FROM"; payload: { time: number; a: number; b: number; formationId?: string } }
  /** 采用后改号（对调 / 补点名）：换掉采用的分析（逐帧编号已改），作品里的队形和过渡按给定的来；可撤销。 */
  | { type: "APPLY_IDENTITY_CORRECTION"; payload: { analysis: AutoFormationAnalysisRun; formations: Formation[]; transitions: FormationTransition[] } }
  /** 改一个队形从几秒到几秒（能不能改先用 formationRangeProblem 查，查不过的这里不收）。 */
  /** swapOrder：那一段正被紧挨着的手工队形占着，两个对调先后（页面先问过人，见 planOrderSwap）。 */
  | { type: "SET_FORMATION_RANGE"; payload: { formationId: string; startTime: number; endTime: number }; swapOrder?: boolean }
  | { type: "RENAME_DANCER"; payload: { dancerId: number; name: string } }
  | { type: "SET_DANCER_COLOR"; payload: { dancerId: number; color: string } }
  | { type: "SET_DANCER_COLORS"; payload: { dancerIds: number[]; color: string } }
  | { type: "DELETE_FORMATION"; payload: string }
  | { type: "BEGIN_AUTO_FORMATION_ANALYSIS"; payload: AnalysisTicket }
  | { type: "CANCEL_AUTO_FORMATION_ANALYSIS"; payload: string }
  | { type: "SET_AUTO_FORMATION_ANALYSIS"; payload: AutoFormationAnalysisRun | null; ticket?: AnalysisTicket }
  | { type: "SET_REVIEW_SOURCE"; payload: ReviewSource }
  /** 现在的和「换成新的」时换下来的那一份互换（没有换下来的就不动）；可撤销，再来一次又换回去。 */
  | { type: "SWAP_REPLACED_WORK" }
  | { type: "SET_FORMATION_TRANSITIONS"; payload: FormationTransition[] }
  | {
      type: "APPLY_AUTO_FORMATION_ANALYSIS";
      payload: AutoFormationAnalysisRun;
      replaceExisting?: boolean;
      sourceRevision?: number;
      expectedPreview?: AutoFormationAnalysisRun;
    }
  | { type: "CONFIRM_FORMATION_REVIEW"; payload: string; target?: ReviewTarget }
  | { type: "CONFIRM_TRANSITION_REVIEW"; payload: string; target?: ReviewTarget }
  | { type: "SET_SELECTED_FORMATION_ID"; payload: string | null }
  | { type: "UNDO_FORMATION_EDIT" }
  | { type: "REDO_FORMATION_EDIT" }
  | { type: "RESTORE_PROJECT_DATA"; payload: ProjectRestoreData };

function nextRevision(state: ChoreographyState): number {
  return (typeof state.revision === "number" ? state.revision : 0) + 1;
}

/** 作品里现在的这一份，换下来时整份收起。 */
function currentWork(state: ChoreographyState): ReplacedWork {
  return { formations: state.choreography.formations, autoAnalysis: state.autoAnalysis, formationTransitions: state.formationTransitions };
}

function withFormationEditHistory(
  state: ChoreographyState,
  patch: Partial<ChoreographyState>,
): ChoreographyState {
  return {
    ...state,
    ...patch,
    revision: nextRevision(state),
    formationEditHistoryPast: [
      ...state.formationEditHistoryPast,
      { ...takeFormationEditSnapshot(state), previewOnly: Object.keys(patch).every((key) => key === "analysisPreview") },
    ],
    formationEditHistoryFuture: [],
  };
}

/** 一个队形的代表时刻变了：换上新的队形表，并把它前后两段过渡的时间跟着改、标成待确认。 */
function withRetimedFormation(state: ChoreographyState, formations: Formation[], formationId: string): ChoreographyState {
  const retimeTransition = (transition: FormationTransition): FormationTransition => {
    if (transition.fromFormationId !== formationId && transition.toFormationId !== formationId) return transition;
    const from = formations.find((formation) => formation.formationId === transition.fromFormationId);
    const to = formations.find((formation) => formation.formationId === transition.toFormationId);
    if (!from || !to) return transition;
    return { ...transition, startTime: from.videoTime, endTime: to.videoTime,
      duration: to.videoTime - from.videoTime, needsReview: true };
  };
  return withFormationEditHistory(state, {
    choreography: { ...state.choreography, formations },
    formationTransitions: state.formationTransitions.map(retimeTransition),
    autoAnalysis: state.autoAnalysis ? {
      ...state.autoAnalysis,
      formationTransitions: state.autoAnalysis.formationTransitions.map(retimeTransition),
    } : null,
  });
}

/** 一个队形换了先后：队形表按时间重排，它原来连着前后两个队形的过渡不再相邻，去掉。 */
function withReorderedFormation(state: ChoreographyState, formations: Formation[], formationId: string): ChoreographyState {
  const kept = (transitions: FormationTransition[]) => transitionsFromNeighbours(
    transitions.filter((transition) => transition.fromFormationId !== formationId && transition.toFormationId !== formationId), formations);
  return withFormationEditHistory(state, {
    choreography: { ...state.choreography, formations: [...formations].sort((a, b) => a.videoTime - b.videoTime) },
    formationTransitions: kept(state.formationTransitions),
    autoAnalysis: state.autoAnalysis
      ? { ...state.autoAnalysis, formationTransitions: kept(state.autoAnalysis.formationTransitions) } : null,
  });
}

/* ─── Reducer ──────────────────────────────────────────── */

/**
 * 用户改了一个队形里的站位（拖动、预设、增减人、换摆法）。不用确认的队形里，这次被挪动的人不再标「前后位置没把握」
 *（主人 2026-12-25）。还待确认的队形先不动，等点「正确」那一下全部去掉（confirmedFormation）。
 */
function withPlacedDancers(formation: Formation, dancers: FormationDancer[]): Formation {
  const placed = withShapeOfDancers(withPeopleMoved(formation, dancers), formation.needsReview === true ? dancers : withoutSettledDepthDoubts(dancers, formation.dancers));
  // 有人离开了这个队形：待确认原因里不再点他的名（盲审第六轮 3.3）。
  const reviewReasons = reviewReasonsAmong(placed.reviewReasons, new Set(dancers.map((dancer) => dancer.id)));
  return reviewReasons === placed.reviewReasons ? placed : { ...placed, reviewReasons };
}

export function choreographyReducer(
  state: ChoreographyState,
  action: ChoreographyAction,
): ChoreographyState {
  const next = reduceChoreography(state, action);
  if (!["RESTORE_PROJECT_DATA", "ADD_FORMATION", "INSERT_FORMATION", "APPLY_EDIT_PATCH",
    "SET_AUTO_FORMATION_ANALYSIS", "APPLY_AUTO_FORMATION_ANALYSIS", "APPLY_IDENTITY_CORRECTION", "SWAP_REPLACED_WORK"].includes(action.type)) return next;
  if (next === state || (next.choreography.formations === state.choreography.formations &&
      next.autoAnalysis === state.autoAnalysis && next.analysisPreview === state.analysisPreview)) return next;
  const ids = anonymousIdRegistry();
  const formations = ids.formations(next.choreography.formations);
  const autoAnalysis = next.autoAnalysis && ids.analysis(next.autoAnalysis);
  const analysisPreview = next.analysisPreview && ids.analysis(next.analysisPreview);
  if (formations === next.choreography.formations && autoAnalysis === next.autoAnalysis && analysisPreview === next.analysisPreview) return next;
  return { ...next, choreography: { ...next.choreography, formations }, autoAnalysis, analysisPreview };
}

function reduceChoreography(state: ChoreographyState, action: ChoreographyAction): ChoreographyState {
  // Reuse the linked-analysis edits against exactly one selected data set.
  if ("target" in action && action.target) {
    const analysis = action.target.source === "preview" ? state.analysisPreview : state.autoAnalysis;
    if (action.target.processedAt !== undefined && analysis?.processedAt !== action.target.processedAt) return state;
    if (action.target.source === "preview") {
      if (!analysis) return state;
      const previewState = {
        ...state,
        choreography: { ...state.choreography, formations: analysis.formations },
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
    case "RENAME_PROJECT": {
      const title = action.payload.trim().slice(0, 40);
      return title && title !== state.choreography.title
        ? { ...state, revision: nextRevision(state), choreography: { ...state.choreography, title } }
        : state;
    }
    case "REPLACE_VIDEO": {
      // 更换视频不撤销手动编辑。把每个快照都和旧视频断开，避免撤销、重做或换回旧队形时复活旧分析。
      const detached = (back: ReplacedWork | null | undefined) => ({
        autoAnalysis: null,
        analysisPreview: null,
        reviewSource: "current" as const,
        formationTransitions: [],
        ...(back ? { replacedWork: { ...back, autoAnalysis: null, formationTransitions: [] } } : {}),
      });
      const history = (snapshots: FormationEditSnapshot[]) => snapshots
        .filter((snapshot) => !snapshot.previewOnly)
        .map((snapshot) => ({ ...snapshot, ...detached(snapshot.replacedWork) }));
      return {
        ...state,
        revision: nextRevision(state),
        videoInfo: action.payload,
        videoMetadata: null,
        videoStatus: "loading",
        videoError: undefined,
        sourceRevision: state.sourceRevision + 1,
        activeAnalysisRequestId: null,
        ...detached(state.replacedWork),
        formationEditHistoryPast: history(state.formationEditHistoryPast),
        formationEditHistoryFuture: history(state.formationEditHistoryFuture),
        calibration: null,
        selectedFormationId: null,
        unfinishedNaming: null,
      };
    }
    case "RELINK_VIDEO":
      return {
        ...state,
        revision: nextRevision(state),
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
        revision: nextRevision(state),
        videoInfo: { ...state.videoInfo, duration: action.payload.duration },
      };
    case "MARK_VIDEO_SCANNED": {
      // 只动作品里的记号，不动 sourceRevision：那是「换了视频」的信号，识别那头会把手里的逐帧结果扔掉。
      if (state.videoInfo?.uri !== action.payload.uri || state.videoInfo.scanned) return state;
      return { ...state, revision: nextRevision(state), videoInfo: { ...state.videoInfo, scanned: true } };
    }
    case "SAVE_NAMING": {
      // 和上面一样不动 sourceRevision：正在点的这一次识别还要接着走。
      const { uri, naming } = action.payload;
      if (state.videoInfo?.uri !== uri || (!naming && !state.unfinishedNaming)) return state;
      return { ...state, revision: nextRevision(state), unfinishedNaming: naming };
    }
    case "SET_VIDEO_STATUS":
      return { ...state, videoStatus: action.payload };
    case "SET_VIDEO_ERROR":
      return { ...state, videoError: action.payload };
    case "SET_CALIBRATION":
      return { ...state, revision: nextRevision(state), calibration: action.payload };
    case "CLEAR_CALIBRATION":
      return state.calibration === null
        ? state
        : { ...state, revision: nextRevision(state), calibration: null };
    case "APPLY_EDIT_PATCH":
      return { ...state, ...action.payload, revision: nextRevision(state) };
    case "ADD_FORMATION":
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: [...state.choreography.formations, action.payload],
        },
      });
    case "INSERT_FORMATION": {
      const { videoTime, formationId } = action.payload;
      const existing = state.choreography.formations;
      // 不拿视频长度拦：队形可以排到视频结束之后（主人 2026-12-25）。
      if (!Number.isFinite(videoTime) || videoTime < 0 ||
        existing.some((formation) => formation.formationId === formationId ||
          Math.abs(formation.videoTime - videoTime) < FORMATION_MIN_GAP)) return state;
      // 站位是照旁边那个队形复制的，认得出形状的当场就把形状记上：不然一模一样的两个，一个叫「圆形」，一个叫「新加」（盲审第八轮复查）。
      const added = action.payload.shape === undefined && ADDED_FORMATION_NAME.test(action.payload.name)
        ? withShapeOfDancers(action.payload, action.payload.dancers) : action.payload;
      const formations = withFormationAdded(existing, added,
        buildFormationTimeline(existing, state.autoAnalysis?.segments, state.videoInfo?.duration ?? state.videoMetadata?.duration));
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations },
        formationTransitions: transitionsFromNeighbours(state.formationTransitions, formations),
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
    case "SET_FORMATION_RANGE": {
      const plan = (action.swapOrder ? planOrderSwap : planFormationRange)(state.choreography.formations, state.autoAnalysis?.segments,
        state.videoInfo?.duration ?? state.videoMetadata?.duration, action.payload);
      if (!plan) return state;
      const { formationId } = action.payload;
      if (plan.reordered) return withReorderedFormation(state, plan.formations, formationId);
      return plan.momentMoved ? withRetimedFormation(state, plan.formations, formationId)
        : withFormationEditHistory(state, { choreography: { ...state.choreography, formations: plan.formations } });
    }
    case "UPDATE_FORMATION_DANCERS": {
      const { formationId, dancers } = action.payload;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: state.choreography.formations.map((f) =>
            f.formationId === formationId
              ? withPlacedDancers(f, dancers)
              : f,
          ),
        },
      });
    }
    case "REFIT_FORMATIONS": {
      const { patches, replaceLast } = action.payload;
      const last = state.formationEditHistoryPast[state.formationEditHistoryPast.length - 1];
      const base: ChoreographyState = replaceLast && last
        ? { ...applyFormationEditSnapshot(state, last), formationEditHistoryPast: state.formationEditHistoryPast.slice(0, -1) }
        : state;
      const byId = new Map(patches.map((patch) => [patch.formationId, patch]));
      if (!base.choreography.formations.some((f) => byId.has(f.formationId))) return state;
      return withFormationEditHistory({ ...base, revision: state.revision }, {
        choreography: {
          ...base.choreography,
          formations: base.choreography.formations.map((f) => {
            const patch = byId.get(f.formationId);
            if (!patch) return f;
            // 人点过的「正确」说的不是这一份站位了。也不标待确认：加进来的人视频里没有，对着视频看不出对不对，
            // 给整支舞加一个人就多出七个待确认，也没什么可看的（盲审第十轮 4.2）。
            // 空位的记录跟着这次增减人走：去掉人时记下，加人顶上以后（或换了摆法）就不再留（cv/vacatedSpots）。
            const { vacated: _used, ...next } = withPlacedDancers(withoutConfirmation(f), patch.dancers);
            return patch.vacated ? { ...next, vacated: patch.vacated } : next;
          }),
        },
      });
    }
    case "SWAP_DANCERS_FROM": {
      const { time, a, b, formationId } = action.payload;
      if (a === b) return state;
      const { formations } = state.choreography;
      const run = state.autoAnalysis?.applicationStatus === "applied" ? state.autoAnalysis : null;
      const only = formations.find((formation) => formation.formationId === formationId);
      const back = run && only && swappedBackHere(run, only, a, b)
        ? swapKeepingEdits(run, state.calibration, { formations, transitions: state.formationTransitions }, only.videoTime, a, b, { formationId: only.formationId }) : null;
      if (back) return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations: back.formations }, autoAnalysis: { ...back.analysis, applicationStatus: "applied" },
      });
      const renumbered = formationId === undefined ? runRenumberedFrom(run, formations, time, a, b) : null;
      const undone = run && renumbered && undoesLatestSwap(run, renumbered) ? run : null;
      const next = formations.map((formation) =>
        (formationId !== undefined ? formation.formationId !== formationId : formation.videoTime < time - 0.02) ? formation
          : undone ? placedBack(formation, undone, time, a, b)
          : formationWithSwap(formation, a, b, formationId !== undefined ? "this-only" : "from-here", renumbered !== null));
      if (next.every((formation, index) => formation === formations[index])) return state;
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations: next },
        ...(renumbered ? { autoAnalysis: { ...renumbered, applicationStatus: "applied" as const } } : {}),
      });
    }
    case "APPLY_IDENTITY_CORRECTION": {
      const { analysis, formations, transitions } = action.payload;
      if (!state.autoAnalysis || state.autoAnalysis.applicationStatus !== "applied") return state;
      const selected = formations.some((formation) => formation.formationId === state.selectedFormationId)
        ? state.selectedFormationId
        : formations[0]?.formationId ?? null;
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations },
        autoAnalysis: { ...analysis, applicationStatus: "applied" },
        formationTransitions: transitions,
        selectedFormationId: selected,
      });
    }
    case "RENAME_DANCER": {
      // 名字跟着人走：同一个编号在每个队形里都是这个名字（和颜色一样），算一次可撤销的修改。
      const { dancerId } = action.payload;
      const name = action.payload.name.trim() || String(dancerId);
      // "?"位（没认出来的人）不跟着改：它的 id 只属于它那一张卡（审查第 1 轮必须改 3）。
      const sameDancer = (dancer: FormationDancer) => dancer.id === dancerId && !dancer.unidentified;
      if (!state.choreography.formations.some((formation) => formation.dancers.some((dancer) => sameDancer(dancer) && dancer.name !== name))) return state;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: state.choreography.formations.map((formation) =>
            formation.dancers.some((dancer) => sameDancer(dancer) && dancer.name !== name)
              ? {
                ...formation,
                dancers: formation.dancers.map((dancer) => sameDancer(dancer) ? { ...dancer, name } : dancer),
                // 原始站位里的同一个人也改名（看「原始站位」时名字一致）。
                ...(formation.rawDancers ? { rawDancers: formation.rawDancers.map((dancer) => sameDancer(dancer) ? { ...dancer, name } : dancer) } : {}),
              }
              : formation),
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
          if (dancer.unidentified || !dancerIds.includes(dancer.id) || dancer.color === normalizedColor) return dancer;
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
      const filtered = state.choreography.formations.filter((formation) => formation.formationId !== action.payload);
      const nextSelected =
        state.selectedFormationId === action.payload
          ? filtered.length > 0
            ? filtered[filtered.length - 1].formationId
            : null
          : state.selectedFormationId;
      // 连同进出它的过渡一起去掉，否则会留下一段永远确认不掉的过渡；
      // 「队形 N · 形状」这种自动起的名字按顺序重排。
      const renumbered = filtered.map((formation, index) => /^队形 \d+ · /.test(formation.name)
        ? { ...formation, name: formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) } : formation);
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: renumbered,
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
        return { ...state, revision: nextRevision(state), autoAnalysis: action.payload };
      }
      // New candidates supersede previous preview edits, while current-work undo stays usable.
      const rebaseHistory = (history: FormationEditSnapshot[]) => history
        .filter((snapshot) => !snapshot.previewOnly)
        .map((snapshot) => ({ ...snapshot, analysisPreview: action.payload }));
      return {
        ...state,
        revision: nextRevision(state),
        analysisPreview: action.payload,
        reviewSource: action.payload ? "preview" : "current",
        activeAnalysisRequestId: null,
        // 点名已经变成了识别结果（结果里也存着每一次点的），半成品不用再留。
        unfinishedNaming: action.payload ? null : state.unfinishedNaming,
        formationEditHistoryPast: rebaseHistory(state.formationEditHistoryPast),
        formationEditHistoryFuture: rebaseHistory(state.formationEditHistoryFuture),
      };
    case "SET_REVIEW_SOURCE":
      // 看哪一份也要存下来：选了「保留现在的」再退出，重开还是现在的那一份（盲审第七轮 3.4：以前不触发保存，重开又落在新识别的上）。
      return action.payload === state.reviewSource || (action.payload === "preview" && !state.analysisPreview)
        ? state : { ...state, revision: nextRevision(state), reviewSource: action.payload };
    case "SWAP_REPLACED_WORK": {
      const back = state.replacedWork;
      if (!back) return state;
      return withFormationEditHistory(state, {
        choreography: { ...state.choreography, formations: back.formations },
        selectedFormationId: back.formations[0]?.formationId ?? null,
        autoAnalysis: back.autoAnalysis,
        formationTransitions: back.formationTransitions,
        reviewSource: "current",
        replacedWork: currentWork(state),
      });
    }
    case "SET_FORMATION_TRANSITIONS":
      return { ...state, revision: nextRevision(state), formationTransitions: action.payload };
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
          revision: nextRevision(state),
          reviewSource: "preview",
          analysisPreview: {
            ...action.payload,
            applicationStatus: "preview",
          },
        };
      }
      // 重新识别的编号可能指向另一个人。只在确认采用时沿用当前作品的名字，不改预览或换下来的快照。
      // 更换视频会清空 autoAnalysis，即使还留着旧队形，名字也不能套到新视频上。
      const names = state.autoAnalysis?.applicationStatus === "applied" ? dancerNames(state.choreography.formations) : null;
      const named = (dancer: FormationDancer) => {
        const name = !dancer.unidentified && names?.get(dancer.id);
        return name && name !== dancer.name ? { ...dancer, name } : dancer;
      };
      const appliedAnalysis: AutoFormationAnalysisRun = {
        ...action.payload,
        ...(names?.size ? {
          formations: action.payload.formations.map((formation) => ({
            ...formation,
            dancers: formation.dancers.map(named),
            ...(formation.rawDancers ? { rawDancers: formation.rawDancers.map(named) } : {}),
          })),
          segments: action.payload.segments.map((segment) => ({ ...segment, dancers: segment.dancers.map(named) })),
        } : {}),
        applicationStatus: "applied",
      };
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations: appliedAnalysis.formations,
        },
        selectedFormationId:
          appliedAnalysis.formations[0]?.formationId ?? null,
        autoAnalysis: appliedAnalysis,
        analysisPreview: null,
        reviewSource: "current",
        formationTransitions: appliedAnalysis.formationTransitions,
        // 换下来的那一份留着，随时能换回来；本来就是空的作品没有东西可留。
        ...(state.choreography.formations.length > 0 ? { replacedWork: currentWork(state) } : {}),
      });
    }
    case "CONFIRM_FORMATION_REVIEW": {
      const formationId = action.payload;
      // 确认了就不再提示为什么待确认（设计稿 R-01），「前后位置没把握」的圈也全部去掉（主人 2026-12-25）。
      // 作品里的和识别结果里的两份一样处理：还没采用时页面上看的就是识别结果那一份。
      const resolveFormation = (formation: Formation): Formation =>
        formation.formationId === formationId ? confirmedFormation(formation) : formation;
      const formations = state.choreography.formations.map(resolveFormation);
      const autoAnalysis = state.autoAnalysis
        ? {
            ...state.autoAnalysis,
            formations: state.autoAnalysis.formations.map(resolveFormation),
            segments: state.autoAnalysis.segments.map((segment) =>
              segment.linkedFormationId === formationId
                ? { ...segment, needsReview: false, reviewReasons: undefined }
                : segment,
            ),
          }
        : null;
      return withFormationEditHistory(state, {
        choreography: {
          ...state.choreography,
          formations,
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
        revision: nextRevision(state),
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
        revision: nextRevision(state),
        formationEditHistoryPast: [
          ...state.formationEditHistoryPast,
          { ...takeFormationEditSnapshot(state), previewOnly: next.previewOnly },
        ],
        formationEditHistoryFuture:
          state.formationEditHistoryFuture.slice(1),
      };
    }
    case "MARK_PROJECT_SAVED": {
      if (action.payload.projectId !== state.projectId) return state;
      const nextSavedRevision =
        typeof action.payload.revision === "number"
          ? action.payload.revision
          : typeof state.revision === "number"
            ? state.revision
            : state.savedRevision;
      const copy = action.payload.savedAsCopy;
      if (copy) {
        const nextTitle =
          state.choreography.title === copy.originalTitle
            ? copy.title
            : state.choreography.title;
        return {
          ...state,
          projectId: copy.projectId,
          projectCreatedAt: copy.projectCreatedAt,
          isDemo: false,
          savedRevision: nextSavedRevision,
          savedDraftFingerprint: action.payload.fingerprint ?? state.savedDraftFingerprint,
          savedAsCopyEvent: {
            projectId: copy.projectId,
            title: copy.title,
            seq: (state.savedAsCopyEvent?.seq ?? 0) + 1,
          },
          choreography:
            nextTitle === state.choreography.title
              ? state.choreography
              : { ...state.choreography, title: nextTitle },
        };
      }
      return {
        ...state,
        savedRevision: nextSavedRevision,
        savedDraftFingerprint: action.payload.fingerprint ?? state.savedDraftFingerprint,
      };
    }
    case "DISCARD_UNSAVED_CHANGES":
      // 存不上、用户选了不保存并且离开了：这一版草稿不再算「还没存的修改」，之后再改会重新算。
      // 只认说的就是眼前这一版（同一个项目、同一个 revision），迟到的决定不算数。
      return action.payload.projectId !== state.projectId || action.payload.revision !== state.revision ||
        state.savedRevision === state.revision
        ? state
        : { ...state, savedRevision: state.revision };
    case "CLEAR_SAVED_AS_COPY_EVENT":
      return state.savedAsCopyEvent ? { ...state, savedAsCopyEvent: null } : state;
    case "RESTORE_PROJECT_DATA": {
      return {
        ...state,
        ...createLocalProjectIdentity(),
        ...(action.payload.projectId ? { projectId: action.payload.projectId } : {}),
        ...(action.payload.projectCreatedAt ? { projectCreatedAt: action.payload.projectCreatedAt } : {}),
        revision: 0,
        savedRevision: action.payload.isSaved ? 0 : null,
        isDemo: action.payload.isDemo === true,
        savedAsCopyEvent: null,
        savedDraftFingerprint: undefined,
        sourceRevision: state.sourceRevision + 1,
        activeAnalysisRequestId: null,
        videoError: action.payload.videoError,
        videoInfo: action.payload.videoInfo,
        videoMetadata: action.payload.videoMetadata ?? null,
        videoStatus: action.payload.videoStatus,
        calibration: action.payload.calibration,
        choreography: {
          ...initialChoreography,
          ...action.payload.project,
          formations: action.payload.formations,
        },
        selectedFormationId: action.payload.selectedFormationId,
        autoAnalysis: action.payload.autoAnalysis?.applicationStatus === "preview" ? null : action.payload.autoAnalysis ?? null,
        analysisPreview: action.payload.analysisPreview ?? (action.payload.autoAnalysis?.applicationStatus === "preview" ? action.payload.autoAnalysis : null),
        reviewSource: action.payload.reviewSource ?? (action.payload.analysisPreview || action.payload.autoAnalysis?.applicationStatus === "preview" ? "preview" : "current"),
        formationTransitions: action.payload.formationTransitions ?? [],
        replacedWork: action.payload.replacedWork ?? null,
        unfinishedNaming: action.payload.unfinishedNaming ?? null,
        formationEditHistoryPast: [],
        formationEditHistoryFuture: [],
      };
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
