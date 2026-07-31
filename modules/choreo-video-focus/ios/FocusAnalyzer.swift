import AVFoundation
import CoreGraphics
import Foundation

private struct FocusTargetCorrectionRequest {
  let jobId: String
  let analysisURL: URL
  let timeMs: Int
  let point: FocusPoint

  init(dictionary: [String: Any]) throws {
    guard
      let jobId = dictionary["jobId"] as? String,
      FocusAnalysisRequest.isValidJobId(jobId),
      let analysisUri = dictionary["analysisUri"] as? String,
      let analysisURL = URL(string: analysisUri),
      analysisURL.isFileURL,
      let timeValue = (dictionary["timeMs"] as? NSNumber)?.doubleValue,
      timeValue.isFinite,
      timeValue >= 0.0,
      timeValue <= 600_000.0,
      let pointValue = dictionary["point"] as? [String: Any],
      let pointX = (pointValue["x"] as? NSNumber)?.doubleValue,
      let pointY = (pointValue["y"] as? NSNumber)?.doubleValue,
      pointX.isFinite,
      pointY.isFinite,
      (0.0...1.0).contains(pointX),
      (0.0...1.0).contains(pointY)
    else {
      throw FocusAnalyzerError.invalidRequest
    }

    self.jobId = jobId
    self.analysisURL = analysisURL
    timeMs = Int(timeValue.rounded())
    point = FocusPoint(x: pointX, y: pointY)
  }
}

private enum FocusCorrectionError: Error, LocalizedError {
  case targetSelectionAmbiguous

  var errorDescription: String? {
    switch self {
    case .targetSelectionAmbiguous: return "target_selection_ambiguous"
    }
  }
}

private struct FocusIdentityReviewClosure {
  let intervalIndices: Set<Int>
  let startMs: Int
  let endMs: Int
}

private struct FocusCorrectionTargetPass {
  let targetSamples: [FocusTargetSample]
  let observationsByTime: [Int: FocusFrameObservations]
}

private struct FocusFaceSampleKey: Hashable {
  let timeMs: Int
  let trackId: String
  let targetAssociation: Bool
}

final class FocusAnalyzer {
  typealias ProgressHandler = (FocusProgressEvent) -> Void

  private let detector: FocusVisionDetector
  private let manifestStore: FocusManifestStore
  private let jobRegistry: FocusJobRegistry

  init(
    detector: FocusVisionDetector,
    manifestStore: FocusManifestStore,
    jobRegistry: FocusJobRegistry
  ) {
    self.detector = detector
    self.manifestStore = manifestStore
    self.jobRegistry = jobRegistry
  }

  func analyze(
    dictionary: [String: Any],
    progress: @escaping ProgressHandler
  ) throws -> FocusAnalysisResult {
    let requestedRequest = try FocusAnalysisRequest(dictionary: dictionary)
    try jobRegistry.begin(jobId: requestedRequest.jobId)
    defer { jobRegistry.finish(jobId: requestedRequest.jobId) }
    let sourceURL = try localSourceURL(uri: requestedRequest.uri)
    let asset = AVURLAsset(url: sourceURL)
    let actualDurationMs = try actualDurationMilliseconds(asset: asset)
    guard requestedRequest.targetTimestampMs < actualDurationMs else {
      throw FocusAnalyzerError.invalidRequest
    }
    let lastSampleTimeMs = max(0, actualDurationMs - 1)
    let request = requestedRequest.withActualDurationMs(actualDurationMs)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.maximumSize = CGSize(width: 1280, height: 720)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)

    let targetImage: CGImage
    do {
      try checkCancellationBeforeDecode(jobId: request.jobId)
      targetImage = try copyImage(generator: generator, timeMs: request.targetTimestampMs)
    } catch FocusAnalyzerError.cancelled {
      throw FocusAnalyzerError.cancelled
    } catch {
      throw FocusAnalyzerError.targetFrameUndecodable
    }

    let initialObservations = try detector.detect(in: targetImage)
    guard let initialBody = initialObservations.bodies
      .filter { $0.bbox.contains(request.targetPoint) }
      .max { $0.confidence < $1.confidence }
    else {
      throw FocusAnalyzerError.targetNotFound
    }

    let targetTrackId = "target-\(request.jobId)"
    let dimensions = sourceDimensions(asset: asset, fallbackImage: targetImage)
    let sampleIntervalMs = sampleIntervalMilliseconds(sampleFps: request.sampleFps)
    var checkpoint: FocusManifest?
    do {
      checkpoint = try manifestStore.loadCheckpoint(jobId: request.jobId)
    } catch {
      checkpoint = nil
    }

    var manifest: FocusManifest
    if let checkpoint {
      let metadata = checkpoint.checkpointMetadata
      if checkpoint.version == 1, metadata.matches(request) {
        manifest = checkpoint
      } else {
        manifest = newManifest(
          request: request,
          dimensions: dimensions,
          targetTrackId: targetTrackId,
          initialBody: initialBody,
          observations: initialObservations,
          sampleIntervalMs: sampleIntervalMs
        )
      }
    } else {
      manifest = newManifest(
        request: request,
        dimensions: dimensions,
        targetTrackId: targetTrackId,
        initialBody: initialBody,
        observations: initialObservations,
        sampleIntervalMs: sampleIntervalMs
      )
    }

    let frameStepMs = 1_000.0 / request.sampleFps
    let forwardTimes = sampleTimes(
      from: Double(request.targetTimestampMs) + frameStepMs,
      through: lastSampleTimeMs,
      step: frameStepMs,
      ascending: true
    )
    let backwardTimes = sampleTimes(
      from: Double(request.targetTimestampMs) - frameStepMs,
      through: 0,
      step: frameStepMs,
      ascending: false
    )
    let allTimes = [request.targetTimestampMs] + forwardTimes + backwardTimes
    let totalFrames = Set(allTimes).count
    var processedTimes = Set(manifest.processedTimesMs)
    var processedFrameCount = processedTimes.count
    let reviewBuilder = FocusReviewBuilder(sampleIntervalMs: sampleIntervalMs)

    if processedTimes.isEmpty {
      processedTimes.insert(request.targetTimestampMs)
      processedFrameCount = 1
      manifest.processedTimesMs = processedTimes.sorted()
      _ = try writeCheckpoint(manifest, jobId: request.jobId)
      progress(FocusProgressEvent(
        jobId: request.jobId,
        processedFrames: processedFrameCount,
        totalFrames: totalFrames,
        durationMs: request.durationMs
      ))
    }

    var forwardTracker = FocusTargetTracker(initialBBox: initialBody.bbox)
    let forwardFaceTracker = FocusFacePrivacyTracker()
    forwardFaceTracker.restore(from: faceSamples(at: request.targetTimestampMs, in: manifest))
    try process(
      times: forwardTimes,
      request: request,
      generator: generator,
      totalFrames: totalFrames,
      targetTracker: &forwardTracker,
      facePrivacyTracker: forwardFaceTracker,
      reviewBuilder: reviewBuilder,
      processedTimes: &processedTimes,
      processedFrameCount: &processedFrameCount,
      manifest: &manifest,
      progress: progress
    )

    var backwardTracker = FocusTargetTracker(initialBBox: initialBody.bbox)
    let backwardFaceTracker = FocusFacePrivacyTracker()
    backwardFaceTracker.restore(from: faceSamples(at: request.targetTimestampMs, in: manifest))
    try process(
      times: backwardTimes,
      request: request,
      generator: generator,
      totalFrames: totalFrames,
      targetTracker: &backwardTracker,
      facePrivacyTracker: backwardFaceTracker,
      reviewBuilder: reviewBuilder,
      processedTimes: &processedTimes,
      processedFrameCount: &processedFrameCount,
      manifest: &manifest,
      progress: progress
    )

    manifest.reviewIntervals = reviewBuilder.merge(
      manifest.reviewIntervals + reviewBuilder.intervals()
    )
    manifest.targetSamples.sort { $0.timeMs < $1.timeMs }
    manifest.faceSamples.sort { left, right in
      left.timeMs < right.timeMs ||
        (left.timeMs == right.timeMs && left.trackId < right.trackId)
    }
    manifest.processedTimesMs = processedTimes.sorted()
    let analysisURL = try writeCheckpoint(manifest, jobId: request.jobId)
    progress(FocusProgressEvent(
      jobId: request.jobId,
      processedFrames: totalFrames,
      totalFrames: totalFrames,
      durationMs: request.durationMs
    ))

    return FocusAnalysisResult(
      jobId: request.jobId,
      analysisUri: analysisURL.absoluteString,
      durationMs: request.durationMs,
      sampleFps: request.sampleFps,
      targetTrackId: manifest.targetTrackId,
      reviewIntervals: manifest.reviewIntervals
    )
  }

  func applyTargetCorrection(
    dictionary: [String: Any]
  ) throws -> FocusAnalysisResult {
    let correction = try FocusTargetCorrectionRequest(dictionary: dictionary)
    try jobRegistry.begin(jobId: correction.jobId)
    defer { jobRegistry.finish(jobId: correction.jobId) }

    return try jobRegistry.withJobIOLock(jobId: correction.jobId) {
      try checkCancellationBeforeDecode(jobId: correction.jobId)
      guard var manifest = try manifestStore.loadCheckpoint(jobId: correction.jobId) else {
        throw FocusAnalyzerError.invalidRequest
      }
      let expectedAnalysisURL = try manifestStore.manifestURL(jobId: correction.jobId)
      guard
        correction.analysisURL.standardizedFileURL == expectedAnalysisURL.standardizedFileURL,
        manifest.jobId == correction.jobId,
        correction.timeMs < manifest.durationMs,
        manifest.sampleFps.isFinite,
        (5.0...10.0).contains(manifest.sampleFps)
      else {
        throw FocusAnalyzerError.invalidRequest
      }

      guard let identityClosure = identityReviewClosure(
        intervals: manifest.reviewIntervals,
        containing: correction.timeMs
      ) else {
        throw FocusAnalyzerError.invalidRequest
      }

      let sourceURL = try localSourceURL(uri: manifest.sourceUri)
      let asset = AVURLAsset(url: sourceURL)
      let actualDurationMs = try actualDurationMilliseconds(asset: asset)
      guard actualDurationMs == manifest.durationMs else {
        throw FocusAnalyzerError.invalidRequest
      }
      let generator = AVAssetImageGenerator(asset: asset)
      generator.maximumSize = CGSize(width: 1280, height: 720)
      generator.appliesPreferredTrackTransform = true
      generator.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
      generator.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)

      let correctionImage = try copyImage(generator: generator, timeMs: correction.timeMs)
      let correctionObservations = try detector.detect(in: correctionImage)
      let containingBodies = correctionObservations.bodies
        .filter { $0.bbox.contains(correction.point) }
      guard !containingBodies.isEmpty else {
        throw FocusAnalyzerError.targetNotFound
      }
      guard containingBodies.count == 1 else {
        throw FocusCorrectionError.targetSelectionAmbiguous
      }
      let correctedBody = containingBodies[0]

      let stableSampleBefore = manifest.targetSamples
        .filter { $0.timeMs < identityClosure.startMs && $0.state == .tracked }
        .max { $0.timeMs < $1.timeMs }
      let stableSampleAfter = manifest.targetSamples
        .filter { $0.timeMs > identityClosure.endMs && $0.state == .tracked }
        .min { $0.timeMs < $1.timeMs }
      let windowStartMs = stableSampleBefore?.timeMs ?? 0
      let windowEndMs = stableSampleAfter?.timeMs ?? max(0, manifest.durationMs - 1)
      guard correction.timeMs >= windowStartMs, correction.timeMs <= windowEndMs else {
        throw FocusAnalyzerError.invalidRequest
      }
      let windowTimes = Set(
        manifest.targetSamples
          .filter { $0.timeMs >= windowStartMs && $0.timeMs <= windowEndMs }
          .map(\.timeMs) + [correction.timeMs]
      )
      let forwardTimes = windowTimes.filter { $0 > correction.timeMs }.sorted()
      let backwardTimes = windowTimes.filter { $0 < correction.timeMs }.sorted(by: >)
      let sampleIntervalMs = sampleIntervalMilliseconds(sampleFps: manifest.sampleFps)
      let reviewBuilder = FocusReviewBuilder(sampleIntervalMs: sampleIntervalMs)
      let correctedTargetSample = FocusTargetSample(
        timeMs: correction.timeMs,
        bbox: correctedBody.bbox,
        confidence: correctedBody.confidence,
        state: .tracked
      )

      var correctionForwardTracker = FocusTargetTracker(initialBBox: correctedBody.bbox)
      let forwardCorrection = try rebuildTargetSamples(
        times: forwardTimes,
        generator: generator,
        jobId: correction.jobId,
        targetTracker: &correctionForwardTracker,
        reviewBuilder: reviewBuilder
      )

      var correctionBackwardTracker = FocusTargetTracker(initialBBox: correctedBody.bbox)
      let backwardCorrection = try rebuildTargetSamples(
        times: backwardTimes,
        generator: generator,
        jobId: correction.jobId,
        targetTracker: &correctionBackwardTracker,
        reviewBuilder: reviewBuilder
      )

      var observationsByTime = [correction.timeMs: correctionObservations]
      for (timeMs, observations) in forwardCorrection.observationsByTime {
        observationsByTime[timeMs] = observations
      }
      for (timeMs, observations) in backwardCorrection.observationsByTime {
        observationsByTime[timeMs] = observations
      }
      let correctedTargetSamples = deduplicatedTargetSamples(
        [correctedTargetSample] +
          forwardCorrection.targetSamples +
          backwardCorrection.targetSamples
      )
      let preWindowFaceSamples = latestFaceSamples(before: windowStartMs, in: manifest)
      let originalRightBoundarySamples = faceSamples(at: windowEndMs, in: manifest)
      let privacyTracker = FocusFacePrivacyTracker()
      privacyTracker.restore(from: preWindowFaceSamples)
      let rebuiltFaceSamples = try rebuildPrivacySamples(
        times: windowTimes.sorted(),
        observationsByTime: observationsByTime,
        targetSamples: correctedTargetSamples,
        privacyTracker: privacyTracker,
        reviewBuilder: reviewBuilder
      )
      let boundaryReconciliation = privacyTracker.reconcileRightBoundary(
        with: originalRightBoundarySamples
      )
      reviewBuilder.append(
        reasons: boundaryReconciliation.reviewReasons,
        timeMs: windowEndMs
      )
      let correctedFaceSamples = remapFaceTrackIds(
        rebuiltFaceSamples,
        using: boundaryReconciliation.trackIdMap
      )

      let preservedTargetSamples = manifest.targetSamples.filter {
        $0.timeMs < windowStartMs || $0.timeMs > windowEndMs
      }
      let preservedFaceSamples = manifest.faceSamples.filter {
        $0.timeMs < windowStartMs || $0.timeMs > windowEndMs
      }
      manifest.targetSamples = deduplicatedTargetSamples(
        preservedTargetSamples + correctedTargetSamples
      )
      manifest.faceSamples = deduplicatedFaceSamples(
        preservedFaceSamples + correctedFaceSamples
      )
      manifest.processedTimesMs = Array(
        Set(manifest.processedTimesMs + Array(windowTimes))
      ).sorted()

      for index in manifest.reviewIntervals.indices {
        let interval = manifest.reviewIntervals[index]
        if
          identityClosure.intervalIndices.contains(index) &&
          isIdentityReview(interval.reason) &&
          interval.startMs >= windowStartMs &&
          interval.endMs <= windowEndMs &&
          correction.timeMs >= interval.startMs &&
          correction.timeMs <= interval.endMs
        {
          manifest.reviewIntervals[index].resolved = true
        }
      }
      manifest.reviewIntervals = appendCorrectionReviewsPreservingOutside(
        existing: manifest.reviewIntervals,
        generated: reviewBuilder.intervals()
      )

      try checkCancellationBeforeCheckpoint(jobId: correction.jobId)
      let analysisURL = try manifestStore.writeCheckpoint(manifest)
      return FocusAnalysisResult(
        jobId: manifest.jobId,
        analysisUri: analysisURL.absoluteString,
        durationMs: manifest.durationMs,
        sampleFps: manifest.sampleFps,
        targetTrackId: manifest.targetTrackId,
        reviewIntervals: manifest.reviewIntervals
      )
    }
  }

  private func process(
    times: [Int],
    request: FocusAnalysisRequest,
    generator: AVAssetImageGenerator,
    totalFrames: Int,
    targetTracker: inout FocusTargetTracker,
    facePrivacyTracker: FocusFacePrivacyTracker,
    reviewBuilder: FocusReviewBuilder,
    processedTimes: inout Set<Int>,
    processedFrameCount: inout Int,
    manifest: inout FocusManifest,
    progress: @escaping ProgressHandler
  ) throws {
    for timeMs in times {
      if processedTimes.contains(timeMs) {
        if let sample = targetSample(at: timeMs, in: manifest) {
          targetTracker.restore(from: sample)
          facePrivacyTracker.restore(from: faceSamples(at: timeMs, in: manifest))
        }
        continue
      }

      try checkCancellationBeforeDecode(jobId: request.jobId)
      let image: CGImage
      do {
        image = try copyImage(generator: generator, timeMs: timeMs)
      } catch {
        throw FocusAnalyzerError.frameUndecodable
      }
      let observations = try detector.detect(in: image)
      let trackingResult = targetTracker.track(
        image: image,
        bodies: observations.bodies,
        timeMs: timeMs
      )
      manifest.targetSamples.append(trackingResult.sample)
      reviewBuilder.append(reasons: trackingResult.reviewReasons, timeMs: timeMs)
      let privacyResult = facePrivacyTracker.samples(
        faces: observations.faces,
        bodies: observations.bodies,
        targetSample: trackingResult.sample,
        timeMs: timeMs
      )
      manifest.faceSamples.append(contentsOf: privacyResult.samples)
      reviewBuilder.append(reasons: privacyResult.reviewReasons, timeMs: timeMs)

      processedTimes.insert(timeMs)
      processedFrameCount += 1
      manifest.processedTimesMs = processedTimes.sorted()
      if processedFrameCount % 50 == 0 {
        manifest.reviewIntervals = reviewBuilder.merge(
          manifest.reviewIntervals + reviewBuilder.intervals()
        )
        _ = try writeCheckpoint(manifest, jobId: request.jobId)
      }
      progress(FocusProgressEvent(
        jobId: request.jobId,
        processedFrames: processedFrameCount,
        totalFrames: totalFrames,
        durationMs: request.durationMs
      ))
    }
  }

  private func rebuildTargetSamples(
    times: [Int],
    generator: AVAssetImageGenerator,
    jobId: String,
    targetTracker: inout FocusTargetTracker,
    reviewBuilder: FocusReviewBuilder
  ) throws -> FocusCorrectionTargetPass {
    var targetSamples: [FocusTargetSample] = []
    var observationsByTime: [Int: FocusFrameObservations] = [:]
    for timeMs in times {
      try checkCancellationBeforeDecode(jobId: jobId)
      let image: CGImage
      do {
        image = try copyImage(generator: generator, timeMs: timeMs)
      } catch {
        throw FocusAnalyzerError.frameUndecodable
      }
      let observations = try detector.detect(in: image)
      observationsByTime[timeMs] = observations
      let trackingResult = targetTracker.track(
        image: image,
        bodies: observations.bodies,
        timeMs: timeMs
      )
      targetSamples.append(trackingResult.sample)
      reviewBuilder.append(reasons: trackingResult.reviewReasons, timeMs: timeMs)
    }
    return FocusCorrectionTargetPass(
      targetSamples: targetSamples,
      observationsByTime: observationsByTime
    )
  }

  private func rebuildPrivacySamples(
    times: [Int],
    observationsByTime: [Int: FocusFrameObservations],
    targetSamples: [FocusTargetSample],
    privacyTracker: FocusFacePrivacyTracker,
    reviewBuilder: FocusReviewBuilder
  ) throws -> [FocusFaceMaskSample] {
    let targetSamplesByTime = Dictionary(
      uniqueKeysWithValues: targetSamples.map { ($0.timeMs, $0) }
    )
    var faceSamples: [FocusFaceMaskSample] = []
    for timeMs in Set(times).sorted() {
      guard
        let observations = observationsByTime[timeMs],
        let targetSample = targetSamplesByTime[timeMs]
      else {
        throw FocusAnalyzerError.invalidRequest
      }
      let privacyResult = privacyTracker.samples(
        faces: observations.faces,
        bodies: observations.bodies,
        targetSample: targetSample,
        timeMs: timeMs
      )
      faceSamples.append(contentsOf: privacyResult.samples)
      reviewBuilder.append(reasons: privacyResult.reviewReasons, timeMs: timeMs)
    }
    return faceSamples
  }

  private func identityReviewClosure(
    intervals: [FocusReviewInterval],
    containing timeMs: Int
  ) -> FocusIdentityReviewClosure? {
    var intervalIndices = Set(intervals.indices.filter { index in
      let interval = intervals[index]
      return !interval.resolved &&
        isIdentityReview(interval.reason) &&
        timeMs >= interval.startMs &&
        timeMs <= interval.endMs
    })
    guard !intervalIndices.isEmpty else { return nil }

    var closureStartMs = intervalIndices.map { intervals[$0].startMs }.min() ?? timeMs
    var closureEndMs = intervalIndices.map { intervals[$0].endMs }.max() ?? timeMs
    var expanded: Bool
    repeat {
      expanded = false
      for index in intervals.indices where !intervalIndices.contains(index) {
        let interval = intervals[index]
        guard !interval.resolved, isIdentityReview(interval.reason) else { continue }
        let overlapsClosure = interval.startMs <= closureEndMs &&
          interval.endMs >= closureStartMs
        guard overlapsClosure else { continue }
        intervalIndices.insert(index)
        closureStartMs = min(closureStartMs, interval.startMs)
        closureEndMs = max(closureEndMs, interval.endMs)
        expanded = true
      }
    } while expanded

    return FocusIdentityReviewClosure(
      intervalIndices: intervalIndices,
      startMs: closureStartMs,
      endMs: closureEndMs
    )
  }

  private func latestFaceSamples(
    before timeMs: Int,
    in manifest: FocusManifest
  ) -> [FocusFaceMaskSample] {
    let earlierSamples = manifest.faceSamples.filter { $0.timeMs < timeMs }
    guard let latestTimeMs = earlierSamples.map(\.timeMs).max() else { return [] }
    return earlierSamples.filter { $0.timeMs == latestTimeMs }
  }

  private func remapFaceTrackIds(
    _ samples: [FocusFaceMaskSample],
    using trackIdMap: [String: String]
  ) -> [FocusFaceMaskSample] {
    samples.map { sample in
      FocusFaceMaskSample(
        trackId: sample.targetAssociation
          ? sample.trackId
          : (trackIdMap[sample.trackId] ?? sample.trackId),
        timeMs: sample.timeMs,
        bbox: sample.bbox,
        confidence: sample.confidence,
        targetAssociation: sample.targetAssociation
      )
    }
  }

  private func deduplicatedTargetSamples(
    _ samples: [FocusTargetSample]
  ) -> [FocusTargetSample] {
    var samplesByTime: [Int: FocusTargetSample] = [:]
    for sample in samples {
      samplesByTime[sample.timeMs] = sample
    }
    return samplesByTime.values.sorted { $0.timeMs < $1.timeMs }
  }

  private func deduplicatedFaceSamples(
    _ samples: [FocusFaceMaskSample]
  ) -> [FocusFaceMaskSample] {
    var samplesByKey: [FocusFaceSampleKey: FocusFaceMaskSample] = [:]
    for sample in samples {
      let key = FocusFaceSampleKey(
        timeMs: sample.timeMs,
        trackId: sample.trackId,
        targetAssociation: sample.targetAssociation
      )
      samplesByKey[key] = sample
    }
    return samplesByKey.values.sorted { left, right in
      left.timeMs < right.timeMs ||
        (left.timeMs == right.timeMs && left.trackId < right.trackId)
    }
  }

  private func appendCorrectionReviewsPreservingOutside(
    existing: [FocusReviewInterval],
    generated: [FocusReviewInterval]
  ) -> [FocusReviewInterval] {
    var combined = existing
    var usedIds = Set(existing.map(\.id))
    for generatedInterval in generated {
      let alreadyCovered = combined.contains { interval in
        !interval.resolved &&
          interval.reason.rawValue == generatedInterval.reason.rawValue &&
          interval.startMs <= generatedInterval.startMs &&
          interval.endMs >= generatedInterval.endMs
      }
      guard !alreadyCovered else { continue }

      var uniqueId = generatedInterval.id
      var suffix = 1
      while usedIds.contains(uniqueId) {
        uniqueId = "\(generatedInterval.id)-correction-\(suffix)"
        suffix += 1
      }
      usedIds.insert(uniqueId)
      combined.append(FocusReviewInterval(
        id: uniqueId,
        startMs: generatedInterval.startMs,
        endMs: generatedInterval.endMs,
        reason: generatedInterval.reason,
        resolved: generatedInterval.resolved,
        mandatory: generatedInterval.mandatory
      ))
    }
    return combined.sorted { left, right in
      left.startMs < right.startMs ||
        (left.startMs == right.startMs && left.endMs < right.endMs)
    }
  }

  private func newManifest(
    request: FocusAnalysisRequest,
    dimensions: (width: Int, height: Int),
    targetTrackId: String,
    initialBody: FocusBodyObservation,
    observations: FocusFrameObservations,
    sampleIntervalMs: Int
  ) -> FocusManifest {
    let initialTargetSample = FocusTargetSample(
      timeMs: request.targetTimestampMs,
      bbox: initialBody.bbox,
      confidence: initialBody.confidence,
      state: .new
    )
    let facePrivacyTracker = FocusFacePrivacyTracker()
    let privacyResult = facePrivacyTracker.samples(
      faces: observations.faces,
      bodies: observations.bodies,
      targetSample: initialTargetSample,
      timeMs: request.targetTimestampMs
    )
    let reviewBuilder = FocusReviewBuilder(sampleIntervalMs: sampleIntervalMs)
    reviewBuilder.append(
      reasons: privacyResult.reviewReasons,
      timeMs: request.targetTimestampMs
    )
    return FocusManifest(
      version: 1,
      jobId: request.jobId,
      sourceUri: request.uri,
      durationMs: request.durationMs,
      sampleFps: request.sampleFps,
      sourceWidth: dimensions.width,
      sourceHeight: dimensions.height,
      targetTrackId: targetTrackId,
      checkpointMetadata: FocusCheckpointMetadata(request: request),
      processedTimesMs: [],
      targetSamples: [initialTargetSample],
      faceSamples: privacyResult.samples,
      reviewIntervals: reviewBuilder.intervals()
    )
  }

  private func sampleTimes(
    from start: Double,
    through boundary: Int,
    step: Double,
    ascending: Bool
  ) -> [Int] {
    guard step > 0.0 else { return [] }
    var times: [Int] = []
    var cursor = start
    if ascending {
      while cursor <= Double(boundary) {
        times.append(Int(cursor.rounded()))
        cursor += step
      }
    } else {
      while cursor >= Double(boundary) {
        times.append(Int(cursor.rounded()))
        cursor -= step
      }
    }
    if times.last != boundary {
      times.append(boundary)
    }
    var seen = Set<Int>()
    return times.filter { seen.insert($0).inserted }
  }

  private func copyImage(generator: AVAssetImageGenerator, timeMs: Int) throws -> CGImage {
    let time = CMTime(seconds: Double(timeMs) / 1_000.0, preferredTimescale: 600)
    var actualTime = CMTime.invalid
    return try generator.copyCGImage(at: time, actualTime: &actualTime)
  }

  private func actualDurationMilliseconds(asset: AVAsset) throws -> Int {
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0.0 else {
      throw FocusAnalyzerError.invalidMediaDuration
    }
    guard durationSeconds <= 600.0 else {
      throw FocusAnalyzerError.videoTooLong
    }

    let durationMilliseconds = (durationSeconds * 1_000.0).rounded(.toNearestOrAwayFromZero)
    guard
      durationMilliseconds.isFinite,
      durationMilliseconds >= 1.0,
      durationMilliseconds <= 600_000.0
    else {
      throw FocusAnalyzerError.invalidMediaDuration
    }
    return Int(durationMilliseconds)
  }

  private func sourceDimensions(
    asset: AVAsset,
    fallbackImage: CGImage
  ) -> (width: Int, height: Int) {
    guard let track = asset.tracks(withMediaType: .video).first else {
      return (fallbackImage.width, fallbackImage.height)
    }
    let orientedSize = track.naturalSize.applying(track.preferredTransform)
    let width = Int(abs(orientedSize.width).rounded())
    let height = Int(abs(orientedSize.height).rounded())
    guard width > 0, height > 0 else {
      return (fallbackImage.width, fallbackImage.height)
    }
    return (width, height)
  }

  private func sampleIntervalMilliseconds(sampleFps: Double) -> Int {
    Int((1_000.0 / sampleFps).rounded())
  }

  private func targetSample(at timeMs: Int, in manifest: FocusManifest) -> FocusTargetSample? {
    manifest.targetSamples.first { $0.timeMs == timeMs }
  }

  private func faceSamples(at timeMs: Int, in manifest: FocusManifest) -> [FocusFaceMaskSample] {
    manifest.faceSamples.filter { $0.timeMs == timeMs }
  }

  private func isIdentityReview(_ reason: FocusReviewReason) -> Bool {
    reason == .targetLost || reason == .identityUncertain
  }

  private func localSourceURL(uri: String) throws -> URL {
    if let url = URL(string: uri), url.isFileURL {
      return url
    }
    if !uri.contains("://") {
      return URL(fileURLWithPath: uri)
    }
    throw FocusAnalyzerError.nonLocalSource
  }

  private func checkCancellationBeforeDecode(jobId: String) throws {
    if jobRegistry.isCancelled(jobId: jobId) {
      throw FocusAnalyzerError.cancelled
    }
  }

  private func checkCancellationBeforeCheckpoint(jobId: String) throws {
    if jobRegistry.isCancelled(jobId: jobId) {
      throw FocusAnalyzerError.cancelled
    }
  }

  private func writeCheckpoint(_ manifest: FocusManifest, jobId: String) throws -> URL {
    try jobRegistry.withJobIOLock(jobId: jobId) {
      try checkCancellationBeforeCheckpoint(jobId: jobId)
      return try manifestStore.writeCheckpoint(manifest)
    }
  }
}
