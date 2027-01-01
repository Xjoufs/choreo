/**
 * 读入一份存着的分析结果（.dance 文件或本机存档里的 autoAnalysis / analysisPreview）时的清洗：
 * 缺字段补默认值、数值夹到合法范围、认不出的枚举值换成安全值。不调用原生模块。
 */
import type { FormationReviewReason } from "../types/formation";
import { validRemovedSpan } from "../cv/motion/editRegions";
import { hasValidBBox, hasValidFootPoint, storedBoxSource, withoutDuplicateOwnSource } from "../cv/slotOccupancy";
import type {
  NativePoseAnalysisResponse,
  NativePoseAnalysisDiagnostics,
  NativePoseBBox,
  NativePoseEngine,
  NativePoseFrameDetection,
  NativePoseKeypoint,
  NativePosePerson,
  NativePosePoint,
  NativePoseTrackingState,
} from "../types/nativePose";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import { IDENTITY_MERGE_EVENT_LIMIT } from "../types/nativePose";
import type { IdentityCorrection, IdentityMergeEventRecord } from "../types/nativePose";

/** Identity confidence below which a stored person is flagged for review (the stable-slot gate is the same 0.55). */
const IDENTITY_REVIEW_THRESHOLD = 0.55;

export function normalizeNativePoseAnalysisResponse(
  value: unknown,
  requestedEngine: NativePoseEngine,
): NativePoseAnalysisResponse {
  const response = asRecord(value);
  const engine = isNativePoseEngine(response.engine)
    ? response.engine
    : requestedEngine;
  const rawFrames = Array.isArray(response.frames) ? response.frames : [];
  const diagnostics = normalizeNativePoseAnalysisDiagnostics(response.diagnostics);

  return {
    engine,
    platform: typeof response.platform === "string" ? response.platform : "ios",
    model:
      typeof response.model === "string"
        ? response.model
        : engine === "vision-2d"
          ? "apple-vision-2d"
          : "pose-960-coreml",
    sampleFps: finiteNumber(response.sampleFps, 1),
    ...(typeof response.processingTimeSeconds === "number" &&
    Number.isFinite(response.processingTimeSeconds)
      ? { processingTimeSeconds: response.processingTimeSeconds }
      : {}),
    ...(diagnostics ? { diagnostics } : {}),
    frames: rawFrames.flatMap((frame, frameIndex) => {
      const timestamp = asRecord(frame).timestamp;
      return typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0
        ? [normalizeFrame(frame, frameIndex)]
        : [];
    }),
  };
}

export function normalizeNativePoseAnalysisDiagnostics(
  value: unknown,
): NativePoseAnalysisDiagnostics | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const diagnostics = asRecord(value);
  const tracking = asRecord(diagnostics.tracking);
  const imageSize = asRecord(diagnostics.imageSize);
  const rawFailures = Array.isArray(diagnostics.frameExtractionFailures)
    ? diagnostics.frameExtractionFailures
    : [];
  const source = diagnostics.source === "native" || diagnostics.source === "mock"
    ? diagnostics.source
    : "unknown";

  return {
    source,
    ...(tracking.mode === "continuous-video-frames" ? {
      tracking: {
        mode: "continuous-video-frames" as const,
        decodedFrameCount: nonNegativeInteger(tracking.decodedFrameCount),
        processedFrameCount: nonNegativeInteger(tracking.processedFrameCount),
        visionRequestFrameCount: nonNegativeInteger(tracking.visionRequestFrameCount),
        skippedTimestampCount: nonNegativeInteger(tracking.skippedTimestampCount),
        maximumFrameGapSeconds: Math.max(0, finiteNumber(tracking.maximumFrameGapSeconds, 0)),
        firstLosses: (Array.isArray(tracking.firstLosses) ? tracking.firstLosses : []).flatMap((item) => {
          const loss = asRecord(item);
          return typeof loss.trackId === "string" && typeof loss.reason === "string" &&
            typeof loss.timestamp === "number" && Number.isFinite(loss.timestamp) && loss.timestamp >= 0
            ? [{ trackId: loss.trackId, timestamp: loss.timestamp, reason: loss.reason }] : [];
        }),
      },
    } : {}),
    ...(diagnostics.targetSelectionMode === "legacy" || diagnostics.targetSelectionMode === "explicit-first-frame"
      ? { targetSelectionMode: diagnostics.targetSelectionMode } : {}),
    ...(diagnostics.targetRecoveryPolicy === "legacy" || diagnostics.targetRecoveryPolicy === "hold-lost-until-restart"
      ? { targetRecoveryPolicy: diagnostics.targetRecoveryPolicy } : {}),
    inputUri: typeof diagnostics.inputUri === "string" ? diagnostics.inputUri : "",
    durationSeconds: Math.max(0, finiteNumber(diagnostics.durationSeconds, 0)),
    attemptedFrameCount: nonNegativeInteger(diagnostics.attemptedFrameCount),
    decodedFrameCount: nonNegativeInteger(diagnostics.decodedFrameCount),
    frameExtractionFailureCount: nonNegativeInteger(
      diagnostics.frameExtractionFailureCount,
    ),
    imageSize: {
      width: Math.max(0, finiteNumber(imageSize.width, 0)),
      height: Math.max(0, finiteNumber(imageSize.height, 0)),
    },
    frameExtractionFailures: rawFailures.flatMap((item) => {
      const failure = asRecord(item);
      if (
        typeof failure.requestedTimestamp !== "number" ||
        !Number.isFinite(failure.requestedTimestamp)
      ) return [];
      return [{
        requestedTimestamp: Math.max(0, failure.requestedTimestamp),
        message: typeof failure.message === "string" ? failure.message : "",
      }];
    }),
  };
}

function normalizeFrame(value: unknown, frameIndex: number): NativePoseFrameDetection {
  const frame = asRecord(value);
  const imageSize = asRecord(frame.imageSize);
  const timestamp = finiteNumber(frame.timestamp, frameIndex);
  const rawPersons = Array.isArray(frame.persons) ? frame.persons : [];
  const normalizedPersons = rawPersons.map((person, personIndex) =>
    normalizePerson(person, frameIndex, personIndex),
  );
  // 旧跟踪器时代的存档带「身份断裂」记录（identityBreaks）；现在只用它把这一帧标成需复核，记录本身不再保留。
  // D10x 起框来源随人走（person.boxSource），旧的帧级 borrowedBoxes 同样在读入时丢弃，不留双轨。
  const hadIdentityBreak = Array.isArray(frame.identityBreaks) && frame.identityBreaks.length > 0;

  // M4：同帧两个非借框人共享完全相同的框时属于重复框损坏，双方来源均降为缺失。
  const cleanedPersons = withoutDuplicateOwnSource(normalizedPersons);

  return {
    timestamp,
    ...(typeof frame.frameIndex === "number" && Number.isSafeInteger(frame.frameIndex) && frame.frameIndex >= 0
      ? { frameIndex: frame.frameIndex } : {}),
    imageSize: {
      width: finiteNumber(imageSize.width, 0),
      height: finiteNumber(imageSize.height, 0),
    },
    ...(Number.isFinite(frame.detectionCount)
      ? { detectionCount: nonNegativeInteger(frame.detectionCount) }
      : {}),
    ...(Number.isFinite(frame.rawDetectionCount)
      ? { rawDetectionCount: nonNegativeInteger(frame.rawDetectionCount) } : {}),
    ...(Array.isArray(frame.detectionCandidates) ? {
      detectionCandidates: frame.detectionCandidates.map((item) => {
        const candidate = asRecord(item);
        const keypoints = normalizeKeypoints(candidate.keypoints);
        const bbox = normalizeBBox(candidate.bbox, keypoints);
        return { confidence: clamp01(finiteNumber(candidate.confidence, 0)), keypoints, bbox,
          footPoint: normalizeFootPoint(candidate.footPoint, bbox, keypoints) };
      }),
    } : {}),
    ...(Array.isArray(frame.matchingDiagnostics) ? {
      matchingDiagnostics: frame.matchingDiagnostics.map((item) => {
        const diagnostic = asRecord(item);
        return {
          trackId: String(diagnostic.trackId ?? ""),
          targetDancerId: nonNegativeInteger(diagnostic.targetDancerId),
          predictionConfidence: finiteNumber(diagnostic.predictionConfidence, 0),
          predictionBBox: normalizeBBox(diagnostic.predictionBBox, []),
          acceptedDetectionIndex: finiteNumber(diagnostic.acceptedDetectionIndex, -1),
          reason: String(diagnostic.reason ?? ""),
          candidates: (Array.isArray(diagnostic.candidates) ? diagnostic.candidates : []).map((raw) => {
            const candidate = asRecord(raw);
            return { detectionIndex: finiteNumber(candidate.detectionIndex, -1),
              score: finiteNumber(candidate.score, 0), reason: String(candidate.reason ?? "") };
          }),
        };
      }),
    } : {}),
    persons: cleanedPersons,
    needsReview:
      frame.needsReview === true ||
      hadIdentityBreak ||
      cleanedPersons.some((person) => person.needsReview),
  };
}

function normalizePerson(
  value: unknown,
  frameIndex: number,
  personIndex: number,
): NativePosePerson {
  const person = asRecord(value);
  const hasNativeTrackId = typeof person.trackId === "string" && person.trackId.length > 0;
  const trackId = hasNativeTrackId
    ? person.trackId as string
    : typeof person.id === "string" || typeof person.id === "number"
      ? String(person.id)
      : `untracked-${frameIndex}-${personIndex}`;
  const trackingState = isTrackingState(person.trackingState)
    ? person.trackingState
    : "new";
  const confidence = clamp01(finiteNumber(person.confidence, 0));
  const identityConfidence = clamp01(
    finiteNumber(person.identityConfidence, hasNativeTrackId ? confidence : 0),
  );
  const keypoints = normalizeKeypoints(person.keypoints);
  const bbox = normalizeBBox(person.bbox, keypoints);
  const footPoint = normalizeFootPoint(person.footPoint, bbox, keypoints);
  // Payloads without a track id are always reviewable; the same rule is re-applied to
  // stored runs so partial payloads normalize identically.
  const needsReview =
    !hasNativeTrackId ||
    person.needsReview === true ||
    identityConfidence < IDENTITY_REVIEW_THRESHOLD ||
    trackingState === "reacquired" ||
    trackingState === "lost";

  // M4：缺测、退化框或原点脚点不能保留 boxSource，一律降为来源不明（缺失）。
  const validGeometry = hasValidBBox(bbox) && hasValidFootPoint(footPoint);
  const boxSource = storedBoxSource(person.boxSource, validGeometry);

  return {
    trackId,
    ...(Number.isInteger(person.targetDancerId) && Number(person.targetDancerId) >= 1 && Number(person.targetDancerId) <= MAX_EXPECTED_PEOPLE
      ? { targetDancerId: Number(person.targetDancerId) } : {}),
    trackingState,
    identityConfidence,
    confidence,
    keypoints,
    footPoint,
    bbox,
    needsReview,
    ...(boxSource ? { boxSource } : {}),
  };
}

function normalizeKeypoints(value: unknown): NativePoseKeypoint[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const keypoint = asRecord(item);
    return {
      ...(typeof keypoint.name === "string" ? { name: keypoint.name } : {}),
      index: typeof keypoint.index === "number" ? keypoint.index : index,
      x: finiteNumber(keypoint.x, 0),
      y: finiteNumber(keypoint.y, 0),
      score: clamp01(
        finiteNumber(keypoint.score, finiteNumber(keypoint.confidence, 0)),
      ),
    };
  });
}

function normalizeBBox(value: unknown, keypoints: NativePoseKeypoint[]): NativePoseBBox {
  const bbox = asRecord(value);
  if ([bbox.x1, bbox.y1, bbox.x2, bbox.y2].every(Number.isFinite)) {
    return {
      x1: Number(bbox.x1),
      y1: Number(bbox.y1),
      x2: Number(bbox.x2),
      y2: Number(bbox.y2),
    };
  }
  if ([bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite)) {
    const x = Number(bbox.x);
    const y = Number(bbox.y);
    return {
      x1: x,
      y1: y,
      x2: x + Number(bbox.width),
      y2: y + Number(bbox.height),
    };
  }
  if (keypoints.length > 0) {
    return {
      x1: Math.min(...keypoints.map((point) => point.x)),
      y1: Math.min(...keypoints.map((point) => point.y)),
      x2: Math.max(...keypoints.map((point) => point.x)),
      y2: Math.max(...keypoints.map((point) => point.y)),
    };
  }
  return { x1: 0, y1: 0, x2: 0, y2: 0 };
}

function normalizeFootPoint(
  value: unknown,
  bbox: NativePoseBBox,
  keypoints: NativePoseKeypoint[],
): NativePosePoint {
  const point = asRecord(value);
  if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
    return { x: Number(point.x), y: Number(point.y) };
  }
  const feet = keypoints.filter((item) =>
    item.name?.toLowerCase().includes("ankle") ||
    item.name?.toLowerCase().includes("heel") ||
    item.name?.toLowerCase().includes("foot"),
  );
  if (feet.length > 0) {
    return {
      x: feet.reduce((sum, item) => sum + item.x, 0) / feet.length,
      y: feet.reduce((sum, item) => sum + item.y, 0) / feet.length,
    };
  }
  return { x: (bbox.x1 + bbox.x2) / 2, y: bbox.y2 };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nonNegativeInteger(value: unknown): number {
  return Math.max(0, Math.floor(finiteNumber(value, 0)));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function isNativePoseEngine(value: unknown): value is NativePoseEngine {
  return value === "vision-2d" || value === "coreml";
}

function isTrackingState(value: unknown): value is NativePoseTrackingState {
  return value === "new" || value === "tracked" || value === "reacquired" || value === "lost";
}


/** 走位证据按原帧精确匹配。重复或损坏的记录整组停用，避免用一小截重推整段。 */
export function normalizeRouteEvidence(value: unknown, frames: NativePoseFrameDetection[], count: number) {
  if (!Array.isArray(value) || !value.length || value.length > frames.length || count < 3) return;
  const times = new Set(frames.map(f => f.timestamp));
  const result: Array<{ time: number; det: number; dancer: number }> = [];
  for (const p of value) {
    if (!Number.isFinite(p?.time) || !times.delete(p.time) ||
        !Number.isInteger(p.det) || p.det < 0 || p.det >= count ||
        !Number.isInteger(p.dancer) || p.dancer < 1 || p.dancer > count) return;
    result.push({ time: p.time, det: p.det, dancer: p.dancer });
  }
  return result;
}

/** 复核按原时间戳查帧。坏条目不能补成 0（第一帧可能正好是点名帧）。 */
export function normalizeStoredTimes(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((time) => Number.isFinite(time) && time >= 0) : [];
}

/** 删掉的「这一刻」起止相同，改号重建时仍要避开。口径与跟看、首次调号共用 validRemovedSpan；M5：逐字段重建，只留 start / end。 */
export function normalizeStoredRemovedSpans(value: unknown): Array<{ start: number; end: number }> {
  if (!Array.isArray(value)) return [];
  return value.filter(validRemovedSpan).map((span) => ({ start: span.start, end: span.end }));
}

/** 清洗存档里队形 / 站定段的待确认原因列表：按 kind 去重合并，保留 whole / wholeDancerIds，不合法的条目丢掉，空时返回 undefined。 */
export function normalizeReviewReasons(value: unknown): FormationReviewReason[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const isValidId = (id: unknown): id is number =>
    typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_EXPECTED_PEOPLE;

  type Bucket = {
    dancerIds: Set<number>;
    wholeDancerIds: Set<number>;
    hasExplicitWholeIds: boolean;
    anyWholeFlag: boolean;
    entryCount: number;
    unidentifiedCount?: number;
    /** 仅 renumbered：最早的改号时刻。 */
    time?: number;
    /** 仅 renumbered：合并进来的每一条都说站位已经跟着换过了。 */
    updated?: boolean;
    /** 仅 renumbered：改号以前是什么样。合并了几条就说不清，不留。 */
    before?: FormationReviewReason["before"];
  };
  const byKind = new Map<FormationReviewReason["kind"], Bucket>();

  for (const item of value) {
    const rec = asRecord(item);
    if (rec.kind !== "occluded" && rec.kind !== "posture" && rec.kind !== "renumbered" && rec.kind !== "identity" && rec.kind !== "shape" &&
      rec.kind !== "nearby" && rec.kind !== "relative") continue;
    if (!Array.isArray(rec.dancerIds)) continue;
    const ids = [...new Set(rec.dancerIds.filter(isValidId))];
    if (ids.length === 0) continue;

    let bucket = byKind.get(rec.kind);
    if (!bucket) {
      bucket = {
        dancerIds: new Set<number>(),
        wholeDancerIds: new Set<number>(),
        hasExplicitWholeIds: false,
        anyWholeFlag: false,
        entryCount: 0,
      };
      byKind.set(rec.kind, bucket);
    }
    bucket.entryCount += 1;
    if (rec.kind === "identity" && isValidId(rec.unidentifiedCount)) bucket.unidentifiedCount = Math.min(ids.length, rec.unidentifiedCount);
    for (const id of ids) bucket.dancerIds.add(id);
    // shape、identity（审查第 2 轮 S7、S8：认人没把握）、nearby（收尾 F4：合并进来的相邻几段里被挡 / 蹲下）只有编号，没有 whole / time。
    // relative（D10o 点选升出的形状队形卡）同样只有编号。
    if (rec.kind === "shape" || rec.kind === "identity" || rec.kind === "nearby" || rec.kind === "relative") continue;
    if (rec.kind === "renumbered") {
      if (typeof rec.time === "number" && Number.isFinite(rec.time) && rec.time >= 0) {
        bucket.time = bucket.time === undefined ? rec.time : Math.min(bucket.time, rec.time);
      }
      bucket.updated = rec.updated === true && bucket.updated !== false;
      const before = asRecord(rec.before);
      bucket.before = bucket.entryCount === 1 && typeof before.swaps === "number" && Number.isInteger(before.swaps) && before.swaps >= 0
        ? { swaps: before.swaps, ...(before.confirmed === true ? { confirmed: true } : {}) } : undefined;
      continue;
    }

    const idSet = new Set(ids);
    const rawWholeIds = Array.isArray(rec.wholeDancerIds)
      ? rec.wholeDancerIds.filter((id): id is number => isValidId(id) && idSet.has(id))
      : [];
    if (rawWholeIds.length > 0) {
      bucket.hasExplicitWholeIds = true;
      bucket.anyWholeFlag = true;
      for (const id of rawWholeIds) bucket.wholeDancerIds.add(id);
    } else if (rec.whole === true) {
      bucket.anyWholeFlag = true;
      // 只有 whole: true 而无 wholeDancerIds 时，先记下该条的 dancerIds，若后续发生同 kind 合并可保留精确名单。
      for (const id of ids) bucket.wholeDancerIds.add(id);
    }
  }

  const out: FormationReviewReason[] = [];
  for (const [kind, bucket] of byKind) {
    const dancerIds = [...bucket.dancerIds].sort((a, b) => a - b);
    const wholeDancerIds = [...bucket.wholeDancerIds]
      .filter((id) => bucket.dancerIds.has(id))
      .sort((a, b) => a - b);
    const reason: FormationReviewReason = { kind, dancerIds, ...(bucket.unidentifiedCount ? { unidentifiedCount: bucket.unidentifiedCount } : {}) };
    if (kind === "renumbered" || kind === "identity" || kind === "shape" || kind === "nearby" || kind === "relative") {
      if (bucket.time !== undefined) reason.time = bucket.time;
      if (bucket.updated) reason.updated = true;
      if (bucket.before) reason.before = bucket.before;
      out.push(reason);
      continue;
    }
    if (bucket.anyWholeFlag || wholeDancerIds.length > 0) {
      reason.whole = true;
      if (wholeDancerIds.length > 0) {
        reason.wholeDancerIds = wholeDancerIds;
      }
    }
    out.push(reason);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 清洗存档里的对调记录（identity.corrections）：time 是有限数、a / b 是 1..MAX_EXPECTED_PEOPLE 的不同整数才保留；
 * endTime（2026-11-30 起）只在是有限数且晚于 time 时保留，否则去掉（= 换到结尾，和旧项目一样）；placed 是真假值才保留。
 * 不是数组（旧项目缺字段或读坏）返回空数组。
 */
export function normalizeStoredCorrections(value: unknown): IdentityCorrection[] {
  if (!Array.isArray(value)) return [];
  const isId = (id: unknown): id is number =>
    typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_EXPECTED_PEOPLE;
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { time, a, b, endTime, placed } = item as { time?: unknown; a?: unknown; b?: unknown; endTime?: unknown; placed?: unknown };
    if (typeof time !== "number" || !Number.isFinite(time) || !isId(a) || !isId(b) || a === b) return [];
    return [{ time, a, b, ...(typeof endTime === "number" && Number.isFinite(endTime) && endTime > time ? { endTime } : {}),
      ...(typeof placed === "boolean" ? { placed } : {}) }];
  });
}

/**
 * 清洗存档里的并框事件（identity.mergeEvents，2026-11-30 起）：time 有限、dancers 至少两个合法编号（去重升序）才保留，
 * 按时间排序，最多 IDENTITY_MERGE_EVENT_LIMIT 条。不是数组或清完为空返回 undefined（字段去掉，旧项目照常）。
 */
export function normalizeStoredMergeEvents(value: unknown): IdentityMergeEventRecord[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const isId = (id: unknown): id is number =>
    typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_EXPECTED_PEOPLE;
  const out = value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { time, dancers } = item as { time?: unknown; dancers?: unknown };
    if (typeof time !== "number" || !Number.isFinite(time) || !Array.isArray(dancers)) return [];
    const ids = [...new Set(dancers.filter(isId))].sort((x, y) => x - y);
    return ids.length >= 2 ? [{ time, dancers: ids }] : [];
  }).sort((x, y) => x.time - y.time).filter((_event, index, list) => {
    // 超过上限时均匀保留（同 runCorrections.evenlyKept）。
    const n = list.length;
    if (n <= IDENTITY_MERGE_EVENT_LIMIT) return true;
    const slot = Math.floor(index * IDENTITY_MERGE_EVENT_LIMIT / n);
    return index === 0 || Math.floor((index - 1) * IDENTITY_MERGE_EVENT_LIMIT / n) !== slot;
  });
  return out.length > 0 ? out : undefined;
}
