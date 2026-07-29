import CoreImage
import Foundation

final class FocusFrameCompositor {
  struct Input {
    let orientedImage: CIImage
    let sourceExtent: CGRect
    let normalizedCropRect: CGRect
    let faceMaskRects: [(trackId: String, normalizedRect: CGRect, targetSafe: Bool)]
    let outputWidth: Int
    let outputHeight: Int
  }

  struct Output {
    let image: CIImage
    let width: Int
    let height: Int
  }

  // MARK: - Render

  func render(_ input: Input) throws -> Output {
    // ── Validate output dimensions ──
    guard input.outputWidth > 0, input.outputHeight > 0 else {
      throw FocusFrameCompositorError.malformedOutputDimensions
    }

    // ── Validate crop ──
    try validateNormalizedRect(input.normalizedCropRect, label: "crop")

    // ── Validate and convert masks ──
    var validatedMasks: [(trackId: String, pixelRect: CGRect, targetSafe: Bool)] = []
    for mask in input.faceMaskRects {
      try validateNormalizedRect(mask.normalizedRect, label: "face mask (\(mask.trackId))")

      // Convert normalized top-left → Core Image bottom-left pixel coordinates
      let pixelRect = normalizedTopLeftToCI(
        normalized: mask.normalizedRect,
        imageWidth: input.sourceExtent.width,
        imageHeight: input.sourceExtent.height
      )
      validatedMasks.append((trackId: mask.trackId, pixelRect: pixelRect, targetSafe: mask.targetSafe))
    }

    let imageWidth = input.sourceExtent.width
    let imageHeight = input.sourceExtent.height
    let imageLongEdge = max(imageWidth, imageHeight)

    var workingImage = input.orientedImage

    // 1. Apply CIPixellate to each non-target or uncertain face separately
    for mask in validatedMasks {
      // Skip target-associated mask only when the manifest marks it safe (targetAssociation == true)
      // Uncertain and non-target masks remain pixelated
      if mask.targetSafe { continue }

      let maskPixelRect = mask.pixelRect.intersection(input.sourceExtent)
      guard maskPixelRect.width > 0, maskPixelRect.height > 0 else {
        throw FocusFrameCompositorError.malformedMaskRect
      }

      // Scale from the normalized mask dimensions:
      // max(18, min(maskWidth, maskHeight) * imageLongEdge / 7)
      // where maskWidth/maskHeight are normalized (0..1)
      let normalizedWidth = mask.normalizedRect.width
      let normalizedHeight = mask.normalizedRect.height
      let normalizedMinDim = min(normalizedWidth, normalizedHeight)
      let scale = max(18.0, normalizedMinDim * imageLongEdge / 7.0)

      guard let pixellate = CIFilter(name: "CIPixellate") else {
        throw FocusFrameCompositorError.pixellateFilterUnavailable
      }
      pixellate.setValue(workingImage, forKey: kCIInputImageKey)
      pixellate.setValue(scale, forKey: kCIInputScaleKey)

      guard let pixellated = pixellate.outputImage else {
        throw FocusFrameCompositorError.pixellateOutputFailed
      }

      // Crop to the expanded mask rect
      let cropped = pixellated.cropped(to: maskPixelRect)

      // Composite over the original
      workingImage = cropped.composited(over: workingImage)
    }

    // 2. Convert normalized top-left crop → CI pixel coordinates
    let cropPixelRect = normalizedTopLeftToCI(
      normalized: input.normalizedCropRect,
      imageWidth: imageWidth,
      imageHeight: imageHeight
    ).intersection(input.sourceExtent)

    guard cropPixelRect.width > 0, cropPixelRect.height > 0 else {
      throw FocusFrameCompositorError.malformedCropRect
    }

    // 3. Crop
    let cropped = workingImage.cropped(to: cropPixelRect)

    // 4. Translate crop origin to zero before scaling
    let toOrigin = CGAffineTransform(translationX: -cropPixelRect.origin.x, y: -cropPixelRect.origin.y)

    // 5. Scale uniformly to fit output dimensions
    let scaleX = CGFloat(input.outputWidth) / cropPixelRect.width
    let scaleY = CGFloat(input.outputHeight) / cropPixelRect.height
    let uniformScale = min(scaleX, scaleY)

    let scaleTransform = toOrigin
      .concatenating(CGAffineTransform(scaleX: uniformScale, y: uniformScale))

    // 6. Center in output canvas
    let scaledWidth = cropPixelRect.width * uniformScale
    let scaledHeight = cropPixelRect.height * uniformScale
    let offsetX = (CGFloat(input.outputWidth) - scaledWidth) / 2.0
    let offsetY = (CGFloat(input.outputHeight) - scaledHeight) / 2.0

    let finalTransform = scaleTransform
      .concatenating(CGAffineTransform(translationX: offsetX, y: offsetY))

    let translated = cropped.transformed(by: finalTransform)

    return Output(image: translated, width: input.outputWidth, height: input.outputHeight)
  }

  // MARK: - Helpers

  /// Convert normalized top-left rectangle to Core Image bottom-left pixel rectangle.
  ///
  /// Top-left coordinate: (0,0) = top-left of image
  /// Core Image coordinate: (0,0) = bottom-left of image
  ///   CI.y = imageHeight * (1.0 - normalized.y) - normalized.height * imageHeight
  ///        = imageHeight * (1.0 - normalized.y - normalized.height)
  private static func normalizedTopLeftToCI(
    normalized: CGRect,
    imageWidth: CGFloat,
    imageHeight: CGFloat
  ) -> CGRect {
    let x = normalized.origin.x * imageWidth
    let y = imageHeight * (1.0 - normalized.origin.y - normalized.height)
    let w = normalized.width * imageWidth
    let h = normalized.height * imageHeight
    return CGRect(x: x, y: y, width: w, height: h)
  }

  private func validateNormalizedRect(_ rect: CGRect, label: String) throws {
    let components: [(Double, String)] = [
      (rect.origin.x, "x"),
      (rect.origin.y, "y"),
      (rect.width, "w"),
      (rect.height, "h"),
    ]
    for (value, name) in components {
      guard value.isFinite else {
        throw FocusFrameCompositorError.nonFiniteRect(label: label, component: name)
      }
      guard value >= 0.0 else {
        throw FocusFrameCompositorError.invertedRect(label: label, component: name)
      }
    }
    guard rect.maxX <= 1.0 + 1e-10 else {
      throw FocusFrameCompositorError.outOfRangeRect(label: label, component: "maxX", value: rect.maxX)
    }
    guard rect.maxY <= 1.0 + 1e-10 else {
      throw FocusFrameCompositorError.outOfRangeRect(label: label, component: "maxY", value: rect.maxY)
    }
    guard rect.width > 0, rect.height > 0 else {
      throw FocusFrameCompositorError.zeroAreaRect(label: label)
    }
  }
}

// MARK: - Errors

enum FocusFrameCompositorError: Error, LocalizedError {
  case pixellateFilterUnavailable
  case pixellateOutputFailed
  case malformedMaskRect
  case malformedCropRect
  case malformedOutputDimensions
  case nonFiniteRect(label: String, component: String)
  case invertedRect(label: String, component: String)
  case outOfRangeRect(label: String, component: String, value: Double)
  case zeroAreaRect(label: String)

  var errorDescription: String? {
    switch self {
    case .pixellateFilterUnavailable: return "compositor_pixellate_filter_unavailable"
    case .pixellateOutputFailed: return "compositor_pixellate_output_failed"
    case .malformedMaskRect: return "compositor_malformed_mask_rect"
    case .malformedCropRect: return "compositor_malformed_crop_rect"
    case .malformedOutputDimensions: return "compositor_malformed_output_dimensions"
    case .nonFiniteRect(let label, let component): return "compositor_non_finite_\(label)_\(component)"
    case .invertedRect(let label, let component): return "compositor_inverted_\(label)_\(component)"
    case .outOfRangeRect(let label, let component, let value): return "compositor_out_of_range_\(label)_\(component)_\(value)"
    case .zeroAreaRect(let label): return "compositor_zero_area_\(label)"
    }
  }
}
