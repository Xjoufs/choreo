import AVFoundation
import CoreGraphics
import ExpoModulesCore

public class ChoreoPoseModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoPose")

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
