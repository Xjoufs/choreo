/**
 * 派活单 D：读 osnet_features.py 写的 OSNet 旁路文件，把特征挂到 normalizeVideoDetectionResponse 之后的检测上。
 *
 * 旁路文件：<dir>/<id>.osnet.json（frames[k].e 与检测 JSON frames[k].d 逐行对齐，值 = 特征行号，-1 = 没算）
 * + <dir>/<id>.osnet.bin（UInt16 小端，v = q / 65535 × 2 − 1，行优先 [行号][dim]）。
 *
 * 对齐：normalize 会丢掉坏行并按时间排序，所以不靠下标，按「帧时间 + 框四个坐标」（检测 JSON 原样的数）对。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { VideoDetectionResult } from "../../src/native/videoDetection";

export interface OsnetSidecar {
  dim: number;
  count: number;
  model: string;
  detectionSha256?: string;
  frames: Array<{ t: number; e: number[] }>;
  /** 解码后的特征，行优先 */
  vectors: Float32Array;
}

export function decodeSidecar(meta: { dim: number; count: number; model?: string; detectionSha256?: string; frames: Array<{ t: number; e: number[] }> }, bin: Uint8Array): OsnetSidecar {
  const { dim, count } = meta;
  if (bin.length !== dim * count * 2) throw new Error(`OSNet 旁路文件长度不对：${bin.length} ≠ ${dim}×${count}×2`);
  const vectors = new Float32Array(dim * count);
  for (let i = 0; i < dim * count; i += 1) {
    vectors[i] = ((bin[2 * i] | (bin[2 * i + 1] << 8)) / 65535) * 2 - 1;
  }
  return { dim, count, model: meta.model ?? "osnet", detectionSha256: meta.detectionSha256, frames: meta.frames, vectors };
}

export function loadOsnetSidecar(dir: string, id: string): OsnetSidecar {
  const metaPath = path.join(dir, `${id}.osnet.json`);
  const binPath = path.join(dir, `${id}.osnet.bin`);
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8").replace(/^﻿/, ""));
  return decodeSidecar(meta, new Uint8Array(fs.readFileSync(binPath)));
}

const keyOf = (t: number, x1: number, y1: number, x2: number, y2: number) => `${t}|${x1}|${y1}|${x2}|${y2}`;

/**
 * 把特征挂到 detection 的每条检测上（detection.frames[*].detections[*].embedding），返回挂上的条数。
 * rawFrames = 检测 JSON 原样的 frames（{t, d:[[x1,y1,x2,y2,...]]}），必须和旁路文件逐帧同一份（t 相同）。
 */
export function attachEmbeddings(
  detection: VideoDetectionResult,
  rawFrames: Array<{ t: number; d: number[][] }>,
  sidecar: OsnetSidecar,
  /**
   * 数字 = 只用每 stride 帧（检测帧下标 % stride === 0）的特征，模拟手机上 10 / stride Hz 抽算；默认 1 = 全用。
   * 派活单 E：也可以传 { stride?, only? }；only 返回 false 的框不挂特征（字段不存在，管线物理上读不到）——
   * 按取样计划评测时用。only 的参数：帧时间、这一帧里的检测下标、帧下标（都是 normalize 之后的 detection 的）。
   */
  options: number | { stride?: number; only?: (frameTimestamp: number, detIndex: number, frameIndex: number) => boolean } = 1,
): { attached: number; withFeature: number } {
  const stride = typeof options === "number" ? options : options.stride ?? 1;
  const only = typeof options === "number" ? undefined : options.only;
  if (rawFrames.length !== sidecar.frames.length) {
    throw new Error(`OSNet 旁路文件帧数 ${sidecar.frames.length} 与检测 ${rawFrames.length} 不同`);
  }
  const byKey = new Map<string, number>();
  let withFeature = 0;
  rawFrames.forEach((frame, k) => {
    const side = sidecar.frames[k];
    if (Math.abs(side.t - frame.t) > 1e-6 || side.e.length !== frame.d.length) {
      throw new Error(`OSNet 旁路文件第 ${k} 帧与检测不对齐（t ${side.t} / ${frame.t}，行 ${side.e.length} / ${frame.d.length}）`);
    }
    if (k % stride !== 0) return;
    frame.d.forEach((row, r) => {
      const idx = side.e[r];
      if (idx >= 0) {
        byKey.set(keyOf(frame.t, row[0], row[1], row[2], row[3]), idx);
        withFeature += 1;
      }
    });
  });
  let attached = 0;
  const { dim, vectors } = sidecar;
  detection.frames.forEach((frame, frameIndex) => {
    frame.detections.forEach((det, detIndex) => {
      if (only && !only(frame.timestamp, detIndex, frameIndex)) return;
      const idx = byKey.get(keyOf(frame.timestamp, det.bbox.x1, det.bbox.y1, det.bbox.x2, det.bbox.y2));
      if (idx === undefined) return;
      det.embedding = vectors.slice(idx * dim, (idx + 1) * dim);
      attached += 1;
    });
  });
  return { attached, withFeature };
}
