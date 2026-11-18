export type FormationMarkerStatus =
  | "new"
  | "queued"
  | "running"
  | "draft"
  | "done"
  | "error";

export interface MarkerAIRunSummary {
  engine:
    | "docker-pose"
    | "mediapipe-web"
    | "ios-native-pose"
    | "ios-vision-2d"
    | "ios-mediapipe"
    | "ios-coreml";
  model?: string;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected: number;
  calibrated: boolean;
  depthUncertain?: boolean;
  depthReasons?: string[];
  needsReview?: boolean;
  identityBreaks?: number;
  error?: string;
}

export interface FormationMarker {
  markerId: string;
  time: number;
  label: string;
  status: FormationMarkerStatus;
  expectedPeople: number;
  linkedFormationId?: string;
  lastRun?: MarkerAIRunSummary;
}
