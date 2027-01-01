import AVFoundation
import CoreGraphics
import ExpoModulesCore
import UIKit

public class ChoreoPoseModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChoreoPose")

    Function("prepareVideoBackup") { () throws -> Bool in
      try ProjectMediaBackup.apply()
    }
    Function("setVideoBackup") { (include: Bool) throws -> Bool in
      try ProjectMediaBackup.apply(include)
    }

    Function("reportRecognition") { (phase: String, percentage: Int) -> Void in
      DispatchQueue.main.async {
        RecognitionActivity.shared.publish(phase, percentage: percentage)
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

    // 仅供 iPad 的异常探测。返回同帧计数，不导出视频画面。
    AsyncFunction("comparePoseBackends") { (uri: String) -> [[Int]] in
      let asset = AVURLAsset(url: Self.videoURLFromURI(uri))
      return try VideoDetectionExporter.compareBackends(asset: asset)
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

    // 分析期间保持亮屏：必须在主线程设置 UIApplication.shared.isIdleTimerDisabled。
    Function("setIdleTimerDisabled") { (disabled: Bool) -> Void in
      let apply = {
        UIApplication.shared.isIdleTimerDisabled = disabled
      }
      if Thread.isMainThread {
        apply()
      } else {
        DispatchQueue.main.async(execute: apply)
      }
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
      throw ChoreoPoseError.invalidRequest("engine must be coreml or vision-2d.")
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
    let detector = try makeDetector(engine: engine, cpuOnly: request["cpuOnly"] as? Bool == true)
    return try VideoDetectionExporter.run(asset: asset, uri: uri, engine: engine, detector: detector)
  }

  /// coreml 是正式引擎；vision-2d 是后备（不需要打包模型，模型缺失或要对照时用）。
  private static func makeDetector(engine: NativePoseEngine, cpuOnly: Bool) throws -> NativePoseDetector {
    switch engine {
    case .vision2D:
      return VisionPoseDetector()
    case .coreml:
      if cpuOnly, let detector = try? CoreMLPoseDetector(cpuOnly: true) { return detector }
      return try CoreMLPoseDetector()
    }
  }

  private static func videoURLFromURI(_ uri: String) -> URL {
    if let url = URL(string: uri), url.scheme != nil {
      return url
    }
    return URL(fileURLWithPath: uri)
  }
}

private enum ChoreoPoseError: Error {
  case invalidRequest(String)
}

extension ChoreoPoseError: LocalizedError {
  var errorDescription: String? {
    switch self {
    case .invalidRequest(let message):
      return message
    }
  }
}
