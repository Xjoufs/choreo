import Foundation
import CoreGraphics

struct FocusCropPlanner {
  // Shared constants — must match TypeScript crop.ts
  static let headMargin = 0.20
  static let footMargin = 0.08
  static let sideMargin = 0.35
  static let maxCenterMovementPerSecond = 0.12
  static let maxScaleChangePerSecond = 0.18

  struct Crop {
    let timeMs: Int
    let normalizedCrop: CGRect
  }

  static func plan(
    targetSamples: [FocusTargetSample],
    sourceWidth: Double,
    sourceHeight: Double,
    aspectRatio: String // "source" or "9:16"
  ) throws -> [Crop] {
    guard !targetSamples.isEmpty else {
      throw FocusCropPlannerError.emptySamples
    }
    guard sourceWidth > 0, sourceWidth.isFinite, sourceHeight > 0, sourceHeight.isFinite else {
      throw FocusCropPlannerError.invalidSourceDimensions
    }
    guard aspectRatio == "source" || aspectRatio == "9:16" else {
      throw FocusCropPlannerError.invalidAspectRatio
    }

    let sorted = targetSamples.sorted { $0.timeMs < $1.timeMs }

    // Validate individual samples before planning
    var prevTime: Int?
    for (index, sample) in sorted.enumerated() {
      guard sample.timeMs >= 0 else {
        throw FocusCropPlannerError.invalidTimeMs(index: index, timeMs: sample.timeMs)
      }
      guard isValidBBox(sample.bbox) else {
        throw FocusCropPlannerError.invalidBBox(index: index, timeMs: sample.timeMs)
      }
      if let prev = prevTime, sample.timeMs <= prev {
        throw FocusCropPlannerError.duplicateOrOutOfOrderTime(index: index, timeMs: sample.timeMs)
      }
      prevTime = sample.timeMs
    }

    var crops: [Crop] = []

    for (index, sample) in sorted.enumerated() {
      if sample.state == .lost {
        guard index > 0 else {
          throw FocusCropPlannerError.firstSampleLost(timeMs: sample.timeMs)
        }
        // Copy previous crop byte-for-byte
        let prev = crops[index - 1]
        crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: prev.normalizedCrop))
        continue
      }

      let expanded = expandAndFit(
        bbox: sample.bbox,
        aspectRatio: aspectRatio,
        sourceWidth: sourceWidth,
        sourceHeight: sourceHeight
      )

      let finalCrop: CGRect
      if sample.state == .tracked, index > 0 {
        let prev = crops[index - 1]
        let elapsed = Double(sample.timeMs - prev.timeMs) / 1000.0
        finalCrop = smoothCrop(target: expanded, previous: prev.normalizedCrop, elapsedSeconds: elapsed)
      } else {
        finalCrop = expanded
      }

      crops.append(Crop(timeMs: sample.timeMs, normalizedCrop: finalCrop))
    }

    return crops
  }

  // MARK: - Private

  /// Convert desired pixel ratio to normalized-space target ratio.
  /// pixelW / pixelH = pixelRatio
  /// (normW * sourceWidth) / (normH * sourceHeight) = pixelRatio
  /// normW / normH = pixelRatio * sourceHeight / sourceWidth
  private static func normalizedTargetRatio(
    pixelRatio: Double,
    sourceWidth: Double,
    sourceHeight: Double
  ) -> Double {
    return pixelRatio * sourceHeight / sourceWidth
  }

  private static func pixelRatio(
    aspectRatio: String,
    sourceWidth: Double,
    sourceHeight: Double
  ) -> Double {
    if aspectRatio == "9:16" { return 9.0 / 16.0 }
    return sourceWidth / sourceHeight
  }

  private static func isValidBBox(_ bbox: FocusBBox) -> Bool {
    return bbox.x1.isFinite && bbox.y1.isFinite && bbox.x2.isFinite && bbox.y2.isFinite
      && bbox.x1 >= 0 && bbox.y1 >= 0 && bbox.x2 <= 1 && bbox.y2 <= 1
      && bbox.x2 > bbox.x1 && bbox.y2 > bbox.y1
  }

  private static func expandAndFit(
    bbox: FocusBBox,
    aspectRatio: String,
    sourceWidth: Double,
    sourceHeight: Double
  ) -> CGRect {
    let bodyW = bbox.x2 - bbox.x1
    let bodyH = bbox.y2 - bbox.y1

    var x1 = bbox.x1 - bodyW * sideMargin
    var x2 = bbox.x2 + bodyW * sideMargin
    var y1 = bbox.y1 - bodyH * headMargin
    var y2 = bbox.y2 + bodyH * footMargin

    let centerX = (x1 + x2) / 2.0
    let centerY = (y1 + y2) / 2.0

    let desiredPixelRatio = pixelRatio(aspectRatio: aspectRatio, sourceWidth: sourceWidth, sourceHeight: sourceHeight)
    let targetNormRatio = normalizedTargetRatio(pixelRatio: desiredPixelRatio, sourceWidth: sourceWidth, sourceHeight: sourceHeight)

    var cropW = x2 - x1
    var cropH = y2 - y1
    let currentRatio = cropW / cropH

    if currentRatio > targetNormRatio {
      cropH = cropW / targetNormRatio
    } else {
      cropW = cropH * targetNormRatio
    }

    // Never upscale beyond full frame
    if cropW > 1.0 {
      cropH /= cropW
      cropW = 1.0
    }
    if cropH > 1.0 {
      cropW /= cropH
      cropH = 1.0
    }

    x1 = centerX - cropW / 2.0
    x2 = centerX + cropW / 2.0
    y1 = centerY - cropH / 2.0
    y2 = centerY + cropH / 2.0

    // Shift the fixed-size rectangle to stay within bounds — never independently truncate edges
    let dx: Double = x1 < 0 ? -x1 : (x2 > 1.0 ? 1.0 - x2 : 0)
    let dy: Double = y1 < 0 ? -y1 : (y2 > 1.0 ? 1.0 - y2 : 0)
    x1 += dx
    x2 += dx
    y1 += dy
    y2 += dy

    return CGRect(
      x: max(0.0, x1),
      y: max(0.0, y1),
      width: max(0.0, min(1.0, x2) - max(0.0, x1)),
      height: max(0.0, min(1.0, y2) - max(0.0, y1))
    )
  }

  private static func smoothCrop(
    target: CGRect,
    previous: CGRect,
    elapsedSeconds: Double
  ) -> CGRect {
    guard elapsedSeconds > 0 else { return target }

    let prevCX = previous.midX
    let prevCY = previous.midY
    let targetCX = target.midX
    let targetCY = target.midY

    let maxMove = maxCenterMovementPerSecond * elapsedSeconds
    let dx = targetCX - prevCX
    let dy = targetCY - prevCY
    let dist = sqrt(dx * dx + dy * dy)

    let limitedCX: Double
    let limitedCY: Double
    if dist <= maxMove {
      limitedCX = targetCX
      limitedCY = targetCY
    } else {
      let ratio = maxMove / dist
      limitedCX = prevCX + dx * ratio
      limitedCY = prevCY + dy * ratio
    }

    let prevScale = sqrt(previous.width * previous.height)
    let targetScale = sqrt(target.width * target.height)
    let maxScaleDelta = maxScaleChangePerSecond * elapsedSeconds
    let scaleChange = abs(targetScale - prevScale) / max(prevScale, 0.001)
    let limitedScale: Double
    if scaleChange <= maxScaleDelta {
      limitedScale = targetScale
    } else {
      let direction: Double = targetScale >= prevScale ? 1.0 : -1.0
      limitedScale = prevScale + direction * maxScaleDelta * prevScale
    }

    let safeTargetScale = max(targetScale, 0.001)
    let limitedW = limitedScale * (target.width / safeTargetScale)
    let limitedH = limitedScale * (target.height / safeTargetScale)

    var x1 = limitedCX - limitedW / 2.0
    var x2 = limitedCX + limitedW / 2.0
    var y1 = limitedCY - limitedH / 2.0
    var y2 = limitedCY + limitedH / 2.0

    // Shift fixed-size rectangle to stay in bounds; preserve aspect ratio
    let shiftDx: Double = x1 < 0 ? -x1 : (x2 > 1.0 ? 1.0 - x2 : 0)
    let shiftDy: Double = y1 < 0 ? -y1 : (y2 > 1.0 ? 1.0 - y2 : 0)
    x1 += shiftDx
    x2 += shiftDx
    y1 += shiftDy
    y2 += shiftDy

    return CGRect(
      x: max(0.0, min(1.0, x1)),
      y: max(0.0, min(1.0, y1)),
      width: max(0.0, min(1.0, x2) - max(0.0, x1)),
      height: max(0.0, min(1.0, y2) - max(0.0, y1))
    )
  }
}

// MARK: - Helpers

extension CGRect {
  func clamped(to bounds: CGRect) -> CGRect {
    let x = max(bounds.minX, self.minX)
    let y = max(bounds.minY, self.minY)
    let w = max(0, min(bounds.maxX, self.maxX) - x)
    let h = max(0, min(bounds.maxY, self.maxY) - y)
    return CGRect(x: x, y: y, width: w, height: h)
  }
}

// MARK: - Errors

enum FocusCropPlannerError: Error, LocalizedError {
  case emptySamples
  case invalidSourceDimensions
  case invalidAspectRatio
  case firstSampleLost(timeMs: Int)
  case invalidTimeMs(index: Int, timeMs: Int)
  case invalidBBox(index: Int, timeMs: Int)
  case duplicateOrOutOfOrderTime(index: Int, timeMs: Int)

  var errorDescription: String? {
    switch self {
    case .emptySamples: return "crop_planner_empty_samples"
    case .invalidSourceDimensions: return "crop_planner_invalid_source_dimensions"
    case .invalidAspectRatio: return "crop_planner_invalid_aspect_ratio"
    case .firstSampleLost(let timeMs): return "crop_planner_first_sample_lost_at_\(timeMs)"
    case .invalidTimeMs(let index, let timeMs): return "crop_planner_invalid_timeMs_index_\(index)_time_\(timeMs)"
    case .invalidBBox(let index, let timeMs): return "crop_planner_invalid_bbox_index_\(index)_time_\(timeMs)"
    case .duplicateOrOutOfOrderTime(let index, let timeMs): return "crop_planner_duplicate_time_index_\(index)_time_\(timeMs)"
    }
  }
}
