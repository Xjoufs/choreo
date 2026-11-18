import CoreGraphics
import Foundation

/// Tracks the dancers the user selected on the first frame, aligned with the research chain
/// (`tools/research/fixed-camera/prepare_pilot.py`, BoxMOT ByteTrack):
/// detection at 10 Hz, high-score threshold 0.45, low-score floor 0.1, first association
/// IoU ≥ 0.2 (`match_thresh = 0.8`), second association on low-score boxes IoU ≥ 0.5,
/// track buffer 30 detection steps (3 s), motion prediction only — no appearance model.
///
/// Differences from ByteTrack, both forced by the product contract: only the selected targets
/// exist (no new identities are born), and a target missing longer than the buffer stays lost.
final class SelectedTargetTracker {
  static let detectionFps = 10.0
  static let highScoreThreshold = 0.45
  static let lowScoreThreshold = 0.1
  static let firstStageMinimumIoU = 0.2
  static let secondStageMinimumIoU = 0.5
  static let trackBufferSteps = 30
  static let reviewIdentityConfidence = 0.55
  static let reviewDetectionConfidence = 0.5
  /// When the selection point falls in several boxes, boxes below this score are ignored first.
  static let selectionMinimumDetectionConfidence = 0.35
  static let maximumPoolSize = 30

  private final class Target {
    let dancerId: Int
    var observation: DetectionObservation
    var box: CGRect
    var velocity = CGVector.zero
    var lastMatchTimestamp: Double
    var missingSteps = 0
    var removed = false
    var missedSinceOutput = false
    var lastIdentityConfidence = 1.0

    var trackId: String { "target-\(dancerId)" }

    init(dancerId: Int, observation: DetectionObservation, timestamp: Double) {
      self.dancerId = dancerId
      self.observation = observation
      self.box = observation.bbox
      self.lastMatchTimestamp = timestamp
    }

    /// Constant-velocity prediction of the center only (stand-in for ByteTrack's Kalman filter).
    /// Size is held: dancers' boxes grow and shrink with arm movement, and extrapolating that
    /// change collapses the predicted box.
    func predictedBox(at timestamp: Double) -> CGRect {
      let dt = max(0, timestamp - lastMatchTimestamp)
      let centerX = box.midX + velocity.dx * dt
      let centerY = box.midY + velocity.dy * dt
      return CGRect(x: centerX - box.width / 2, y: centerY - box.height / 2, width: box.width, height: box.height)
    }

    func applyMatch(_ detection: DetectionObservation, timestamp: Double) {
      let dt = timestamp - lastMatchTimestamp
      let measured = detection.bbox
      if dt > 0 && dt <= 1.0 {
        let blend = 0.5
        velocity = CGVector(
          dx: velocity.dx * (1 - blend) + (measured.midX - box.midX) / dt * blend,
          dy: velocity.dy * (1 - blend) + (measured.midY - box.midY) / dt * blend
        )
      } else {
        velocity = .zero
      }
      box = measured
      observation = detection
      lastMatchTimestamp = timestamp
    }
  }

  private struct StepRecord {
    var predictedBoxes: [CGRect] = []
    var acceptedDetection: [Int?] = []
    var reasons: [String] = []
    var candidateIoU: [[Double]] = []
  }

  private let targetPoints: [CGPoint]
  private var targets: [Target] = []
  private var pendingBreaks: [NativePoseIdentityBreak] = []
  private(set) var detectionStepCount = 0

  init(targetPoints: [CGPoint]) {
    self.targetPoints = targetPoints
  }

  /// A detection step that is not an output sample: associate and keep the breaks for the next output.
  func associate(detections: [DetectionObservation], timestamp: Double, imageSize: CGSize) throws -> [NativePoseIdentityBreak] {
    if targets.isEmpty {
      try seed(detections: detections, timestamp: timestamp, imageSize: imageSize)
      return []
    }
    let before = pendingBreaks.count
    _ = step(detections: detections, timestamp: timestamp)
    return Array(pendingBreaks[before...])
  }

  /// A detection step that is also an output sample.
  func update(detections: [DetectionObservation], timestamp: Double, imageSize: CGSize) throws -> NativePoseTrackingResult {
    if targets.isEmpty {
      try seed(detections: detections, timestamp: timestamp, imageSize: imageSize)
      // Identity on the seed frame is the user's own selection; only detection quality can make it reviewable.
      let persons = targets.map { target in
        NativePoseTrackedPerson(
          trackId: target.trackId, trackingState: .new, identityConfidence: 1.0,
          observation: target.observation,
          needsReview: target.observation.confidence < Self.reviewDetectionConfidence,
          targetDancerId: target.dancerId
        )
      }
      return NativePoseTrackingResult(
        persons: persons, identityBreaks: [], needsReview: persons.contains { $0.needsReview }
      )
    }

    let record = step(detections: detections, timestamp: timestamp)
    var persons: [NativePoseTrackedPerson] = []
    var diagnostics: [[String: Any]] = []
    for (index, target) in targets.enumerated() {
      let accepted = record.acceptedDetection[index]
      if let accepted, !target.removed {
        let state: NativePoseTrackingState = target.missedSinceOutput ? .reacquired : .tracked
        persons.append(NativePoseTrackedPerson(
          trackId: target.trackId, trackingState: state,
          identityConfidence: target.lastIdentityConfidence,
          observation: detections[accepted],
          needsReview: state == .reacquired || target.lastIdentityConfidence < Self.reviewIdentityConfidence,
          targetDancerId: target.dancerId
        ))
      } else {
        persons.append(NativePoseTrackedPerson(
          trackId: target.trackId, trackingState: .lost, identityConfidence: 0,
          observation: DetectionObservation(
            confidence: 0, keypoints: [], bbox: target.observation.bbox, footPoint: target.observation.footPoint
          ),
          needsReview: true, targetDancerId: target.dancerId
        ))
      }
      let predicted = record.predictedBoxes[index]
      diagnostics.append([
        "trackId": target.trackId,
        "targetDancerId": target.dancerId,
        "predictionConfidence": target.removed ? 0.0 : 1.0,
        "predictionBBox": [
          "x1": Double(predicted.minX), "y1": Double(predicted.minY),
          "x2": Double(predicted.maxX), "y2": Double(predicted.maxY),
        ],
        "acceptedDetectionIndex": accepted ?? -1,
        "reason": record.reasons[index],
        "candidates": detections.indices.map { detectionIndex -> [String: Any] in
          let iou = record.candidateIoU[index][detectionIndex]
          return ["detectionIndex": detectionIndex, "score": iou, "reason": iou > 0 ? "candidate" : "no-overlap"]
        },
      ])
      target.missedSinceOutput = false
    }
    let breaks = pendingBreaks
    pendingBreaks.removeAll()
    return NativePoseTrackingResult(
      persons: persons, identityBreaks: breaks,
      needsReview: !breaks.isEmpty || persons.contains { $0.needsReview },
      matchingDiagnostics: diagnostics
    )
  }

  private func seed(detections: [DetectionObservation], timestamp: Double, imageSize: CGSize) throws {
    detectionStepCount += 1
    var selected = Set<Int>()
    var seeded: [Target] = []
    for (index, point) in targetPoints.enumerated() {
      let pixelPoint = CGPoint(x: point.x * imageSize.width, y: point.y * imageSize.height)
      let containing = detections.indices.filter { detections[$0].bbox.contains(pixelPoint) }
      let confident = containing.filter { detections[$0].confidence >= Self.selectionMinimumDetectionConfidence }
      let candidates = containing.count > 1 ? confident : containing
      guard candidates.count == 1, let detectionIndex = candidates.first,
            selected.insert(detectionIndex).inserted else {
        throw SelectedTargetError.unresolvedTarget(index + 1)
      }
      seeded.append(Target(dancerId: index + 1, observation: detections[detectionIndex], timestamp: timestamp))
    }
    targets = seeded
  }

  /// One ByteTrack-style association step over the current detections.
  private func step(detections: [DetectionObservation], timestamp: Double) -> StepRecord {
    detectionStepCount += 1
    var record = StepRecord()
    record.predictedBoxes = targets.map { $0.predictedBox(at: timestamp) }
    record.acceptedDetection = Array(repeating: nil, count: targets.count)
    record.reasons = targets.map { $0.removed ? "target-already-lost" : "no-confident-match" }
    record.candidateIoU = targets.indices.map { index in
      detections.map { Self.intersectionOverUnion(record.predictedBoxes[index], $0.bbox) }
    }

    let active = targets.indices.filter { !targets[$0].removed }
    // Bitmask assignment: keep each pool well under 64 columns (strongest first).
    let byScore = detections.indices.sorted { detections[$0].confidence > detections[$1].confidence }
    let high = Array(byScore.filter { detections[$0].confidence >= Self.highScoreThreshold }.prefix(Self.maximumPoolSize))
    let low = Array(byScore.filter {
      detections[$0].confidence >= Self.lowScoreThreshold && detections[$0].confidence < Self.highScoreThreshold
    }.prefix(Self.maximumPoolSize))

    var matchedTargets = Set<Int>()
    var usedDetections = Set<Int>()
    for (pool, minimumIoU, reason) in [
      (high, Self.firstStageMinimumIoU, "matched"),
      (low, Self.secondStageMinimumIoU, "matched-low-score"),
    ] {
      let rows = active.filter { !matchedTargets.contains($0) }
      let columns = pool.filter { !usedDetections.contains($0) }
      let scores: [[Double?]] = rows.map { row in
        columns.map { column in
          let iou = record.candidateIoU[row][column]
          return iou >= minimumIoU ? iou : nil
        }
      }
      for (rowIndex, columnIndex) in Self.optimalAssignment(scores) {
        let targetIndex = rows[rowIndex]
        let detectionIndex = columns[columnIndex]
        matchedTargets.insert(targetIndex)
        usedDetections.insert(detectionIndex)
        record.acceptedDetection[targetIndex] = detectionIndex
        record.reasons[targetIndex] = reason
      }
    }

    for index in active {
      let target = targets[index]
      if let detectionIndex = record.acceptedDetection[index] {
        let iou = record.candidateIoU[index][detectionIndex]
        // Identity confidence: how clearly this pair beats the nearest competing pairing.
        let rowCompetitor = detections.indices.filter { $0 != detectionIndex && detections[$0].confidence >= Self.lowScoreThreshold }
          .map { record.candidateIoU[index][$0] }.max() ?? 0
        let columnCompetitor = active.filter { $0 != index }
          .map { record.candidateIoU[$0][detectionIndex] }.max() ?? 0
        let competitor = max(rowCompetitor, columnCompetitor)
        target.lastIdentityConfidence = iou > 0 ? min(1, max(0, 1 - competitor / iou)) : 0
        if target.missingSteps > 0 {
          pendingBreaks.append(NativePoseIdentityBreak(trackId: target.trackId, timestamp: timestamp, reason: "reacquired"))
        }
        target.missingSteps = 0
        target.applyMatch(detections[detectionIndex], timestamp: timestamp)
      } else {
        target.missingSteps += 1
        target.missedSinceOutput = true
        if target.missingSteps == 1 {
          pendingBreaks.append(NativePoseIdentityBreak(
            trackId: target.trackId, timestamp: timestamp, reason: "no-confident-match"
          ))
        }
        if target.missingSteps > Self.trackBufferSteps {
          target.removed = true
          record.reasons[index] = "target-already-lost"
          pendingBreaks.append(NativePoseIdentityBreak(trackId: target.trackId, timestamp: timestamp, reason: "lost"))
        }
      }
    }
    return record
  }

  /// Maximum-total-IoU one-to-one assignment (exact; target and candidate counts are small).
  static func optimalAssignment(_ scores: [[Double?]]) -> [(Int, Int)] {
    guard let columnCount = scores.first?.count, columnCount > 0, !scores.isEmpty else { return [] }
    var best: [Int: (score: Double, pairs: [(Int, Int)])] = [0: (0, [])]
    for row in scores.indices {
      var next = best
      for (mask, entry) in best {
        for column in 0..<columnCount {
          guard mask & (1 << column) == 0, let score = scores[row][column] else { continue }
          let nextMask = mask | (1 << column)
          let candidate = (score: entry.score + score, pairs: entry.pairs + [(row, column)])
          if let current = next[nextMask], current.score >= candidate.score { continue }
          next[nextMask] = candidate
        }
      }
      best = next
    }
    return best.values.max { $0.score < $1.score }?.pairs ?? []
  }

  static func intersectionOverUnion(_ a: CGRect, _ b: CGRect) -> Double {
    let intersection = a.intersection(b)
    guard !intersection.isNull else { return 0 }
    let intersectionArea = intersection.width * intersection.height
    let unionArea = a.width * a.height + b.width * b.height - intersectionArea
    return unionArea > 0 ? Double(intersectionArea / unionArea) : 0
  }
}

enum SelectedTargetError: LocalizedError {
  case unresolvedTarget(Int)

  var errorDescription: String? {
    switch self {
    case .unresolvedTarget(let dancerId):
      return "第 \(dancerId) 个选人点没有落在唯一一个检测框里。请在首帧把点选在这名舞者身体中间、不和别人重叠的位置后重试。"
    }
  }
}
