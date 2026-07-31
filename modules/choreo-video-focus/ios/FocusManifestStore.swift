import Foundation

final class FocusManifestStore {
  private let fileManager: FileManager

  init(fileManager: FileManager = .default) {
    self.fileManager = fileManager
  }

  func loadCheckpoint(jobId: String) throws -> FocusManifest? {
    let url = try manifestURL(jobId: jobId)
    guard fileManager.fileExists(atPath: url.path) else { return nil }
    return try JSONDecoder().decode(FocusManifest.self, from: Data(contentsOf: url))
  }

  func writeCheckpoint(_ manifest: FocusManifest) throws -> URL {
    let directory = try jobDirectory(jobId: manifest.jobId)
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)

    let manifestURL = directory.appendingPathComponent("analysis.json", isDirectory: false)
    let nextURL = directory.appendingPathComponent("analysis.next.json", isDirectory: false)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(manifest).write(to: nextURL, options: .atomic)

    if fileManager.fileExists(atPath: manifestURL.path) {
      _ = try fileManager.replaceItemAt(manifestURL, withItemAt: nextURL)
    } else {
      try fileManager.moveItem(at: nextURL, to: manifestURL)
    }
    return manifestURL
  }

  func manifestURL(jobId: String) throws -> URL {
    try jobDirectory(jobId: jobId).appendingPathComponent("analysis.json", isDirectory: false)
  }

  func partialExportURL(jobId: String) throws -> URL {
    try jobDirectory(jobId: jobId)
      .appendingPathComponent("\(jobId).partial.mp4", isDirectory: false)
  }

  func finalExportURL(jobId: String) throws -> URL {
    try videoFocusRoot()
      .appendingPathComponent("exports", isDirectory: true)
      .appendingPathComponent("\(jobId).mp4", isDirectory: false)
  }

  func validateOwnedURL(_ url: URL, jobId: String) throws -> URL {
    let resolvedURL = url.resolvingSymlinksInPath().standardizedFileURL
    let resolvedRoot = try resolvedVideoFocusRoot()
    let resolvedJobDirectory = try jobDirectory(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    let resolvedFinalURL = try finalExportURL(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    guard isContained(resolvedJobDirectory, in: resolvedRoot) else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard isContained(resolvedFinalURL, in: resolvedRoot) else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard isContained(resolvedURL, in: resolvedJobDirectory) || resolvedURL == resolvedFinalURL else {
      throw FocusAnalyzerError.invalidRequest
    }
    return resolvedURL
  }

  func deleteJobArtifacts(jobId: String, outputURL: URL?) throws {
    guard let manifest = try loadCheckpoint(jobId: jobId) else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard let sourceURL = localURL(manifest.sourceUri)?.resolvingSymlinksInPath().standardizedFileURL else {
      throw FocusAnalyzerError.invalidRequest
    }
    let resolvedRoot = try resolvedVideoFocusRoot()
    let jobDirectoryURL = try jobDirectory(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    let finalURL = try finalExportURL(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    guard isContained(jobDirectoryURL, in: resolvedRoot) else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard isContained(finalURL, in: resolvedRoot) else {
      throw FocusAnalyzerError.invalidRequest
    }
    if let outputURL {
      let validatedOutput = try validateOwnedURL(outputURL, jobId: jobId)
      guard validatedOutput == finalURL else { throw FocusAnalyzerError.invalidRequest }
    }
    guard !isContained(sourceURL, in: jobDirectoryURL), sourceURL != finalURL else {
      throw FocusAnalyzerError.invalidRequest
    }
    if fileManager.fileExists(atPath: jobDirectoryURL.path) {
      try fileManager.removeItem(at: jobDirectoryURL)
    }
    if fileManager.fileExists(atPath: finalURL.path) {
      try fileManager.removeItem(at: finalURL)
    }
  }

  func deletePendingJobArtifacts(jobId: String) throws {
    if try loadCheckpoint(jobId: jobId) != nil {
      try deleteJobArtifacts(jobId: jobId, outputURL: nil)
      return
    }
    let resolvedRoot = try resolvedVideoFocusRoot()
    let jobDirectoryURL = try jobDirectory(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    let finalURL = try finalExportURL(jobId: jobId).resolvingSymlinksInPath().standardizedFileURL
    guard isContained(jobDirectoryURL, in: resolvedRoot), isContained(finalURL, in: resolvedRoot) else {
      throw FocusAnalyzerError.invalidRequest
    }
    if fileManager.fileExists(atPath: jobDirectoryURL.path) {
      try fileManager.removeItem(at: jobDirectoryURL)
    }
    if fileManager.fileExists(atPath: finalURL.path) {
      try fileManager.removeItem(at: finalURL)
    }
  }

  func removeTransientOutputs(jobId: String) throws {
    let directory = try jobDirectory(jobId: jobId)
    let transientNames = [
      "analysis.next.json",
      "analysis.partial.json",
      "preview.jpg",
      "preview.mp4",
      "export.partial.mp4"
    ]
    for name in transientNames {
      let url = directory.appendingPathComponent(name, isDirectory: false)
      if fileManager.fileExists(atPath: url.path) {
        try fileManager.removeItem(at: url)
      }
    }
  }

  func jobDirectory(jobId: String) throws -> URL {
    guard FocusAnalysisRequest.isValidJobId(jobId) else {
      throw FocusAnalyzerError.invalidRequest
    }
    guard let applicationSupport = fileManager.urls(
      for: .applicationSupportDirectory,
      in: .userDomainMask
    ).first else {
      throw FocusAnalyzerError.invalidRequest
    }
    return applicationSupport
      .appendingPathComponent("video-focus", isDirectory: true)
      .appendingPathComponent(jobId, isDirectory: true)
  }

  private func videoFocusRoot() throws -> URL {
    guard let applicationSupport = fileManager.urls(
      for: .applicationSupportDirectory,
      in: .userDomainMask
    ).first else {
      throw FocusAnalyzerError.invalidRequest
    }
    return applicationSupport.appendingPathComponent("video-focus", isDirectory: true)
  }

  private func resolvedVideoFocusRoot() throws -> URL {
    guard let applicationSupport = fileManager.urls(
      for: .applicationSupportDirectory,
      in: .userDomainMask
    ).first else {
      throw FocusAnalyzerError.invalidRequest
    }
    let resolvedApplicationSupport = applicationSupport.resolvingSymlinksInPath().standardizedFileURL
    let resolvedRoot = try videoFocusRoot().resolvingSymlinksInPath().standardizedFileURL
    guard isContained(resolvedRoot, in: resolvedApplicationSupport) else {
      throw FocusAnalyzerError.invalidRequest
    }
    return resolvedRoot
  }

  private func isContained(_ child: URL, in parent: URL) -> Bool {
    child.path == parent.path || child.path.hasPrefix(parent.path + "/")
  }

  private func localURL(_ uri: String) -> URL? {
    if let url = URL(string: uri), url.isFileURL { return url }
    if !uri.contains("://") { return URL(fileURLWithPath: uri) }
    return nil
  }
}
