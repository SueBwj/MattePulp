import AppKit

@MainActor
final class FinishEditor: NSView {
  let presets = NSPopUpButton()
  let backgrounds = NSPopUpButton()
  let disclosure = NSButton()
  let reset = NSButton()
  let cancel = NSButton()
  let save = NSButton()
  let status = NSTextField(labelWithString: "")
  private(set) var sliders: [NSSlider] = []
  private var percentages: [NSTextField] = []
  let footer: NSView
  private let advanced: NSView
  private let statusIcon = NSImageView()
  private let language: AppLanguage
  private var saved = PaperFinish()
  private enum Failure { case render, save }
  private var failure: Failure?
  private(set) var draft = PaperFinish()
  var onPreview: ((PaperFinish) -> Void)?
  var onSave: ((PaperFinish) -> Bool)?
  var onCancel: (() -> Void)?
  var onExpand: ((CGFloat) -> Void)?

  init(language: AppLanguage, width: CGFloat) {
    self.language = language
    footer = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 80))
    advanced = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 232))
    super.init(frame: NSRect(x: 0, y: 0, width: width, height: 58))
    let separator = NSBox(frame: NSRect(x: 20, y: 56, width: width - 40, height: 1))
    separator.boxType = .separator
    separator.autoresizingMask = .minYMargin
    addSubview(separator)
    let title = NSTextField(labelWithString: language.finishTitle)
    title.font = .systemFont(ofSize: 14, weight: .semibold)
    title.frame = NSRect(x: 20, y: 18, width: 76, height: 20)
    title.autoresizingMask = .minYMargin
    addSubview(title)
    presets.addItems(withTitles: language.presetLabels)
    presets.autoresizingMask = .minYMargin
    presets.setAccessibilityLabel(language.finishTitle)
    presets.target = self
    presets.action = #selector(choosePreset)
    addSubview(presets)

    disclosure.title = language.finishAdvanced
    disclosure.isBordered = false
    disclosure.alignment = .left
    disclosure.imagePosition = .imageLeading
    disclosure.image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil)
    disclosure.alternateImage = NSImage(
      systemSymbolName: "chevron.down", accessibilityDescription: nil)
    disclosure.setButtonType(.toggle)
    disclosure.sizeToFit()
    let disclosureWidth = disclosure.frame.width + 8
    disclosure.frame = NSRect(
      x: width - 20 - disclosureWidth, y: 15, width: disclosureWidth, height: 28)
    presets.frame = NSRect(x: 93, y: 14, width: disclosure.frame.minX - 105, height: 30)
    disclosure.autoresizingMask = .minYMargin
    disclosure.setAccessibilityLabel(language.finishAdvanced)
    disclosure.setAccessibilityExpanded(false)
    disclosure.target = self
    disclosure.action = #selector(expand)
    addSubview(disclosure)

    advanced.isHidden = true
    addSubview(advanced)
    let background = NSTextField(labelWithString: language.finishBackground)
    background.frame = NSRect(x: 20, y: 202, width: 135, height: 20)
    advanced.addSubview(background)
    backgrounds.addItems(withTitles: language.modeLabels)
    backgrounds.frame = NSRect(x: 156, y: 195, width: width - 173, height: 30)
    backgrounds.setAccessibilityLabel(language.finishBackground)
    backgrounds.target = self
    backgrounds.action = #selector(chooseBackground)
    advanced.addSubview(backgrounds)

    for (index, caption) in language.knobLabels.enumerated() {
      let y = CGFloat(5 - index) * 32 + 5
      let label = NSTextField(labelWithString: caption)
      label.frame = NSRect(x: 20, y: y, width: 137, height: 20)
      label.font = .systemFont(ofSize: 12)
      advanced.addSubview(label)
      let slider = PercentSlider(frame: NSRect(x: 159, y: y - 2, width: width - 237, height: 24))
      slider.minValue = Double(PaperFinish.limits[index].lowerBound)
      slider.maxValue = Double(PaperFinish.limits[index].upperBound)
      slider.isContinuous = true
      slider.tag = index
      slider.trackFillColor = paperInk
      slider.setAccessibilityLabel(caption)
      slider.target = self
      slider.action = #selector(adjust(_:))
      sliders.append(slider)
      advanced.addSubview(slider)
      let value = NSTextField(labelWithString: "")
      value.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
      value.textColor = paperInk
      value.alignment = .right
      value.frame = NSRect(x: width - 72, y: y, width: 52, height: 20)
      percentages.append(value)
      advanced.addSubview(value)
    }

    let divider = NSBox(frame: NSRect(x: 20, y: 78, width: width - 40, height: 1))
    divider.boxType = .separator
    footer.addSubview(divider)
    statusIcon.frame = NSRect(x: 20, y: 51, width: 16, height: 16)
    statusIcon.setAccessibilityElement(false)
    footer.addSubview(statusIcon)
    status.font = .systemFont(ofSize: 12)
    status.frame = NSRect(x: 42, y: 49, width: width - 62, height: 20)
    footer.addSubview(status)
    func button(_ button: NSButton, _ title: String, _ action: Selector) {
      button.title = title
      button.bezelStyle = .rounded
      button.target = self
      button.action = action
      button.sizeToFit()
      footer.addSubview(button)
    }
    button(reset, language.finishReset, #selector(restore))
    button(cancel, language.finishCancel, #selector(discard))
    button(save, language.finishSave, #selector(commit))
    save.keyEquivalent = "\r"
    save.bezelColor = paperInk
    reset.setFrameOrigin(NSPoint(x: 20, y: 10))
    save.setFrameOrigin(NSPoint(x: width - 20 - save.frame.width, y: 10))
    cancel.setFrameOrigin(NSPoint(x: save.frame.minX - cancel.frame.width - 8, y: 10))
    reflect()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  func load(_ finish: PaperFinish) {
    saved = finish
    draft = finish
    reflect()
  }

  private func reflect() {
    presets.selectItem(at: PaperFinish.Preset.allCases.firstIndex(of: draft.preset)!)
    presets.lastItem?.isEnabled = draft.custom != nil
    presets.autoenablesItems = false
    backgrounds.selectItem(at: PaperFinish.Appearance.allCases.firstIndex(of: draft.appearance)!)
    for (index, value) in draft.controls.enumerated() {
      sliders[index].doubleValue = Double(value)
      sliders[index].setAccessibilityValueDescription("\(value)%")
      percentages[index].stringValue = "\(value)%"
    }
    save.isEnabled = draft != saved
    cancel.isEnabled = draft != saved
    reset.isEnabled =
      draft.preset != .original || draft.appearance != .auto || draft.custom != saved.custom
    failure = nil
    if draft == saved {
      show(language.finishHint, icon: "eye")
    } else {
      show(language.finishPreview, icon: "eye.fill", color: paperInk)
    }
  }

  private func show(_ message: String, icon: String, color: NSColor = .secondaryLabelColor) {
    guard status.stringValue != message else { return }
    status.stringValue = message
    status.textColor = color
    statusIcon.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
    statusIcon.contentTintColor = failure == nil ? color : .systemRed
    if let window, window.isVisible, message != language.finishHint {
      NSAccessibility.post(
        element: window, notification: .announcementRequested,
        userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }
  }

  private func preview() {
    reflect()
    onPreview?(draft)
  }

  @objc private func expand() {
    advanced.isHidden = disclosure.state != .on
    disclosure.setAccessibilityExpanded(!advanced.isHidden)
    let delta = advanced.frame.height * (advanced.isHidden ? -1 : 1)
    setFrameSize(NSSize(width: frame.width, height: frame.height + delta))
    onExpand?(delta)
  }

  @objc private func choosePreset() {
    draft.preset = PaperFinish.Preset.allCases[presets.indexOfSelectedItem]
    preview()
  }

  @objc private func chooseBackground() {
    draft.appearance = PaperFinish.Appearance.allCases[backgrounds.indexOfSelectedItem]
    preview()
  }

  @objc private func adjust(_ slider: NSSlider) {
    var values = draft.controls
    values[slider.tag] = Int(slider.doubleValue.rounded())
    guard values != draft.controls else { return }
    draft.custom = values
    draft.preset = .custom
    preview()
  }

  @objc private func restore() {
    draft = PaperFinish()
    draft.custom = saved.custom
    preview()
  }

  @objc private func discard() {
    load(saved)
    show(language.finishCancelled, icon: "arrow.uturn.backward")
    onCancel?()
  }

  func showSaveFailure() {
    failure = .save
    show(language.finishFailed, icon: "exclamationmark.triangle.fill", color: .labelColor)
  }

  func clearSaveFailure() {
    if failure == .save { reflect() }
  }

  func showRenderFailure() {
    failure = .render
    show(language.finishRenderFailed, icon: "exclamationmark.triangle.fill", color: .labelColor)
  }

  func clearRenderFailure() {
    if failure == .render { reflect() }
  }

  @objc private func commit() {
    // A preset save must not replace the last confirmed custom controls with a trial edit.
    var confirmed = draft
    if confirmed.preset != .custom { confirmed.custom = saved.custom }
    // Roll back before the callback so its specific failure message stays visible.
    load(saved)
    if onSave?(confirmed) == true {
      load(confirmed)
      show(language.finishSaved, icon: "checkmark.circle.fill", color: paperInk)
    }
  }
}
