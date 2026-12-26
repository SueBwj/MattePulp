import AppKit

struct Texture: Decodable {
  let id: String
  let name: String
}

struct TextureStore {
  let directory: URL
  let catalog: [Texture]

  init(directory: URL) throws {
    self.directory = directory
    catalog = try JSONDecoder().decode(
      [Texture].self,
      from: Data(contentsOf: directory.appendingPathComponent("catalog.json")))
    guard catalog.map(\.id) == Settings.textures else {
      throw NSError(
        domain: "SuePaper", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Invalid texture catalog"])
    }
  }

  func neutral(_ texture: String) throws -> Data {
    guard Settings.textures.contains(texture) else {
      throw NSError(domain: "SuePaper", code: 2)
    }
    let data = try Data(
      contentsOf: directory.appendingPathComponent("\(texture)-30.bgra"))
    guard data.count == 512 * 512 * 4 else {
      throw NSError(
        domain: "SuePaper", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Invalid texture pixels"])
    }
    return data
  }

  func image(texture: String, tone: PaperTone) throws -> CGImage {
    try TileKey(texture: texture, tone: tone).render(neutral(texture))
  }

  static func makeImage(_ data: Data) throws -> CGImage {
    guard let provider = CGDataProvider(data: data as CFData),
      let image = CGImage(
        width: 512, height: 512, bitsPerComponent: 8, bitsPerPixel: 32,
        bytesPerRow: 512 * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue)
          .union(.byteOrder32Little),
        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    else {
      throw NSError(
        domain: "SuePaper", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Invalid texture pixels"])
    }
    return image
  }

  /// GitHub Pages uses the top-left 44 pixels of the original 30% tile, drawn twice
  /// over warm white. Keep only the small composites, not eight full-size tiles.
  func swatches(size: CGSize = CGSize(width: 44, height: 44)) -> [String: CGImage] {
    let rect = CGRect(origin: .zero, size: size)
    var result: [String: CGImage] = [:]
    for texture in catalog {
      guard
        let tile = try? image(texture: texture.id, tone: .original),
        let crop = tile.cropping(to: rect),
        let context = CGContext(
          data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
          bytesPerRow: 0,
          space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { continue }
      context.setFillColor(red: 244 / 255, green: 240 / 255, blue: 232 / 255, alpha: 1)
      context.fill(rect)
      context.draw(crop, in: rect)
      context.draw(crop, in: rect)
      result[texture.id] = context.makeImage()
    }
    return result
  }
}

// Scale and common strength are applied only when compositing the tile.
struct TileKey: Equatable, Sendable {
  let texture: String
  let tone: PaperTone
  private let knobs: [UInt8]
  private let dark: Bool

  init(
    texture: String, tone: PaperTone, finish: PaperFinish = PaperFinish(), systemDark: Bool = false
  ) {
    self.texture = texture
    self.tone = tone
    var values = finish.controls.map(UInt8.init)
    values[0] = 100
    knobs = values
    dark = values[4] > 0 && (finish.appearance == .auto ? systemDark : finish.appearance == .dark)
  }

  func render(_ neutral: Data) throws -> CGImage {
    var data = neutral
    let code =
      switch tone {
      case .original: MATTE_TONE_ORIGINAL
      case .lightWarm: MATTE_TONE_LIGHT_WARM
      case .warmPaper: MATTE_TONE_WARM_PAPER
      }
    if knobs != PaperFinish().controls.map(UInt8.init) {
      let ok = data.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
        matte_apply_finish(
          bytes.bindMemory(to: UInt8.self).baseAddress!, bytes.count,
          UInt8(code), knobs, dark)
      }
      guard ok else { throw NSError(domain: "SuePaper", code: 3) }
    } else if code != MATTE_TONE_ORIGINAL {
      data.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
        matte_apply_tone(bytes.bindMemory(to: UInt8.self).baseAddress!, bytes.count, UInt8(code))
      }
    }
    return try TextureStore.makeImage(data)
  }
}

@MainActor
final class TileRenderer {
  typealias Render = @Sendable (TileKey, Data) throws -> CGImage
  private let render: Render
  private let store: TextureStore
  private var neutral: (texture: String, data: Data)?
  private var recent: [(TileKey, CGImage)] = []
  private var requested: TileKey?
  private var running = false

  init(_ store: TextureStore, render: @escaping Render) {
    self.store = store
    self.render = render
  }

  private func source(_ texture: String) throws -> Data {
    if let neutral, neutral.texture == texture { return neutral.data }
    let data = try store.neutral(texture)
    neutral = (texture, data)
    return data
  }

  private func remember(_ key: TileKey, _ image: CGImage) {
    recent.insert((key, image), at: 0)
    if recent.count > 6 { recent.removeLast() }
  }

  func image(_ key: TileKey) throws -> CGImage {
    if let cached = recent.first(where: { $0.0 == key }) { return cached.1 }
    let image = try render(key, source(key.texture))
    remember(key, image)
    return image
  }

  func cancel() { requested = nil }

  // One background render at a time. Slider events replace the pending key.
  func preview(
    _ key: TileKey, completion: @escaping @MainActor (TileKey, Result<CGImage, Error>) -> Void
  ) {
    requested = key
    if let cached = recent.first(where: { $0.0 == key }) {
      requested = nil
      completion(key, .success(cached.1))
      return
    }
    guard !running else { return }
    running = true
    Task {
      defer { running = false }
      while let next = requested {
        do {
          let data = try source(next.texture)
          let image = try await Task.detached(priority: .userInitiated) { [render] in
            try render(next, data)
          }.value
          guard requested == next else { continue }
          requested = nil
          remember(next, image)
          completion(next, .success(image))
        } catch {
          guard requested == next else { continue }
          requested = nil
          completion(next, .failure(error))
        }
      }
    }
  }
}

@MainActor
final class TextureView: NSView {
  var image: CGImage { didSet { needsDisplay = true } }

  var textureScale: CGFloat = 1 { didSet { if textureScale != oldValue { needsDisplay = true } } }
  var strength: Double { didSet { if strength != oldValue { needsDisplay = true } } }

  init(frame: NSRect, image: CGImage, strength: Double) {
    self.strength = strength
    self.image = image
    super.init(frame: frame)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  override var isOpaque: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func viewDidChangeBackingProperties() { needsDisplay = true }

  override func draw(_ dirtyRect: NSRect) {
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    let scale = convertToBacking(NSRect(x: 0, y: 0, width: 1, height: 1)).width
    Self.draw(
      image, in: context, bounds: bounds, scale: scale, strength: strength,
      textureScale: textureScale)
  }

  static func draw(
    _ image: CGImage, in context: CGContext, bounds: CGRect, scale: CGFloat, strength: Double,
    textureScale: CGFloat = 1
  ) {
    context.saveGState()
    context.clear(bounds)
    context.setAlpha(strength)
    context.interpolationQuality = .none
    // At original scale a source pixel stays one backing pixel on Retina and mixed-DPI displays.
    let side = (CGFloat(image.width) * textureScale).rounded() / max(scale, 1)
    context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side), byTiling: true)
    context.restoreGState()
  }
}

@MainActor
final class Overlay: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  init(screen: NSScreen, image: CGImage, strength: Double) {
    super.init(
      contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    isReleasedWhenClosed = false
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    ignoresMouseEvents = true
    hidesOnDeactivate = false
    isFloatingPanel = true
    isExcludedFromWindowsMenu = true
    animationBehavior = .none
    level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue - 1)
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    if #available(macOS 13.0, *) { collectionBehavior.insert(.canJoinAllApplications) }
    contentView = TextureView(
      frame: NSRect(origin: .zero, size: screen.frame.size), image: image, strength: strength)
    setFrame(screen.frame, display: false)
  }
}
