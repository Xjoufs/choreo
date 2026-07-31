import { useCallback, useEffect, useReducer, useRef } from "react";
import { AppState } from "react-native";
import type { VideoInfo } from "../../types/video";
import {
  analyzeVideo,
  applyTargetCorrection as applyNativeTargetCorrection,
  cancelJob,
  exportVideo as exportNativeVideo,
  onProgress,
  renderPreviewFrame,
} from "../../native/ChoreoVideoFocus";
import {
  canExportFocusJob,
  initialVideoFocusState,
  videoFocusReducer,
  type VideoFocusJobState,
} from "./jobState";
import {
  deleteFocusJob,
  loadFocusJobs,
  saveFocusJob,
  type VideoFocusStoredJob,
} from "./storage";
import type {
  FocusAspectRatio,
  FocusExportResult,
  FocusPoint,
  FocusPreviewResult,
  FocusTargetCorrection,
} from "./types";

export interface UseVideoFocusJobResult {
  state: VideoFocusJobState;
  selectVideo(video: Readonly<VideoInfo>): void;
  selectTarget(input: { timeMs: number; point: FocusPoint }): Promise<void>;
  applyCorrection(input: FocusTargetCorrection): Promise<void>;
  renderPreview(input: {
    timeMs: number;
    aspectRatio: FocusAspectRatio;
  }): Promise<FocusPreviewResult>;
  exportVideo(aspectRatio: FocusAspectRatio): Promise<FocusExportResult>;
  cancel(): Promise<void>;
  retry(): Promise<void>;
  reset(): Promise<void>;
}

export function useVideoFocusJob(): UseVideoFocusJobResult {
  const [state, dispatch] = useReducer(
    videoFocusReducer,
    initialVideoFocusState,
  );
  const stateRef = useRef(state);
  const operationGenerationRef = useRef(0);
  const nativeOperationJobIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    let active = true;
    void loadFocusJobs().then((jobs) => {
      if (active && jobs[0]) {
        dispatch({ type: "RESTORED", job: jobs[0] });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    try {
      return onProgress((event) => {
        if (event.jobId === stateRef.current.jobId) {
          dispatch({ type: "PROGRESS_UPDATED", progress: event });
        }
      });
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      const current = stateRef.current;
      if (
        nextState !== "active" &&
        current.status === "analyzing" &&
        current.jobId
      ) {
        operationGenerationRef.current += 1;
        const nativeJobId = nativeOperationJobIdRef.current;
        const stopNative = nativeJobId
          ? cancelJob(nativeJobId)
          : Promise.resolve();
        void stopNative.then(
          () => dispatch({
            type: "FAILED",
            error: "Analysis paused after its latest checkpoint.",
          }),
          (error: unknown) => dispatch({
            type: "FAILED",
            error: errorMessage(error),
          }),
        );
      }
    });
    return () => subscription.remove();
  }, []);

  const selectVideo = useCallback((video: Readonly<VideoInfo>) => {
    operationGenerationRef.current += 1;
    dispatch({ type: "VIDEO_SELECTED", video, jobId: createJobId() });
  }, []);

  const selectTarget = useCallback(async (input: {
    timeMs: number;
    point: FocusPoint;
  }) => {
    const current = stateRef.current;
    if (!current.video || !current.jobId) {
      throw new Error("Select a video before selecting the focus target.");
    }
    const operationGeneration = ++operationGenerationRef.current;
    dispatch({
      type: "TARGET_SELECTED",
      timestampMs: input.timeMs,
      point: input.point,
    });
    try {
      await saveFocusJob({
        version: 1,
        jobId: current.jobId,
        video: current.video,
        target: { timestampMs: input.timeMs, point: input.point },
        reviewIntervals: [],
        corrections: [],
        aspectRatio: "source",
        updatedAt: Date.now(),
      });
      if (operationGeneration !== operationGenerationRef.current) {
        return;
      }
      nativeOperationJobIdRef.current = current.jobId;
      const analysis = await analyzeVideo({
        jobId: current.jobId,
        uri: current.video.uri,
        durationMs: Math.round(current.video.duration * 1000),
        targetTimestampMs: input.timeMs,
        targetPoint: input.point,
        sampleFps: 5,
      });
      if (operationGeneration !== operationGenerationRef.current) {
        return;
      }
      dispatch({ type: "ANALYSIS_COMPLETED", analysis });
      await saveFocusJob({
        version: 1,
        jobId: current.jobId,
        video: current.video,
        target: { timestampMs: input.timeMs, point: input.point },
        analysisUri: analysis.analysisUri,
        reviewIntervals: analysis.reviewIntervals,
        corrections: [],
        aspectRatio: "source",
        updatedAt: Date.now(),
      });
    } catch (error) {
      if (operationGeneration !== operationGenerationRef.current) {
        return;
      }
      dispatch({ type: "FAILED", error: errorMessage(error) });
      throw error;
    } finally {
      if (nativeOperationJobIdRef.current === current.jobId) {
        nativeOperationJobIdRef.current = undefined;
      }
    }
  }, []);

  const applyCorrection = useCallback(async (
    input: FocusTargetCorrection,
  ) => {
    const current = requireResumableState(stateRef.current);
    try {
      const analysis = await applyNativeTargetCorrection(
        current.jobId,
        input,
      );
      dispatch({ type: "CORRECTION_COMPLETED", correction: input, analysis });
      await saveFocusJob(toStoredJob(current, {
        analysisUri: analysis.analysisUri,
        reviewIntervals: analysis.reviewIntervals,
        corrections: [...(current.corrections ?? []), input],
      }));
    } catch (error) {
      dispatch({ type: "FAILED", error: errorMessage(error) });
      throw error;
    }
  }, []);

  const renderPreview = useCallback(async (input: {
    timeMs: number;
    aspectRatio: FocusAspectRatio;
  }) => {
    const current = requireResumableState(stateRef.current);
    try {
      const result = await renderPreviewFrame({
        jobId: current.jobId,
        uri: current.video.uri,
        analysisUri: current.analysisUri,
        timeMs: input.timeMs,
        aspectRatio: input.aspectRatio,
      });
      dispatch({ type: "PREVIEW_COMPLETED", result });
      return result;
    } catch (error) {
      dispatch({ type: "FAILED", error: errorMessage(error) });
      throw error;
    }
  }, []);

  const runExport = useCallback(async (
    aspectRatio: FocusAspectRatio,
  ): Promise<FocusExportResult> => {
    const current = requireResumableState(stateRef.current);
    const operationGeneration = ++operationGenerationRef.current;
    dispatch({ type: "EXPORT_STARTED", aspectRatio });
    try {
      nativeOperationJobIdRef.current = current.jobId;
      const result = await exportNativeVideo({
        jobId: current.jobId,
        uri: current.video.uri,
        analysisUri: current.analysisUri,
        aspectRatio,
        maxLongEdge: 2560,
        anonymization: "mosaic",
        preserveAudio: true,
      }, current.reviewIntervals);
      if (operationGeneration !== operationGenerationRef.current) {
        throw new Error("Video focus export was cancelled.");
      }
      dispatch({ type: "EXPORT_COMPLETED", result });
      await saveFocusJob(toStoredJob(current, {
        aspectRatio,
        outputUri: result.uri,
      }));
      return result;
    } catch (error) {
      if (operationGeneration !== operationGenerationRef.current) {
        throw error;
      }
      dispatch({ type: "FAILED", error: errorMessage(error) });
      throw error;
    } finally {
      if (nativeOperationJobIdRef.current === current.jobId) {
        nativeOperationJobIdRef.current = undefined;
      }
    }
  }, []);

  const exportVideo = useCallback(async (aspectRatio: FocusAspectRatio) => {
    if (!canExportFocusJob(stateRef.current)) {
      throw new Error("Video focus export is not ready.");
    }
    return runExport(aspectRatio);
  }, [runExport]);

  const cancel = useCallback(async () => {
    operationGenerationRef.current += 1;
    const nativeJobId = nativeOperationJobIdRef.current;
    if (nativeJobId) {
      await cancelJob(nativeJobId);
    }
    dispatch({ type: "CANCELLED" });
  }, []);

  const retry = useCallback(async () => {
    const current = stateRef.current;
    if (current.status !== "failed") {
      throw new Error("Only a failed video focus job can be retried.");
    }
    const retryStatus = current.retryStatus;
    dispatch({ type: "RETRY" });
    if (retryStatus === "exporting") {
      await runExport(current.aspectRatio ?? "source");
      return;
    }
    if (retryStatus === "analyzing" && current.video && current.target) {
      await selectTarget({
        timeMs: current.target.timestampMs,
        point: current.target.point,
      });
    }
  }, [runExport, selectTarget]);

  const reset = useCallback(async () => {
    const current = stateRef.current;
    operationGenerationRef.current += 1;
    const nativeJobId = nativeOperationJobIdRef.current;
    if (nativeJobId) {
      try {
        await cancelJob(nativeJobId);
      } catch {
        // Artifact deletion below remains the authoritative cleanup step.
      }
    }
    if (current.jobId && current.video && current.target) {
      await deleteFocusJob({
        version: 1,
        jobId: current.jobId,
        video: current.video,
        target: current.target,
        ...(current.analysisUri ? { analysisUri: current.analysisUri } : {}),
        reviewIntervals: current.reviewIntervals,
        corrections: current.corrections ?? [],
        aspectRatio: current.aspectRatio ?? "source",
        ...(current.outputUri ? { outputUri: current.outputUri } : {}),
        updatedAt: Date.now(),
      });
    }
    dispatch({ type: "RESET" });
  }, []);

  return {
    state,
    selectVideo,
    selectTarget,
    applyCorrection,
    renderPreview,
    exportVideo,
    cancel,
    retry,
    reset,
  };
}

function createJobId(): string {
  return `focus_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function requireResumableState(state: VideoFocusJobState): {
  jobId: string;
  video: Readonly<VideoInfo>;
  target: { timestampMs: number; point: FocusPoint };
  analysisUri: string;
  reviewIntervals: VideoFocusJobState["reviewIntervals"];
  corrections?: FocusTargetCorrection[];
  aspectRatio?: FocusAspectRatio;
  outputUri?: string;
} {
  if (!state.jobId || !state.video || !state.target || !state.analysisUri) {
    throw new Error("Video focus job has no resumable analysis.");
  }
  return {
    jobId: state.jobId,
    video: state.video,
    target: state.target,
    analysisUri: state.analysisUri,
    reviewIntervals: state.reviewIntervals,
    corrections: state.corrections,
    aspectRatio: state.aspectRatio,
    outputUri: state.outputUri,
  };
}

function toStoredJob(
  state: ReturnType<typeof requireResumableState>,
  overrides: Partial<VideoFocusStoredJob> = {},
): VideoFocusStoredJob {
  return {
    version: 1,
    jobId: state.jobId,
    video: state.video,
    target: state.target,
    analysisUri: state.analysisUri,
    reviewIntervals: state.reviewIntervals,
    corrections: state.corrections ?? [],
    aspectRatio: state.aspectRatio ?? "source",
    ...(state.outputUri ? { outputUri: state.outputUri } : {}),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
