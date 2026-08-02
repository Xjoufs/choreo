/**
 * T-021 — 视频选择 Hook（强化版）
 *
 * 封装 expo-image-picker 的视频选择流程。
 * 不再自动回退 mock — mock 由调用方通过独立 Demo 入口触发。
 * 返回显式错误状态：success / cancel / permission_denied / unsupported / load_failed。
 *
 * T-047B: 新增 useWebVideoPicker 导出供 Web 平台使用。
 */

import { useState, useCallback, useEffect } from "react";
import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";

import type { VideoInfo } from "../types";

/** 视频选择结果 — 区分性联合类型 */
export type PickVideoResult =
  | { status: "success"; videoInfo: VideoInfo }
  | { status: "cancel"; videoInfo: null }
  | { status: "permission_denied"; videoInfo: null }
  | { status: "unsupported"; videoInfo: null }
  | { status: "load_failed"; videoInfo: null };

export interface UseVideoPickerResult {
  /** 是否可使用真实视频选择器 */
  isRealPickerAvailable: boolean;
  /** 触发视频选择（只在真实 picker 可用时有效；不可用时返回 unsupported） */
  pickVideo: () => Promise<PickVideoResult>;
  /** 是否正在请求权限或选择中 */
  isLoading: boolean;
}

/** 用于检测 expo-image-picker 是否可用的标记 */
let _pickerAvailable: boolean | null = null;

async function checkPickerAvailability(): Promise<boolean> {
  if (_pickerAvailable !== null) return _pickerAvailable;
  if (Platform.OS === "web") {
    _pickerAvailable = false;
    return false;
  }
  try {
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

  useEffect(() => {
    let mounted = true;
    checkPickerAvailability().then((available) => {
      if (mounted) setPickerAvailable(available);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const pickVideo = useCallback(async (): Promise<PickVideoResult> => {
    setIsLoading(true);
    try {
      const available = await checkPickerAvailability();

      if (!available) {
        setIsLoading(false);
        return { status: "unsupported", videoInfo: null };
      }

      const permissionResult =
        await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permissionResult.granted) {
        setIsLoading(false);
        return { status: "permission_denied", videoInfo: null };
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["videos"],
        allowsEditing: false,
      });

      setIsLoading(false);

      if (result.canceled) {
        return { status: "cancel", videoInfo: null };
      }

      const asset = result.assets?.[0];
      if (!asset || !asset.uri) {
        return { status: "load_failed", videoInfo: null };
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

      return { status: "success", videoInfo };
    } catch (err) {
      setIsLoading(false);
      console.error("useVideoPicker error:", err);
      return { status: "load_failed", videoInfo: null };
    }
  }, []);

  return {
    isRealPickerAvailable: pickerAvailable ?? false,
    pickVideo,
    isLoading,
  };
}

// T-047B: Re-export web video picker for platforms without expo-image-picker
// Usage: import { useWebVideoPicker } from "./useVideoPicker";
export { useWebVideoPicker } from "./useWebVideoPicker";
