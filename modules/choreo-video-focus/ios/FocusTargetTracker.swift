import CoreGraphics
import Foundation
import Vision

struct FocusTargetTrackingResult {
  let sample: FocusTargetSample
  let reviewReasons: [FocusReviewReason]
}

final class FocusTargetTracker {
  private struct ScoredBody {
    let observation: FocusBodyObservation
    let iou: Double
    let centerDistance: Double
    let totalScore: Double
  }

  private struct VisionPrediction {
    let observation: VNDetectedObjectObservation
    let bbox: FocusBBox
  }

  private let minimumIoU = 0.05
  private let maximumNormalizedCenterDistance = 0.18
  private let minimumTotalScore = 0.45
  private let ambiguityMargin = 0.08

  private var trackingRequest: VNTrackObjectRequest
  private let sequenceHandler = VNSequenceRequestHandler()
  private(set) var lastStableBBox: FocusBBox
  private var targetWasLost = false

  init(initialBBox: FocusBBox) {
    lastStableBBox = initialBBox
    trackingRequest = Self.makeTrackingRequest(bbox: initialBBox)
  }

  func track(
    image: CGImage,
    bodies: [FocusBodyObservation],
    timeMs: Int
  ) -> FocusTargetTrackingResult {
    let prediction = visionPrediction(in: image)
    let predictionIsContinuous = prediction.map {
      isContinuous($0.bbox, with: lastStableBBox)
    } ?? false
    let safePredictedBBox = predictionIsContinuous ? prediction?.bbox : nil

    if predictionIsContinuous, let prediction {
      trackingRequest.inputObservation = prediction.observation
    }

    let plausibleCandidates = bodies
      .map { score($0, against: lastStableBBox, supportedBy: safePredictedBBox) }
      .filter { isContinuous($0.observation.bbox, with: lastStableBBox) }
      .sorted { left, right in
        if left.totalScore == right.totalScore {
          return left.observation.confidence > right.observation.confidence
        }
        return left.totalScore > right.totalScore
      }

    guard !plausibleCandidates.isEmpty else {
      return lostResult(timeMs: timeMs, reason: .targetLost)
    }

    let best = plausibleCandidates[0]
    let secondBestScore = plausibleCandidates.dropFirst().first?.totalScore ?? 0.0
    let passesSpatialGate = best.iou >= minimumIoU || best.centerDistance <= maximumNormalizedCenterDistance
    guard
      passesSpatialGate,
      best.totalScore >= minimumTotalScore,
      best.totalScore - secondBestScore >= ambiguityMargin
    else {
      return lostResult(timeMs: timeMs, reason: .identityUncertain)
    }

    let requiresReacquisition = targetWasLost || !predictionIsContinuous
    lastStableBBox = best.observation.bbox
    targetWasLost = false

    if requiresReacquisition {
      restartTrackingForReacquisition(from: lastStableBBox)
      return FocusTargetTrackingResult(
        sample: FocusTargetSample(
          timeMs: timeMs,
          bbox: best.observation.bbox,
          confidence: best.observation.confidence,
          state: .reacquired
        ),
        reviewReasons: [.identityUncertain]
      )
    }

    return FocusTargetTrackingResult(
      sample: FocusTargetSample(
        timeMs: timeMs,
        bbox: best.observation.bbox,
        confidence: best.observation.confidence,
        state: .tracked
      ),
      reviewReasons: []
    )
  }

  func restore(from sample: FocusTargetSample) {
    lastStableBBox = sample.bbox
    targetWasLost = sample.state == .lost
  }

  private func lostResult(
    timeMs: Int,
    reason: FocusReviewReason
  ) -> FocusTargetTrackingResult {
    targetWasLost = true
    return FocusTargetTrackingResult(
      sample: FocusTargetSample(
        timeMs: timeMs,
        bbox: lastStableBBox,
        confidence: 0.0,
        state: .lost
      ),
      reviewReasons: [reason]
    )
  }

  private func score(
    _ observation: FocusBodyObservation,
    against continuityBBox: FocusBBox,
    supportedBy predictedBBox: FocusBBox?
  ) -> ScoredBody {
    let iou = continuityBBox.intersectionOverUnion(with: observation.bbox)
    let centerDistance = normalizedCenterDistance(continuityBBox, observation.bbox)
    let centerScore = max(0.0, 1.0 - centerDistance)
    let predictionSupport = predictedBBox.map { prediction in
      max(
        prediction.intersectionOverUnion(with: observation.bbox),
        max(0.0, 1.0 - normalizedCenterDistance(prediction, observation.bbox))
      )
    } ?? 0.0
    let confidence = min(max(observation.confidence, 0.0), 1.0)
    let totalScore = 0.45 * iou +
      0.20 * centerScore +
      0.15 * predictionSupport +
      0.20 * confidence
    return ScoredBody(
      observation: observation,
      iou: iou,
      centerDistance: centerDistance,
      totalScore: totalScore
    )
  }

  private func isContinuous(_ candidate: FocusBBox, with stableBBox: FocusBBox) -> Bool {
    let iou = stableBBox.intersectionOverUnion(with: candidate)
    let centerDistance = normalizedCenterDistance(stableBBox, candidate)
    return iou >= minimumIoU || centerDistance <= maximumNormalizedCenterDistance
  }

  private func normalizedCenterDistance(_ left: FocusBBox, _ right: FocusBBox) -> Double {
    let leftX = (left.x1 + left.x2) / 2.0
    let leftY = (left.y1 + left.y2) / 2.0
    let rightX = (right.x1 + right.x2) / 2.0
    let rightY = (right.y1 + right.y2) / 2.0
    return hypot(leftX - rightX, leftY - rightY)
  }

  private func visionPrediction(in image: CGImage) -> VisionPrediction? {
    do {
      try sequenceHandler.perform([trackingRequest], on: image)
      guard
        let observation = trackingRequest.results?.first as? VNDetectedObjectObservation,
        observation.confidence > 0.0
      else {
        return nil
      }
      return VisionPrediction(
        observation: observation,
        bbox: Self.topLeftBBox(from: observation.boundingBox)
      )
    } catch {
      return nil
    }
  }

  private func restartTrackingForReacquisition(from bbox: FocusBBox) {
    trackingRequest.inputObservation = VNDetectedObjectObservation(
      boundingBox: Self.visionRectangle(from: bbox)
    )
  }

  private static func makeTrackingRequest(bbox: FocusBBox) -> VNTrackObjectRequest {
    let request = VNTrackObjectRequest(
      detectedObjectObservation: VNDetectedObjectObservation(
        boundingBox: visionRectangle(from: bbox)
      )
    )
    request.trackingLevel = .accurate
    return request
  }

  private static func visionRectangle(from bbox: FocusBBox) -> CGRect {
    CGRect(
      x: CGFloat(bbox.x1),
      y: CGFloat(1.0 - bbox.y2),
      width: CGFloat(max(0.0, bbox.x2 - bbox.x1)),
      height: CGFloat(max(0.0, bbox.y2 - bbox.y1))
    )
  }

  private static func topLeftBBox(from rectangle: CGRect) -> FocusBBox {
    FocusBBox(
      x1: Double(rectangle.minX),
      y1: Double(1.0 - rectangle.maxY),
      x2: Double(rectangle.maxX),
      y2: Double(1.0 - rectangle.minY)
    )
  }
}
