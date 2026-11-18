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
  private(set) var visionRequestFrameCount = 0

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
      return (
        Self.fromVisionRect(result.boundingBox, imageSize: imageSize),
        Double(result.confidence)
      )
    }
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
