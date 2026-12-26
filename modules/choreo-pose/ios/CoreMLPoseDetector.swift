import CoreGraphics
import CoreML
import Foundation

/// Core ML 姿态检测器（960 / FP16 / end2end）。
///
/// 参数与桌面研究链逐项对齐（见 STATUS「Core ML 导出」）：
/// imgsz=960、conf=0.001、max_det=300、nms=False、letterbox auto=False / scaleFill=False /
/// scaleup=True / stride=32、RGB、`×1/255` 已烘进模型；Swift 不加任何别的阈值、不做二次 NMS。
///
/// 输出 `var_1570` `[1, 300, 57]` = `[x1, y1, x2, y2, max_class_prob, class_index, 17×3 keypoints]`，
/// 坐标是 letterbox 输入像素；这里按同一公式反向映射回原图像素，供 `NativePoseDetector` 协议使用。
final class CoreMLPoseDetector: NativePoseDetector {
  static let resourceName = "pose-960"
  static let inputSize = 960
  static let confidenceThreshold = 0.001
  /// 与桌面研究链一致：检测缓存 `contract.detector.confidence = 0.1`、跟踪器 `min_conf = .1`
  /// （`prepare_pilot.py`）。0.001 只是解码阈值，低于 0.1 的候选不进跟踪器也不导出。
  static let trackingConfidenceFloor = 0.1
  static let maxDetections = 300
  static let keypointCount = 17
  static let outputColumns = 57
  static let paddingValue = 114

  /// COCO 17 点顺序，与模型 `kpt_names` 一致。
  static let keypointNames = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
  ]

  /// 与 ultralytics `LetterBox(new_shape=(960, 960), auto=False, scaleFill=False,
  /// scaleup=True, stride=32)` 相同的参数与换算式。
  struct Letterbox {
    let ratio: Double
    let left: Int
    let top: Int
    let newWidth: Int
    let newHeight: Int

    init(imageWidth: Int, imageHeight: Int, target: Int = CoreMLPoseDetector.inputSize) {
      ratio = min(Double(target) / Double(imageHeight), Double(target) / Double(imageWidth))
      // ultralytics 用 Python round()（.5 取偶），Swift 默认 .rounded() 是远离零，需显式取偶。
      newWidth = Int((Double(imageWidth) * ratio).rounded(.toNearestOrEven))
      newHeight = Int((Double(imageHeight) * ratio).rounded(.toNearestOrEven))
      left = Int(((Double(target - newWidth)) / 2.0 - 0.1).rounded(.toNearestOrEven))
      top = Int(((Double(target - newHeight)) / 2.0 - 0.1).rounded(.toNearestOrEven))
    }

    func forward(_ x: Double, _ y: Double) -> (Double, Double) {
      (x * ratio + Double(left), y * ratio + Double(top))
    }

    func inverse(_ x: Double, _ y: Double) -> (Double, Double) {
      ((x - Double(left)) / ratio, (y - Double(top)) / ratio)
    }
  }

  private let model: MLModel
  private let cpuOnly: Bool

  init(moduleBundle: Bundle = Bundle(for: ChoreoPoseModule.self), cpuOnly: Bool = false) throws {
    self.cpuOnly = cpuOnly
    guard let url = Self.modelURL(in: moduleBundle) else {
      let error = CoreMLPoseDetectorError.modelMissing(Self.resourceName)
      PoseDebugRecorder.shared.recordModelFailure(error)
      throw error
    }
    let loadStart = CFAbsoluteTimeGetCurrent()
    do {
      if cpuOnly {
        let configuration = MLModelConfiguration()
        configuration.computeUnits = .cpuOnly
        self.model = try MLModel(contentsOf: url, configuration: configuration)
      } else {
        self.model = try MLModel(contentsOf: url)
      }
    } catch {
      PoseDebugRecorder.shared.recordModelFailure(error)
      throw error
    }
    PoseDebugRecorder.shared.recordModelLoaded(
      model: model, compiledURL: url,
      loadMilliseconds: (CFAbsoluteTimeGetCurrent() - loadStart) * 1000.0
    )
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

  var modelName: String { cpuOnly ? "pose-960-coreml-cpu" : "pose-960-coreml" }

  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation] {
    let width = cgImage.width
    let height = cgImage.height
    guard width > 0, height > 0 else {
      throw CoreMLPoseDetectorError.invalidImage
    }
    let letterbox = Letterbox(imageWidth: width, imageHeight: height)
    guard let buffer = Self.letterboxedBuffer(cgImage, letterbox: letterbox) else {
      throw CoreMLPoseDetectorError.inputBufferFailed
    }
    let input = try MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: buffer)])
    let forwardStart = CFAbsoluteTimeGetCurrent()
    let prediction = try model.prediction(from: input)
    let forwardMilliseconds = (CFAbsoluteTimeGetCurrent() - forwardStart) * 1000.0
    guard let output = prediction.featureValue(for: "var_1570")?.multiArrayValue else {
      throw CoreMLPoseDetectorError.outputMissing("var_1570")
    }
    let observations: [DetectionObservation]
    do {
      observations = try Self.decode(output, letterbox: letterbox, imageWidth: width, imageHeight: height)
    } catch {
      // 形状不对时仍记录原始行，便于排查。
      PoseDebugRecorder.shared.recordFrame(
        timestampMilliseconds: timestampMilliseconds, imageWidth: width, imageHeight: height,
        forwardMilliseconds: forwardMilliseconds, output: output, observations: [],
        trackingFloor: Self.trackingConfidenceFloor
      )
      throw error
    }
    PoseDebugRecorder.shared.recordFrame(
      timestampMilliseconds: timestampMilliseconds, imageWidth: width, imageHeight: height,
      forwardMilliseconds: forwardMilliseconds, output: output, observations: observations,
      trackingFloor: Self.trackingConfidenceFloor
    )
    return observations
  }

  /// 输出行解析 + 反 letterbox；纯函数，输入是模型的 `var_1570`。
  static func decode(
    _ output: MLMultiArray,
    letterbox: Letterbox,
    imageWidth: Int,
    imageHeight: Int
  ) throws -> [DetectionObservation] {
    let shape = output.shape.map { $0.intValue }
    guard shape.count == 3, shape[0] == 1, shape[2] == outputColumns else {
      throw CoreMLPoseDetectorError.unexpectedOutputShape(shape)
    }
    let rows = min(shape[1], maxDetections)
    var observations: [DetectionObservation] = []
    observations.reserveCapacity(rows)
    for row in 0..<rows {
      let confidence = value(output, row: row, column: 4)
      let classIndex = value(output, row: row, column: 5)
      guard confidence >= confidenceThreshold, Int(classIndex.rounded()) == 0 else { continue }

      let x1 = value(output, row: row, column: 0)
      let y1 = value(output, row: row, column: 1)
      let x2 = value(output, row: row, column: 2)
      let y2 = value(output, row: row, column: 3)
      let topLeft = letterbox.inverse(x1, y1)
      let bottomRight = letterbox.inverse(x2, y2)
      let minX = max(0.0, min(topLeft.0, bottomRight.0))
      let minY = max(0.0, min(topLeft.1, bottomRight.1))
      let maxX = min(Double(imageWidth), max(topLeft.0, bottomRight.0))
      let maxY = min(Double(imageHeight), max(topLeft.1, bottomRight.1))
      guard maxX > minX, maxY > minY else { continue }
      let bbox = CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)

      var keypoints: [NativePoseKeypoint] = []
      keypoints.reserveCapacity(keypointCount)
      for index in 0..<keypointCount {
        let base = 6 + index * 3
        let mapped = letterbox.inverse(
          value(output, row: row, column: base),
          value(output, row: row, column: base + 1)
        )
        keypoints.append(NativePoseKeypoint(
          name: keypointNames[index],
          x: min(max(mapped.0, 0.0), Double(imageWidth)),
          y: min(max(mapped.1, 0.0), Double(imageHeight)),
          score: value(output, row: row, column: base + 2)
        ))
      }

      observations.append(DetectionObservation(
        confidence: confidence,
        keypoints: keypoints,
        bbox: bbox,
        footPoint: Self.footPoint(keypoints: keypoints, fallback: CGPoint(x: bbox.midX, y: bbox.maxY))
      ))
    }
    return observations
  }

  private static func value(_ array: MLMultiArray, row: Int, column: Int) -> Double {
    array[[NSNumber(value: 0), NSNumber(value: row), NSNumber(value: column)]].doubleValue
  }

  /// 与 Vision 检测器一致：优先用左右脚踝平均，缺失或低分时退回框底边中点。
  private static func footPoint(keypoints: [NativePoseKeypoint], fallback: CGPoint) -> CGPoint {
    let ankles = keypoints.filter { point in
      (point.name == "left_ankle" || point.name == "right_ankle") && point.score >= 0.1
    }
    guard !ankles.isEmpty else { return fallback }
    let x = ankles.reduce(0.0) { $0 + $1.x } / Double(ankles.count)
    let y = ankles.reduce(0.0) { $0 + $1.y } / Double(ankles.count)
    return CGPoint(x: x, y: y)
  }

  /// 把原图按 letterbox 画进 960×960 BGRA 像素缓冲（灰边 114），RGB 由 Core ML 的 ImageType 转换。
  private static func letterboxedBuffer(_ cgImage: CGImage, letterbox: Letterbox) -> CVPixelBuffer? {
    let size = inputSize
    var buffer: CVPixelBuffer?
    let attributes: [CFString: Any] = [
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
    ]
    let status = CVPixelBufferCreate(
      kCFAllocatorDefault,
      size,
      size,
      kCVPixelFormatType_32BGRA,
      attributes as CFDictionary,
      &buffer
    )
    guard status == kCVReturnSuccess, let pixelBuffer = buffer else { return nil }
    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer),
          let context = CGContext(
            data: base,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
          ) else {
      return nil
    }
    let grey = CGFloat(paddingValue) / 255.0
    context.setFillColor(red: grey, green: grey, blue: grey, alpha: 1.0)
    context.fill(CGRect(x: 0, y: 0, width: size, height: size))
    // 位图上下文原点在左下、缓冲第 0 行是图像顶行，draw 本身就是正立的；不能再翻转 CTM，
    // 否则人会倒着送进模型。上方灰边为 top 像素，换成左下原点的 y 即 size - top - newHeight。
    context.interpolationQuality = .high
    context.draw(cgImage, in: CGRect(
      x: letterbox.left,
      y: size - letterbox.top - letterbox.newHeight,
      width: letterbox.newWidth,
      height: letterbox.newHeight
    ))
    return pixelBuffer
  }
}

enum CoreMLPoseDetectorError: Error, LocalizedError {
  case modelMissing(String)
  case invalidImage
  case inputBufferFailed
  case outputMissing(String)
  case unexpectedOutputShape([Int])

  var errorDescription: String? {
    switch self {
    case .modelMissing(let name):
      return "\(name).mlmodelc is missing from the ChoreoPose resource bundle. Add modules/choreo-pose/ios/Resources/\(name).mlpackage before building iOS; the Core ML engine does not fall back to Vision on its own."
    case .invalidImage:
      return "The decoded video frame has no pixels for the pose detector."
    case .inputBufferFailed:
      return "Could not build the 960×960 letterboxed input buffer for the pose model."
    case .outputMissing(let name):
      return "The Core ML pose model did not return the expected output \(name)."
    case .unexpectedOutputShape(let shape):
      return "Unexpected pose output shape \(shape); expected [1, 300, 57]."
    }
  }
}
