import Foundation

struct FocusFacePrivacyResult {
  let samples: [FocusFaceMaskSample]
  let reviewReasons: [FocusReviewReason]
}

struct FocusFaceBoundaryReconciliation {
  let trackIdMap: [String: String]
  let reviewReasons: [FocusReviewReason]
}

final class FocusFacePrivacyTracker {
  private struct FaceTrack {
    let id: String
    var associationBBox: FocusBBox
    var maskBBox: FocusBBox
    var lastTimeMs: Int
  }

  private struct FaceMatchCandidate {
    let faceIndex: Int
    let trackId: String
    let score: Double
  }

  private struct BoundaryMatchCandidate {
    let currentTrackId: String
    let existingTrackId: String
    let score: Double
  }

  private let targetFaceVerticalFraction = 0.45
  private let minimumFaceBodyWidthRatio = 0.08
  private let maximumFaceBodyWidthRatio = 0.75
  private let horizontalExpansion = 0.30
  private let verticalExpansion = 0.40
  private let maximumTrackCenterDistance = 0.12
  private let faceTrackAmbiguityMargin = 0.08
  private let minimumFaceTrackScore = 0.30
  private let smoothingWeight = 0.65

  private var activeTracks: [String: FaceTrack] = [:]
  private var seededTrackIds = Set<String>()

  func samples(
    faces: [FocusFaceObservation],
    bodies: [FocusBodyObservation],
    targetSample: FocusTargetSample,
    timeMs: Int
  ) -> FocusFacePrivacyResult {
    let targetIdentityIsStable = targetSample.state == .new || targetSample.state == .tracked
    let targetCandidates = faces.enumerated().filter { _, face in
      let compatibleBodies = bodies.filter { body in
        isCompatible(face: face, with: body)
      }
      return targetIdentityIsStable &&
        compatibleBodies.count == 1 &&
        componentsMatch(compatibleBodies[0].bbox, targetSample.bbox)
    }
    let targetFaceIndex = targetCandidates.count == 1 ? targetCandidates[0].offset : nil
    var reviewReasons: [FocusReviewReason] = []
    if targetSample.state != .lost && targetFaceIndex == nil {
      reviewReasons.append(.targetFaceUncertain)
    }

    let expandedFaces = Dictionary(
      uniqueKeysWithValues: faces.enumerated().compactMap { index, face in
        index == targetFaceIndex ? nil : (index, expandedMaskBBox(face.bbox))
      }
    )
    let assignments = unambiguousTrackAssignments(faceBoxes: expandedFaces)
    var maskSamples: [FocusFaceMaskSample] = []
    var matchedFaceIndexes = Set<Int>()
    var matchedTrackIds = Set<String>()

    if let targetFaceIndex {
      let targetFace = faces[targetFaceIndex]
      maskSamples.append(FocusFaceMaskSample(
        trackId: "target-face",
        timeMs: timeMs,
        bbox: targetFace.bbox,
        confidence: targetFace.confidence,
        targetAssociation: true
      ))
    }

    for (faceIndex, expandedBBox) in expandedFaces.sorted(by: { $0.key < $1.key }) {
      let face = faces[faceIndex]
      if
        let trackId = assignments[faceIndex],
        let track = activeTracks[trackId]
      {
        let smoothedBBox = smoothedBBox(previous: track.associationBBox, current: expandedBBox)
        let emittedBBox = clampedUnion(smoothedBBox, expandedBBox)
        activeTracks[track.id] = FaceTrack(
          id: track.id,
          associationBBox: expandedBBox,
          maskBBox: emittedBBox,
          lastTimeMs: timeMs
        )
        matchedFaceIndexes.insert(faceIndex)
        matchedTrackIds.insert(track.id)
        maskSamples.append(FocusFaceMaskSample(
          trackId: track.id,
          timeMs: timeMs,
          bbox: emittedBBox,
          confidence: face.confidence,
          targetAssociation: false
        ))
      }
    }

    for (faceIndex, expandedBBox) in expandedFaces.sorted(by: { $0.key < $1.key })
      where !matchedFaceIndexes.contains(faceIndex)
    {
      let face = faces[faceIndex]
      let track = createTrack(bbox: expandedBBox, timeMs: timeMs)
      matchedTrackIds.insert(track.id)
      maskSamples.append(FocusFaceMaskSample(
        trackId: track.id,
        timeMs: timeMs,
        bbox: expandedBBox,
        confidence: face.confidence,
        targetAssociation: false
      ))
    }

    let unmatchedTrackIds = activeTracks.keys.filter { !matchedTrackIds.contains($0) }
    for trackId in unmatchedTrackIds.sorted() {
      guard let track = activeTracks[trackId] else { continue }
      maskSamples.append(FocusFaceMaskSample(
        trackId: track.id,
        timeMs: timeMs,
        bbox: track.maskBBox,
        confidence: 0.0,
        targetAssociation: false
      ))
      reviewReasons.append(.faceTrackGap)
    }

    return FocusFacePrivacyResult(
      samples: maskSamples,
      reviewReasons: uniqueReasons(reviewReasons)
    )
  }

  func restore(from samples: [FocusFaceMaskSample]) {
    activeTracks = [:]
    seededTrackIds = Set(samples.filter { !$0.targetAssociation }.map(\.trackId))
    for sample in samples where !sample.targetAssociation {
      activeTracks[sample.trackId] = FaceTrack(
        id: sample.trackId,
        associationBBox: sample.bbox,
        maskBBox: sample.bbox,
        lastTimeMs: sample.timeMs
      )
    }
  }

  func reconcileRightBoundary(
    with samples: [FocusFaceMaskSample]
  ) -> FocusFaceBoundaryReconciliation {
    let existingSamples = samples.filter { !$0.targetAssociation }
    let candidates = activeTracks.values.flatMap { track in
      existingSamples.compactMap { sample -> BoundaryMatchCandidate? in
        guard !seededTrackIds.contains(track.id) || track.id == sample.trackId else { return nil }
        guard isTrackContinuous(track.maskBBox, sample.bbox) else { return nil }
        return BoundaryMatchCandidate(
          currentTrackId: track.id,
          existingTrackId: sample.trackId,
          score: trackScore(track.maskBBox, sample.bbox)
        )
      }
    }
    var trackIdMap: [String: String] = [:]
    var usedExistingTrackIds = Set<String>()
    for candidate in candidates.sorted(by: { $0.score > $1.score }) {
      guard
        trackIdMap[candidate.currentTrackId] == nil,
        !usedExistingTrackIds.contains(candidate.existingTrackId)
      else {
        continue
      }
      let currentCandidates = candidates.filter {
        $0.currentTrackId == candidate.currentTrackId
      }
      let existingCandidates = candidates.filter {
        $0.existingTrackId == candidate.existingTrackId
      }
      guard
        hasBoundaryAmbiguityMargin(candidate, among: currentCandidates),
        hasBoundaryAmbiguityMargin(candidate, among: existingCandidates)
      else {
        continue
      }
      trackIdMap[candidate.currentTrackId] = candidate.existingTrackId
      usedExistingTrackIds.insert(candidate.existingTrackId)
    }

    let isComplete = trackIdMap.count == activeTracks.count &&
      usedExistingTrackIds.count == existingSamples.count
    return FocusFaceBoundaryReconciliation(
      trackIdMap: trackIdMap,
      reviewReasons: isComplete ? [] : [.faceTrackGap]
    )
  }

  private func unambiguousTrackAssignments(
    faceBoxes: [Int: FocusBBox]
  ) -> [Int: String] {
    let candidates = faceBoxes.flatMap { faceIndex, bbox in
      activeTracks.values.compactMap { track -> FaceMatchCandidate? in
        guard isTrackContinuous(track.associationBBox, bbox) else { return nil }
        return FaceMatchCandidate(
          faceIndex: faceIndex,
          trackId: track.id,
          score: trackScore(track.associationBBox, bbox)
        )
      }
    }
    var assignments: [Int: String] = [:]
    var usedTrackIds = Set<String>()
    for candidate in candidates.sorted(by: { $0.score > $1.score }) {
      guard assignments[candidate.faceIndex] == nil, !usedTrackIds.contains(candidate.trackId) else {
        continue
      }
      let faceCandidates = candidates.filter { $0.faceIndex == candidate.faceIndex }
      let trackCandidates = candidates.filter { $0.trackId == candidate.trackId }
      guard
        candidate.score >= minimumFaceTrackScore,
        hasAmbiguityMargin(candidate, among: faceCandidates),
        hasAmbiguityMargin(candidate, among: trackCandidates)
      else {
        continue
      }
      assignments[candidate.faceIndex] = candidate.trackId
      usedTrackIds.insert(candidate.trackId)
    }
    return assignments
  }

  private func hasAmbiguityMargin(
    _ candidate: FaceMatchCandidate,
    among candidates: [FaceMatchCandidate]
  ) -> Bool {
    let ordered = candidates.sorted { $0.score > $1.score }
    guard
      let best = ordered.first,
      best.faceIndex == candidate.faceIndex,
      best.trackId == candidate.trackId
    else {
      return false
    }
    let secondBestScore = ordered.dropFirst().first?.score ?? 0.0
    return best.score - secondBestScore >= faceTrackAmbiguityMargin
  }

  private func hasBoundaryAmbiguityMargin(
    _ candidate: BoundaryMatchCandidate,
    among candidates: [BoundaryMatchCandidate]
  ) -> Bool {
    let ordered = candidates.sorted { $0.score > $1.score }
    guard
      let best = ordered.first,
      best.currentTrackId == candidate.currentTrackId,
      best.existingTrackId == candidate.existingTrackId
    else {
      return false
    }
    let secondBestScore = ordered.dropFirst().first?.score ?? 0.0
    return best.score - secondBestScore >= faceTrackAmbiguityMargin
  }

  private func isCompatible(
    face: FocusFaceObservation,
    with body: FocusBodyObservation
  ) -> Bool {
    let bodyWidth = max(0.0, body.bbox.x2 - body.bbox.x1)
    let bodyHeight = max(0.0, body.bbox.y2 - body.bbox.y1)
    guard bodyWidth > 0.0, bodyHeight > 0.0 else { return false }

    let faceWidth = max(0.0, face.bbox.x2 - face.bbox.x1)
    let faceCenter = FocusPoint(
      x: (face.bbox.x1 + face.bbox.x2) / 2.0,
      y: (face.bbox.y1 + face.bbox.y2) / 2.0
    )
    let widthRatio = faceWidth / bodyWidth
    return faceCenter.x >= body.bbox.x1 &&
      faceCenter.x <= body.bbox.x2 &&
      faceCenter.y >= body.bbox.y1 &&
      faceCenter.y <= body.bbox.y1 + bodyHeight * targetFaceVerticalFraction &&
      widthRatio >= minimumFaceBodyWidthRatio &&
      widthRatio <= maximumFaceBodyWidthRatio
  }

  private func componentsMatch(_ left: FocusBBox, _ right: FocusBBox) -> Bool {
    let tolerance = 0.000_001
    return abs(left.x1 - right.x1) <= tolerance &&
      abs(left.y1 - right.y1) <= tolerance &&
      abs(left.x2 - right.x2) <= tolerance &&
      abs(left.y2 - right.y2) <= tolerance
  }

  private func expandedMaskBBox(_ bbox: FocusBBox) -> FocusBBox {
    let width = max(0.0, bbox.x2 - bbox.x1)
    let height = max(0.0, bbox.y2 - bbox.y1)
    let horizontalPadding = width * horizontalExpansion
    let verticalPadding = height * verticalExpansion
    return FocusBBox(
      x1: max(0.0, bbox.x1 - horizontalPadding),
      y1: max(0.0, bbox.y1 - verticalPadding),
      x2: min(1.0, bbox.x2 + horizontalPadding),
      y2: min(1.0, bbox.y2 + verticalPadding)
    )
  }

  private func isTrackContinuous(_ left: FocusBBox, _ right: FocusBBox) -> Bool {
    left.intersectionOverUnion(with: right) >= 0.05 ||
      centerDistance(left, right) <= maximumTrackCenterDistance
  }

  private func trackScore(_ left: FocusBBox, _ right: FocusBBox) -> Double {
    let iou = left.intersectionOverUnion(with: right)
    let centerScore = max(0.0, 1.0 - centerDistance(left, right))
    return 0.70 * iou + 0.30 * centerScore
  }

  private func createTrack(bbox: FocusBBox, timeMs: Int) -> FaceTrack {
    let track = FaceTrack(
      id: "face-\(UUID().uuidString.lowercased())",
      associationBBox: bbox,
      maskBBox: bbox,
      lastTimeMs: timeMs
    )
    activeTracks[track.id] = track
    return track
  }

  private func smoothedBBox(previous: FocusBBox, current: FocusBBox) -> FocusBBox {
    FocusBBox(
      x1: blend(previous.x1, current.x1),
      y1: blend(previous.y1, current.y1),
      x2: blend(previous.x2, current.x2),
      y2: blend(previous.y2, current.y2)
    )
  }

  private func clampedUnion(_ left: FocusBBox, _ right: FocusBBox) -> FocusBBox {
    FocusBBox(
      x1: max(0.0, min(left.x1, right.x1)),
      y1: max(0.0, min(left.y1, right.y1)),
      x2: min(1.0, max(left.x2, right.x2)),
      y2: min(1.0, max(left.y2, right.y2))
    )
  }

  private func blend(_ previous: Double, _ current: Double) -> Double {
    previous * (1.0 - smoothingWeight) + current * smoothingWeight
  }

  private func centerDistance(_ left: FocusBBox, _ right: FocusBBox) -> Double {
    let leftX = (left.x1 + left.x2) / 2.0
    let leftY = (left.y1 + left.y2) / 2.0
    let rightX = (right.x1 + right.x2) / 2.0
    let rightY = (right.y1 + right.y2) / 2.0
    return hypot(leftX - rightX, leftY - rightY)
  }

  private func uniqueReasons(_ reasons: [FocusReviewReason]) -> [FocusReviewReason] {
    var seen = Set<String>()
    return reasons.filter { seen.insert($0.rawValue).inserted }
  }
}
