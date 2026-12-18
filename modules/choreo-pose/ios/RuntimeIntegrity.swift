import Darwin
import Foundation
import MachO

// 任务 H：运行环境完整性检测。
//
// 约束：本文件只检测、只汇报，不终止进程，不做任何降级动作——降级策略由业务层根据
// RiskLevel 决定。所有检测都必须吞掉自身的失败（返回 unavailable），不得抛出或崩溃。
//
// 下面带 @_cdecl 的函数是"关键函数"：打包脚本 scripts/generate-prologue-snapshot.mjs
// 在链接之后、签名之前按这些符号名从可执行文件里读出起始 4 字节写入快照，
// 运行时 checkPrologues() 再读内存里的同一位置做比对（被 inline hook 时序言会被改写）。

public enum RiskLevel: String {
  case clean
  case jailbroken
  case tampered
  case debugged
  case injected
}

public enum IntegrityCheckState: String {
  case pass
  case hit
  case unavailable
}

public struct IntegrityReport {
  public let level: RiskLevel
  public let checks: [String: IntegrityCheckState]
  public let findings: [String]

  public var asDictionary: [String: Any] {
    [
      "level": level.rawValue,
      "checks": checks.mapValues { $0.rawValue },
      "findings": findings,
    ]
  }
}

// MARK: - 关键函数（序言受快照校验）

/// 1 = 被跟踪（P_TRACED），0 = 未被跟踪，-1 = sysctl 失败。
@_cdecl("choreo_integrity_is_traced")
public func choreo_integrity_is_traced() -> Int32 {
  var info = kinfo_proc()
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
  var size = MemoryLayout<kinfo_proc>.stride
  let result = mib.withUnsafeMutableBufferPointer { buffer in
    sysctl(buffer.baseAddress, UInt32(buffer.count), &info, &size, nil, 0)
  }
  if result != 0 {
    return -1
  }
  return (info.kp_proc.p_flag & P_TRACED) != 0 ? 1 : 0
}

/// 已加载镜像里命中注入特征的个数。
@_cdecl("choreo_integrity_injection_hits")
public func choreo_integrity_injection_hits() -> Int32 {
  Int32(RuntimeIntegrity.injectedImageNames().count)
}

/// 越狱特征命中条数（0...3）：路径、沙箱外写入、fork 成功。
@_cdecl("choreo_integrity_jailbreak_signals")
public func choreo_integrity_jailbreak_signals() -> Int32 {
  Int32(RuntimeIntegrity.jailbreakSignals().count)
}

/// 1 = 签名结构完整，0 = 缺失/异常，-1 = 无法判断。
@_cdecl("choreo_integrity_signature_state")
public func choreo_integrity_signature_state() -> Int32 {
  RuntimeIntegrity.signatureState()
}

// MARK: - 汇总

public enum RuntimeIntegrity {
  /// 注入特征（大小写不敏感的子串匹配）。
  static let injectionMarkers = [
    "fridagadget",
    "libcycript",
    "mobilesubstrate",
    "substitute",
    "libhooker",
  ]

  static let jailbreakPaths = [
    "/Applications/Cydia.app",
    "/Applications/Sileo.app",
    "/Library/MobileSubstrate/MobileSubstrate.dylib",
    "/usr/lib/libhooker.dylib",
    "/usr/sbin/sshd",
    "/bin/bash",
    "/etc/apt",
    "/private/var/lib/apt",
    "/var/jb",
  ]

  static let snapshotResourceName = "choreo-integrity-prologue"
  static let prologueLength = 4

  private static let lock = NSLock()
  private static var denyAttachApplied = false

  /// 业务层入口。PT_DENY_ATTACH 默认关闭（Debug 与 Release 一致），这样 lldb attach 后能报 .debugged；
  /// 只有业务层显式传 denyAttach: true 才会开启，开启后本进程不可撤销。
  public static func evaluate(denyAttach: Bool = false) -> IntegrityReport {
    var checks: [String: IntegrityCheckState] = [:]
    var findings: [String] = []

    // 1. 调试器
    let traced = choreo_integrity_is_traced()
    switch traced {
    case 1:
      checks["debugger"] = .hit
      findings.append("debugger: P_TRACED is set")
    case 0:
      checks["debugger"] = .pass
    default:
      checks["debugger"] = .unavailable
    }
    // 已被跟踪时绝不能调 PT_DENY_ATTACH：内核会让本进程以 ENOTSUP 退出，等于崩溃。
    if denyAttach && traced == 0 {
      checks["denyAttach"] = applyDenyAttachOnce() ? .pass : .unavailable
    }

    // 2. 注入
    let injected = injectedImageNames()
    if injected.isEmpty {
      checks["injection"] = .pass
    } else {
      checks["injection"] = .hit
      findings.append(contentsOf: injected.map { "injection: \($0)" })
    }

    // 3. 关键函数序言
    let prologue = checkPrologues()
    checks["prologue"] = prologue.state
    findings.append(contentsOf: prologue.findings)

    // 4. 签名
    switch choreo_integrity_signature_state() {
    case 1:
      checks["signature"] = .pass
    case 0:
      checks["signature"] = .hit
      findings.append("signature: LC_CODE_SIGNATURE or _CodeSignature/CodeResources missing")
    default:
      checks["signature"] = .unavailable
    }

    // 5. 越狱（≥ 2 条才算）
    let signals = jailbreakSignals()
    checks["jailbreak"] = signals.count >= 2 ? .hit : .pass
    if !signals.isEmpty {
      findings.append(contentsOf: signals.map { "jailbreak-signal: \($0)" })
    }

    // 6. 汇总。调试器排在序言之前：lldb 软断点本身就会改写序言。
    let level: RiskLevel
    if checks["injection"] == .hit {
      level = .injected
    } else if checks["debugger"] == .hit {
      level = .debugged
    } else if checks["prologue"] == .hit || checks["signature"] == .hit {
      level = .tampered
    } else if checks["jailbreak"] == .hit {
      level = .jailbroken
    } else {
      level = .clean
    }
    return IntegrityReport(level: level, checks: checks, findings: findings)
  }

  // MARK: 1. PT_DENY_ATTACH

  private typealias PtraceFunction = @convention(c) (Int32, pid_t, UnsafeMutableRawPointer?, Int32) -> Int32
  private static let ptDenyAttach: Int32 = 31

  private static func applyDenyAttachOnce() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if denyAttachApplied {
      return true
    }
    // ptrace 不在 iOS 公开头文件里，经 dlsym 取。
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "ptrace") else {
      return false
    }
    let ptrace = unsafeBitCast(symbol, to: PtraceFunction.self)
    let result = ptrace(ptDenyAttach, 0, nil, 0)
    denyAttachApplied = result == 0
    return denyAttachApplied
  }

  // MARK: 2. dyld 镜像扫描

  static func injectedImageNames() -> [String] {
    var hits: [String] = []
    let count = _dyld_image_count()
    for index in 0..<count {
      guard let raw = _dyld_get_image_name(index) else { continue }
      let name = String(cString: raw)
      let lowered = name.lowercased()
      if injectionMarkers.contains(where: { lowered.contains($0) }) {
        hits.append(name)
      }
    }
    return hits
  }

  // MARK: 3. 序言快照

  struct PrologueResult {
    let state: IntegrityCheckState
    let findings: [String]
  }

  /// 运行时可取到的关键函数入口。键必须与快照里的 symbol 一致（含前导下划线）。
  static func criticalFunctionEntries() -> [String: UnsafeRawPointer] {
    let isTraced: @convention(c) () -> Int32 = choreo_integrity_is_traced
    let injectionHits: @convention(c) () -> Int32 = choreo_integrity_injection_hits
    let jailbreak: @convention(c) () -> Int32 = choreo_integrity_jailbreak_signals
    let signature: @convention(c) () -> Int32 = choreo_integrity_signature_state
    return [
      "_choreo_integrity_is_traced": unsafeBitCast(isTraced, to: UnsafeRawPointer.self),
      "_choreo_integrity_injection_hits": unsafeBitCast(injectionHits, to: UnsafeRawPointer.self),
      "_choreo_integrity_jailbreak_signals": unsafeBitCast(jailbreak, to: UnsafeRawPointer.self),
      "_choreo_integrity_signature_state": unsafeBitCast(signature, to: UnsafeRawPointer.self),
    ]
  }

  static func checkPrologues() -> PrologueResult {
    guard let url = Bundle.main.url(forResource: snapshotResourceName, withExtension: "json"),
          let data = try? Data(contentsOf: url),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          (json["format"] as? Int) == 1,
          let functions = json["functions"] as? [[String: Any]],
          !functions.isEmpty else {
      return PrologueResult(state: .unavailable, findings: ["prologue: snapshot missing or empty"])
    }
    let entries = criticalFunctionEntries()
    var findings: [String] = []
    var compared = 0
    for function in functions {
      guard let symbol = function["symbol"] as? String,
            let expectedHex = function["bytes"] as? String,
            let entry = entries[symbol] else {
        continue
      }
      let actual = (0..<prologueLength)
        .map { String(format: "%02x", entry.load(fromByteOffset: $0, as: UInt8.self)) }
        .joined()
      compared += 1
      if actual != expectedHex.lowercased() {
        findings.append("prologue: \(symbol) expected \(expectedHex) got \(actual)")
      }
    }
    if compared == 0 {
      return PrologueResult(state: .unavailable, findings: ["prologue: snapshot has no known symbols"])
    }
    return PrologueResult(state: findings.isEmpty ? .pass : .hit, findings: findings)
  }

  // MARK: 4. 签名
  //
  // SecStaticCodeCheckValidity 只在 macOS 的 Security.framework 公开；iOS SDK 没有，
  // 经 dlsym 调用属于私有 API。这里只做 iOS 上能用公开接口完成的结构性检查，
  // 偏差记录在 NOTES.md。

  static func signatureState() -> Int32 {
    guard let header = mainExecutableHeader() else {
      return -1
    }
    let hasSignatureCommand = hasLoadCommand(header, LC_CODE_SIGNATURE)
    let codeResources = Bundle.main.bundleURL
      .appendingPathComponent("_CodeSignature")
      .appendingPathComponent("CodeResources")
    let hasCodeResources = FileManager.default.fileExists(atPath: codeResources.path)
    return hasSignatureCommand && hasCodeResources ? 1 : 0
  }

  private static func mainExecutableHeader() -> UnsafePointer<mach_header_64>? {
    let count = _dyld_image_count()
    for index in 0..<count {
      guard let header = _dyld_get_image_header(index) else { continue }
      if header.pointee.filetype == UInt32(MH_EXECUTE) && header.pointee.magic == MH_MAGIC_64 {
        return UnsafeRawPointer(header).assumingMemoryBound(to: mach_header_64.self)
      }
    }
    return nil
  }

  private static func hasLoadCommand(_ header: UnsafePointer<mach_header_64>, _ command: Int32) -> Bool {
    var cursor = UnsafeRawPointer(header).advanced(by: MemoryLayout<mach_header_64>.size)
    for _ in 0..<header.pointee.ncmds {
      let loadCommand = cursor.load(as: load_command.self)
      if loadCommand.cmd == UInt32(command) {
        return true
      }
      if loadCommand.cmdsize == 0 {
        return false
      }
      cursor = cursor.advanced(by: Int(loadCommand.cmdsize))
    }
    return false
  }

  // MARK: 5. 越狱特征

  static func jailbreakSignals() -> [String] {
    var signals: [String] = []

    if let path = jailbreakPaths.first(where: { FileManager.default.fileExists(atPath: $0) }) {
      signals.append("path \(path)")
    }

    let probe = "/private/choreo-integrity-\(UUID().uuidString)"
    if (try? "probe".write(toFile: probe, atomically: false, encoding: .utf8)) != nil {
      signals.append("sandbox write \(probe)")
      try? FileManager.default.removeItem(atPath: probe)
    }

    if forkSucceeds() {
      signals.append("fork returned a child pid")
    }
    return signals
  }

  private typealias ForkFunction = @convention(c) () -> pid_t

  /// 沙箱内 fork 返回 -1。Swift 把 fork 标为 unavailable，所以经 dlsym 取。
  /// 子进程立即 _exit——这只结束探测用的子进程，不影响 App 本身。
  private static func forkSucceeds() -> Bool {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "fork") else {
      return false
    }
    let forkFunction = unsafeBitCast(symbol, to: ForkFunction.self)
    let pid = forkFunction()
    if pid == 0 {
      _exit(0)
    }
    if pid > 0 {
      var status: Int32 = 0
      waitpid(pid, &status, 0)
      return true
    }
    return false
  }
}
