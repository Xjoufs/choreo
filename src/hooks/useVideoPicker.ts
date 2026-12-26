/**
 * T-021 — 视频选择 Hook（强化版）
 *
 * 封装 expo-image-picker 的视频选择流程。
 * 不再自动回退 mock — mock 由调用方通过独立 Demo 入口触发。
 * 返回显式错误状态：success / cancel / permission_denied / unsupported / load_failed。
 *
 * Web 平台无 expo-image-picker 时直接返回 unsupported。
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";

import type { VideoInfo } from "../types";
import { preparePickedVideo } from "../services/projectVideoStorage";

export type PickVideoErrorKind =
  | "permission-denied"
  | "copy-failed"
  | "unsupported"
  | "load-failed";

/** 视频选择结果 — 区分性联合类型 */
export type PickVideoResult =
  | { status: "success"; videoInfo: VideoInfo }
  | { status: "cancel"; videoInfo: null }
  | { status: "permission_denied"; kind: "permission-denied"; videoInfo: null }
  | { status: "unsupported"; kind: "unsupported"; videoInfo: null }
  | { status: "load_failed"; kind: "copy-failed" | "load-failed"; videoInfo: null };

export interface UseVideoPickerResult {
  /** 是否可使用真实视频选择器 */
  isRealPickerAvailable: boolean;
  /** 触发视频选择（只在真实 picker 可用时有效；不可用时返回 unsupported） */
  pickVideo: () => Promise<PickVideoResult>;
  /** 是否正在请求权限、选择或异步拷贝视频中 */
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
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    checkPickerAvailability().then((available) => {
      if (mountedRef.current) setPickerAvailable(available);
    });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pickVideo = useCallback(async (): Promise<PickVideoResult> => {
    setIsLoading(true);
    try {
      const available = await checkPickerAvailability();

      if (!available) {
        return { status: "unsupported", kind: "unsupported", videoInfo: null };
      }

      // iOS 关闭编辑时走 PHPicker，HighestQuality 只读取用户选中的视频，
      // 即使已拒绝整库访问，也能从系统选片器导入该文件。
      if (Platform.OS !== "ios") {
        const permissionResult =
          await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permissionResult.granted) {
          return { status: "permission_denied", kind: "permission-denied", videoInfo: null };
        }
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["videos"],
        allowsEditing: false,
        ...(Platform.OS === "ios"
          ? { videoExportPreset: ImagePicker.VideoExportPreset.HighestQuality }
          : { videoExportPreset: ImagePicker.VideoExportPreset.Passthrough }),
      });

      if (result.canceled) {
        return { status: "cancel", videoInfo: null };
      }

      const asset = result.assets?.[0];
      if (!asset) {
        return { status: "load_failed", kind: "load-failed", videoInfo: null };
      }

      try {
        const videoInfo = await preparePickedVideo(asset, Date.now());
        return { status: "success", videoInfo };
      } catch (copyErr) {
        console.error("useVideoPicker copy error:", copyErr);
        return { status: "load_failed", kind: "copy-failed", videoInfo: null };
      }
    } catch (err) {
      console.error("useVideoPicker error:", err);
      return { status: "load_failed", kind: "load-failed", videoInfo: null };
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  return {
    isRealPickerAvailable: pickerAvailable ?? false,
    pickVideo,
    isLoading,
  };
}
