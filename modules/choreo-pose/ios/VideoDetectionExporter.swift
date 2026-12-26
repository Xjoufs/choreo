import AVFoundation
import CoreGraphics
import CoreImage
import Foundation
import UIKit
import Vision

/// 全片 10 Hz 检测 + 衣着颜色描述子导出，供 JS 侧的离线身份阶段使用
/// （短轨迹 → 交叉判定 → 3 次点名硬锚 → 外观全局分配 → 二次认领，见 src/cv/identity）。
///
/// 这里只产出「每个 10 Hz 帧的检测框 + 分数 + 脚点 + 颜色描述子」，不做任何跟踪或身份判断。
/// 参数与研究链 `t1_identity.DEFAULTS` 对齐：分数 ≥ 0.3 的检测才导出（`min_score`），
/// 分数 ≥ 0.5 的才算颜色描述子（`clean_min_score`：只有干净样本进外观计算）。
enum VideoDetectionExporter {
  static let detectionFps = 10.0
  static let minimumScore = 0.3
  static let descriptorMinimumScore = 0.5
  /// 每行：3 个区域有效标记 + 3 × 136 维直方图，全部量化成 UInt16（值 × 65535）。
  static let descriptorRowWidth = 3 + ColourDescriptor.regionCount * ColourDescriptor.dimension
  /// 每行检测在 8 个基本列之后附带的关键点（顺序固定，JS 侧 `EXPORTED_KEYPOINTS` 与之一致）。
  static let exportedKeypointNames = ["left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle"]
  /// Apple Vision 2D 引擎的关节名不一样（髋 = upLeg、膝 = leg、踝 = foot）：按同样顺序对照，两种引擎都能导出（审查 2026-11-30 建议 3）。
  static let visionKeypointNames: [String] = {
    let joints: [VNHumanBodyPoseObservation.JointName] = [.leftHip, .rightHip, .leftKnee, .rightKnee, .leftAnkle, .rightAnkle]
    return joints.map { $0.rawValue.rawValue }
  }()

  /// 只比较同一解码帧。正常引擎一旦检出多人就停止，不为正常片段完整跑两遍模型。
  static func compareBackends(asset: AVAsset) throws -> [[Int]] {
    let duration = CMTimeGetSeconds(asset.duration)
    guard duration.isFinite, duration >= 2 else { return [] }
    let token = DetectionProgress.shared.begin(expected: 0)
    defer { DetectionProgress.shared.end(token: token) }
    let primary = try CoreMLPoseDetector()
    var cpu: CoreMLPoseDetector?
    var samples: [[Int]] = []
    var lastTime = -1.0
    for fraction in [0.5, 0.25, 0.75, 0.125, 0.875] {
      if DetectionProgress.shared.shouldStop(token: token) { return [] }
      let counts: [Int]? = try autoreleasepool {
        let reader = try DetectionFrameReader(asset: asset, startSeconds: fraction * duration)
        defer { reader.cancel() }
        guard let sample = try reader.nextSample(), sample.timestamp.isFinite,
              abs(sample.timestamp - fraction * duration) < 0.12,
              abs(sample.timestamp - lastTime) > 0.1 else { return nil }
        lastTime = sample.timestamp
        let image = try reader.image(from: sample.buffer)
        let ms = Int(sample.timestamp * 1000)
        let count = try primary.detect(cgImage: image, timestampMilliseconds: ms)
          .filter { $0.confidence >= minimumScore }.count
        if count > 1 { return [count, 0] }
        if cpu == nil { cpu = try CoreMLPoseDetector(cpuOnly: true) }
        guard let alternate = cpu else { return nil }
        let boxes = try alternate.detect(cgImage: image, timestampMilliseconds: ms)
          .filter { $0.confidence >= 0.65 }.map { $0.bbox }
        var distinct: [CGRect] = []
        for box in boxes where box.width > 0 && box.height > 0 {
          let overlaps = distinct.contains { other in
            let hit = box.intersection(other)
            return !hit.isNull && hit.width * hit.height > 0.5 * min(box.width * box.height, other.width * other.height)
          }
          if !overlaps { distinct.append(box) }
        }
        return [count, distinct.count]
      }
      if let counts {
        if counts[0] > 1 { return [] }
        samples.append(counts)
      }
    }
    return samples
  }

  static func run(
    asset: AVAsset, uri: String, engine: NativePoseEngine, detector: NativePoseDetector
  ) throws -> [String: Any] {
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0 else {
      throw VideoDetectionError.invalidVideo
    }
    let token = DetectionProgress.shared.begin(
      expected: max(Int(ceil(durationSeconds * detectionFps)), 1)
    )
    defer { DetectionProgress.shared.end(token: token) }

    let reader = try DetectionFrameReader(asset: asset, startSeconds: 0)
    defer { reader.cancel() }
    let processingStart = CFAbsoluteTimeGetCurrent()
    var frames: [[String: Any]] = []
    var descriptorWords: [UInt16] = []
    var descriptorCount = 0
    var nextDetectionTime = 0.0
    var lastTimestamp: Double?
    var maximumFrameGapSeconds = 0.0
    var skippedTimestampCount = 0
    var imageWidth = 0
    var imageHeight = 0
    var pixels: FramePixels?

    var hasMoreFrames = true
    while hasMoreFrames {
      if DetectionProgress.shared.shouldStop(token: token) {
        throw VideoDetectionError.cancelled
      }
      hasMoreFrames = try autoreleasepool { () -> Bool in
        guard let sample = try reader.nextSample() else { return false }
        let timestamp = sample.timestamp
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
        // 两次 10 Hz 检测之间的帧不解码成图像，直接跳过。
        guard timestamp + 0.000001 >= nextDetectionTime else { return true }
        nextDetectionTime = (floor(timestamp * detectionFps + 0.000001) + 1) / detectionFps

        let cgImage = try reader.image(from: sample.buffer)
        imageWidth = cgImage.width
        imageHeight = cgImage.height
        let observations = try detector.detect(
          cgImage: cgImage, timestampMilliseconds: Int(timestamp * 1000.0)
        ).filter { $0.confidence >= minimumScore }

        var rows: [[Double]] = []
        rows.reserveCapacity(observations.count)
        let needsPixels = observations.contains { $0.confidence >= descriptorMinimumScore }
        if needsPixels {
          if pixels == nil || pixels!.width != cgImage.width || pixels!.height != cgImage.height {
            pixels = FramePixels(width: cgImage.width, height: cgImage.height)
          }
          pixels?.draw(cgImage)
        }
        for observation in observations {
          var descriptorIndex = -1.0
          if observation.confidence >= descriptorMinimumScore, let framePixels = pixels,
             let descriptor = ColourDescriptor.describe(observation: observation, pixels: framePixels) {
            descriptorIndex = Double(descriptorCount)
            descriptorCount += 1
            descriptor.appendQuantised(to: &descriptorWords)
          }
          var row: [Double] = [
            Double(observation.bbox.minX), Double(observation.bbox.minY),
            Double(observation.bbox.maxX), Double(observation.bbox.maxY),
            observation.confidence,
            Double(observation.footPoint.x), Double(observation.footPoint.y),
            descriptorIndex,
          ]
          // 第 9 列起：髋、膝、踝 6 个关键点（左髋、右髋、左膝、右膝、左踝、右踝），每点 x、y、分数。
          // 认人第 2 步用来定地面点（支撑脚）和身高（髋到踝），不受甩头发、举手撑大的框影响（2026-11-30）。
          // 旧解析只读前 8 列，多出来的列不影响它。
          for (index, name) in Self.exportedKeypointNames.enumerated() {
            let visionName = Self.visionKeypointNames[index]
            if let point = observation.keypoints.first(where: { $0.name == name || $0.name == visionName }) {
              row.append(contentsOf: [point.x, point.y, point.score])
            } else {
              row.append(contentsOf: [0, 0, 0])
            }
          }
          rows.append(row)
        }
        frames.append(["t": timestamp, "d": rows])
        DetectionProgress.shared.advance(token: token)
        return true
      }
    }
    guard !frames.isEmpty else { throw VideoDetectionError.invalidVideo }

    let descriptorData = descriptorWords.withUnsafeBufferPointer { Data(buffer: $0) }
    return [
      "engine": engine.rawValue,
      "platform": "ios",
      "model": detector.modelName,
      "detectionFps": detectionFps,
      "durationSeconds": durationSeconds,
      "imageSize": ["width": Double(imageWidth), "height": Double(imageHeight)],
      "processingTimeSeconds": CFAbsoluteTimeGetCurrent() - processingStart,
      "frames": frames,
      "descriptors": descriptorData.base64EncodedString(),
      "descriptorRowWidth": descriptorRowWidth,
      "descriptorCount": descriptorCount,
      "diagnostics": [
        "source": "native",
        "inputUri": uri,
        "decodedFrameCount": reader.decodedFrameCount,
        "detectionFrameCount": frames.count,
        "skippedTimestampCount": skippedTimestampCount,
        "maximumFrameGapSeconds": maximumFrameGapSeconds,
        "minimumScore": minimumScore,
        "descriptorMinimumScore": descriptorMinimumScore,
      ] as [String: Any],
    ]
  }

  /// 取某一时刻的画面（与检测走同一条解码与旋转路径，保证点名时看到的就是被检测的那一帧）。
  static func extractFrame(asset: AVAsset, timeSeconds: Double, maxDimension: Int) throws -> [String: Any] {
    let durationSeconds = CMTimeGetSeconds(asset.duration)
    guard durationSeconds.isFinite, durationSeconds > 0, timeSeconds.isFinite, timeSeconds >= 0 else {
      throw VideoDetectionError.invalidVideo
    }
    let reader = try DetectionFrameReader(asset: asset, startSeconds: max(0, timeSeconds - 1.0))
    defer { reader.cancel() }
    var chosen: (image: CGImage, timestamp: Double)?
    var hasMoreFrames = true
    while hasMoreFrames {
      hasMoreFrames = try autoreleasepool { () -> Bool in
        guard let sample = try reader.nextSample() else { return false }
        guard sample.timestamp.isFinite else { return true }
        // 目标帧之前的帧只记最后一帧兜底；到达目标时刻即停止。
        if sample.timestamp + 0.001 >= timeSeconds || chosen == nil {
          let image = try reader.image(from: sample.buffer)
          chosen = (image, sample.timestamp)
        }
        return sample.timestamp + 0.001 < timeSeconds
      }
    }
    guard let frame = chosen else { throw VideoDetectionError.invalidVideo }
    let width = frame.image.width
    let height = frame.image.height
    let scale = min(1.0, Double(max(maxDimension, 64)) / Double(max(width, height)))
    let outputWidth = max(Int((Double(width) * scale).rounded()), 1)
    let outputHeight = max(Int((Double(height) * scale).rounded()), 1)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: outputWidth, height: outputHeight), format: format
    )
    let source = UIImage(cgImage: frame.image)
    let data = renderer.jpegData(withCompressionQuality: 0.85) { _ in
      source.draw(in: CGRect(x: 0, y: 0, width: outputWidth, height: outputHeight))
    }
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent("choreo-anchor-\(UUID().uuidString).jpg")
    try data.write(to: url, options: .atomic)
    return [
      "uri": url.absoluteString,
      "timestamp": frame.timestamp,
      "imageSize": ["width": Double(width), "height": Double(height)],
    ]
  }
}

enum VideoDetectionError: Error, LocalizedError {
  case invalidVideo
  case cancelled
  case decodeFailed(String)

  var errorDescription: String? {
    switch self {
    case .invalidVideo:
      return "The video could not be read for detection."
    case .cancelled:
      return "Detection was cancelled."
    case .decodeFailed(let message):
      return message
    }
  }
}

/// 检测进度与取消标记。JS 侧轮询 `getDetectionProgress`；新一次运行或 `cancelDetection` 都会让旧运行停下。
final class DetectionProgress {
  static let shared = DetectionProgress()
  private let lock = NSLock()
  private var token = 0
  private var processed = 0
  private var expected = 0
  private var running = false
  private var cancelled = false

  func begin(expected: Int) -> Int {
    lock.lock()
    defer { lock.unlock() }
    token += 1
    processed = 0
    self.expected = expected
    running = true
    cancelled = false
    return token
  }

  func advance(token: Int) {
    lock.lock()
    defer { lock.unlock() }
    if token == self.token { processed += 1 }
  }

  func end(token: Int) {
    lock.lock()
    defer { lock.unlock() }
    if token == self.token { running = false }
  }

  func cancel() {
    lock.lock()
    defer { lock.unlock() }
    cancelled = true
  }

  func shouldStop(token: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelled || token != self.token
  }

  var snapshot: [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    return ["processed": processed, "expected": expected, "running": running]
  }
}

/// 连续解码；只有需要检测的帧才转成 CGImage。
private final class DetectionFrameReader {
  private let reader: AVAssetReader
  private let output: AVAssetReaderTrackOutput
  private let transform: CGAffineTransform
  private let context = CIContext(options: [.cacheIntermediates: false])
  private(set) var decodedFrameCount = 0

  init(asset: AVAsset, startSeconds: Double) throws {
    guard let track = asset.tracks(withMediaType: .video).first else {
      throw VideoDetectionError.invalidVideo
    }
    transform = track.preferredTransform
    reader = try AVAssetReader(asset: asset)
    if startSeconds > 0 {
      reader.timeRange = CMTimeRange(
        start: CMTime(seconds: startSeconds, preferredTimescale: 600), duration: .positiveInfinity
      )
    }
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw VideoDetectionError.invalidVideo }
    reader.add(output)
    guard reader.startReading() else { throw reader.error ?? VideoDetectionError.invalidVideo }
  }

  func nextSample() throws -> (buffer: CVPixelBuffer, timestamp: Double)? {
    guard let sample = output.copyNextSampleBuffer() else {
      if reader.status == .failed {
        throw reader.error ?? VideoDetectionError.decodeFailed("Video decoding stopped before completion.")
      }
      return nil
    }
    guard let buffer = CMSampleBufferGetImageBuffer(sample) else {
      throw VideoDetectionError.decodeFailed("A decoded video frame has no image buffer.")
    }
    decodedFrameCount += 1
    return (buffer, CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)))
  }

  /// `preferredTransform` 按左上原点定义，CIImage 是左下原点：先翻到左上、施加变换、再翻回去，
  /// 竖拍（旋转 90°）的视频才是正立的。
  func image(from buffer: CVPixelBuffer) throws -> CGImage {
    let source = CIImage(cvPixelBuffer: buffer)
    let flipIn = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: source.extent.height)
    let flipOut = CGAffineTransform(scaleX: 1, y: -1)
    let oriented = source.transformed(by: flipIn.concatenating(transform).concatenating(flipOut))
    guard let cgImage = context.createCGImage(oriented, from: oriented.extent) else {
      throw VideoDetectionError.decodeFailed("A decoded video frame could not be oriented.")
    }
    return cgImage
  }

  func cancel() { reader.cancelReading() }
}

/// 一帧的 RGBX 像素（第 0 行是画面顶行），供颜色描述子按区域取样。
final class FramePixels {
  let width: Int
  let height: Int
  let bytesPerRow: Int
  let data: UnsafeMutablePointer<UInt8>
  private let context: CGContext?

  init(width: Int, height: Int) {
    self.width = width
    self.height = height
    bytesPerRow = width * 4
    let capacity = max(width * height * 4, 4)
    let storage = UnsafeMutablePointer<UInt8>.allocate(capacity: capacity)
    storage.initialize(repeating: 0, count: capacity)
    data = storage
    context = CGContext(
      data: storage, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    )
  }

  deinit { data.deallocate() }

  func draw(_ image: CGImage) {
    context?.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  }
}

/// 关键点分区衣着颜色描述子（与研究链 `t1_colour.py` 同一定义）：
/// 躯干（左右肩 + 左右髋四边形，向质心收 15%）、大腿（髋→膝，半宽 0.25 × 髋宽）、
/// 小腿（膝→踝，半宽 0.2 × 髋宽）三个区域各一个 136 维 HSV 直方图：
/// 饱和度 < 40 的像素按明度 8 格记「无彩色」，其余按 H 8 × S 4 × V 4；L1 归一。
/// 关键点置信度 < 0.3 的区域无效。没有 COCO-17 关键点的检测器按框比例切三条水平带。
struct ColourDescriptor {
  static let regionCount = 3
  static let dimension = 8 + 8 * 4 * 4
  static let keypointConfidence = 0.3
  private static let boxRegions: [(Double, Double, Double, Double)] = [
    (0.20, 0.50, 0.25, 0.75), (0.50, 0.72, 0.25, 0.75), (0.72, 0.95, 0.25, 0.75),
  ]

  var valid: [Bool]
  var histograms: [[Float]]

  func appendQuantised(to words: inout [UInt16]) {
    for flag in valid { words.append(flag ? 1 : 0) }
    for histogram in histograms {
      for value in histogram {
        words.append(UInt16(max(0, min(65535, (Double(value) * 65535.0).rounded()))))
      }
    }
  }

  static func describe(observation: DetectionObservation, pixels: FramePixels) -> ColourDescriptor? {
    var descriptor = ColourDescriptor(
      valid: [Bool](repeating: false, count: regionCount),
      histograms: [[Float]](repeating: [Float](repeating: 0, count: dimension), count: regionCount)
    )
    let keypoints = observation.keypoints
    if keypoints.count == 17, keypoints[5].name == "left_shoulder", keypoints[16].name == "right_ankle" {
      describeByKeypoints(keypoints, pixels: pixels, into: &descriptor)
    } else {
      describeByBox(observation.bbox, pixels: pixels, into: &descriptor)
    }
    return descriptor.valid.contains(true) ? descriptor : nil
  }

  private static func describeByKeypoints(
    _ keypoints: [NativePoseKeypoint], pixels: FramePixels, into descriptor: inout ColourDescriptor
  ) {
    let leftShoulder = 5, rightShoulder = 6, leftHip = 11, rightHip = 12
    let leftKnee = 13, rightKnee = 14, leftAnkle = 15, rightAnkle = 16
    func ok(_ index: Int) -> Bool { keypoints[index].score >= keypointConfidence }
    func point(_ index: Int) -> (Double, Double) { (keypoints[index].x, keypoints[index].y) }

    var hipWidth = 0.0
    if ok(leftHip), ok(rightHip) {
      let a = point(leftHip), b = point(rightHip)
      hipWidth = ((a.0 - b.0) * (a.0 - b.0) + (a.1 - b.1) * (a.1 - b.1)).squareRoot()
    }
    if ok(leftShoulder), ok(rightShoulder), ok(leftHip), ok(rightHip) {
      let quad = [point(leftShoulder), point(rightShoulder), point(rightHip), point(leftHip)]
      let centreX = quad.reduce(0.0) { $0 + $1.0 } / 4.0
      let centreY = quad.reduce(0.0) { $0 + $1.1 } / 4.0
      let shrunk = quad.map { (centreX + ($0.0 - centreX) * 0.85, centreY + ($0.1 - centreY) * 0.85) }
      if let histogram = regionHistogram(polygon: shrunk, pixels: pixels) {
        descriptor.histograms[0] = histogram
        descriptor.valid[0] = true
      }
    }
    let bands: [(Int, Int, Int, Double)] = [
      (1, leftHip, leftKnee, 0.25), (1, rightHip, rightKnee, 0.25),
      (2, leftKnee, leftAnkle, 0.2), (2, rightKnee, rightAnkle, 0.2),
    ]
    for (region, from, to, width) in bands {
      guard hipWidth > 0, ok(from), ok(to) else { continue }
      let polygon = band(point(from), point(to), halfWidth: max(width * hipWidth, 2.0))
      guard let histogram = regionHistogram(polygon: polygon, pixels: pixels) else { continue }
      if descriptor.valid[region] {
        for index in 0..<dimension {
          descriptor.histograms[region][index] = (descriptor.histograms[region][index] + histogram[index]) / 2.0
        }
      } else {
        descriptor.histograms[region] = histogram
        descriptor.valid[region] = true
      }
    }
  }

  private static func describeByBox(
    _ bbox: CGRect, pixels: FramePixels, into descriptor: inout ColourDescriptor
  ) {
    let x1 = Double(bbox.minX), y1 = Double(bbox.minY)
    let width = Double(bbox.width), height = Double(bbox.height)
    for (region, fractions) in boxRegions.enumerated() {
      let (fy0, fy1, fx0, fx1) = fractions
      let quad = [
        (x1 + fx0 * width, y1 + fy0 * height), (x1 + fx1 * width, y1 + fy0 * height),
        (x1 + fx1 * width, y1 + fy1 * height), (x1 + fx0 * width, y1 + fy1 * height),
      ]
      if let histogram = regionHistogram(polygon: quad, pixels: pixels) {
        descriptor.histograms[region] = histogram
        descriptor.valid[region] = true
      }
    }
  }

  /// 线段 a→b 两侧各 halfWidth 的四边形。
  private static func band(
    _ a: (Double, Double), _ b: (Double, Double), halfWidth: Double
  ) -> [(Double, Double)] {
    let dx = b.0 - a.0, dy = b.1 - a.1
    var nx = -dy, ny = dx
    let norm = (nx * nx + ny * ny).squareRoot()
    if norm > 1e-6 {
      nx = nx / norm * halfWidth
      ny = ny / norm * halfWidth
    } else {
      nx = halfWidth
      ny = 0
    }
    return [(a.0 + nx, a.1 + ny), (b.0 + nx, b.1 + ny), (b.0 - nx, b.1 - ny), (a.0 - nx, a.1 - ny)]
  }

  /// 多边形（顶点取整）内像素的 L1 归一直方图；区域太小或没有像素时返回 nil。
  private static func regionHistogram(polygon: [(Double, Double)], pixels: FramePixels) -> [Float]? {
    let points = polygon.map { (Int($0.0.rounded(.toNearestOrEven)), Int($0.1.rounded(.toNearestOrEven))) }
    guard let minX = points.map({ $0.0 }).min(), let maxX = points.map({ $0.0 }).max(),
          let minY = points.map({ $0.1 }).min(), let maxY = points.map({ $0.1 }).max() else { return nil }
    let x0 = max(minX, 0), y0 = max(minY, 0)
    let x1 = min(maxX + 1, pixels.width), y1 = min(maxY + 1, pixels.height)
    guard x1 - x0 >= 2, y1 - y0 >= 2 else { return nil }

    var counts = [Int](repeating: 0, count: dimension)
    var total = 0
    let count = points.count
    for y in y0..<y1 {
      var left = Double.greatestFiniteMagnitude
      var right = -Double.greatestFiniteMagnitude
      for index in 0..<count {
        let a = points[index], b = points[(index + 1) % count]
        if a.1 == b.1 {
          if a.1 == y {
            left = min(left, Double(min(a.0, b.0)))
            right = max(right, Double(max(a.0, b.0)))
          }
          continue
        }
        if y < min(a.1, b.1) || y > max(a.1, b.1) { continue }
        let x = Double(a.0) + Double(y - a.1) * Double(b.0 - a.0) / Double(b.1 - a.1)
        left = min(left, x)
        right = max(right, x)
      }
      guard left <= right else { continue }
      let from = max(Int(left.rounded(.up)), x0)
      let to = min(Int(right.rounded(.down)), x1 - 1)
      guard from <= to else { continue }
      var pointer = pixels.data + y * pixels.bytesPerRow + from * 4
      for _ in from...to {
        counts[bin(red: Int(pointer[0]), green: Int(pointer[1]), blue: Int(pointer[2]))] += 1
        pointer += 4
      }
      total += to - from + 1
    }
    guard total > 0 else { return nil }
    return counts.map { Float($0) / Float(total) }
  }

  /// OpenCV 8 位 HSV 约定（H 0..179、S/V 0..255）下的直方图格号。
  private static func bin(red: Int, green: Int, blue: Int) -> Int {
    let value = max(red, max(green, blue))
    let minimum = min(red, min(green, blue))
    let delta = value - minimum
    let saturation = value == 0 ? 0 : Int((Double(255 * delta) / Double(value)).rounded())
    if saturation < 40 {
      return min(value * 8 / 256, 7)
    }
    var hueDegrees: Double
    if value == red {
      hueDegrees = 60.0 * Double(green - blue) / Double(delta)
    } else if value == green {
      hueDegrees = 120.0 + 60.0 * Double(blue - red) / Double(delta)
    } else {
      hueDegrees = 240.0 + 60.0 * Double(red - green) / Double(delta)
    }
    if hueDegrees < 0 { hueDegrees += 360.0 }
    var hue = Int((hueDegrees / 2.0).rounded())
    if hue >= 180 { hue -= 180 }
    return 8 + min(hue * 8 / 180, 7) * 16 + min((saturation - 40) * 4 / 216, 3) * 4 + min(value * 4 / 256, 3)
  }
}
