import { NEIGHBOUR_SECONDS } from "./preparedFrames";
import { buildAtoms, vetoChecks } from "./atoms";
import { FEATURE_PATH_DEFAULTS } from "./featurePath";
import type { FrozenResult } from "./pipeline";
import type { IdentityVideo } from "./prepare";

export interface MotionEvidence {
  video: IdentityVideo;
  run: FrozenResult;
}

interface ExclusionClaim {
  held: number;
  dancer: number;
  refs: number[];
  core: Int32Array;
}

// 同一帧的检测编号只在两支确实处理相同视频、相同实框时可互用。
export function aligned(a: IdentityVideo, b: IdentityVideo): boolean {
  return a.hz === b.hz && a.frameCount === b.frameCount && a.detectionCount === b.detectionCount &&
    a.pts.every((t, i) => t === b.pts[i]) &&
    a.detPos.every((pos, g) => pos === b.detPos[g] && a.detRawIndex[g] === b.detRawIndex[g]) &&
    a.bbox.every((v, i) => v === b.bbox[i]);
}

/**
 * 排除法以整条轨迹的重合时间排除号码。发生交叉时，后半段的重合不能证明前半段的身份。
 * 用点名原子段建立独立参照，只提出颜色支未定号的候选。最终还要过颜色合并的二次检验。
 */
export function exclusionClaims(
  { video, run }: MotionEvidence,
  colour: IdentityVideo,
  other: FrozenResult,
): ExclusionClaim[] {
  if (!video.params.tracker || (colour.appearanceMode && colour.appearanceMode !== "colour") ||
    !Array.from(run.final.source.values()).includes("rule2") || !aligned(video, colour)) return [];
  const atoms = buildAtoms(video, run.anchors);
  const checks = vetoChecks(colour, atoms, run, FEATURE_PATH_DEFAULTS, "rule2");
  const decisions = new Map(checks.map(q => [q.atom, q]));
  const proposals: ExclusionClaim[] = [];
  const minFrames = Math.round(FEATURE_PATH_DEFAULTS.vetoMinSeconds * colour.hz);
  const { final } = run;
  for (const check of checks) {
    if (check.verdict !== "veto") continue;
    const refs = Array.from(atoms.atoms[check.atom]);
    const first = refs[0], pid = final.pieces.pidOfDet[first];
    const clip = colour.trackletOf[first];
    const eligible = (g: number) => final.pieces.pidOfDet[g] === pid && final.labels.get(pid) === check.label &&
      final.source.get(pid) === "rule2" && colour.trackletOf[g] === clip &&
      !other.final.labels.has(other.final.pieces.pidOfDet[g]);
    if (!refs.every(eligible)) continue;
    // 紧贴边界的小段可能短于单独检验的下限。只沿两支都连续的相同轨迹看相邻一段。
    // 已有独立结论、点击、不同候选或采样中断都不能越过。
    const track = video.tracklets[video.trackletOf[first]];
    const start = track.indexOf(first);
    for (const offset of [start - 1, start + refs.length]) {
      if (offset < 0 || offset >= track.length) continue;
      const neighbour = decisions.get(atoms.atomOf[track[offset]]);
      if (!neighbour || neighbour.verdict !== "untested" || neighbour.label !== check.label ||
        (neighbour.other && (neighbour.other !== check.other || neighbour.m < FEATURE_PATH_DEFAULTS.vetoBeta))) continue;
      const extra = atoms.atoms[neighbour.atom];
      if (extra.length >= minFrames || !extra.every(eligible)) continue;
      if (offset < start) refs.unshift(...extra);
      else refs.push(...extra);
    }
    if (refs.some((g, i) => i > 0 && !consecutive(colour, refs[i - 1], g))) continue;
    proposals.push({ held: check.label, dancer: check.other, refs, core: atoms.atoms[check.atom] });
  }
  // 两个相反的复核可能都想把中间的短段带走。不能以遍历先后来决定归属。
  const claimed = new Set<number>(), ambiguous = new Set<number>();
  for (const { refs } of proposals) for (const g of refs) {
    if (claimed.has(g)) ambiguous.add(g);
    claimed.add(g);
  }
  return proposals.filter(q => !q.refs.some(g => ambiguous.has(g)));
}

function consecutive(video: IdentityVideo, a: number, b: number) {
  const i = video.detPos[a], j = video.detPos[b];
  const dt = video.pts[j] - video.pts[i];
  return j === i + 1 && dt > 0 && dt <= 1.5 / video.hz;
}

// 借邻帧允许的时窗内，优先用本帧同一条轨迹的干净实框。仅供当前帧，禁止继续外传。
export function adjacentObservations(video: IdentityVideo, refs: number[], direction: -1 | 1): number[] {
  const pivot = direction < 0 ? refs[0] : refs[refs.length - 1];
  const track = video.tracklets[video.trackletOf[pivot]];
  const at = track.indexOf(pivot);
  const out: number[] = [];
  let prev = pivot;
  for (let i = at + direction; i >= 0 && i < track.length; i += direction) {
    const g = track[i];
    if (!video.clean[g] || !video.clean[prev] ||
      Math.abs(video.pts[video.detPos[g]] - video.pts[video.detPos[pivot]]) > NEIGHBOUR_SECONDS + 1e-9 ||
      !(direction < 0 ? consecutive(video, g, prev) : consecutive(video, prev, g))) break;
    out.push(g);
    prev = g;
  }
  return out;
}
