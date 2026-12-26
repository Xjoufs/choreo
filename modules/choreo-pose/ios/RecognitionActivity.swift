import ActivityKit
import Foundation
import UIKit

/// One activity for the foreground scan. Serialise updates so a late progress tick cannot overwrite a result.
@MainActor
final class RecognitionActivity {
  static let shared = RecognitionActivity()
  private typealias Scan = Activity<RecognitionAttributes>
  private var current: Scan?
  private var tail: Task<Void, Never>?
  private var cleanedUp = false

  func publish(_ phase: String, percentage: Int) {
    let previous = tail
    tail = Task { @MainActor in
      await previous?.value
      await self.apply(phase, percentage: percentage)
    }
  }

  private func apply(_ phase: String, percentage: Int) async {
    if !cleanedUp {
      cleanedUp = true
      for old in Scan.activities {
        await old.end(nil, dismissalPolicy: .immediate)
      }
    }
    let terminal = ["finished", "interrupted", "failed", "cancelled"].contains(phase)
    let showProgress = phase == "detecting" || phase == "paused"
    let percent = showProgress && (0...100).contains(percentage) ? percentage : nil
    let state = RecognitionAttributes.ContentState(phase: phase, percentage: percent)
    let content = ActivityContent(state: state, staleDate: terminal ? nil : Date().addingTimeInterval(75))
    if terminal {
      guard let scan = current else { return }
      current = nil
      let policy: ActivityUIDismissalPolicy = phase == "cancelled" ? .immediate : .after(Date().addingTimeInterval(45))
      await scan.end(content, dismissalPolicy: policy)
    } else if let scan = current {
      await scan.update(content)
    } else if phase != "paused", UIApplication.shared.applicationState == .active,
              ActivityAuthorizationInfo().areActivitiesEnabled {
      current = try? Scan.request(attributes: RecognitionAttributes(), content: content, pushType: nil)
    }
  }
}
