import CoreGraphics
import Vision

struct FocusFrameObservations {
  let bodies: [FocusBodyObservation]
  let faces: [FocusFaceObservation]
}

final class FocusVisionDetector {
  func detect(in image: CGImage) throws -> FocusFrameObservations {
    let bodyRequest = VNDetectHumanBodyPoseRequest()
    let faceRequest = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try handler.perform([bodyRequest, faceRequest])

    let bodies = try (bodyRequest.results ?? []).compactMap(bodyObservation)
    let faces = (faceRequest.results ?? [])
      .filter { observation in observation.confidence > 0.1 }
      .map { observation in
        FocusFaceObservation(
          bbox: topLeftBBox(from: observation.boundingBox),
          confidence: Double(observation.confidence)
        )
      }
    return FocusFrameObservations(bodies: bodies, faces: faces)
  }

  private func bodyObservation(_ observation: VNHumanBodyPoseObservation) throws -> FocusBodyObservation? {
    let recognizedPoints = try observation.recognizedPoints(.all)
    let usablePoints = recognizedPoints.values.filter { point in
      point.confidence >= 0.2 &&
        (0.0...1.0).contains(point.location.x) &&
        (0.0...1.0).contains(point.location.y)
    }
    guard usablePoints.count >= 6 else { return nil }

    let xs = usablePoints.map { $0.location.x }
    let ys = usablePoints.map { $0.location.y }
    guard
      let minX = xs.min(),
      let maxX = xs.max(),
      let minY = ys.min(),
      let maxY = ys.max()
    else {
      return nil
    }

    let rectangle = CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    let confidence = usablePoints.reduce(0.0) { $0 + Double($1.confidence) } / Double(usablePoints.count)
    return FocusBodyObservation(bbox: topLeftBBox(from: rectangle), confidence: confidence)
  }

  private func topLeftBBox(from rectangle: CGRect) -> FocusBBox {
    FocusBBox(
      x1: Double(rectangle.minX),
      y1: Double(1.0 - rectangle.maxY),
      x2: Double(rectangle.maxX),
      y2: Double(1.0 - rectangle.minY)
    )
  }
}
