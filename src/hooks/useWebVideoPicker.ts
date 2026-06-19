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
          // Get duration via a temporary video element
          const dur = await getVideoDuration(url);
          resolve({
            status: "success",
            videoInfo: {
              uri: url,
              duration: dur,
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

function getVideoDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.onloadedmetadata = () => resolve(Math.round(video.duration || 120));
    video.onerror = () => resolve(120);
    video.src = url;
  });
}
