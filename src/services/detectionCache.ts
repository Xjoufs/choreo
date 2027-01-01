/**
 * 逐帧检测结果存到 App 缓存目录（设计稿 R-2）：复核时「此处补点名」要用原始检测（含颜色描述子）重跑认人，
 * 重开项目后内存里的那份已经没了，从这里读。按份数和总字节数限制容量；系统清掉缓存时读不到，调用方再提示重新扫描。
 * 存两个文件：JSON 放框、分数、脚点；颜色描述子按 Float32 依次拼成一个二进制文件。
 */
import type * as FileSystem from "expo-file-system";

declare const require: (name: string) => unknown;
/** 用到时才加载文件系统模块：认人的钩子在测试 / 网页里也要能加载，那里没有它。 */
const fs = () => require("expo-file-system") as typeof FileSystem;

import type { VideoDetectionResult } from "../types/videoDetection";
import { decodeDetection, encodeDetection, hash } from "./detectionCacheCodec";

export { detectionCacheKey } from "./detectionCacheCodec";

const PREFIX = "choreo-detect-";

const MAX_BYTES = 96 * 1024 * 1024;
const MAX_SCANS = 3;
// 由 pose-960.manifest.json 的三项内容校验值锁定。更换模型时由测试提醒同步更新。
const MODEL_CONTENT = [
  "746c2452885b31f3f88d989b3a9a13f2bff3264151f14301895245e33cff8bf4",
  "630d46699499c5870e1aac393f6133779677f73f39c2281004b0c4ecb44483f7",
  "423d81a8d95eb64f1ce0e4f07bf0729905c464a7f9d2f6c59d0177d837ad980e",
].join(":");

type Policy = {
  engine: VideoDetectionResult["engine"];
  model?: string;
  pad?: boolean;
  system?: string;
};

function modelRevision(meta: Omit<VideoDetectionResult, "frames">, policy: Policy): string | null {
  if (!meta || meta.source !== "native" || meta.platform !== "ios" || meta.detectionFps !== 10 ||
      !(meta.imageSize?.width > 0 && meta.imageSize?.height > 0) || meta.engine !== policy.engine ||
      (policy.model !== undefined && policy.model !== meta.model)) return null;
  if (meta.engine === "coreml" && (meta.model === "pose-960-coreml" ||
      (meta.model === "pose-960-coreml-cpu" && policy.pad && meta.checkedOnPad === true))) {
    return meta.model + ":" + MODEL_CONTENT;
  }
  // 系统 Vision 随 iOS 更新。无法确定系统版本时不要跨次复用。
  if (meta.engine === "vision-2d" && meta.model === "apple-vision-2d" && policy.system) {
    return meta.model + ":" + policy.system;
  }
  return null;
}

type Pair = { json?: FileSystem.File; bin?: FileSystem.File };

function pairSize({ json, bin }: Pair): number {
  if (!json || !bin) return Infinity;
  const a = json.size, b = bin.size;
  return Number.isSafeInteger(a) && a > 0 && Number.isSafeInteger(b) && b >= 0 ? a + b : Infinity;
}

function discard({ json, bin }: Pair) {
  if (json?.exists) json.delete();
  if (bin?.exists) bin.delete();
}

/** 只处理自有文件名。按最近写入保留完整的一对，给本次写入预留空间。 */
function makeRoom(directory: FileSystem.Directory, bytes: number) {
  const { File } = fs();
  const pairs = new Map<string, Pair>();
  for (const file of directory.list()) {
    if (!(file instanceof File)) continue;
    const match = /^choreo-detect-([a-z0-9]{1,7})\.(bin|json)$/.exec(file.name);
    if (!match || Number.parseInt(match[1], 36) > 0xffffffff || /^0./.test(match[1])) continue;
    const pair = pairs.get(match[1]) ?? {};
    if (match[2] === "json") pair.json = file;
    else pair.bin = file;
    pairs.set(match[1], pair);
  }
  const entries = Array.from(pairs.values(), pair => ({ pair, time: pair.json?.modificationTime ?? 0 }));
  let kept = 1;
  for (const { pair } of entries.sort((a, b) => b.time - a.time)) {
    const size = pairSize(pair);
    if (kept >= MAX_SCANS || bytes + size > MAX_BYTES) discard(pair);
    else { kept++; bytes += size; }
  }
}

// 所有视频共用同一个缓存目录。后台保存、重开和补点名都按调用顺序完成一整对文件，
// 避免读到上次扫描的颜色和这次的框。缓存失败不阻断本次分析或后续读写。
let cacheQueue: Promise<void> = Promise.resolve();
function queueCacheAccess<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  const result = cacheQueue.then(operation).catch(() => fallback);
  cacheQueue = result.then(() => undefined);
  return result;
}

export function saveDetectionCache(key: string, detection: VideoDetectionResult, policy: Policy): Promise<void> {
  return queueCacheAccess(async () => {
    const revision = modelRevision(detection, policy);
    if (!key) return;
    const { Directory, File, Paths } = fs();
    const name = PREFIX + hash(key);
    const jsonFile = new File(Paths.cache, name + ".json");
    const histFile = new File(Paths.cache, name + ".bin");
    const pair = { json: jsonFile, bin: histFile };
    discard(pair);
    if (!revision || !detection.frames.some(frame => frame.detections.length > 0)) return;
    const { json, hist } = encodeDetection(key, detection, revision);
    // 本机媒体路径、模型版本和数字都是 ASCII，不再为了计数复制整份帧文本。
    const bytes = hist.byteLength + (/[^\x00-\x7f]/.test(json) ? new TextEncoder().encode(json).byteLength : json.length);
    if (bytes > MAX_BYTES) return;
    makeRoom(new Directory(Paths.cache), bytes);
    // 颜色写完再发布 JSON。即使系统在最后一次写入后报错也不留下可读的一对。
    try {
      histFile.create();
      await histFile.write(new Uint8Array(hist.buffer, hist.byteOffset, hist.byteLength));
      jsonFile.create();
      await jsonFile.write(json);
    } catch {
      discard(pair);
    }
  }, undefined);
}

export function loadDetectionCache(key: string, policy: Policy): Promise<VideoDetectionResult | null> {
  return queueCacheAccess(async () => {
    const { File, Paths } = fs();
    const name = PREFIX + hash(key);
    const jsonFile = new File(Paths.cache, name + ".json");
    const histFile = new File(Paths.cache, name + ".bin");
    if (!key || !jsonFile.exists || !histFile.exists || pairSize({ json: jsonFile, bin: histFile }) > MAX_BYTES) return null;
    const bytes = await histFile.bytes();
    if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return null;
    // 解码时会逐人复制颜色，只在原字节视图不对齐时才需要整段复制。
    const aligned = bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0 ? bytes : new Uint8Array(bytes);
    const hist = new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / Float32Array.BYTES_PER_ELEMENT);
    const result = decodeDetection(key, await jsonFile.text(), hist,
      (meta, revision) => !!revision && revision === modelRevision(meta, policy));
    return result?.frames.some(frame => frame.detections.length > 0) ? result : null;
  }, null);
}
