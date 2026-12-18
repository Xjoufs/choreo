// 取样计划（2026-12-17 派活单 E · A 线）：外观特征只算被挑中的那些截图。
//
// 只看主模型的 video（框、分数、是否干净、跟踪段、并框事件）和点名，**不碰特征**：
// 手机上先跑检测和主模型，再按这份计划回头裁图算特征；电脑评测时旁路文件里只把计划内的特征挂上去。
// 纯函数，没有随机。

import { buildAtoms, majorityPiece } from "./atoms";
import { betterShot, pickByBins, shotGrades, SHOT_GRADE_UNCLEAN, SHOT_GRADE_USABLE } from "./appearance";
import { FEATURE_PATH_DEFAULTS } from "./featurePath";
import { resolveAnchors, runFrozen } from "./pipeline";
import type { AnchorClickSet, FrozenResult } from "./pipeline";
import type { IdentityVideo } from "./prepare";

export interface SamplePlanParams {
  /** 每个原子段每秒取几张 */
  ratePerSecond: number;
  /** 每个原子段至少 / 至多取几张（干净框不够时有多少取多少） */
  minPerAtom: number;
  maxPerAtom: number;
  /** 点名点中的原子段至少这么多张（它们是外观库） */
  perAnchorAtom: number;
  /** 要验的原子段（号是点名传过来的、够长、自己没被点中）至少这么多张 */
  perVetoAtom: number;
  /** 每个被点中的框：同一条跟踪段上、点名时刻 ± anchorRadiusS 秒内补到这么多张（预检的服装可分度要用） */
  anchorNear: number;
  anchorRadiusS: number;
  /** 不是点名段、时长不到这么多秒的原子段不取 */
  minSeconds: number;
  /** 干净框不到这么多的原子段不取 */
  minClean: number;
  /** 几何上有拼接候选的跟踪段，前一段的尾、后一段的头各补这么多张（0 = 不补） */
  edgePerTrack: number;
  /** 取样格的起点错开多少格（0..1）。只给评测量「结果对取样位置有多敏感」用，App 不传。 */
  offset?: number;
  /** Evaluation-only alternative for choosing a usable sample within a bin. */
  chooseShot?: (bins: readonly number[], better: (a: number, b: number) => boolean) => number;
}

const BASE: SamplePlanParams = {
  ratePerSecond: 1,
  minPerAtom: 5,
  maxPerAtom: 10,
  perAnchorAtom: 12,
  perVetoAtom: 8,
  anchorNear: 10,
  anchorRadiusS: 2,
  minSeconds: 1.0,
  minClean: 3,
  edgePerTrack: 0,
};

/**
 * 三档预算（设计稿 3.6）：A = 每原子段 5–10 张、不到 1 秒不取；B = 同 A 但 0.5 秒起取；
 * C = A + 有拼接候选的跟踪段头尾各补 3 张。
 */
export const SAMPLE_PLAN_BUDGETS: Readonly<Record<"A" | "B" | "C", Readonly<SamplePlanParams>>> = Object.freeze({
  A: Object.freeze({ ...BASE }),
  B: Object.freeze({ ...BASE, minSeconds: 0.5 }),
  C: Object.freeze({ ...BASE, edgePerTrack: 3 }),
});

/**
 * 默认档 = C。只按调的一组选（31-backend-result-e-algo.md）：三档各跑 4 个取样格起点，要求每一次都不差于旧管线全帧
 * （认对 ≥ 731 格、错认 ≤ 10、对调 ≤ 7）——A 有一次认对只有 724 格，B 有一次 10 个错 8 个对调，只有 C 四次都过。
 * C 在 12 人 / 9 人的视频上超过 3,000 张（最多 4,710）；要更省就换 A（最多 2,778 张）。
 */
export const SAMPLE_PLAN_DEFAULTS: Readonly<SamplePlanParams> = SAMPLE_PLAN_BUDGETS.C;

export interface AppearanceSamplePlan {
  /** 要算特征的框，与 IdentityLabel 同一套地址（pos = 帧位置，det = 这一帧里的原始检测下标），按 (pos, det) 升序 */
  boxes: { pos: number; det: number }[];
  /** 按主模型 video 的全局检测号：1 = 要 */
  want: Uint8Array;
  stats: { atoms: number; sampledAtoms: number; anchorAtoms: number; vetoAtoms: number; edgeTracks: number; count: number };
}

/**
 * 定出要哪些截图。main = 主模型的 video（prepareIdentityVideo(..., { colourCues: false })）。
 * mainRun 不传就在里面用主模型跑一遍（只按位置 / 动作，不用外观），用来知道哪些原子段的号是点名传过来的。
 */
export function planAppearanceSamples(
  main: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  params: SamplePlanParams = SAMPLE_PLAN_DEFAULTS,
  mainRun?: Pick<FrozenResult, "final">,
): AppearanceSamplePlan {
  const P = params;
  const { pts, detPos, bbox } = main;
  const want = new Uint8Array(main.detectionCount);
  const anchors = resolveAnchors(main, clicks, K);
  const atomSet = buildAtoms(main, anchors);
  const { atoms, anchorOf } = atomSet;
  const grade = shotGrades(main, atoms);
  const usable = (g: number) => grade[g] < SHOT_GRADE_UNCLEAN;
  const timeOf = (g: number) => pts[detPos[g]];
  const better = (a: number, b: number) => betterShot(main, grade, a, b);
  const choose = P.chooseShot;
  const select = (list: number[], n: number, range?: [number, number], shift = 0) => {
    const preferred = list.filter((g) => grade[g] <= SHOT_GRADE_USABLE);
    const candidates = preferred.length >= Math.min(n, list.length) ? preferred : list;
    for (const g of pickByBins(candidates, n, timeOf, better, {
      range, offset: shift, ...(choose ? { choose: (bin: number[]) => choose(bin, better) } : {}),
    })) want[g] = 1;
  };
  const run = mainRun ?? runFrozen(main, K, clicks);
  const minVetoFrames = Math.round(FEATURE_PATH_DEFAULTS.vetoMinSeconds * main.hz);
  const offset = P.offset ?? 0;
  let sampledAtoms = 0;
  let vetoAtoms = 0;
  atoms.forEach((refs, i) => {
    const cleanRefs: number[] = [];
    for (let j = 0; j < refs.length; j += 1) if (usable(refs[j])) cleanRefs.push(refs[j]);
    if (cleanRefs.length < P.minClean) return;
    const t0 = pts[detPos[refs[0]]];
    const duration = pts[detPos[refs[refs.length - 1]]] - t0;
    const isAnchor = anchorOf.has(i);
    if (!isAnchor && duration < P.minSeconds - 1e-9) return;
    let n = Math.min(P.maxPerAtom, Math.max(P.minPerAtom, Math.ceil(duration * P.ratePerSecond)));
    if (isAnchor) n = Math.max(n, P.perAnchorAtom);
    else if (P.perVetoAtom > 0 && refs.length >= minVetoFrames) {
      // 要验的原子段：主模型那一遍里，它多数框所在的片段的号是点名传过来的
      const pid = majorityPiece(refs, run.final.pieces.pidOfDet);
      const source = pid >= 0 ? run.final.source.get(pid) : undefined;
      if (source === "hard" || source === "propagation") {
        n = Math.max(n, P.perVetoAtom);
        vetoAtoms += 1;
      }
    }
    n = Math.min(n, cleanRefs.length);
    // 时间范围均分成 n 格，每格取分数最高的干净框（同分取早的）
    select(cleanRefs, n, [t0, t0 + duration], offset);
    sampledAtoms += 1;
  });
  // 点名加密：每个被点中的框，同一条跟踪段上点名时刻前后 anchorRadiusS 秒内等间隔补到 anchorNear 张
  if (P.anchorNear > 0) {
    for (const anchor of anchors) {
      for (const [det] of anchor.labels) {
        const t = main.trackletOf[det];
        if (t < 0) continue;
        const near: number[] = [];
        const refs = main.tracklets[t];
        for (let j = 0; j < refs.length; j += 1) {
          if (usable(refs[j]) && Math.abs(pts[detPos[refs[j]]] - anchor.time) <= P.anchorRadiusS + 1e-9) near.push(refs[j]);
        }
        select(near, P.anchorNear);
      }
    }
  }
  // 有拼接候选的跟踪段（stitch.ts 的几何条件）：前一段的尾 stitchWindow 秒、后一段的头 stitchWindow 秒各补 edgePerTrack 张
  let edgeTracks = 0;
  if (P.edgePerTrack > 0) {
    const T = main.tracklets;
    const { stitchGap, stitchWindow } = main.params;
    const start = T.map((refs) => pts[detPos[refs[0]]]);
    const end = T.map((refs) => pts[detPos[refs[refs.length - 1]]]);
    const order = T.map((_, t) => t).sort((a, b) => start[a] - start[b] || a - b);
    const needTail = new Set<number>();
    const needHead = new Set<number>();
    for (let e = 0; e < T.length; e += 1) {
      const be = T[e][T[e].length - 1] * 4;
      for (const s of order) {
        const gap = start[s] - end[e];
        if (gap <= 1e-9) continue;
        if (gap > stitchGap + 1e-9) break;
        const bs = T[s][0] * 4;
        const height = Math.max(bbox[be + 3] - bbox[be + 1], bbox[bs + 3] - bbox[bs + 1], 1e-6);
        const dx = (bbox[be] + bbox[be + 2]) / 2 - (bbox[bs] + bbox[bs + 2]) / 2;
        const dy = (bbox[be + 1] + bbox[be + 3]) / 2 - (bbox[bs + 1] + bbox[bs + 3]) / 2;
        if (Math.hypot(dx, dy) > (0.5 + 1.5 * gap) * height) continue;
        needTail.add(e);
        needHead.add(s);
      }
    }
    const cleanIn = (t: number, keep: (time: number) => boolean): number[] => {
      const out: number[] = [];
      const refs = T[t];
      for (let j = 0; j < refs.length; j += 1) if (usable(refs[j]) && keep(pts[detPos[refs[j]]])) out.push(refs[j]);
      return out;
    };
    for (const e of needTail) select(cleanIn(e, (time) => time >= end[e] - stitchWindow), P.edgePerTrack);
    for (const s of needHead) select(cleanIn(s, (time) => time <= start[s] + stitchWindow), P.edgePerTrack);
    edgeTracks = needTail.size + needHead.size;
  }
  const boxes: { pos: number; det: number }[] = [];
  for (let g = 0; g < main.detectionCount; g += 1) if (want[g]) boxes.push({ pos: detPos[g], det: main.detRawIndex[g] });
  return {
    boxes,
    want,
    stats: { atoms: atoms.length, sampledAtoms, anchorAtoms: anchorOf.size, vetoAtoms, edgeTracks, count: boxes.length },
  };
}
