/**
 * 逐帧检测结果存到 App 缓存目录（设计稿 R-2）：复核时「此处补点名」要用原始检测（含颜色描述子）重跑认人，
 * 重开项目后内存里的那份已经没了，从这里读。只留最近一段视频的一份；系统清掉缓存时读不到，调用方再提示重新扫描。
 * 存两个文件：JSON 放框、分数、脚点；颜色描述子按 Float32 依次拼成一个二进制文件。
 */
import type * as FileSystem from "expo-file-system";

declare const require: (name: string) => unknown;
/** 用到时才加载文件系统模块：认人的钩子在测试 / 网页里也要能加载，那里没有它。 */
const fs = () => require("expo-file-system") as typeof FileSystem;

import type { VideoDetectionResult } from "../native/videoDetection";
import { decodeDetection, encodeDetection, hash } from "./detectionCacheCodec";

export { detectionCacheKey } from "./detectionCacheCodec";

const PREFIX = "choreo-detect-";

export async function saveDetectionCache(key: string, detection: VideoDetectionResult): Promise<void> {
  try {
    const { Directory, File, Paths } = fs();
    const name = PREFIX + hash(key);
    const directory = new Directory(Paths.cache);
    for (const entry of directory.list()) {
      if (entry instanceof File && entry.name.startsWith(PREFIX) && !entry.name.startsWith(name)) entry.delete();
    }
    const { json, hist } = encodeDetection(key, detection);
    const jsonFile = new File(Paths.cache, `${name}.json`);
    const histFile = new File(Paths.cache, `${name}.bin`);
    if (jsonFile.exists) jsonFile.delete();
    if (histFile.exists) histFile.delete();
    jsonFile.create();
    histFile.create();
    // SDK 58 起 write 是异步的，要等它写完，失败才接得住（审查 41-2）。
    await jsonFile.write(json);
    await histFile.write(new Uint8Array(hist.buffer, hist.byteOffset, hist.byteLength));
  } catch {
    // 缓存写不进去不影响这次分析；之后补点名时会提示重新扫描。
  }
}

export async function loadDetectionCache(key: string): Promise<VideoDetectionResult | null> {
  try {
    const { File, Paths } = fs();
    const name = PREFIX + hash(key);
    const jsonFile = new File(Paths.cache, `${name}.json`);
    const histFile = new File(Paths.cache, `${name}.bin`);
    if (!jsonFile.exists || !histFile.exists) return null;
    const bytes = await histFile.bytes();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return decodeDetection(key, await jsonFile.text(), new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4)));
  } catch {
    return null;
  }
}
