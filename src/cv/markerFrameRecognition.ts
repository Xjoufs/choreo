import {
  dockerPoseResponseToCandidates,
  formatDockerRecognitionError,
  recognizeFrameWithDocker,
  type DockerPoseResponse,
} from "./dockerRecognitionAdapter";
import type { AICandidate, AICandidateRunSummary } from "./aiCandidateFiltering";
import type { StageCalibration } from "../types";
import { videoToStagePoint } from "../utils/stageCoords";

export interface MarkerFrameRecognitionFrame {
  imageBase64: string;
  width: number;
  height: number;
}

export interface RunMarkerFrameRecognitionOptions {
  videoUri: string;
  time: number;
  expectedPeople: number;
  calibration: StageCalibration | null;
  extractFrameFn?: (
    videoUri: string,
    time: number,
    seekTolerance?: number,
  ) => Promise<MarkerFrameRecognitionFrame>;
  recognizeFn?: (request: {
    imageBase64: string;
    expectedPeople: number;
    timestamp: number;
  }) => Promise<DockerPoseResponse>;
}

export type MarkerFrameRecognitionResult =
  | {
      status: "success";
      candidates: AICandidate[];
      summary: AICandidateRunSummary;
    }
  | {
      status: "error";
      error: string;
      summary: AICandidateRunSummary;
    };

export async function runDockerRecognitionForMarkerFrame(
  options: RunMarkerFrameRecognitionOptions,
): Promise<MarkerFrameRecognitionResult> {
  const extractFrameFn = options.extractFrameFn ?? await loadDefaultExtractFrame();
  const recognizeFn = options.recognizeFn ?? recognizeFrameWithDocker;

  try {
    const frame = await extractFrameFn(options.videoUri, options.time, 0);
    const response = await recognizeFn({
      imageBase64: frame.imageBase64,
      expectedPeople: options.expectedPeople,
      timestamp: options.time,
    });
    const isCalibrated = options.calibration?.calibrated === true;
    const result = dockerPoseResponseToCandidates(response, {
      expectedPeople: options.expectedPeople,
      imageWidth: frame.width,
      imageHeight: frame.height,
      projectPoint: ({ x, y }) => ({
        stagePoint: videoToStagePoint(
          x,
          y,
          frame.width,
          frame.height,
          options.calibration,
        ),
        calibrated: isCalibrated,
        reason: isCalibrated
          ? "calibrated_homography"
          : "uncalibrated_linear",
      }),
    });

    return {
      status: "success",
      candidates: result.candidates,
      summary: result.summary,
    };
  } catch (err) {
    const error = formatDockerRecognitionError(err);
    return {
      status: "error",
      error,
      summary: {
        engine: "docker-yolo-pose",
        model: "unavailable",
        rawDetected: 0,
        acceptedCount: 0,
        expectedPeople: options.expectedPeople,
        calibrated: options.calibration?.calibrated === true,
        degradedCount: 0,
        fallbackUsed: false,
        error,
        rejected: [],
      },
    };
  }
}

async function loadDefaultExtractFrame(): Promise<
  NonNullable<RunMarkerFrameRecognitionOptions["extractFrameFn"]>
> {
  const module = await import("./frameExtraction");
  return module.extractFrame;
}
