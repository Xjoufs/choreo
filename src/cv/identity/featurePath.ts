// 特征路径（2026-12-17 派活单 E · A 线）：外观是特征向量（osnet 模式）时的认人流程。
//
// 以前（派活单 D）：主模型（只看位置 / 动作）跑一遍 + 外观那份 video 用自己的逐帧连框再跑一遍，mergeColourFallback 把两遍叠起来。
// 现在：外观直接跑在主模型跟踪器的跟踪段上（pipeline.unifyVideo），一遍解完——
//   1. 统一分段，拼接只按动作（链与主模型完全相同，不随取到哪些截图而变）；
//   2. 原子段否决（atoms.ts）：号是点名传过来的、自己没被点名点中、也没被前后两次点名同时证实的原子段，
//      整段外观对「纯净库」明显更像别人就把它从链上切下来、禁掉原来的号、只重解一次分配；
//   3. 余量门：外观 / 规则 3 给的号，至少得比第二像的号领先 assignMargin。
// 颜色模式、不传外观 video、fused 模式都不进这条路径（index.ts 里判断），行为与以前逐位相同。

import { appearanceMargins, buildAtoms, cutVetoed, majorityLabel, vetoChecks } from "./atoms";
import { MIN_CALIBRATION_GAP } from "./appearance";
import type { VetoOutcome } from "./atoms";
import { runComboSteps } from "./combo";
import type { AssignmentOptions } from "./ilp";
import { runFrozenSteps } from "./pipeline";
import type { AnchorClickSet, FrozenResult } from "./pipeline";
import type { IdentityVideo } from "./prepare";
import { RECLAIM_DEFAULTS } from "./secondClaim";

export interface FeaturePathParams {
  /** 总开关。false = 派活单 D 的行为（两路 + 合并层）。 */
  unified: boolean;
  /** 统一分段下拼接是否用外观。false = 只按动作（链与主模型相同）。 */
  stitchAppearance: boolean;
  /** 原子段否决。 */
  veto: boolean;
  /** 否决门槛：max z(别的号) − z(传来的号) ≥ vetoBeta（z 分余量，按视频、按模型各自标定过）。 */
  vetoBeta: number;
  /** 存疑下限：vetoWeak ≤ 余量 < vetoBeta 时号保留，但标成没把握（IdentityLabel.mergeTime）。 */
  vetoWeak: number;
  /** 原子段至少这么长（秒）才验：框数 ≥ round(vetoMinSeconds × hz)。 */
  vetoMinSeconds: number;
  /** 原子段至少有这么多张外观样本才验。 */
  vetoMinSamples: number;
  /** 外观 / 规则 3 给的号的最低余量 z(给的号) − max z(别的号)；null = 不设。 */
  assignMargin: number | null;
}

/**
 * 默认值的来历（都只在调的一组上定：case1 / case3 / studio-01–06、08、10、11 + aespa / Tippy Toes / SHOOTING STAR）：
 * - stitchAppearance = false：调的一组上全帧和各种取样下，只按动作接的错认都不多于按外观接；
 * - vetoBeta = 0.30：调的一组里没有被核实为传错的够长段最大余量与已核实传错的段最小余量之间的平台内（见结果文档）；
 * - vetoMinSeconds / vetoMinSamples / vetoWeak：固定值，不调；
 * - assignMargin：按「错认对调不增加、认对少不超过 4 格」的代价规则取（见结果文档）。
 */
export const FEATURE_PATH_DEFAULTS: Readonly<FeaturePathParams> = Object.freeze({
  unified: true,
  stitchAppearance: false,
  veto: true,
  vetoBeta: 0.3,
  vetoWeak: 0.1,
  vetoMinSeconds: 1.0,
  vetoMinSamples: 5,
  assignMargin: 0.05,
});

export function resolveFeaturePath(overrides?: Partial<FeaturePathParams>): FeaturePathParams {
  return { ...FEATURE_PATH_DEFAULTS, ...(overrides ?? {}) };
}

export interface FeaturePathRun extends FrozenResult {
  /** 余量门去掉号的片段（片段编号），见 appearanceMargins */
  marginDropped?: Set<number>;
}

/**
 * 特征路径的分步流程（生成器：大步骤之间 yield，调用方可以把线程让给界面）。
 * video 必须是 unifyVideo 的结果（外观特征 + 主模型的跟踪段 / 并框事件）。
 */
export function* runFeaturePathSteps(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  fp: FeaturePathParams,
  options: { ilp?: AssignmentOptions } = {},
): Generator<void, FeaturePathRun, void> {
  const first = yield* runFrozenSteps(video, K, clicks, { ilp: options.ilp, stitchAppearance: fp.stitchAppearance, rosterEvidence: true });
  let run: FeaturePathRun = first;
  if (fp.veto && video.calibration.pos - video.calibration.neg >= MIN_CALIBRATION_GAP) {
    yield;
    const atoms = buildAtoms(video, first.anchors);
    const checks = vetoChecks(video, atoms, first, fp);
    const outcome: VetoOutcome = {
      checks,
      atoms: atoms.atoms,
      cut: 0,
      doubt: checks.filter((c) => c.verdict === "doubt").length,
      reverted: 0,
      unresolved: 0,
    };
    const vetoed = checks.filter((c) => c.verdict === "veto");
    if (vetoed.length) {
      // 只否决一轮：在链上切开、禁号、重解分配；不重新拼接（按动作重新拼接会把切口原样接回去）、不再跑一致性切。
      const { trackSet, banned } = cutVetoed(video, first.finalSet, atoms, checks);
      yield;
      const final = yield* runComboSteps(video, trackSet, first.anchors, first.numbers, RECLAIM_DEFAULTS, video.medianHeight, {
        ilp: options.ilp,
        banned,
        rosterSupport: first.rosterSupport,
      });
      outcome.cut = vetoed.length;
      for (const c of vetoed) {
        const after = majorityLabel(atoms.atoms[c.atom], final);
        c.after = after;
        if (after === c.label) outcome.reverted += 1;
        else if (after === null) outcome.unresolved += 1;
      }
      run = { ...first, finalSet: trackSet, final, veto: outcome };
    } else {
      run = { ...first, veto: outcome };
    }
  }
  if (fp.assignMargin !== null) {
    const margins = appearanceMargins(video, run.final, run.numbers);
    const dropped = new Set<number>();
    for (const [pid, m] of margins) if (m < fp.assignMargin) dropped.add(pid);
    run = { ...run, marginDropped: dropped };
  }
  return run;
}
