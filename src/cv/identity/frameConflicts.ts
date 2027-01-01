import { aligned, type MotionEvidence } from "./exclusionReview";
import { MIN_CALIBRATION_GAP, makeSamples, pairSimilarity, zScore } from "./appearance";

export interface IdentityLabel {
  pos: number;
  /** raw detection index in that frame */
  det: number;
  dancer: number;
  source: "hard" | "appearance" | "rule1" | "rule2" | "rule3";
  /** 交叉时补出的编号只对应当前的真框，不能借到相邻时刻。 */
  frameOnly?: true;
  /** 主支排除法与点名外观库冲突，且确实落在重新核实过的轨迹内。延伸和换下的旧号不标记。 */
  exclusionCore?: true;
  /** 遮挡复核撤回的旧号。只禁止在此刻从邻帧借回，不能否决另一真框。 */
  displacedDancer?: number;
  /**
   * 这个号经过的并框事件时刻（秒）：经过两人 / 多人挤成一团之后靠单侧点名传播或规则 1、2 推断出来、
   * 到下一次点名前没被另一侧点名证实的号才有（把握度记 0.8，见 identityFrames.INFERRED_IDENTITY_CONFIDENCE）。
   * 没有 = 点名直接传播且没经过并框事件（把握度 1）。
   * 短缺口用两侧编号补上的框也标为推断，时间取缺口前最后一个已有编号的时刻。
   * 或（派活单 E 的特征路径）：整段外观对这个号存疑（原子段余量落在存疑区间），或同一时段有一段被外观否决后没人接手、
   * 而它更像的正是这个号——这时值是那个原子段的开始时刻。
   */
  mergeTime?: number;
}

interface FrameLabels {
  labels: IdentityLabel[];
  excludedDetections?: { pos: number; det: number }[];
}

/** 只记外观实际给出的走位线索。主支缺号、其余人和两支均无矛盾才保留。
 * 不提升为标签，也不保存颜色向量。最终取位还要核对原框、原号和前后连续性。 */
export function unassignedRouteEvidence(result: FrameLabels, motion: MotionEvidence, colour: MotionEvidence, k: number) {
  const v = motion.video, w = colour.video, a = motion.run.final, b = colour.run.final;
  const out: { pos: number; det: number; dancer: number }[] = [];
  if (k < 3 || !motion.run.anchors.length || !colour.run.anchors.length || !aligned(v,w)) return out;
  const skip = new Set(result.excludedDetections?.map(d => d.pos));
  for (const anchor of motion.run.anchors) skip.add(anchor.pos);
  for (const anchor of colour.run.anchors) skip.add(anchor.pos);
  const byFrame = new Map<number, IdentityLabel[]>();
  for (const p of result.labels) {
    const row = byFrame.get(p.pos);
    if (row) row.push(p);
    else byFrame.set(p.pos,[p]);
  }
  frame: for (const [pos,row] of byFrame) {
    if (skip.has(pos) || row.length !== k-1 || v.frameStart[pos+1]-v.frameStart[pos] !== k ||
        new Set(row.map(p => p.dancer)).size !== k-1 || new Set(row.map(p => p.det)).size !== k-1) continue;
    let hint: (typeof out)[number] | undefined;
    for (let g = v.frameStart[pos]; g < v.frameStart[pos+1]; g++) {
      const label = row.find(p => p.det === v.detRawIndex[g]);
      const main = a.labels.get(a.pieces.pidOfDet[g]), piece = b.pieces.pidOfDet[g], other = b.labels.get(piece);
      if (label) {
        if ((main !== undefined && main !== label.dancer) || (other !== undefined && other !== label.dancer)) continue frame;
        continue;
      }
      if (hint || main !== undefined || !other || b.source.get(piece) !== "appearance" ||
          row.some(p => p.dancer === other)) continue frame;
      hint = { pos, det: v.detRawIndex[g], dancer: other };
    }
    if (hint) out.push(hint);
  }
  return out;
}

type ColourLimits = { minSamples: number; minZ: number; minMargin: number };

// 有可比较部位但连本片不同人的相似度基准都达不到，不能让其余样本平均掉这个反例。
function inconsistentColours(w: MotionEvidence["video"], samples: Int32Array): boolean {
  for (let i = 1; i < samples.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = samples[i], b = samples[j];
      if ((w.validMask[a] & w.validMask[b]) && pairSimilarity(w, a, b) < w.calibration.neg) return true;
    }
  }
  return false;
}

/** 长色段可能跨过一次换人。只撤回遮挡与全员分开之间有反证的覆盖。
 * 两支可能一起跟错，所以还要求两人分别连到同一次点名，且短段能独立通过原纠错检验。 */
export function reviewColourOverrides(
  motion: MotionEvidence, colour: MotionEvidence, main: ReadonlyMap<number, IdentityLabel>,
  working: Map<number, IdentityLabel>, galleries: ReadonlyMap<number, Int32Array>, limits: ColourLimits,
): number {
  const { video: v, run } = motion, { video: w, run: c } = colour, n = c.numbers.length;
  const { calibration } = w;
  if (n < 3 || v.params.tracker?.crowdMinIou === undefined || (w.appearanceMode && w.appearanceMode !== "colour") ||
      calibration.source !== "video" || !calibration.positive || !calibration.negative ||
      !(calibration.pos - calibration.neg >= MIN_CALIBRATION_GAP) || !c.anchors.length || !aligned(v, w) ||
      !c.numbers.every(id => galleries.has(id))) return 0;
  const a = run.anchors.flatMap(p => p.labels), b = c.anchors.flatMap(p => p.labels);
  const left = new Map(a), right = new Map(b);
  if (a.some(([g,id]) => right.get(g) !== id) || b.some(([g,id]) => left.get(g) !== id)) return 0;
  const pinned = new Set(a.map(([g]) => v.detPos[g]));
  const key = (g: number) => w.detPos[g] * 65536 + w.detRawIndex[g];
  const hard = (p: IdentityLabel | undefined, id: number) =>
    p?.dancer === id && p.source === "hard" && !p.frameOnly && p.mergeTime === undefined;
  const pending: { gs: number[]; id: number; other: number }[] = [];

  function scan(ref: number, id: number, step: number, clicked: Map<number, number>) {
    const track = w.tracklets[w.trackletOf[ref]];
    if (!track || v.trackletOf[ref] < 0) return;
    const witness: number[] = [], tail: number[] = [];
    let prev = ref, other = 0, piece = -1, boundary = false;
    for (let i = track.indexOf(ref); i >= 0 && i < track.length; i += step) {
      const g = track[i], pos = w.detPos[g], dt = step * (w.pts[pos] - w.pts[w.detPos[prev]]);
      if (v.trackletOf[g] !== v.trackletOf[ref] || (g !== ref &&
        (pinned.has(pos) || step * (pos - w.detPos[prev]) !== 1 || !(dt > 0 && dt <= 1.5 / w.hz)))) return;
      if (!v.clean[g] || !w.clean[g]) {
        // 低分本身不能证明发生过遮挡，重叠也必须落在同一个被覆盖的片段里。
        boundary = !!(v.overlapped[g] && w.overlapped[g] && !v.clean[g] && !w.clean[g]) &&
          c.final.pieces.pidOfDet[g] === piece && hard(main.get(key(g)), id) && working.get(key(g))?.dancer === other;
        break;
      }
      prev = g;
      const k = key(g), p = working.get(k), pid = c.final.pieces.pidOfDet[g];
      if (!hard(main.get(k), id) || !p || c.final.labels.get(pid) !== p.dancer) return;
      const count = w.frameStart[pos + 1] - w.frameStart[pos];
      if (!tail.length && hard(p, id) && c.final.source.get(pid) === "hard" && count === n) {
        witness.push(pos);
        continue;
      }
      if (count !== n - 1 || p.dancer === id || p.source !== "appearance" || p.frameOnly ||
          p.mergeTime !== undefined || c.final.source.get(pid) !== "appearance") return;
      if (!tail.length) { other = p.dancer; piece = pid; }
      if (pid !== piece || other !== p.dancer) return;
      // 其余真框都有各自的编号，只缺被覆盖的人。多余框、空框或重复号都不能借排除法定案。
      const seen = new Set<number>();
      for (let j = w.frameStart[pos]; j < w.frameStart[pos+1]; j++) {
        const label = working.get(key(j));
        if (!label || label.dancer === id || seen.has(label.dancer) || !clicked.has(label.dancer)) return;
        seen.add(label.dancer);
      }
      tail.push(g);
    }
    if (!boundary || witness.length < limits.minSamples || tail.length < limits.minSamples) return;
    const second = clicked.get(other);
    if (second === undefined || v.trackletOf[second] < 0) return;
    let clean = 0;
    for (const pos of witness) {
      let found = false;
      for (let g = w.frameStart[pos]; g < w.frameStart[pos+1]; g++) {
        if (v.trackletOf[g] !== v.trackletOf[second]) continue;
        if (!hard(working.get(key(g)), other) || !hard(main.get(key(g)), other)) return;
        const pid = c.final.pieces.pidOfDet[g], label = c.final.labels.get(pid);
        if (label !== undefined && label !== other) return;
        found = true;
        if (v.clean[g] && w.clean[g]) {
          if (w.trackletOf[g] !== w.trackletOf[second] || label !== other || c.final.source.get(pid) !== "hard") return;
          clean++;
        }
      }
      if (!found) return;
    }
    if (clean < limits.minSamples) return;
    const samples = makeSamples(w, tail.sort((x, y) => x - y), w.params.sampleMax);
    // 裁决到每个框，不能拿抽样覆盖长段或替没有服色的那一帧做决定。
    if (samples.length !== tail.length || inconsistentColours(w, samples)) return;
    for (let i = 1; i < samples.length; i++) {
      if (!(w.validMask[samples[i - 1]] & w.validMask[samples[i]])) return;
    }
    const score = zScore(w, samples, galleries.get(id) ?? null);
    if (score === null || !Number.isFinite(score) || score < limits.minZ) return;
    const disputed = new Set(tail);
    for (const [dancer, refs] of galleries) {
      if (refs.some(g => disputed.has(g))) return;
      if (dancer === id) continue;
      const z = zScore(w, samples, refs);
      if (z === null || !Number.isFinite(z) || score <= z || (dancer === other && score - z < limits.minMargin)) return;
    }
    pending.push({ gs: tail, id, other });
  }

  for (const anchor of c.anchors) {
    const clicked = new Map(anchor.labels.map(([g, id]) => [id, g]));
    if (clicked.size !== n || anchor.labels.length !== n) continue;
    for (const [id, g] of clicked) {
      scan(g, id, -1, clicked);
      scan(g, id, 1, clicked);
    }
  }
  // 先判完再写。若同一帧有两种恢复提案，整段回退，不能按编号顺序选赢家。
  let restored = 0;
  const counts = new Map<number, number>();
  for (const { gs } of pending) for (const g of gs) counts.set(w.detPos[g], (counts.get(w.detPos[g]) ?? 0) + 1);
  for (const { gs, id, other } of pending) {
    if (gs.some(g => counts.get(w.detPos[g]) !== 1)) continue;
    for (const g of gs) {
      working.set(key(g), { pos: w.detPos[g], det: w.detRawIndex[g], dancer: id, source: "hard",
        frameOnly: true, mergeTime: w.pts[w.detPos[gs[0]]], displacedDancer: other });
      restored++;
    }
  }
  return restored;
}

// 原轨也可能中途换人。只拿同一轮点名附近的干净样本作反证，不能让整条轨迹收入自己的错框后自证。
function contradictedByColour(
  motion: MotionEvidence, colour: MotionEvidence, g: number, seed: number, limits: ColourLimits,
): boolean {
  const v = motion.video, w = colour.video;
  const mp = motion.run.final.pieces.pidOfDet, cp = colour.run.final.pieces.pidOfDet;
  const near = (ref: number) => {
    const center = v.detPos[ref], mt = v.trackletOf[ref], ct = w.trackletOf[ref];
    const refs: number[] = [];
    for (let j = 0; j < w.params.stitchSamples; j++) {
      for (const pos of j === 0 ? [center] : [center - j, center + j]) {
        if (pos < 0 || pos >= v.frameCount) continue;
        for (let i = v.frameStart[pos]; i < v.frameStart[pos + 1]; i++) {
          // 点名本身就切段，参照片允许取点击两侧。待裁决的框不越过分段边界。
          if (v.trackletOf[i] !== mt || w.trackletOf[i] !== ct) continue;
          if (ref !== g || (mp[i] === mp[ref] && cp[i] === cp[ref])) refs.push(i);
        }
      }
    }
    return makeSamples(w, refs, refs.length).slice(0, limits.minSamples);
  };
  const local = near(g), reference = near(seed);
  const own = zScore(w, local, reference);
  if (own === null) return false;
  // 少量样本时取最相似的一张，很容易被混进来的单帧误导。若组内有可比较的
  // 颜色对连本视频的负样本基准都达不到，保留冲突，不能用这一组证明胜出。
  if (inconsistentColours(w, local) || inconsistentColours(w, reference)) return true;
  return colour.run.anchors.some(a => a.pos === v.detPos[seed] && a.labels.some(([other]) => {
    if (other === seed) return false;
    const score = zScore(w, local, near(other));
    return score !== null && score >= limits.minZ && score - own >= limits.minMargin;
  }));
}

const weakRule = (p: IdentityLabel) => !p.frameOnly && (p.source === "rule1" || p.source === "rule2");

/** 在两支完整推断、负证据和短缺口处理后才校验手点并消解同帧争号，避免重新分配整段。 */
export function reconcileFrameLabels(
  result: FrameLabels, motion: MotionEvidence, colour: MotionEvidence, limits: ColourLimits,
): IdentityLabel[] {
  const { labels } = result;
  const { video: v, run: main } = motion, { video: w, run: other } = colour;
  if (v.params.tracker?.crowdMinIou === undefined || (w.appearanceMode && w.appearanceMode !== "colour")) return labels;

  const motionClicks = main.anchors.flatMap(a => a.labels), colourClicks = other.anchors.flatMap(a => a.labels);
  if (!motionClicks.length || !aligned(v, w)) return labels;
  // 同一落框重复提交仍然是同一条证据。两个方向都检查，不能让 Map 静默覆盖异号。
  const colours = new Map(colourClicks), points = new Map(motionClicks);
  if (motionClicks.some(([g, id]) => colours.get(g) !== id) || colourClicks.some(([g, id]) => points.get(g) !== id)) return labels;
  const clicks = [...points.entries()];
  const clickedPositions = new Set(clicks.map(([g]) => v.detPos[g]));
  const atClick: IdentityLabel[] = [];
  const first = new Map<number, IdentityLabel>(), pairs = new Map<number, IdentityLabel[]>();
  for (const label of labels) {
    if (clickedPositions.has(label.pos)) atClick.push(label);
    const key = label.dancer * v.frameCount + label.pos;
    const prev = first.get(key);
    if (!prev) first.set(key, label);
    else {
      const group = pairs.get(key) ?? [prev];
      group.push(label);
      pairs.set(key, group);
    }
  }
  const mp = main.final.pieces.pidOfDet, cp = other.final.pieces.pidOfDet;
  const detection = ({ pos, det }: IdentityLabel) => {
    for (let g = v.frameStart[pos]; g < v.frameStart[pos + 1]; g++) if (v.detRawIndex[g] === det) return g;
    return -1;
  };
  // 两条支路均可沿未中断的原轨迹和同一拆分段追到同一次点名。
  // 仅凭 hard 标记不够，它可能已在交叉处接到了别的人。
  const anchored = (g: number, h: number, id: number) => {
    if (main.final.source.get(mp[g]) !== "hard" || main.final.labels.get(mp[g]) !== id ||
        other.final.source.get(cp[g]) !== "hard" || other.final.labels.get(cp[g]) !== id ||
        other.final.labels.get(cp[h]) === id || v.trackletOf[g] < 0 || w.trackletOf[g] < 0 ||
        clicks.some(([a, d]) => d !== id && (v.trackletOf[a] === v.trackletOf[g] || w.trackletOf[a] === w.trackletOf[g]))) return false;
    const seeds = clicks.filter(([a, d]) => d === id && mp[a] === mp[g] && cp[a] === cp[g] &&
      v.trackletOf[a] === v.trackletOf[g] && w.trackletOf[a] === w.trackletOf[g]);
    return seeds.length > 0 && !seeds.some(([a]) => contradictedByColour(motion, colour, g, a, limits));
  };

  const changes = new Map<IdentityLabel, IdentityLabel | null>();
  // 传播中断后，规则可能把点中的人和一个未点的人对调。此时两个编号都唯一，
  // 不会进入下方的争号逻辑。只撤销已被手点证伪的推断，不推断另一人是谁。
  for (const p of atClick) {
    if (!weakRule(p)) continue;
    const g = detection(p), clicked = points.get(g);
    if (clicked === undefined || clicked === p.dancer) continue;
    const key = clicked * v.frameCount + p.pos, holder = first.get(key);
    if (pairs.has(key) || pairs.has(p.dancer * v.frameCount + p.pos)) continue;
    if (holder) {
      const h = detection(holder);
      if (!weakRule(holder) || h < 0 || points.has(h)) continue;
    }
    if (clicks.some(([a, d]) => a !== g && v.detPos[a] === p.pos && (d === clicked || d === p.dancer)) ||
        atClick.some(l => l !== p && l !== holder && l.pos === p.pos && (l.det === p.det || l.det === holder?.det)) ||
        result.excludedDetections?.some(b => b.pos === p.pos && (b.det === p.det || b.det === holder?.det))) continue;
    changes.set(p, { pos: p.pos, det: p.det, dancer: clicked, source: "hard", frameOnly: true });
    if (holder) changes.set(holder, null);
  }
  for (const pair of pairs.values()) {
    if (pair.length !== 2) continue;
    const hard = pair.find(p => p.source === "hard" && p.mergeTime === undefined);
    const weak = pair.find(weakRule);
    if (!hard || !weak || hard.det === weak.det) continue;
    const g = detection(hard), h = detection(weak), id = hard.dancer;
    if (g < 0 || h < 0 || result.excludedDetections?.some(b => b.pos === hard.pos && (b.det === hard.det || b.det === weak.det)) ||
        clicks.some(([a, d]) => a !== g && d === id && v.detPos[a] === hard.pos)) continue;
    const direct = colours.get(g) === id;
    const clicked = colours.get(h);
    // 传播被重叠打断后，排除法可能给另一个被点中的框也填上同号。
    // 仅在同帧两处都有独立点击、原号空闲时恢复本帧。不把点名扩到整段。
    if (clicked !== undefined) {
      if (!direct || first.has(clicked * v.frameCount + weak.pos) ||
          clicks.some(([a, d]) => a !== h && d === clicked && v.detPos[a] === weak.pos)) continue;
      changes.set(weak, { pos: weak.pos, det: weak.det, dancer: clicked, source: "hard", frameOnly: true });
    } else {
      if (!direct && !anchored(g, h, id)) continue;
      changes.set(weak, null);
    }
    changes.set(hard, { ...hard, frameOnly: true });
  }
  if (!changes.size) return labels;
  // 同号原先两框都不能作为邻帧候选。恢复本帧后也不允许外借。
  return labels.flatMap(l => changes.has(l) ? changes.get(l) ?? [] : l);
}
