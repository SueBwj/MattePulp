import AppKit

/// Native focusable host for paper settings, anchored at the menu bar
/// item. Nonactivating: the panel becomes the key window without activating this app,
/// so hardware keyboard focus reaches the slider while the frontmost application (and
/// its exclusion eligibility) is untouched. Esc and clicking away both close it.
@MainActor
final class IntensityPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }

  let editor: IntensitySliderView
  private let scroll = NSScrollView()
  private let visibleFrame: NSRect

  init(view: IntensitySliderView, title: String = "Intensity", visibleFrame: NSRect = .infinite) {
    editor = view
    self.visibleFrame = visibleFrame
    super.init(
      contentRect: view.bounds,
      styleMask: [.titled, .closable, .nonactivatingPanel],
      backing: .buffered, defer: false)
    self.title = title
    isReleasedWhenClosed = false
    hidesOnDeactivate = false
    isExcludedFromWindowsMenu = true
    level = .statusBar
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.documentView = view
    // Keep the draft status and its actions reachable even on short displays.
    let host = NSView(frame: view.bounds)
    host.addSubview(scroll)
    host.addSubview(view.finishEditor.footer)
    contentView = host
    fit(expanded: false)
    view.finishEditor.onExpand = { [weak self] delta in
      guard let self else { return }
      editor.setFrameSize(NSSize(width: editor.frame.width, height: editor.frame.height + delta))
      fit(expanded: delta > 0)
    }
    standardWindowButton(.miniaturizeButton)?.isHidden = true
    standardWindowButton(.zoomButton)?.isHidden = true
  }

  private func fit(expanded: Bool) {
    let chrome = frame.height - contentRect(forFrameRect: frame).height
    let footer = editor.finishEditor.footer
    let ideal = editor.frame.height + footer.frame.height + chrome
    let height = min(ideal, visibleFrame.height - 16)
    let extra =
      height < ideal && scroll.scrollerStyle == .legacy
      ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
    var next = frame
    next.size = NSSize(width: editor.frame.width + extra, height: height)
    next.origin.y = max(visibleFrame.minY + 8, frame.maxY - height)
    if visibleFrame != .infinite {
      next.origin.x = min(next.minX, visibleFrame.maxX - next.width - 8)
    }
    setFrame(next, display: true)
    scroll.frame = NSRect(
      x: 0, y: footer.frame.height, width: next.width,
      height: height - chrome - footer.frame.height)
    scroll.layoutSubtreeIfNeeded()
    editor.scroll(
      NSPoint(x: 0, y: expanded ? 0 : max(0, editor.frame.height - scroll.contentSize.height)))
    recalculateKeyViewLoop()
  }

  @discardableResult
  override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
    let result = super.makeFirstResponder(responder)
    if result, let view = responder as? NSView, view.isDescendant(of: editor) {
      view.scrollToVisible(view.bounds.insetBy(dx: 0, dy: -6))
    }
    return result
  }

  override func cancelOperation(_ sender: Any?) { performClose(sender) }

  override func resignKey() {
    super.resignKey()
    // Clicking outside the panel moves key focus elsewhere: treat that as closing.
    if isVisible { performClose(nil) }
  }
}
/// Subclass of NSSliderCell that tracks the exact mouse-drag lifecycle so mouse release
/// commits reliably across macOS versions (including macOS 15, where continuous sliders
/// may not fire a trailing action on mouse-up when the rounded value is unchanged).
@MainActor
final class TrackingSliderCell: NSSliderCell {
  private(set) var isTrackingMouse = false
  var onTrackingEnd: ((_ mouseIsUp: Bool) -> Void)?

  override func startTracking(at startPoint: NSPoint, in controlView: NSView) -> Bool {
    isTrackingMouse = true
    let shouldContinue = super.startTracking(at: startPoint, in: controlView)
    if !shouldContinue { isTrackingMouse = false }
    return shouldContinue
  }

  override func stopTracking(
    last lastPoint: NSPoint, current stopPoint: NSPoint, in controlView: NSView,
    mouseIsUp flag: Bool
  ) {
    super.stopTracking(last: lastPoint, current: stopPoint, in: controlView, mouseIsUp: flag)
    isTrackingMouse = false
    onTrackingEnd?(flag)
  }
}

// Without native ticks, AppKit defaults to five-percent keyboard increments.
@MainActor
final class PercentSlider: NSSlider {
  private func step(_ delta: Double) -> Bool {
    guard isEnabled else { return false }
    let next = min(maxValue, max(minValue, doubleValue.rounded() + delta))
    guard next != doubleValue else { return true }
    doubleValue = next
    return sendAction(action, to: target)
  }

  override func keyDown(with event: NSEvent) {
    switch event.specialKey {
    case .leftArrow, .downArrow: _ = step(-1)
    case .rightArrow, .upArrow: _ = step(1)
    default: super.keyDown(with: event)
    }
  }

  override func accessibilityPerformIncrement() -> Bool { step(1) }
  override func accessibilityPerformDecrement() -> Bool { step(-1) }
}

let paperInk = NSColor(name: nil) { appearance in
  if appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua {
    return NSColor(srgbRed: 0.61, green: 0.86, blue: 0.75, alpha: 1)
  }
  return NSColor(srgbRed: 0.13, green: 0.33, blue: 0.27, alpha: 1)
}

/// A radio cell normally tracks only the native glyph and title. The custom artwork
/// and caption occupy the entire tile, including the areas above and below that strip.
private final class PaperButtonCell: NSButtonCell {
  override func hitTest(for event: NSEvent, in cellFrame: NSRect, of controlView: NSView)
    -> NSCell.HitResult
  {
    let point = controlView.convert(event.locationInWindow, from: nil)
    guard cellFrame.contains(point) else { return [] }
    return isEnabled ? [.contentArea, .trackableArea] : .contentArea
  }
}

/// Keep AppKit's radio group, keyboard handling and accessibility semantics.
@MainActor
final class PaperButton: NSButton {
  // A larger crop of the original neutral tile, at the same scale as the menu sample.
  static let sampleSize = CGSize(width: 112, height: 56)
  static let captionFont = NSFont.systemFont(ofSize: 12, weight: .medium)
  let texture: String
  private let sample: NSImage?
  private var hovering = false {
    didSet { needsDisplay = true }
  }

  init(texture: String, title: String, swatch: CGImage?, frame: NSRect) {
    self.texture = texture
    sample = swatch.map { NSImage(cgImage: $0, size: Self.sampleSize) }
    super.init(frame: frame)
    cell = PaperButtonCell(textCell: title)
    setButtonType(.radio)
    isBordered = false
    setAccessibilityLabel(title)
    focusRingType = .exterior
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
        owner: self, userInfo: nil))
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  override func mouseEntered(with event: NSEvent) { hovering = true }
  override func mouseExited(with event: NSEvent) { hovering = false }

  private var outline: NSBezierPath {
    NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 10, yRadius: 10)
  }

  override func drawFocusRingMask() { outline.fill() }
  override var focusRingMaskBounds: NSRect { bounds }

  override func draw(_ dirtyRect: NSRect) {
    let selected = state == .on
    let edge = outline
    let tint: CGFloat = isHighlighted ? 0.24 : hovering ? 0.16 : selected ? 0.1 : 0
    paperInk.withAlphaComponent(tint).setFill()
    edge.fill()
    if selected || hovering || isHighlighted {
      paperInk.withAlphaComponent(selected ? 1 : 0.6).setStroke()
      edge.lineWidth = selected ? 2 : 1
      edge.stroke()
    }

    let inset = NSRect(x: 5, y: 5, width: bounds.width - 10, height: 48)
    let paper = NSBezierPath(roundedRect: inset, xRadius: 6, yRadius: 6)
    NSGraphicsContext.saveGraphicsState()
    paper.addClip()
    sample?.draw(
      in: inset, from: NSRect(origin: .zero, size: inset.size), operation: .sourceOver,
      fraction: 1, respectFlipped: true, hints: nil)
    NSGraphicsContext.restoreGraphicsState()
    NSColor.separatorColor.setStroke()
    paper.lineWidth = 0.5
    paper.stroke()

    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let caption = NSAttributedString(
      string: title,
      attributes: [
        .font: Self.captionFont, .paragraphStyle: style,
        .foregroundColor: selected ? paperInk : NSColor.labelColor,
      ])
    let space = NSRect(
      x: 1, y: inset.maxY, width: bounds.width - 2, height: bounds.height - inset.maxY)
    let height = ceil(
      caption.boundingRect(with: space.size, options: .usesLineFragmentOrigin).height)
    caption.draw(
      with: space.insetBy(dx: 0, dy: floor((space.height - height) / 2)),
      options: .usesLineFragmentOrigin)

    if selected {
      let badge = NSRect(x: inset.maxX - 24, y: inset.minY + 4, width: 20, height: 20)
      let disk = NSBezierPath(ovalIn: badge)
      paperInk.setFill()
      disk.fill()
      NSColor.windowBackgroundColor.setStroke()
      disk.lineWidth = 1.5
      disk.stroke()
      let tick = NSBezierPath()
      tick.move(to: NSPoint(x: badge.midX - 4, y: badge.midY))
      tick.line(to: NSPoint(x: badge.midX - 1, y: badge.midY + 3))
      tick.line(to: NSPoint(x: badge.midX + 4, y: badge.midY - 3))
      tick.lineWidth = 2
      tick.lineCapStyle = .round
      tick.lineJoinStyle = .round
      tick.stroke()
    }
  }
}

/// Menu-bar intensity control: a native, keyboard-focusable slider with a live percent
/// readout. Mouse drags and arrow keys both move in real one-percentage-point steps
/// independently of the visual ticks. Dragging previews without touching storage.
/// Mouse release, key presses, and accessibility adjustments additionally invoke `onCommit`
/// so the shown value is persisted.
@MainActor
final class IntensitySliderView: NSView {
  private(set) var paperButtons: [PaperButton] = []
  let finishEditor: FinishEditor
  let tonePicker: NSSegmentedControl
  private var selectedTexture: String?
  var onPaperChange: ((String, PaperTone) -> Void)?
  let slider: NSSlider
  let percentLabel: NSTextField
  private let trackingCell: TrackingSliderCell

  var onPreview: ((Int) -> Void)?
  var onCommit: (() -> Void)?
  var onCancel: (() -> Void)?

  init(intensity: Int, swatches: [String: CGImage], text: MenuText = .make(.en)) {
    let titleText = text.intensityMenu
    let names = Settings.textures.map { MenuText.textureTitle(id: $0, language: text.language) }
    // Keep compound words intact. A two-line name gets the same baseline space in both rows.
    func measure(_ string: String) -> CGFloat {
      ceil((string as NSString).size(withAttributes: [.font: PaperButton.captionFont]).width)
    }
    let longest = names.flatMap { $0.split(separator: " ") }.map { measure(String($0)) }.max() ?? 0
    let cardWidth = max(96, longest + 4)
    let cardHeight: CGFloat = names.contains { measure($0) > cardWidth - 2 } ? 92 : 80
    let contentWidth = cardWidth * 4 + 36
    let width = contentWidth + 40
    finishEditor = FinishEditor(language: text.language, width: width)
    tonePicker = NSSegmentedControl(
      labels: PaperTone.allCases.map(text.toneTitle), trackingMode: .selectOne,
      target: nil, action: nil)
    percentLabel = NSTextField(labelWithString: "\(intensity)%")
    percentLabel.font = .monospacedDigitSystemFont(ofSize: 17, weight: .semibold)
    percentLabel.alignment = .right
    let cell = TrackingSliderCell()
    trackingCell = cell
    slider = PercentSlider(frame: NSRect(x: 20, y: 86, width: contentWidth, height: 24))
    slider.cell = cell
    slider.trackFillColor = paperInk
    percentLabel.textColor = paperInk
    slider.minValue = Double(Settings.intensityRange.lowerBound)
    slider.maxValue = Double(Settings.intensityRange.upperBound)
    slider.doubleValue = Double(intensity)
    slider.isContinuous = true
    slider.setAccessibilityLabel(titleText)
    slider.setAccessibilityValueDescription("\(intensity)%")
    let height = 208 + 2 * cardHeight
    super.init(frame: NSRect(x: 0, y: 0, width: width, height: height))

    func heading(_ caption: String, y: CGFloat) {
      let label = NSTextField(labelWithString: caption)
      label.font = .systemFont(ofSize: 14, weight: .semibold)
      label.sizeToFit()
      label.setFrameOrigin(NSPoint(x: 20, y: y))
      addSubview(label)
    }
    heading(text.paperTextures, y: height - 34)
    let hint = NSTextField(labelWithString: text.language.paperAutoSave)
    hint.font = .systemFont(ofSize: 11)
    hint.textColor = .secondaryLabelColor
    hint.sizeToFit()
    hint.setFrameOrigin(NSPoint(x: width - 20 - hint.frame.width, y: height - 33))
    addSubview(hint)
    for (index, texture) in Settings.textures.enumerated() {
      let frame = NSRect(
        x: 20 + CGFloat(index % 4) * (cardWidth + 12),
        y: 152 + CGFloat(1 - index / 4) * (cardHeight + 10),
        width: cardWidth, height: cardHeight)
      let button = PaperButton(
        texture: texture, title: names[index],
        swatch: swatches[texture], frame: frame)
      button.target = self
      button.action = #selector(choosePaper(_:))
      paperButtons.append(button)
      addSubview(button)
    }
    heading(titleText, y: 115)
    for endpoint in [Settings.intensityRange.lowerBound, Settings.intensityRange.upperBound] {
      let label = NSTextField(labelWithString: "\(endpoint)%")
      label.font = .systemFont(ofSize: 11)
      label.textColor = .secondaryLabelColor
      label.sizeToFit()
      let left = endpoint == Settings.intensityRange.lowerBound
      label.setFrameOrigin(NSPoint(x: left ? 20 : width - 20 - label.frame.width, y: 62))
      addSubview(label)
    }
    heading(text.toneMenu, y: 22)
    tonePicker.frame = NSRect(x: 96, y: 15, width: width - 116, height: 32)
    tonePicker.segmentDistribution = .fillEqually
    tonePicker.selectedSegmentBezelColor = paperInk
    tonePicker.setAccessibilityLabel(text.toneMenu)
    tonePicker.target = self
    tonePicker.action = #selector(chooseTone)
    addSubview(tonePicker)
    slider.target = self
    slider.action = #selector(adjust(_:))
    cell.onTrackingEnd = { [weak self] mouseIsUp in
      guard let self else { return }
      if mouseIsUp {
        let value = Int(self.slider.doubleValue.rounded())
        self.reflect(percent: value)
        self.onPreview?(value)
        self.onCommit?()
      } else {
        self.onCancel?()
      }
    }
    addSubview(percentLabel)
    addSubview(slider)
    percentLabel.frame = NSRect(x: width - 106, y: 111, width: 86, height: 24)
    for view in subviews { view.autoresizingMask = .minYMargin }
    setFrameSize(NSSize(width: width, height: frame.height + finishEditor.frame.height))
    addSubview(finishEditor)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  // Keep the scale clear of the thumb. AppKit draws every native snap point.
  var scaleMarks: [NSRect] {
    let knob = trackingCell.knobRect(flipped: slider.isFlipped)
    let bar = trackingCell.barRect(flipped: slider.isFlipped)
    let track = convert(bar.insetBy(dx: knob.width / 2, dy: 0), from: slider)
    return (0...10).map { index in
      let x = track.minX + track.width * CGFloat(index) / 10
      return NSRect(x: x.rounded(), y: slider.frame.minY - 6, width: 1, height: 5)
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    NSColor.tertiaryLabelColor.setFill()
    for mark in scaleMarks { mark.fill() }
  }

  func syncPaper(_ settings: Settings) {
    for button in paperButtons {
      button.state = button.texture == settings.texture ? .on : .off
    }
    if selectedTexture != settings.texture { finishEditor.load(settings.finish) }
    selectedTexture = settings.texture
    tonePicker.selectedSegment = PaperTone.allCases.firstIndex(of: settings.tone)!
  }

  @objc private func choosePaper(_ sender: PaperButton) {
    guard sender.texture != selectedTexture,
      PaperTone.allCases.indices.contains(tonePicker.selectedSegment)
    else { return }
    onPaperChange?(sender.texture, PaperTone.allCases[tonePicker.selectedSegment])
  }

  @objc private func chooseTone() {
    guard let selectedTexture, PaperTone.allCases.indices.contains(tonePicker.selectedSegment)
    else { return }
    onPaperChange?(selectedTexture, PaperTone.allCases[tonePicker.selectedSegment])
  }

  /// The percent currently shown by the control; assigning it moves the knob silently.
  var percent: Int {
    get { Int(slider.doubleValue.rounded()) }
    set {
      slider.doubleValue = Double(newValue)
      reflect(percent: newValue)
    }
  }

  private func reflect(percent: Int) {
    percentLabel.stringValue = "\(percent)%"
    slider.setAccessibilityValueDescription("\(percent)%")
  }

  @objc private func adjust(_ sender: NSSlider) {
    let value = Int(sender.doubleValue.rounded())
    sender.doubleValue = Double(value)
    reflect(percent: value)
    // Mouse-drag actions preview only; release commits via TrackingSliderCell.stopTracking.
    // Keyboard and accessibility adjustments run outside mouse tracking and commit immediately.
    onPreview?(value)
    if !trackingCell.isTrackingMouse { onCommit?() }
  }
}
