import Foundation

final class FocusJobRegistry {
  private let lock = NSLock()
  private var cancelledJobIds = Set<String>()
  private var activeJobIds = Set<String>()
  private var jobIOLocks: [String: NSLock] = [:]

  func begin(jobId: String) throws {
    lock.lock()
    defer { lock.unlock() }
    guard !activeJobIds.contains(jobId) else {
      throw FocusAnalyzerError.jobAlreadyRunning
    }
    guard cancelledJobIds.remove(jobId) == nil else {
      throw FocusAnalyzerError.cancelled
    }
    activeJobIds.insert(jobId)
  }

  func finish(jobId: String) {
    lock.lock()
    defer { lock.unlock() }
    activeJobIds.remove(jobId)
    cancelledJobIds.remove(jobId)
  }

  func cancel(jobId: String) {
    lock.lock()
    defer { lock.unlock() }
    cancelledJobIds.insert(jobId)
  }

  func isCancelled(jobId: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelledJobIds.contains(jobId)
  }

  func withJobIOLock<T>(jobId: String, operation: () throws -> T) rethrows -> T {
    let jobIOLock: NSLock
    lock.lock()
    if let existingLock = jobIOLocks[jobId] {
      jobIOLock = existingLock
    } else {
      let newLock = NSLock()
      jobIOLocks[jobId] = newLock
      jobIOLock = newLock
    }
    lock.unlock()

    jobIOLock.lock()
    defer { jobIOLock.unlock() }
    return try operation()
  }
}
