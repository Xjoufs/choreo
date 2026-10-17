import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

import {
  getConfiguredNativePoseEngine,
  runNativeAutoFormationAnalysis,
} from "../native/ChoreoPose";
import { useChoreography } from "../state/useChoreography";
import type { VideoInfo } from "../types";
import type { NativePosePoint } from "../types/nativePose";
import type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

export type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

export interface AutoFormationAnalysisController {
  targetSelection: { expectedPeople: number; points: NativePosePoint[] } | null;
  selectTarget: (point: NativePosePoint) => void;
  undoTarget: () => void;
  confirmTargets: () => void;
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

async function requestExpectedPeople(isCurrent: () => boolean): Promise<number | null> {
  if (!isCurrent()) return null;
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
                if (!isCurrent()) { resolve(null); return; }
                const input = (value ?? "").trim();
                if (/^[1-8]$/.test(input)) {
                  resolve(Number(input));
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
  const [targetSelection, setTargetSelection] = useState<AutoFormationAnalysisController["targetSelection"]>(null);
  const selectionRef = useRef<{
    expectedPeople: number; points: NativePosePoint[];
    resolve: (points: NativePosePoint[] | null) => void; isCurrent: () => boolean;
  } | null>(null);
  const runTokenRef = useRef(0);
  const currentRequestRef = useRef<string | null>(null);
  const latestState = useRef(choreo);
  const focused = useRef(true);
  if (latestState.current.sourceRevision !== choreo.sourceRevision) {
    runTokenRef.current += 1;
    currentRequestRef.current = null;
  }
  latestState.current = choreo;
  const previousAnalysisRef = useRef(choreo.autoAnalysis);

  const cancel = useCallback(() => {
    selectionRef.current?.resolve(null);
    selectionRef.current = null;
    setTargetSelection(null);
    const reset = resetAutoAnalysisLifecycle(runTokenRef.current);
    runTokenRef.current = reset.runToken;
    if (currentRequestRef.current) {
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: currentRequestRef.current });
      currentRequestRef.current = null;
    }
    setLocalStatus(reset.status);
    setError(reset.error);
  }, [dispatch]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      cancel();
    };
  }, [cancel]));

  useEffect(() => {
    setLocalStatus("idle");
    setError(null);
    return cancel;
  }, [choreo.sourceRevision, cancel]);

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
    selectionRef.current?.resolve(null);
    selectionRef.current = null;
    setTargetSelection(null);
    const runToken = ++runTokenRef.current;
    const startingState = latestState.current;
    const ticket = { sourceRevision: startingState.sourceRevision, requestId: `${Date.now()}-${runToken}` };
    currentRequestRef.current = ticket.requestId;
    dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: ticket });
    const isCurrent = () => focused.current && runToken === runTokenRef.current &&
      latestState.current.sourceRevision === ticket.sourceRevision &&
      // BEGIN may not have rendered yet; later renders must retain this request's ownership.
      (latestState.current === startingState || latestState.current.activeAnalysisRequestId === ticket.requestId);
    const expectedPeople = await requestExpectedPeople(isCurrent);
    if (!isCurrent()) return;
    if (!expectedPeople) { cancel(); return; }

    setError(null);
    const targetPoints = await new Promise<NativePosePoint[] | null>((resolve) => {
      selectionRef.current = { expectedPeople, points: [], resolve, isCurrent };
      setTargetSelection({ expectedPeople, points: [] });
    });
    if (!isCurrent() || !targetPoints) return;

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
          targetPoints,
        },
        { calibration: choreo.calibration, videoDuration: videoInfo.duration },
      );
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      currentRequestRef.current = null;
      setLocalStatus("success");
      const reviewCount = analysis.formations.filter(
        (formation) => formation.needsReview,
      ).length;
      const coverage = analysis.targetCoverage;
      const coverageText = coverage ? `可靠跟踪 ${coverage.usableFrameCount}/${coverage.totalFrameCount} 个抽样帧。` +
        (coverage.firstRejectedTime !== undefined ? `从 ${coverage.firstRejectedTime.toFixed(1)} 秒起存在未跟住的片段，这些片段未生成队形；跟丢的人不会自动接回，需重新分析。` : "") : "";
      Alert.alert(
        analysis.formations.length ? "分析完成，请核对覆盖范围" : "跟踪证据不足，未生成队形",
        `${coverageText}生成 ${analysis.formations.length} 个队形和 ${analysis.formationTransitions.length} 段过渡，其中 ${reviewCount} 个队形需要复核。原队形尚未替换。` +
        (choreo.calibration?.calibrated ? "" : "尚未校准舞台，位置仅为视频画面投影，不是准确的俯视队形。") +
        "原始分析已保留，可导出项目排查。",
      );
    } catch (caught) {
      if (!isCurrent()) return;
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      const message = caught instanceof Error ? caught.message : String(caught);
      setLocalStatus("failed");
      setError(message);
      Alert.alert("自动分析暂不可用", message);
    }
  }, [choreo.calibration, dispatch, cancel]);

  const apply = useCallback(() => {
    const analysis = choreo.analysisPreview;
    if (!analysis || analysis.applicationStatus !== "preview") return;
    if (analysis.formations.length === 0) {
      Alert.alert("无法应用分析", "没有可用队形，现有队形已保留。请重新分析。");
      return;
    }

    const isCurrent = () => latestState.current.sourceRevision === choreo.sourceRevision &&
      latestState.current.analysisPreview === analysis;
    const replace = () => { if (!isCurrent()) return; dispatch({
      type: "APPLY_AUTO_FORMATION_ANALYSIS",
      payload: analysis,
      replaceExisting: true,
      sourceRevision: choreo.sourceRevision,
      expectedPreview: analysis,
    }); };

    if (choreo.choreography.formations.length === 0) {
      replace();
      return;
    }

    Alert.alert(
      "替换现有队形？",
      "应用分析结果会替换当前项目中的队形。",
      [
        { text: "保留现有队形", style: "cancel", onPress: () => {
          if (isCurrent()) dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
        } },
        { text: "替换为分析结果", style: "destructive", onPress: replace },
      ],
    );
  }, [choreo.analysisPreview, choreo.sourceRevision, choreo.choreography.formations.length, dispatch]);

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

  const status = deriveEffectiveAutoAnalysisStatus(
    localStatus,
    choreo.autoAnalysis !== null || choreo.analysisPreview != null,
  );
  // Reads native module config; the answer cannot change while the app runs.
  const engineLabel = useMemo(configuredEngineLabel, []);

  const selectTarget = useCallback((point: NativePosePoint) => {
    const selection = selectionRef.current;
    if (!selection?.isCurrent() || selection.points.length >= selection.expectedPeople ||
      ![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ||
      selection.points.some((selected) => selected.x === point.x && selected.y === point.y)) return;
    selection.points = [...selection.points, { ...point }];
    setTargetSelection({ expectedPeople: selection.expectedPeople, points: selection.points });
  }, []);
  const undoTarget = useCallback(() => {
    const selection = selectionRef.current;
    if (!selection?.isCurrent()) return;
    selection.points = selection.points.slice(0, -1);
    setTargetSelection({ expectedPeople: selection.expectedPeople, points: selection.points });
  }, []);
  const confirmTargets = useCallback(() => {
    const selection = selectionRef.current;
    if (!selection?.isCurrent() || selection.points.length !== selection.expectedPeople) return;
    selectionRef.current = null;
    setTargetSelection(null);
    selection.resolve(selection.points);
  }, []);

  return { status, error, engineLabel, run, apply, retry, cancel,
    targetSelection, selectTarget, undoTarget, confirmTargets };
}
