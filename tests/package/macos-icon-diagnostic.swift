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

private struct Sample {
    let size: [Int]?
    let full: [UInt8]?
    let crop: [UInt8]?

    init(_ image: CGImage?) {
        size = image.map { [$0.width, $0.height] }
        full = image.flatMap { raster($0, crop: false) }
        crop = image.flatMap { raster($0, crop: true) }
    }
}

private struct Pair {
    let fileFull: [UInt8]
    let fileCrop: [UInt8]
    let genericFull: [UInt8]
    let genericCrop: [UInt8]
}

private func pair(_ file: Sample, _ generic: Sample) -> Pair? {
    guard let fileFull = file.full, let fileCrop = file.crop,
          let genericFull = generic.full, let genericCrop = generic.crop else { return nil }
    return Pair(fileFull: fileFull, fileCrop: fileCrop, genericFull: genericFull, genericCrop: genericCrop)
}

private func rounded(_ n: Double) -> Double { (n * 1_000_000).rounded() / 1_000_000 }

private func measure(_ a: [UInt8]?, _ b: [UInt8]?) -> Any {
    guard let a, let b else { return NSNull() }
    return rounded(difference(a, b))
}

private func values(_ file: Sample, _ generic: Sample, _ source: [UInt8]?, _ sourceCrop: [UInt8]?) -> [String: Any] {
    ["file_available": file.size != nil, "generic_available": generic.size != nil,
     "file_full_available": file.full != nil, "file_crop_available": file.crop != nil,
     "generic_full_available": generic.full != nil, "generic_crop_available": generic.crop != nil,
     "file_pixels": file.size as Any? ?? NSNull(), "generic_pixels": generic.size as Any? ?? NSNull(),
     "file_generic_full": measure(file.full, generic.full),
     "file_generic_crop": measure(file.crop, generic.crop),
     "file_source_full": measure(file.full, source),
     "file_source_crop": measure(file.crop, source),
     "generic_source_full": measure(generic.full, source),
     "generic_source_crop": measure(generic.crop, source),
     "file_source_paired_crop": measure(file.crop, sourceCrop),
     "generic_source_paired_crop": measure(generic.crop, sourceCrop)]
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
          let sourceImage = image(at: CommandLine.arguments[2]) else { return nil }
    let source = raster(sourceImage, crop: false)
    let sourceCrop = raster(sourceImage, crop: true)
    let bundleURL = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).standardizedFileURL
    var isDirectory: ObjCBool = false
    let bundle = FileManager.default.fileExists(atPath: bundleURL.path, isDirectory: &isDirectory)
        && isDirectory.boolValue ? Bundle(url: bundleURL) : nil
    let name = bundle?.object(forInfoDictionaryKey: "CFBundleIconFile") as? String
    let iconSource: CGImageSource? = name.flatMap { name in
        guard !name.isEmpty, !name.contains("/") else { return nil }
        let filename = name.hasSuffix(".icns") ? name : "\(name).icns"
        let url = bundleURL.appendingPathComponent("Contents/Resources").appendingPathComponent(filename)
        return CGImageSourceCreateWithURL(url as CFURL, nil)
    }
    let valid = iconSource.map {
        CGImageSourceGetType($0) as String? == "com.apple.icns"
            && CGImageSourceGetCount($0) > 0 && CGImageSourceCreateImageAtIndex($0, 0, nil) != nil
    } ?? false
    let file = valid ? NSWorkspace.shared.icon(forFile: bundleURL.path) : nil
    let generic = NSWorkspace.shared.icon(for: .application)
    let fileTIFF = file.flatMap { tiffImage($0) }
    let genericTIFF = tiffImage(generic)
    let fileOld = Sample(fileTIFF)
    let genericOld = Sample(genericTIFF)
    let fileAlternate = Sample(file.flatMap { proposedImage($0) })
    let genericAlternate = Sample(proposedImage(generic))
    let sourceDevice = raster(sourceImage, crop: false, deviceRGB: true)
    let fileDevice = fileTIFF.flatMap { raster($0, crop: true, deviceRGB: true) }
    let genericDevice = genericTIFF.flatMap { raster($0, crop: true, deviceRGB: true) }
    let baseline = fileDevice.flatMap { file in sourceDevice.map { difference(file, $0) } }
    let genericBaseline = genericDevice.flatMap { generic in sourceDevice.map { difference(generic, $0) } }
    var control = "undetermined"
    var result = "undetermined"
    if let source, let genericBaseline, genericBaseline >= originalLimit,
       let controlOld = pair(genericOld, genericOld),
       let controlAlternate = pair(genericAlternate, genericAlternate) {
        control = classify(controlOld, controlAlternate, source, baseline: genericBaseline)
    }
    if control == "likely-generic-fallback", let source, sourceCrop != nil, let baseline,
       let old = pair(fileOld, genericOld), let alternate = pair(fileAlternate, genericAlternate) {
        result = classify(old, alternate, source, baseline: baseline)
    }
    return ["classification": result, "generic_control": control, "bundle_valid": valid,
            "source_full_available": source != nil, "source_crop_available": sourceCrop != nil,
            "source_device_available": sourceDevice != nil,
            "raster_pixels": [rasterSize, rasterSize],
            "file_logical_size": file.map { [$0.size.width, $0.size.height] } as Any? ?? NSNull(),
            "generic_logical_size": [generic.size.width, generic.size.height],
            "file_representations": file.map { dimensions($0) } as Any? ?? NSNull(),
            "generic_representations": dimensions(generic),
            "file_representations_truncated": file.map { $0.representations.count > 32 } as Any? ?? NSNull(),
            "generic_representations_truncated": generic.representations.count > 32,
            "baseline_device_rgb": measure(fileDevice, sourceDevice),
            "generic_device_rgb": measure(genericDevice, sourceDevice),
            "tiff": values(fileOld, genericOld, source, sourceCrop),
            "proposed": values(fileAlternate, genericAlternate, source, sourceCrop),
            "file_path_difference_full": measure(fileOld.full, fileAlternate.full),
            "generic_path_difference_full": measure(genericOld.full, genericAlternate.full),
            "file_path_difference_crop": measure(fileOld.crop, fileAlternate.crop),
            "generic_path_difference_crop": measure(genericOld.crop, genericAlternate.crop)]
}

if let result = run(), let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
   let text = String(data: data, encoding: .utf8) {
    print(text)
    if result["bundle_valid"] as? Bool == false { exit(1) }
} else {
    print("{\"classification\":\"undetermined\",\"error\":\"unavailable\"}")
    exit(1)
}
