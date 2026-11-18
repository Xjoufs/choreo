import AVFoundation
import CoreGraphics
import CoreImage
import CoreVideo
import ExpoModulesCore

public class ChoreoPoseModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoPose")

    AsyncFunction("analyzeVideo") { (request: [String: Any]) -> [String: Any] in
      do {
        let result = try Self.analyzeVideo(request)
        PoseDebugRecorder.shared.finish()
        return result
      } catch {
        PoseDebugRecorder.shared.recordAnalysisError(error)
        throw error
      }
    }

    // 离线身份阶段的输入：全片 10 Hz 检测 + 颜色描述子（不做跟踪，身份在 JS 侧离线判定）。
    AsyncFunction("detectVideo") { (request: [String: Any]) -> [String: Any] in
      do {
        let result = try Self.detectVideo(request)
        PoseDebugRecorder.shared.finish()
        return result
      } catch {
        PoseDebugRecorder.shared.recordAnalysisError(error)
        throw error
      }
    }

    // 点名用：取某一时刻的画面，与检测走同一条解码路径。
    AsyncFunction("extractVideoFrame") { (request: [String: Any]) -> [String: Any] in
      guard let uri = request["uri"] as? String, let time = request["time"] as? Double else {
        throw ChoreoPoseError.invalidRequest("extractVideoFrame needs uri and time.")
      }
      return try VideoDetectionExporter.extractFrame(
        asset: AVURLAsset(url: Self.videoURLFromURI(uri)), timeSeconds: time,
        maxDimension: request["maxDimension"] as? Int ?? 1280
      )
    }

    Function("getDetectionProgress") { () -> [String: Any] in
      DetectionProgress.shared.snapshot
    }

    Function("cancelDetection") { () -> Void in
      DetectionProgress.shared.cancel()
    }

    // 任务 H：只汇报风险等级，不终止进程；降级策略由业务层决定。
    AsyncFunction("checkRuntimeIntegrity") { (options: [String: Any]) -> [String: Any] in
      RuntimeIntegrity.evaluate(denyAttach: options["denyAttach"] as? Bool ?? false).asDictionary
    }

    // 临时调试：同步读取最近一次分析的调试快照（分析在后台队列运行，这里不排队等它）。
    Function("getPoseDebugSnapshot") { () -> [String: Any] in
      PoseDebugRecorder.shared.currentSnapshot()
    }
  }

  private static func detectVideo(_ request: [String: Any]) throws -> [String: Any] {
    guard let uri = request["uri"] as? String else {
      throw ChoreoPoseError.invalidRequest("Missing video uri.")
    }
    guard let engineName = request["engine"] as? String,
          let engine = NativePoseEngine(rawValue: engineName) else {
      throw ChoreoPoseError.invalidRequest("engine must be vision-2d, mediapipe or coreml.")
    }
    PoseDebugRecorder.shared.begin(
      enabled: request["debug"] as? Bool ?? false, engine: engine.rawValue, uri: uri
    )
    let asset = AVURLAsset(url: videoURLFromURI(uri))
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    if durationSeconds.isFinite, durationSeconds > 0 {
      PoseDebugRecorder.shared.setExpectedFrameCount(
        max(Int(ceil(durationSeconds * VideoDetectionExporter.detectionFps)), 1)
      )
    }
    let detector = try makeDetector(engine: engine, expectedPeople: 8, selectsTargets: true)
    return try VideoDetectionExporter.run(asset: asset, uri: uri, engine: engine, detector: detector)
  }

  private static func analyzeVideo(_ request: [String: Any]) throws -> [String: Any] {
    guard let uri = request["uri"] as? String else {
      throw ChoreoPoseError.invalidRequest("Missing video uri.")
    }
    guard let engineName = request["engine"] as? String,
          let engine = NativePoseEngine(rawValue: engineName) else {
      throw ChoreoPoseError.invalidRequest("engine must be vision-2d, mediapipe or coreml.")
    }

    guard let expectedPeople = request["expectedPeople"] as? Int,
          (1...8).contains(expectedPeople) else {
      throw ChoreoPoseError.invalidRequest("expectedPeople must be an integer from 1 to 8.")
    }
    let sampleFps = max(0.2, request["sampleFps"] as? Double ?? 1.0)
    let includeKeypoints = request["includeKeypoints"] as? Bool ?? false
    let targetPoints: [CGPoint]?
    if let rawTargetPoints = request["targetPoints"] {
      guard let points = rawTargetPoints as? [[String: Double]],
            points.count == expectedPeople,
            points.allSatisfy({ point in
              guard let x = point["x"], let y = point["y"] else { return false }
              return x.isFinite && y.isFinite && (0...1).contains(x) && (0...1).contains(y)
            }) else {
        throw ChoreoPoseError.invalidRequest("targetPoints must contain one normalized x/y point per dancer.")
      }
      targetPoints = points.map { CGPoint(x: $0["x"]!, y: $0["y"]!) }
    } else {
      targetPoints = nil
    }
    PoseDebugRecorder.shared.begin(
      enabled: request["debug"] as? Bool ?? false, engine: engine.rawValue, uri: uri
    )
    let videoURL = videoURLFromURI(uri)
    let asset = AVURLAsset(url: videoURL)
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0 else {
      throw ChoreoPoseError.invalidVideo
    }
    // Selected targets run detection at the research chain's 10 Hz; output stays at sampleFps.
    let detectionFps = targetPoints != nil ? max(sampleFps, SelectedTargetTracker.detectionFps) : sampleFps
    PoseDebugRecorder.shared.setExpectedFrameCount(max(Int(ceil(durationSeconds * detectionFps)), 1))

    let detector = try makeDetector(
      engine: engine, expectedPeople: expectedPeople, selectsTargets: targetPoints != nil
    )
    if let targetPoints {
      return try analyzeSelectedVideo(
        asset: asset, uri: uri, durationSeconds: durationSeconds, sampleFps: sampleFps,
        detectionFps: detectionFps, expectedPeople: expectedPeople, engine: engine, detector: detector,
        tracker: SelectedTargetTracker(targetPoints: targetPoints), includeKeypoints: includeKeypoints
      )
    }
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
        if index == 0 && targetPoints != nil {
          throw ChoreoPoseError.invalidRequest("The first video frame could not be decoded. Target selection was not applied; retry with a readable first frame.")
        }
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
      let rawCandidates = try detector.detect(
        cgImage: cgImage,
        timestampMilliseconds: Int(timestamp * 1000.0)
      )
      let detectionCandidates = rawCandidates.filter { $0.confidence >= detector.trackingMinimumConfidence }
      let observations = targetPoints == nil
        ? Array(detectionCandidates.sorted { $0.confidence > $1.confidence }.prefix(min(expectedPeople + 1, 8)))
        : detectionCandidates
      let tracked = try tracker.update(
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
        "rawDetectionCount": rawCandidates.count,
        "detectionCandidates": detectionCandidates.map { $0.dictionary(includeKeypoints: includeKeypoints) },
        "persons": tracked.persons.map { $0.dictionary(includeKeypoints: includeKeypoints) },
        "identityBreaks": tracked.identityBreaks.map(\.dictionary),
        "matchingDiagnostics": tracked.matchingDiagnostics,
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
        "targetSelectionMode": targetPoints == nil ? "legacy" : "explicit-first-frame",
        "targetRecoveryPolicy": targetPoints == nil ? "legacy" : "hold-lost-until-restart",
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

  private static func analyzeSelectedVideo(
    asset: AVAsset, uri: String, durationSeconds: Double, sampleFps: Double, detectionFps: Double,
    expectedPeople: Int, engine: NativePoseEngine,
    detector: NativePoseDetector, tracker: SelectedTargetTracker,
    includeKeypoints: Bool
  ) throws -> [String: Any] {
    let reader = try NativePoseFrameReader(asset: asset)
    defer { reader.cancel() }
    let processingStart = CFAbsoluteTimeGetCurrent()
    var frames: [[String: Any]] = []
    var nextSampleTime = 0.0
    var nextDetectionTime = 0.0
    var lastTimestamp: Double?
    var maximumFrameGapSeconds = 0.0
    var processedFrameCount = 0
    var skippedTimestampCount = 0
    var firstLosses: [NativePoseIdentityBreak] = []
    var lostTrackIds = Set<String>()
    var imageSize: [String: Any] = ["width": 0.0, "height": 0.0]
    func recordLosses(_ losses: [NativePoseIdentityBreak]) {
      for loss in losses where lostTrackIds.insert(loss.trackId).inserted {
        firstLosses.append(loss)
      }
    }

    var hasMoreFrames = true
    while hasMoreFrames {
      hasMoreFrames = try autoreleasepool {
        guard let frame = try reader.nextFrame() else { return false }
        let timestamp = frame.timestamp
        guard timestamp.isFinite, timestamp >= 0 else {
          skippedTimestampCount += 1
          return true
        }
        if timestamp >= durationSeconds { return false }
        if let previous = lastTimestamp {
          guard timestamp > previous else {
            skippedTimestampCount += 1
            return true
          }
          maximumFrameGapSeconds = max(maximumFrameGapSeconds, timestamp - previous)
        }
        lastTimestamp = timestamp
        processedFrameCount += 1
        let cgImage = frame.image
        let frameSize = CGSize(width: cgImage.width, height: cgImage.height)
        let shouldSample = frames.isEmpty || timestamp + 0.000001 >= nextSampleTime
        let shouldDetect = shouldSample || timestamp + 0.000001 >= nextDetectionTime
        // Frames between 10 Hz detection steps carry no evidence; identity comes from detections only.
        guard shouldDetect else { return true }

        let rawCandidates = try detector.detect(
          cgImage: cgImage, timestampMilliseconds: Int(timestamp * 1000.0)
        )
        let detectionCandidates = rawCandidates.filter { $0.confidence >= detector.trackingMinimumConfidence }
        nextDetectionTime = (floor(timestamp * detectionFps + 0.000001) + 1) / detectionFps
        if !shouldSample {
          let breaks = try tracker.associate(
            detections: detectionCandidates, timestamp: timestamp, imageSize: frameSize
          )
          recordLosses(breaks)
          return true
        }

        let tracked = try tracker.update(
          detections: detectionCandidates, timestamp: timestamp, imageSize: frameSize
        )
        imageSize = ["width": Double(cgImage.width), "height": Double(cgImage.height)]
        recordLosses(tracked.identityBreaks)
        // Breaks from intermediate steps are already folded into tracked.identityBreaks by the tracker.
        frames.append([
          "timestamp": timestamp, "imageSize": imageSize,
          "detectionCount": detectionCandidates.count,
          "rawDetectionCount": rawCandidates.count,
          "detectionCandidates": detectionCandidates.map { $0.dictionary(includeKeypoints: includeKeypoints) },
          "persons": tracked.persons.map { $0.dictionary(includeKeypoints: includeKeypoints) },
          "identityBreaks": tracked.identityBreaks.map(\.dictionary),
          "matchingDiagnostics": tracked.matchingDiagnostics,
          "needsReview": tracked.needsReview
        ])
        // Output cadence (sampleFps) is independent of the 10 Hz detection cadence.
        nextSampleTime = (floor(timestamp * sampleFps + 0.000001) + 1) / sampleFps
        return true
      }
    }
    guard !frames.isEmpty else { throw ChoreoPoseError.invalidVideo }
    return [
      "engine": engine.rawValue, "platform": "ios", "model": detector.modelName,
      "sampleFps": sampleFps, "expectedPeople": expectedPeople,
      "processingTimeSeconds": CFAbsoluteTimeGetCurrent() - processingStart,
      "diagnostics": [
        "source": "native", "targetSelectionMode": "explicit-first-frame",
        "targetRecoveryPolicy": "hold-lost-until-restart",
        "inputUri": uri, "durationSeconds": durationSeconds,
        "attemptedFrameCount": max(Int(ceil(durationSeconds * sampleFps)), 1),
        "decodedFrameCount": frames.count, "frameExtractionFailureCount": 0,
        "imageSize": imageSize, "frameExtractionFailures": [] as [[String: Any]],
        "tracking": [
          "mode": "continuous-video-frames",
          "decodedFrameCount": reader.decodedFrameCount,
          "processedFrameCount": processedFrameCount,
          "visionRequestFrameCount": 0,
          "detectionFrameCount": tracker.detectionStepCount,
          "detectionFps": detectionFps,
          "skippedTimestampCount": skippedTimestampCount,
          "maximumFrameGapSeconds": maximumFrameGapSeconds,
          "firstLosses": firstLosses.map(\.dictionary)
        ]
      ],
      "frames": frames
    ]
  }

  private static func makeDetector(
    engine: NativePoseEngine,
    expectedPeople: Int,
    selectsTargets: Bool
  ) throws -> NativePoseDetector {
    switch engine {
    case .vision2D:
      return VisionPoseDetector()
    case .mediaPipe:
      #if canImport(MediaPipeTasksVision)
      return try MediaPipePoseDetector(
        modelURL: poseModelURL(),
        expectedPeople: expectedPeople,
        selectsTargets: selectsTargets
      )
      #else
      throw ChoreoPoseError.mediaPipeUnavailable
      #endif
    case .coreml:
      return try CoreMLPoseDetector()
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

private final class NativePoseFrameReader {
  private let reader: AVAssetReader
  private let output: AVAssetReaderTrackOutput
  private let transform: CGAffineTransform
  private let context = CIContext(options: [.cacheIntermediates: false])
  private(set) var decodedFrameCount = 0

  init(asset: AVAsset) throws {
    guard let track = asset.tracks(withMediaType: .video).first else {
      throw ChoreoPoseError.invalidVideo
    }
    transform = track.preferredTransform
    reader = try AVAssetReader(asset: asset)
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw ChoreoPoseError.invalidVideo }
    reader.add(output)
    guard reader.startReading() else { throw reader.error ?? ChoreoPoseError.invalidVideo }
  }

  func nextFrame() throws -> (image: CGImage, timestamp: Double)? {
    guard let sample = output.copyNextSampleBuffer() else {
      if reader.status != .completed {
        throw reader.error ?? ChoreoPoseError.invalidRequest("Continuous video decoding stopped before completion.")
      }
      return nil
    }
    guard let buffer = CMSampleBufferGetImageBuffer(sample) else {
      throw ChoreoPoseError.invalidRequest("A decoded video frame has no image buffer.")
    }
    let image = CIImage(cvPixelBuffer: buffer).transformed(by: transform)
    guard let cgImage = context.createCGImage(image, from: image.extent) else {
      throw ChoreoPoseError.invalidRequest("A decoded video frame could not be oriented for tracking.")
    }
    decodedFrameCount += 1
    return (cgImage, CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)))
  }

  func cancel() { reader.cancelReading() }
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
