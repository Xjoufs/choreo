import CoreGraphics

enum NativePoseEngine: String {
  case vision2D = "vision-2d"
  case mediaPipe = "mediapipe"
}

enum NativePoseTrackingState: String {
  case new
  case tracked
  case reacquired
  case lost
}

struct NativePoseKeypoint {
  let name: String
  let x: Double
  let y: Double
  let score: Double

  var dictionary: [String: Any] {
    ["name": name, "x": x, "y": y, "score": score]
  }
}

struct DetectionObservation {
  let confidence: Double
  let keypoints: [NativePoseKeypoint]
  let bbox: CGRect
  let footPoint: CGPoint

  var dictionary: [String: Any] {
    [
      "confidence": confidence,
      "keypoints": keypoints.map(\.dictionary),
      "bbox": [
        "x1": Double(bbox.minX), "y1": Double(bbox.minY),
        "x2": Double(bbox.maxX), "y2": Double(bbox.maxY)
      ],
      "footPoint": ["x": Double(footPoint.x), "y": Double(footPoint.y)]
    ]
  }
}

struct NativePoseTrackedPerson {
  let trackId: String
  let trackingState: NativePoseTrackingState
  let identityConfidence: Double
  let observation: DetectionObservation
  let needsReview: Bool
  var targetDancerId: Int? = nil

  var dictionary: [String: Any] {
    var result: [String: Any] = [
      "trackId": trackId,
      "trackingState": trackingState.rawValue,
      "identityConfidence": identityConfidence,
      "confidence": observation.confidence,
      "bbox": [
        "x1": Double(observation.bbox.minX),
        "y1": Double(observation.bbox.minY),
        "x2": Double(observation.bbox.maxX),
        "y2": Double(observation.bbox.maxY)
      ],
      "footPoint": [
        "x": Double(observation.footPoint.x),
        "y": Double(observation.footPoint.y)
      ],
      "keypoints": observation.keypoints.map(\.dictionary),
      "needsReview": needsReview
    ]
    if let targetDancerId {
      result["targetDancerId"] = targetDancerId
    }
    return result
  }
}

struct NativePoseIdentityBreak {
  let trackId: String
  let timestamp: Double
  let reason: String

  var dictionary: [String: Any] {
    ["trackId": trackId, "timestamp": timestamp, "reason": reason]
  }
}

struct NativePoseTrackingResult {
  let persons: [NativePoseTrackedPerson]
  let identityBreaks: [NativePoseIdentityBreak]
  let needsReview: Bool
  var matchingDiagnostics: [[String: Any]] = []
}

protocol NativePoseDetector {
  var modelName: String { get }
  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation]
}
