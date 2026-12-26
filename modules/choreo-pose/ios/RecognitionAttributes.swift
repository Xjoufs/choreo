import ActivityKit
import Foundation

// Compiled by the app and the WidgetKit extension. Never put video identifiers or user data here.
struct RecognitionAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    let phase: String
    let percentage: Int?
  }
}
