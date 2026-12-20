import AVFoundation
import CoreGraphics
import CoreML
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// 诊断包专用（分支 diag/ipad-coreml，不进 main）：同一视频、同一时刻、同一份输入缓冲，
/// 分别用不同的 Core ML 计算配置跑现役模型，逐层记录框数。不改模型、不改检测参数、不写检测缓存。
enum DiagnosticProbe {
  enum ProbeError: Error, LocalizedError {
    case invalidRequest(String)
    case failed(String)
    var errorDescription: String? {
      switch self {
      case .invalidRequest(let message), .failed(let message): return message
      }
    }
  }

  // MARK: - 单帧对照（A1.2 / A1.3 / A1.4）

  static func probeFrames(_ request: [String: Any]) throws -> [String: Any] {
    guard let uri = request["uri"] as? String else { throw ProbeError.invalidRequest("Missing video uri.") }
    let times = (request["times"] as? [Double]) ?? [40, 105, 135, 160]
    let unitNames = (request["computeUnits"] as? [String]) ?? ["all", "cpuOnly"]
    let includeSolid = request["solid"] as? Bool ?? true
    let asset = AVURLAsset(url: videoURL(uri))

    guard let modelURL = CoreMLPoseDetector.modelURL(in: Bundle(for: ChoreoPoseModule.self)) else {
      throw ProbeError.failed("pose-960.mlmodelc not found in the app bundle.")
    }
    var models: [(name: String, model: MLModel)] = []
    var modelInfo: [[String: Any]] = []
    for name in unitNames {
      let config = MLModelConfiguration()
      config.computeUnits = computeUnits(name)
      let start = CFAbsoluteTimeGetCurrent()
      do {
        let model = try MLModel(contentsOf: modelURL, configuration: config)
        models.append((name, model))
        modelInfo.append(["computeUnits": name, "loadMs": ms(since: start), "ok": true])
      } catch {
        modelInfo.append(["computeUnits": name, "loadMs": ms(since: start), "ok": false, "error": error.localizedDescription])
      }
    }
    // 正式包实际走的路径：CoreMLPoseDetector() 用 MLModel(contentsOf:)、不带配置。
    let production = try? CoreMLPoseDetector()

    var inputs: [(label: String, requested: Double?, timestamp: Double?, image: CGImage, decoded: [String: Any])] = []
    var inputErrors: [[String: Any]] = []
    for time in times {
      do {
        let frame = try grabFrame(asset: asset, time: time)
        inputs.append((label: "t\(time)", requested: Optional(time), timestamp: Optional(frame.timestamp),
                       image: frame.image, decoded: frame.decoded))
      } catch {
        inputErrors.append(["requested": time, "error": error.localizedDescription])
      }
    }
    if includeSolid {
      let size = inputs.first.map { ($0.image.width, $0.image.height) } ?? (1920, 1080)
      if let solid = solidImage(width: size.0, height: size.1, grey: 114) {
        let noDecode: [String: Any] = [:]
        inputs.append((label: "solid-114", requested: nil, timestamp: nil, image: solid, decoded: noDecode))
      }
    }

    var frames: [[String: Any]] = []
    for input in inputs {
      let image = input.image
      let letterbox = CoreMLPoseDetector.Letterbox(imageWidth: image.width, imageHeight: image.height)
      var entry: [String: Any] = [
        "label": input.label,
        "image": imageInfo(image),
        "decodedBuffer": input.decoded,
        "letterbox": ["ratio": letterbox.ratio, "left": letterbox.left, "top": letterbox.top,
                      "newWidth": letterbox.newWidth, "newHeight": letterbox.newHeight] as [String: Any],
      ]
      if let requested = input.requested { entry["requestedTime"] = requested }
      if let timestamp = input.timestamp { entry["timestamp"] = timestamp }
      guard let buffer = CoreMLPoseDetector.letterboxedBuffer(image, letterbox: letterbox) else {
        entry["error"] = "letterbox buffer failed"
        frames.append(entry)
        continue
      }
      entry["inputBuffer"] = bufferStats(buffer)
      if let png = pngBase64(buffer) { entry["inputPngBase64"] = png }

      var runs: [[String: Any]] = []
      for (name, model) in models {
        var run: [String: Any] = ["computeUnits": name]
        do {
          let provider = try MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: buffer)])
          let start = CFAbsoluteTimeGetCurrent()
          let prediction = try model.prediction(from: provider)
          run["forwardMs"] = ms(since: start)
          guard let output = prediction.featureValue(for: "var_1570")?.multiArrayValue else {
            throw ProbeError.failed("output var_1570 missing")
          }
          run["raw"] = outputStats(output)
          let decoded = try CoreMLPoseDetector.decode(output, letterbox: letterbox, imageWidth: image.width, imageHeight: image.height)
          let kept = decoded.filter { $0.confidence >= VideoDetectionExporter.minimumScore }
          run["swiftDecodedCount"] = decoded.count
          run["afterScoreFilterCount"] = kept.count
          run["boxes"] = kept.map(boxRow)
        } catch {
          run["error"] = error.localizedDescription
        }
        runs.append(run)
      }
      if let production {
        var run: [String: Any] = ["computeUnits": "production-default"]
        do {
          let start = CFAbsoluteTimeGetCurrent()
          let observations = try production.detect(cgImage: image, timestampMilliseconds: Int((input.timestamp ?? 0) * 1000))
          run["totalMs"] = ms(since: start)
          let kept = observations.filter { $0.confidence >= VideoDetectionExporter.minimumScore }
          run["swiftDecodedCount"] = observations.count
          run["afterScoreFilterCount"] = kept.count
          run["boxes"] = kept.map(boxRow)
        } catch {
          run["error"] = error.localizedDescription
        }
        runs.append(run)
      }
      entry["runs"] = runs
      frames.append(entry)
    }

    return [
      "schema": "choreo-diag-frames/1",
      "createdAt": ISO8601DateFormatter().string(from: Date()),
      "device": deviceInfo(),
      "video": videoInfo(asset: asset, uri: uri),
      "models": modelInfo,
      "productionDetectorLoaded": production != nil,
      "inputErrors": inputErrors,
      "frames": frames,
    ]
  }

  // MARK: - 整段（A1.5，只在单帧都正常时用）：走正式检测函数，不写检测缓存

  static func summarizeWholeVideo(_ request: [String: Any]) throws -> [String: Any] {
    guard let uri = request["uri"] as? String else { throw ProbeError.invalidRequest("Missing video uri.") }
    let asset = AVURLAsset(url: videoURL(uri))
    let before = deviceInfo()
    let detector = try CoreMLPoseDetector()
    let started = CFAbsoluteTimeGetCurrent()
    let result = try VideoDetectionExporter.run(asset: asset, uri: uri, engine: .coreml, detector: detector)
    let wall = ms(since: started)
    let frames = result["frames"] as? [[String: Any]] ?? []
    var histogram: [String: Int] = [:]
    var perFrame: [[Double]] = []
    for frame in frames {
      let count = (frame["d"] as? [[Double]])?.count ?? 0
      histogram[String(count), default: 0] += 1
      perFrame.append([frame["t"] as? Double ?? -1, Double(count)])
    }
    var summary = result
    summary.removeValue(forKey: "frames")
    summary.removeValue(forKey: "descriptors")
    return [
      "schema": "choreo-diag-video/1",
      "createdAt": ISO8601DateFormatter().string(from: Date()),
      "deviceBefore": before,
      "deviceAfter": deviceInfo(),
      "wallMs": wall,
      "nativeSummary": summary,
      "countHistogram": histogram,
      "perFrameCounts": perFrame,
    ]
  }

  // MARK: - 工具

  private static func computeUnits(_ name: String) -> MLComputeUnits {
    switch name {
    case "cpuOnly": return .cpuOnly
    case "cpuAndGPU": return .cpuAndGPU
    case "cpuAndNeuralEngine": return .cpuAndNeuralEngine
    default: return .all
    }
  }

  private static func ms(since start: CFAbsoluteTime) -> Double {
    (CFAbsoluteTimeGetCurrent() - start) * 1000.0
  }

  private static func videoURL(_ uri: String) -> URL {
    if let url = URL(string: uri), url.scheme != nil { return url }
    return URL(fileURLWithPath: uri)
  }

  /// 和点名取画面同一条解码路径（DetectionFrameReader），取第一帧 ≥ time 的画面。
  private static func grabFrame(asset: AVAsset, time: Double) throws -> (image: CGImage, timestamp: Double, decoded: [String: Any]) {
    let reader = try DetectionFrameReader(asset: asset, startSeconds: max(0, time - 1.0))
    defer { reader.cancel() }
    var chosen: (CGImage, Double, [String: Any])?
    var more = true
    while more {
      more = try autoreleasepool { () -> Bool in
        guard let sample = try reader.nextSample() else { return false }
        guard sample.timestamp.isFinite else { return true }
        if sample.timestamp + 0.001 >= time || chosen == nil {
          chosen = (try reader.image(from: sample.buffer), sample.timestamp, pixelBufferInfo(sample.buffer))
        }
        return sample.timestamp + 0.001 < time
      }
    }
    guard let frame = chosen else { throw ProbeError.failed("no frame at \(time)s") }
    return frame
  }

  private static func pixelBufferInfo(_ buffer: CVPixelBuffer) -> [String: Any] {
    let format = CVPixelBufferGetPixelFormatType(buffer)
    var info: [String: Any] = [
      "width": CVPixelBufferGetWidth(buffer),
      "height": CVPixelBufferGetHeight(buffer),
      "pixelFormat": fourCC(format),
      "bytesPerRow": CVPixelBufferGetBytesPerRow(buffer),
    ]
    if let attachments = CVBufferCopyAttachments(buffer, .shouldPropagate) as? [String: Any] {
      info["attachments"] = attachments.mapValues { "\($0)" }
    }
    return info
  }

  private static func fourCC(_ code: OSType) -> String {
    let bytes = [24, 16, 8, 0].map { UInt8((code >> $0) & 0xff) }
    let text = String(bytes: bytes, encoding: .ascii) ?? ""
    return text.allSatisfy({ $0.isASCII && !$0.isNewline }) ? "\(text)(\(code))" : "\(code)"
  }

  private static func imageInfo(_ image: CGImage) -> [String: Any] {
    [
      "width": image.width, "height": image.height,
      "bitsPerComponent": image.bitsPerComponent, "bitsPerPixel": image.bitsPerPixel,
      "bytesPerRow": image.bytesPerRow,
      "alphaInfo": image.alphaInfo.rawValue, "bitmapInfo": image.bitmapInfo.rawValue,
      "colorSpace": (image.colorSpace?.name as String?) ?? "nil",
    ]
  }

  private static func solidImage(width: Int, height: Int, grey: UInt8) -> CGImage? {
    guard let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    let value = CGFloat(grey) / 255.0
    context.setFillColor(red: value, green: value, blue: value, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
  }

  /// 960×960 BGRA 输入缓冲：各通道均值、FNV-1a 校验和、9 个固定位置的像素，可和电脑同一帧的 letterbox 比对。
  private static func bufferStats(_ buffer: CVPixelBuffer) -> [String: Any] {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return ["error": "no base address"] }
    let pointer = base.assumingMemoryBound(to: UInt8.self)
    var sums = [Double](repeating: 0, count: 4)
    var hash: UInt64 = 0xcbf29ce484222325
    for y in 0..<height {
      let row = pointer + y * rowBytes
      for x in 0..<width {
        for c in 0..<4 {
          let value = row[x * 4 + c]
          sums[c] += Double(value)
          if c < 3 { hash = (hash ^ UInt64(value)) &* 0x100000001b3 }
        }
      }
    }
    let count = Double(width * height)
    var samples: [[Int]] = []
    for fy in [0.25, 0.5, 0.75] {
      for fx in [0.25, 0.5, 0.75] {
        let x = Int(Double(width) * fx), y = Int(Double(height) * fy)
        let p = pointer + y * rowBytes + x * 4
        samples.append([x, y, Int(p[2]), Int(p[1]), Int(p[0])])  // x, y, R, G, B
      }
    }
    return [
      "width": width, "height": height, "pixelFormat": fourCC(CVPixelBufferGetPixelFormatType(buffer)),
      "meanB": sums[0] / count, "meanG": sums[1] / count, "meanR": sums[2] / count, "meanA": sums[3] / count,
      "fnv1aRGB": String(hash, radix: 16), "samplesXYRGB": samples,
    ]
  }

  private static func pngBase64(_ buffer: CVPixelBuffer) -> String? {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer),
          let context = CGContext(
            data: base, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer),
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
          ),
          let image = context.makeImage() else { return nil }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return (data as Data).base64EncodedString()
  }

  /// 模型原始输出：数据类型、形状、步长、各门槛下的行数、NaN/Inf 个数、最高分，前 10 行（按分数）前 15 列。
  private static func outputStats(_ output: MLMultiArray) -> [String: Any] {
    let shape = output.shape.map { $0.intValue }
    var stats: [String: Any] = [
      "dataType": output.dataType.rawValue, "shape": shape, "strides": output.strides.map { $0.intValue },
    ]
    guard shape.count == 3 else { return stats }
    let rows = shape[1], cols = shape[2]
    func v(_ r: Int, _ c: Int) -> Double {
      output[[NSNumber(value: 0), NSNumber(value: r), NSNumber(value: c)]].doubleValue
    }
    var nonFinite = 0
    var scored: [(Int, Double)] = []
    var atLeast001 = 0, atLeast03 = 0, atLeast05 = 0, class0At001 = 0
    var maxScore = -Double.infinity
    for r in 0..<rows {
      for c in 0..<cols where !v(r, c).isFinite { nonFinite += 1 }
      let score = v(r, 4)
      guard score.isFinite else { continue }
      maxScore = max(maxScore, score)
      if score >= 0.001 { atLeast001 += 1; if Int(v(r, 5).rounded()) == 0 { class0At001 += 1 } }
      if score >= 0.3 { atLeast03 += 1 }
      if score >= 0.5 { atLeast05 += 1 }
      scored.append((r, score))
    }
    let top = scored.sorted { $0.1 > $1.1 }.prefix(10).map { item in
      (0..<min(15, cols)).map { v(item.0, $0) }
    }
    stats["rowsScoreAtLeast0001"] = atLeast001
    stats["rowsScoreAtLeast0001Class0"] = class0At001
    stats["rowsScoreAtLeast03"] = atLeast03
    stats["rowsScoreAtLeast05"] = atLeast05
    stats["nonFiniteValues"] = nonFinite
    stats["maxScore"] = maxScore.isFinite ? maxScore : -1
    stats["topRowsFirst15"] = top
    return stats
  }

  private static func boxRow(_ o: DetectionObservation) -> [Double] {
    [Double(o.bbox.minX), Double(o.bbox.minY), Double(o.bbox.maxX), Double(o.bbox.maxY), o.confidence]
  }

  private static func deviceInfo() -> [String: Any] {
    var system = utsname()
    uname(&system)
    let machine = withUnsafeBytes(of: &system.machine) { raw in
      String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
    }
    let process = ProcessInfo.processInfo
    var info: [String: Any] = [
      "machine": machine,
      "os": process.operatingSystemVersionString,
      "processorCount": process.processorCount,
      "physicalMemory": process.physicalMemory,
      "thermalState": process.thermalState.rawValue,
      "lowPowerMode": process.isLowPowerModeEnabled,
    ]
    return info
  }

  private static func videoInfo(asset: AVAsset, uri: String) -> [String: Any] {
    var info: [String: Any] = ["durationSeconds": CMTimeGetSeconds(asset.duration)]
    if let attributes = try? FileManager.default.attributesOfItem(atPath: videoURL(uri).path) {
      info["fileBytes"] = (attributes[.size] as? NSNumber)?.intValue ?? -1
    }
    if let track = asset.tracks(withMediaType: .video).first {
      info["naturalSize"] = [track.naturalSize.width, track.naturalSize.height]
      let t = track.preferredTransform
      info["preferredTransform"] = [t.a, t.b, t.c, t.d, t.tx, t.ty]
      info["nominalFrameRate"] = track.nominalFrameRate
      info["estimatedDataRate"] = track.estimatedDataRate
      if let description = track.formatDescriptions.first {
        let format = description as! CMFormatDescription
        info["codec"] = fourCC(CMFormatDescriptionGetMediaSubType(format))
        if let extensions = CMFormatDescriptionGetExtensions(format) as? [String: Any] {
          info["formatExtensions"] = extensions.filter { !$0.key.contains("Atoms") }.mapValues { "\($0)" }
        }
      }
    }
    return info
  }
}
