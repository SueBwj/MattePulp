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
    contentView = scroll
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
    let height = min(editor.frame.height + chrome, visibleFrame.height - 16)
    let extra =
      height < editor.frame.height + chrome && scroll.scrollerStyle == .legacy
      ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
    var next = frame
    next.size = NSSize(width: editor.frame.width + extra, height: height)
    next.origin.y = max(visibleFrame.minY + 8, frame.maxY - height)
    setFrame(next, display: true)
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

/// Keep AppKit's radio group, keyboard handling and accessibility semantics.
@MainActor
final class PaperButton: NSButton {
  let texture: String
  private let sample: NSImage?
  @objc dynamic var selectionProgress: CGFloat = 1 {
    didSet { needsDisplay = true }
  }

  init(texture: String, title: String, swatch: CGImage?, frame: NSRect) {
    self.texture = texture
    sample = swatch.map { NSImage(cgImage: $0, size: NSSize(width: 44, height: 44)) }
    super.init(frame: frame)
    setButtonType(.radio)
    isBordered = false
    self.title = title
    setAccessibilityLabel(title)
    focusRingType = .exterior
    animations = [#keyPath(selectionProgress): CABasicAnimation()]
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  private var outline: NSBezierPath {
    NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 9, yRadius: 9)
  }

  override func drawFocusRingMask() { outline.fill() }
  override var focusRingMaskBounds: NSRect { bounds }

  func animateSelection() {
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
      selectionProgress = 1
      return
    }
    selectionProgress = 0
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.34
      context.timingFunction = CAMediaTimingFunction(name: .linear)
      animator().selectionProgress = 1
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    let selected = state == .on
    let edge = outline
    NSColor.controlBackgroundColor.setFill()
    edge.fill()
    paperInk.withAlphaComponent(isHighlighted ? 0.2 : selected ? 0.11 : 0.02).setFill()
    edge.fill()
    (selected ? paperInk : NSColor.separatorColor).setStroke()
    edge.stroke()

    // Lift the sample by its corner, then settle it as the check is drawn.
    let progress = selected ? selectionProgress : 1
    let lift = pow(sin(.pi * min(1, progress / 0.78)), 2)
    let inset = NSRect(x: 7, y: 7, width: 44, height: 44)
    NSGraphicsContext.saveGraphicsState()
    let context = NSGraphicsContext.current?.cgContext
    context?.translateBy(x: inset.midX, y: inset.midY - lift * 3)
    context?.rotate(by: -lift * 0.10)
    context?.translateBy(x: -inset.midX, y: -inset.midY)
    let paper = NSBezierPath(roundedRect: inset, xRadius: 5, yRadius: 5)
    if lift > 0.01 {
      context?.setShadow(
        offset: CGSize(width: 0, height: -2), blur: 4,
        color: NSColor.black.withAlphaComponent(0.25 * lift).cgColor)
      NSColor.controlBackgroundColor.setFill()
      paper.fill()
    }
    paper.addClip()
    sample?.draw(
      in: inset, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true,
      hints: nil)
    NSGraphicsContext.restoreGraphicsState()

    let label = NSAttributedString(
      string: title,
      attributes: [
        .font: NSFont.systemFont(ofSize: 13, weight: .medium),
        .foregroundColor: selected ? paperInk : NSColor.labelColor,
      ])
    let width = bounds.width - 84
    let height = ceil(
      label.boundingRect(
        with: NSSize(width: width, height: bounds.height), options: .usesLineFragmentOrigin
      ).height)
    label.draw(
      with: NSRect(x: 60, y: floor((bounds.height - height) / 2), width: width, height: height),
      options: .usesLineFragmentOrigin)
    if selected && progress > 0.32 {
      let down = min(1, (progress - 0.32) / 0.2)
      let up = max(0, (progress - 0.52) / 0.48)
      let tick = NSBezierPath()
      tick.move(to: NSPoint(x: bounds.width - 19, y: 29))
      tick.line(to: NSPoint(x: bounds.width - 19 + 3 * down, y: 29 + 4 * down))
      if up > 0 {
        tick.line(to: NSPoint(x: bounds.width - 16 + 6 * up, y: 33 - 8 * up))
      }
      tick.lineWidth = 2
      tick.lineCapStyle = .round
      tick.lineJoinStyle = .round
      paperInk.setStroke()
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
    finishEditor = FinishEditor(language: text.language)
    let titleText = text.intensityMenu
    let width: CGFloat = 400
    let contentWidth = width - 32
    tonePicker = NSSegmentedControl(
      labels: PaperTone.allCases.map(text.toneTitle), trackingMode: .selectOne,
      target: nil, action: nil)
    percentLabel = NSTextField(labelWithString: "\(intensity)%")
    percentLabel.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
    percentLabel.alignment = .right
    let cell = TrackingSliderCell()
    trackingCell = cell
    slider = PercentSlider(frame: NSRect(x: 16, y: 110, width: contentWidth, height: 24))
    slider.cell = cell
    slider.trackFillColor = paperInk
    percentLabel.textColor = paperInk
    slider.minValue = Double(Settings.intensityRange.lowerBound)
    slider.maxValue = Double(Settings.intensityRange.upperBound)
    slider.doubleValue = Double(intensity)
    slider.isContinuous = true
    slider.setAccessibilityLabel(titleText)
    slider.setAccessibilityValueDescription("\(intensity)%")
    super.init(frame: NSRect(x: 0, y: 0, width: width, height: 474))

    func heading(_ caption: String, y: CGFloat) {
      let label = NSTextField(labelWithString: caption)
      label.font = .systemFont(ofSize: 13, weight: .semibold)
      label.frame = NSRect(x: 16, y: y, width: 200, height: 18)
      addSubview(label)
    }
    heading(text.paperTextures, y: 442)
    let cardWidth = (contentWidth - 8) / 2
    for (index, texture) in Settings.textures.enumerated() {
      let frame = NSRect(
        x: 16 + CGFloat(index % 2) * (cardWidth + 8), y: 374 - CGFloat(index / 2) * 66,
        width: cardWidth, height: 58)
      let button = PaperButton(
        texture: texture, title: MenuText.textureTitle(id: texture, language: text.language),
        swatch: swatches[texture], frame: frame)
      button.target = self
      button.action = #selector(choosePaper(_:))
      paperButtons.append(button)
      addSubview(button)
    }
    heading(titleText, y: 140)
    for endpoint in [Settings.intensityRange.lowerBound, Settings.intensityRange.upperBound] {
      let label = NSTextField(labelWithString: "\(endpoint)%")
      label.font = .systemFont(ofSize: 11)
      label.textColor = .secondaryLabelColor
      label.sizeToFit()
      let left = endpoint == Settings.intensityRange.lowerBound
      label.setFrameOrigin(NSPoint(x: left ? 16 : width - 16 - label.frame.width, y: 88))
      addSubview(label)
    }
    heading(text.toneMenu, y: 56)
    tonePicker.frame = NSRect(x: 16, y: 14, width: contentWidth, height: 32)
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
    percentLabel.frame = NSRect(x: width - 102, y: 140, width: 86, height: 18)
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
    NSColor.secondaryLabelColor.setFill()
    for mark in scaleMarks { mark.fill() }
  }

  func syncPaper(_ settings: Settings) {
    for button in paperButtons {
      button.state = button.texture == settings.texture ? .on : .off
      if button.state == .on, let selectedTexture, selectedTexture != settings.texture {
        button.animateSelection()
      }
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
