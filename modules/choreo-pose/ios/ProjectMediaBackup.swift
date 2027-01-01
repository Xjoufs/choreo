import Foundation
import ExpoModulesCore
import UIKit

// The user decides only whether iOS may include project videos. No video is moved.
enum ProjectMediaBackup {
  private static let lock = NSLock()
  private static let preference = "choreostage.includeProjectVideos.v1"

  enum PolicyError: Error { case unexpectedType, unverifiable }

  static func apply(_ requested: Bool? = nil) throws -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return try reconcile(
      requested,
      current: UserDefaults.standard.bool(forKey: preference),
      persist: { UserDefaults.standard.set($0, forKey: preference) },
      markExcluded: { excluded in
        let folder = try documents().appendingPathComponent("choreostage-media", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try setExcluded(excluded, url: folder, type: .typeDirectory)
      }
    )
  }

  static func reconcile(
    _ requested: Bool?, current: Bool,
    persist: (Bool) -> Void, markExcluded: (Bool) throws -> Void
  ) throws -> Bool {
    let include = requested ?? current
    // Honor a withdrawal even if file protection prevents changing the flag right now.
    if requested == false { persist(false) }
    do {
      try markExcluded(!include)
    } catch {
      if include { try? markExcluded(true) }
      throw error
    }
    if requested == true { persist(true) }
    return include
  }

  static func refresh() {
    // A blocked legacy log must not prevent excluding the media folder or vice versa.
    _ = try? apply()
    if let log = try? documents().appendingPathComponent("debug-pose.json") {
      try? setExcluded(true, url: log, type: .typeRegular)
    }
  }

  private static func documents() throws -> URL {
    try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
  }

  private static func setExcluded(_ excluded: Bool, url: URL, type: FileAttributeType) throws {
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    guard attributes[.type] as? FileAttributeType == type else { throw PolicyError.unexpectedType }
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = excluded
    try target.setResourceValues(values)
    target.removeAllCachedResourceValues()
    guard try target.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == excluded
    else { throw PolicyError.unverifiable }
  }
}

public final class ChoreoBackupSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    ProjectMediaBackup.refresh()
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    ProjectMediaBackup.refresh()
  }
}
