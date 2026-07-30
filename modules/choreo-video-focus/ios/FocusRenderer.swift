import AVFoundation
import CoreImage
import Foundation
import Vision

struct FocusExportRequest {
  let jobId: String
  let uri: String
  let analysisUri: String
  let aspectRatio: String
  let maxLongEdge: Int
  let anonymization: String
  let preserveAudio: Bool

  init(dictionary: [String: Any]) throws {
    guard
      let jobId = dictionary["jobId"] as? String,
      FocusAnalysisRequest.isValidJobId(jobId),
      let uri = dictionary["uri"] as? String,
      let analysisUri = dictionary["analysisUri"] as? String,
      let aspectRatio = dictionary["aspectRatio"] as? String,
      let maxLongEdge = (dictionary["maxLongEdge"] as? NSNumber)?.intValue,
      let anonymization = dictionary["anonymization"] as? String,
      let preserveAudio = dictionary["preserveAudio"] as? Bool,
      aspectRatio == "source" || aspectRatio == "9:16",
      maxLongEdge == 2560,
      anonymization == "mosaic",
      preserveAudio == true
    else {
      throw FocusRendererError.invalidRequest
    }

    guard Self.localURL(uri) != nil, let analysisURL = URL(string: analysisUri), analysisURL.isFileURL else {
      throw FocusRendererError.invalidRequest
    }

    self.jobId = jobId
    self.uri = uri
    self.analysisUri = analysisUri
    self.aspectRatio = aspectRatio
    self.maxLongEdge = maxLongEdge
    self.anonymization = anonymization
    self.preserveAudio = preserveAudio
  }

  static func localURL(_ uri: String) -> URL? {
    if let url = URL(string: uri), url.isFileURL { return url }
    if !uri.contains("://") { return URL(fileURLWithPath: uri) }
    return nil
  }
}

struct FocusExportResult {
  let uri: String
  let width: Int
  let height: Int
  let durationMs: Int

  var dictionary: [String: Any] {
    ["uri": uri, "width": width, "height": height, "durationMs": durationMs]
  }
}

struct FocusExportProgressEvent {
  let jobId: String
  let processedMs: Int
  let durationMs: Int

  var dictionary: [String: Any] {
    ["jobId": jobId, "phase": "export", "processedMs": processedMs, "durationMs": durationMs]
  }
}

final class FocusRenderer {
  private let manifestStore: FocusManifestStore
  private let jobRegistry: FocusJobRegistry
  private let fileManager: FileManager
  private let compositor = FocusFrameCompositor()
  private let ciContext = CIContext()
  private let maximumFaceSafetyDimension = 720

  init(
    manifestStore: FocusManifestStore,
    jobRegistry: FocusJobRegistry,
    fileManager: FileManager = .default
  ) {
    self.manifestStore = manifestStore
    self.jobRegistry = jobRegistry
    self.fileManager = fileManager
  }

  func export(
    dictionary: [String: Any],
    progress: @escaping (FocusExportProgressEvent) -> Void
  ) throws -> FocusExportResult {
    let request = try FocusExportRequest(dictionary: dictionary)
    try jobRegistry.begin(jobId: request.jobId)
    defer { jobRegistry.finish(jobId: request.jobId) }

    return try jobRegistry.withJobIOLock(jobId: request.jobId) {
      try exportOwned(request: request, progress: progress)
    }
  }

  private func exportOwned(
    request: FocusExportRequest,
    progress: @escaping (FocusExportProgressEvent) -> Void
  ) throws -> FocusExportResult {
    let manifest = try validatedManifest(for: request)
    let sourceURL = try sourceURL(for: request, manifest: manifest)
    let asset = AVURLAsset(url: sourceURL)
    guard let videoTrack = asset.tracks(withMediaType: .video).first else {
      throw FocusRendererError.invalidMedia
    }

    let sourceSize = orientedSize(videoTrack)
    let actualWidth = Int(sourceSize.width.rounded(.toNearestOrAwayFromZero))
    let actualHeight = Int(sourceSize.height.rounded(.toNearestOrAwayFromZero))
    let outputSize = try Self.outputSize(
      sourceWidth: Int(sourceSize.width.rounded()),
      sourceHeight: Int(sourceSize.height.rounded()),
      aspectRatio: request.aspectRatio,
      maxLongEdge: request.maxLongEdge
    )
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0.0, durationSeconds <= 600.0 else {
      throw FocusRendererError.invalidMedia
    }
    let durationMs = Int((durationSeconds * 1_000.0).rounded(.toNearestOrAwayFromZero))
    guard
      durationMs == manifest.durationMs,
      actualWidth == manifest.sourceWidth,
      actualHeight == manifest.sourceHeight,
      max(actualWidth, actualHeight) <= 4096
    else {
      throw FocusRendererError.mediaChanged
    }

    let partialURL = try manifestStore.partialExportURL(jobId: request.jobId)
    let finalURL = try manifestStore.finalExportURL(jobId: request.jobId)
    try fileManager.createDirectory(at: partialURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try fileManager.createDirectory(at: finalURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    if fileManager.fileExists(atPath: partialURL.path) {
      try fileManager.removeItem(at: partialURL)
    }

    var completed = false
    defer {
      if !completed, fileManager.fileExists(atPath: partialURL.path) {
        try? fileManager.removeItem(at: partialURL)
      }
    }

    let reader = try AVAssetReader(asset: asset)
    let videoComposition = makeVideoComposition(track: videoTrack, renderSize: sourceSize)
    let videoOutput = AVAssetReaderVideoCompositionOutput(
      videoTracks: [videoTrack],
      videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    )
    videoOutput.videoComposition = videoComposition
    reader.add(videoOutput)

    let writer = try AVAssetWriter(outputURL: partialURL, fileType: .mp4)
    let videoWriterInput = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: outputSize.width,
        AVVideoHeightKey: outputSize.height,
      ]
    )
    videoWriterInput.expectsMediaDataInRealTime = false
    let pixelBufferAdaptor = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: videoWriterInput,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: outputSize.width,
        kCVPixelBufferHeightKey as String: outputSize.height,
      ]
    )
    writer.add(videoWriterInput)

    let audioOutput: AVAssetReaderTrackOutput?
    let audioWriterInput: AVAssetWriterInput?
    if let audioTrack = asset.tracks(withMediaType: .audio).first {
      let configuredAudioOutput = AVAssetReaderTrackOutput(track: audioTrack, outputSettings: nil)
      configuredAudioOutput.alwaysCopiesSampleData = false
      reader.add(configuredAudioOutput)
      let configuredAudioWriterInput = AVAssetWriterInput(mediaType: .audio, outputSettings: nil)
      configuredAudioWriterInput.expectsMediaDataInRealTime = false
      writer.add(configuredAudioWriterInput)
      audioOutput = configuredAudioOutput
      audioWriterInput = configuredAudioWriterInput
    } else {
      audioOutput = nil
      audioWriterInput = nil
    }

    guard reader.startReading(), writer.startWriting() else {
      throw FocusRendererError.pipelineStartFailed
    }
    writer.startSession(atSourceTime: .zero)

    var lastProgressMs = -250
    var nextVideoSample = videoOutput.copyNextSampleBuffer()
    var nextAudioSample = audioOutput?.copyNextSampleBuffer()
    while nextVideoSample != nil || nextAudioSample != nil {
      let writeVideo = nextVideoSample.map { videoSample in
        nextAudioSample.map { CMSampleBufferGetPresentationTimeStamp(videoSample) <= CMSampleBufferGetPresentationTimeStamp($0) } ?? true
      } ?? false
      if writeVideo, let sampleBuffer = nextVideoSample {
        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { throw FocusRendererError.invalidMedia }
        let timestamp = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let timestampMs = max(0, Int((CMTimeGetSeconds(timestamp) * 1_000.0).rounded(.toNearestOrAwayFromZero)))
        let rendered = try renderFrame(imageBuffer: imageBuffer, timestampMs: timestampMs, manifest: manifest, outputSize: outputSize, aspectRatio: request.aspectRatio)
        guard let outputBuffer = pixelBufferAdaptor.pixelBufferPool.flatMap({
          var buffer: CVPixelBuffer?
          return CVPixelBufferPoolCreatePixelBuffer(nil, $0, &buffer) == kCVReturnSuccess ? buffer : nil
        }) else { throw FocusRendererError.pixelBufferUnavailable }
        ciContext.render(rendered.image, to: outputBuffer, bounds: CGRect(x: 0, y: 0, width: outputSize.width, height: outputSize.height), colorSpace: CGColorSpaceCreateDeviceRGB())
        try waitUntilReady(videoWriterInput, reader: reader, writer: writer, jobId: request.jobId)
        guard !jobRegistry.isCancelled(jobId: request.jobId) else { throw FocusRendererError.cancelled }
        guard pixelBufferAdaptor.append(outputBuffer, withPresentationTime: timestamp) else { throw FocusRendererError.videoAppendFailed }
        let processedMs = min(timestampMs, durationMs)
        if processedMs - lastProgressMs >= 250 {
          progress(FocusExportProgressEvent(jobId: request.jobId, processedMs: processedMs, durationMs: durationMs))
          lastProgressMs = processedMs
        }
        nextVideoSample = videoOutput.copyNextSampleBuffer()
      } else if let audioSampleBuffer = nextAudioSample, let audioWriterInput {
        try waitUntilReady(audioWriterInput, reader: reader, writer: writer, jobId: request.jobId)
        guard !jobRegistry.isCancelled(jobId: request.jobId) else { throw FocusRendererError.cancelled }
        guard audioWriterInput.append(audioSampleBuffer) else { throw FocusRendererError.audioAppendFailed }
        nextAudioSample = audioOutput?.copyNextSampleBuffer()
      }
    }
    videoWriterInput.markAsFinished()
    audioWriterInput?.markAsFinished()
    guard reader.status == .completed else { throw FocusRendererError.readFailed }

    guard !jobRegistry.isCancelled(jobId: request.jobId) else {
      throw FocusRendererError.cancelled
    }
    let finishSemaphore = DispatchSemaphore(value: 0)
    writer.finishWriting { finishSemaphore.signal() }
    finishSemaphore.wait()
    guard writer.status == .completed else { throw FocusRendererError.writeFailed }
    guard !jobRegistry.isCancelled(jobId: request.jobId) else {
      throw FocusRendererError.cancelled
    }
    if fileManager.fileExists(atPath: finalURL.path) {
      _ = try fileManager.replaceItemAt(finalURL, withItemAt: partialURL)
    } else {
      try fileManager.moveItem(at: partialURL, to: finalURL)
    }
    completed = true
    progress(FocusExportProgressEvent(jobId: request.jobId, processedMs: durationMs, durationMs: durationMs))
    return FocusExportResult(uri: finalURL.absoluteString, width: outputSize.width, height: outputSize.height, durationMs: durationMs)
  }

  func deleteJob(dictionary: [String: Any]) throws {
    guard
      let jobId = dictionary["jobId"] as? String,
      FocusAnalysisRequest.isValidJobId(jobId),
      let analysisUri = dictionary["analysisUri"] as? String,
      let analysisURL = URL(string: analysisUri),
      analysisURL.isFileURL
    else {
      throw FocusRendererError.invalidRequest
    }
    let expectedAnalysisURL = try manifestStore.manifestURL(jobId: jobId)
    guard analysisURL.resolvingSymlinksInPath().standardizedFileURL == expectedAnalysisURL.resolvingSymlinksInPath().standardizedFileURL else {
      throw FocusRendererError.invalidRequest
    }
    let outputURL = try (dictionary["outputUri"] as? String).map { outputUri -> URL in
      guard let url = URL(string: outputUri), url.isFileURL else { throw FocusRendererError.invalidRequest }
      return url
    }
    try jobRegistry.withJobIOLock(jobId: jobId) {
      try manifestStore.deleteJobArtifacts(jobId: jobId, outputURL: outputURL)
    }
  }

  static func outputSize(
    sourceWidth: Int,
    sourceHeight: Int,
    aspectRatio: String,
    maxLongEdge: Int
  ) throws -> CGSize {
    guard sourceWidth > 0, sourceHeight > 0, maxLongEdge == 2560 else {
      throw FocusRendererError.invalidRequest
    }
    let sourceLongEdge = max(sourceWidth, sourceHeight)
    let scale = min(1.0, Double(maxLongEdge) / Double(sourceLongEdge))
    let rawWidth: Double
    let rawHeight: Double
    if aspectRatio == "source" {
      rawWidth = Double(sourceWidth) * scale
      rawHeight = Double(sourceHeight) * scale
    } else if aspectRatio == "9:16" {
      let maximumUnit = min(sourceWidth / 9, sourceHeight / 16, maxLongEdge / 16, 1440 / 9)
      let portraitUnit = maximumUnit - maximumUnit % 2
      guard portraitUnit >= 2 else { throw FocusRendererError.invalidOutputSize }
      let width = portraitUnit * 9
      let height = portraitUnit * 16
      guard width > 0, height > 0, width % 2 == 0, height % 2 == 0 else {
        throw FocusRendererError.invalidOutputSize
      }
      return CGSize(width: width, height: height)
    } else {
      throw FocusRendererError.invalidRequest
    }
    let width = Int(rawWidth.rounded(.down)) - Int(rawWidth.rounded(.down)) % 2
    let height = Int(rawHeight.rounded(.down)) - Int(rawHeight.rounded(.down)) % 2
    guard width > 0, height > 0, width % 2 == 0, height % 2 == 0 else {
      throw FocusRendererError.invalidOutputSize
    }
    guard max(width, height) <= 2560 else { throw FocusRendererError.invalidOutputSize }
    guard aspectRatio != "9:16" || (width <= 1440 && height <= 2560) else {
      throw FocusRendererError.invalidOutputSize
    }
    return CGSize(width: width, height: height)
  }

  private func validatedManifest(for request: FocusExportRequest) throws -> FocusManifest {
    guard let manifest = try manifestStore.loadCheckpoint(jobId: request.jobId) else {
      throw FocusRendererError.invalidRequest
    }
    guard manifest.jobId == request.jobId else { throw FocusRendererError.invalidRequest }
    guard let analysisURL = URL(string: request.analysisUri) else { throw FocusRendererError.invalidRequest }
    let expectedURL = try manifestStore.manifestURL(jobId: request.jobId)
    guard analysisURL.resolvingSymlinksInPath().standardizedFileURL == expectedURL.resolvingSymlinksInPath().standardizedFileURL else {
      throw FocusRendererError.invalidRequest
    }
    guard !manifest.reviewIntervals.contains { !$0.resolved && $0.mandatory } else {
      throw FocusRendererError.mandatoryReviewUnresolved
    }
    return manifest
  }

  private func sourceURL(for request: FocusExportRequest, manifest: FocusManifest) throws -> URL {
    guard let requestURL = FocusExportRequest.localURL(request.uri), let manifestURL = FocusExportRequest.localURL(manifest.sourceUri) else {
      throw FocusRendererError.invalidRequest
    }
    let normalizedRequest = requestURL.resolvingSymlinksInPath().standardizedFileURL
    let normalizedManifest = manifestURL.resolvingSymlinksInPath().standardizedFileURL
    guard normalizedRequest == normalizedManifest else { throw FocusRendererError.invalidRequest }
    return normalizedRequest
  }

  private func makeVideoComposition(track: AVAssetTrack, renderSize: CGSize) -> AVMutableVideoComposition {
    let instruction = AVMutableVideoCompositionInstruction()
    instruction.timeRange = CMTimeRange(start: .zero, duration: track.asset?.duration ?? .zero)
    let layerInstruction = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
    layerInstruction.setTransform(track.preferredTransform, at: .zero)
    instruction.layerInstructions = [layerInstruction]
    let composition = AVMutableVideoComposition()
    composition.instructions = [instruction]
    composition.renderSize = renderSize
    composition.frameDuration = CMTime(value: 1, timescale: max(track.nominalFrameRate > 0 ? Int32(track.nominalFrameRate.rounded()) : 30, 1))
    return composition
  }

  private func orientedSize(_ track: AVAssetTrack) -> CGSize {
    let transformed = track.naturalSize.applying(track.preferredTransform)
    return CGSize(width: abs(transformed.width), height: abs(transformed.height))
  }

  private func renderFrame(
    imageBuffer: CVPixelBuffer,
    timestampMs: Int,
    manifest: FocusManifest,
    outputSize: CGSize,
    aspectRatio: String
  ) throws -> FocusFrameCompositor.Output {
    let orientedImage = CIImage(cvPixelBuffer: imageBuffer)
    guard let targetSample = manifest.targetSamples.filter({ $0.timeMs <= timestampMs }).max(by: { $0.timeMs < $1.timeMs }) else {
      throw FocusRendererError.invalidRequest
    }
    let crops = try FocusCropPlanner.plan(
      targetSamples: manifest.targetSamples.filter { $0.timeMs <= timestampMs },
      sourceWidth: Double(manifest.sourceWidth),
      sourceHeight: Double(manifest.sourceHeight),
      aspectRatio: aspectRatio
    )
    guard let crop = crops.last else { throw FocusRendererError.invalidRequest }
    let mandatoryReviewOverlaps = manifest.reviewIntervals.contains {
      $0.mandatory && !$0.resolved && timestampMs >= $0.startMs && timestampMs <= $0.endMs
    }
    let existingMasks = manifest.faceSamples
      .filter { $0.timeMs == timestampMs }
      .map { sample -> (trackId: String, normalizedRect: CGRect, targetAssociated: Bool, targetSafe: Bool) in
        let rect = CGRect(x: sample.bbox.x1, y: sample.bbox.y1, width: sample.bbox.x2 - sample.bbox.x1, height: sample.bbox.y2 - sample.bbox.y1)
        return (sample.trackId, rect, targetAssociated: sample.targetAssociation, targetSafe: false)
      }
    let faceMaskRects = try faceSafetyMasks(
      orientedImage: orientedImage,
      existingMasks: existingMasks,
      target: targetSample.bbox,
      mandatoryReviewOverlaps: mandatoryReviewOverlaps
    )
    return try compositor.render(FocusFrameCompositor.Input(
      orientedImage: orientedImage,
      sourceExtent: orientedImage.extent,
      normalizedCropRect: crop.normalizedCrop,
      faceMaskRects: faceMaskRects,
      outputWidth: Int(outputSize.width),
      outputHeight: Int(outputSize.height)
    ))
  }

  private func faceSafetyMasks(
    orientedImage: CIImage,
    existingMasks: [(trackId: String, normalizedRect: CGRect, targetAssociated: Bool, targetSafe: Bool)],
    target: FocusBBox,
    mandatoryReviewOverlaps: Bool
  ) throws -> [(trackId: String, normalizedRect: CGRect, targetSafe: Bool)] {
    let longestEdge = max(orientedImage.extent.width, orientedImage.extent.height)
    let scale = min(1.0, CGFloat(maximumFaceSafetyDimension) / max(longestEdge, 1.0))
    let derivative = scale < 1.0 ? orientedImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) : orientedImage
    guard let cgImage = ciContext.createCGImage(derivative, from: derivative.extent) else {
      throw FocusRendererError.faceSafetyFailed
    }
    let faceRequest = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([faceRequest])
    let observations = faceRequest.results ?? []
    let targetCandidateIndexes = observations.enumerated().compactMap { index, observation in
      let visionRect = observation.boundingBox
      let rect = CGRect(
        x: visionRect.origin.x,
        y: 1.0 - visionRect.origin.y - visionRect.height,
        width: visionRect.width,
        height: visionRect.height
      )
      return isInsideTargetUpperRegion(rect, target: target) ? index : nil
    }
    let unambiguousTargetFace = !mandatoryReviewOverlaps && targetCandidateIndexes.count == 1
    var masks = existingMasks
    for (index, observation) in observations.enumerated() {
      let visionRect = observation.boundingBox
      let rect = expandedFaceRect(CGRect(
        x: visionRect.origin.x,
        y: 1.0 - visionRect.origin.y - visionRect.height,
        width: visionRect.width,
        height: visionRect.height
      ))
      let targetSafe = unambiguousTargetFace && targetCandidateIndexes.contains(index)
      if targetSafe, let existingIndex = masks.firstIndex(where: { $0.targetAssociated && matchingTargetAssociatedMask($0.normalizedRect, face: rect) }) {
        masks[existingIndex] = (
          masks[existingIndex].trackId,
          masks[existingIndex].normalizedRect,
          masks[existingIndex].targetAssociated,
          true
        )
        continue
      }
      let alreadyCovered = masks.contains { !$0.targetSafe && $0.normalizedRect.contains(CGPoint(x: rect.midX, y: rect.midY)) }
      if !alreadyCovered {
        masks.append(("export-face-\(index)", rect, targetAssociated: false, targetSafe: targetSafe))
      }
    }
    return masks.map { (trackId: $0.trackId, normalizedRect: $0.normalizedRect, targetSafe: $0.targetSafe) }
  }

  private func matchingTargetAssociatedMask(_ mask: CGRect, face: CGRect) -> Bool {
    let intersection = mask.intersection(face)
    let overlap = intersection.width * intersection.height
    let faceArea = face.width * face.height
    return faceArea > 0.0 && overlap / faceArea >= 0.5
  }

  private func expandedFaceRect(_ rect: CGRect) -> CGRect {
    let horizontalExpansion = rect.width * 0.30
    let verticalExpansion = rect.height * 0.30
    let expanded = rect.insetBy(dx: -horizontalExpansion, dy: -verticalExpansion)
    return expanded.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
  }

  private func isInsideTargetUpperRegion(_ face: CGRect, target: FocusBBox) -> Bool {
    let upperTargetBoundary = target.y1 + (target.y2 - target.y1) * 0.45
    return face.midX >= target.x1 && face.midX <= target.x2 && face.midY >= target.y1 && face.midY <= upperTargetBoundary
  }

  private func waitUntilReady(
    _ input: AVAssetWriterInput,
    reader: AVAssetReader,
    writer: AVAssetWriter,
    jobId: String
  ) throws {
    while !input.isReadyForMoreMediaData {
      guard !jobRegistry.isCancelled(jobId: jobId) else { throw FocusRendererError.cancelled }
      guard reader.status != .failed, reader.status != .cancelled else { throw FocusRendererError.readFailed }
      guard writer.status != .failed, writer.status != .cancelled else { throw FocusRendererError.writeFailed }
      Thread.sleep(forTimeInterval: 0.002)
    }
    guard !jobRegistry.isCancelled(jobId: jobId) else { throw FocusRendererError.cancelled }
    guard reader.status != .failed, reader.status != .cancelled else { throw FocusRendererError.readFailed }
    guard writer.status != .failed, writer.status != .cancelled else { throw FocusRendererError.writeFailed }
  }
}

enum FocusRendererError: Error, LocalizedError {
  case invalidRequest
  case invalidMedia
  case mediaChanged
  case invalidOutputSize
  case pipelineStartFailed
  case pixelBufferUnavailable
  case videoAppendFailed
  case audioAppendFailed
  case readFailed
  case writeFailed
  case faceSafetyFailed
  case mandatoryReviewUnresolved
  case cancelled

  var errorDescription: String? {
    switch self {
    case .invalidRequest: return "invalid_export_request"
    case .invalidMedia: return "invalid_export_media"
    case .mediaChanged: return "export_media_changed"
    case .invalidOutputSize: return "invalid_export_size"
    case .pipelineStartFailed: return "export_pipeline_start_failed"
    case .pixelBufferUnavailable: return "export_pixel_buffer_unavailable"
    case .videoAppendFailed: return "export_video_append_failed"
    case .audioAppendFailed: return "export_audio_append_failed"
    case .readFailed: return "export_read_failed"
    case .writeFailed: return "export_write_failed"
    case .faceSafetyFailed: return "export_face_safety_failed"
    case .mandatoryReviewUnresolved: return "mandatory_review_unresolved"
    case .cancelled: return "cancelled"
    }
  }
}
