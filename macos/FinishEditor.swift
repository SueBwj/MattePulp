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
  private let advanced = NSView(frame: NSRect(x: 0, y: 74, width: 400, height: 232))
  private let language: AppLanguage
  private var saved = PaperFinish()
  private var showingRenderFailure = false
  private(set) var draft = PaperFinish()
  var onPreview: ((PaperFinish) -> Void)?
  var onSave: ((PaperFinish) -> Bool)?
  var onCancel: (() -> Void)?
  var onExpand: ((CGFloat) -> Void)?

  init(language: AppLanguage) {
    self.language = language
    super.init(frame: NSRect(x: 0, y: 0, width: 400, height: 146))
    let title = NSTextField(labelWithString: language.finishTitle)
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    title.frame = NSRect(x: 16, y: 117, width: 125, height: 20)
    title.autoresizingMask = .minYMargin
    addSubview(title)
    presets.addItems(withTitles: language.presetLabels)
    presets.frame = NSRect(x: 154, y: 110, width: 233, height: 30)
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
    disclosure.frame = NSRect(x: 16, y: 79, width: 190, height: 22)
    disclosure.autoresizingMask = .minYMargin
    disclosure.setAccessibilityLabel(language.finishAdvanced)
    disclosure.target = self
    disclosure.action = #selector(expand)
    addSubview(disclosure)

    advanced.isHidden = true
    addSubview(advanced)
    let background = NSTextField(labelWithString: language.finishBackground)
    background.frame = NSRect(x: 16, y: 202, width: 135, height: 20)
    advanced.addSubview(background)
    backgrounds.addItems(withTitles: language.modeLabels)
    backgrounds.frame = NSRect(x: 154, y: 195, width: 233, height: 30)
    backgrounds.setAccessibilityLabel(language.finishBackground)
    backgrounds.target = self
    backgrounds.action = #selector(chooseBackground)
    advanced.addSubview(backgrounds)

    for (index, caption) in language.knobLabels.enumerated() {
      let y = CGFloat(5 - index) * 32 + 5
      let label = NSTextField(labelWithString: caption)
      label.frame = NSRect(x: 16, y: y, width: 137, height: 20)
      label.font = .systemFont(ofSize: 12)
      advanced.addSubview(label)
      let slider = PercentSlider(frame: NSRect(x: 155, y: y - 2, width: 179, height: 24))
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
      value.frame = NSRect(x: 335, y: y, width: 49, height: 20)
      percentages.append(value)
      advanced.addSubview(value)
    }

    status.font = .systemFont(ofSize: 12)
    status.frame = NSRect(x: 16, y: 49, width: 368, height: 20)
    addSubview(status)
    func button(_ button: NSButton, _ title: String, _ action: Selector) {
      button.title = title
      button.bezelStyle = .rounded
      button.target = self
      button.action = action
      button.sizeToFit()
      addSubview(button)
    }
    button(reset, language.finishReset, #selector(restore))
    button(cancel, language.finishCancel, #selector(discard))
    button(save, language.finishSave, #selector(commit))
    save.keyEquivalent = "\r"
    save.bezelColor = paperInk
    reset.setFrameOrigin(NSPoint(x: 16, y: 10))
    save.setFrameOrigin(NSPoint(x: 384 - save.frame.width, y: 10))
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
    showingRenderFailure = false
    status.textColor = .secondaryLabelColor
    status.stringValue = draft == saved ? "" : language.finishPreview
  }

  private func preview() {
    reflect()
    onPreview?(draft)
  }

  @objc private func expand() {
    advanced.isHidden = disclosure.state != .on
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
    onCancel?()
  }

  func showSaveFailure() {
    showingRenderFailure = false
    status.textColor = .systemRed
    status.stringValue = language.finishFailed
  }

  func showRenderFailure() {
    showingRenderFailure = true
    status.textColor = .systemRed
    status.stringValue = language.finishRenderFailed
  }

  func clearRenderFailure() {
    if showingRenderFailure { reflect() }
  }

  @objc private func commit() {
    // A preset save must not replace the last confirmed custom controls with a trial edit.
    var confirmed = draft
    if confirmed.preset != .custom { confirmed.custom = saved.custom }
    // Roll back before the callback so its specific failure message stays visible.
    load(saved)
    if onSave?(confirmed) == true {
      load(confirmed)
      status.textColor = paperInk
      status.stringValue = language.finishSaved
    }
  }
}
