import {
  normalizeFocusAnalysisResult,
  validateFocusVideo,
} from "../src/features/videoFocus/contract";

const valid = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 600,
  format: "mov",
  width: 3840,
  height: 2160,
  selectedAt: 1,
});
if (!valid.ok) throw new Error("600-second 4K input must be accepted");

const zeroDuration = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 0,
  format: "mov",
  selectedAt: 1,
});
if (zeroDuration.ok || zeroDuration.code !== "video_duration_invalid") {
  throw new Error("zero-duration input must be rejected");
}

const tooLong = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 600.001,
  format: "mov",
  selectedAt: 1,
});
if (tooLong.ok) {
  throw new Error("input above 600 seconds must be rejected");
}
if (tooLong.code !== "video_too_long") {
  throw new Error("input above 600 seconds must be rejected");
}

const invalidDimensions = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 10,
  format: "mov",
  width: 4097,
  height: 2160,
  selectedAt: 1,
});
if (invalidDimensions.ok) {
  throw new Error("input over 4K on either edge must be rejected");
}
if (invalidDimensions.code !== "video_dimensions_unsupported") {
  throw new Error("input over 4K on either edge must be rejected");
}

const widthOnly = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 10,
  format: "mov",
  width: 1920,
  selectedAt: 1,
});
if (!widthOnly.ok) {
  throw new Error("valid width-only metadata must be accepted");
}

const heightOnly = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 10,
  format: "mov",
  height: 1080,
  selectedAt: 1,
});
if (!heightOnly.ok) {
  throw new Error("valid height-only metadata must be accepted");
}

const maxWidthOnly = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 10,
  format: "mov",
  width: 4096,
  selectedAt: 1,
});
if (!maxWidthOnly.ok) {
  throw new Error("4096 width-only metadata must be accepted");
}

const maxHeightOnly = validateFocusVideo({
  uri: "file:///dance.mov",
  duration: 10,
  format: "mov",
  height: 4096,
  selectedAt: 1,
});
if (!maxHeightOnly.ok) {
  throw new Error("4096 height-only metadata must be accepted");
}

for (const edge of ["width", "height"] as const) {
  for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const invalidEdge = validateFocusVideo({
      uri: "file:///dance.mov",
      duration: 10,
      format: "mov",
      [edge]: value,
      selectedAt: 1,
    });
    if (invalidEdge.ok || invalidEdge.code !== "video_dimensions_unsupported") {
      throw new Error(`${edge} must reject invalid supplied values`);
    }
  }
}

const result = normalizeFocusAnalysisResult({
  jobId: "focus-1",
  analysisUri: "file:///focus-1.json",
  durationMs: 12000,
  sampleFps: 12,
  targetTrackId: "target-1",
  reviewIntervals: [
    {
      id: "review-2",
      startMs: 13000,
      endMs: 14000,
      reason: "identity_uncertain",
      resolved: false,
      mandatory: true,
    },
    {
      id: "review-1",
      startMs: 3000,
      endMs: 3400,
      reason: "target_lost",
      resolved: false,
      mandatory: true,
    },
  ],
});
if (result.reviewIntervals[0].reason !== "target_lost") {
  throw new Error("review reason must survive normalization");
}
if (result.sampleFps !== 10) {
  throw new Error("sample FPS must clamp to 10");
}
if (result.reviewIntervals[1].startMs !== 12000 || result.reviewIntervals[1].endMs !== 12000) {
  throw new Error("review intervals must clamp to video duration");
}
if (result.reviewIntervals[0].resolved) {
  throw new Error("normalization must not resolve an unresolved review");
}

const lowFpsResult = normalizeFocusAnalysisResult({
  ...result,
  sampleFps: 1,
});
if (lowFpsResult.sampleFps !== 5) {
  throw new Error("sample FPS must clamp to 5");
}

let missingIdentifierRejected = false;
try {
  normalizeFocusAnalysisResult({
    ...result,
    jobId: "",
  });
} catch {
  missingIdentifierRejected = true;
}
if (!missingIdentifierRejected) {
  throw new Error("missing job identifier must be rejected");
}

for (const missingField of ["analysisUri", "targetTrackId"] as const) {
  let rejected = false;
  try {
    normalizeFocusAnalysisResult({
      ...result,
      [missingField]: "",
    });
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error(`missing ${missingField} must be rejected`);
  }
}
