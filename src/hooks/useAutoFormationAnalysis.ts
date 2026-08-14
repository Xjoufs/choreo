import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform } from "react-native";

import {
  getConfiguredNativePoseEngine,
  runNativeAutoFormationAnalysis,
} from "../native/ChoreoPose";
import { useChoreography } from "../state/useChoreography";
import type { VideoInfo } from "../types";
import type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

export type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

export interface AutoFormationAnalysisController {
  status: AutoAnalysisStatus;
  error: string | null;
  engineLabel: string;
  run: (videoInfo: VideoInfo) => Promise<void>;
  apply: () => void;
  retry: () => Promise<void>;
  cancel: () => void;
}

export interface AutoAnalysisLifecycleReset {
  status: "idle";
  error: null;
  runToken: number;
}

export function resetAutoAnalysisLifecycle(
  runToken: number,
): AutoAnalysisLifecycleReset {
  return { status: "idle", error: null, runToken: runToken + 1 };
}

export function shouldSyncStoredAnalysis(
  localStatus: AutoAnalysisStatus,
  previousAnalysis: unknown,
  nextAnalysis: unknown,
): boolean {
  return localStatus === "idle" && previousAnalysis !== nextAnalysis;
}

export function deriveEffectiveAutoAnalysisStatus(
  localStatus: AutoAnalysisStatus,
  hasStoredAnalysis: boolean,
): AutoAnalysisStatus {
  return localStatus === "idle" && hasStoredAnalysis
    ? "success"
    : localStatus;
}

async function requestExpectedPeople(): Promise<number | null> {
  if (Platform.OS === "ios") {
    const prompt = (Alert as typeof Alert & {
      prompt?: (
        title: string,
        message?: string,
        callbackOrButtons?: unknown,
        type?: string,
        defaultValue?: string,
        keyboardType?: string,
      ) => void;
    }).prompt;

    if (prompt) {
      return new Promise((resolve) => {
        prompt(
          "舞者人数",
          "请输入视频中需要持续跟踪的舞者总数（1–8 人）。",
          [
            { text: "取消", style: "cancel", onPress: () => resolve(null) },
            {
              text: "开始分析",
              onPress: (value?: string) => {
                const parsed = parseInt(value ?? "", 10);
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 8) {
                  resolve(parsed);
                  return;
                }
                Alert.alert("人数无效", "请输入 1 到 8 之间的整数。");
                resolve(null);
              },
            },
          ],
          "plain-text",
          "4",
          "number-pad",
        );
      });
    }
  }

  return 4;
}

function configuredEngineLabel(): string {
  try {
    return getConfiguredNativePoseEngine() === "mediapipe"
      ? "MediaPipe Pose"
      : "Apple Vision 2D";
  } catch {
    return "未配置";
  }
}

export function useAutoFormationAnalysis(): AutoFormationAnalysisController {
  const { state: choreo, dispatch } = useChoreography();
  const [localStatus, setLocalStatus] = useState<AutoAnalysisStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const runTokenRef = useRef(0);
  const previousAnalysisRef = useRef(choreo.autoAnalysis);

  useEffect(() => {
    if (!shouldSyncStoredAnalysis(
      localStatus,
      previousAnalysisRef.current,
      choreo.autoAnalysis,
    )) return;
    previousAnalysisRef.current = choreo.autoAnalysis;
    setLocalStatus(choreo.autoAnalysis ? "success" : "idle");
    setError(null);
  }, [choreo.autoAnalysis, localStatus]);

  const run = useCallback(async (videoInfo: VideoInfo) => {
    const runToken = ++runTokenRef.current;
    const expectedPeople = await requestExpectedPeople();
    if (runToken !== runTokenRef.current || !expectedPeople) return;

    setLocalStatus("running");
    setError(null);

    try {
      const analysis = await runNativeAutoFormationAnalysis(
        {
          uri: videoInfo.uri,
          engine: getConfiguredNativePoseEngine(),
          expectedPeople,
          sampleFps: 1,
          maxFormations: 16,
          minStableSeconds: 1.5,
        },
        { calibration: choreo.calibration, videoDuration: videoInfo.duration },
      );
      if (runToken !== runTokenRef.current) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis });
      setLocalStatus("success");
      const reviewCount = analysis.formations.filter(
        (formation) => formation.needsReview,
      ).length;
      Alert.alert(
        "自动队形已生成",
        `识别到 ${analysis.formations.length} 个队形和 ${analysis.formationTransitions.length} 段过渡，其中 ${reviewCount} 个队形需要复核。原队形尚未替换，请先检查预览。`,
      );
    } catch (caught) {
      if (runToken !== runTokenRef.current) return;
      const message = caught instanceof Error ? caught.message : String(caught);
      setLocalStatus("failed");
      setError(message);
      Alert.alert("自动分析暂不可用", message);
    }
  }, [choreo.calibration, dispatch]);

  const apply = useCallback(() => {
    const analysis = choreo.autoAnalysis;
    if (!analysis || analysis.applicationStatus !== "preview") return;

    const replace = () => dispatch({
      type: "APPLY_AUTO_FORMATION_ANALYSIS",
      payload: analysis,
      replaceExisting: true,
    });

    if (choreo.choreography.formations.length === 0) {
      replace();
      return;
    }

    Alert.alert(
      "替换现有队形？",
      "应用分析结果会替换当前项目中的队形。",
      [
        { text: "保留现有队形", style: "cancel" },
        { text: "替换为分析结果", style: "destructive", onPress: replace },
      ],
    );
  }, [choreo.autoAnalysis, choreo.choreography.formations.length, dispatch]);

  const retry = useCallback(async () => {
    const videoInfo = choreo.videoInfo;
    if (!videoInfo) {
      const message = "请先选择或重新关联视频。";
      setLocalStatus("failed");
      setError(message);
      Alert.alert("无法重新分析", message);
      return;
    }
    await run(videoInfo);
  }, [choreo.videoInfo, run]);

  const cancel = useCallback(() => {
    const reset = resetAutoAnalysisLifecycle(runTokenRef.current);
    runTokenRef.current = reset.runToken;
    setLocalStatus(reset.status);
    setError(reset.error);
  }, []);

  const status = deriveEffectiveAutoAnalysisStatus(
    localStatus,
    choreo.autoAnalysis !== null,
  );
  const engineLabel = configuredEngineLabel();

  return { status, error, engineLabel, run, apply, retry, cancel };
}
