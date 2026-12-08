import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func fail(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

func pixels(_ image: CGImage) -> [UInt8] {
    let size = 128
    var bytes = [UInt8](repeating: 0, count: size * size * 4)
    bytes.withUnsafeMutableBytes { buffer in
        guard let context = CGContext(data: buffer.baseAddress, width: size, height: size,
                                      bitsPerComponent: 8, bytesPerRow: size * 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            fail("Could not create image context")
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
    }
    return bytes
}

func resized(_ image: CGImage, width: Int, height: Int) -> CGImage {
    guard let context = CGContext(data: nil, width: width, height: height,
                                  bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
        fail("Could not create image context")
    }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let result = context.makeImage() else { fail("Could not resize source image") }
    return result
}

func difference(_ lhs: CGImage, _ rhs: CGImage) -> Double {
    let a = pixels(lhs)
    let b = pixels(rhs)
    return Double(zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }) / Double(a.count)
}

func load(_ url: URL) -> CGImage {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        fail("Could not decode image at \(url.lastPathComponent)")
    }
    return image
}

guard CommandLine.arguments.count == 3 || (CommandLine.arguments.count == 4 && CommandLine.arguments[3] == "--generic-icon") else {
    fail("Usage: swift macos-icon.swift APP_BUNDLE SOURCE_PNG [--generic-icon]")
}
let bundle = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let source = load(URL(fileURLWithPath: CommandLine.arguments[2]))
let plistURL = bundle.appendingPathComponent("Contents/Info.plist")
guard let data = try? Data(contentsOf: plistURL),
      let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
      let name = plist["CFBundleIconFile"] as? String, !name.isEmpty,
      !name.contains("/") else {
    fail("Bundle has no valid icon reference")
}
let iconURL = bundle.appendingPathComponent("Contents/Resources")
    .appendingPathComponent(name.hasSuffix(".icns") ? name : "\(name).icns")
guard let iconSource = CGImageSourceCreateWithURL(iconURL as CFURL, nil),
      CGImageSourceGetType(iconSource) as String? == "com.apple.icns",
      CGImageSourceGetCount(iconSource) > 0 else {
    fail("Bundle icon is not a decodable ICNS")
}
let system = CommandLine.arguments.count == 4
    ? NSWorkspace.shared.icon(for: .application)
    : NSWorkspace.shared.icon(forFile: bundle.path)
guard let tiff = system.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
      let systemImage = bitmap.cgImage else {
    fail("System did not return a readable app icon")
}
// The system adds a margin and shadow around the app icon; compare its content area.
let marginX = CGFloat(systemImage.width) * 0.1
let marginY = CGFloat(systemImage.height) * 0.1
guard let systemContent = systemImage.cropping(to: CGRect(x: marginX, y: marginY,
    width: CGFloat(systemImage.width) * 0.8, height: CGFloat(systemImage.height) * 0.8)) else {
    fail("Could not read the system icon content")
}
for index in 0..<CGImageSourceGetCount(iconSource) {
    guard let packaged = CGImageSourceCreateImageAtIndex(iconSource, index, nil) else {
        fail("Could not decode ICNS representation \(index)")
    }
    let expected = resized(source, width: packaged.width, height: packaged.height)
    let bundleDifference = difference(expected, packaged)
    print("ICNS representation \(index): source mean channel difference \(bundleDifference)")
    guard bundleDifference < 12 else {
        fail("The bundle icon does not match the product source")
    }
}
let systemDifference = difference(source, systemContent)
print("Icon reference: \(name); source-to-system mean channel difference: \(systemDifference)")
guard systemDifference < 12 else {
    fail("The system icon does not match the product source")
}
