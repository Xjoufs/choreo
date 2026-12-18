/**
 * 改前 / 改后快照对比工具（派活单 A 第 0 步）。
 *
 * 支持两种输入格式：
 * 1. `replayDance.ts --out` 产出的报告（含 `segments[]`，每段自带 `startTime`/`endTime`/`representativeTime`/`name`/`templateId`/`dancers`）；
 * 2. `tools/pose-eval/app_replay.ts` 产出的报告（含 `segments[]` 与 `formations[]`，按 id 关联）。
 *
 * 按时间重叠逐段配对，列出：
 * - 新增的段、消失的段（若与另一侧存在时间重叠则标明合并来源 / 拆分去向）；
 * - 起止变化 > 0.3 秒；
 * - 代表时刻变化；
 * - 名字（去「队形 N · 」序号前缀后的形状名）、模板、holdSource、needsReview 变化；
 * - 任一舞者吸附站位变化 > 5 格。
 *
 * 用法：
 *   单对文件：
 *     node .tmp-tests/replay/tools/replay/compareSnapshots.js <before.json> <after.json> [--out-json <file>] [--out-md <file>] [--label <name>]
 *   批量目录（同名 .json 配对）：
 *     node .tmp-tests/replay/tools/replay/compareSnapshots.js --before-dir <dir> --after-dir <dir> [--out-json <file>] [--out-md <file>]
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { round2 } from "../../src/utils/collections";

export const BOUNDS_CHANGE_THRESHOLD_S = 0.3;
export const POSITION_SHIFT_THRESHOLD = 5;
const EPS = 1e-6;

export interface SnapshotDancer {
  id: number;
  x: number;
  y: number;
}

export interface NormalizedSegment {
  /** 1-based 段序号（按原数组 / 时间顺序）。 */
  index: number;
  id: string;
  start: number;
  end: number;
  rep: number;
  holdSource: string;
  name: string;
  /** 去掉「队形 N · 」序号前缀后的队形名，用来判断名字本身有没有变。 */
  shapeName: string;
  shape: string;
  templateId: string;
  needsReview: boolean;
  dancers: SnapshotDancer[];
}

export interface NormalizedSnapshot {
  label: string;
  kind: "replayDance" | "appReplay";
  segments: NormalizedSegment[];
}

export interface DancerShift {
  id: number;
  before: { x: number; y: number };
  after: { x: number; y: number };
  shift: number;
}

export interface MatchedSegmentDiff {
  beforeIndex: number;
  afterIndex: number;
  beforeId: string;
  afterId: string;
  overlapSeconds: number;
  before: {
    start: number;
    end: number;
    rep: number;
    holdSource: string;
    name: string;
    shapeName: string;
    templateId: string;
    needsReview: boolean;
  };
  after: {
    start: number;
    end: number;
    rep: number;
    holdSource: string;
    name: string;
    shapeName: string;
    templateId: string;
    needsReview: boolean;
  };
  startDelta: number;
  endDelta: number;
  repDelta: number;
  boundsChanged: boolean;
  repChanged: boolean;
  nameChanged: boolean;
  templateChanged: boolean;
  holdSourceChanged: boolean;
  needsReviewChanged: boolean;
  maxDancerShift: number;
  shiftedDancers: DancerShift[];
  dancerIdsChanged: boolean;
  positionChanged: boolean;
  /** 合并进本改后段的其他改前段序号（1-based，不含 beforeIndex 本身）。 */
  mergedFromBeforeIndices: number[];
  /** 从本改前段拆出的其他改后段序号（1-based，不含 afterIndex 本身）。 */
  splitToAfterIndices: number[];
  hasAnyChange: boolean;
}

export interface UnmatchedSegmentEntry {
  index: number;
  id: string;
  start: number;
  end: number;
  rep: number;
  holdSource: string;
  name: string;
  shapeName: string;
  templateId: string;
  needsReview: boolean;
  /** 对消失的改前段：若它被某个改后段重叠覆盖，记录该改后段序号（合并）；否则 undefined（真正消失）。 */
  mergedIntoAfterIndex?: number;
  /** 对新增的改后段：若它与某个改前段重叠，记录该改前段序号（拆分）；否则 undefined（真正新增）。 */
  splitFromBeforeIndex?: number;
}

export interface SnapshotDiff {
  label: string;
  kind: "replayDance" | "appReplay";
  countBefore: number;
  countAfter: number;
  matched: MatchedSegmentDiff[];
  removed: UnmatchedSegmentEntry[];
  added: UnmatchedSegmentEntry[];
  summary: {
    unchanged: number;
    changed: number;
    removed: number;
    merged: number;
    added: number;
    split: number;
    boundsChanged: number;
    repChanged: number;
    nameChanged: number;
    templateChanged: number;
    holdSourceChanged: number;
    needsReviewChanged: number;
    positionChanged: number;
  };
  hasAnyChange: boolean;
}

export interface BatchSnapshotDiff {
  generatedAt: string;
  items: SnapshotDiff[];
  totals: {
    files: number;
    changedFiles: number;
    unchangedFiles: number;
    countBefore: number;
    countAfter: number;
    changedSegments: number;
    removedSegments: number;
    mergedSegments: number;
    addedSegments: number;
    splitSegments: number;
  };
}

export function stripFormationPrefix(name: string | undefined): string {
  if (!name) return "";
  return name.replace(/^队形\s*\d+\s*·\s*/, "").trim();
}

interface RawReplaySegment {
  segmentId?: string;
  linkedFormationId?: string;
  startTime?: number;
  endTime?: number;
  representativeTime?: number;
  holdSource?: string;
  shape?: string;
  templateId?: string;
  name?: string;
  needsReview?: boolean;
  dancers?: Array<{ id: number; x: number; y: number }>;
}

interface RawAppReplaySegment {
  id?: string;
  start?: number;
  end?: number;
  rep?: number;
  holdSource?: string;
  needsReview?: boolean;
}

interface RawAppReplayFormation {
  id?: string;
  name?: string;
  shape?: string;
  templateId?: string;
  needsReview?: boolean;
  dancers?: Array<{ id: number; x: number; y: number }>;
}

interface RawSnapshotLike {
  inputPath?: string;
  videoId?: string;
  segments?: Array<RawReplaySegment & RawAppReplaySegment>;
  formations?: RawAppReplayFormation[];
}

/** 把 replayDance 或 app_replay 输出统一成同一份段列表结构。 */
export function normalizeSnapshot(raw: unknown, fallbackLabel = "snapshot"): NormalizedSnapshot {
  const data = (raw ?? {}) as RawSnapshotLike;
  const rawSegments = Array.isArray(data.segments) ? data.segments : [];
  const isAppReplay = Array.isArray(data.formations) || typeof data.videoId === "string";
  const label = data.videoId ?? data.inputPath ?? fallbackLabel;

  if (isAppReplay) {
    const formations = Array.isArray(data.formations) ? data.formations : [];
    const byId = new Map<string, RawAppReplayFormation>();
    for (const f of formations) {
      if (f.id) byId.set(f.id, f);
    }
    const normalized: NormalizedSegment[] = rawSegments.map((seg, idx) => {
      const id = seg.id ?? `seg-${idx + 1}`;
      const form = byId.get(id) ?? formations[idx];
      const name = form?.name ?? "";
      const templateId = form?.templateId ?? form?.shape ?? "";
      const dancers = Array.isArray(form?.dancers)
        ? form.dancers.map((d) => ({ id: d.id, x: d.x, y: d.y }))
        : [];
      return {
        index: idx + 1,
        id,
        start: Number(seg.start ?? 0),
        end: Number(seg.end ?? 0),
        rep: Number(seg.rep ?? 0),
        holdSource: String(seg.holdSource ?? "core"),
        name,
        shapeName: stripFormationPrefix(name),
        shape: String(form?.shape ?? ""),
        templateId: String(templateId),
        needsReview: Boolean(seg.needsReview ?? form?.needsReview ?? false),
        dancers,
      };
    });
    normalized.sort((a, b) => a.start - b.start || a.end - b.end);
    normalized.forEach((seg, idx) => { seg.index = idx + 1; });
    return { label, kind: "appReplay", segments: normalized };
  }

  const normalized: NormalizedSegment[] = rawSegments.map((seg, idx) => {
    const id = seg.segmentId ?? seg.linkedFormationId ?? `seg-${idx + 1}`;
    const name = seg.name ?? "";
    const templateId = seg.templateId ?? seg.shape ?? "";
    const dancers = Array.isArray(seg.dancers)
      ? seg.dancers.map((d) => ({ id: d.id, x: d.x, y: d.y }))
      : [];
    return {
      index: idx + 1,
      id,
      start: Number(seg.startTime ?? 0),
      end: Number(seg.endTime ?? 0),
      rep: Number(seg.representativeTime ?? 0),
      holdSource: String(seg.holdSource ?? "core"),
      name,
      shapeName: stripFormationPrefix(name),
      shape: String(seg.shape ?? ""),
      templateId: String(templateId),
      needsReview: Boolean(seg.needsReview ?? false),
      dancers,
    };
  });
  normalized.sort((a, b) => a.start - b.start || a.end - b.end);
  normalized.forEach((seg, idx) => { seg.index = idx + 1; });
  return { label, kind: "replayDance", segments: normalized };
}

function overlapSecondsOf(a: { start: number; end: number }, b: { start: number; end: number }): number {
  const lo = Math.max(a.start, b.start);
  const hi = Math.min(a.end, b.end);
  if (hi > lo + EPS) return hi - lo;
  // 零时长点段若恰好落在对方区间内，给极小正重叠以便配对。
  if (Math.abs(a.end - a.start) <= EPS && a.start >= b.start - EPS && a.start <= b.end + EPS) return EPS;
  if (Math.abs(b.end - b.start) <= EPS && b.start >= a.start - EPS && b.start <= a.end + EPS) return EPS;
  return 0;
}

function compareDancers(
  before: SnapshotDancer[],
  after: SnapshotDancer[],
): { maxShift: number; shifted: DancerShift[]; idsChanged: boolean } {
  const afterById = new Map(after.map((d) => [d.id, d]));
  const beforeById = new Map(before.map((d) => [d.id, d]));
  const idsChanged =
    beforeById.size !== afterById.size ||
    before.some((d) => !afterById.has(d.id));
  let maxShift = 0;
  const shifted: DancerShift[] = [];
  for (const b of before) {
    const a = afterById.get(b.id);
    if (!a) continue;
    const shift = Math.hypot(a.x - b.x, a.y - b.y);
    if (shift > maxShift) maxShift = shift;
    if (shift > POSITION_SHIFT_THRESHOLD + EPS) {
      shifted.push({
        id: b.id,
        before: { x: round2(b.x), y: round2(b.y) },
        after: { x: round2(a.x), y: round2(a.y) },
        shift: round2(shift),
      });
    }
  }
  shifted.sort((x, y) => y.shift - x.shift || x.id - y.id);
  return { maxShift: round2(maxShift), shifted, idsChanged };
}

/** 按时间重叠逐段配对并计算改前 / 改后差异。 */
export function compareSnapshots(
  beforeRaw: unknown,
  afterRaw: unknown,
  labelOverride?: string,
): SnapshotDiff {
  const beforeSnap = normalizeSnapshot(beforeRaw, labelOverride ?? "before");
  const afterSnap = normalizeSnapshot(afterRaw, labelOverride ?? "after");
  const label = labelOverride ?? afterSnap.label ?? beforeSnap.label;
  const beforeSegs = beforeSnap.segments;
  const afterSegs = afterSnap.segments;

  interface CandidatePair {
    bi: number;
    ai: number;
    overlap: number;
    iou: number;
    repDiff: number;
  }
  const candidates: CandidatePair[] = [];
  for (let bi = 0; bi < beforeSegs.length; bi += 1) {
    for (let ai = 0; ai < afterSegs.length; ai += 1) {
      const ov = overlapSecondsOf(beforeSegs[bi], afterSegs[ai]);
      if (!(ov > 0)) continue;
      const union = Math.max(beforeSegs[bi].end, afterSegs[ai].end) - Math.min(beforeSegs[bi].start, afterSegs[ai].start);
      const iou = union > EPS ? ov / union : 1;
      const repDiff = Math.abs(beforeSegs[bi].rep - afterSegs[ai].rep);
      candidates.push({ bi, ai, overlap: ov, iou, repDiff });
    }
  }
  candidates.sort((p, q) => q.overlap - p.overlap || q.iou - p.iou || p.repDiff - q.repDiff || p.bi - q.bi || p.ai - q.ai);

  const matchedBefore = new Map<number, { ai: number; overlap: number }>();
  const matchedAfter = new Map<number, { bi: number; overlap: number }>();
  for (const c of candidates) {
    if (matchedBefore.has(c.bi) || matchedAfter.has(c.ai)) continue;
    matchedBefore.set(c.bi, { ai: c.ai, overlap: c.overlap });
    matchedAfter.set(c.ai, { bi: c.bi, overlap: c.overlap });
  }

  // 未配对的改前段：若与某改后段有时间重叠，标为合并进该改后段（取重叠最大的）。
  const mergedIntoMap = new Map<number, number[]>();
  const removed: UnmatchedSegmentEntry[] = [];
  for (let bi = 0; bi < beforeSegs.length; bi += 1) {
    if (matchedBefore.has(bi)) continue;
    const seg = beforeSegs[bi];
    let bestAi = -1;
    let bestOv = 0;
    for (let ai = 0; ai < afterSegs.length; ai += 1) {
      const ov = overlapSecondsOf(seg, afterSegs[ai]);
      if (ov > bestOv) {
        bestOv = ov;
        bestAi = ai;
      }
    }
    const entry: UnmatchedSegmentEntry = {
      index: seg.index,
      id: seg.id,
      start: round2(seg.start),
      end: round2(seg.end),
      rep: round2(seg.rep),
      holdSource: seg.holdSource,
      name: seg.name,
      shapeName: seg.shapeName,
      templateId: seg.templateId,
      needsReview: seg.needsReview,
      ...(bestAi >= 0 ? { mergedIntoAfterIndex: afterSegs[bestAi].index } : {}),
    };
    removed.push(entry);
    if (bestAi >= 0) {
      const list = mergedIntoMap.get(bestAi) ?? [];
      list.push(seg.index);
      mergedIntoMap.set(bestAi, list);
    }
  }

  // 未配对的改后段：若与某改前段有时间重叠，标为从该改前段拆出。
  const splitFromMap = new Map<number, number[]>();
  const added: UnmatchedSegmentEntry[] = [];
  for (let ai = 0; ai < afterSegs.length; ai += 1) {
    if (matchedAfter.has(ai)) continue;
    const seg = afterSegs[ai];
    let bestBi = -1;
    let bestOv = 0;
    for (let bi = 0; bi < beforeSegs.length; bi += 1) {
      const ov = overlapSecondsOf(beforeSegs[bi], seg);
      if (ov > bestOv) {
        bestOv = ov;
        bestBi = bi;
      }
    }
    const entry: UnmatchedSegmentEntry = {
      index: seg.index,
      id: seg.id,
      start: round2(seg.start),
      end: round2(seg.end),
      rep: round2(seg.rep),
      holdSource: seg.holdSource,
      name: seg.name,
      shapeName: seg.shapeName,
      templateId: seg.templateId,
      needsReview: seg.needsReview,
      ...(bestBi >= 0 ? { splitFromBeforeIndex: beforeSegs[bestBi].index } : {}),
    };
    added.push(entry);
    if (bestBi >= 0) {
      const list = splitFromMap.get(bestBi) ?? [];
      list.push(seg.index);
      splitFromMap.set(bestBi, list);
    }
  }

  const matched: MatchedSegmentDiff[] = [];
  for (let bi = 0; bi < beforeSegs.length; bi += 1) {
    const link = matchedBefore.get(bi);
    if (!link) continue;
    const b = beforeSegs[bi];
    const a = afterSegs[link.ai];
    const startDelta = round2(a.start - b.start);
    const endDelta = round2(a.end - b.end);
    const repDelta = round2(a.rep - b.rep);
    const boundsChanged =
      Math.abs(startDelta) > BOUNDS_CHANGE_THRESHOLD_S + EPS ||
      Math.abs(endDelta) > BOUNDS_CHANGE_THRESHOLD_S + EPS;
    const repChanged = Math.abs(repDelta) > EPS;
    const nameChanged = b.shapeName !== a.shapeName;
    const templateChanged = b.templateId !== a.templateId;
    const holdSourceChanged = b.holdSource !== a.holdSource;
    const needsReviewChanged = b.needsReview !== a.needsReview;
    const { maxShift, shifted, idsChanged } = compareDancers(b.dancers, a.dancers);
    const positionChanged = shifted.length > 0 || idsChanged;
    const mergedFromBeforeIndices = (mergedIntoMap.get(link.ai) ?? []).sort((x, y) => x - y);
    const splitToAfterIndices = (splitFromMap.get(bi) ?? []).sort((x, y) => x - y);
    const hasAnyChange =
      boundsChanged ||
      repChanged ||
      nameChanged ||
      templateChanged ||
      holdSourceChanged ||
      needsReviewChanged ||
      positionChanged ||
      mergedFromBeforeIndices.length > 0 ||
      splitToAfterIndices.length > 0;
    matched.push({
      beforeIndex: b.index,
      afterIndex: a.index,
      beforeId: b.id,
      afterId: a.id,
      overlapSeconds: round2(link.overlap),
      before: {
        start: round2(b.start),
        end: round2(b.end),
        rep: round2(b.rep),
        holdSource: b.holdSource,
        name: b.name,
        shapeName: b.shapeName,
        templateId: b.templateId,
        needsReview: b.needsReview,
      },
      after: {
        start: round2(a.start),
        end: round2(a.end),
        rep: round2(a.rep),
        holdSource: a.holdSource,
        name: a.name,
        shapeName: a.shapeName,
        templateId: a.templateId,
        needsReview: a.needsReview,
      },
      startDelta,
      endDelta,
      repDelta,
      boundsChanged,
      repChanged,
      nameChanged,
      templateChanged,
      holdSourceChanged,
      needsReviewChanged,
      maxDancerShift: maxShift,
      shiftedDancers: shifted,
      dancerIdsChanged: idsChanged,
      positionChanged,
      mergedFromBeforeIndices,
      splitToAfterIndices,
      hasAnyChange,
    });
  }
  matched.sort((x, y) => x.beforeIndex - y.beforeIndex);

  const mergedCount = removed.filter((r) => r.mergedIntoAfterIndex !== undefined).length;
  const trueRemovedCount = removed.length - mergedCount;
  const splitCount = added.filter((a) => a.splitFromBeforeIndex !== undefined).length;
  const trueAddedCount = added.length - splitCount;
  const changedMatches = matched.filter((m) => m.hasAnyChange);

  const summary = {
    unchanged: matched.length - changedMatches.length,
    changed: changedMatches.length,
    removed: trueRemovedCount,
    merged: mergedCount,
    added: trueAddedCount,
    split: splitCount,
    boundsChanged: matched.filter((m) => m.boundsChanged).length,
    repChanged: matched.filter((m) => m.repChanged).length,
    nameChanged: matched.filter((m) => m.nameChanged).length,
    templateChanged: matched.filter((m) => m.templateChanged).length,
    holdSourceChanged: matched.filter((m) => m.holdSourceChanged).length,
    needsReviewChanged: matched.filter((m) => m.needsReviewChanged).length,
    positionChanged: matched.filter((m) => m.positionChanged).length,
  };

  const hasAnyChange = changedMatches.length > 0 || removed.length > 0 || added.length > 0;

  return {
    label,
    kind: afterSnap.kind,
    countBefore: beforeSegs.length,
    countAfter: afterSegs.length,
    matched,
    removed,
    added,
    summary,
    hasAnyChange,
  };
}

function fmtTime(t: number): string {
  return t.toFixed(1);
}

function fmtDelta(d: number): string {
  return `${d >= 0 ? "+" : ""}${d.toFixed(1)}s`;
}

function describeMatchedChanges(m: MatchedSegmentDiff): string[] {
  const tags: string[] = [];
  if (m.mergedFromBeforeIndices.length > 0) {
    tags.push(`并入原#${m.mergedFromBeforeIndices.join(",#")}`);
  }
  if (m.splitToAfterIndices.length > 0) {
    tags.push(`拆出新#${m.splitToAfterIndices.join(",#")}`);
  }
  if (m.boundsChanged) {
    tags.push(
      `起止 ${fmtTime(m.before.start)}–${fmtTime(m.before.end)}→${fmtTime(m.after.start)}–${fmtTime(m.after.end)} (${fmtDelta(m.startDelta)}/${fmtDelta(m.endDelta)})`,
    );
  }
  if (m.repChanged) {
    tags.push(`代表 ${fmtTime(m.before.rep)}→${fmtTime(m.after.rep)} (${fmtDelta(m.repDelta)})`);
  }
  if (m.nameChanged) {
    tags.push(`名字 ${m.before.shapeName || "-"}→${m.after.shapeName || "-"}`);
  }
  if (m.templateChanged) {
    tags.push(`模板 ${m.before.templateId || "-"}→${m.after.templateId || "-"}`);
  }
  if (m.holdSourceChanged) {
    tags.push(`来源 ${m.before.holdSource}→${m.after.holdSource}`);
  }
  if (m.needsReviewChanged) {
    tags.push(`待确认 ${m.before.needsReview ? "Y" : "N"}→${m.after.needsReview ? "Y" : "N"}`);
  }
  if (m.positionChanged) {
    const details = m.shiftedDancers.map((d) => `#${d.id}(${d.shift.toFixed(1)}格)`).join(" ");
    tags.push(`站位最大变动 ${m.maxDancerShift.toFixed(1)}格${details ? ` [${details}]` : ""}${m.dancerIdsChanged ? " 编号集合变化" : ""}`);
  }
  return tags;
}

/** 格式化单份对比结果为中文 Markdown 摘要。 */
export function formatSnapshotDiffMarkdown(diff: SnapshotDiff): string {
  const s = diff.summary;
  const lines: string[] = [];
  lines.push(
    `## ${diff.label}（${diff.countBefore} → ${diff.countAfter} 段：无变化 ${s.unchanged}，有变化 ${s.changed}，消失 ${s.removed}，合并 ${s.merged}，新增 ${s.added}，拆分 ${s.split}）`,
  );
  if (!diff.hasAnyChange) {
    lines.push("", "无任何变化。");
    return lines.join("\n");
  }

  const changed = diff.matched.filter((m) => m.hasAnyChange);
  if (changed.length > 0) {
    lines.push(
      "",
      "### 有变化的配对段",
      "",
      "| 原# → 新# | 原起止 (代表) | 新起止 (代表) | 原模板 / 名 | 新模板 / 名 | 变化明细 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const m of changed) {
      lines.push(
        `| #${m.beforeIndex} → #${m.afterIndex} | ${fmtTime(m.before.start)}–${fmtTime(m.before.end)} (${fmtTime(m.before.rep)}) | ${fmtTime(m.after.start)}–${fmtTime(m.after.end)} (${fmtTime(m.after.rep)}) | ${m.before.templateId} / ${m.before.shapeName} | ${m.after.templateId} / ${m.after.shapeName} | ${describeMatchedChanges(m).join("；")} |`,
      );
    }
  }

  if (diff.removed.length > 0) {
    lines.push(
      "",
      "### 消失 / 被合并的改前段",
      "",
      "| 原# | 起止 (代表) | 来源 | 模板 / 名 | 待确认 | 去向 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const r of diff.removed) {
      const fate = r.mergedIntoAfterIndex !== undefined ? `并入新#${r.mergedIntoAfterIndex}` : "消失";
      lines.push(
        `| #${r.index} | ${fmtTime(r.start)}–${fmtTime(r.end)} (${fmtTime(r.rep)}) | ${r.holdSource} | ${r.templateId} / ${r.shapeName} | ${r.needsReview ? "Y" : "N"} | ${fate} |`,
      );
    }
  }

  if (diff.added.length > 0) {
    lines.push(
      "",
      "### 新增 / 拆出的改后段",
      "",
      "| 新# | 起止 (代表) | 来源 | 模板 / 名 | 待确认 | 来源说明 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const a of diff.added) {
      const origin = a.splitFromBeforeIndex !== undefined ? `从原#${a.splitFromBeforeIndex}拆出` : "新增";
      lines.push(
        `| #${a.index} | ${fmtTime(a.start)}–${fmtTime(a.end)} (${fmtTime(a.rep)}) | ${a.holdSource} | ${a.templateId} / ${a.shapeName} | ${a.needsReview ? "Y" : "N"} | ${origin} |`,
      );
    }
  }

  return lines.join("\n");
}

/** 汇总多份对比结果为一页中文 Markdown 摘要。 */
export function buildBatchDiff(items: SnapshotDiff[]): BatchSnapshotDiff {
  const changedFiles = items.filter((item) => item.hasAnyChange).length;
  return {
    generatedAt: new Date().toISOString(),
    items,
    totals: {
      files: items.length,
      changedFiles,
      unchangedFiles: items.length - changedFiles,
      countBefore: items.reduce((s, x) => s + x.countBefore, 0),
      countAfter: items.reduce((s, x) => s + x.countAfter, 0),
      changedSegments: items.reduce((s, x) => s + x.summary.changed, 0),
      removedSegments: items.reduce((s, x) => s + x.summary.removed, 0),
      mergedSegments: items.reduce((s, x) => s + x.summary.merged, 0),
      addedSegments: items.reduce((s, x) => s + x.summary.added, 0),
      splitSegments: items.reduce((s, x) => s + x.summary.split, 0),
    },
  };
}

export function formatBatchDiffMarkdown(batch: BatchSnapshotDiff, title = "改前改后快照对比摘要"): string {
  const t = batch.totals;
  const lines: string[] = [
    `# ${title}`,
    "",
    `共对比 ${t.files} 份快照：${t.changedFiles} 份有变化，${t.unchangedFiles} 份完全无变化；总段数 ${t.countBefore} → ${t.countAfter}（变化 ${t.changedSegments}，消失 ${t.removedSegments}，合并 ${t.mergedSegments}，新增 ${t.addedSegments}，拆分 ${t.splitSegments}）。`,
    "",
    "| 快照 | 段数 | 无变化 | 有变化 | 消失 | 合并 | 新增 | 拆分 | 站位>5格 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const item of batch.items) {
    const s = item.summary;
    lines.push(
      `| ${item.label} | ${item.countBefore} → ${item.countAfter} | ${s.unchanged} | ${s.changed} | ${s.removed} | ${s.merged} | ${s.added} | ${s.split} | ${s.positionChanged} |`,
    );
  }
  for (const item of batch.items) {
    if (!item.hasAnyChange) continue;
    lines.push("", formatSnapshotDiffMarkdown(item));
  }
  return lines.join("\n");
}

interface CliArgs {
  beforePath?: string;
  afterPath?: string;
  beforeDir?: string;
  afterDir?: string;
  outJson?: string;
  outMd?: string;
  label?: string;
  title?: string;
}

function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--before-dir" && i + 1 < argv.length) args.beforeDir = argv[++i];
    else if (token === "--after-dir" && i + 1 < argv.length) args.afterDir = argv[++i];
    else if (token === "--out-json" && i + 1 < argv.length) args.outJson = argv[++i];
    else if (token === "--out-md" && i + 1 < argv.length) args.outMd = argv[++i];
    else if (token === "--label" && i + 1 < argv.length) args.label = argv[++i];
    else if (token === "--title" && i + 1 < argv.length) args.title = argv[++i];
    else if (!token.startsWith("--")) positional.push(token);
  }
  if (positional.length >= 2) {
    args.beforePath = positional[0];
    args.afterPath = positional[1];
  }
  return args;
}

function writeOut(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function main(): void {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.beforeDir && args.afterDir) {
    const beforeFiles = fs.readdirSync(args.beforeDir).filter((f) => f.endsWith(".json")).sort();
    const afterSet = new Set(fs.readdirSync(args.afterDir).filter((f) => f.endsWith(".json")));
    const common = beforeFiles.filter((f) => afterSet.has(f));
    const items = common.map((file) => {
      const before = JSON.parse(fs.readFileSync(path.join(args.beforeDir!, file), "utf8"));
      const after = JSON.parse(fs.readFileSync(path.join(args.afterDir!, file), "utf8"));
      return compareSnapshots(before, after, path.basename(file, ".json"));
    });
    const batch = buildBatchDiff(items);
    const md = formatBatchDiffMarkdown(batch, args.title);
    if (args.outJson) writeOut(args.outJson, `${JSON.stringify(batch, null, 2)}\n`);
    if (args.outMd) writeOut(args.outMd, `${md}\n`);
    console.log(md);
    return;
  }

  if (!args.beforePath || !args.afterPath) {
    throw new Error(
      "Usage:\n" +
      "  compareSnapshots <before.json> <after.json> [--out-json <file>] [--out-md <file>] [--label <name>]\n" +
      "  compareSnapshots --before-dir <dir> --after-dir <dir> [--out-json <file>] [--out-md <file>] [--title <title>]",
    );
  }
  const before = JSON.parse(fs.readFileSync(args.beforePath, "utf8"));
  const after = JSON.parse(fs.readFileSync(args.afterPath, "utf8"));
  const diff = compareSnapshots(before, after, args.label);
  const md = formatSnapshotDiffMarkdown(diff);
  if (args.outJson) writeOut(args.outJson, `${JSON.stringify(diff, null, 2)}\n`);
  if (args.outMd) writeOut(args.outMd, `${md}\n`);
  console.log(md);
}

if (require.main === module) {
  main();
}
