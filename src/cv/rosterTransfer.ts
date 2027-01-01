import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../types/nativePose";
import type { VideoInfo } from "../types/video";
import { hasWatchableVideo } from "../utils/addFormation";
import { normalizeDancerColor } from "../utils/dancerAppearance";
import { IDENTITY_MIN_DETECTION_SCORE } from "./identityFrames";

type Run = AutoFormationAnalysisRun;
type Detail = { name?: string; color?: string; removed?: boolean };

/** 只认同一视频里同一时刻的同一个检测框。补号、失跟、并框或重复的框不作证。 */
function measuredIds(frame: NativePoseFrameDetection) {
  const result = new Map<string, number | null>();
  if (frame.needsReview) return result;
  for (const p of frame.persons) {
    const b = p.bbox;
    if (!b || ![b.x1, b.y1, b.x2, b.y2].every(Number.isFinite) || b.x2 <= b.x1 || b.y2 <= b.y1) continue;
    const key = [b.x1, b.y1, b.x2, b.y2].join(",");
    const valid = Number.isInteger(p.targetDancerId) && p.targetDancerId! > 0 && p.trackingState === "tracked" && !p.needsReview &&
      p.identityConfidence === 1 && p.confidence >= IDENTITY_MIN_DETECTION_SCORE;
    result.set(key, !result.has(key) && valid ? p.targetDancerId! : null);
  }
  return result;
}

/** 新号 → 旧号。至少两个相隔一秒的实测时刻一致；任何冲突都使对应关系作废，不按多数票猜人。 */
function matchingIds(before: Run | null, next: Run, video: VideoInfo | null): Map<number, number> {
  const matches = new Map<number, number>();
  if (!video || !hasWatchableVideo(video.uri) || before?.applicationStatus !== "applied" ||
      before.identity?.detectionSource !== "native" || next.identity?.detectionSource !== "native" ||
      before.nativeDiagnostics?.source !== "native" || next.nativeDiagnostics?.source !== "native" ||
      before.nativeDiagnostics.inputUri !== video.uri || next.nativeDiagnostics.inputUri !== video.uri ||
      (video.selectedAt && !(Date.parse(before.processedAt) >= video.selectedAt && Date.parse(next.processedAt) >= video.selectedAt))) return matches;
  const frames = new Map(before.frames.map(frame => [frame.timestamp, frame]));
  const merged = new Set([...(before.identity.mergeEvents ?? []), ...(next.identity.mergeEvents ?? [])]
    .map(event => Math.round(event.time * 10)));
  const seen = new Map<number, { old: number; first: number; last: number }>();
  const inverse = new Map<number, number>();
  for (const frame of next.frames) {
    const prior = frames.get(frame.timestamp);
    if (!prior || merged.has(Math.round(frame.timestamp * 10)) ||
        prior.imageSize.width !== frame.imageSize.width || prior.imageSize.height !== frame.imageSize.height) continue;
    const old = measuredIds(prior);
    for (const [box, id] of measuredIds(frame)) {
      const was = old.get(box);
      if (!id || !was) continue;
      const evidence = seen.get(id);
      if (!evidence) seen.set(id, { old: was, first: frame.timestamp, last: frame.timestamp });
      else if (evidence.old !== was) evidence.old = 0;
      else evidence.last = frame.timestamp;
      if (!inverse.has(was)) inverse.set(was, id);
      else if (inverse.get(was) !== id) inverse.set(was, 0);
    }
  }
  for (const [id, { old, first, last }] of seen) {
    if (last - first >= 1 && inverse.get(old) === id) matches.set(id, old);
  }
  return matches;
}

function rosterDetails(current: Formation[], applied: Run | null) {
  const details = new Map<number, Detail>();
  const ambiguous = new Set<number>();
  const present = new Set<number>();
  const recognised = new Map(applied?.formations.map(f => [f.formationId, f.dancers]));
  for (const card of current) {
    for (const d of card.dancers) {
      if (d.unidentified) continue;
      present.add(d.id);
      const name = d.name?.trim();
      const color = normalizeDancerColor(d.color);
      const info = details.get(d.id) ?? {};
      if (name && name !== String(d.id)) {
        if (info.name && info.name !== name) ambiguous.add(d.id);
        info.name = name;
      }
      if (color) {
        if (info.color && info.color !== color) ambiguous.add(d.id);
        info.color = color;
      }
      if (info.name || info.color) details.set(d.id, info);
    }
  }
  for (const id of ambiguous) details.delete(id);
  // 只继承整支舞去掉的人。某张卡没出现，或删了又加回来的，不扩大成全舞删除。
  for (const card of current) {
    const earlier = card.rawDancers ?? recognised.get(card.formationId) ?? [];
    for (const d of [...earlier, ...(card.vacated?.before ?? [])]) {
      if (!d.unidentified && !present.has(d.id)) details.set(d.id, { removed: true });
    }
  }
  return details;
}

/** 确认框和采用动作使用同一套规则。没有同片对应时，只有用户明确指定同号才能带入旧名单。 */
export function replacementRoster(current: Formation[], applied: Run | null, next: Run, video: VideoInfo | null, carryByNumber = false) {
  const details = rosterDetails(current, applied);
  const edits = new Map<number, Detail>();
  const people = next.formations.flatMap(f => f.dancers.filter(d => !d.unidentified));
  const ids = new Set(people.map(d => d.id));
  // 预览本身已有独立姓名或颜色，不能用旧作品覆盖它，更不能根据旧记录删掉它。
  for (const d of people) {
    if ((d.name?.trim() && d.name.trim() !== String(d.id)) || normalizeDancerColor(d.color)) ids.delete(d.id);
  }
  const matched = details.size ? matchingIds(applied, next, video) : new Map<number, number>();
  for (const id of ids) {
    const old = matched.get(id);
    if (old !== undefined && details.has(old)) edits.set(id, details.get(old)!);
  }
  const offerNumbers = edits.size === 0 && [...ids].some(id => details.has(id));
  if (carryByNumber && offerNumbers) {
    for (const id of ids) if (details.has(id)) edits.set(id, details.get(id)!);
  }
  const removed = [...edits].filter(([, d]) => d.removed).map(([id]) => id);
  const transfer = (d: FormationDancer) => {
    const info = !d.unidentified && edits.get(d.id);
    if (!info || info.removed) return d;
    return { ...d, ...(info.name ? { name: info.name } : {}), ...(info.color ? { color: info.color } : {}) };
  };
  return { offerNumbers, removed, transfer, changed: edits.size > 0 };
}
