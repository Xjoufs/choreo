/**
 * T-016 — 视频选择 Hook
 *
 * 封装 expo-image-picker 的视频选择流程。
 * 当运行环境不支持真实选择器时，自动回退为 mock 选择。
 */

import { useState, useCallback } from "react";

import type { VideoInfo } from "../types";
import { MOCK_VIDEO_INFO } from "../types";

export interface UseVideoPickerResult {
  /** 是否可使用真实视频选择器 */
  isRealPickerAvailable: boolean;
  /** 触发视频选择 */
  pickVideo: () => Promise<{
    cancelled: boolean;
    videoInfo: VideoInfo | null;
  }>;
  /** 是否正在请求权限 */
  isLoading: boolean;
}

/** 用于检测 expo-image-picker 是否可用的标记 */
let _pickerAvailable: boolean | null = null;

async function checkPickerAvailability(): Promise<boolean> {
  if (_pickerAvailable !== null) return _pickerAvailable;
  try {
    // Dynamic import — fails gracefully when package is not installed
    const ImagePicker = await import("expo-image-picker");
    _pickerAvailable =
      typeof ImagePicker.launchImageLibraryAsync === "function";
    return _pickerAvailable;
  } catch {
    _pickerAvailable = false;
    return false;
  }
}

export function useVideoPicker(): UseVideoPickerResult {
  const [isLoading, setIsLoading] = useState(false);
  const [pickerAvailable, setPickerAvailable] = useState<boolean | null>(null);

  // Eager check on mount (non-blocking)
  checkPickerAvailability().then(setPickerAvailable);

  const pickVideo = useCallback(async () => {
    setIsLoading(true);
    try {
      const available = await checkPickerAvailability();

      if (!available) {
        // Mock path: return mock video info immediately
        setIsLoading(false);
        return {
          cancelled: false,
          videoInfo: { ...MOCK_VIDEO_INFO, selectedAt: Date.now() },
        };
      }

      // Real path: use expo-image-picker
      const ImagePicker = await import("expo-image-picker");

      const permissionResult =
        await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permissionResult.granted) {
        setIsLoading(false);
        return {
          cancelled: true,
          videoInfo: null,
        };
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["videos"],
        allowsEditing: false,
      });

      setIsLoading(false);

      if (result.canceled) {
        return { cancelled: true, videoInfo: null };
      }

      const asset = result.assets?.[0];
      if (!asset || !asset.uri) {
        return { cancelled: true, videoInfo: null };
      }

      const videoInfo: VideoInfo = {
        uri: asset.uri,
        duration: asset.duration ? Math.round(asset.duration / 1000) : 120,
        format: (asset.uri.split(".").pop() ?? "mp4").toLowerCase(),
        fileSize: asset.fileSize,
        width: asset.width,
        height: asset.height,
        selectedAt: Date.now(),
      };

      return { cancelled: false, videoInfo };
    } catch {
      setIsLoading(false);
      return { cancelled: true, videoInfo: null };
    }
  }, []);

  return {
    isRealPickerAvailable: pickerAvailable ?? false,
    pickVideo,
    isLoading,
  };
}
