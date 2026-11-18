import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { buildDancerReference, type DancerReference } from "../cv/dancerReference";
import { loadVideoDetectionModule, normalizeVideoFrameImage } from "../native/videoDetection";
import type { AutoFormationAnalysisRun } from "../types/nativePose";

export interface DancerReferenceImage extends DancerReference {
  /** 对照帧的画面；还没取到或取不出来时为 null（这时界面只显示编号）。 */
  imageUri: string | null;
}

/** 网页上没有原生取帧：用一个看不见的 video 元素跳到那一刻，画到画布上。 */
function grabWebFrame(uri: string, time: number): Promise<string | null> {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) return Promise.resolve(null);
  return new Promise((resolve) => {
    const video = doc.createElement("video");
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 8000);
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    video.addEventListener("loadedmetadata", () => { video.currentTime = time; }, { once: true });
    video.addEventListener("seeked", () => {
      try {
        const canvas = doc.createElement("canvas");
        const scale = Math.min(1, 1280 / Math.max(1, video.videoWidth));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL("image/jpeg", 0.8));
      } catch {
        finish(null);
      }
    }, { once: true });
    video.addEventListener("error", () => finish(null), { once: true });
    video.src = uri;
  });
}

/**
 * 复核时放在视频旁边的「几号是谁」对照：点名时刻的画面 + 每个编号的人框。
 * 画面按需从原视频里取一帧（不存进项目）；视频不可用时只有编号、没有小图。
 */
export function useDancerReference(
  run: AutoFormationAnalysisRun | null | undefined,
  videoUri: string | null | undefined,
): DancerReferenceImage | null {
  // 对调编号会换一份 frames，但点名时刻的那一帧只有在对调发生在它之前才会变；按内容算一次即可。
  const reference = useMemo(() => buildDancerReference(run), [run?.frames, run?.identity?.anchorTimes, run?.expectedPeople, run?.sampleFps]);
  const time = reference?.time;
  const [image, setImage] = useState<{ key: string; uri: string } | null>(null);
  const playable = Boolean(videoUri && !videoUri.startsWith("mock://"));
  const key = playable && time !== undefined ? `${videoUri}@${time}` : null;

  useEffect(() => {
    if (!key || !videoUri || time === undefined) return undefined;
    let active = true;
    const load = async (): Promise<string | null> => {
      if (Platform.OS === "web") return grabWebFrame(videoUri, time);
      const module = loadVideoDetectionModule();
      if (!module?.extractVideoFrame) return null;
      try {
        return normalizeVideoFrameImage(await module.extractVideoFrame({ uri: videoUri, time, maxDimension: 1280 }), time).uri;
      } catch {
        return null;
      }
    };
    void load().then((uri) => { if (active && uri) setImage({ key, uri }); });
    return () => { active = false; };
  }, [key, videoUri, time]);

  return useMemo(() => reference ? { ...reference, imageUri: image && image.key === key ? image.uri : null } : null,
    [reference, image, key]);
}
