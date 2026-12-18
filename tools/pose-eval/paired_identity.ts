/**
 * 新旧模型的身份真值“同一批格子”配对计分。
 *
 * 为什么要有它（代码审查第 1 轮必须改）：scoring.ts 把“真值可见人数 > 这一帧检测框数”的检查点记成被挡，
 * 不计分。所以两个模型各自能计分的检查点不一样，直接比各自的错认、对调总数，可能两个方向都判错。
 *
 * 做法：读新旧两份 app_replay 输出里的 identityScoring（同一份真值 + 各自的计分帧），
 * 只留下两个模型都“非被挡、非点名时刻、无不确定人”的检查点，再分别调用同一个 scoreSparseTruth。
 * 对调（idSwitches）在这个子集上按原口径重算，不是两份总数相减。
 *
 * 用法：node .build/tools/pose-eval/paired_identity.js --old <old.json> --new <new.json>
 * 输出（stdout，一行 JSON）：{ videoId, checkpointsTotal, commonCheckpoints, occludedOldOnly, occludedNewOnly,
 *   occludedBoth, anchorOrUncertain, old: ScoreOutcome, new: ScoreOutcome }
 */
import * as fs from "node:fs";

import { scoreSparseTruth, type ScoredFrame } from "../replay/identity/scoring";
import type { SparseTruth } from "../replay/identity/types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyJson = any;

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

function readJson(filePath: string): AnyJson {
  return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^﻿/, ""));
}

function nearestFrame(frames: ScoredFrame[], pts: number, tol: number): ScoredFrame | null {
  let best: ScoredFrame | null = null;
  let bestDelta = Infinity;
  for (const f of frames) {
    const d = Math.abs(f.pts - pts);
    if (d <= tol + 1e-9 && d < bestDelta) {
      best = f;
      bestDelta = d;
    }
  }
  return best;
}

/** 和 scoring.ts 的被挡判定同口径：真值可见人数 > 这一帧检测框数 */
function isOccluded(frames: ScoredFrame[], cp: SparseTruth["checkpoints"][number], tol: number): boolean {
  const frame = nearestFrame(frames, cp.pts, tol);
  if (!frame) return false;
  const visible = Object.values(cp.dancers).filter((info) => info.state === "visible").length;
  return visible > (frame.detectionCount ?? frame.boxes.length);
}

export function pairedIdentity(oldOut: AnyJson, newOut: AnyJson): AnyJson {
  const so = oldOut.identityScoring;
  const sn = newOut.identityScoring;
  if (!so || !sn) throw new Error("新旧输出里必须都有 identityScoring（请用新版 app_replay 重跑）");
  const truth: SparseTruth = so.truth;
  if (JSON.stringify(truth.checkpoints) !== JSON.stringify(sn.truth.checkpoints)) {
    throw new Error("新旧两份输出用的身份真值不一致，不能配对");
  }
  const hz = truth.detection_hz || 10;
  const tol = 1.0 / (2.0 * hz);
  const anchors: number[] = [...(so.anchorFrameTimes ?? []), ...(sn.anchorFrameTimes ?? [])];
  const isAnchor = (pts: number) => anchors.some((t) => Math.abs(t - pts) <= tol + 1e-6);
  const framesOld = so.scoredFrames as ScoredFrame[];
  const framesNew = sn.scoredFrames as ScoredFrame[];

  const keep: SparseTruth["checkpoints"] = [];
  let occludedOldOnly = 0;
  let occludedNewOnly = 0;
  let occludedBoth = 0;
  let anchorOrUncertain = 0;
  for (const cp of truth.checkpoints) {
    if (isAnchor(cp.pts) || Object.values(cp.dancers).some((info) => info.state === "uncertain")) {
      anchorOrUncertain += 1;
      continue;
    }
    const oo = isOccluded(framesOld, cp, tol);
    const on = isOccluded(framesNew, cp, tol);
    if (oo && on) occludedBoth += 1;
    else if (oo) occludedOldOnly += 1;
    else if (on) occludedNewOnly += 1;
    else keep.push(cp);
  }
  const subset: SparseTruth = { ...truth, checkpoints: keep };
  // 两边用同一份合并后的点名时刻，保证被排除的时刻一致
  const outOld = scoreSparseTruth(subset, framesOld, anchors);
  const outNew = scoreSparseTruth(subset, framesNew, anchors);
  if (outOld.cells !== outNew.cells || outOld.occludedCells !== 0 || outNew.occludedCells !== 0) {
    throw new Error(`配对子集计分不一致：cells ${outOld.cells}/${outNew.cells}，被挡 ${outOld.occludedCells}/${outNew.occludedCells}`);
  }
  return {
    videoId: newOut.videoId ?? oldOut.videoId,
    checkpointsTotal: truth.checkpoints.length,
    commonCheckpoints: keep.length,
    occludedOldOnly,
    occludedNewOnly,
    occludedBoth,
    anchorOrUncertain,
    old: outOld,
    new: outNew,
  };
}

function main(): void {
  const oldPath = arg("--old");
  const newPath = arg("--new");
  if (!oldPath || !newPath) throw new Error("用法：paired_identity --old <old.json> --new <new.json>");
  const res = pairedIdentity(readJson(oldPath), readJson(newPath));
  process.stdout.write(`${JSON.stringify(res)}\n`);
}

if (require.main === module) {
  main();
}
