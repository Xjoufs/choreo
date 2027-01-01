import { withRemovedSpans } from "../cv/slotOccupancy";
import { normalizeVacated } from "../cv/vacatedSpots";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../types/nativePose";
import type { CalibrationMeta, VideoMeta } from "../types/project";
import { calibrationTarget, readableCalibration } from "../utils/stageCoords";
import { normalizeNativePoseAnalysisDiagnostics, normalizeStoredRemovedSpans } from "./storedAnalysisNormalization";

/** 只取视频和校准的作品字段。早期文件可能还在尺寸或角点里带着取帧用的本机地址。 */
export function portableVideo({ duration, format, fileSize, width, height, selectedAt }: VideoMeta): VideoMeta {
  return { duration, format, fileSize, width, height, selectedAt, requiresRelink: true };
}

export function portableCalibration(input: CalibrationMeta): CalibrationMeta | null {
  const value = readableCalibration(input);
  if (!value) return null;
  const target = value.targetRect && calibrationTarget(value.targetRect);
  const points = (list: CalibrationMeta["corners"]) => list.map(({ x, y }) => ({ x, y })) as CalibrationMeta["corners"];
  return {
    calibrated: value.calibrated,
    corners: points(value.corners),
    targetRect: target ? points(target) : undefined,
    sourceSize: { width: value.sourceSize.width, height: value.sourceSize.height },
  };
}

function portableInputName(uri: string): string {
  const hidden = "[device-path-redacted]";
  // 只有本机普通视频路径的文件名可用于找回原片。相册标识、嵌入内容及编码路径都不猜。
  const path = uri.split(/[?#]/, 1)[0];
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^file:\/\//i.test(path)) return hidden;
  const leaf = path.split(/[\\/]/).pop();
  if (!leaf || /[%:\u0000-\u001f]/.test(leaf) || !/\.(?:mp4|mov|m4v|webm|avi|mkv|3gp)$/i.test(leaf)) return hidden;
  return `${/^file:\/\//i.test(path) ? "file://" : ""}${hidden}/${leaf}`;
}

/** 旧作品里同一编号在不同卡上可以叫不同的名字。只按本卡的可见名单核对。 */
function cardNames(card: Formation) {
  return new Map(card.dancers.filter(d => !d.unidentified).map(d => [d.id, d.name]));
}

/** 识别记录不带已经删改的姓名，也不能把补位新人的姓名写到原来的人身上。 */
function matchingNames(people: FormationDancer[], names: ReadonlyMap<number, string> | undefined) {
  return people.map(d => {
    const name = d.unidentified ? "?" : names?.get(d.id) === d.name ? d.name : String(d.id);
    return d.name === name ? d : { ...d, name };
  });
}

/** 空位只需原来的编号和站位等属性。旧姓名和可能包含视频画面的缩略图留在本机。 */
export function portableFormation(formation: Formation, maxDancerId?: number): Formation {
  const { thumbnail: _thumbnail, vacated, ...card } = formation;
  // 一览切到原始站位会直接显示这一份名单。同号补位后只显示现在的名字。
  if (card.rawDancers) {
    const names = cardNames(card);
    card.rawDancers = card.rawDancers.map(d => {
      const name = d.unidentified ? "?" : names.get(d.id) ?? String(d.id);
      return d.name === name ? d : { ...d, name };
    });
  }
  const spots = normalizeVacated(vacated, maxDancerId);
  if (!spots) return card;
  return {
    ...card,
    vacated: {
      before: spots.before.map(d => ({ ...d, name: d.unidentified ? "?" : String(d.id) })),
      after: spots.after,
    },
  };
}

function portableFrames(frames: NativePoseFrameDetection[]): NativePoseFrameDetection[] {
  // 普通逐帧结果复用缓存。旧版跟踪诊断有自由文本时才单独生成帧数组，避免两种缓存串用。
  if (!Array.isArray(frames) || !frames.some(frame => frame.matchingDiagnostics)) return frames;
  return frames.map(frame => !frame.matchingDiagnostics ? frame : {
    ...frame,
    matchingDiagnostics: frame.matchingDiagnostics.map(item => ({
      ...item, reason: "",
      candidates: item.candidates.map(candidate => ({ ...candidate, reason: "" })),
    })),
  });
}

/** 正文和预览共用。保留可供复核的时间、分数和编号，系统报错可能含设备路径或地址参数。 */
export function portableAnalysis(run: AutoFormationAnalysisRun, appliedTo?: Formation[]): AutoFormationAnalysisRun {
  const nativeDiagnostics = normalizeNativePoseAnalysisDiagnostics(run.nativeDiagnostics);
  if (nativeDiagnostics) {
    nativeDiagnostics.inputUri = portableInputName(nativeDiagnostics.inputUri);
    for (const failure of nativeDiagnostics.frameExtractionFailures) failure.message = "";
    for (const loss of nativeDiagnostics.tracking?.firstLosses ?? []) loss.reason = "";
  }
  // 已采用的分析跟当前作品核对。尚未采用的预览有自己的名单，即使卡号相同也不能混用。
  const names = new Map((appliedTo ?? run.formations ?? []).map(card => [card.formationId, cardNames(card)]));
  const maxDancerId = Number.isInteger(run.expectedPeople) && run.expectedPeople >= 1 ? run.expectedPeople : undefined;
  // D11a（R5）：删段只写一处（有 identity 写 identity，否则写顶层），两处来源先合并、逐字段重建。
  const spans = withRemovedSpans({ identity: run.identity, removedSpans: undefined },
    normalizeStoredRemovedSpans([...(run.identity?.removedSpans ?? []), ...(run.removedSpans ?? [])]));
  const topRemoved = spans.removedSpans ?? [];
  const identity = spans.identity ?? run.identity;
  // 显式列出格式内的分析字段，旧档中的临时描述子、调试路径和其他运行时缓存不随副本发送。
  return {
    engine: run.engine, platform: run.platform, model: run.model, sampleFps: run.sampleFps, fps: run.fps,
    expectedPeople: run.expectedPeople, processedAt: run.processedAt, applicationStatus: run.applicationStatus,
    processingTimeSeconds: run.processingTimeSeconds, nativeDiagnostics, identity,
    ...(run.boxSourceRecorded === true ? { boxSourceRecorded: true as const } : {}),
    ...(topRemoved.length ? { removedSpans: topRemoved } : {}),
    targetPoints: run.targetPoints, targetCoverage: run.targetCoverage,
    frames: portableFrames(run.frames),
    // 早期站定段可能只有起止时间。
    segments: run.segments?.map(s => s.dancers
      ? { ...s, dancers: matchingNames(s.dancers, names.get(s.linkedFormationId)) } : s),
    formations: run.formations?.map(card => portableFormation(appliedTo
      ? { ...card, dancers: matchingNames(card.dancers, names.get(card.formationId)) }
      : card, maxDancerId)),
    formationTransitions: run.formationTransitions,
  };
}
