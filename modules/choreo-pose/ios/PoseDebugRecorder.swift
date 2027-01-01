import CoreML
import Foundation

/// 临时调试记录（仅在请求带 `debug: true` 时启用；JS 侧由 EXPO_PUBLIC_CHOREO_DEBUG=1 打开）。
///
/// 记录 Core ML 模型加载结果、最近一帧前向耗时、`var_1570` 前 5 行原始值与人数 / 分数范围，
/// 供分析页顶部调试条读取（`getPoseDebugSnapshot`），并写入 Library/Caches/debug-pose.json，
/// 便于在没有设备控制台的 Windows 环境下通过系统分享导出。
///
/// 写盘节奏：开始 / 模型加载结果 / 每 `frameWriteInterval` 帧 / 分析结束（成功或失败）各覆盖写一次；
/// 其余帧只更新内存，避免写盘干扰逐帧耗时。
final class PoseDebugRecorder {
  static let shared = PoseDebugRecorder()
  static let fileName = "debug-pose.json"
  static let frameWriteInterval = 30
  static let rowCount = 5
  /// 每行导出的原始列：6 个框值 + 前 3 个关键点的 (x, y, vis)。
  static let columnsPerRow = 15

  private let lock = NSLock()
  private var enabled = false
  private var snapshot: [String: Any] = [:]
  private var frameIndex = 0
  private var forwardCount = 0
  private var forwardTotalMs = 0.0
  private var forwardMinMs = Double.infinity
  private var forwardMaxMs = 0.0

  var isEnabled: Bool {
    lock.lock(); defer { lock.unlock() }
    return enabled
  }

  /// 每次 detectVideo 开始时调用；关闭时清空，避免沿用上一次的值。
  func begin(enabled: Bool, engine: String, uri: String) {
    lock.lock()
    self.enabled = enabled
    frameIndex = 0
    forwardCount = 0
    forwardTotalMs = 0
    forwardMinMs = .infinity
    forwardMaxMs = 0
    if enabled {
      let modelStatus: [String: Any] = ["status": engine == "coreml" ? "loading" : "not-used (engine=\(engine))"]
      snapshot = [
        "schema": "choreo-pose-debug/1",
        "startedAt": Self.isoNow(),
        "updatedAt": Self.isoNow(),
        "device": Self.deviceInfo(),
        "engine": engine,
        "inputUri": uri,
        "model": modelStatus,
        "filePath": Self.fileURL()?.absoluteString ?? "",
      ]
    } else {
      snapshot = [:]
    }
    let toWrite = snapshot
    lock.unlock()
    if enabled { Self.write(toWrite) }
  }

  func recordModelLoaded(model: MLModel, compiledURL: URL, loadMilliseconds: Double) {
    guard isEnabled else { return }
    let description = model.modelDescription
    var input = "?"
    if let image = description.inputDescriptionsByName["image"]?.imageConstraint {
      input = "\(image.pixelsWide)x\(image.pixelsHigh)"
    }
    var output = "?"
    if let shape = description.outputDescriptionsByName["var_1570"]?.multiArrayConstraint?.shape {
      output = shape.map { $0.stringValue }.joined(separator: ",")
    }
    let weightURL = compiledURL.appendingPathComponent("weights/weight.bin")
    let weightBytes = Self.fileSize(weightURL)
    update { snapshot in
      snapshot["model"] = [
        "status": "loaded",
        "compiledPath": compiledURL.lastPathComponent,
        "inputShape": input,
        "outputShape": output,
        "summary": "\(input) -> \(output)",
        "weightFile": weightBytes == nil ? "missing" : "weights/weight.bin",
        "weightBytes": weightBytes ?? 0,
        "compiledModelBytes": Self.directorySize(compiledURL),
        "loadMilliseconds": Self.round(loadMilliseconds),
        "inputNames": Array(description.inputDescriptionsByName.keys).sorted(),
        "outputNames": Array(description.outputDescriptionsByName.keys).sorted(),
      ] as [String: Any]
    }
  }

  func recordModelFailure(_ error: Error) {
    guard isEnabled else { return }
    let nsError = error as NSError
    update { snapshot in
      snapshot["model"] = [
        "status": "failed",
        "error": error.localizedDescription,
        "errorDomain": nsError.domain,
        "errorCode": nsError.code,
        "errorDetail": String(describing: error),
        "underlying": (nsError.userInfo[NSUnderlyingErrorKey] as? NSError).map { String(describing: $0) } ?? "",
      ] as [String: Any]
    }
  }

  /// 本次分析预计送进检测器的抽样帧数（时长 × sampleFps）。
  func setExpectedFrameCount(_ count: Int) {
    guard isEnabled else { return }
    lock.lock()
    snapshot["expectedFrameCount"] = count
    lock.unlock()
  }

  func recordAnalysisError(_ error: Error) {
    guard isEnabled else { return }
    update { snapshot in
      snapshot["analysisError"] = error.localizedDescription
      snapshot["finished"] = "failed"
    }
  }

  /// 分析成功结束：写最终版。
  func finish() {
    guard isEnabled else { return }
    update { snapshot in
      snapshot["finished"] = "ok"
    }
  }

  func recordFrame(
    timestampMilliseconds: Int,
    imageWidth: Int,
    imageHeight: Int,
    forwardMilliseconds: Double,
    output: MLMultiArray,
    observations: [DetectionObservation],
    trackingFloor: Double
  ) {
    guard isEnabled else { return }
    let shape = output.shape.map { $0.intValue }
    var rows: [[Any]] = []
    if shape.count == 3 {
      let rowLimit = min(Self.rowCount, shape[1])
      let columnLimit = min(Self.columnsPerRow, shape[2])
      for row in 0..<rowLimit {
        var values: [Any] = []
        for column in 0..<columnLimit {
          let value = output[[NSNumber(value: 0), NSNumber(value: row), NSNumber(value: column)]].doubleValue
          values.append(Self.jsonNumber(value))
        }
        rows.append(values)
      }
    }
    let tracked = observations.filter { $0.confidence >= trackingFloor }
    let trackedScores = tracked.map(\.confidence)
    let rawScores = observations.map(\.confidence)

    lock.lock()
    frameIndex += 1
    forwardCount += 1
    forwardTotalMs += forwardMilliseconds
    forwardMinMs = min(forwardMinMs, forwardMilliseconds)
    forwardMaxMs = max(forwardMaxMs, forwardMilliseconds)
    let stats: [String: Any] = [
      "count": forwardCount,
      "meanMilliseconds": Self.round(forwardTotalMs / Double(forwardCount)),
      "minMilliseconds": Self.round(forwardMinMs),
      "maxMilliseconds": Self.round(forwardMaxMs),
    ]
    snapshot["updatedAt"] = Self.isoNow()
    snapshot["forwardStats"] = stats
    snapshot["lastFrame"] = [
      "frameIndex": frameIndex,
      "timestampMilliseconds": timestampMilliseconds,
      "imageSize": "\(imageWidth)x\(imageHeight)",
      "forwardMilliseconds": Self.round(forwardMilliseconds),
      "outputShape": shape.map(String.init).joined(separator: ","),
      "rowColumns": "x1,y1,x2,y2,score,cls,k0x,k0y,k0v,k1x,k1y,k1v,k2x,k2y,k2v",
      "firstRows": rows,
      "personCount": tracked.count,
      "personScoreMin": Self.optionalScore(trackedScores.min()),
      "personScoreMax": Self.optionalScore(trackedScores.max()),
      "personThreshold": trackingFloor,
      "rawCandidateCount": observations.count,
      "rawScoreMin": Self.optionalScore(rawScores.min()),
      "rawScoreMax": Self.optionalScore(rawScores.max()),
    ] as [String: Any]
    let toWrite: [String: Any]? = frameIndex % Self.frameWriteInterval == 0 ? snapshot : nil
    lock.unlock()
    if let toWrite { Self.write(toWrite) }
  }

  func currentSnapshot() -> [String: Any] {
    lock.lock(); defer { lock.unlock() }
    return snapshot
  }

  // MARK: - helpers

  private func update(_ body: (inout [String: Any]) -> Void) {
    lock.lock()
    body(&snapshot)
    snapshot["updatedAt"] = Self.isoNow()
    let toWrite = snapshot
    lock.unlock()
    Self.write(toWrite)
  }

  private static func fileURL() -> URL? {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
      .appendingPathComponent(fileName)
  }

  private static func write(_ snapshot: [String: Any]) {
    guard let url = fileURL(),
          JSONSerialization.isValidJSONObject(snapshot),
          let data = try? JSONSerialization.data(withJSONObject: snapshot, options: [.prettyPrinted, .sortedKeys]) else {
      return
    }
    try? data.write(to: url, options: .atomic)
  }

  private static func fileSize(_ url: URL) -> Int? {
    (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue
  }

  private static func directorySize(_ url: URL) -> Int {
    guard let enumerator = FileManager.default.enumerator(
      at: url, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]
    ) else { return 0 }
    var total = 0
    for case let fileURL as URL in enumerator {
      let values = try? fileURL.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
      if values?.isRegularFile == true { total += values?.fileSize ?? 0 }
    }
    return total
  }

  private static func deviceInfo() -> [String: Any] {
    var systemInfo = utsname()
    uname(&systemInfo)
    let machine = withUnsafePointer(to: &systemInfo.machine) {
      $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
    }
    return [
      "machine": machine,
      "systemVersion": ProcessInfo.processInfo.operatingSystemVersionString,
    ]
  }

  private static func isoNow() -> String {
    ISO8601DateFormatter().string(from: Date())
  }

  private static func round(_ value: Double, digits: Int = 2) -> Double {
    guard value.isFinite else { return 0 }
    let factor = pow(10.0, Double(digits))
    return (value * factor).rounded() / factor
  }

  private static func optionalScore(_ value: Double?) -> Any {
    guard let value else { return NSNull() }
    return round(value, digits: 4)
  }

  /// JSONSerialization 不接受 NaN / Inf，原样保留为字符串以免丢失异常值。
  private static func jsonNumber(_ value: Double) -> Any {
    value.isFinite ? value : String(value)
  }
}
