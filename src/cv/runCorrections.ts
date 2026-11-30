/**
 * 识别结果出来以后用户做的改动：对调两个编号、删掉一个队形、把此刻存成队形、换掉一个队形的站位。
 * 都是「旧结果 → 新结果」的纯函数；需要重新切队形时调用 holdSegmentation / identityAnalysis。
 */
import { buildAutoFormationAnalysisRun } from "./autoFormationAnalysis";
import { withShapeOfDancers } from "./formationShape";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun, FormationTransition, IdentityRunMeta, NativePoseFrameDetection } from "../types/nativePose";
import { IDENTITY_MIN_DETECTION_SCORE } from "./identityFrames";
import { maxHeldDancersFor } from "./holdSegmentation";
import { assembleFormationRunFromFrames, MAX_FORMATIONS, withRegularShapes } from "./identityAnalysis";

/**
 * 改错：从 time 起把 a 号和 b 号对调。其中一个编号在某帧没有人时，等于把另一个人改成这个编号。
 * 研究里的错认大多是交叉处互换，一次对调修一段。
 */
export function swapDancersFrom(
  frames: NativePoseFrameDetection[],
  time: number,
  a: number,
  b: number,
): NativePoseFrameDetection[] {
  if (a === b) return frames;
  return frames.map((frame) => {
    if (frame.timestamp + 1e-6 < time) return frame;
    if (!frame.persons.some((person) => person.targetDancerId === a || person.targetDancerId === b)) return frame;
    return {
      ...frame,
      persons: frame.persons.map((person) => {
        if (person.targetDancerId !== a && person.targetDancerId !== b) return person;
        const next = person.targetDancerId === a ? b : a;
        return { ...person, targetDancerId: next, trackId: `dancer-${next}` };
      }),
    };
  });
}

export function withCorrection(meta: IdentityRunMeta, time: number, a: number, b: number): IdentityRunMeta {
  return { ...meta, corrections: [...(Array.isArray(meta.corrections) ? meta.corrections : []), { time, a, b }] };
}

/** 在预览结果上做一次对调并重新生成队形；不是身份阶段产出的结果或编号无效时原样返回。 */
export function rebuildWithSwap(
  run: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  time: number,
  a: number,
  b: number,
  options: {
    maxFormations?: number; minStableSeconds?: number;
    /** 用户眼下看到的队形与过渡（采用后是作品里的那份）；不给时用 run 自己的。已确认的状态从这里带回。 */
    current?: { formations: Formation[]; transitions: AutoFormationAnalysisRun["formationTransitions"] };
  } = {},
): AutoFormationAnalysisRun {
  const valid = (id: number) => Number.isInteger(id) && id >= 1 && id <= run.expectedPeople;
  if (!run.identity || !run.targetPoints || !valid(a) || !valid(b) || a === b || !Number.isFinite(time)) return run;
  const swapped = swapDancersFrom(run.frames, time, a, b);
  return carryReviewState(
    run,
    options.current ?? { formations: run.formations, transitions: run.formationTransitions },
    time,
    assembleFormationRunFromFrames({
      frames: swapped,
      expectedPeople: run.expectedPeople,
      sampleFps: run.sampleFps,
      maxFormations: options.maxFormations ?? MAX_FORMATIONS,
      minStableSeconds: options.minStableSeconds ?? 1.5,
      calibration,
      platform: run.platform,
      model: run.model,
      engine: run.engine,
      ...(run.processingTimeSeconds !== undefined ? { processingTimeSeconds: run.processingTimeSeconds } : {}),
      ...(run.nativeDiagnostics ? { nativeDiagnostics: run.nativeDiagnostics } : {}),
      targetPoints: run.targetPoints,
      identity: withCorrection(run.identity, time, a, b),
    }),
  );
}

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

/** 把 reviewReasons 中的舞者编号 a 与 b 互换并从小到大排序（同步互换 wholeDancerIds，C-09）。 */
export function swapReviewReasons(
  reasons: FormationReviewReason[] | undefined,
  a: number,
  b: number,
): FormationReviewReason[] | undefined {
  if (!reasons || reasons.length === 0 || a === b) return reasons;
  const swapIds = (ids: number[]) =>
    [...new Set(ids.map((id) => (id === a ? b : id === b ? a : id)))].sort((x, y) => x - y);
  let changed = false;
  const next = reasons.map((reason) => {
    const hitDancer = reason.dancerIds.includes(a) || reason.dancerIds.includes(b);
    const hitWhole = reason.wholeDancerIds?.includes(a) || reason.wholeDancerIds?.includes(b);
    if (!hitDancer && !hitWhole) return reason;
    changed = true;
    return {
      ...reason,
      dancerIds: swapIds(reason.dancerIds),
      ...(reason.wholeDancerIds ? { wholeDancerIds: swapIds(reason.wholeDancerIds) } : {}),
    };
  });
  return changed ? next : reasons;
}

/**
 * 只在一个队形里对调两人（用户说「这个队形里 3 号和 5 号反了」）：队形和站定段里的两人站位互换，
 * 这段站定时间内的逐帧编号也一起换，之后再「从此起对调」重建时不会把这次改动冲掉。其余队形不动。
 */
export function swapInFormation(run: AutoFormationAnalysisRun, formationId: string, a: number, b: number): AutoFormationAnalysisRun {
  const formation = run.formations.find((item) => item.formationId === formationId);
  if (a === b || !formation || !formation.dancers.some((d) => d.id === a) || !formation.dancers.some((d) => d.id === b)) return run;
  const segment = run.segments.find((item) => item.linkedFormationId === formationId);
  const frames = segment
    ? swapDancersFrom(run.frames, segment.startTime, a, b).map((frame, index) =>
        frame.timestamp - 1e-6 > segment.endTime ? run.frames[index] : frame)
    : run.frames;
  return {
    ...run,
    frames,
    formations: run.formations.map((item) => item.formationId === formationId
      ? {
          ...item,
          dancers: swapDancerPlacement(item.dancers, a, b),
          ...(item.rawDancers ? { rawDancers: swapDancerPlacement(item.rawDancers, a, b) } : {}),
          ...(item.reviewReasons ? { reviewReasons: swapReviewReasons(item.reviewReasons, a, b) } : {}),
        }
      : item),
    segments: run.segments.map((item) => item.linkedFormationId === formationId
      ? {
          ...item,
          dancers: swapDancerPlacement(item.dancers, a, b),
          ...(item.reviewReasons ? { reviewReasons: swapReviewReasons(item.reviewReasons, a, b) } : {}),
        }
      : item),
  };
}

/**
 * 之前的「对调」变成只点了两个人的点名：对调那一刻（逐帧编号已改好）这两人框的中心，归一化（审查 42-2）。
 * 找不到这两人的帧就跳过。
 */
export function correctionsAsClicks(
  run: AutoFormationAnalysisRun,
  corrections: Array<{ time: number; a: number; b: number }>,
  imageSize: { width: number; height: number },
  step: number,
): Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }> {
  const out: Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }> = [];
  for (const correction of corrections) {
    const frame = run.frames.find((item) => item.timestamp + 1e-6 >= correction.time && item.timestamp - correction.time <= step * 1.5);
    if (!frame) continue;
    const points = [correction.a, correction.b].flatMap((dancer) => {
      const person = frame.persons.find((item) => item.targetDancerId === dancer && item.trackingState !== "lost");
      if (!person || !(imageSize.width > 0) || !(imageSize.height > 0)) return [];
      return [{ dancer, x: (person.bbox.x1 + person.bbox.x2) / 2 / imageSize.width, y: (person.bbox.y1 + person.bbox.y2) / 2 / imageSize.height }];
    });
    if (points.length === 2 && !out.some((click) => Math.abs(click.pts - frame.timestamp) < step / 2)) out.push({ pts: frame.timestamp, points });
  }
  return out;
}

/** 舞者的名字和颜色是跟人走的（改一次全片生效）：重建出来的队形按编号从作品里带上（审查 41-5）；原始站位 rawDancers 一起带。 */
export function withDancerLooks(formations: Formation[], current: Formation[]): Formation[] {
  const looks = new Map<number, { name?: string; color?: string }>();
  for (const formation of current) {
    for (const dancer of formation.dancers) {
      if (!looks.has(dancer.id) && (dancer.name !== undefined || dancer.color !== undefined)) {
        looks.set(dancer.id, { name: dancer.name, color: dancer.color });
      }
    }
  }
  if (looks.size === 0) return formations;
  const withLook = (dancer: FormationDancer) => {
    const look = looks.get(dancer.id);
    if (!look) return dancer;
    return { ...dancer, ...(look.name !== undefined ? { name: look.name } : {}), ...(look.color !== undefined ? { color: look.color } : {}) };
  };
  return formations.map((formation) => ({
    ...formation,
    dancers: formation.dancers.map(withLook),
    ...(formation.rawDancers ? { rawDancers: formation.rawDancers.map(withLook) } : {}),
  }));
}

/** 重建后，落在用户删掉的时段里的队形去掉（补点名不能让删掉的队形回来，审查 41-3）。 */
export function withoutRemovedSpans(run: AutoFormationAnalysisRun, spans: Array<{ start: number; end: number }>): AutoFormationAnalysisRun {
  let out = run;
  for (const segment of run.segments) {
    if (spans.some((span) => segment.representativeTime >= span.start - 0.02 && segment.representativeTime <= span.end + 0.02)) {
      out = withoutFormation(out, segment.linkedFormationId);
    }
  }
  return out.identity ? { ...out, identity: { ...out.identity, ...(spans.length ? { removedSpans: spans } : {}) } } : out;
}

/** 把分析结果里队形的 id 换掉（队形、站定段、过渡一起；审查 41-6）。 */
function renameFormationIds(run: AutoFormationAnalysisRun, renamed: Map<string, string>): AutoFormationAnalysisRun {
  if (renamed.size === 0) return run;
  const id = (value: string) => renamed.get(value) ?? value;
  return {
    ...run,
    formations: run.formations.map((formation) => ({ ...formation, formationId: id(formation.formationId) })),
    segments: run.segments.map((segment) => ({ ...segment, linkedFormationId: id(segment.linkedFormationId) })),
    formationTransitions: run.formationTransitions.map((transition) => ({
      ...transition,
      fromFormationId: id(transition.fromFormationId),
      toFormationId: id(transition.toFormationId),
      transitionId: `transition-${id(transition.fromFormationId)}-${id(transition.toFormationId)}`,
    })),
  };
}

/** 改号以后作品里的结果：采用的分析（逐帧编号已改）+ 作品里的队形和过渡。 */
export interface IdentityCorrectionOutcome {
  analysis: AutoFormationAnalysisRun;
  formations: Formation[];
  transitions: FormationTransition[];
  /** 编号变了、已标待确认的手动改过 / 已确认的队形数。 */
  keptManual: number;
}

/** 给手动改过的队形加上「编号改过」的待确认原因（同类合并，时刻取最早）。 */
export function withRenumberedReason(formation: Formation, dancerIds: number[], time: number): Formation {
  const others = (formation.reviewReasons ?? []).filter((reason) => reason.kind !== "renumbered");
  const previous = formation.reviewReasons?.find((reason) => reason.kind === "renumbered");
  const ids = [...new Set([...(previous?.dancerIds ?? []), ...dancerIds])].sort((x, y) => x - y);
  const at = previous?.time !== undefined ? Math.min(previous.time, time) : time;
  return { ...formation, needsReview: true, reviewReasons: [{ kind: "renumbered", dancerIds: ids, time: at }, ...others] };
}

/**
 * 采用后、作品里有手动改过的队形时改号（主人 2026-11-30：「点两个人对调，但并没有对调」）。
 * 以前这种情况只交换已有队形里两人的站位、逐帧编号不动，视频上的编号圆点一个都不变。现在：
 * - 逐帧编号照样从 time 起对调（视频上马上看得到），time 之后没手动改过的队形按新编号重算；
 * - 手动改过（或用户自己加的）队形不重算、原样保留；其中有这两个人的标「编号改过」待确认；
 * - time 之前的队形一律不动。
 * scope 给了队形 id 时只改这个队形的站定时段（「只改这个队形」），其余队形和逐帧编号不动。
 */
export function correctAppliedKeepingEdits(
  applied: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  current: { formations: Formation[]; transitions: FormationTransition[] },
  time: number,
  a: number,
  b: number,
  scope?: { formationId: string },
): IdentityCorrectionOutcome | null {
  if (a === b || !applied.identity) return null;
  const autoIds = new Set(applied.formations.map((formation) => formation.formationId));
  const isManual = (formation: Formation) => formation.isManuallyEdited === true || !autoIds.has(formation.formationId);
  if (scope) {
    const target = current.formations.find((formation) => formation.formationId === scope.formationId);
    if (!target || !target.dancers.some((d) => d.id === a) || !target.dancers.some((d) => d.id === b)) return null;
    const analysis = autoIds.has(scope.formationId) ? swapInFormation(applied, scope.formationId, a, b) : applied;
    const formations = current.formations.map((formation) => formation.formationId !== scope.formationId ? formation : {
      ...formation,
      dancers: swapDancerPlacement(formation.dancers, a, b),
      ...(formation.rawDancers ? { rawDancers: swapDancerPlacement(formation.rawDancers, a, b) } : {}),
      isManuallyEdited: true,
      ...(formation.reviewReasons ? { reviewReasons: swapReviewReasons(formation.reviewReasons, a, b) } : {}),
    });
    return { analysis, formations, transitions: current.transitions, keptManual: 0 };
  }
  const rebuilt = rebuildWithSwap(applied, calibration, time, a, b, { current });
  if (rebuilt === applied) return null;
  return mergeRebuiltKeepingEdits(applied, rebuilt, current, time);
}

/** 两次结果在 time 附近（±0.3 秒）逐帧编号变了的人（同一批检测框，按框对上）。 */
export function renumberedNear(before: AutoFormationAnalysisRun, after: AutoFormationAnalysisRun, time: number): number[] {
  const near = (frame: NativePoseFrameDetection) => Math.abs(frame.timestamp - time) <= 0.3 + 1e-6;
  const afterAt = new Map(after.frames.filter(near).map((frame) => [frame.timestamp, frame]));
  const changed = new Set<number>();
  for (const frame of before.frames.filter(near)) {
    const other = afterAt.get(frame.timestamp);
    if (!other) continue;
    for (const person of frame.persons) {
      const twin = other.persons.find((item) => Math.abs(item.bbox.x1 - person.bbox.x1) < 0.5 && Math.abs(item.bbox.y1 - person.bbox.y1) < 0.5 &&
        Math.abs(item.bbox.x2 - person.bbox.x2) < 0.5 && Math.abs(item.bbox.y2 - person.bbox.y2) < 0.5);
      if (person.targetDancerId === undefined) continue;
      if (!twin || twin.targetDancerId !== person.targetDancerId) {
        changed.add(person.targetDancerId);
        if (twin?.targetDancerId !== undefined) changed.add(twin.targetDancerId);
      }
    }
    for (const person of other.persons) {
      if (person.targetDancerId !== undefined && !frame.persons.some((item) => item.targetDancerId === person.targetDancerId)) changed.add(person.targetDancerId);
    }
  }
  return [...changed].sort((x, y) => x - y);
}

const sameSpot = (p: Formation, q: Formation) => Math.abs(p.videoTime - q.videoTime) < 0.05 && p.dancers.length === q.dancers.length &&
  p.dancers.every((d) => q.dancers.some((e) => e.id === d.id && Math.abs(e.x - d.x) < 0.5 && Math.abs(e.y - d.y) < 0.5));

/**
 * 改号后重建的结果（对调、补点名）合进作品：time 之前的队形原样；time 之后没手动改过的换成重建的
 * （和原来一模一样、原来已确认的照旧算确认）；手动改过或用户加的队形原样保留，附近编号变了的标「编号改过」。
 */
export function mergeRebuiltKeepingEdits(
  before: AutoFormationAnalysisRun,
  rebuilt: AutoFormationAnalysisRun,
  current: { formations: Formation[]; transitions: FormationTransition[] },
  time: number,
  /** 补点名时为 true：原来不用复核、这次编号变了的自动队形退回待确认。对调是用户明确要换两人，不另外标。 */
  flagChangedConfirmed = false,
): IdentityCorrectionOutcome {
  const autoIds = new Set(before.formations.map((formation) => formation.formationId));
  const isManual = (formation: Formation) => formation.isManuallyEdited === true || !autoIds.has(formation.formationId);
  const at = time - 0.02;
  const kept = current.formations.filter((formation) => formation.videoTime < at);
  let keptManual = 0;
  const manualAfter = current.formations.filter((formation) => formation.videoTime >= at && isManual(formation)).map((formation) => {
    const changed = renumberedNear(before, rebuilt, formation.videoTime).filter((id) => formation.dancers.some((d) => d.id === id));
    if (changed.length === 0) return formation;
    keptManual += 1;
    return withRenumberedReason(formation, changed, time);
  });
  const confirmedAuto = current.formations.filter((formation) => formation.videoTime >= at && !isManual(formation) && !formation.needsReview);
  const segmentOf = new Map(rebuilt.segments.map((segment) => [segment.linkedFormationId, segment]));
  const coveredByManual = (formation: Formation) => manualAfter.some((manual) => {
    const segment = segmentOf.get(formation.formationId);
    return segment
      ? manual.videoTime >= segment.startTime - 0.02 && manual.videoTime <= segment.endTime + 0.02
      : Math.abs(manual.videoTime - formation.videoTime) < 0.5;
  });
  const takenIds = new Set([...kept, ...manualAfter].map((formation) => formation.formationId));
  const renamed = new Map<string, string>();
  const fresh = rebuilt.formations
    .filter((formation) => formation.videoTime >= at && !coveredByManual(formation))
    .map((formation) => {
      let id = formation.formationId;
      for (let n = 2; takenIds.has(id); n += 1) id = `${formation.formationId}-r${n}`;
      takenIds.add(id);
      if (id !== formation.formationId) renamed.set(formation.formationId, id);
      const looks = withDancerLooks([formation], current.formations)[0];
      const wasConfirmed = confirmedAuto.find((old) => Math.abs(old.videoTime - formation.videoTime) < 0.5);
      let base: Formation = looks;
      if (wasConfirmed && sameSpot(wasConfirmed, formation)) {
        const { reviewReasons: _cleared, ...rest } = looks;
        base = { ...rest, needsReview: false };
      } else if (wasConfirmed && flagChangedConfirmed) {
        // 原来已确认、这次编号变了：退回待确认，说清是哪几号（设计稿 R-2，审查 41-6）。
        const changed = renumberedNear(before, rebuilt, formation.videoTime);
        keptManual += 1;
        base = withRenumberedReason(looks, changed.length ? changed : looks.dancers.map((d) => d.id), time);
      }
      return id === formation.formationId ? base : { ...base, formationId: id };
    });
  const formations = [...kept, ...manualAfter, ...fresh].sort((x, y) => x.videoTime - y.videoTime);
  const known = [
    ...current.transitions,
    ...rebuilt.formationTransitions.map((transition) => ({
      ...transition,
      fromFormationId: renamed.get(transition.fromFormationId) ?? transition.fromFormationId,
      toFormationId: renamed.get(transition.toFormationId) ?? transition.toFormationId,
    })),
  ];
  const transitions: FormationTransition[] = [];
  for (let index = 1; index < formations.length; index += 1) {
    const from = formations[index - 1];
    const to = formations[index];
    const reuse = known.find((transition) => transition.fromFormationId === from.formationId && transition.toFormationId === to.formationId);
    if (reuse) { transitions.push({ ...reuse, transitionId: `transition-${from.formationId}-${to.formationId}` }); continue; }
    const startTime = Math.round(from.videoTime * 100) / 100;
    const endTime = Math.round(Math.max(from.videoTime, to.videoTime) * 100) / 100;
    transitions.push({
      transitionId: `transition-${from.formationId}-${to.formationId}`,
      fromFormationId: from.formationId,
      toFormationId: to.formationId,
      startTime,
      endTime,
      duration: Math.round((endTime - startTime) * 100) / 100,
      confidence: 0.5,
      needsReview: true,
    });
  }
  return { analysis: renameFormationIds(rebuilt, renamed), formations, transitions, keptManual };
}

/** 一个人在队形站定时段里有直接编号（不是排除法补的、也不是没看见）的帧少于这个比例，就算这个人的编号没把握。 */
export const IDENTITY_DOUBT_SHARE = 0.5;

/**
 * 每个队形里编号没把握的人（队形 id → 编号，从小到大）。复核时只请用户看这些，其余不打扰。
 * 开发集（studio-10 / studio-08）上约五分之一的队形会被标出来。
 */
export function identityDoubts(run: AutoFormationAnalysisRun | null | undefined): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!run?.identity) return out;
  const byTime = new Map(run.frames.map((frame) => [frame.timestamp, frame]));
  for (const segment of run.segments) {
    const frames = segment.sourceFrameTimestamps.flatMap((time) => byTime.get(time) ?? []);
    if (frames.length === 0) continue;
    const doubtful: number[] = [];
    for (let dancer = 1; dancer <= run.expectedPeople; dancer += 1) {
      const sure = frames.filter((frame) => frame.persons.some((person) =>
        person.targetDancerId === dancer && person.trackingState !== "lost" && (person.identityConfidence ?? 0) >= 1)).length;
      if (sure < frames.length * IDENTITY_DOUBT_SHARE) doubtful.push(dancer);
    }
    if (doubtful.length > 0) out.set(segment.linkedFormationId, doubtful);
  }
  return out;
}

/**
 * 采用之后还能不能对调编号：采用的是身份识别的结果，作品里的队形还是它生成的那些、一个都没手动改过。
 * 手动改过以后再对调会把改动冲掉，所以不允许。
 */
export function canSwapAppliedAnalysis(state: {
  autoAnalysis: AutoFormationAnalysisRun | null;
  choreography: { formations: Formation[] };
}): boolean {
  const applied = state.autoAnalysis;
  if (!applied?.identity || !applied.targetPoints || applied.applicationStatus !== "applied") return false;
  const ids = new Set(applied.formations.map((formation) => formation.formationId));
  return state.choreography.formations.length > 0 && state.choreography.formations.length === ids.size &&
    state.choreography.formations.every((formation) => ids.has(formation.formationId) && !formation.isManuallyEdited);
}

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.02;

/**
 * 对调只影响 time 之后的画面。重建后把 time 之前的状态带回来：
 * 用户删掉的队形不再回来；站定时段没变的队形沿用原来的确认状态；时段没变的过渡同理。
 * time 之后的队形是重新生成的，一律按新结果（需要重新确认）。
 */
function carryReviewState(
  before: AutoFormationAnalysisRun,
  current: { formations: Formation[]; transitions: AutoFormationAnalysisRun["formationTransitions"] },
  time: number,
  rebuilt: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  const removed = before.identity?.removedSpans ?? [];
  let run = rebuilt;
  for (const segment of rebuilt.segments) {
    if (segment.endTime < time && removed.some((span) =>
      segment.representativeTime >= span.start - 0.02 && segment.representativeTime <= span.end + 0.02)) {
      run = withoutFormation(run, segment.linkedFormationId);
    }
  }
  const oldSegmentOf = new Map(before.segments.map((segment) => [segment.linkedFormationId, segment]));
  const oldFormations = current.formations.flatMap((formation) => {
    const segment = oldSegmentOf.get(formation.formationId);
    return segment ? [{ formation, segment }] : [];
  });
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const confirmed = new Set<string>();
  const formations = run.formations.map((formation) => {
    const segment = segmentOf.get(formation.formationId);
    if (!segment || segment.endTime >= time || !formation.needsReview) return formation;
    const old = oldFormations.find((item) =>
      sameTime(item.segment.startTime, segment.startTime) && sameTime(item.segment.endTime, segment.endTime));
    if (!old || old.formation.needsReview) return formation;
    confirmed.add(formation.formationId);
    const { reviewReasons: _cleared, ...rest } = formation;
    return { ...rest, needsReview: false };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      if (!confirmed.has(segment.linkedFormationId)) return segment;
      const { reviewReasons: _cleared, ...rest } = segment;
      return { ...rest, needsReview: false };
    }),
    formationTransitions: run.formationTransitions.map((transition) => {
      if (transition.endTime >= time || !transition.needsReview) return transition;
      const old = current.transitions.find((item) =>
        sameTime(item.startTime, transition.startTime) && sameTime(item.endTime, transition.endTime));
      return old && !old.needsReview ? { ...transition, needsReview: false } : transition;
    }),
    ...(run.identity ? { identity: { ...run.identity, ...(removed.length ? { removedSpans: removed } : {}) } } : {}),
  };
}

/**
 * 从一次识别结果里去掉一个队形（用户说它不对）：连同它的站定段和进出它的过渡一起去掉，
 * 其余队形按顺序重新编号命名。逐帧数据不动。
 */
export function withoutFormation(run: AutoFormationAnalysisRun, formationId: string): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  const formations = run.formations
    .filter((formation) => formation.formationId !== formationId)
    .map((formation, index) => ({
      ...formation,
      name: /^队形 \d+ · /.test(formation.name) ? formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) : formation.name,
    }));
  const gone = run.segments.find((segment) => segment.linkedFormationId === formationId);
  return {
    ...run,
    ...(run.identity && gone ? { identity: {
      ...run.identity,
      removedSpans: [...(run.identity.removedSpans ?? []), { start: gone.startTime, end: gone.endTime }],
    } } : {}),
    formations,
    segments: run.segments.filter((segment) => segment.linkedFormationId !== formationId),
    formationTransitions: run.formationTransitions.filter((transition) =>
      transition.fromFormationId !== formationId && transition.toFormationId !== formationId),
  };
}

/** 两个队形之间没有队形的时段（含开头到第一个队形、最后一个队形到结尾），只列不短于 minSeconds 的。 */
export function formationGaps(
  run: Pick<AutoFormationAnalysisRun, "segments" | "nativeDiagnostics">,
  minSeconds = 8,
): Array<{ start: number; end: number }> {
  const segments = [...run.segments].sort((a, b) => a.startTime - b.startTime);
  const duration = run.nativeDiagnostics?.durationSeconds ?? segments[segments.length - 1]?.endTime ?? 0;
  const edges = [0, ...segments.flatMap((segment) => [segment.startTime, segment.endTime]), duration];
  const gaps: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < edges.length; index += 2) {
    if (edges[index + 1] - edges[index] >= minSeconds) gaps.push({ start: edges[index], end: edges[index + 1] });
  }
  return gaps;
}

export type SnapshotFailure = "not-identity" | "not-everyone-visible";

type MomentFormation = {
  formation: Formation;
  segment: AutoFormationAnalysisRun["segments"][number];
};

/**
 * 视频这一刻每个人的位置做成一个队形：用这一刻识别到的每个人的位置（不要求站定）。
 * 自动分段只取站定满 1.5 秒的时段，一直在走位的片段（副歌等）不会出队形；用户可以自己挑一刻存下来。
 * 这一刻必须每个人都有编号（含排除法补上的）。这一刻是不是已经属于某个队形由 planMomentSave 判断。
 */
function formationFromMoment(
  run: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  time: number,
): MomentFormation | { failure: SnapshotFailure } {
  if (!run.identity || !run.targetPoints || !Number.isFinite(time)) return { failure: "not-identity" };
  const step = 1 / run.sampleFps;
  const frame = run.frames.reduce<NativePoseFrameDetection | null>((best, item) =>
    Math.abs(item.timestamp - time) <= step * 0.6 && (!best || Math.abs(item.timestamp - time) < Math.abs(best.timestamp - time))
      ? item : best, null);
  const seen = new Set(frame?.persons.map((person) => person.targetDancerId));
  if (!frame || Array.from({ length: run.expectedPeople }, (_, index) => index + 1).some((dancer) => !seen.has(dancer))) {
    return { failure: "not-everyone-visible" };
  }
  // 借用正常的生成流程：把这一帧当成站定两帧的一段，得到舞台位置、形状和名字。
  const mini = withRegularShapes(buildAutoFormationAnalysisRun({
    frames: [frame, { ...frame, timestamp: frame.timestamp + step }],
    expectedPeople: run.expectedPeople, sampleFps: run.sampleFps, maxFormations: 1, minStableSeconds: 0,
    calibration, platform: run.platform, model: run.model, engine: run.engine,
    targetPoints: run.targetPoints, targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(run.expectedPeople), clampToStage: true,
    frameMotion: () => ({ hold: 0, calmness: 0 }),
    // 位置用整段识别的地面透视和比例尺，和已有的队形对得上。
    groundFrames: run.frames,
  }), run.frames);
  const made = mini.formations[0];
  if (!made || !mini.segments[0]) return { failure: "not-everyone-visible" };
  const key = Math.round(frame.timestamp * 100);
  const formationId = `auto-form-snap-${key}`;
  const timestamp = Math.round(frame.timestamp * 100) / 100;
  return {
    formation: { ...made, formationId, videoTime: timestamp },
    segment: {
      ...mini.segments[0], segmentId: `auto-segment-snap-${key}`, linkedFormationId: formationId,
      startTime: timestamp, endTime: timestamp, representativeTime: timestamp,
      sourceFrameTimestamps: [timestamp], positionFrameTimestamps: [timestamp],
    },
  };
}

/** 把 planMomentSave 的 insert 结果按时间插进一次识别结果（预览）里，并重排「队形 N」。 */
export function withMomentInserted(run: AutoFormationAnalysisRun, snapshot: MomentFormation): { run: AutoFormationAnalysisRun; formationId: string } {
  const formations = [...run.formations, snapshot.formation].sort((a, b) => a.videoTime - b.videoTime)
    .map((formation, index) => ({
      ...formation,
      name: /^队形 \d+ · /.test(formation.name) ? formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) : formation.name,
    }));
  return {
    formationId: snapshot.formation.formationId,
    run: {
      ...run,
      formations,
      segments: [...run.segments, snapshot.segment].sort((a, b) => a.startTime - b.startTime),
    },
  };
}

/**
 * 「存此刻」要做的事。复核页一选队形就把视频停在那个队形的时刻上，所以「存此刻」最常见的情形是
 * 这一刻已经属于某个队形：这时不能再新建（会和它撞在同一时刻），改成用这一刻的站位替换它。
 * - insert：这一刻还不属于任何队形，新建一个（formation 之外带上它的站定段，预览里要一起插）。
 * - replace：这一刻落在 target 的站定段里（前后各宽 0.5 秒），或离 target 的时刻不到 minGap 秒。
 *   dancers 是替换后的舞者：位置取这一刻识别到的，名字、颜色沿用 target 里同号的人；
 *   这一刻没有的人（手动加的）留在原位。
 * 这一刻有人没认出来时仍然存不了（not-everyone-visible）。
 */
export type MomentSave =
  | ({ kind: "insert" } & MomentFormation)
  | { kind: "replace"; target: Formation; dancers: FormationDancer[] }
  | { failure: SnapshotFailure };

export function planMomentSave(
  run: AutoFormationAnalysisRun,
  formations: Formation[],
  calibration: StageCalibration | null,
  time: number,
  minGap: number,
): MomentSave {
  if (!run.identity || !run.targetPoints || !Number.isFinite(time)) return { failure: "not-identity" };
  const target = formationOwningMoment(formations, run.segments, time, minGap);
  const made = formationFromMoment(run, calibration, time);
  if ("failure" in made) return made;
  if (!target) {
    // 这一刻在一个已经删掉的队形的站定段里：没有队形会被撞上，照常新建。
    return { kind: "insert", ...made };
  }
  const previous = new Map(target.dancers.map((dancer) => [dancer.id, dancer]));
  const fresh = new Set(made.formation.dancers.map((dancer) => dancer.id));
  const dancers = [
    ...made.formation.dancers.map((dancer) => {
      const before = previous.get(dancer.id);
      return before ? { ...dancer, name: before.name, ...(before.color ? { color: before.color } : {}) } : dancer;
    }),
    ...target.dancers.filter((dancer) => !fresh.has(dancer.id)),
  ];
  return { kind: "replace", target, dancers };
}

/** time 属于哪个队形：先看识别出来的站定段（前后各宽 0.5 秒），再看离哪个队形的时刻不到 minGap 秒；都不是时 null。 */
export function formationOwningMoment(
  formations: Formation[],
  segments: AutoFormationAnalysisRun["segments"],
  time: number,
  minGap: number,
): Formation | null {
  const byId = new Map(formations.map((formation) => [formation.formationId, formation]));
  const nearest = (candidates: Formation[]) => candidates.reduce<Formation | null>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, null);
  const inside = (start: number, end: number, value: number) => value >= start - 0.5 && value <= end + 0.5;
  // 时间被手动改到站定段外面的队形不再认这一段（和时间条的画法一致）。
  const held = segments
    .filter((segment) => inside(segment.startTime, segment.endTime, time))
    .map((segment) => {
      const formation = byId.get(segment.linkedFormationId);
      return formation && inside(segment.startTime, segment.endTime, formation.videoTime) ? formation : undefined;
    })
    .filter((formation): formation is Formation => formation !== undefined);
  return nearest(held) ?? nearest(formations.filter((formation) => Math.abs(formation.videoTime - time) < minGap));
}

/** 预览里把一个队形的舞者换掉（形状、自动名字跟着重算）；没有这个队形时原样返回。 */
export function withFormationDancers(
  run: AutoFormationAnalysisRun,
  formationId: string,
  dancers: FormationDancer[],
): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  return {
    ...run,
    formations: run.formations.map((formation) =>
      formation.formationId === formationId ? withShapeOfDancers(formation, dancers) : formation),
  };
}
