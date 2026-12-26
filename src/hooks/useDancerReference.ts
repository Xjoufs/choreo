import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { buildDancerReference, type DancerReference } from "../cv/dancerReference";
import { loadVideoDetectionModule, normalizeVideoFrameImage } from "../native/videoDetection";
import type { Formation } from "../types/formation";
import type { AutoFormationAnalysisRun } from "../types/nativePose";

export interface DancerReferenceImage extends DancerReference {
  /** 按编号排列：这个人那一刻的画面；还没取到或取不出来时为 null（这时界面只显示编号）。 */
  imageUris: Array<string | null>;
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
 * 复核时放在视频旁边的「几号是谁」对照：点名时刻的画面 + 每个编号的人框。at 是眼下看的队形：对调过的人，小图跟着它换
 *（见 buildDancerReference）。画面按需从原视频里取一帧（不存进项目）；视频不可用时只有编号、没有小图。
 */
export function useDancerReference(
  run: AutoFormationAnalysisRun | null | undefined,
  videoUri: string | null | undefined,
  at?: Pick<Formation, "videoTime" | "dancers"> | null,
): DancerReferenceImage | null {
  // 对调编号会换一份 frames 和 identity；按内容算一次即可。
  const reference = useMemo(() => buildDancerReference(run, at), [run?.frames, run?.identity, run?.expectedPeople, run?.sampleFps, at?.videoTime, at?.dancers]);
  const timesKey = (reference?.times ?? []).join(",");
  // 取过的画面按视频留着：翻到别的队形多要一帧时，别的人的小图不跟着重取、不闪。
  const [images, setImages] = useState<{ videoUri: string; uris: ReadonlyMap<number, string> } | null>(null);
  const playable = Boolean(videoUri && !videoUri.startsWith("mock://"));
  const uris = playable && images?.videoUri === videoUri ? images?.uris : undefined;

  useEffect(() => {
    if (!playable || !videoUri || !timesKey) return undefined;
    let active = true;
    const wanted = timesKey.split(",").map(Number).filter((time) => !uris?.has(time));
    const load = async (time: number): Promise<string | null> => {
      if (Platform.OS === "web") return grabWebFrame(videoUri, time);
      const module = loadVideoDetectionModule();
      if (!module?.extractVideoFrame) return null;
      try {
        return normalizeVideoFrameImage(await module.extractVideoFrame({ uri: videoUri, time, maxDimension: 1280 }), time).uri;
      } catch {
        return null;
      }
    };
    // 每个用到的时刻取一帧（每人各取最清楚的一刻，最多几帧）；取到一帧就先显示这一帧里的人。
    void (async () => {
      for (const time of wanted) {
        const uri = await load(time);
        if (!active) return;
        if (uri) setImages((current) => ({ videoUri, uris: new Map(current?.videoUri === videoUri ? current.uris : []).set(time, uri) }));
      }
    })();
    return () => { active = false; };
  }, [playable, videoUri, timesKey]);

  return useMemo(() => reference ? {
    ...reference,
    imageUris: reference.dancerTimes.map((time) => time !== null ? uris?.get(time) ?? null : null),
  } : null, [reference, uris]);
}
