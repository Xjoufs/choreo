import Foundation

struct FocusPoint: Codable, Equatable {
  let x: Double
  let y: Double
}

struct FocusBBox: Codable, Equatable {
  let x1: Double
  let y1: Double
  let x2: Double
  let y2: Double

  func contains(_ point: FocusPoint) -> Bool {
    point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2
  }

  func intersectionOverUnion(with other: FocusBBox) -> Double {
    let intersectionWidth = max(0.0, min(x2, other.x2) - max(x1, other.x1))
    let intersectionHeight = max(0.0, min(y2, other.y2) - max(y1, other.y1))
    let intersection = intersectionWidth * intersectionHeight
    let ownArea = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    let otherArea = max(0.0, other.x2 - other.x1) * max(0.0, other.y2 - other.y1)
    let union = ownArea + otherArea - intersection
    return union > 0.0 ? intersection / union : 0.0
  }
}

enum FocusTrackingState: String, Codable {
  case new
  case tracked
  case reacquired
  case lost
}

enum FocusReviewReason: String, Codable {
  case targetLost = "target_lost"
  case identityUncertain = "identity_uncertain"
  case targetFaceUncertain = "target_face_uncertain"
  case faceTrackGap = "face_track_gap"
}

struct FocusBodyObservation: Codable {
  let bbox: FocusBBox
  let confidence: Double
}

struct FocusFaceObservation: Codable {
  let bbox: FocusBBox
  let confidence: Double
}

struct FocusTargetSample: Codable {
  let timeMs: Int
  let bbox: FocusBBox
  let confidence: Double
  let state: FocusTrackingState
}

struct FocusFaceMaskSample: Codable {
  let trackId: String
  let timeMs: Int
  let bbox: FocusBBox
  let confidence: Double
  let targetAssociation: Bool
}

struct FocusReviewInterval: Codable {
  let id: String
  let startMs: Int
  let endMs: Int
  let reason: FocusReviewReason
  var resolved: Bool
  let mandatory: Bool

  var dictionary: [String: Any] {
    [
      "id": id,
      "startMs": startMs,
      "endMs": endMs,
      "reason": reason.rawValue,
      "resolved": resolved,
      "mandatory": mandatory
    ]
  }
}

struct FocusCheckpointMetadata: Codable {
  let sourceUri: String
  let durationMs: Int
  let targetTimestampMs: Int
  let targetPoint: FocusPoint
  let sampleFps: Double

  init(request: FocusAnalysisRequest) {
    sourceUri = request.uri
    durationMs = request.durationMs
    targetTimestampMs = request.targetTimestampMs
    targetPoint = request.targetPoint
    sampleFps = request.sampleFps
  }

  func matches(_ request: FocusAnalysisRequest) -> Bool {
    sourceUri == request.uri &&
      durationMs == request.durationMs &&
      targetTimestampMs == request.targetTimestampMs &&
      targetPoint == request.targetPoint &&
      sampleFps == request.sampleFps
  }
}

struct FocusManifest: Codable {
  let version: Int
  let jobId: String
  let sourceUri: String
  let durationMs: Int
  let sampleFps: Double
  let sourceWidth: Int
  let sourceHeight: Int
  let targetTrackId: String
  let checkpointMetadata: FocusCheckpointMetadata
  var processedTimesMs: [Int]
  var targetSamples: [FocusTargetSample]
  var faceSamples: [FocusFaceMaskSample]
  var reviewIntervals: [FocusReviewInterval]
}

struct FocusAnalysisRequest {
  let jobId: String
  let uri: String
  let durationMs: Int
  let targetTimestampMs: Int
  let targetPoint: FocusPoint
  let sampleFps: Double

  init(dictionary: [String: Any]) throws {
    guard
      let jobId = dictionary["jobId"] as? String,
      Self.isValidJobId(jobId),
      let uri = dictionary["uri"] as? String,
      !uri.isEmpty,
      let durationValue = Self.number(dictionary["durationMs"]),
      let timestampValue = Self.number(dictionary["targetTimestampMs"]),
      let targetPointValue = dictionary["targetPoint"] as? [String: Any],
      let targetX = Self.number(targetPointValue["x"]),
      let targetY = Self.number(targetPointValue["y"]),
      let requestedSampleFpsValue = Self.number(dictionary["sampleFps"])
    else {
      throw FocusAnalyzerError.invalidRequest
    }

    guard
      durationValue.isFinite,
      durationValue > 0.0,
      durationValue <= 600_000.0,
      timestampValue.isFinite,
      timestampValue >= 0.0,
      timestampValue <= 600_000.0
    else {
      throw FocusAnalyzerError.invalidRequest
    }

    let durationMs = Int(durationValue.rounded())
    let targetTimestampMs = Int(timestampValue.rounded())
    let targetPoint = FocusPoint(x: targetX, y: targetY)
    let requestedSampleFps = requestedSampleFpsValue.isFinite ? requestedSampleFpsValue : 5.0
    let sampleFps = min(max(requestedSampleFps, 5.0), 10.0)

    guard durationMs > 0, targetTimestampMs >= 0 else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard (0.0...1.0).contains(targetPoint.x), (0.0...1.0).contains(targetPoint.y) else {
      throw FocusAnalyzerError.invalidRequest
    }

    self.jobId = jobId
    self.uri = uri
    self.durationMs = durationMs
    self.targetTimestampMs = targetTimestampMs
    self.targetPoint = targetPoint
    self.sampleFps = sampleFps
  }

  private init(
    jobId: String,
    uri: String,
    durationMs: Int,
    targetTimestampMs: Int,
    targetPoint: FocusPoint,
    sampleFps: Double
  ) {
    self.jobId = jobId
    self.uri = uri
    self.durationMs = durationMs
    self.targetTimestampMs = targetTimestampMs
    self.targetPoint = targetPoint
    self.sampleFps = sampleFps
  }

  func withActualDurationMs(_ actualDurationMs: Int) -> FocusAnalysisRequest {
    FocusAnalysisRequest(
      jobId: jobId,
      uri: uri,
      durationMs: actualDurationMs,
      targetTimestampMs: targetTimestampMs,
      targetPoint: targetPoint,
      sampleFps: sampleFps
    )
  }

  static func isValidJobId(_ jobId: String) -> Bool {
    guard !jobId.isEmpty else { return false }
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    return jobId.unicodeScalars.allSatisfy { allowed.contains($0) }
  }

  private static func number(_ value: Any?) -> Double? {
    (value as? NSNumber)?.doubleValue
  }
}

struct FocusAnalysisResult {
  let jobId: String
  let analysisUri: String
  let durationMs: Int
  let sampleFps: Double
  let targetTrackId: String
  let reviewIntervals: [FocusReviewInterval]

  var dictionary: [String: Any] {
    [
      "jobId": jobId,
      "analysisUri": analysisUri,
      "durationMs": durationMs,
      "sampleFps": sampleFps,
      "targetTrackId": targetTrackId,
      "reviewIntervals": reviewIntervals.map(\.dictionary)
    ]
  }
}

struct FocusProgressEvent {
  let jobId: String
  let processedFrames: Int
  let totalFrames: Int
  let durationMs: Int

  var dictionary: [String: Any] {
    let processedMs = totalFrames > 0
      ? Int((Double(processedFrames) / Double(totalFrames) * Double(durationMs)).rounded())
      : 0
    return [
      "jobId": jobId,
      "phase": "analysis",
      "processedMs": min(processedMs, durationMs),
      "durationMs": durationMs,
      "processedFrames": processedFrames,
      "totalFrames": totalFrames
    ]
  }
}

enum FocusAnalyzerError: Error, LocalizedError {
  case invalidRequest
  case videoTooLong
  case invalidMediaDuration
  case nonLocalSource
  case targetFrameUndecodable
  case targetNotFound
  case frameUndecodable
  case cancelled
  case jobAlreadyRunning

  var errorDescription: String? {
    switch self {
    case .invalidRequest: return "invalid_request"
    case .videoTooLong: return "video_too_long"
    case .invalidMediaDuration: return "video_duration_invalid"
    case .nonLocalSource: return "non_local_source"
    case .targetFrameUndecodable: return "target_frame_undecodable"
    case .targetNotFound: return "target_not_found"
    case .frameUndecodable: return "frame_undecodable"
    case .cancelled: return "cancelled"
    case .jobAlreadyRunning: return "job_already_running"
    }
  }
}
