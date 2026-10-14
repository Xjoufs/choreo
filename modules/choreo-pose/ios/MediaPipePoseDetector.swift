import CoreGraphics
import UIKit

#if canImport(MediaPipeTasksVision)
import MediaPipeTasksVision

final class MediaPipePoseDetector: NativePoseDetector {
  let modelName = "mediapipe-pose-landmarker"
  private let landmarker: PoseLandmarker

  init(modelURL: URL, expectedPeople: Int, selectsTargets: Bool = false) throws {
    let options = PoseLandmarkerOptions()
    options.baseOptions.modelAssetPath = modelURL.path
    options.runningMode = .video
    options.numPoses = selectsTargets ? 8 : max(1, min(expectedPeople + 1, 8))
    options.minPoseDetectionConfidence = 0.35
    options.minPosePresenceConfidence = 0.35
    options.minTrackingConfidence = 0.35
    landmarker = try PoseLandmarker(options: options)
  }

  func detect(cgImage: CGImage, timestampMilliseconds: Int) throws -> [DetectionObservation] {
    let image = try MPImage(uiImage: UIImage(cgImage: cgImage))
    let result = try landmarker.detect(
      videoFrame: image,
      timestampInMilliseconds: timestampMilliseconds
    )
    let width = Double(cgImage.width)
    let height = Double(cgImage.height)

    return result.landmarks.compactMap { landmarks in
      guard !landmarks.isEmpty else { return nil }
      let keypoints = landmarks.enumerated().map { index, landmark in
        let score = landmark.visibility?.doubleValue ?? landmark.presence?.doubleValue ?? 0.0
        return NativePoseKeypoint(
          name: Self.landmarkName(index),
          x: Double(landmark.x) * width,
          y: Double(landmark.y) * height,
          score: score
        )
      }
      let xs = keypoints.map(\.x)
      let ys = keypoints.map(\.y)
      let bbox = CGRect(
        x: xs.min() ?? 0,
        y: ys.min() ?? 0,
        width: max(0, (xs.max() ?? 0) - (xs.min() ?? 0)),
        height: max(0, (ys.max() ?? 0) - (ys.min() ?? 0))
      )
      let footIndices = [27, 28, 29, 30, 31, 32].filter { $0 < keypoints.count }
      let footPoint = footIndices.isEmpty
        ? CGPoint(x: bbox.midX, y: bbox.maxY)
        : CGPoint(
            x: footIndices.reduce(0.0) { $0 + keypoints[$1].x } / Double(footIndices.count),
            y: footIndices.reduce(0.0) { $0 + keypoints[$1].y } / Double(footIndices.count)
          )
      return DetectionObservation(
        confidence: keypoints.reduce(0.0) { $0 + $1.score } / Double(keypoints.count),
        keypoints: keypoints,
        bbox: bbox,
        footPoint: footPoint
      )
    }
  }

  private static func landmarkName(_ index: Int) -> String {
    let names = [
      "nose", "left_eye_inner", "left_eye", "left_eye_outer", "right_eye_inner",
      "right_eye", "right_eye_outer", "left_ear", "right_ear", "mouth_left",
      "mouth_right", "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
      "left_wrist", "right_wrist", "left_pinky", "right_pinky", "left_index",
      "right_index", "left_thumb", "right_thumb", "left_hip", "right_hip",
      "left_knee", "right_knee", "left_ankle", "right_ankle", "left_heel",
      "right_heel", "left_foot_index", "right_foot_index"
    ]
    return index < names.count ? names[index] : "pose_\(index)"
  }
}
#endif
