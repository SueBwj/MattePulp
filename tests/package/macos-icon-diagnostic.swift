import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

private let rasterSize = 128
private let originalLimit = 12.0

private func image(at path: String) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

private func tiffImage(_ image: NSImage) -> CGImage? {
    guard let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else { return nil }
    return bitmap.cgImage
}

private func proposedImage(_ image: NSImage) -> CGImage? {
    var rect = NSRect(x: 0, y: 0, width: rasterSize, height: rasterSize)
    return image.cgImage(forProposedRect: &rect, context: nil, hints: nil)
}

private func raster(_ image: CGImage, crop: Bool, deviceRGB: Bool = false) -> [UInt8]? {
    let selected: CGImage
    if crop {
        let x = CGFloat(image.width) * 0.1
        let y = CGFloat(image.height) * 0.1
        guard let cropped = image.cropping(to: CGRect(x: x, y: y,
            width: CGFloat(image.width) * 0.8, height: CGFloat(image.height) * 0.8)) else { return nil }
        selected = cropped
    } else {
        selected = image
    }
    guard let space = deviceRGB ? CGColorSpaceCreateDeviceRGB() : CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    var bytes = [UInt8](repeating: 0, count: rasterSize * rasterSize * 4)
    let ok = bytes.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: rasterSize, height: rasterSize,
            bitsPerComponent: 8, bytesPerRow: rasterSize * 4, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        context.interpolationQuality = .high
        context.draw(selected, in: CGRect(x: 0, y: 0, width: rasterSize, height: rasterSize))
        return true
    }
    return ok ? bytes : nil
}

private func difference(_ a: [UInt8], _ b: [UInt8]) -> Double {
    Double(zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }) / Double(a.count)
}

private struct Pair {
    let fileFull: [UInt8]
    let fileCrop: [UInt8]
    let genericFull: [UInt8]
    let genericCrop: [UInt8]
    let fileSize: [Int]
    let genericSize: [Int]
}

private func pair(_ file: CGImage?, _ generic: CGImage?) -> Pair? {
    guard let file, let generic,
          let fileFull = raster(file, crop: false), let fileCrop = raster(file, crop: true),
          let genericFull = raster(generic, crop: false), let genericCrop = raster(generic, crop: true) else {
        return nil
    }
    return Pair(fileFull: fileFull, fileCrop: fileCrop, genericFull: genericFull, genericCrop: genericCrop,
                fileSize: [file.width, file.height], genericSize: [generic.width, generic.height])
}

private func rounded(_ n: Double) -> Double { (n * 1_000_000).rounded() / 1_000_000 }

private func values(_ p: Pair, _ source: [UInt8], _ sourceCrop: [UInt8]) -> [String: Any] {
    ["file_pixels": p.fileSize, "generic_pixels": p.genericSize,
     "file_generic_full": rounded(difference(p.fileFull, p.genericFull)),
     "file_generic_crop": rounded(difference(p.fileCrop, p.genericCrop)),
     "file_source_full": rounded(difference(p.fileFull, source)),
     "file_source_crop": rounded(difference(p.fileCrop, source)),
     "generic_source_full": rounded(difference(p.genericFull, source)),
     "generic_source_crop": rounded(difference(p.genericCrop, source)),
     "file_source_paired_crop": rounded(difference(p.fileCrop, sourceCrop)),
     "generic_source_paired_crop": rounded(difference(p.genericCrop, sourceCrop))]
}

private func classify(_ old: Pair, _ alternate: Pair, _ source: [UInt8], baseline: Double) -> String {
    let controlRejects = difference(old.genericCrop, source) >= originalLimit
        && difference(alternate.genericCrop, source) >= originalLimit
    guard controlRejects else { return "undetermined" }
    let genericMatch = difference(old.fileFull, old.genericFull) == 0
        && difference(old.fileCrop, old.genericCrop) == 0
        && difference(alternate.fileFull, alternate.genericFull) == 0
        && difference(alternate.fileCrop, alternate.genericCrop) == 0
    if genericMatch { return "likely-generic-fallback" }
    let originalFailure = baseline >= originalLimit && difference(old.fileCrop, source) >= originalLimit
    let alternatives = [(old.fileFull, old.genericFull), (alternate.fileCrop, alternate.genericCrop),
                        (alternate.fileFull, alternate.genericFull)]
    let alternativeMatches = alternatives.contains { file, generic in
        difference(file, source) < originalLimit && difference(generic, source) >= originalLimit
            && difference(old.fileCrop, file) > 0
    }
    if originalFailure && alternativeMatches { return "comparison-path-difference" }
    return "undetermined"
}

private func dimensions(_ image: NSImage) -> [[Int]] {
    image.representations.prefix(32).map { [$0.pixelsWide, $0.pixelsHigh] }
}

private func run() -> [String: Any]? {
    guard CommandLine.arguments.count == 3,
          let sourceImage = image(at: CommandLine.arguments[2]),
          let source = raster(sourceImage, crop: false),
          let sourceCrop = raster(sourceImage, crop: true) else { return nil }
    let file = NSWorkspace.shared.icon(forFile: CommandLine.arguments[1])
    let generic = NSWorkspace.shared.icon(for: .application)
    guard let fileTIFF = tiffImage(file), let genericTIFF = tiffImage(generic),
          let sourceDevice = raster(sourceImage, crop: false, deviceRGB: true),
          let fileDevice = raster(fileTIFF, crop: true, deviceRGB: true),
          let genericDevice = raster(genericTIFF, crop: true, deviceRGB: true),
          let old = pair(fileTIFF, genericTIFF),
          let alternate = pair(proposedImage(file), proposedImage(generic)),
          let controlOld = pair(genericTIFF, genericTIFF),
          let controlAlternate = pair(proposedImage(generic), proposedImage(generic)) else { return nil }
    let baseline = difference(fileDevice, sourceDevice)
    let genericBaseline = difference(genericDevice, sourceDevice)
    let control = genericBaseline >= originalLimit
        ? classify(controlOld, controlAlternate, source, baseline: genericBaseline) : "undetermined"
    let result = control == "likely-generic-fallback"
        ? classify(old, alternate, source, baseline: baseline) : "undetermined"
    return ["classification": result, "generic_control": control,
            "raster_pixels": [rasterSize, rasterSize],
            "file_logical_size": [file.size.width, file.size.height],
            "generic_logical_size": [generic.size.width, generic.size.height],
            "file_representations": dimensions(file), "generic_representations": dimensions(generic),
            "file_representations_truncated": file.representations.count > 32,
            "generic_representations_truncated": generic.representations.count > 32,
            "baseline_device_rgb": rounded(baseline), "generic_device_rgb": rounded(genericBaseline),
            "tiff": values(old, source, sourceCrop), "proposed": values(alternate, source, sourceCrop),
            "file_path_difference_full": rounded(difference(old.fileFull, alternate.fileFull)),
            "generic_path_difference_full": rounded(difference(old.genericFull, alternate.genericFull)),
            "file_path_difference_crop": rounded(difference(old.fileCrop, alternate.fileCrop)),
            "generic_path_difference_crop": rounded(difference(old.genericCrop, alternate.genericCrop))]
}

if let result = run(), let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
   let text = String(data: data, encoding: .utf8) {
    print(text)
} else {
    print("{\"classification\":\"undetermined\",\"error\":\"unavailable\"}")
    exit(1)
}
