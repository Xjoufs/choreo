/**
 * T-047B: Web video picker hook
 *
 * Provides a fallback video picker for web platform using
 * native HTML <input type="file">, since expo-image-picker
 * is not available on web.
 */

import { useCallback, useState } from "react";
import type { VideoInfo } from "../types";

export function useWebVideoPicker() {
  const [isLoading, setIsLoading] = useState(false);

  const pickVideo = useCallback((): Promise<{
    status: "success" | "cancel" | "load_failed";
    videoInfo: VideoInfo | null;
  }> => {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "video/mp4,video/webm,video/quicktime,video/x-msvideo";

      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) {
          resolve({ status: "cancel", videoInfo: null });
          return;
        }
        setIsLoading(true);
        try {
          const url = URL.createObjectURL(file);
          const metadata = await getVideoMetadata(url);
          resolve({
            status: "success",
            videoInfo: {
              uri: url,
              duration: metadata.duration,
              width: metadata.width,
              height: metadata.height,
              format: file.name.split(".").pop() ?? "mp4",
              fileSize: file.size,
              selectedAt: Date.now(),
            },
          });
        } catch {
          resolve({ status: "load_failed", videoInfo: null });
        } finally {
          setIsLoading(false);
        }
      };

      input.oncancel = () => resolve({ status: "cancel", videoInfo: null });
      input.click();
    });
  }, []);

  return { pickVideo, isLoading, isRealPickerAvailable: true };
}

function getVideoMetadata(url: string): Promise<{
  duration: number;
  width?: number;
  height?: number;
}> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.onloadedmetadata = () => resolve({
      duration: Math.round(video.duration || 120),
      width: video.videoWidth || undefined,
      height: video.videoHeight || undefined,
    });
    video.onerror = () => resolve({ duration: 120 });
    video.src = url;
  });
}
