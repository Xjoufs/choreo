import {
  createDockerRecognitionFailureSummary,
  dockerPoseResponseToCandidates,
  formatDockerRecognitionError,
  type DockerPoseResponse,
} from "../src/cv/dockerRecognitionAdapter";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(message);
  }
}

const response: DockerPoseResponse = {
  engine: "docker-yolo-pose",
  model: "yolo11m-pose",
  latencyMs: 84,
  image: { width: 1000, height: 500 },
  persons: [
    {
      id: 1,
      score: 0.91,
      footPoint: { x: 120, y: 410 },
      headPoint: { x: 120, y: 160 },
      bbox: { x1: 80, y1: 150, x2: 160, y2: 420 },
    },
    {
      id: 2,
      score: 0.88,
      bbox: { x1: 260, y1: 130, x2: 340, y2: 430 },
    },
    {
      id: 3,
      score: 0.74,
      headPoint: { x: 520, y: 140 },
    },
    {
      id: 4,
      score: 0.83,
      footPoint: { x: 760, y: 405 },
      bbox: { x1: 720, y1: 120, x2: 805, y2: 418 },
    },
  ],
};

const mapped = dockerPoseResponseToCandidates(response, {
  expectedPeople: 4,
  imageWidth: 1000,
  imageHeight: 500,
  projectPoint: ({ x, y }) => ({
    stagePoint: { x: x / 10, y: y / 5 },
    calibrated: true,
    reason: "calibrated_homography",
  }),
});

assertEqual(mapped.summary.engine, "docker-yolo-pose", "summary engine");
assertEqual(mapped.summary.model, "yolo11m-pose", "summary model");
assertEqual(mapped.summary.serviceLatencyMs, 84, "summary latency");
assertEqual(mapped.summary.rawDetected, 4, "rawDetected");
assertEqual(mapped.summary.acceptedCount, 4, "acceptedCount");
assertEqual(mapped.candidates.length, 4, "candidate count");
assertEqual(mapped.candidates[0].source, "ankle_midpoint", "foot point source");
assertEqual(mapped.candidates[1].source, "bbox_bottom_center", "bbox fallback source");
assertEqual(
  mapped.candidates[2].source,
  "head_assisted_floor_estimate",
  "head fallback source",
);
assertTruthy(
  mapped.candidates[2].confidence < response.persons[2].score,
  "head fallback confidence should be discounted",
);

const onePerson = dockerPoseResponseToCandidates(
  { ...response, persons: response.persons.slice(0, 1) },
  {
    expectedPeople: 4,
    imageWidth: 1000,
    imageHeight: 500,
    projectPoint: ({ x, y }) => ({
      stagePoint: { x: x / 10, y: y / 5 },
      calibrated: true,
      reason: "calibrated_homography",
    }),
  },
);
assertEqual(onePerson.summary.rawDetected, 1, "one-person rawDetected");
assertEqual(onePerson.summary.acceptedCount, 1, "one-person acceptedCount");

const failure = createDockerRecognitionFailureSummary({
  expectedPeople: 4,
  error: "fetch failed",
});
assertEqual(failure.engine, "docker-yolo-pose", "failure engine");
assertEqual(failure.acceptedCount, 0, "failure acceptedCount");
assertEqual(failure.rawDetected, 0, "failure rawDetected");
assertEqual(failure.error, "fetch failed", "failure error");

assertEqual(
  formatDockerRecognitionError(new TypeError("Failed to fetch")),
  "本地 Docker 识别服务未响应（http://localhost:8787）。请确认 Docker Desktop 已启动，并运行：docker run --rm -p 8787:8787 choreo-recognition",
  "fetch failure should explain local service startup",
);
