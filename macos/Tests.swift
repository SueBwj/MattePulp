import AppKit

@MainActor
func viewTree(_ view: NSView) -> [NSView] {
  [view] + view.subviews.flatMap(viewTree)
}

@MainActor
func require(_ condition: @autoclosure () -> Bool, _ message: String) {
  if !condition() {
    fputs("FAIL: \(message)\n", stderr)
    exit(1)
  }
}

@MainActor
private func foregroundSessionFailure() -> String? {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else {
    return "no Quartz GUI session; run the native journey from a logged-in macOS desktop"
  }
  // The lock flag is optional and undocumented; only an explicit true establishes a lock.
  if session["CGSSessionScreenIsLocked"] as? Bool == true {
    return "macOS screen is locked; unlock it before running the native journey"
  }
  if session["kCGSessionLoginDoneKey"] as? Bool == false
    || session["kCGSSessionOnConsoleKey"] as? Bool == false || NSScreen.screens.isEmpty
  {
    return "no active macOS desktop; run the native journey in a logged-in session with a display"
  }
  return nil
}

@MainActor
func loginItemTests(resources: URL, scratch: URL) throws {
  let app = "com.suebwj.sue-paper"
  let other = "com.example.other"
  var registrations: [String: LoginItemState] = [other: .on]
  var readUnavailable = false
  var writeError = false
  var nextEnabledState: LoginItemState = .on
  var writes = 0
  let service = LoginItem(
    status: { readUnavailable ? .unavailable : (registrations[app] ?? .off) },
    write: { enabled in
      writes += 1
      if writeError { throw LoginItemError.registrationFailed }
      registrations[app] = enabled ? nextEnabledState : nil
    })
  func controller() throws -> AppController {
    try AppController(settingsDirectory: scratch, resources: resources, loginItem: service)
  }
  let first = try controller()
  let english = MenuText.make(.en)
  let chinese = MenuText.make(.zhHans)
  func menu(_ controller: AppController, _ text: MenuText = MenuText.make(.en)) -> NSMenu {
    let menu = NSMenu()
    controller.appendLoginItemMenu(to: menu, text: text)
    return menu
  }
  let open = menu(first)
  require(
    open.items.count == 1 && open.items[0].title == "Launch at login"
      && open.items[0].state == .off && open.items[0].isEnabled && writes == 0,
    "opening the native menu keeps launch at login off")
  open.performActionForItem(at: 0)
  open.performActionForItem(at: 0)
  require(writes == 1, "repeated opt-in is idempotent")
  let reopened = try controller()
  let on = menu(reopened, chinese)
  require(
    on.items[0].title == "登录时启动" && on.items[0].state == .on,
    "recreated controller shows the live registration in Chinese")

  writeError = true
  on.performActionForItem(at: 0)
  let failedRemoval = menu(reopened)
  require(
    failedRemoval.items[0].state == .on
      && failedRemoval.items[1].title == english.loginChangeFailed,
    "failed opt-out reports the failure and keeps the actual state")
  writeError = false
  on.performActionForItem(at: 0)
  on.performActionForItem(at: 0)
  require(writes == 3 && menu(reopened).items[0].state == .off, "repeated opt-out is idempotent")

  writeError = true
  open.performActionForItem(at: 0)
  let failedEnable = menu(first)
  require(
    failedEnable.items[0].state == .off && failedEnable.items[1].title == english.loginChangeFailed,
    "failed opt-in never checks launch at login")
  writeError = false
  nextEnabledState = .requiresApproval
  open.performActionForItem(at: 0)
  let pending = menu(first)
  require(
    pending.items.count == 3 && pending.items[0].state == .off && !pending.items[0].isEnabled
      && pending.items[1].title == english.loginApproval,
    "system approval is a separate, unchecked state")
  pending.performActionForItem(at: 2)
  require(
    registrations[app] == nil && registrations[other] == .on,
    "removing the pending item leaves the other registration alone")

  readUnavailable = true
  let unavailable = menu(first, chinese)
  require(
    unavailable.items[0].state == .off && !unavailable.items[0].isEnabled
      && unavailable.items[1].title == chinese.loginUnavailable,
    "lookup failure disables the checkbox and reports unknown state")
  readUnavailable = false
  registrations[app] = .on
  require(menu(first).items[0].state == .on, "menu reads external state changes")
  print("PASS: AppKit login item menu with isolated registration states")
}

@MainActor
func settingsTests(_ scratch: URL) throws {
  let url = scratch.appendingPathComponent("settings-tests/settings.json")
  let missing = try Settings.load(from: url)
  require(missing == Settings(), "missing settings use defaults")
  let partial = try JSONDecoder().decode(Settings.self, from: Data("{\"enabled\":false}".utf8))
  require(!partial.enabled && partial.intensity == 67, "partial settings keep defaults")
  require(partial.language == nil, "old settings omit language")
  let toneBase = """
    "enabled":false,"texture":"Parchment","intensity":17,"language":"en",
    "exclusions":["com.example.fixture"],"schedule":{"timed":true,"start":"21:00","end":"22:00"}
    """
  let oldTone = try JSONDecoder().decode(Settings.self, from: Data("{\(toneBase)}".utf8))
  require(
    oldTone.tone == .original && !oldTone.enabled && oldTone.texture == "Parchment"
      && oldTone.opacity == 17 && oldTone.language == "en"
      && oldTone.exclusions == ["com.example.fixture"] && oldTone.schedule.validTime,
    "old settings retain their texture, intensity, language, exclusions and schedule")
  for invalid in ["null", "[]", "42", "{}", #""Sepia""#] {
    let data = Data("{\(toneBase),\"tone\":\(invalid)}".utf8)
    let decoded = try JSONDecoder().decode(Settings.self, from: data)
    require(decoded == oldTone, "invalid tone preserves every other field")
  }
  for (key, bad) in [
    ("enabled", "1"), ("texture", "[]"), ("language", "{}"), ("exclusions", "false"),
    ("intensity", "-1"), ("tone", "0"), ("schedule", "null"),
  ] {
    var expected = Settings()
    let intact: String
    if key == "enabled" {
      intact = #""texture":"RicePaper""#
      expected.texture = "RicePaper"
    } else {
      intact = #""enabled":false"#
      expected.enabled = false
    }
    let data = Data("{\"\(key)\":\(bad),\(intact)}".utf8)
    let decoded = try JSONDecoder().decode(Settings.self, from: data)
    require(decoded == expected, "bad \(key) falls back independently")
  }
  let unknown = try JSONDecoder().decode(
    Settings.self,
    from: Data("{\"enabled\":false,\"intensity\":15,\"language\":\"xx\"}".utf8))
  require(
    !unknown.enabled && unknown.intensity == 50 && unknown.language == nil,
    "unknown language does not reset settings")
  require(
    AppLanguage.resolved(saved: nil, preferred: ["zh-Hans-CN"]) == .zhHans, "simplified default")
  require(
    AppLanguage.resolved(saved: nil, preferred: ["zh-Hant-TW"]) == .zhHant, "traditional default")
  require(AppLanguage.resolved(saved: nil, preferred: ["en-US"]) == .en, "english default")
  require(AppLanguage.resolved(saved: nil, preferred: []) == .en, "missing locale uses English")
  require(AppLanguage.resolved(saved: "en", preferred: ["zh-Hans-CN"]) == .en, "saved choice wins")
  for language in AppLanguage.allCases {
    require(
      AppLanguage.resolved(saved: nil, preferred: ["xx", language.rawValue + "-XX"]) == language,
      "preferred language")
    require(
      AppLanguage.resolved(saved: language.rawValue, preferred: []) == language, "saved language")
  }
  require(AppLanguage.resolved(saved: nil, preferred: ["zh_HK"]) == .zhHant, "Hong Kong locale")
  var chosen = Settings()
  chosen.language = "zh-Hans"
  chosen.intensity = 25
  try chosen.save(to: url)
  let reopened = try Settings.load(from: url)
  require(reopened.language == "zh-Hans" && reopened.intensity == 25, "language reopens")
  let omitted = Settings()
  try omitted.save(to: url)
  let omittedText = String(decoding: try Data(contentsOf: url), as: UTF8.self)
  require(!omittedText.contains("\"language\""), "unset language is not written")
  var settings = Settings()
  settings.texture = "unknown"
  settings.intensity = 101
  settings.exclusions = [" com.example.fixture ", "com.example.fixture", ""]
  try settings.save(to: url)
  let normalized = try Settings.load(from: url)
  require(
    normalized.texture == "ClassicMatte" && normalized.intensity == 67, "invalid values normalized")
  require(normalized.exclusions == ["com.example.fixture"], "exclusions normalized")
  for outOfRange in [-1, 101] {
    settings.intensity = outOfRange
    settings.normalize()
    require(settings.intensity == 67, "out-of-range intensity normalizes to default")
  }
  for interior in Settings.intensityRange {
    settings.intensity = interior
    settings.normalize()
    require(settings.intensity == interior, "one-point intensities inside 0...100 stay")
  }
  settings.intensity = 17
  try settings.save(to: url)
  let roundTrip = try Settings.load(from: url)
  require(roundTrip.intensity == 17, "interior intensity round-trips")
  for (opacity, percent) in [(0, 0), (5, 17), (15, 50), (20, 67), (25, 83), (30, 100)] {
    let decoded = try JSONDecoder().decode(
      Settings.self, from: Data("{\"intensity\":\(opacity)}".utf8))
    require(decoded.intensity == percent, "legacy opacity maps to slider percentage")
    try decoded.save(to: url)
    let saved = try Settings.load(from: url)
    require(saved.opacity == Double(opacity), "legacy opacity survives a settings save")
  }
  settings = normalized
  settings.enabled = false
  try settings.save(to: url)
  let replaced = try Settings.load(from: url)
  require(replaced == settings, "atomic replacement persists settings")
  try Data("not json".utf8).write(to: url)
  do {
    _ = try Settings.load(from: url)
    require(false, "corrupt settings must report failure")
  } catch {}
  let now = Date()
  for enabled in [false, true] {
    for snoozed in [false, true] {
      for excluded in [false, true] {
        settings.enabled = enabled
        settings.exclusions = excluded ? ["fixture"] : []
        let visibility = Visibility(snoozeUntil: snoozed ? now.addingTimeInterval(60) : nil)
        require(
          visibility.evaluate(settings: settings, foreground: "fixture", now: now).state.isVisible
            == (enabled && !snoozed && !excluded), "visibility truth table")
      }
    }
  }
  settings.enabled = true
  settings.exclusions = []
  require(
    Visibility(snoozeUntil: now).evaluate(settings: settings, foreground: nil, now: now).state
      .isVisible,
    "snooze expires at deadline")
  print(
    "PASS: settings defaults, normalization, atomic replacement, corruption and visibility states")
}

@MainActor
func paperSnapshot(
  _ panel: IntensityPanel, _ name: String, _ appearance: NSAppearance.Name, _ evidence: URL
) throws {
  panel.appearance = NSAppearance(named: appearance)
  let view = panel.contentView!
  panel.editor.wantsLayer = true
  view.wantsLayer = true
  view.effectiveAppearance.performAsCurrentDrawingAppearance {
    let color = NSColor.windowBackgroundColor.cgColor
    view.layer?.backgroundColor = color
    panel.editor.layer?.backgroundColor = color
  }
  view.layoutSubtreeIfNeeded()
  let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
  view.cacheDisplay(in: view.bounds, to: rep)
  try rep.representation(using: .png, properties: [:])!.write(
    to: evidence.appendingPathComponent(name + ".png"))
}

@MainActor
func renderSyntheticSliderSnapshots(store: TextureStore, to evidence: URL) throws {
  try FileManager.default.createDirectory(at: evidence, withIntermediateDirectories: true)
  let swatches = store.swatches()
  require(swatches.count == Settings.textures.count, "paper swatches cover the catalog")
  require(swatches.values.allSatisfy { $0.width == 44 && $0.height == 44 }, "Pages crop size")
  let samples = store.swatches(size: PaperButton.sampleSize)
  require(
    samples.count == swatches.count
      && samples.values.allSatisfy { $0.width >= 100 && $0.height >= 48 },
    "panel samples cover the wider crops")
  for intensity in [0, 5, 50, 67, 100] {
    let language: AppLanguage = intensity == 0 || intensity == 100 ? .en : .zhHans
    let view = IntensitySliderView(
      intensity: intensity, swatches: samples, text: .make(language))
    var settings = Settings()
    settings.texture = language == .en ? "Parchment" : "BambooLaid"
    settings.tone = .lightWarm
    view.syncPaper(settings)
    let panel = IntensityPanel(view: view)
    require(
      view.paperButtons.map(\.texture) == Settings.textures, "paper grid follows catalog order")
    require(
      view.paperButtons.filter { $0.state == .on }.map(\.texture) == [settings.texture],
      "exactly the saved paper is checked")
    require(view.tonePicker.selectedSegment == 1, "panel reflects the saved tone")
    try paperSnapshot(
      panel, "slider-\(intensity)-synthetic", intensity == 0 || intensity == 5 ? .darkAqua : .aqua,
      evidence)
  }
}

/// Renders the first-launch language entry content from synthetic windows in light mode.
@MainActor
func writeWindowSnapshot(_ window: NSWindow, to url: URL) throws {
  window.appearance = NSAppearance(named: .aqua)
  let content = window.contentView!
  content.wantsLayer = true
  content.layer?.backgroundColor = NSColor.white.cgColor
  content.layoutSubtreeIfNeeded()
  let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds)
  require(bitmap != nil, "language entry bitmap created")
  content.cacheDisplay(in: content.bounds, to: bitmap!)
  let png = bitmap!.representation(using: .png, properties: [:])
  require(png != nil, "language entry synthetic PNG encoded")
  try png!.write(to: url)
}

@MainActor
func renderSyntheticLanguagePickerSnapshots(to evidence: URL) throws {
  try FileManager.default.createDirectory(at: evidence, withIntermediateDirectories: true)
  require(
    AppLanguage.allCases == [.zhHans, .zhHant, .en, .ja, .ko, .es, .fr, .de],
    "first-launch language order")
  for language in AppLanguage.allCases {
    let schedule = ScheduleWindow(language: language, settings: ScheduleSettings()) { _ in true }
    let content = schedule.window!.contentView!
    content.layoutSubtreeIfNeeded()
    let tables = viewTree(content).compactMap { $0 as? NSGridView }
    require(tables.count == 2, "time and location grids")
    for table in tables {
      let fields = (0..<2).map { table.cell(atColumnIndex: 1, rowIndex: $0).contentView! }
      let centers = fields.map { $0.convert($0.bounds, to: content).midY }
      require(abs(centers[1] - centers[0]) == 31, "uniform field spacing in " + language.menuTitle)
    }
    let picker = LanguagePickerWindow(following: language)
    let window = picker.window!
    window.contentView?.layoutSubtreeIfNeeded()
    let name = "language-picker-\(language.rawValue)-synthetic.png"
    try writeWindowSnapshot(window, to: evidence.appendingPathComponent(name))
  }
  // Failed-save state: the inline retry message stays inside the still-open entry.
  let failing = LanguagePickerWindow(following: .zhHans)
  failing.onChoose = { _ in false }
  let window = failing.window!
  window.contentView?.layoutSubtreeIfNeeded()
  let buttons = viewTree(window.contentView!).compactMap { $0 as? NSButton }
  buttons.first { $0.title == "简体中文" }!.performClick(nil)
  buttons.first { $0.keyEquivalent == "\r" }!.performClick(nil)
  try writeWindowSnapshot(
    window, to: evidence.appendingPathComponent("language-picker-failure-zh-Hans-synthetic.png"))
}

@MainActor
func renderTexture(_ image: CGImage, scale: CGFloat, intensity: Int) -> CGContext {
  let context = CGContext(
    data: nil, width: 1024, height: 1024, bitsPerComponent: 8,
    bytesPerRow: 4096, space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  context.scaleBy(x: scale, y: scale)
  TextureView.draw(
    image, in: context,
    bounds: CGRect(x: 0, y: 0, width: 1024 / scale, height: 1024 / scale), scale: scale,
    strength: Double(intensity) / 100)
  return context
}

@MainActor
func textureTests(resources: URL, evidence: URL) throws {
  let store = try TextureStore(directory: resources.appendingPathComponent("Textures"))
  try FileManager.default.createDirectory(at: evidence, withIntermediateDirectories: true)
  var fingerprints = Set<Data>()
  for texture in store.catalog {
    var previousAlpha = 0
    let image = try store.image(texture: texture.id, tone: .original)
    for intensity in [0, 1, 5, 17, 20, 50, 67, 100] {
      let normal = renderTexture(image, scale: 1, intensity: intensity)
      let retina = renderTexture(image, scale: 2, intensity: intensity)
      let bytes = Data(bytes: normal.data!, count: 4096 * 1024)
      require(
        bytes == Data(bytes: retina.data!, count: 4096 * 1024), "Retina physical pixels match 1x")
      require(bytes[0..<2048] == bytes[2048..<4096], "horizontal tile repeat")
      require(bytes[0..<4096] == bytes[(512 * 4096)..<(513 * 4096)], "vertical tile repeat")
      let alpha = stride(from: 3, to: bytes.count, by: 4).reduce(0) { $0 + Int(bytes[$1]) }
      if intensity == 0 {
        require(bytes.allSatisfy { $0 == 0 }, "zero strength clears every pixel")
        continue
      }
      require(alpha > previousAlpha, "strength increases opacity")
      let average = Double(alpha) / (1024 * 1024 * 255)
      require(abs(average - Double(intensity) * 0.003) < 0.01, "strength scales a 30% tile")
      previousAlpha = alpha
      if intensity == 100 { fingerprints.insert(bytes.prefix(4096)) }
      func writeComposite() throws {
        // Render only invented paper/text bars. Never read the desktop or another window.
        let composite = CGContext(
          data: nil, width: 768, height: 512, bitsPerComponent: 8,
          bytesPerRow: 768 * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        composite.setFillColor(NSColor.white.cgColor)
        composite.fill(CGRect(x: 0, y: 0, width: 768, height: 512))
        composite.setFillColor(NSColor(white: 0.18, alpha: 1).cgColor)
        for y in stride(from: 24, to: 490, by: 18) {
          for x in stride(from: 24, to: 730, by: 61) {
            composite.fill(CGRect(x: x, y: y, width: 49, height: 5))
          }
        }
        composite.draw(normal.makeImage()!, in: CGRect(x: 0, y: 0, width: 1024, height: 1024))
        let bitmap = NSBitmapImageRep(cgImage: composite.makeImage()!)
        try bitmap.representation(using: .png, properties: [:])!.write(
          to: evidence.appendingPathComponent("\(texture.id)-\(intensity)-synthetic.png"))
      }
      if intensity == 20 { try writeComposite() }
      if texture.id == "ClassicMatte" && [5, 17, 50, 100].contains(intensity) {
        try writeComposite()
      }
    }
  }
  require(
    fingerprints.count == Settings.textures.count,
    "all full-strength textures differ")
  try renderSyntheticSliderSnapshots(store: store, to: evidence)
  print(
    "PASS: \(store.catalog.count) textures at representative strengths, monotonic strength, seamless repeats and 1x/2x equality"
  )
}

@MainActor
func toneTextureTests(resources: URL, evidence: URL) throws {
  let store = try TextureStore(directory: resources.appendingPathComponent("Textures"))
  for texture in store.catalog {
    for intensity in [5, 17, 20, 50, 100] {
      var original: Data?
      for tone in PaperTone.allCases {
        let image = try store.image(texture: texture.id, tone: tone)
        let normal = renderTexture(image, scale: 1, intensity: intensity)
        let retina = renderTexture(image, scale: 2, intensity: intensity)
        let bytes = Data(bytes: normal.data!, count: 4096 * 1024)
        require(bytes == Data(bytes: retina.data!, count: bytes.count), "tone 1x/2x pixel equality")
        require(bytes[0..<2048] == bytes[2048..<4096], "tone horizontal tile repeat")
        require(bytes[0..<4096] == bytes[(512 * 4096)..<(513 * 4096)], "tone vertical tile repeat")
        if let original {
          require(bytes != original, "warm tone differs from original")
          require(
            stride(from: 3, to: 4096, by: 4).allSatisfy { bytes[$0] == original[$0] },
            "AppKit draw preserves original alpha")
        } else {
          original = bytes
        }
        if intensity == 20 || texture.id == "ClassicMatte" {
          try writeToneComposite(normal.makeImage()!, texture.id, intensity, tone, evidence)
        }
      }
    }
  }
  print("PASS: three tones preserve physical pixels, tile repeat and alpha through AppKit")
}

@MainActor
func writeToneComposite(
  _ tiled: CGImage, _ texture: String, _ strength: Int, _ tone: PaperTone, _ evidence: URL
) throws {
  let width = 512
  let height = 160
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  let rect = CGRect(x: 0, y: 0, width: width, height: height)
  let overlay = tiled.cropping(to: rect)!
  for (surface, gray, ink) in [("light", 0.96, 0.19), ("dark", 0.11, 0.78)] {
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(CGColor(srgbRed: gray, green: gray, blue: gray, alpha: 1))
    context.fill(rect)
    context.setFillColor(CGColor(srgbRed: ink, green: ink, blue: ink, alpha: 1))
    context.fill(CGRect(x: 32, y: 118, width: 126, height: 11))
    for (index, length) in [264, 232, 252, 160].enumerated() {
      context.fill(CGRect(x: 32, y: 93 - 18 * index, width: length, height: 3))
    }
    context.draw(overlay, in: rect)
    let bitmap = NSBitmapImageRep(cgImage: context.makeImage()!)
    let name = "tone-\(texture)-\(strength)-\(tone.rawValue)-\(surface).png"
    try bitmap.representation(using: .png, properties: [:])!.write(
      to: evidence.appendingPathComponent(name))
  }
}

@MainActor
func nativeMenuTests(resources: URL, scratch: URL) throws {
  let directory = scratch.appendingPathComponent("native-menu")
  let controller = try AppController(settingsDirectory: directory, resources: resources)
  var settings = Settings()
  settings.enabled = false
  settings.intensity = 17
  settings.language = "zh-Hans"
  try settings.save(to: controller.settingsURL)
  try controller.start(presentUI: false)
  defer { controller.shutdown() }
  let menu = NSMenu()
  func refresh() { controller.populateMenu(menu, foreground: nil) }
  func checkMenu(
    toggle: String, texture: String, textures: [String], intensity: String,
    snooze5: String, snooze15: String, resume: String, quit: String
  ) {
    refresh()
    let toggleItem = menu.item(withTitle: toggle)!
    require(
      toggleItem.action == #selector(AppController.toggle) && toggleItem.state == .off,
      "approved reduction: native toggle title, action and state")
    let textureMenu = menu.item(withTitle: texture)!.submenu!
    require(textureMenu.items.allSatisfy { $0.image != nil }, "every menu paper has a swatch")
    require(textureMenu.items.map(\.title) == textures, "approved reduction: native texture titles")
    require(
      textureMenu.items.map(\.state) == textures.indices.map({ $0 == 0 ? .on : .off }),
      "approved reduction: native texture selection")
    require(
      textureMenu.items.map(\.tag) == Array(textures.indices)
        && textureMenu.items.allSatisfy { $0.action == #selector(AppController.selectTexture(_:)) },
      "approved reduction: native texture actions")
    require(
      menu.item(withTitle: intensity)?.action == #selector(AppController.openIntensity(_:)),
      "approved reduction: native intensity row action")
    require(
      menu.item(withTitle: snooze5)?.action == #selector(AppController.snooze(_:))
        && menu.item(withTitle: snooze5)?.tag == 5
        && menu.item(withTitle: snooze15)?.action == #selector(AppController.snooze(_:))
        && menu.item(withTitle: snooze15)?.tag == 15
        && menu.item(withTitle: resume) == nil,
      "approved reduction: native snooze actions before snoozing")
    require(
      menu.item(withTitle: quit)?.action == #selector(AppController.quit),
      "approved reduction: native quit action")
    menu.performActionForItem(at: menu.indexOfItem(withTitle: snooze5))
    refresh()
    require(
      menu.item(withTitle: resume)?.action == #selector(AppController.resume),
      "approved reduction: native resume action appears while snoozed")
    menu.performActionForItem(at: menu.indexOfItem(withTitle: resume))
    refresh()
    require(menu.item(withTitle: resume) == nil, "approved reduction: native resume clears snooze")
  }
  checkMenu(
    toggle: "启用纸张纹理", texture: "纹理",
    textures: ["经典哑光", "织物纹理", "羊皮纸", "薄纱雾面", "云纤宣纸", "冷压棉纸", "竹帘纹纸", "桑皮纸"],
    intensity: "纸纹设置 - 17%…", snooze5: "暂停 5 分钟", snooze15: "暂停 15 分钟", resume: "立即恢复",
    quit: "退出柔纸")
  menu.item(withTitle: "语言")!.submenu!.performActionForItem(at: 2)
  checkMenu(
    toggle: "Enable paper texture", texture: "Texture",
    textures: [
      "Classic Matte", "Whisper Weave", "Sunbaked Parchment", "Vellum Mist", "Rice Paper",
      "Cotton Rag", "Bamboo Laid", "Mulberry",
    ],
    intensity: "Paper Settings - 17%…", snooze5: "Snooze 5 minutes", snooze15: "Snooze 15 minutes",
    resume: "Resume now", quit: "Quit MattePulp")
  let view = IntensitySliderView(intensity: 17, swatches: controller.textures.swatches())
  let slider = view.slider
  require(
    slider.minValue == 0 && slider.maxValue == 100 && slider.numberOfTickMarks == 0,
    "native slider spans 0...100 without drawing a tick per percent")
  let marks = view.scaleMarks
  require(
    marks.count == 11 && marks.allSatisfy { $0.maxY < slider.frame.minY && $0.height > $0.width }
      && zip(marks, marks.dropFirst()).allSatisfy { $0.maxX < $1.minX },
    "eleven separate vertical marks below the thumb")
  for percent in 0...100 {
    slider.doubleValue = Double(percent)
    _ = slider.sendAction(slider.action, to: slider.target)
    require(view.percentLabel.stringValue == "\(percent)%", "one-percent slider steps")
  }
  print("PASS: approved reduction native menus and slider")
}

@MainActor
func visibilityMenuTests(resources: URL, scratch: URL) throws {
  let directory = scratch.appendingPathComponent("visibility-menu")
  let app = try AppController(settingsDirectory: directory, resources: resources)
  var settings = Settings()
  settings.language = "en"
  settings.enabled = false
  settings.intensity = 0
  try settings.save(to: app.settingsURL)
  app.foregroundIdentityProvider = { nil }
  try app.start(presentUI: false)
  defer { app.shutdown() }
  let menu = NSMenu()
  func check(_ title: String) {
    app.populateMenu(menu, foreground: nil)
    let row = menu.item(withTitle: title)
    require(
      row != nil && row?.action == nil && row?.accessibilityLabel() == title,
      "expected native visibility row \(title), got \(menu.items.map(\.title))")
  }
  check("Manually disabled")
  app.snooze(for: 60)
  check("Manually disabled")
  menu.performActionForItem(at: 0)
  check("Snoozed")
  app.resume()
  check("Hidden at 0% intensity")
  app.previewIntensity(1)
  check("Paper visible")
  app.cancelIntensityPreview()
  check("Hidden at 0% intensity")
  for language in AppLanguage.allCases {
    let titles = Visibility.State.allCases.map(language.visibilityTitle)
    require(
      Set(titles).count == titles.count && !titles.contains(""),
      "each visibility reason has a distinct localized title")
  }

  let zone = TimeZone(secondsFromGMT: 0)!
  let noon = Date(timeIntervalSince1970: 12 * 3600)
  func state(_ visibility: Visibility = Visibility()) -> Visibility.State {
    visibility.evaluate(settings: settings, foreground: "fixture", now: noon, zone: zone).state
  }
  settings.schedule.timed = true
  settings.schedule.sunset = true
  settings.exclusions = ["fixture"]
  let snoozed = Visibility(snoozeUntil: noon.addingTimeInterval(10))
  require(state(snoozed) == .disabled, "manual off overrides all suppressors")
  settings.enabled = true
  require(state(snoozed) == .snoozed, "snooze overrides exclusion")
  require(state() == .excluded, "exclusion overrides inactive hours")
  settings.exclusions = []
  require(state() == .outsideSchedule, "inactive daily rule with missing sunset beats zero")
  settings.schedule.start = "11:00"
  settings.schedule.end = "13:00"
  require(state() == .zeroIntensity, "active rule cannot show zero opacity")
  settings.intensity = 1
  require(state() == .scheduled, "valid active rule wins despite missing sunset")
  settings.schedule.start = "invalid"
  require(state() == .visible, "unavailable rules fall back to manual visibility")
  settings = try JSONDecoder().decode(Settings.self, from: Data(#"{"intensity":0.1}"#.utf8))
  require(state() == .visible, "positive legacy opacity does not count as zero")
  print("PASS: visibility precedence, schedule fallback and localized reasons")
  print("PASS: manual, snooze, zero and live preview status in the native menu")
}

@MainActor
func readOnlyToggleTests(resources: URL, scratch: URL, fixturesOnly: Bool) throws {
  let fm = FileManager.default
  for scenario in ["corrupt", "denied"] {
    let directory = scratch.appendingPathComponent("toggle-\(scenario)")
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    let url = directory.appendingPathComponent("settings.json")
    var saved = Settings()
    saved.enabled = false
    saved.texture = "RicePaper"
    let original = scenario == "corrupt" ? Data("{".utf8) : try JSONEncoder().encode(saved)
    try original.write(to: url)
    if scenario == "denied" {
      try fm.setAttributes([.posixPermissions: 0], ofItemAtPath: url.path)
    }

    // Keep the real preview queue and cache. Fail only the coarse finish.
    let coarse = PaperFinish(entry: .object(["preset": .string("coarse")]))
    func launch() throws -> AppController {
      let app = try AppController(settingsDirectory: directory, resources: resources) { key, data in
        if key == TileKey(texture: key.texture, tone: key.tone, finish: coarse) {
          throw NSError(domain: "Fixture", code: 3)
        }
        return try key.render(data)
      }
      app.foregroundIdentityProvider = { "com.example.fixture" }
      if fixturesOnly { app.screensProvider = { [] } }
      try app.start()
      return app
    }
    let app = try launch()
    let menu = app.statusItem!.menu!
    let text = MenuText.resolved(saved: nil)
    func check(enabled: Bool, renderFailed: Bool = false) {
      require(
        menu.items[0].state == (enabled ? .on : .off),
        "the current menu reflects the manual switch immediately")
      app.populateMenu(menu, foreground: nil)
      let title = text.language.visibilityTitle(enabled ? .visible : .disabled)
      require(
        app.settings.enabled == enabled && menu.items[0].title == text.sessionToggle
          && menu.items[0].state == (enabled ? .on : .off)
          && menu.item(withTitle: title)?.accessibilityLabel() == title
          && app.statusItem?.button?.appearsDisabled == !enabled
          && (fixturesOnly || !app.overlays.isEmpty)
          && app.overlays.allSatisfy { $0.isVisible == enabled },
        "\(scenario): manual switch, status, menu and overlays must agree on enabled=\(enabled)")
      require(
        app.lastError == .loadFailed && menu.item(withTitle: text.loadFailed) != nil
          && menu.item(withTitle: text.showSettingsFolder)?.isEnabled == true
          && menu.item(withTitle: text.showSettingsFolder)?.action
            == #selector(AppController.showSettingsFolder),
        "session changes retain the recovery notice and settings folder action")
      require(
        (menu.item(withTitle: text.language.finishRenderFailed) != nil) == renderFailed,
        "the menu reports rendering failures separately until rendering recovers")
    }
    check(enabled: true)
    menu.performActionForItem(at: 0)
    check(enabled: false)
    func previewCoarse(_ controller: AppController) -> FinishEditor {
      controller.presentIntensityPanel = { panel, _ in
        panel.setFrameOrigin(NSPoint(x: -10000, y: -10000))
        panel.orderBack(nil)
      }
      let menu = controller.statusItem!.menu!
      let title = text.intensityTitle(controller.settings.intensity)
      let index = menu.indexOfItem(withTitle: title)
      require(index >= 0, "paper settings available while switched off")
      menu.performActionForItem(at: index)
      let editor = controller.intensityPanel!.editor.finishEditor
      editor.presets.selectItem(at: PaperFinish.Preset.allCases.firstIndex(of: .coarse)!)
      _ = editor.presets.sendAction(editor.presets.action, to: editor.presets.target)
      return editor
    }
    let editor = previewCoarse(app)
    let deadline = Date().addingTimeInterval(3)
    while editor.status.stringValue == text.language.finishPreview && Date() < deadline {
      RunLoop.main.run(until: Date().addingTimeInterval(0.01))
    }
    require(
      editor.status.stringValue == text.language.finishRenderFailed,
      "the preview callback reports a render error, not a failed save")
    check(enabled: false, renderFailed: true)
    editor.cancel.performClick(nil)
    require(
      editor.status.stringValue == text.language.finishCancelled, "cancel clears the failed preview"
    )
    check(enabled: false)
    app.intensityPanel?.close()
    app.previewIntensity(42)
    app.commitIntensity()
    require(app.settings.intensity == Settings().intensity, "other edits still roll back")
    let workspace = NSWorkspace.shared.notificationCenter
    for name in [
      NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification,
      NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification,
    ] {
      workspace.post(name: name, object: nil)
      check(enabled: false)
    }
    NotificationCenter.default.post(
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
    check(enabled: false)
    if !fixturesOnly && scenario == "corrupt" {
      app.presentScheduleWindow = { window in
        window.setFrameOrigin(NSPoint(x: -10000, y: -10000))
        window.orderBack(nil)
      }
      app.showSchedule()
      app.snooze(for: 0.05)
      // Let both the snooze and the two-second schedule refresh fire.
      RunLoop.main.run(until: Date().addingTimeInterval(2.2))
      require(app.visibility.snoozeUntil == nil, "snooze expired")
      check(enabled: false)
    }
    menu.performActionForItem(at: 0)
    check(enabled: true)
    menu.performActionForItem(at: 0)
    check(enabled: false)
    app.shutdown()

    let restarted = try launch()
    require(
      restarted.lastError == .loadFailed && restarted.settings.enabled
        && (fixturesOnly || !restarted.overlays.isEmpty)
        && restarted.overlays.allSatisfy { $0.isVisible },
      "temporary off expires on relaunch")
    restarted.shutdown()
    if scenario == "denied" {
      try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
    require((try? Data(contentsOf: url)) == original, "original bytes survive both launches")
    if scenario == "corrupt" { try saved.save(to: url) }
    let recovered = try launch()
    defer { recovered.shutdown() }
    require(recovered.lastError == nil && recovered.settings == saved, "repair reloads on launch")
    recovered.toggle()
    saved.enabled = true
    require((try? Settings.load(from: url)) == saved, "repair restores normal persistence")
    let writable = previewCoarse(recovered)
    writable.save.performClick(nil)
    let reopened = recovered.statusItem!.menu!
    recovered.populateMenu(reopened, foreground: nil)
    require(
      writable.status.stringValue == text.language.finishRenderFailed
        && reopened.item(withTitle: text.language.finishRenderFailed) != nil
        && reopened.item(withTitle: text.showSettingsFolder) == nil
        && recovered.lastError == nil && recovered.settings == saved
        && (try? Settings.load(from: url)) == saved,
      "rendering during save cannot be mistaken for a settings error")
    print("PASS: \(scenario) settings, temporary off, failed render, recovery menu and restart")
  }
}

@MainActor
func recoveryTests(resources: URL, scratch: URL) throws {
  let fm = FileManager.default
  for scenario in ["mixed", "corrupt", "read", "write"] {
    let directory = scratch.appendingPathComponent("recovery-\(scenario)")
    let app = try AppController(settingsDirectory: directory, resources: resources)
    defer { app.shutdown() }
    app.foregroundIdentityProvider = { nil }
    let url = app.settingsURL
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    let mixed = """
      {"enabled":false,"language":"en","texture":"RicePaper","intensity":15,
       "exclusions":["fixture",5,null,{},["bad"]],"schedule":{"timed":true}}
      """
    let source = Data((scenario == "corrupt" ? "{" : mixed).utf8)
    if scenario == "read" {
      try fm.createDirectory(at: url, withIntermediateDirectories: false)
    } else if scenario == "write" {
      try Settings().save(to: url)
    } else {
      try source.write(to: url)
    }
    try app.start(presentUI: false)
    let menu = NSMenu()
    app.populateMenu(menu, foreground: nil)
    let before = app.settings
    if scenario == "write" {
      try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
    } else if scenario == "read" {
      try fm.removeItem(at: url)
      try source.write(to: url)
    }
    let text = MenuText.resolved(saved: before.language)
    menu.item(withTitle: text.toneMenu)!.submenu!.performActionForItem(at: 1)
    require(!app.firstLaunch, "existing settings never trigger language entry")
    if scenario == "mixed" {
      require(
        !before.enabled && before.opacity == 15 && before.texture == "RicePaper"
          && before.language == "en" && before.exclusions == ["fixture"] && before.schedule.timed,
        "valid fields and entries survive a mixed exclusion list")
      require(
        menu.item(withTitle: text.notice(.partialSettings)) != nil
          && app.settings.tone == .lightWarm,
        "partial recovery warns before the first edit")
      app.toggle()
      let files = try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
      let originals = files.filter { $0.lastPathComponent.hasPrefix("settings-original-") }
      require(
        originals.count == 1 && (try? Data(contentsOf: originals[0])) == source,
        "first save preserves a byte-exact original once")
      require((try? Settings.load(from: url)) == app.settings, "recovered settings reopen")
    } else {
      app.previewIntensity(12)
      app.commitIntensity()
      app.populateMenu(menu, foreground: nil)
      let notice: MenuNotice = scenario == "write" ? .saveFailed : .loadFailed
      require(
        app.settings == before && app.previewIntensity == nil && app.lastError == notice
          && menu.item(withTitle: text.notice(notice)) != nil
          && menu.item(withTitle: text.showSettingsFolder)?.action
            == #selector(AppController.showSettingsFolder),
        "storage failure rolls back both editing paths and offers recovery")
      if scenario == "write" {
        menu.performActionForItem(at: 0)
        app.populateMenu(menu, foreground: nil)
        require(
          app.settings == before && menu.items[0].state == .on && app.lastError == .saveFailed,
          "a failed save after successful load rolls back the switch")
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        require((try? Settings.load(from: url)) == before, "failed atomic write keeps original")
        app.toggle()
        require(app.lastError == nil && !app.settings.enabled, "retry after restoring write access")
        try source.write(to: url)
        app.toggle()
        require(app.lastError == .saveFailed, "external edits require a reload")
      }
      require((try? Data(contentsOf: url)) == source, "never overwrite a recovered original")
    }
  }
  for (value, percent) in [(15.0, 50), (20.0, 67), (30.0, 100), (20.2, 67)] {
    let directory = scratch.appendingPathComponent("opacity-\(value)")
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    let app = try AppController(settingsDirectory: directory, resources: resources)
    defer { app.shutdown() }
    app.foregroundIdentityProvider = { nil }
    try Data("{\"intensity\":\(value),\"language\":\"en\"}".utf8).write(to: app.settingsURL)
    try app.start(presentUI: false)
    let menu = NSMenu()
    app.populateMenu(menu, foreground: nil)
    require(app.settings.intensity == percent && app.lastError == nil, "legacy file loads cleanly")
    menu.item(withTitle: "Tone")!.submenu!.performActionForItem(at: 2)
    let saved = try Settings.load(from: app.settingsURL)
    require(saved.opacity == value && saved.tone == .warmPaper, "tone preserves legacy precision")
  }
  print("PASS: partial recovery, original backup, read/write failures and tone-only opacity")
}

@MainActor
func toneMenuTests(resources: URL, scratch: URL) throws {
  let directory = scratch.appendingPathComponent("tone-menu")
  let controller = try AppController(settingsDirectory: directory, resources: resources)
  controller.foregroundIdentityProvider = { nil }
  var settings = Settings()
  settings.enabled = false
  settings.texture = "WhisperWeave"
  settings.intensity = 17
  settings.language = "zh-Hans"
  try settings.save(to: controller.settingsURL)
  try controller.start(presentUI: false)
  defer { controller.shutdown() }

  let menu = NSMenu()
  func choices(_ controller: AppController, _ title: String) -> NSMenu {
    controller.populateMenu(menu, foreground: nil)
    return menu.item(withTitle: title)!.submenu!
  }
  let original = controller.paperImage!
  let initial = choices(controller, "色调")
  require(initial.items.map(\.title) == ["原色", "浅暖", "暖纸"], "Chinese native tone choices")
  require(initial.items.map(\.state) == [.on, .off, .off], "original starts checked")
  initial.performActionForItem(at: 1)
  settings.tone = .lightWarm
  let light = controller.paperImage!
  require(controller.settings == settings && light !== original, "native action applies light warm")
  require(choices(controller, "色调").items.map(\.state) == [.off, .on, .off], "light warm checked")

  let fm = FileManager.default
  let backup = directory.appendingPathComponent("backup.json")
  try fm.moveItem(at: controller.settingsURL, to: backup)
  try fm.createDirectory(at: controller.settingsURL, withIntermediateDirectories: false)
  choices(controller, "色调").performActionForItem(at: 2)
  require(
    controller.lastError == .saveFailed && controller.settings == settings
      && controller.paperImage === light,
    "failed tone save preserves the applied tone and slider images")
  require(
    choices(controller, "色调").items.map(\.state) == [.off, .on, .off], "failed save keeps check")
  let diskBeforeRetry = try Settings.load(from: backup)
  require(diskBeforeRetry == settings, "failed tone save preserves disk settings")
  try fm.removeItem(at: controller.settingsURL)
  try fm.moveItem(at: backup, to: controller.settingsURL)
  choices(controller, "色调").performActionForItem(at: 2)
  settings.tone = .warmPaper
  require(controller.lastError == nil && controller.settings == settings, "tone save retries")
  let warm = controller.paperImage!.dataProvider!.data! as Data
  controller.shutdown()

  let restarted = try AppController(settingsDirectory: directory, resources: resources)
  restarted.foregroundIdentityProvider = { nil }
  try restarted.start(presentUI: false)
  defer { restarted.shutdown() }
  require(restarted.settings == settings, "startup restores the selected tone and other settings")
  require(restarted.paperImage!.dataProvider!.data! as Data == warm, "warm pixels reopen")
  require(
    choices(restarted, "色调").items.map(\.state) == [.off, .off, .on], "restarted tone is checked")
  menu.item(withTitle: "语言")!.submenu!.performActionForItem(at: 2)
  let english = choices(restarted, "Tone")
  require(english.items.map(\.title) == ["Original", "Light Warm", "Warm Paper"], "English tones")
  require(english.items.map(\.state) == [.off, .off, .on], "restarted tone is checked")
  english.performActionForItem(at: 0)
  require(
    restarted.paperImage!.dataProvider!.data! as Data == original.dataProvider!.data!
      as Data,
    "selecting original restores the same pixels")
  print("PASS: offscreen native tone menus, save failure rollback, retry and restart")
}

@MainActor
func scheduleTests(fixture: URL, scratch: URL) throws {
  let zone = TimeZone(identifier: "America/New_York")!
  let minutes = try String(contentsOf: fixture, encoding: .utf8)
  for row in minutes.split(whereSeparator: \.isNewline) {
    let columns = row.split(separator: ",")
    let utcMinute = Int64(columns[0])!
    let wall = Int(columns[1])!
    var settings = ScheduleSettings()
    settings.timed = true
    settings.start = String(format: "%02d:%02d", wall / 60, wall % 60)
    settings.end = "04:00"
    let now = Date(timeIntervalSince1970: Double(utcMinute) * 60)
    let active = settings.evaluate(now: now, zone: zone, manual: true, suppressed: false)
    let before = settings.evaluate(
      now: now.addingTimeInterval(-60), zone: zone, manual: true, suppressed: false)
    require(active.visible == 1 && before.visible == 0, "shared DST fixture wall-time boundary")
  }
  let directory = scratch.appendingPathComponent("schedule")
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  let url = directory.appendingPathComponent("settings.json")
  try Data(
    #"{"enabled":false,"intensity":30,"schedule":{"timed":true,"start":42,"sunset":true,"latitude":"nope","longitude":"0"}}"#
      .utf8
  )
  .write(to: url)
  var settings = try Settings.load(from: url)
  require(!settings.enabled && settings.intensity == 100, "legacy fields survive malformed rules")
  require(
    !settings.schedule.validTime && !settings.schedule.validLocation, "malformed rules unavailable")
  settings.schedule.start = "21:00"
  try settings.save(to: url)
  let reopened = try Settings.load(from: url)
  require(reopened == settings, "rules round trip next to legacy fields")
  let blocked = directory.appendingPathComponent("blocked")
  try Data().write(to: blocked)
  let retryURL = blocked.appendingPathComponent("settings.json")
  do {
    try settings.save(to: retryURL)
    require(false, "failed save is reported")
  } catch {}
  try FileManager.default.removeItem(at: blocked)
  try settings.save(to: retryURL)
  let retried = try Settings.load(from: retryURL)
  require(retried == settings, "failed save can be retried")
  print("PASS: shared rule bridge, native DST fixture, compatible settings and retry")
}

@MainActor
final class TestDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let resources: URL
  let scratch: URL
  let skipForegroundTests: Bool
  var controller: AppController!
  var fixture: NSWindow?
  var fullscreenEntered = false
  var foregroundFixture: Process?
  var dragSamples: [(shown: Int?, persisted: Int, disk: Int?)] = []
  var usedProgrammaticCellDrag = false
  var dragScript: [(value: Double, up: Bool)] = []
  var dragTick = 0
  var dragSampler: Timer?

  init(resources: URL, scratch: URL, skipForegroundTests: Bool) {
    self.resources = resources
    self.scratch = scratch
    self.skipForegroundTests = skipForegroundTests
  }

  func configureController(_ candidate: AppController) {
    // Keep the real first-launch language entry offscreen for the lifecycle suite so it
    // never steals focus or writes; its behavior is covered by exerciseLanguagePicker.
    candidate.presentLanguageWindow = { window in
      window.setFrameOrigin(NSPoint(x: -10000, y: -10000))
      window.orderBack(nil)
    }
    if skipForegroundTests {
      // Keep the real panel offscreen so paused foreground-switcher tests never steal focus.
      candidate.presentIntensityPanel = { panel, _ in
        panel.setFrameOrigin(NSPoint(x: -10000, y: -10000))
        panel.orderBack(nil)
      }
      candidate.presentScheduleWindow = { window in
        window.setFrameOrigin(NSPoint(x: -10000, y: -10000))
        window.orderBack(nil)
      }
      candidate.foregroundIdentityProvider = { "com.suepaper.synthetic.included" }
    }
  }

  /// Behavioral coverage of the one-time first-launch language entry in its own settings
  /// directories: fresh install, live re-localization, keyboard cancel, cancel writing
  /// nothing, re-presentation after cancel, Return confirming a choice, menu still
  /// switching afterwards, upgrade keeping the saved language, legacy files without a
  /// language field following the system, the follow-system choice, and storage failure
  /// with retry. Every window is hosted offscreen; nothing forces the foreground.
  func exerciseLanguagePicker() throws {
    let systemLanguage = AppLanguage.resolved(saved: nil)
    let suffix = " · " + systemLanguage.menuTitle
    let systemFollowTitle = systemLanguage.followTitle + suffix
    let systemEntryTitle = systemLanguage.pickerTitle
    func synthesize(_ candidate: AppController) {
      candidate.presentLanguageWindow = { _ in }
      candidate.screensProvider = { [] }
      candidate.foregroundIdentityProvider = { "com.suepaper.synthetic.included" }
    }
    func controls(of window: NSWindow) -> (
      follow: NSButton, chinese: NSButton, english: NSButton, ok: NSButton, cancel: NSButton,
      fields: [NSTextField]
    ) {
      let views = viewTree(window.contentView!)
      let buttons = views.compactMap { $0 as? NSButton }
      let fields = views.compactMap { $0 as? NSTextField }
      // The confirm button keeps "\r" only while its window is key; AppKit hands the
      // Return key to the window's defaultButtonCell once the window is not key, so
      // either identity identifies the same native control.
      let ok =
        buttons.first { $0.keyEquivalent == "\r" }
        ?? buttons.first { $0.cell === window.defaultButtonCell }
      let follow = buttons.first { button in
        AppLanguage.allCases.contains { $0.followTitle + suffix == button.title }
      }
      let chinese = buttons.first { $0.title == "简体中文" }
      let english = buttons.first { $0.title == "English" }
      let cancel = buttons.first { $0.keyEquivalent == "\u{1b}" }
      require(
        follow != nil && chinese != nil && english != nil && ok != nil && cancel != nil,
        "entry exposes its native radio, confirm and cancel controls")
      return (follow!, chinese!, english!, ok!, cancel!, fields)
    }
    func keyboardEvent(_ keyCode: UInt16, _ characters: String, to window: NSWindow) -> NSEvent {
      NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil,
        characters: characters, charactersIgnoringModifiers: characters,
        isARepeat: false, keyCode: keyCode)!
    }

    let settingsDirectory = scratch.appendingPathComponent("language-picker")
    try FileManager.default.createDirectory(
      at: settingsDirectory, withIntermediateDirectories: true)
    var controller = try AppController(settingsDirectory: settingsDirectory, resources: resources)
    synthesize(controller)
    try controller.start()
    require(controller.firstLaunch, "fresh install counts as first launch")
    require(
      !FileManager.default.fileExists(atPath: controller.settingsURL.path),
      "presenting the entry writes no settings")
    var window = controller.languagePicker!.window!
    require(!window.isVisible, "synthetic entry stays offscreen")
    var controlsIn = controls(of: window)
    require(
      window.title == systemEntryTitle && controlsIn.follow.title == systemFollowTitle,
      "the entry follows the system language before any choice")
    require(
      controlsIn.follow.state == .on && controlsIn.chinese.state == .off
        && controlsIn.english.state == .off,
      "follow system is preselected")
    let radios = viewTree(window.contentView!).compactMap { $0 as? NSButton }
    for language in AppLanguage.allCases {
      let radio = radios.first { $0.title == language.menuTitle }
      radio?.performClick(nil)
      require(
        radio?.state == .on && controller.languagePicker?.selection == language,
        "selecting " + language.menuTitle)
      require(
        window.title == language.pickerTitle
          && controlsIn.follow.title == language.followTitle + suffix,
        "preview follows the selected language")
      require(controller.settings.language == nil, "preview keeps settings unchanged")
    }
    controlsIn.chinese.performClick(nil)
    require(
      window.title == "选择语言" && controlsIn.follow.title == "跟随系统" + suffix,
      "choosing Simplified Chinese re-localizes the entry immediately")
    controlsIn.english.performClick(nil)
    require(
      window.title == "Choose Language" && controlsIn.follow.title == "Follow system" + suffix,
      "choosing English re-localizes the entry immediately")
    controlsIn.follow.performClick(nil)
    require(window.title == systemEntryTitle, "follow system returns to the system language")
    // Escape routes to the cancel button and writes nothing.
    require(
      window.contentView!.performKeyEquivalent(with: keyboardEvent(53, "\u{1b}", to: window)),
      "Escape is bound to cancel")
    require(controller.languagePicker == nil, "Escape closes the entry")
    require(
      !FileManager.default.fileExists(atPath: controller.settingsURL.path),
      "Escape cancels without writing settings")
    controller.showFirstLaunchLanguage()
    window = controller.languagePicker!.window!
    controlsIn = controls(of: window)
    controlsIn.cancel.performClick(nil)
    require(controller.languagePicker == nil, "cancel closes the entry")
    require(
      !FileManager.default.fileExists(atPath: controller.settingsURL.path),
      "cancel writes nothing")
    require(controller.settings.language == nil, "cancel keeps following the system")

    // A cancelled first launch stays a first launch on the next launch.
    controller.shutdown()
    controller = try AppController(settingsDirectory: settingsDirectory, resources: resources)
    synthesize(controller)
    try controller.start()
    require(controller.firstLaunch, "a cancelled first launch stays a first launch")
    window = controller.languagePicker!.window!
    require(!window.isVisible, "the returning synthetic entry stays offscreen")
    controlsIn = controls(of: window)
    // Return confirms through the native default button; the click drives the same action.
    controlsIn.english.performClick(nil)
    require(
      window.defaultButtonCell === controlsIn.ok.cell,
      "OK is the default button, so Return confirms")
    controlsIn.ok.performClick(nil)
    require(controller.languagePicker == nil, "confirming closes the entry")
    require(controller.settings.language == "en", "the first-launch choice applies immediately")
    let saved = try Settings.load(from: controller.settingsURL)
    require(saved.language == "en", "the first-launch choice persists to disk")
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    require(menu.item(at: 0)?.title == "Enable paper texture", "menu localizes to the choice")
    require(
      controller.statusItem?.button?.accessibilityLabel() == "MattePulp",
      "menu bar accessibility localizes to the choice")
    let toneMenu = menu.items.compactMap(\.submenu).first {
      $0.items.contains { $0.action == #selector(AppController.selectTone(_:)) }
    }!
    let warmPaperIndex = toneMenu.items.firstIndex {
      ($0.representedObject as? String) == PaperTone.warmPaper.rawValue
    }!
    toneMenu.performActionForItem(at: warmPaperIndex)
    controller.menuNeedsUpdate(menu)

    // Each submenu has its own action, independent of its position.
    let languageMenu = menu.items.compactMap(\.submenu).first {
      $0.items.contains { $0.action == #selector(AppController.selectLanguage(_:)) }
    }!
    let chineseIndex = languageMenu.items.firstIndex {
      ($0.representedObject as? String) == AppLanguage.zhHans.rawValue
    }!
    languageMenu.performActionForItem(at: chineseIndex)
    controller.menuNeedsUpdate(menu)
    require(
      controller.settings.language == "zh-Hans" && menu.item(at: 0)?.title == "启用纸张纹理",
      "the menu still switches language after the first-launch choice")
    let combinedSettings = try Settings.load(from: controller.settingsURL)
    require(
      combinedSettings.tone == .warmPaper && combinedSettings.language == "zh-Hans",
      "switching language preserves the chosen tone")

    // Upgrade: an existing settings file never shows the entry and keeps the language.
    controller.shutdown()
    controller = try AppController(settingsDirectory: settingsDirectory, resources: resources)
    synthesize(controller)
    try controller.start()
    require(!controller.firstLaunch, "an existing settings file ends the first-launch boundary")
    require(controller.languagePicker == nil, "no entry for an existing user")
    require(controller.settings.language == "zh-Hans", "upgrade keeps the saved language")
    let upgradeMenu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(upgradeMenu)
    require(
      upgradeMenu.item(at: 0)?.title == "启用纸张纹理",
      "menu stays on the saved language after upgrade")
    controller.shutdown()

    // Legacy settings without a language field keep following the system, without entry.
    let legacyDirectory = scratch.appendingPathComponent("language-picker-legacy")
    try FileManager.default.createDirectory(
      at: legacyDirectory, withIntermediateDirectories: true)
    let legacySettingsURL = legacyDirectory.appendingPathComponent("settings.json")
    let legacyData = Data(
      #"{"enabled":false,"intensity":15,"texture":"Parchment","exclusions":["com.example.legacy"]}"#
        .utf8
    )
    try legacyData.write(to: legacySettingsURL)
    let legacy = try AppController(settingsDirectory: legacyDirectory, resources: resources)
    legacy.presentLanguageWindow = { _ in
      require(false, "legacy settings without a language field never present the entry")
    }
    legacy.screensProvider = { [] }
    legacy.foregroundIdentityProvider = { "com.suepaper.synthetic.included" }
    try legacy.start()
    require(
      !legacy.firstLaunch && legacy.languagePicker == nil, "old settings never show the entry")
    require(
      !legacy.settings.enabled && legacy.settings.intensity == 50
        && legacy.settings.texture == "Parchment"
        && legacy.settings.exclusions == ["com.example.legacy"],
      "legacy settings load unchanged")
    require(legacy.settings.language == nil, "old settings keep following the system")
    require(legacy.settings.tone == .original, "old settings use the original tone")
    require(
      !legacy.settings.schedule.timed && !legacy.settings.schedule.sunset,
      "old settings leave both schedule rules disabled")
    let legacyMenu = legacy.statusItem!.menu!
    legacy.menuNeedsUpdate(legacyMenu)
    require(
      legacyMenu.item(at: 0)?.title == MenuText.resolved(saved: nil).toggle,
      "legacy menu follows the system language")
    legacy.shutdown()
    let legacyAfterLaunch = try Data(contentsOf: legacySettingsURL)
    require(legacyAfterLaunch == legacyData, "legacy startup does not rewrite settings")

    // Following the system confirms without a language key but ends the entry.
    let systemDirectory = scratch.appendingPathComponent("language-picker-system")
    try FileManager.default.createDirectory(
      at: systemDirectory, withIntermediateDirectories: true)
    var follower = try AppController(settingsDirectory: systemDirectory, resources: resources)
    synthesize(follower)
    try follower.start()
    require(
      follower.firstLaunch && follower.languagePicker != nil,
      "fresh follow-system install presents the entry")
    controls(of: follower.languagePicker!.window!).ok.performClick(nil)
    require(follower.languagePicker == nil, "confirming follow system closes the entry")
    require(
      FileManager.default.fileExists(atPath: follower.settingsURL.path),
      "follow system persists the first-launch boundary")
    let persistedText = try String(contentsOf: follower.settingsURL, encoding: .utf8)
    require(!persistedText.contains("\"language\""), "follow system writes no language key")
    require(follower.settings.language == nil, "follow system keeps following the system")
    follower.shutdown()
    follower = try AppController(settingsDirectory: systemDirectory, resources: resources)
    synthesize(follower)
    try follower.start()
    require(
      !follower.firstLaunch && follower.languagePicker == nil,
      "the entry never returns after following the system")
    require(follower.settings.language == nil, "follow system survives restart")
    follower.shutdown()

    // A failed save keeps the entry open with an inline retry; cancel still writes nothing.
    let failingDirectory = scratch.appendingPathComponent("language-picker-failure")
    try FileManager.default.createDirectory(
      at: failingDirectory, withIntermediateDirectories: true)
    let failing = try AppController(settingsDirectory: failingDirectory, resources: resources)
    synthesize(failing)
    try failing.start()
    require(failing.languagePicker != nil, "failure install presents the entry")
    // Replacing settings.json with a directory guarantees atomic save fails predictably.
    try FileManager.default.createDirectory(
      at: failing.settingsURL, withIntermediateDirectories: false)
    var failingControls = controls(of: failing.languagePicker!.window!)
    failingControls.chinese.performClick(nil)
    failingControls.ok.performClick(nil)
    require(failing.languagePicker != nil, "a failed save keeps the entry open")
    require(failing.settings.language == nil, "a failed save applies no language")
    require(
      failingControls.fields.contains {
        $0.stringValue.contains("保存失败") || $0.stringValue.contains("Could not save")
      },
      "a failed save shows the native retry message")
    failingControls.cancel.performClick(nil)
    require(failing.languagePicker == nil, "cancel closes after a failed save")
    require(failing.settings.language == nil, "cancel after a failed save writes nothing")
    try FileManager.default.removeItem(at: failing.settingsURL)
    failing.showFirstLaunchLanguage()
    require(failing.languagePicker != nil, "the entry returns after cancel")
    failingControls = controls(of: failing.languagePicker!.window!)
    failingControls.chinese.performClick(nil)
    failingControls.ok.performClick(nil)
    require(
      failing.languagePicker == nil && failing.settings.language == "zh-Hans",
      "retry after storage recovery persists")
    let retried = try Settings.load(from: failing.settingsURL)
    require(
      retried.language == "zh-Hans" && failing.lastError == nil,
      "retry persists to disk and clears the error")
    failing.shutdown()
    print(
      "PASS: first-launch language entry (fresh install, live re-localization, Escape cancel, cancel writes nothing, re-presentation, Return confirm, menu switching, upgrade, legacy follow-system, follow-system choice, storage failure retry)"
    )
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    do {
      try exerciseLanguagePicker()
      controller = try AppController(
        settingsDirectory: scratch.appendingPathComponent("lifecycle"), resources: resources)
      configureController(controller)
      if skipForegroundTests {
        try controller.start()
        exerciseMenu()
        return
      }
      let window = NSWindow(
        contentRect: NSRect(x: 100, y: 100, width: 640, height: 420),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      window.title = "MattePulp synthetic test fixture"
      window.isReleasedWhenClosed = false
      window.backgroundColor = .white
      window.collectionBehavior = [.fullScreenPrimary]
      window.delegate = self
      let label = NSTextField(labelWithString: "Synthetic paper fixture - no desktop capture")
      label.frame = NSRect(x: 30, y: 160, width: 580, height: 60)
      window.contentView?.addSubview(label)
      window.makeKeyAndOrderFront(nil)
      fixture = window
      NSApp.activate(ignoringOtherApps: true)
      awaitForeground(ProcessInfo.processInfo.processIdentifier, phase: "activate test window") {
        self.fixture?.makeKeyAndOrderFront(nil)
        require(NSApp.keyWindow === self.fixture, "synthetic fixture establishes keyboard focus")
        do {
          try self.controller.start()
          self.exerciseMenu()
        } catch { require(false, "overlay startup: \(error)") }
      }
    } catch { require(false, "native fixture startup: \(error)") }
  }

  func currentOverlayIntensity() -> Int? {
    guard let view = controller.overlays.first?.contentView as? TextureView,
      view.image === controller.paperImage
    else { return nil }
    return Int((view.strength * 100).rounded())
  }

  func exerciseMenu() {
    require(!controller.overlays.isEmpty, "real displays have overlays")
    if !skipForegroundTests {
      require(NSApp.keyWindow === fixture, "overlay startup preserves fixture keyboard focus")
    }
    let old = controller.overlays
    for (overlay, screen) in zip(old, NSScreen.screens) {
      require(overlay.frame == screen.frame, "overlay uses full display point coordinates")
      require(
        overlay.ignoresMouseEvents && !overlay.canBecomeKey && !overlay.canBecomeMain,
        "overlay cannot receive pointer or keyboard focus")
      require(overlay.isVisible && overlay.isOnActiveSpace, "overlay visible on active Space")
      print("DISPLAY: frame=\(screen.frame) backingScale=\(screen.backingScaleFactor)")
    }
    NotificationCenter.default.post(
      name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
    require(
      controller.overlays.count == NSScreen.screens.count,
      "display notification rebuilds current topology")
    require(old.allSatisfy { !$0.isVisible }, "rebuild closes previous overlays")
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    menu.performActionForItem(at: 0)
    require(
      !controller.settings.enabled && controller.overlays.allSatisfy { !$0.isVisible },
      "menu disables overlays")
    menu.performActionForItem(at: 0)
    let textureMenu = menu.item(at: 1)!.submenu!
    textureMenu.performActionForItem(at: 2)
    require(controller.settings.texture == "Parchment", "native menu applies texture")
    controller.menuNeedsUpdate(menu)
    let initialIntensityTitle = MenuText.resolved(saved: controller.settings.language)
      .intensityTitle(67)
    require(
      menu.item(at: 2)!.title == initialIntensityTitle,
      "menu row shows the current intensity percent")
    menu.performActionForItem(at: 2)
    exerciseIntensitySlider()
  }

  func dispatchKey(_ keyCode: UInt16, characters: String, to panel: IntensityPanel) {
    let event = NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: panel.windowNumber, context: nil,
      characters: characters, charactersIgnoringModifiers: characters,
      isARepeat: false, keyCode: keyCode)!
    if skipForegroundTests && !panel.isKeyWindow {
      // AppKit ignores keyDown on non-key sliders. Exercise the same key bindings
      // without forcing the offscreen panel to take keyboard focus.
      panel.firstResponder?.interpretKeyEvents([event])
    } else if skipForegroundTests {
      panel.sendEvent(event)
    } else {
      NSApp.postEvent(event, atStart: false)
    }
  }

  /// Keyboard, accessibility, drag-preview/release, endpoint, cancellation, and storage-failure
  /// exercise of the native slider in its panel. Events are synthesized process-locally with
  /// no global input injection and drive genuine NSSlider responder and tracking machinery.
  func exerciseIntensitySlider() {
    let panel = controller.intensityPanel
    require(panel != nil && panel!.isVisible, "intensity row opens the native panel")
    require(
      panel!.styleMask.contains(.nonactivatingPanel) && panel!.canBecomeKey
        && !panel!.canBecomeMain,
      "intensity panel is focusable without activating the app")
    let view = panel!.editor
    let slider = view.slider
    require(slider.window === panel, "slider lives in the native panel window")
    require(view.paperButtons[2].state == .on, "panel reflects menu texture")
    let rice = view.paperButtons[4]
    let point = rice.convert(NSPoint(x: rice.bounds.midX, y: 25), to: nil)
    require(panel!.contentView?.hitTest(point) === rice, "paper sample is clickable")
    require(panel!.makeFirstResponder(rice) && panel!.firstResponder === rice, "paper takes focus")
    func click(_ type: NSEvent.EventType) -> NSEvent {
      NSEvent.mouseEvent(
        with: type, location: point, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: panel!.windowNumber, context: nil, eventNumber: 1, clickCount: 1,
        pressure: type == .leftMouseUp ? 0 : 1)!
    }
    let down = click(.leftMouseDown)
    require(
      rice.cell!.hitTest(for: down, in: rice.bounds, of: rice).contains(.trackableArea),
      "the sample above the native radio title tracks clicks")
    if rice.gestureRecognizers.isEmpty {
      print("LIMIT: paper click via performClick on cell-tracking systems")
      rice.performClick(nil)
    } else {
      panel!.sendEvent(down)
      panel!.sendEvent(click(.leftMouseUp))
    }
    require(panel!.makeFirstResponder(slider), "return focus to intensity")
    require(
      controller.settings.texture == "RicePaper" && currentOverlayIntensity() == 67
        && view.paperButtons[4].state == .on && view.paperButtons[2].state == .off
        && (try? Settings.load(from: controller.settingsURL))?.texture == "RicePaper",
      "panel updates the texture without closing")
    view.tonePicker.selectedSegment = 2
    _ = view.tonePicker.sendAction(view.tonePicker.action, to: view.tonePicker.target)
    require(controller.settings.tone == .warmPaper && panel!.isVisible, "panel applies tone")
    view.tonePicker.selectedSegment = 0
    _ = view.tonePicker.sendAction(view.tonePicker.action, to: view.tonePicker.target)
    let parchment = view.paperButtons[2]
    require(panel!.makeFirstResponder(parchment), "focus another paper")
    for type in [NSEvent.EventType.keyDown, .keyUp] {
      panel!.sendEvent(
        NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel!.windowNumber,
          context: nil, characters: " ", charactersIgnoringModifiers: " ", isARepeat: false,
          keyCode: 49)!)
    }
    require(panel!.makeFirstResponder(slider), "return from paper selection")
    print("PASS: paper sample hit testing, focus, selection, tone and Space key")
    require(
      controller.settings.tone == .original && controller.settings.texture == "Parchment",
      "panel restores original combination")
    require(
      slider.minValue == 0 && slider.maxValue == 100 && slider.isContinuous
        && slider.numberOfTickMarks == 0 && view.scaleMarks.count == 11,
      "slider spans 0...100 with real one-point steps")
    require(
      view.percent == 67 && view.percentLabel.stringValue == "67%"
        && slider.accessibilityValueDescription() == "67%" && currentOverlayIntensity() == 67,
      "slider starts synchronized with the persisted intensity")
    let finish = view.finishEditor
    let before = controller.paperImage
    finish.presets.selectItem(at: 4)
    _ = finish.presets.sendAction(finish.presets.action, to: finish.presets.target)
    let frontmostBefore = NSWorkspace.shared.frontmostApplication?.processIdentifier
    waitForFinishChange(from: before) {
      let preview = self.controller.paperImage
      require(
        preview !== before && self.controller.settings.finish.preset == .original,
        "live finish preview")
      let workspace = NSWorkspace.shared.notificationCenter
      for name in [
        NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification,
        NSWorkspace.screensDidWakeNotification,
      ] {
        workspace.post(name: name, object: nil)
      }
      require(
        self.controller.overlays.allSatisfy {
          let tile = $0.contentView as? TextureView
          return tile?.image === preview && tile?.textureScale == 1.3 && $0.isVisible
        }, "wake keeps finish and scale")
      let appearance = NSApp.appearance
      let dark = NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
      NSApp.appearance = NSAppearance(named: dark ? .aqua : .darkAqua)
      self.waitForFinishChange(from: preview) {
        require(
          self.controller.settings.finish.preset == .original, "appearance preview never writes")
        NSApp.appearance = appearance
        finish.cancel.performClick(nil)
        require(self.controller.paperImage === before, "native cancel restores original")
        print(
          "PASS: live finish preview, app appearance switch, synthetic sleep/wake notifications and rollback"
        )
        require(panel!.firstResponder === slider, "panel routes keyboard responder to the slider")
        if !self.skipForegroundTests {
          require(panel!.isKeyWindow, "panel takes keyboard focus on the slider")
          require(
            NSWorkspace.shared.frontmostApplication?.processIdentifier == frontmostBefore,
            "opening the panel does not change the frontmost application")
        }
        self.sliderStep(view, keyCode: 124, characters: "\u{F703}", target: 68) {
          self.sliderStep(view, keyCode: 124, characters: "\u{F703}", target: 69) {
            self.sliderStep(view, keyCode: 123, characters: "\u{F702}", target: 68) {
              self.exerciseAccessibility(view)
            }
          }
        }
      }
    }

  }

  func waitForFinishChange(from image: CGImage?, attempts: Int = 100, done: @escaping () -> Void) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) {
      if self.controller.paperImage !== image {
        done()
      } else {
        require(attempts > 0, "finish preview did not update after a preset or appearance change")
        self.waitForFinishChange(from: image, attempts: attempts - 1, done: done)
      }
    }
  }

  func sliderStep(
    _ view: IntensitySliderView, keyCode: UInt16, characters: String, target: Int,
    done: @escaping () -> Void
  ) {
    let panel = view.slider.window as! IntensityPanel
    if skipForegroundTests && controller.overlays.allSatisfy({ !$0.isVisible }) {
      // Hidden-state checks reopen a non-key, offscreen panel. Use AppKit's
      // accessibility actions there so the test does not require desktop focus.
      if keyCode == 124 {
        _ = view.slider.accessibilityPerformIncrement()
      } else {
        _ = view.slider.accessibilityPerformDecrement()
      }
    } else {
      dispatchKey(keyCode, characters: characters, to: panel)
    }
    func checkStep(_ attempts: Int) {
      if view.percent != target && attempts > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { checkStep(attempts - 1) }
        return
      }
      require(
        view.percent == target && self.controller.settings.intensity == target
          && self.controller.previewIntensity == nil
          && view.percentLabel.stringValue == "\(target)%"
          && view.slider.accessibilityValueDescription() == "\(target)%"
          && self.currentOverlayIntensity() == target,
        "slider step to \(target) failed: value=\(view.percent), key=\(panel.isKeyWindow), visible=\(panel.isVisible), slider=\(panel.firstResponder === view.slider)"
      )
      let persisted = try? Settings.load(from: self.controller.settingsURL)
      require(
        persisted == self.controller.settings, "each slider adjustment is saved on commit")
      done()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { checkStep(30) }
  }

  func exerciseAccessibility(_ view: IntensitySliderView) {
    let slider = view.slider
    _ = slider.accessibilityPerformIncrement()
    require(
      view.percent == 69 && controller.settings.intensity == 69
        && view.percentLabel.stringValue == "69%"
        && slider.accessibilityValueDescription() == "69%" && currentOverlayIntensity() == 69,
      "accessibility increment steps one point and updates overlay")
    require(
      (try? Settings.load(from: controller.settingsURL))?.intensity == 69,
      "accessibility increment saves on commit")
    _ = slider.accessibilityPerformDecrement()
    require(
      view.percent == 68 && controller.settings.intensity == 68
        && view.percentLabel.stringValue == "68%"
        && slider.accessibilityValueDescription() == "68%" && currentOverlayIntensity() == 68,
      "accessibility decrement steps one point and updates overlay")
    require(
      (try? Settings.load(from: controller.settingsURL))?.intensity == 68,
      "accessibility decrement saves on commit")
    // Drag from 68 through interior stops (50, 25) to interior 17, then test endpoints 0 and 100.
    exerciseDrag(view, from: 68, through: [50, 25], to: 17) {
      self.exerciseDrag(view, from: 17, through: [14, 9], to: 0) {
        require(
          self.controller.overlays.allSatisfy { !$0.isVisible }
            && self.controller.statusItem?.button?.appearsDisabled == true,
          "zero strength hides the overlays and dims the menu bar icon")
        // Left arrow at lower endpoint 0 stays clamped at 0.
        self.sliderStep(view, keyCode: 123, characters: "\u{F702}", target: 0) {
          self.exerciseDrag(view, from: 0, through: [12, 50, 75], to: 100) {
            // Right arrow at upper endpoint 100 stays clamped at 100.
            self.sliderStep(view, keyCode: 124, characters: "\u{F703}", target: 100) {
              self.exerciseDrag(view, from: 100, through: [50], to: 17) {
                self.exerciseCancelAndStorageFailure(view)
              }
            }
          }
        }
      }
    }
  }

  func knobTrackGeometry(of slider: NSSlider) -> (minX: CGFloat, maxX: CGFloat, midY: CGFloat) {
    let cell = slider.cell as! NSSliderCell
    let knob = cell.knobRect(flipped: slider.isFlipped)
    // The thumb travels between the two inset ends of the bar.
    let travel = cell.barRect(flipped: slider.isFlipped).insetBy(dx: knob.width / 2, dy: 0)
    return (travel.minX, travel.maxX, knob.midY)
  }

  func sliderPoint(
    _ value: Double, of slider: NSSlider,
    geometry: (minX: CGFloat, maxX: CGFloat, midY: CGFloat)
  ) -> NSPoint {
    let fraction = (value - slider.minValue) / max(slider.maxValue - slider.minValue, 1)
    return NSPoint(
      x: (geometry.minX + CGFloat(fraction) * (geometry.maxX - geometry.minX)).rounded(),
      y: geometry.midY)
  }

  func makeMouseEvent(
    _ type: NSEvent.EventType, value: Double, to slider: NSSlider,
    geometry: (minX: CGFloat, maxX: CGFloat, midY: CGFloat)
  ) -> NSEvent {
    let point = sliderPoint(value, of: slider, geometry: geometry)
    let event = NSEvent.mouseEvent(
      with: type, location: slider.convert(point, to: nil),
      modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: slider.window!.windowNumber, context: nil, eventNumber: 1,
      clickCount: 1, pressure: 1)
    require(event != nil, "synthetic drag event created")
    return event!
  }

  func assertDragOutcome(
    _ view: IntensitySliderView, from start: Int, to end: Int,
    samples: [(shown: Int?, persisted: Int, disk: Int?)]
  ) {
    let slider = view.slider
    require(
      controller.settings.intensity == end && view.percent == end
        && controller.previewIntensity == nil
        && view.percentLabel.stringValue == "\(end)%"
        && slider.accessibilityValueDescription() == "\(end)%"
        && currentOverlayIntensity() == end,
      "drag \(start) to \(end): slider=\(view.percent), saved=\(controller.settings.intensity), overlay=\(currentOverlayIntensity() ?? -1)"
    )
    let persisted = try? Settings.load(from: controller.settingsURL)
    require(persisted?.intensity == end, "drag release persists \(end) to disk")
    require(
      samples.allSatisfy { $0.persisted == start && $0.disk == start },
      "no per-tick writes while the drag previews from \(start) to \(end)")
    require(
      samples.contains { $0.shown != nil && $0.shown != start && $0.shown != end },
      "drag previews intermediate levels on screen before release")
  }

  func exerciseDrag(
    _ view: IntensitySliderView, from start: Int, through stops: [Int], to end: Int,
    done: @escaping @MainActor () -> Void
  ) {
    let slider = view.slider
    let panel = slider.window as! IntensityPanel
    let cell = slider.cell as! TrackingSliderCell
    require(panel.isVisible && controller.intensityPanel === panel, "panel stays open before drag")
    let geometry = knobTrackGeometry(of: slider)
    let down = makeMouseEvent(.leftMouseDown, value: Double(start), to: slider, geometry: geometry)
    let target = slider.convert(sliderPoint(Double(end), of: slider, geometry: geometry), to: nil)
    require(
      down.locationInWindow.x != target.x,
      "native drag from \(start)% to \(end)% moves the pointer horizontally")
    let hit = panel.contentView?.hitTest(down.locationInWindow)
    require(hit === slider, "drag start hits native slider")
    if slider.gestureRecognizers.isEmpty {
      // On macOS 15, NSSlider uses NSCell.trackMouse without a gesture recognizer and ends
      // tracking at mouse-down when no physical mouse button is held (pressedMouseButtons == 0).
      // Verify real window hit-testing on mouse-down, then drive NSSliderCell tracking
      // programmatically to test preview, zero-write drag ticks, and release persistence.
      usedProgrammaticCellDrag = true
      panel.sendEvent(down)
      var samples: [(shown: Int?, persisted: Int, disk: Int?)] = []
      var previous = sliderPoint(Double(start), of: slider, geometry: geometry)
      require(cell.startTracking(at: previous, in: slider), "cell starts tracking at drag origin")
      slider.sendAction(slider.action, to: slider.target)
      for value in stops + [end] {
        let next = sliderPoint(Double(value), of: slider, geometry: geometry)
        require(
          cell.continueTracking(last: previous, current: next, in: slider),
          "cell continues tracking through \(value)")
        slider.sendAction(slider.action, to: slider.target)
        let shown = currentOverlayIntensity()
        let disk = (try? Settings.load(from: controller.settingsURL))?.intensity
        samples.append((shown, controller.settings.intensity, disk))
        previous = next
      }
      cell.stopTracking(last: previous, current: previous, in: slider, mouseIsUp: true)
      assertDragOutcome(view, from: start, to: end, samples: samples)
      done()
      return
    }
    dragSamples = []
    // Real drags emit leftMouseDragged at the target coordinate before leftMouseUp releases there.
    dragScript = stops.map { (value: Double($0), up: false) }
    dragScript.append((value: Double(end), up: false))
    dragScript.append((value: Double(end), up: true))
    let scriptCount = dragScript.count
    dragTick = 0
    let sampler = Timer(timeInterval: 0.05, repeats: true) { _ in
      MainActor.assumeIsolated {
        self.dragTick += 1
        if self.dragTick <= scriptCount {
          let shown = self.currentOverlayIntensity()
          let disk = (try? Settings.load(from: self.controller.settingsURL))?.intensity
          self.dragSamples.append((shown, self.controller.settings.intensity, disk))
          let step = self.dragScript.removeFirst()
          let event = self.makeMouseEvent(
            step.up ? .leftMouseUp : .leftMouseDragged, value: step.value, to: slider,
            geometry: geometry)
          panel.sendEvent(event)
        } else if self.dragTick >= scriptCount + 4 {
          self.dragSampler?.invalidate()
          self.dragSampler = nil
          self.assertDragOutcome(view, from: start, to: end, samples: self.dragSamples)
          done()
        }
      }
    }
    RunLoop.main.add(sampler, forMode: .common)
    dragSampler = sampler
    panel.sendEvent(down)
  }

  func exerciseCancelAndStorageFailure(_ view: IntensitySliderView) {
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    let interiorTitle = MenuText.resolved(saved: controller.settings.language).intensityTitle(17)
    require(
      menu.item(at: 2)!.title == interiorTitle,
      "menu row reflects committed interior intensity")
    // Cancelling an active tracking drag (mouseIsUp == false) reverts overlay and slider UI.
    let slider = view.slider
    let cell = slider.cell as! TrackingSliderCell
    let geometry = knobTrackGeometry(of: slider)
    let pt17 = sliderPoint(17, of: slider, geometry: geometry)
    let pt25 = sliderPoint(25, of: slider, geometry: geometry)
    require(cell.startTracking(at: pt17, in: slider), "cell starts tracking for cancel test")
    require(cell.continueTracking(last: pt17, current: pt25, in: slider), "cell tracks to 25")
    slider.sendAction(slider.action, to: slider.target)
    require(
      controller.previewIntensity == 25 && currentOverlayIntensity() == 25
        && controller.settings.intensity == 17,
      "cancelled drag previews 25 before abort")
    cell.stopTracking(last: pt25, current: pt25, in: slider, mouseIsUp: false)
    require(
      controller.previewIntensity == nil && controller.settings.intensity == 17
        && view.percent == 17 && currentOverlayIntensity() == 17
        && (try? Settings.load(from: controller.settingsURL))?.intensity == 17,
      "aborted tracking reverts overlay and slider UI without writing to disk")
    // Uncommitted preview cancelled by Escape must also revert overlay and leave disk untouched.
    let panel = slider.window as! IntensityPanel
    view.finishEditor.presets.selectItem(at: 3)
    _ = view.finishEditor.presets.sendAction(
      view.finishEditor.presets.action, to: view.finishEditor.presets.target)
    require(view.finishEditor.draft != controller.settings.finish, "finish pending before Escape")
    view.percent = 26
    controller.previewIntensity(26)
    require(
      controller.previewIntensity == 26 && currentOverlayIntensity() == 26
        && controller.settings.intensity == 17,
      "uncommitted preview updates overlay without mutating persisted settings")
    dispatchKey(53, characters: "\u{1b}", to: panel)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
      require(self.controller.intensityPanel == nil, "Escape closes the panel")
      require(
        self.controller.previewIntensity == nil && self.controller.settings.intensity == 17
          && self.currentOverlayIntensity() == 17
          && (try? Settings.load(from: self.controller.settingsURL))?.intensity == 17,
        "cancelling uncommitted preview restores persisted overlay and disk state")
      self.exerciseStorageFailure()
    }
  }

  func exerciseStorageFailure() {
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    menu.performActionForItem(at: 2)
    let view = controller.intensityPanel!.editor
    require(
      view.finishEditor.draft == controller.settings.finish, "reopening discards the escaped finish"
    )
    let url = controller.settingsURL
    let backup = url.deletingLastPathComponent().appendingPathComponent("settings-backup.json")
    do {
      try? FileManager.default.removeItem(at: backup)
      try FileManager.default.moveItem(at: url, to: backup)
      // Replacing settings.json with a directory guarantees atomic save fails predictably.
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
      let savedTexture = controller.settings.texture
      view.paperButtons.first { $0.texture != savedTexture }!.performClick(nil)
      require(
        controller.lastError == .saveFailed && controller.settings.texture == savedTexture
          && view.paperButtons.filter { $0.state == .on }.map(\.texture) == [savedTexture],
        "failed paper change restores the previous checkmark")
      view.percent = 24
      controller.previewIntensity(24)
      require(currentOverlayIntensity() == 24, "preview shows 24 before commit attempt")
      controller.commitIntensity()
      require(controller.lastError != nil, "storage failure records error")
      require(
        controller.settings.intensity == 17 && controller.previewIntensity == nil
          && currentOverlayIntensity() == 17 && view.percent == 17
          && view.percentLabel.stringValue == "17%",
        "storage failure reverts both overlay and slider UI to persisted intensity")
      try FileManager.default.removeItem(at: url)
      try FileManager.default.moveItem(at: backup, to: url)
      let restored = try Settings.load(from: url)
      require(
        restored.intensity == 17,
        "persisted settings file remained untouched after failed commit")
      // Confirm normal saving recovers and clears lastError.
      controller.previewIntensity(18)
      controller.commitIntensity()
      require(
        controller.lastError == nil && controller.settings.intensity == 18,
        "commit recovers once storage is writable again")
      controller.previewIntensity(17)
      controller.commitIntensity()
      controller.intensityPanel?.close()
      if usedProgrammaticCellDrag {
        print(
          "PASS: native slider keyboard, accessibility, programmatic NSSliderCell tracking preview/release (0%, 17%, 100%), cancel revert and storage-failure recovery"
        )
        print(
          "LIMIT: synthetic NSEvent drag on \(ProcessInfo.processInfo.operatingSystemVersionString) exits NSCell.trackMouse at mouse-down when pressedMouseButtons=0; preview/release assertions ran via programmatic NSSliderCell startTracking/continueTracking/stopTracking (not live NSEvent or physical drag)"
        )
      } else {
        print(
          "PASS: native slider keyboard, accessibility, process-local NSEvent drag preview/release (0%, 17%, 100%), cancel revert and storage-failure recovery"
        )
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
        self.exerciseHiddenAdjustment()
      }
    } catch { require(false, "storage failure test setup: \(error)") }
  }

  /// Disabled, snoozed, and excluded overlays must stay hidden while the intensity changes.
  func exerciseHiddenAdjustment() {
    controller.snooze(for: 60)
    require(controller.overlays.allSatisfy { !$0.isVisible }, "snooze hides overlays")
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    menu.performActionForItem(at: 2)
    let view = controller.intensityPanel!.editor
    let finish = view.finishEditor
    finish.presets.selectItem(at: 1)
    _ = finish.presets.sendAction(finish.presets.action, to: finish.presets.target)
    NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
      require(
        self.controller.overlays.allSatisfy { !$0.isVisible },
        "adaptive wake preview respects snooze")
      self.sliderStep(view, keyCode: 124, characters: "\u{F703}", target: 18) {
        require(
          self.controller.overlays.allSatisfy { !$0.isVisible },
          "snoozed overlays stay hidden during slider adjustment")
        self.controller.intensityPanel?.close()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
          self.controller.resume()
          require(
            self.controller.overlays.allSatisfy(\.isVisible)
              && self.currentOverlayIntensity() == 18,
            "resuming snooze shows the adjusted intensity")
          self.controller.menuNeedsUpdate(menu)
          menu.performActionForItem(at: 0)  // disable
          self.controller.menuNeedsUpdate(menu)
          menu.performActionForItem(at: 2)
          let disabledView = self.controller.intensityPanel!.editor
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            self.sliderStep(disabledView, keyCode: 123, characters: "\u{F702}", target: 17) {
              require(
                self.controller.overlays.allSatisfy { !$0.isVisible },
                "disabled overlays stay hidden during slider adjustment")
              self.controller.intensityPanel?.close()
              DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                self.controller.menuNeedsUpdate(menu)
                menu.performActionForItem(at: 0)  // re-enable
                require(
                  self.controller.overlays.allSatisfy(\.isVisible)
                    && self.currentOverlayIntensity() == 17,
                  "re-enabled overlays show the adjusted intensity")
                self.continueAfterIntensity()
              }
            }
          }
        }
      }
    }
  }

  func continueAfterIntensity() {
    do {
      let persisted = try Settings.load(from: controller.settingsURL)
      require(persisted == controller.settings, "menu changes persisted")
      let second = try AppController(
        settingsDirectory: controller.settingsURL.deletingLastPathComponent(), resources: resources)
      do {
        try second.start()
        require(false, "duplicate instance must refuse")
      } catch StartupError.alreadyRunning {} catch { require(false, "duplicate instance error") }
      second.shutdown()
    } catch { require(false, "menu persistence/lock: \(error)") }
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    let language = MenuText.resolved(saved: controller.settings.language).languageMenu
    menu.item(withTitle: language)!.submenu!.performActionForItem(at: 2)
    controller.menuNeedsUpdate(menu)
    require(controller.settings.language == "en", "English choice persisted")
    require(menu.item(at: 0)?.title == "Enable paper texture", "English menu refreshed")
    require(menu.item(at: 1)?.title == "Texture", "English texture menu")
    require(menu.item(at: 2)?.title == "Paper Settings - 17%…", "English intensity menu row")
    require(
      menu.item(at: 2)?.accessibilityLabel() == "Paper Settings - 17%…",
      "English intensity accessibility label")
    require(controller.statusItem?.button?.title == "S", "menu bar mark stays S")
    require(
      controller.statusItem?.button?.accessibilityLabel() == "MattePulp",
      "English accessibility name")
    menu.item(withTitle: "Language")!.submenu!.performActionForItem(at: 0)
    controller.menuNeedsUpdate(menu)
    require(menu.item(at: 0)?.title == "启用纸张纹理", "Chinese menu refreshed")
    require(menu.item(at: 1)?.submenu?.item(at: 2)?.title == "羊皮纸", "Chinese texture name")
    require(menu.item(at: 2)?.title == "纸纹设置 - 17%…", "Chinese intensity menu row")
    require(
      controller.statusItem?.button?.accessibilityLabel() == "柔纸", "Chinese accessibility name")
    do {
      let saved = try Settings.load(from: controller.settingsURL)
      require(
        saved.language == "zh-Hans" && saved.intensity == 17 && saved.texture == "Parchment",
        "language reopens with texture and strength")
    } catch { require(false, "language reopen: \(error)") }
    do { try exerciseSchedule(menu) } catch { require(false, "schedule settings: \(error)") }
    controller.snooze(for: 0.1)
    require(controller.overlays.allSatisfy { !$0.isVisible }, "snooze hides immediately")
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.exerciseExclusion() }
  }

  func exerciseSchedule(_ menu: NSMenu) throws {
    let index = menu.items.firstIndex { $0.action == #selector(AppController.showSchedule) }!
    menu.performActionForItem(at: index)
    let window = controller.scheduleWindow!.window!
    require(window.isVisible && window.title == "定时与日落", "menu opens native schedule settings")
    menu.performActionForItem(at: index)
    require(controller.scheduleWindow?.window === window, "reopening keeps the current draft")
    func descendants(_ view: NSView) -> [NSView] {
      [view] + view.subviews.flatMap(descendants)
    }
    let controls = descendants(window.contentView!)
    let buttons = controls.compactMap { $0 as? NSButton }
    let timed = buttons.first { $0.title == "启用定时" }!
    let sunset = buttons.first { $0.title == "启用日落" }!
    let save = buttons.first { $0.title == "保存" }!
    let fields = controls.compactMap { $0 as? NSTextField }
    let start = fields.first { $0.accessibilityLabel() == "开始时间（24 小时）" }!
    let end = fields.first { $0.accessibilityLabel() == "结束时间（24 小时）" }!
    require(timed.state == .off && sunset.state == .off, "native toggles default to off")
    require(start.stringValue == "21:00" && end.stringValue == "06:00", "native clock defaults")
    let components = Calendar.current.dateComponents([.hour, .minute], from: Date())
    let wall = components.hour! * 60 + components.minute!
    func time(_ delta: Int) -> String {
      let minute = (wall + delta + 1440) % 1440
      return String(format: "%02d:%02d", minute / 60, minute % 60)
    }
    timed.state = .on
    sunset.state = .on
    start.stringValue = time(60)
    end.stringValue = time(120)
    save.performClick(nil)
    require(
      controller.settings.schedule.timed && controller.settings.schedule.sunset, "both rules save")
    require(
      controller.overlays.allSatisfy { !$0.isVisible },
      "daily rule remains active when sunset is unavailable")
    require(
      menu.item(withTitle: "当前不在定时时段内") != nil
        && fields.contains { $0.stringValue.contains("当前不在定时时段内") },
      "menu and schedule window agree on inactive hours")
    require(
      fields.contains { $0.stringValue.contains("请输入坐标") }
        && fields.contains { $0.stringValue.contains("下次自动变化") },
      "native status shows missing location and the next change")
    let original = controller.settings
    let backup = scratch.appendingPathComponent("settings-backup.json")
    try FileManager.default.moveItem(at: controller.settingsURL, to: backup)
    try FileManager.default.createDirectory(
      at: controller.settingsURL, withIntermediateDirectories: false)
    start.stringValue = time(-60)
    end.stringValue = time(60)
    save.performClick(nil)
    require(controller.settings == original, "failed save keeps the applied schedule")
    require(
      fields.contains { $0.stringValue.contains("保存失败") }, "native save failure stays visible")
    try FileManager.default.removeItem(at: controller.settingsURL)
    try FileManager.default.moveItem(at: backup, to: controller.settingsURL)
    save.performClick(nil)
    require(controller.overlays.allSatisfy(\.isVisible), "retry applies the retained draft")
    timed.state = .off
    save.performClick(nil)
    require(
      !controller.settings.schedule.timed && controller.settings.schedule.sunset,
      "toggle daily rule independently")
    sunset.state = .off
    save.performClick(nil)
    require(!controller.settings.schedule.sunset, "toggle sunset independently")
    let reopened = try Settings.load(from: controller.settingsURL)
    require(
      reopened == controller.settings, "schedule edits persist alongside the existing settings")
    window.close()
    fixture?.makeKeyAndOrderFront(nil)
    print(
      "PASS: native schedule menu, window lifecycle, independent toggles, status and save retry")
  }

  func exerciseExclusion() {
    require(controller.overlays.allSatisfy(\.isVisible), "timer resumes overlays")
    controller.snooze(for: 60)
    controller.resume()
    require(controller.overlays.allSatisfy(\.isVisible), "explicit resume cancels snooze")
    do {
      let directory = controller.settingsURL.deletingLastPathComponent()
      var settings = controller.settings
      let identity: String
      if skipForegroundTests {
        identity = "com.suepaper.synthetic.excluded"
      } else {
        guard let current = AppController.identity(NSWorkspace.shared.frontmostApplication),
          NSWorkspace.shared.frontmostApplication?.processIdentifier
            == ProcessInfo.processInfo.processIdentifier
        else {
          require(false, "synthetic fixture is frontmost")
          return
        }
        identity = current
      }
      settings.exclusions = [identity]
      controller.shutdown()
      try settings.save(to: directory.appendingPathComponent("settings.json"))
      controller = try AppController(settingsDirectory: directory, resources: resources)
      configureController(controller)
      if skipForegroundTests {
        controller.foregroundIdentityProvider = { identity }
      }
      try controller.start()
      require(
        controller.overlays.allSatisfy { !$0.isVisible },
        "frontmost fixture exclusion hides on launch")
      require(
        controller.settings.intensity == 17 && currentOverlayIntensity() == 17,
        "restart recovers the interior slider intensity")
      if skipForegroundTests {
        let menu = controller.statusItem!.menu!
        controller.menuNeedsUpdate(menu)
        require(
          menu.item(at: 2)!.title == "纸纹设置 - 17%…",
          "restart recovers menu intensity readout")
        menu.performActionForItem(at: 2)
        let excludedView = controller.intensityPanel!.editor
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
          self.sliderStep(excludedView, keyCode: 124, characters: "\u{F703}", target: 18) {
            require(
              self.controller.overlays.allSatisfy { !$0.isVisible },
              "excluded overlays stay hidden during slider adjustment")
            self.sliderStep(excludedView, keyCode: 123, characters: "\u{F702}", target: 17) {
              self.controller.intensityPanel?.close()
              self.finishSyntheticExclusionRestart(directory: directory)
            }
          }
        }
        return
      }
      settings.exclusions = []
      controller.shutdown()
      try settings.save(to: directory.appendingPathComponent("settings.json"))
      controller = try AppController(settingsDirectory: directory, resources: resources)
      configureController(controller)
      try controller.start()
      require(
        controller.overlays.allSatisfy(\.isVisible), "removing exclusion restores after restart")
      print(
        "PASS: native menus, display notification rebuild, focus, snooze timer, foreground exclusion and restart"
      )
      let process = Process()
      process.executableURL = scratch.appendingPathComponent("foreground-fixture")
      process.arguments = [scratch.appendingPathComponent("foreground-ready").path]
      process.currentDirectoryURL = scratch
      try process.run()
      foregroundFixture = process
      awaitForeground(process.processIdentifier, phase: "activate the exclusion fixture") {
        self.excludeFixture()
      }
    } catch { require(false, "exclusion lifecycle: \(error)") }
  }

  func finishSyntheticExclusionRestart(directory: URL) {
    do {
      var settings = controller.settings
      settings.exclusions = []
      controller.shutdown()
      try settings.save(to: directory.appendingPathComponent("settings.json"))
      controller = try AppController(settingsDirectory: directory, resources: resources)
      configureController(controller)
      try controller.start()
      require(
        controller.overlays.allSatisfy(\.isVisible) && currentOverlayIntensity() == 17,
        "removing exclusion restores overlay at recovered interior intensity after restart")
      print(
        "PASS: native menus, display notification rebuild, snooze timer, synthetic exclusion during adjustment and restart recovery"
      )
      print(
        "LIMIT: SUE_PAPER_SKIP_FOREGROUND_TESTS=1 skipped live foreground-app switching, on-screen panel key focus, and fullscreen Space transitions"
      )
      finish()
    } catch { require(false, "restart recovery: \(error)") }
  }

  func awaitForeground(
    _ pid: pid_t, phase: String, visible: Bool? = nil, attempts: Int = 25,
    action: @escaping @MainActor () -> Void
  ) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
      let visibilityMatches =
        visible.map { expected in
          self.controller.overlays.allSatisfy { $0.isVisible == expected }
        } ?? true
      let foregroundMatches = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
      let fixtureReady =
        self.foregroundFixture?.processIdentifier != pid
        || FileManager.default.fileExists(
          atPath: self.scratch.appendingPathComponent("foreground-ready").path)
      if foregroundMatches && visibilityMatches && fixtureReady {
        action()
      } else if attempts == 0 {
        let reason =
          foregroundSessionFailure()
          ?? (!fixtureReady
            ? "fixture did not establish key focus"
            : (foregroundMatches
              ? "overlay visibility did not update" : "expected process did not become frontmost"))
        require(false, "could not \(phase): \(reason)")
      } else {
        self.awaitForeground(
          pid, phase: phase, visible: visible, attempts: attempts - 1, action: action)
      }
    }
  }

  func excludeFixture() {
    let menu = controller.statusItem!.menu!
    controller.menuNeedsUpdate(menu)
    let index = menu.items.firstIndex { $0.action == #selector(AppController.toggleExclusion) }!
    menu.performActionForItem(at: index)
    require(
      controller.overlays.allSatisfy { !$0.isVisible }, "menu excludes separate frontmost process")
    require(menu.item(withTitle: "前台应用已排除") != nil, "live menu explains exclusion")
    // While the excluded fixture remains the frontmost application, the panel must take
    // keyboard focus without activating this app and without unhiding its overlays.
    controller.menuNeedsUpdate(menu)
    menu.performActionForItem(at: 2)
    let panel = controller.intensityPanel
    let fixturePID = foregroundFixture!.processIdentifier
    require(
      panel != nil && panel!.isVisible
        && NSWorkspace.shared.frontmostApplication?.processIdentifier == fixturePID,
      "panel opens without stealing frontmost from the excluded application")
    let excludedView = panel!.editor
    // The WindowServer can deliver key status after the menu action returns.
    func awaitFocus(_ attempts: Int) {
      guard panel!.isKeyWindow && panel!.firstResponder === excludedView.slider else {
        require(attempts > 0, "panel takes keyboard focus while another application is frontmost")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { awaitFocus(attempts - 1) }
        return
      }
      require(
        NSWorkspace.shared.frontmostApplication?.processIdentifier == fixturePID,
        "excluded app stays frontmost when the slider takes focus")
      self.sliderStep(excludedView, keyCode: 124, characters: "\u{F703}", target: 18) {
        require(
          self.controller.overlays.allSatisfy { !$0.isVisible },
          "excluded overlays stay hidden during panel adjustment")
        self.controller.intensityPanel?.close()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
          require(self.controller.intensityPanel == nil, "panel closes while excluded")
          NSApp.activate(ignoringOtherApps: true)
          self.awaitForeground(
            ProcessInfo.processInfo.processIdentifier, phase: "return to the included test window",
            visible: true
          ) {
            require(
              self.controller.overlays.allSatisfy(\.isVisible),
              "activation notification restores for included app")
            let pid = self.foregroundFixture!.processIdentifier
            NSRunningApplication(processIdentifier: pid)?.activate(
              options: [.activateIgnoringOtherApps])
            self.awaitForeground(pid, phase: "return to the excluded fixture", visible: false) {
              require(
                self.controller.overlays.allSatisfy { !$0.isVisible },
                "activation notification hides for excluded app")
              self.controller.menuNeedsUpdate(menu)
              let include = menu.items.firstIndex {
                $0.action == #selector(AppController.toggleExclusion)
              }!
              menu.performActionForItem(at: include)
              require(
                self.controller.overlays.allSatisfy(\.isVisible),
                "menu can include excluded app again")
              self.foregroundFixture?.terminate()
              self.foregroundFixture?.waitUntilExit()
              self.foregroundFixture = nil
              NSApp.activate(ignoringOtherApps: true)
              self.awaitForeground(
                ProcessInfo.processInfo.processIdentifier, phase: "return for fullscreen testing"
              ) {
                self.exerciseFullscreen()
              }
            }
          }
        }
      }
    }
    awaitFocus(40)
  }

  func exerciseFullscreen() {
    print("PASS: native menu exclusion and inclusion, actual frontmost-app switching notifications")
    fixture?.makeKeyAndOrderFront(nil)
    fixture?.toggleFullScreen(nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
      if !self.fullscreenEntered {
        print(
          "LIMIT: WindowServer did not enter synthetic fullscreen; manual fullscreen verification remains"
        )
        self.finish()
      }
    }
  }

  func windowDidEnterFullScreen(_ notification: Notification) {
    fullscreenEntered = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      require(
        self.controller.overlays.allSatisfy { $0.isOnActiveSpace && $0.isVisible },
        "overlay joins synthetic fullscreen Space")
      require(NSApp.keyWindow === self.fixture, "fullscreen fixture keeps keyboard focus")
      print(
        "PASS: synthetic native fullscreen Space entered; overlays remain on active Space without focus"
      )
      self.fixture?.toggleFullScreen(nil)
    }
  }

  func windowDidExitFullScreen(_ notification: Notification) { finish() }

  func finish() {
    let windows = controller.overlays
    controller.shutdown()
    require(windows.allSatisfy { !$0.isVisible }, "shutdown closes overlays")
    require(
      controller.overlays.isEmpty && controller.statusItem == nil, "shutdown removes native objects"
    )
    fixture?.close()
    print("PASS: cleanup complete")
    NSApp.terminate(nil)
  }
}

@MainActor
func finishTests(resources: URL, scratch: URL, evidence: URL, fixture: URL) throws {
  struct Vectors: Decodable {
    struct Sample: Decodable {
      let entry: FinishValue
      let controls: [Int]
      let tone: PaperTone?
      let bgra: [String]
    }
    let paper: String
    let points: [[Int]]
    let cases: [Sample]
    let fallbacks: [FinishValue]
  }
  let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: fixture))
  let store = try TextureStore(directory: resources.appendingPathComponent("Textures"))
  let neutral = try store.neutral(vectors.paper)
  for entry in vectors.fallbacks {
    require(PaperFinish(entry: entry).preset == .original, "invalid finish falls back locally")
  }
  for sample in vectors.cases {
    let finish = PaperFinish(entry: sample.entry)
    require(finish.controls == sample.controls, "Swift controls match the lab")
    for (index, dark) in [false, true].enumerated() {
      let key = TileKey(
        texture: vectors.paper, tone: sample.tone ?? .original, finish: finish, systemDark: dark)
      let image = try key.render(neutral)
      let pixels = image.dataProvider!.data! as Data
      let hex = vectors.points.map { point in
        let offset = 4 * (point[0] + 512 * point[1])
        return pixels[offset..<(offset + 4)].map { String(format: "%02x", $0) }.joined()
      }.joined()
      require(hex == sample.bgra[index], "native finish matches \(finish.preset) dark=\(dark)")
      if finish.preset == .original { require(pixels == neutral, "original exact bytes") }
    }
  }
  print("PASS: shared finish vectors for both appearances, overrides, tones and damaged entries")

  for language in AppLanguage.allCases {
    let view = IntensitySliderView(
      intensity: 67, swatches: store.swatches(size: PaperButton.sampleSize), text: .make(language))
    view.syncPaper(Settings())
    let initialHeight = view.frame.height
    let small = NSRect(x: 0, y: 0, width: 800, height: 480)
    let panel = IntensityPanel(view: view, visibleFrame: small)
    let editor = view.finishEditor
    require(
      editor.disclosure.state == .off && editor.sliders.count == 6, "advanced initially closed")
    require(editor.reset.frame.maxX < editor.cancel.frame.minX, "localized actions fit \(language)")
    let labels = view.subviews.compactMap { $0 as? NSTextField }
    let heading = labels.first { $0.stringValue == MenuText.make(language).paperTextures }!
    let hint = labels.first { $0.stringValue == language.paperAutoSave }!
    require(hint.frame.minX - heading.frame.maxX >= 12, "heading and save hint fit")
    require(editor.presets.frame.maxX < editor.disclosure.frame.minX, "disclosure is clear")
    require(
      view.paperButtons.allSatisfy {
        $0.cell?.accessibilityRole() == .radioButton && $0.accessibilityLabel() == $0.title
      }, "radio labels")
    require(panel.contentView!.bounds.contains(editor.footer.frame), "actions stay visible")
    if language == .fr {
      let paper = view.paperButtons[5]
      let event = NSEvent.enterExitEvent(
        with: .mouseEntered, location: paper.convert(NSPoint(x: 20, y: 20), to: nil),
        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: panel.windowNumber, context: nil, eventNumber: 1,
        trackingNumber: 0, userData: nil)!
      paper.mouseEntered(with: event)
      require(paper.state == .off, "hover does not change paper")
      try paperSnapshot(panel, "finish-hover", .aqua, evidence)
    }
    editor.disclosure.performClick(nil)
    require(
      panel.frame.height <= small.height - 16 && view.frame.height > panel.frame.height,
      "small panel scrolls")
    if language == .de {
      editor.presets.selectItem(at: 4)
      _ = editor.presets.sendAction(editor.presets.action, to: editor.presets.target)
      try paperSnapshot(panel, "finish-small", .aqua, evidence)
    }
    panel.makeFirstResponder(editor.sliders.last)
    require(
      panel.firstResponder === editor.sliders.last && editor.sliders.last!.visibleRect.height > 0,
      "last knob reachable")
    require(
      panel.contentView!.bounds.contains(editor.footer.frame), "actions stay visible on expansion")
    panel.makeFirstResponder(view.paperButtons[0])
    require(view.paperButtons[0].visibleRect.height > 0, "scroll back to papers")
    editor.disclosure.performClick(nil)
    require(view.frame.height == initialHeight, "collapse restores height")
    if language == .de {
      try paperSnapshot(panel, "finish-small-top", .aqua, evidence)
    }
  }

  let directory = scratch.appendingPathComponent("finish")
  let app = try AppController(settingsDirectory: directory, resources: resources)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  let source = Data(
    """
    {"enabled":false,"intensity":20,"tone":"LightWarm","language":"zh-Hans",
     "schedule":{"timed":true,"start":"20:30"},"exclusions":["synthetic"],
     "paperFinishes":{"ClassicMatte":{"future":[true,null]},"RicePaper":{"preset":"coarse"}}}
    """.utf8)
  try source.write(to: app.settingsURL)
  app.foregroundIdentityProvider = { "synthetic" }
  try app.start(presentUI: false)
  defer { app.shutdown() }
  let baseline = app.settings
  let original = app.paperImage
  app.snooze(for: 300)
  let snooze = app.visibility.snoozeUntil
  let panel = app.makeIntensityPanel(visibleFrame: NSRect(x: 0, y: 0, width: 1200, height: 1000))
  let view = panel.editor
  let editor = view.finishEditor
  func select(_ popup: NSPopUpButton, _ index: Int) {
    popup.selectItem(at: index)
    _ = popup.sendAction(popup.action, to: popup.target)
  }
  select(editor.presets, 4)
  editor.disclosure.performClick(nil)
  select(editor.backgrounds, 2)
  let start = Date()
  for n in 1...100 {
    let slider = editor.sliders[3]
    slider.doubleValue = Double(n)
    _ = slider.sendAction(slider.action, to: slider.target)
  }
  let elapsed = Date().timeIntervalSince(start)
  let deadline = Date().addingTimeInterval(3)
  while app.paperImage === original && Date() < deadline {
    RunLoop.main.run(until: Date().addingTimeInterval(0.01))
  }
  let settled = Date().timeIntervalSince(start)
  let expected = try TileKey(texture: baseline.texture, tone: baseline.tone, finish: editor.draft)
    .render(neutral)
  require(
    app.paperImage!.dataProvider!.data! as Data == expected.dataProvider!.data! as Data,
    "latest preview wins")
  require(
    app.settings == baseline && (try? Data(contentsOf: app.settingsURL)) == source,
    "preview never writes")
  let preview = app.paperImage
  require(editor.sliders[0].accessibilityPerformIncrement(), "accessible one-point scale")
  require(app.paperImage === preview && editor.draft.controls[0] == 131, "scale reuses the tile")
  print(
    "PASS: 100 continuous slider actions in \(elapsed * 1000) ms, settled in \(settled * 1000) ms, final pixels and scale reuse"
  )
  try paperSnapshot(panel, "finish-preview-dark", .darkAqua, evidence)
  editor.cancel.performClick(nil)
  require(app.paperImage === original && editor.draft == baseline.finish, "cancel restores pixels")
  try paperSnapshot(panel, "finish-cancel", .darkAqua, evidence)
  select(editor.presets, 4)
  select(editor.backgrounds, 1)
  require(editor.sliders[2].accessibilityPerformDecrement(), "density adjusts")
  let custom = editor.draft
  editor.save.performClick(nil)
  require(
    app.settings.finish == custom && app.settings.opacity == 20 && view.percent == 67,
    "save preserves precision")
  require(editor.status.stringValue == AppLanguage.zhHans.finishSaved, "success is visible")
  try paperSnapshot(panel, "finish-saved-light", .aqua, evidence)
  require(editor.sliders[2].accessibilityPerformDecrement(), "try a different custom value")
  select(editor.presets, 1)
  editor.save.performClick(nil)
  view.paperButtons[4].performClick(nil)
  require(
    editor.draft.preset == .coarse && editor.draft.custom == nil, "other paper has its own settings"
  )
  view.paperButtons[0].performClick(nil)
  require(
    editor.draft.preset == .adaptive && editor.draft.custom == custom.custom,
    "preset retains custom")
  select(editor.presets, 5)
  require(editor.draft == custom, "custom selectable again")
  editor.reset.performClick(nil)
  editor.save.performClick(nil)
  var restored = baseline
  var finish = PaperFinish()
  finish.custom = custom.custom
  restored.finish = finish
  require(
    app.settings == restored && app.visibility.snoozeUntil == snooze && app.paperImage === original,
    "restore is local")
  let persisted = try Data(contentsOf: app.settingsURL)
  require(String(decoding: persisted, as: UTF8.self).contains("future"), "unknown fields retained")
  try source.write(to: app.settingsURL)
  select(editor.presets, 3)
  editor.save.performClick(nil)
  require(
    app.settings == restored && app.paperImage === original
      && editor.status.stringValue == AppLanguage.zhHans.finishFailed, "save conflict rolls back")
  try paperSnapshot(panel, "finish-failure", .aqua, evidence)
  try persisted.write(to: app.settingsURL)
  select(editor.presets, 5)
  require(
    editor.draft.appearance == .auto && editor.draft.custom == custom.custom,
    "reset preserves knobs and clears override")
  select(editor.backgrounds, 1)
  editor.save.performClick(nil)
  require(app.settings.finish == custom, "retry saved custom")
  try paperSnapshot(panel, "finish-retry", .aqua, evidence)
  select(editor.presets, 3)
  let current = try Data(contentsOf: app.settingsURL)
  try source.write(to: app.settingsURL)
  view.tonePicker.selectedSegment = 2
  _ = view.tonePicker.sendAction(view.tonePicker.action, to: view.tonePicker.target)
  require(
    editor.status.stringValue == AppLanguage.zhHans.finishFailed && app.settings.tone == .lightWarm,
    "tone failure is visible and reverts")
  try current.write(to: app.settingsURL)
  view.tonePicker.selectedSegment = 2
  _ = view.tonePicker.sendAction(view.tonePicker.action, to: view.tonePicker.target)
  require(
    app.settings.tone == .warmPaper && editor.status.stringValue == AppLanguage.zhHans.finishPreview
      && editor.draft.preset == .coarse,
    "tone retry clears the failure")
  view.tonePicker.selectedSegment = 1
  _ = view.tonePicker.sendAction(view.tonePicker.action, to: view.tonePicker.target)
  editor.cancel.performClick(nil)
  panel.setFrameOrigin(NSPoint(x: -10000, y: -10000))
  panel.orderBack(nil)
  select(editor.presets, 3)
  panel.close()
  RunLoop.main.run(until: Date().addingTimeInterval(0.1))
  require(
    app.intensityPanel == nil && app.settings.finish == custom, "closing cancels late preview")
  let pixels = app.paperImage!.dataProvider!.data! as Data
  app.shutdown()
  let reopened = try AppController(settingsDirectory: directory, resources: resources)
  try reopened.start(presentUI: false)
  defer { reopened.shutdown() }
  require(
    reopened.settings.finish == custom
      && reopened.paperImage!.dataProvider!.data! as Data == pixels, "restart restores exact tile")
  print(
    "PASS: eight localizations, scrolling, per-paper drafts, cancel, reset, save failure, retry and restart"
  )
}

@main
struct Tests {
  @MainActor static func main() throws {
    require(
      CommandLine.arguments.count == 6 || CommandLine.arguments.last == "--fixtures-only",
      "tests RESOURCES SCRATCH EVIDENCE ZONE_FIXTURE FINISH_FIXTURE [--fixtures-only]")
    let resources = URL(fileURLWithPath: CommandLine.arguments[1])
    let scratch = URL(fileURLWithPath: CommandLine.arguments[2])
    let evidence = URL(fileURLWithPath: CommandLine.arguments[3])
    let fixturesOnly = CommandLine.arguments.last == "--fixtures-only"
    let skipForeground =
      ProcessInfo.processInfo.environment["SUE_PAPER_SKIP_FOREGROUND_TESTS"] == "1"
    let app = NSApplication.shared
    if !fixturesOnly && !skipForeground, let reason = foregroundSessionFailure() {
      require(false, reason)
    }
    // Establish the activation policy before any fixture creates an AppKit window.
    app.setActivationPolicy(fixturesOnly || skipForeground ? .prohibited : .regular)
    try loginItemTests(resources: resources, scratch: scratch)
    try settingsTests(scratch)
    try scheduleTests(fixture: URL(fileURLWithPath: CommandLine.arguments[4]), scratch: scratch)
    try textureTests(resources: resources, evidence: evidence)
    try finishTests(
      resources: resources, scratch: scratch, evidence: evidence,
      fixture: URL(fileURLWithPath: CommandLine.arguments[5]))
    try toneTextureTests(resources: resources, evidence: evidence)
    try visibilityMenuTests(resources: resources, scratch: scratch)
    try recoveryTests(resources: resources, scratch: scratch)
    try readOnlyToggleTests(resources: resources, scratch: scratch, fixturesOnly: fixturesOnly)
    try toneMenuTests(resources: resources, scratch: scratch)
    try nativeMenuTests(resources: resources, scratch: scratch)
    try renderSyntheticLanguagePickerSnapshots(to: evidence)
    if fixturesOnly {
      let fixture = TestDelegate(resources: resources, scratch: scratch, skipForegroundTests: true)
      try fixture.exerciseLanguagePicker()
      return
    }
    let delegate = TestDelegate(
      resources: resources, scratch: scratch, skipForegroundTests: skipForeground)
    app.delegate = delegate
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
      require(false, "native lifecycle timed out")
    }
    app.run()
    withExtendedLifetime(delegate) {}
  }
}
