import CoreGraphics

enum NativePoseEngine: String {
  case vision2D = "vision-2d"
  case mediaPipe = "mediapipe"
  case coreml = "coreml"
}

struct NativePoseKeypoint {
  let name: String
  let x: Double
  let y: Double
  let score: Double
}

struct DetectionObservation {
  let confidence: Double
  let keypoints: [NativePoseKeypoint]
  let bbox: CGRect
  let footPoint: CGPoint
}

protocol NativePoseDetector {
  var modelName: String { get }
  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation]
}
