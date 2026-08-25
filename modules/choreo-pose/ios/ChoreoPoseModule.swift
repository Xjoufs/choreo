import AVFoundation
import CoreGraphics
import ExpoModulesCore

public class ChoreoPoseModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoPose")

    AsyncFunction("analyzeVideo") { (request: [String: Any]) -> [String: Any] in
      try Self.analyzeVideo(request)
    }
  }

  private static func analyzeVideo(_ request: [String: Any]) throws -> [String: Any] {
    guard let uri = request["uri"] as? String else {
      throw ChoreoPoseError.invalidRequest("Missing video uri.")
    }
    guard let engineName = request["engine"] as? String,
          let engine = NativePoseEngine(rawValue: engineName) else {
      throw ChoreoPoseError.invalidRequest("engine must be vision-2d or mediapipe.")
    }

    guard let expectedPeople = request["expectedPeople"] as? Int,
          (1...8).contains(expectedPeople) else {
      throw ChoreoPoseError.invalidRequest("expectedPeople must be an integer from 1 to 8.")
    }
    let sampleFps = max(0.2, request["sampleFps"] as? Double ?? 1.0)
    let videoURL = videoURLFromURI(uri)
    let asset = AVURLAsset(url: videoURL)
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0 else {
      throw ChoreoPoseError.invalidVideo
    }

    let detector = try makeDetector(engine: engine, expectedPeople: expectedPeople)
    let tracker = NativePoseIdentityTracker()
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    let frameStep = 1.0 / sampleFps
    let maxFrames = max(Int(ceil(durationSeconds / frameStep)), 1)
    var frames: [[String: Any]] = []
    var frameExtractionFailures: [[String: Any]] = []
    var frameExtractionFailureCount = 0
    var decodedImageSize: [String: Any] = ["width": 0.0, "height": 0.0]
    let processingStart = CFAbsoluteTimeGetCurrent()

    for index in 0..<maxFrames {
      let requestedSeconds = min(Double(index) * frameStep, durationSeconds)
      var actualTime = CMTime.zero
      let time = CMTime(seconds: requestedSeconds, preferredTimescale: 600)
      let cgImage: CGImage
      do {
        cgImage = try generator.copyCGImage(at: time, actualTime: &actualTime)
      } catch {
        frameExtractionFailureCount += 1
        if frameExtractionFailures.count < 20 {
          frameExtractionFailures.append([
            "requestedTimestamp": requestedSeconds,
            "message": error.localizedDescription
          ])
        }
        continue
      }
      if frames.isEmpty {
        decodedImageSize = [
          "width": Double(cgImage.width),
          "height": Double(cgImage.height)
        ]
      }
      let timestamp = CMTimeGetSeconds(actualTime)
      let observations = Array(
        try detector.detect(
          cgImage: cgImage,
          timestampMilliseconds: Int(timestamp * 1000.0)
        )
        .sorted { $0.confidence > $1.confidence }
        .prefix(min(expectedPeople + 1, 8))
      )
      let tracked = tracker.update(
        cgImage: cgImage,
        detections: observations,
        timestamp: timestamp,
        expectedPeople: expectedPeople
      )
      frames.append([
        "timestamp": timestamp,
        "imageSize": [
          "width": Double(cgImage.width),
          "height": Double(cgImage.height)
        ],
        "detectionCount": observations.count,
        "persons": tracked.persons.map(\.dictionary),
        "identityBreaks": tracked.identityBreaks.map(\.dictionary),
        "needsReview": tracked.needsReview
      ])
    }

    return [
      "engine": engine.rawValue,
      "platform": "ios",
      "model": detector.modelName,
      "sampleFps": sampleFps,
      "expectedPeople": expectedPeople,
      "processingTimeSeconds": CFAbsoluteTimeGetCurrent() - processingStart,
      "diagnostics": [
        "source": "native",
        "inputUri": uri,
        "durationSeconds": durationSeconds,
        "attemptedFrameCount": maxFrames,
        "decodedFrameCount": frames.count,
        "frameExtractionFailureCount": frameExtractionFailureCount,
        "imageSize": decodedImageSize,
        "frameExtractionFailures": frameExtractionFailures
      ],
      "frames": frames
    ]
  }

  private static func makeDetector(
    engine: NativePoseEngine,
    expectedPeople: Int
  ) throws -> NativePoseDetector {
    switch engine {
    case .vision2D:
      return VisionPoseDetector()
    case .mediaPipe:
      #if canImport(MediaPipeTasksVision)
      return try MediaPipePoseDetector(
        modelURL: poseModelURL(),
        expectedPeople: expectedPeople
      )
      #else
      throw ChoreoPoseError.mediaPipeUnavailable
      #endif
    }
  }

  private static func videoURLFromURI(_ uri: String) -> URL {
    if let url = URL(string: uri), url.scheme != nil {
      return url
    }
    return URL(fileURLWithPath: uri)
  }

  private static func poseModelURL() throws -> URL {
    let moduleBundle = Bundle(for: ChoreoPoseModule.self)
    if let resourceBundleURL = moduleBundle.url(forResource: "ChoreoPose", withExtension: "bundle"),
       let resourceBundle = Bundle(url: resourceBundleURL),
       let modelURL = resourceBundle.url(forResource: "pose_landmarker_lite", withExtension: "task") {
      return modelURL
    }
    if let modelURL = moduleBundle.url(forResource: "pose_landmarker_lite", withExtension: "task")
      ?? Bundle.main.url(forResource: "pose_landmarker_lite", withExtension: "task") {
      return modelURL
    }
    throw ChoreoPoseError.modelMissing
  }
}

private enum ChoreoPoseError: Error {
  case invalidRequest(String)
  case invalidVideo
  case mediaPipeUnavailable
  case modelMissing
}

extension ChoreoPoseError: LocalizedError {
  var errorDescription: String? {
    switch self {
    case .invalidRequest(let message):
      return message
    case .invalidVideo:
      return "Video duration could not be read for native pose analysis."
    case .mediaPipeUnavailable:
      return "MediaPipeTasksVision is not linked. Build an iOS development build with the ChoreoPose module."
    case .modelMissing:
      return "pose_landmarker_lite.task is missing. Add it to modules/choreo-pose/ios/Resources before building iOS."
    }
  }
}
