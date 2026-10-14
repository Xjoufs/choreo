import CoreGraphics
import Vision

final class VisionPoseDetector: NativePoseDetector {
  let modelName = "apple-vision-2d"

  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation] {
    let request = VNDetectHumanBodyPoseRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    try handler.perform([request])

    let width = Double(cgImage.width)
    let height = Double(cgImage.height)
    return try (request.results ?? []).compactMap { observation in
      let recognized = try observation.recognizedPoints(.all)
      let visible = recognized.filter { $0.value.confidence >= 0.1 }
      guard !visible.isEmpty else { return nil }

      let keypoints = visible.map { name, point in
        NativePoseKeypoint(
          name: name.rawValue.rawValue,
          x: Double(point.location.x) * width,
          y: (1.0 - Double(point.location.y)) * height,
          score: Double(point.confidence)
        )
      }
      let bbox = boundingBox(for: keypoints)
      let footPoint = averageFootPoint(
        keypoints: keypoints,
        preferredNames: [
          VNHumanBodyPoseObservation.JointName.leftAnkle.rawValue.rawValue,
          VNHumanBodyPoseObservation.JointName.rightAnkle.rawValue.rawValue
        ],
        fallback: CGPoint(x: bbox.midX, y: bbox.maxY)
      )
      let confidence = keypoints.reduce(0.0) { $0 + $1.score } / Double(keypoints.count)
      return DetectionObservation(
        confidence: confidence,
        keypoints: keypoints,
        bbox: bbox,
        footPoint: footPoint
      )
    }
  }

  private func boundingBox(for keypoints: [NativePoseKeypoint]) -> CGRect {
    let xs = keypoints.map(\.x)
    let ys = keypoints.map(\.y)
    return CGRect(
      x: xs.min() ?? 0,
      y: ys.min() ?? 0,
      width: max(0, (xs.max() ?? 0) - (xs.min() ?? 0)),
      height: max(0, (ys.max() ?? 0) - (ys.min() ?? 0))
    )
  }

  private func averageFootPoint(
    keypoints: [NativePoseKeypoint],
    preferredNames: [String],
    fallback: CGPoint
  ) -> CGPoint {
    let feet = keypoints.filter { point in
      preferredNames.contains(point.name)
    }
    guard !feet.isEmpty else { return fallback }
    return CGPoint(
      x: feet.reduce(0.0) { $0 + $1.x } / Double(feet.count),
      y: feet.reduce(0.0) { $0 + $1.y } / Double(feet.count)
    )
  }
}
