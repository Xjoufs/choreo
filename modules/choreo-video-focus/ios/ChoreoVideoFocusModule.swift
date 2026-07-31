import AVFoundation
import CoreGraphics
import CoreImage
import ExpoModulesCore
import Foundation
import ImageIO

public class ChoreoVideoFocusModule: Module {
  private let jobRegistry = FocusJobRegistry()
  private let manifestStore = FocusManifestStore()
  private let privacyGuard = FocusFramePrivacyGuard()
  private lazy var analyzer = FocusAnalyzer(
    detector: FocusVisionDetector(),
    manifestStore: manifestStore,
    jobRegistry: jobRegistry
  )
  private lazy var renderer = FocusRenderer(
    manifestStore: manifestStore,
    jobRegistry: jobRegistry
  )

  public func definition() -> ModuleDefinition {
    Name("ChoreoVideoFocus")
    Events("onProgress")

    AsyncFunction("getCapabilities") { () -> [String: Any] in
      [
        "platform": "ios",
        "engine": "apple-vision-2d",
        "maxDurationSeconds": 600,
        "maxInputLongEdge": 4096,
        "maxOutputLongEdge": 2560,
        "aspectRatios": ["source", "9:16"],
        "processingLocation": "on-device"
      ]
    }

    AsyncFunction("analyzeVideo") { (request: [String: Any]) -> [String: Any] in
      let result = try self.analyzer.analyze(dictionary: request) { event in
        self.sendEvent("onProgress", event.dictionary)
      }
      return result.dictionary
    }

    AsyncFunction("applyTargetCorrection") { (request: [String: Any]) -> [String: Any] in
      let result = try self.analyzer.applyTargetCorrection(dictionary: request)
      return result.dictionary
    }

    AsyncFunction("exportVideo") { (request: [String: Any]) -> [String: Any] in
      try self.renderer.export(dictionary: request) { event in
        self.sendEvent("onProgress", event.dictionary)
      }.dictionary
    }

    AsyncFunction("deleteJob") { (request: [String: Any]) throws -> Void in
      try self.renderer.deleteJob(dictionary: request)
    }

    AsyncFunction("cancelJob") { (request: [String: Any]) throws -> Void in
      guard
        let jobId = request["jobId"] as? String,
        FocusAnalysisRequest.isValidJobId(jobId)
      else {
        throw FocusAnalyzerError.invalidRequest
      }
      self.jobRegistry.cancel(jobId: jobId)
      try self.jobRegistry.withJobIOLock(jobId: jobId) {
        try self.manifestStore.removeTransientOutputs(jobId: jobId)
      }
    }

    AsyncFunction("renderPreviewFrame") { (request: [String: Any]) -> [String: Any] in
      // ── Validate request ──
      guard
        let jobId = request["jobId"] as? String,
        FocusAnalysisRequest.isValidJobId(jobId),
        let uri = request["uri"] as? String,
        !uri.isEmpty,
        let analysisUri = request["analysisUri"] as? String,
        let analysisURL = URL(string: analysisUri),
        analysisURL.isFileURL,
        let timeValue = (request["timeMs"] as? NSNumber)?.doubleValue,
        timeValue.isFinite,
        timeValue >= 0.0,
        timeValue <= 600_000.0,
        let aspectRatio = request["aspectRatio"] as? String,
        aspectRatio == "source" || aspectRatio == "9:16"
      else {
        throw FocusAnalyzerError.invalidRequest
      }

      let timeMs = Int(timeValue.rounded())

      // ── Load and verify manifest ──
      guard var manifest = try self.manifestStore.loadCheckpoint(jobId: jobId) else {
        throw FocusAnalyzerError.invalidRequest
      }

      // Verify manifest matches job and analysis URI
      let expectedAnalysisURL = try self.manifestStore.manifestURL(jobId: jobId)
      guard
        analysisURL.standardizedFileURL == expectedAnalysisURL.standardizedFileURL,
        manifest.jobId == jobId
      else {
        throw FocusAnalyzerError.invalidRequest
      }

      // Verify source URI matches manifest (prevent cross-video requests)
      let sourceURL: URL
      if let url = URL(string: uri), url.isFileURL {
        sourceURL = url
      } else if !uri.contains("://") {
        sourceURL = URL(fileURLWithPath: uri)
      } else {
        throw FocusAnalyzerError.nonLocalSource
      }
      // Normalized comparison: resolve symlinks and standardize path
      let normalizedSource = sourceURL.resolvingSymlinksInPath().standardizedFileURL
      let manifestSourceURL: URL = {
        if let u = URL(string: manifest.sourceUri), u.isFileURL { return u.resolvingSymlinksInPath().standardizedFileURL }
        if !manifest.sourceUri.contains("://") { return URL(fileURLWithPath: manifest.sourceUri).resolvingSymlinksInPath().standardizedFileURL }
        return URL(fileURLWithPath: "/invalid") // will fail equality check below
      }()
      guard normalizedSource == manifestSourceURL else {
        throw FocusAnalyzerError.nonLocalSource
      }

      // ── Decode one oriented frame ──
      let asset = AVURLAsset(url: sourceURL)
      let generator = AVAssetImageGenerator(asset: asset)
      generator.maximumSize = CGSize(width: 1280, height: 720)
      generator.appliesPreferredTrackTransform = true
      generator.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
      generator.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)

      let cmTime = CMTime(value: CMTimeValue(timeMs), timescale: 1000)
      var actualTime = CMTime.zero
      let cgImage: CGImage
      do {
        cgImage = try generator.copyCGImage(at: cmTime, actualTime: &actualTime)
      } catch {
        throw FocusAnalyzerError.frameUndecodable
      }

      let actualTimeSeconds = CMTimeGetSeconds(actualTime)
      guard actualTimeSeconds.isFinite,
            actualTimeSeconds >= 0.0,
            actualTimeSeconds <= 600.0
      else {
        throw FocusAnalyzerError.frameUndecodable
      }
      let actualTimeMs = Int((actualTimeSeconds * 1000).rounded(.toNearestOrAwayFromZero))

      let orientedImage = CIImage(cgImage: cgImage)
      let imageExtent = orientedImage.extent
      let sourceWidth = Double(manifest.sourceWidth)
      let sourceHeight = Double(manifest.sourceHeight)

      // ── Plan crop through the selected preview time ──
      // Collect all target samples up to and including the actual decoded frame time
      let samplesThroughTime = manifest.targetSamples.filter { $0.timeMs <= actualTimeMs }
      guard !samplesThroughTime.isEmpty else {
        throw FocusAnalyzerError.invalidRequest
      }
      let crops = try FocusCropPlanner.plan(
        targetSamples: samplesThroughTime,
        sourceWidth: sourceWidth,
        sourceHeight: sourceHeight,
        aspectRatio: aspectRatio
      )
      guard let crop = crops.last else {
        throw FocusAnalyzerError.invalidRequest
      }
      guard let targetSample = samplesThroughTime.last else {
        throw FocusAnalyzerError.invalidRequest
      }

      // ── Select nearest safe face-mask sample set using actual decoded frame time ──
      // Find the closest face sample time to actualTimeMs
      let faceSampleTimes = Set(manifest.faceSamples.map(\.timeMs)).sorted()
      let nearestTime: Int?
      if let exact = faceSampleTimes.first(where: { $0 == actualTimeMs }) {
        nearestTime = exact
      } else {
        // Find nearest ≤ actualTimeMs; if none, nearest > actualTimeMs
        let before = faceSampleTimes.last(where: { $0 <= actualTimeMs })
        let after = faceSampleTimes.first(where: { $0 > actualTimeMs })
        if let b = before, let a = after {
          nearestTime = abs(actualTimeMs - b) <= abs(a - actualTimeMs) ? b : a
        } else if let b = before {
          nearestTime = b
        } else if let a = after {
          nearestTime = a
        } else {
          // No face samples at all — privacy fail-closed: no mask → reject
          nearestTime = nil
        }
      }

      let nearestFaceSamples = nearestTime.map { selectedTime in
        manifest.faceSamples.filter { $0.timeMs == selectedTime }
      } ?? []

      // If no face samples at all, fail closed — never render without masks
      // ── Bound nearest mask-sample distance ──
      // Allow at most two sampling intervals; fail closed for stale masks
      let maxMaskDistanceMs: Int
      if manifest.sampleFps > 0 {
        maxMaskDistanceMs = Int(((1.0 / manifest.sampleFps) * 2000.0).rounded(.up))
      } else if !manifest.processedTimesMs.isEmpty {
        let sorted = manifest.processedTimesMs.sorted()
        let gaps = zip(sorted, sorted.dropFirst()).map { $1 - $0 }
        maxMaskDistanceMs = gaps.isEmpty ? 200 : max(gaps.max() ?? 200, 200)
      } else {
        maxMaskDistanceMs = 200
      }
      let boundedFaceSamples: [FocusFaceMaskSample]
      if let nearestTime, abs(actualTimeMs - nearestTime) <= maxMaskDistanceMs {
        boundedFaceSamples = nearestFaceSamples
      } else {
        boundedFaceSamples = []
      }

      let historicalMasks = boundedFaceSamples.filter { !$0.targetAssociation }.map { fs in
        let rect = CGRect(
          x: fs.bbox.x1,
          y: fs.bbox.y1,
          width: fs.bbox.x2 - fs.bbox.x1,
          height: fs.bbox.y2 - fs.bbox.y1
        )
        return (trackId: fs.trackId, normalizedRect: rect, targetSafe: false)
      }
      let mandatoryReviewOverlaps = manifest.reviewIntervals.contains {
        $0.mandatory && !$0.resolved && actualTimeMs >= $0.startMs && actualTimeMs <= $0.endMs
      }
      let faceMaskInputs = try self.privacyGuard.masks(
        orientedImage: orientedImage,
        historicalMasks: historicalMasks,
        target: targetSample.bbox,
        mandatoryReviewOverlaps: mandatoryReviewOverlaps
      )

      // ── Compute preview dimensions (long edge ≤ 720) ──
      let maxLongEdge = 720
      let pixelCropW = crop.normalizedCrop.width * sourceWidth
      let pixelCropH = crop.normalizedCrop.height * sourceHeight
      let previewWidth: Int
      let previewHeight: Int
      if pixelCropW >= pixelCropH {
        previewWidth = maxLongEdge
        previewHeight = max(1, Int((Double(maxLongEdge) / pixelCropW * pixelCropH).rounded()))
      } else {
        previewHeight = maxLongEdge
        previewWidth = max(1, Int((Double(maxLongEdge) / pixelCropH * pixelCropW).rounded()))
      }

      // ── Render through compositor ──
      let compositor = FocusFrameCompositor()
      let compositorInput = FocusFrameCompositor.Input(
        orientedImage: orientedImage,
        sourceExtent: imageExtent,
        normalizedCropRect: crop.normalizedCrop,
        faceMaskRects: faceMaskInputs,
        outputWidth: previewWidth,
        outputHeight: previewHeight
      )

      let output = try compositor.render(compositorInput)

      // ── Write JPEG with atomic replacement ──
      let context = CIContext()

      // Color space without force unwrap
      let colorSpace: CGColorSpace
      if let cs = output.image.colorSpace {
        colorSpace = cs
      } else if let srgb = CGColorSpace(name: CGColorSpace.sRGB) {
        colorSpace = srgb
      } else {
        colorSpace = CGColorSpaceCreateDeviceRGB()
      }

      guard let jpegData = context.jpegRepresentation(
        of: output.image,
        colorSpace: colorSpace,
        options: [:]
      ) else {
        throw FocusFrameCompositorError.pixellateOutputFailed
      }

      let previewDir = try self.manifestStore.jobDirectory(jobId: jobId)
        .appendingPathComponent("previews", isDirectory: true)
      try FileManager.default.createDirectory(at: previewDir, withIntermediateDirectories: true)
      let previewKey = "\(timeMs)-\(aspectRatio).jpg"
      let previewURL = previewDir.appendingPathComponent(previewKey, isDirectory: false)

      // Atomic replacement: write to temp, then move (don't remove old first)
      let tmpURL = previewDir.appendingPathComponent(".\(previewKey).tmp", isDirectory: false)
      try jpegData.write(to: tmpURL, options: .atomic)
      if FileManager.default.fileExists(atPath: previewURL.path) {
        _ = try FileManager.default.replaceItemAt(previewURL, withItemAt: tmpURL)
      } else {
        try FileManager.default.moveItem(at: tmpURL, to: previewURL)
      }

      return [
        "uri": previewURL.absoluteString,
        "width": output.width,
        "height": output.height,
        "timeMs": actualTimeMs
      ]
    }
  }
}
