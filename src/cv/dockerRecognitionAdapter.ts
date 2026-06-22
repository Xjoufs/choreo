import {
  filterProjectedAICandidates,
  type AICandidate,
  type AICandidatePoint,
  type AICandidateRunSummary,
  type AICandidateSource,
  type StageProjection,
} from "./aiCandidateFiltering";

export const DEFAULT_DOCKER_RECOGNITION_URL =
  "http://localhost:8787/recognize/frame";

export interface DockerPosePoint {
  x: number;
  y: number;
}

export interface DockerPoseBBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DockerPoseKeypoint extends DockerPosePoint {
  name?: string;
  score?: number;
}

export interface DockerPosePerson {
  id?: number;
  score: number;
  bbox?: DockerPoseBBox;
  keypoints?: DockerPoseKeypoint[];
  footPoint?: DockerPosePoint;
  headPoint?: DockerPosePoint;
}

export interface DockerPoseResponse {
  engine: "docker-yolo-pose";
  model: string;
  latencyMs: number;
  image: {
    width: number;
    height: number;
  };
  persons: DockerPosePerson[];
}

export interface DockerRecognizeFrameRequest {
  imageBase64: string;
  expectedPeople: number;
  timestamp?: number;
}

export async function recognizeFrameWithDocker(
  request: DockerRecognizeFrameRequest,
  endpoint = DEFAULT_DOCKER_RECOGNITION_URL,
): Promise<DockerPoseResponse> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw new Error(`Docker recognition failed: HTTP ${response.status}`);
  }

  return (await response.json()) as DockerPoseResponse;
}

export function dockerPoseResponseToCandidates(
  response: DockerPoseResponse,
  options: {
    expectedPeople: number;
    imageWidth: number;
    imageHeight: number;
    projectPoint: (point: AICandidatePoint) => StageProjection;
  },
): { candidates: AICandidate[]; summary: AICandidateRunSummary } {
  const imageWidth = response.image.width || options.imageWidth;
  const imageHeight = response.image.height || options.imageHeight;

  const rawCandidates = response.persons
    .map((person, index): AICandidate | null => {
      const foot = selectFootPoint(person, imageHeight);
      if (!foot || !isFinitePoint(foot.point)) return null;

      const projection = options.projectPoint(foot.point);
      if (!isFinitePoint(projection.stagePoint)) return null;

      const confidence =
        foot.source === "head_assisted_floor_estimate"
          ? round3(person.score * 0.55)
          : person.score;

      return {
        id: person.id ?? index + 1,
        x: round3(projection.stagePoint.x / 100),
        y: round3(projection.stagePoint.y / 100),
        confidence,
        source: foot.source,
        rawImagePoint: {
          x: round3(foot.point.x / imageWidth),
          y: round3(foot.point.y / imageHeight),
        },
        stagePoint: projection.stagePoint,
        reason: projection.reason,
        calibrated: projection.calibrated,
      };
    })
    .filter((candidate): candidate is AICandidate => candidate !== null);

  return filterProjectedAICandidates(rawCandidates, {
    rawDetected: response.persons.length,
    expectedPeople: options.expectedPeople,
    calibrated: rawCandidates.some((candidate) => candidate.calibrated),
    engine: response.engine,
    model: response.model,
    serviceLatencyMs: response.latencyMs,
    fallbackUsed: rawCandidates.some(
      (candidate) => candidate.source === "head_assisted_floor_estimate",
    ),
  });
}

export function createDockerRecognitionFailureSummary(options: {
  expectedPeople: number;
  error: string;
}): AICandidateRunSummary {
  return {
    engine: "docker-yolo-pose",
    model: "unavailable",
    rawDetected: 0,
    acceptedCount: 0,
    expectedPeople: options.expectedPeople,
    calibrated: false,
    degradedCount: 0,
    fallbackUsed: false,
    error: options.error,
    rejected: [],
  };
}

export function formatDockerRecognitionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message === "Failed to fetch" ||
    message.includes("fetch failed") ||
    message.includes("NetworkError")
  ) {
    return "本地 Docker 识别服务未响应（http://localhost:8787）。请确认 Docker Desktop 已启动，并运行：docker run --rm -p 8787:8787 choreo-recognition";
  }
  return message;
}

function selectFootPoint(
  person: DockerPosePerson,
  imageHeight: number,
): { point: DockerPosePoint; source: AICandidateSource } | null {
  if (person.footPoint && isFinitePoint(person.footPoint)) {
    return { point: person.footPoint, source: "ankle_midpoint" };
  }

  const anklePoint = selectAnkleMidpoint(person.keypoints);
  if (anklePoint) {
    return { point: anklePoint, source: "ankle_midpoint" };
  }

  if (person.bbox && isFiniteBBox(person.bbox)) {
    return {
      point: {
        x: (person.bbox.x1 + person.bbox.x2) / 2,
        y: person.bbox.y2,
      },
      source: "bbox_bottom_center",
    };
  }

  if (person.headPoint && isFinitePoint(person.headPoint)) {
    return {
      point: {
        x: person.headPoint.x,
        y: Math.min(imageHeight, person.headPoint.y + imageHeight * 0.34),
      },
      source: "head_assisted_floor_estimate",
    };
  }

  return null;
}

function selectAnkleMidpoint(
  keypoints: DockerPoseKeypoint[] | undefined,
): DockerPosePoint | null {
  if (!keypoints) return null;
  const left = keypoints.find((kp) => kp.name === "left_ankle");
  const right = keypoints.find((kp) => kp.name === "right_ankle");
  if (!left || !right || !isFinitePoint(left) || !isFinitePoint(right)) {
    return null;
  }
  return {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
  };
}

function isFinitePoint(point: DockerPosePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isFiniteBBox(bbox: DockerPoseBBox): boolean {
  return (
    Number.isFinite(bbox.x1) &&
    Number.isFinite(bbox.y1) &&
    Number.isFinite(bbox.x2) &&
    Number.isFinite(bbox.y2)
  );
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
