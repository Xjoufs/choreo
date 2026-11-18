import CoreGraphics

enum NativePoseEngine: String {
  case vision2D = "vision-2d"
  case mediaPipe = "mediapipe"
  case coreml = "coreml"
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

  var bboxDictionary: [String: Any] {
    [
      "x1": Double(bbox.minX), "y1": Double(bbox.minY),
      "x2": Double(bbox.maxX), "y2": Double(bbox.maxY)
    ]
  }

  var footPointDictionary: [String: Any] {
    ["x": Double(footPoint.x), "y": Double(footPoint.y)]
  }

  /// Keypoints are only bridged on request: the JS pipeline uses footPoint/bbox and
  /// the full keypoint arrays dominate the bridged and persisted payload size.
  func dictionary(includeKeypoints: Bool) -> [String: Any] {
    var result: [String: Any] = [
      "confidence": confidence,
      "bbox": bboxDictionary,
      "footPoint": footPointDictionary
    ]
    if includeKeypoints {
      result["keypoints"] = keypoints.map(\.dictionary)
    }
    return result
  }
}

struct NativePoseTrackedPerson {
  let trackId: String
  let trackingState: NativePoseTrackingState
  let identityConfidence: Double
  let observation: DetectionObservation
  let needsReview: Bool
  var targetDancerId: Int? = nil

  func dictionary(includeKeypoints: Bool) -> [String: Any] {
    var result: [String: Any] = [
      "trackId": trackId,
      "trackingState": trackingState.rawValue,
      "identityConfidence": identityConfidence,
      "confidence": observation.confidence,
      "bbox": observation.bboxDictionary,
      "footPoint": observation.footPointDictionary,
      "needsReview": needsReview
    ]
    if includeKeypoints {
      result["keypoints"] = observation.keypoints.map(\.dictionary)
    }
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
  /// 送进跟踪器与导出前的候选置信度下限；解码阈值另由各检测器自定。
  var trackingMinimumConfidence: Double { get }
  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation]
}

extension NativePoseDetector {
  var trackingMinimumConfidence: Double { 0 }
}
