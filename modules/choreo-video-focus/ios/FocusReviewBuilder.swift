import Foundation

struct FocusReviewEvent {
  let timeMs: Int
  let reason: FocusReviewReason
}

final class FocusReviewBuilder {
  private let sampleIntervalMs: Int
  private var events: [FocusReviewEvent] = []

  init(sampleIntervalMs: Int) {
    self.sampleIntervalMs = max(0, sampleIntervalMs)
  }

  func append(reasons: [FocusReviewReason], timeMs: Int) {
    for reason in reasons {
      events.append(FocusReviewEvent(timeMs: timeMs, reason: reason))
    }
  }

  func append(reason: FocusReviewReason, timeMs: Int) {
    events.append(FocusReviewEvent(timeMs: timeMs, reason: reason))
  }

  func intervals() -> [FocusReviewInterval] {
    merge(events.map { event in
      FocusReviewInterval(
        id: "\(event.reason.rawValue)-\(event.timeMs)",
        startMs: event.timeMs,
        endMs: event.timeMs,
        reason: event.reason,
        resolved: false,
        mandatory: true
      )
    })
  }

  func merge(_ intervals: [FocusReviewInterval]) -> [FocusReviewInterval] {
    let reasons: [FocusReviewReason] = [
      .targetLost,
      .identityUncertain,
      .targetFaceUncertain,
      .faceTrackGap
    ]
    var merged: [FocusReviewInterval] = []

    for reason in reasons {
      let matching = intervals
        .filter { $0.reason.rawValue == reason.rawValue }
        .sorted { left, right in
          left.startMs < right.startMs ||
            (left.startMs == right.startMs && left.endMs < right.endMs)
        }
      var current: FocusReviewInterval?
      for interval in matching {
        guard let currentInterval = current else {
          current = interval
          continue
        }

        let gap = interval.startMs - currentInterval.endMs
        if gap <= sampleIntervalMs {
          current = FocusReviewInterval(
            id: currentInterval.id,
            startMs: currentInterval.startMs,
            endMs: max(currentInterval.endMs, interval.endMs),
            reason: currentInterval.reason,
            resolved: currentInterval.resolved && interval.resolved,
            mandatory: currentInterval.mandatory || interval.mandatory
          )
        } else {
          merged.append(currentInterval)
          current = interval
        }
      }
      if let current {
        merged.append(current)
      }
    }

    return merged.sorted { left, right in
      left.startMs < right.startMs ||
        (left.startMs == right.startMs && left.endMs < right.endMs)
    }
  }
}
