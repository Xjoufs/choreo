import CoreGraphics
import CoreML
import Foundation

/// YOLO26s-Pose 的 Core ML 检测器（T1-4 第一段：只做资源加载与明确的缺失报错）。
///
/// 模型来源：`modules/choreo-pose/ios/Resources/yolo26s-pose-960.mlpackage`。
/// EAS 用 `.easignore` 直接把项目目录上传到构建机，Xcode 在构建时把 `.mlpackage`
/// 编译成 `.mlmodelc` 并打进 `ChoreoPose.bundle`；本类只从 bundle 里加载编译产物。
/// 模型缺失或损坏时抛错，**不回退**到 Vision / MediaPipe（设计要求）。
final class YoloPoseDetector: NativePoseDetector {
  static let resourceName = "yolo26s-pose-960"

  private let model: MLModel

  init(moduleBundle: Bundle = Bundle(for: ChoreoPoseModule.self)) throws {
    guard let url = Self.modelURL(in: moduleBundle) else {
      throw YoloPoseDetectorError.modelMissing(Self.resourceName)
    }
    self.model = try MLModel(contentsOf: url)
  }

  private static func modelURL(in moduleBundle: Bundle) -> URL? {
    if let compiled = moduleBundle.url(forResource: resourceName, withExtension: "mlmodelc") {
      return compiled
    }
    guard let resourceBundleURL = moduleBundle.url(forResource: "ChoreoPose", withExtension: "bundle"),
          let resourceBundle = Bundle(url: resourceBundleURL) else {
      return nil
    }
    return resourceBundle.url(forResource: resourceName, withExtension: "mlmodelc")
  }

  var modelName: String { "yolo26s-pose-960-coreml" }

  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation] {
    _ = cgImage
    _ = timestampMilliseconds
    _ = model
    throw YoloPoseDetectorError.postProcessingNotImplemented
  }
}

enum YoloPoseDetectorError: Error, LocalizedError {
  case modelMissing(String)
  case postProcessingNotImplemented

  var errorDescription: String? {
    switch self {
    case .modelMissing(let name):
      return "\(name).mlmodelc is missing from the ChoreoPose resource bundle. Add modules/choreo-pose/ios/Resources/\(name).mlpackage before building iOS; the YOLO engine does not fall back to Vision or MediaPipe."
    case .postProcessingNotImplemented:
      return "YOLO Core ML decode and post-processing are not implemented in this stage."
    }
  }
}
