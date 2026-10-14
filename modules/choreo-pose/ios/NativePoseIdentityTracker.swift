import CoreGraphics
import Vision

final class NativePoseIdentityTracker {
  private final class ActiveTrack {
    let trackId: String
    let targetDancerId: Int?
    var observation: DetectionObservation
    var continuityBBox: CGRect
    var request: VNTrackObjectRequest
    var missingFrames = 0

    init(trackId: String, observation: DetectionObservation, imageSize: CGSize, targetDancerId: Int? = nil) {
      self.trackId = trackId
      self.targetDancerId = targetDancerId
      self.observation = observation
      self.continuityBBox = observation.bbox
      self.request = VNTrackObjectRequest(
        detectedObjectObservation: VNDetectedObjectObservation(
          boundingBox: NativePoseIdentityTracker.toVisionRect(observation.bbox, imageSize: imageSize)
        )
      )
      self.request.trackingLevel = .accurate
    }
  }

  private let sequenceHandler = VNSequenceRequestHandler()
  private var tracks: [ActiveTrack] = []
  private var nextTrackNumber = 1
  private var hasIdentityHistory = false
  private let maximumMissingFrames = 2
  private let ambiguityMargin = 0.08
  private let targetPoints: [CGPoint]?
  private(set) var visionRequestFrameCount = 0

  init(targetPoints: [CGPoint]? = nil) {
    self.targetPoints = targetPoints
  }

  private struct MatchPair {
    let trackIndex: Int
    let detectionIndex: Int
    let score: Double
  }

  private struct MatchAssignment {
    let score: Double
    let pairs: [MatchPair]
  }

  func update(
    cgImage: CGImage,
    detections: [DetectionObservation],
    timestamp: Double,
    expectedPeople: Int
  ) throws -> NativePoseTrackingResult {
    let imageSize = CGSize(width: cgImage.width, height: cgImage.height)
    if let targetPoints {
      return try updateSelectedTargets(
        cgImage: cgImage, detections: detections, timestamp: timestamp,
        imageSize: imageSize, targetPoints: targetPoints
      )
    }
    let predictions = trackedPredictions(cgImage: cgImage, imageSize: imageSize)
    let pairs = candidatePairs(predictions: predictions, detections: detections, imageSize: imageSize)
    var usedTracks = Set<Int>()
    var usedDetections = Set<Int>()
    var persons: [NativePoseTrackedPerson] = []
    var identityBreaks: [NativePoseIdentityBreak] = []

    for pair in pairs {
      guard !usedTracks.contains(pair.trackIndex),
            !usedDetections.contains(pair.detectionIndex) else { continue }
      usedTracks.insert(pair.trackIndex)
      usedDetections.insert(pair.detectionIndex)
      let track = tracks[pair.trackIndex]
      let detection = detections[pair.detectionIndex]
      let reacquired = track.missingFrames > 0
      track.missingFrames = 0
      track.observation = detection
      track.request.inputObservation = VNDetectedObjectObservation(
        boundingBox: Self.toVisionRect(detection.bbox, imageSize: imageSize)
      )
      track.request.isLastFrame = false
      let identityConfidence = min(1.0, max(0.0, pair.score * detection.confidence))
      let state: NativePoseTrackingState = reacquired ? .reacquired : .tracked
      let needsReview = reacquired || identityConfidence < 0.55
      persons.append(
        NativePoseTrackedPerson(
          trackId: track.trackId,
          trackingState: state,
          identityConfidence: identityConfidence,
          observation: detection,
          needsReview: needsReview
        )
      )
      if reacquired {
        identityBreaks.append(
          NativePoseIdentityBreak(trackId: track.trackId, timestamp: timestamp, reason: "reacquired")
        )
      } else if identityConfidence < 0.55 {
        identityBreaks.append(
          NativePoseIdentityBreak(trackId: track.trackId, timestamp: timestamp, reason: "low-confidence")
        )
      }
    }

    for index in tracks.indices where !usedTracks.contains(index) {
      let track = tracks[index]
      track.missingFrames += 1
      if track.missingFrames == 1 {
        identityBreaks.append(
          NativePoseIdentityBreak(trackId: track.trackId, timestamp: timestamp, reason: "lost")
        )
      }
      if track.missingFrames <= maximumMissingFrames {
        persons.append(
          NativePoseTrackedPerson(
            trackId: track.trackId,
            trackingState: .lost,
            identityConfidence: 0,
            observation: DetectionObservation(
              confidence: 0,
              keypoints: track.observation.keypoints,
              bbox: predictions[index].bbox,
              footPoint: CGPoint(x: predictions[index].bbox.midX, y: predictions[index].bbox.maxY)
            ),
            needsReview: true
          )
        )
      } else {
        track.request.isLastFrame = true
      }
    }

    for index in detections.indices where !usedDetections.contains(index) {
      let observation = detections[index]
      let requiresIdentityReview = hasIdentityHistory
      let track = ActiveTrack(
        trackId: "track-\(nextTrackNumber)",
        observation: observation,
        imageSize: imageSize
      )
      nextTrackNumber += 1
      tracks.append(track)
      persons.append(
        NativePoseTrackedPerson(
          trackId: track.trackId,
          trackingState: .new,
          identityConfidence: min(1.0, max(0.0, observation.confidence)),
          observation: observation,
          needsReview: requiresIdentityReview
        )
      )
      if requiresIdentityReview {
        identityBreaks.append(
          NativePoseIdentityBreak(trackId: track.trackId, timestamp: timestamp, reason: "identity-switch")
        )
      }
    }

    tracks.removeAll { $0.missingFrames > maximumMissingFrames }
    if !persons.isEmpty {
      hasIdentityHistory = true
    }
    persons.sort { $0.trackId.localizedStandardCompare($1.trackId) == .orderedAscending }
    let needsReview =
      !identityBreaks.isEmpty ||
      persons.filter { $0.trackingState != .lost }.count != expectedPeople ||
      persons.contains { $0.needsReview }
    return NativePoseTrackingResult(
      persons: persons,
      identityBreaks: identityBreaks,
      needsReview: needsReview
    )
  }

  private func trackedPredictions(
    cgImage: CGImage,
    imageSize: CGSize
  ) -> [(bbox: CGRect, confidence: Double)] {
    guard !tracks.isEmpty else { return [] }
    let activeRequests = tracks.filter { !$0.request.isLastFrame }.map { $0.request as VNRequest }
    do {
      if !activeRequests.isEmpty {
        visionRequestFrameCount += 1
        try sequenceHandler.perform(activeRequests, on: cgImage)
      }
    } catch {
      return tracks.map { ($0.observation.bbox, 0) }
    }
    return tracks.map { track in
      guard !track.request.isLastFrame else { return (track.observation.bbox, 0) }
      guard let result = track.request.results?.first as? VNDetectedObjectObservation else {
        return (track.observation.bbox, 0)
      }
      if targetPoints != nil { track.request.inputObservation = result }
      return (
        Self.fromVisionRect(result.boundingBox, imageSize: imageSize),
        Double(result.confidence)
      )
    }
  }

  // Intermediate frames advance only the selected visual tracks, not formation output.
  func advance(cgImage: CGImage, timestamp: Double) -> [NativePoseIdentityBreak] {
    guard targetPoints != nil, !tracks.isEmpty else { return [] }
    let imageSize = CGSize(width: cgImage.width, height: cgImage.height)
    let predictions = trackedPredictions(cgImage: cgImage, imageSize: imageSize)
    var losses: [NativePoseIdentityBreak] = []
    for index in tracks.indices where tracks[index].missingFrames == 0 {
      let track = tracks[index]
      let prediction = predictions[index]
      if prediction.confidence < 0.6 {
        track.missingFrames = 1
        track.request.isLastFrame = true
        losses.append(NativePoseIdentityBreak(
          trackId: track.trackId, timestamp: timestamp, reason: "low-confidence"
        ))
      } else {
        track.continuityBBox = prediction.bbox
      }
    }
    return losses
  }

  private func updateSelectedTargets(
    cgImage: CGImage,
    detections: [DetectionObservation],
    timestamp: Double,
    imageSize: CGSize,
    targetPoints: [CGPoint]
  ) throws -> NativePoseTrackingResult {
    if tracks.isEmpty {
      var selectedIndices = Set<Int>()
      var selectedTracks: [ActiveTrack] = []
      for (index, point) in targetPoints.enumerated() {
        let pixelPoint = CGPoint(x: point.x * imageSize.width, y: point.y * imageSize.height)
        let candidates = detections.indices.filter { detections[$0].bbox.contains(pixelPoint) }
        guard candidates.count == 1, let detectionIndex = candidates.first,
              selectedIndices.insert(detectionIndex).inserted else {
          throw NativePoseTargetSelectionError.unresolvedTarget(index + 1)
        }
        selectedTracks.append(ActiveTrack(
          trackId: "target-\(index + 1)", observation: detections[detectionIndex],
          imageSize: imageSize, targetDancerId: index + 1
        ))
      }
      tracks = selectedTracks
      // Register the selected appearance on the seed image, not on the next sample.
      visionRequestFrameCount += 1
      try sequenceHandler.perform(tracks.map { $0.request as VNRequest }, on: cgImage)
      let persons = tracks.map { track in
        NativePoseTrackedPerson(
          trackId: track.trackId, trackingState: .new,
          identityConfidence: track.observation.confidence,
          observation: track.observation, needsReview: track.observation.confidence < 0.55,
          targetDancerId: track.targetDancerId
        )
      }
      return NativePoseTrackingResult(
        persons: persons, identityBreaks: [], needsReview: persons.contains { $0.needsReview }
      )
    }

    let predictions = trackedPredictions(cgImage: cgImage, imageSize: imageSize)
    let diagonal = max(1.0, Double(hypot(imageSize.width, imageSize.height)))
    var scores = Array(repeating: Array<Double?>(repeating: nil, count: detections.count), count: tracks.count)
    var reasons = Array(repeating: Array(repeating: "candidate", count: detections.count), count: tracks.count)
    for trackIndex in tracks.indices {
      let track = tracks[trackIndex]
      let prediction = predictions[trackIndex]
      for detectionIndex in detections.indices {
        let detection = detections[detectionIndex]
        let overlap = intersectionOverUnion(prediction.bbox, detection.bbox)
        let continuity = intersectionOverUnion(track.continuityBBox, detection.bbox)
        let reason: String?
        if track.missingFrames > 0 {
          reason = "target-already-lost"
        } else if prediction.confidence < 0.6 {
          reason = "low-tracking-confidence"
        } else if detection.confidence < 0.35 {
          reason = "low-detection-confidence"
        } else if overlap < 0.25 || continuity < 0.05 {
          reason = "insufficient-overlap"
        } else {
          reason = nil
        }
        if let reason {
          reasons[trackIndex][detectionIndex] = reason
          continue
        }
        let distance = Double(hypot(
          prediction.bbox.midX - detection.bbox.midX,
          prediction.bbox.midY - detection.bbox.midY
        )) / diagonal
        scores[trackIndex][detectionIndex] = min(1, max(0,
          (overlap * 0.65 + (1 - distance) * 0.35) * prediction.confidence
        ))
      }
    }

    var persons: [NativePoseTrackedPerson] = []
    var identityBreaks: [NativePoseIdentityBreak] = []
    var diagnostics: [[String: Any]] = []
    for trackIndex in tracks.indices {
      let track = tracks[trackIndex]
      let ranked = detections.indices.filter { scores[trackIndex][$0] != nil }
        .sorted { scores[trackIndex][$0]! > scores[trackIndex][$1]! }
      var acceptedIndex: Int?
      var reason = track.missingFrames > 0 ? "target-already-lost" : "no-confident-match"
      if let bestIndex = ranked.first, let bestScore = scores[trackIndex][bestIndex] {
        let rowAlternative = ranked.dropFirst().first.flatMap { scores[trackIndex][$0] } ?? 0
        let columnAlternative = tracks.indices.filter { $0 != trackIndex }
          .compactMap { scores[$0][bestIndex] }.max() ?? 0
        if bestScore >= 0.5 && bestScore - max(rowAlternative, columnAlternative) >= ambiguityMargin {
          acceptedIndex = bestIndex
          reason = "matched"
        } else {
          reason = "ambiguous-match"
        }
      }
      diagnostics.append([
        "trackId": track.trackId,
        "targetDancerId": track.targetDancerId ?? trackIndex + 1,
        "predictionConfidence": predictions[trackIndex].confidence,
        "predictionBBox": [
          "x1": Double(predictions[trackIndex].bbox.minX),
          "y1": Double(predictions[trackIndex].bbox.minY),
          "x2": Double(predictions[trackIndex].bbox.maxX),
          "y2": Double(predictions[trackIndex].bbox.maxY)
        ],
        "acceptedDetectionIndex": acceptedIndex ?? -1,
        "reason": reason,
        "candidates": detections.indices.map { detectionIndex -> [String: Any] in
          [
            "detectionIndex": detectionIndex,
            "score": scores[trackIndex][detectionIndex] ?? 0,
            "reason": reasons[trackIndex][detectionIndex]
          ]
        }
      ])
      if let detectionIndex = acceptedIndex, let score = scores[trackIndex][detectionIndex] {
        let detection = detections[detectionIndex]
        track.observation = detection
        track.continuityBBox = detection.bbox
        track.request.inputObservation = VNDetectedObjectObservation(
          boundingBox: Self.toVisionRect(detection.bbox, imageSize: imageSize)
        )
        let confidence = score * detection.confidence
        persons.append(NativePoseTrackedPerson(
          trackId: track.trackId, trackingState: .tracked, identityConfidence: confidence,
          observation: detection, needsReview: confidence < 0.55, targetDancerId: track.targetDancerId
        ))
      } else {
        if track.missingFrames == 0 {
          identityBreaks.append(NativePoseIdentityBreak(trackId: track.trackId, timestamp: timestamp, reason: reason))
        }
        // Without re-identification evidence, a lost target must not be reseeded to a newcomer.
        track.missingFrames += 1
        track.request.isLastFrame = true
        persons.append(NativePoseTrackedPerson(
          trackId: track.trackId, trackingState: .lost, identityConfidence: 0,
          observation: DetectionObservation(
            confidence: 0, keypoints: [], bbox: track.observation.bbox, footPoint: track.observation.footPoint
          ),
          needsReview: true, targetDancerId: track.targetDancerId
        ))
      }
    }
    return NativePoseTrackingResult(
      persons: persons, identityBreaks: identityBreaks,
      needsReview: persons.contains { $0.needsReview }, matchingDiagnostics: diagnostics
    )
  }

  private func candidatePairs(
    predictions: [(bbox: CGRect, confidence: Double)],
    detections: [DetectionObservation],
    imageSize: CGSize
  ) -> [MatchPair] {
    let diagonal = max(1.0, Double(hypot(imageSize.width, imageSize.height)))
    var scores = Array(
      repeating: Array<Double?>(repeating: nil, count: detections.count),
      count: predictions.count
    )
    for (trackIndex, prediction) in predictions.enumerated() {
      for (detectionIndex, detection) in detections.enumerated() {
        let overlap = intersectionOverUnion(prediction.bbox, detection.bbox)
        let centerDistance = Double(hypot(
          prediction.bbox.midX - detection.bbox.midX,
          prediction.bbox.midY - detection.bbox.midY
        )) / diagonal
        guard overlap >= 0.01 || centerDistance <= 0.25 else { continue }
        let trackingConfidence = max(0.25, prediction.confidence)
        let score = min(1.0, (overlap * 0.65 + (1.0 - centerDistance) * 0.35) * trackingConfidence)
        scores[trackIndex][detectionIndex] = score
      }
    }

    let best = maximumWeightAssignment(scores: scores, excluding: nil)
    return best.pairs.filter { pair in
      let alternative = maximumWeightAssignment(
        scores: scores,
        excluding: (pair.trackIndex, pair.detectionIndex)
      )
      let rowAlternative = scores[pair.trackIndex].enumerated()
        .filter { $0.offset != pair.detectionIndex }
        .compactMap { $0.element }
        .max() ?? 0
      let columnAlternative = scores.indices
        .filter { $0 != pair.trackIndex }
        .compactMap { scores[$0][pair.detectionIndex] }
        .max() ?? 0
      let localAlternative = max(rowAlternative, columnAlternative)
      return pair.score - localAlternative >= ambiguityMargin &&
        best.score - alternative.score >= ambiguityMargin
    }
  }

  private func maximumWeightAssignment(
    scores: [[Double?]],
    excluding excludedPair: (trackIndex: Int, detectionIndex: Int)?
  ) -> MatchAssignment {
    guard let detectionCount = scores.first?.count,
          detectionCount > 0 else {
      return MatchAssignment(score: 0, pairs: [])
    }

    var assignments: [Int: MatchAssignment] = [
      0: MatchAssignment(score: 0, pairs: [])
    ]
    for trackIndex in scores.indices {
      var nextAssignments = assignments
      for (usedMask, assignment) in assignments {
        for detectionIndex in 0..<detectionCount {
          let detectionBit = 1 << detectionIndex
          let isExcluded = excludedPair.map {
            $0.trackIndex == trackIndex && $0.detectionIndex == detectionIndex
          } ?? false
          guard usedMask & detectionBit == 0,
                !isExcluded,
                let score = scores[trackIndex][detectionIndex] else { continue }

          let nextMask = usedMask | detectionBit
          let candidate = MatchAssignment(
            score: assignment.score + score,
            pairs: assignment.pairs + [
              MatchPair(
                trackIndex: trackIndex,
                detectionIndex: detectionIndex,
                score: score
              )
            ]
          )
          let current = nextAssignments[nextMask]
          if current == nil || candidate.score > (current?.score ?? 0) {
            nextAssignments[nextMask] = candidate
          }
        }
      }
      assignments = nextAssignments
    }

    return assignments.values.max { lhs, rhs in
      if lhs.score == rhs.score {
        return lhs.pairs.count < rhs.pairs.count
      }
      return lhs.score < rhs.score
    } ?? MatchAssignment(score: 0, pairs: [])
  }

  private func intersectionOverUnion(_ a: CGRect, _ b: CGRect) -> Double {
    let intersection = a.intersection(b)
    guard !intersection.isNull else { return 0 }
    let intersectionArea = intersection.width * intersection.height
    let unionArea = a.width * a.height + b.width * b.height - intersectionArea
    return unionArea > 0 ? Double(intersectionArea / unionArea) : 0
  }

  private static func toVisionRect(_ rect: CGRect, imageSize: CGSize) -> CGRect {
    guard imageSize.width > 0, imageSize.height > 0 else { return .zero }
    return CGRect(
      x: rect.minX / imageSize.width,
      y: 1.0 - rect.maxY / imageSize.height,
      width: rect.width / imageSize.width,
      height: rect.height / imageSize.height
    )
  }

  private static func fromVisionRect(_ rect: CGRect, imageSize: CGSize) -> CGRect {
    CGRect(
      x: rect.minX * imageSize.width,
      y: (1.0 - rect.maxY) * imageSize.height,
      width: rect.width * imageSize.width,
      height: rect.height * imageSize.height
    )
  }
}

private enum NativePoseTargetSelectionError: LocalizedError {
  case unresolvedTarget(Int)

  var errorDescription: String? {
    switch self {
    case .unresolvedTarget(let dancerId):
      return "Target \(dancerId) must select exactly one distinct detected person in the first decoded frame. Select a point inside an unambiguous body box and retry."
    }
  }
}
