import AppKit

/// Smallest native focusable host for the intensity control, anchored at the menu bar
/// item. Nonactivating: the panel becomes the key window without activating this app,
/// so hardware keyboard focus reaches the slider while the frontmost application (and
/// its exclusion eligibility) is untouched. Esc and clicking away both close it.
@MainActor
final class IntensityPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }

  init(view: IntensitySliderView, title: String = "Intensity") {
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
    contentView = view
    standardWindowButton(.miniaturizeButton)?.isHidden = true
    standardWindowButton(.zoomButton)?.isHidden = true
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
private final class PercentSlider: NSSlider {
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

/// Menu-bar intensity control: a native, keyboard-focusable slider with a live percent
/// readout. Mouse drags and arrow keys both move in real one-percentage-point steps
/// independently of the visual ticks. Dragging previews without touching storage.
/// Mouse release, key presses, and accessibility adjustments additionally invoke `onCommit`
/// so the shown value is persisted.
@MainActor
final class IntensitySliderView: NSView {
  let texturePicker = NSPopUpButton()
  let tonePicker = NSPopUpButton()
  var onPaperChange: ((String, PaperTone) -> Void)?
  let slider: NSSlider
  let percentLabel: NSTextField
  private let trackingCell: TrackingSliderCell

  var onPreview: ((Int) -> Void)?
  var onCommit: (() -> Void)?
  var onCancel: (() -> Void)?

  init(intensity: Int, text: MenuText = .make(.en)) {
    let titleText = text.intensityMenu
    let title = NSTextField(labelWithString: titleText)
    title.font = .menuFont(ofSize: 0)
    title.textColor = .secondaryLabelColor
    percentLabel = NSTextField(labelWithString: "\(intensity)%")
    percentLabel.font = .monospacedDigitSystemFont(
      ofSize: NSFont.menuFont(ofSize: 0).pointSize, weight: .regular)
    percentLabel.textColor = .labelColor
    percentLabel.alignment = .right
    let cell = TrackingSliderCell()
    trackingCell = cell
    slider = PercentSlider(frame: .zero)
    slider.cell = cell
    slider.minValue = Double(Settings.intensityRange.lowerBound)
    slider.maxValue = Double(Settings.intensityRange.upperBound)
    slider.doubleValue = Double(intensity)
    slider.isContinuous = true
    slider.setAccessibilityLabel(titleText)
    slider.setAccessibilityValueDescription("\(intensity)%")
    super.init(frame: NSRect(x: 0, y: 0, width: 268, height: 144))
    for (picker, caption, y) in [
      (texturePicker, text.textureMenu, CGFloat(100)), (tonePicker, text.toneMenu, CGFloat(66)),
    ] {
      let label = NSTextField(labelWithString: caption)
      label.font = .menuFont(ofSize: 0)
      label.textColor = .secondaryLabelColor
      label.frame = NSRect(x: 16, y: y + 6, width: 68, height: 18)
      picker.frame = NSRect(x: 80, y: y, width: 176, height: 28)
      picker.setAccessibilityLabel(caption)
      picker.target = self
      picker.action = #selector(choosePaper)
      addSubview(label)
      addSubview(picker)
    }
    texturePicker.addItems(
      withTitles: Settings.textures.map {
        MenuText.textureTitle(id: $0, language: text.language)
      })
    tonePicker.addItems(withTitles: PaperTone.allCases.map(text.toneTitle))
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
    addSubview(title)
    addSubview(percentLabel)
    addSubview(slider)
    title.frame = NSRect(x: 16, y: 40, width: 150, height: 18)
    percentLabel.frame = NSRect(x: 166, y: 40, width: 86, height: 18)
    slider.frame = NSRect(x: 16, y: 12, width: 236, height: 24)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  // Keep the scale clear of the thumb. AppKit draws every native snap point.
  var scaleMarks: [NSRect] {
    let knob = trackingCell.knobRect(flipped: slider.isFlipped)
    let bar = trackingCell.barRect(flipped: slider.isFlipped)
    let track = convert(bar.insetBy(dx: knob.width / 2, dy: 0), from: slider)
    return (0...10).map { index in
      let x = track.minX + track.width * CGFloat(index) / 10
      return NSRect(x: x.rounded(), y: 6, width: 1, height: 5)
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    NSColor.secondaryLabelColor.setFill()
    for mark in scaleMarks { mark.fill() }
  }

  func syncPaper(_ settings: Settings) {
    if let index = Settings.textures.firstIndex(of: settings.texture) {
      texturePicker.selectItem(at: index)
    }
    tonePicker.selectItem(at: PaperTone.allCases.firstIndex(of: settings.tone)!)
  }

  @objc private func choosePaper() {
    let texture = texturePicker.indexOfSelectedItem
    let tone = tonePicker.indexOfSelectedItem
    guard Settings.textures.indices.contains(texture), PaperTone.allCases.indices.contains(tone)
    else { return }
    onPaperChange?(Settings.textures[texture], PaperTone.allCases[tone])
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
