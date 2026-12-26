import AppKit
import Darwin

enum StartupError: Error { case alreadyRunning, lockUnavailable }

@MainActor
final class AppController: NSObject, NSMenuDelegate, NSWindowDelegate {
  let settingsURL: URL
  let textures: TextureStore
  private let renderer: TileRenderer
  private var appearanceObservation: NSKeyValueObservation?
  private var previewFinish: PaperFinish?
  private var displayedKey: TileKey?
  private var textureScale: CGFloat = 1
  private lazy var swatches = textures.swatches()
  private lazy var panelSwatches = textures.swatches(size: PaperButton.sampleSize)
  private let loginItem: LoginItem
  private var loginItemChangeFailed = false
  private var settingsFile: SettingsFile?
  private var sessionSettings = Settings()
  var settings: Settings { settingsFile?.settings ?? sessionSettings }
  private(set) var visibility = Visibility()
  private(set) var overlays: [Overlay] = []
  private(set) var statusItem: NSStatusItem?
  // Settings recovery must outlive independent display and preview failures.
  private(set) var lastError: MenuNotice?
  private var displayError: MenuNotice?
  /// One full-strength tile per active paper. Dragging only changes the draw alpha.
  private(set) var paperImage: CGImage?
  private var strength: Double {
    if let previewIntensity { return Double(previewIntensity) / 100 }
    return settings.opacity / Settings.baseOpacity
  }

  private func updateStrength() {
    for overlay in overlays { (overlay.contentView as? TextureView)?.strength = strength }
  }
  /// Intensity shown on screen but not yet persisted; nil means screen matches settings.
  private(set) var previewIntensity: Int?
  private(set) var intensityPanel: IntensityPanel?
  /// Optional override used by non-intrusive synthetic fixtures to host the real panel offscreen.
  var presentIntensityPanel: ((IntensityPanel, NSPoint) -> Void)?
  var presentScheduleWindow: ((NSWindow) -> Void)?
  /// Injectable only for synthetic tests so exclusion checks never inspect unrelated user apps.
  var foregroundIdentityProvider: () -> String? = {
    AppController.identity(NSWorkspace.shared.frontmostApplication)
  }
  private var lock: Int32 = -1
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private var snoozeTimer: Timer?
  private var scheduleTimer: Timer?
  private(set) var scheduleWindow: ScheduleWindow?
  /// True when no settings file existed at launch: the determinable new-install boundary
  /// for the one-time first-launch language entry.
  private(set) var firstLaunch = false
  private(set) var languagePicker: LanguagePickerWindow?
  /// Optional override used by non-intrusive synthetic fixtures to host the real window
  /// offscreen.
  var presentLanguageWindow: ((NSWindow) -> Void)?
  /// Synthetic tests can supply no screens to avoid creating overlays.
  var screensProvider: () -> [NSScreen] = { NSScreen.screens }
  private var menuForeground: String?
  private weak var toggleItem: NSMenuItem?
  private weak var visibilityItem: NSMenuItem?

  init(
    settingsDirectory: URL, resources: URL, loginItem: LoginItem = .unavailable,
    renderTile: @escaping TileRenderer.Render = { try $0.render($1) }
  ) throws {
    settingsURL = settingsDirectory.appendingPathComponent("settings.json")
    textures = try TextureStore(directory: resources.appendingPathComponent("Textures"))
    renderer = TileRenderer(textures, render: renderTile)
    self.loginItem = loginItem
    super.init()
  }

  func start(presentUI: Bool = true) throws {
    try FileManager.default.createDirectory(
      at: settingsURL.deletingLastPathComponent(),
      withIntermediateDirectories: true)
    lock = open(
      settingsURL.deletingLastPathComponent().appendingPathComponent("instance.lock").path,
      O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard lock >= 0 else { throw StartupError.lockUnavailable }
    guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
      let error = errno
      close(lock)
      lock = -1
      throw error == EWOULDBLOCK ? StartupError.alreadyRunning : StartupError.lockUnavailable
    }
    do {
      let file = try SettingsFile(url: settingsURL)
      settingsFile = file
      firstLaunch = file.firstLaunch
      if file.needsBackup { lastError = .partialSettings }
    } catch {
      record(error, notice: .loadFailed)
    }
    let key = tileKey(settings)
    display(try renderer.image(key), key: key, scale: settings.finish.scale)
    guard presentUI else { return }
    appearanceObservation = NSApp.observe(\.effectiveAppearance) { [weak self] _, _ in
      Task { @MainActor in self?.refreshFinish() }
    }
    try rebuildOverlays()
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem?.button?.title = "S"
    let menu = NSMenu()
    menu.delegate = self
    statusItem?.menu = menu
    menuNeedsUpdate(menu)
    applyVisibility()

    observe(.default, NSApplication.didChangeScreenParametersNotification) { controller, _ in
      do { try controller.rebuildOverlays() } catch {
        controller.record(error, notice: .displaysFailed)
      }
    }
    let workspace = NSWorkspace.shared.notificationCenter
    observe(workspace, NSWorkspace.didActivateApplicationNotification) {
      controller, activatedIdentity in
      controller.applyVisibility(foreground: activatedIdentity)
    }
    for name in [
      NSWorkspace.activeSpaceDidChangeNotification,
      NSWorkspace.didWakeNotification,
      NSWorkspace.screensDidWakeNotification,
    ] {
      observe(workspace, name) { controller, _ in
        controller.refreshFinish()
        controller.applyVisibility()
      }
    }
    for name in [NSNotification.Name.NSSystemClockDidChange, .NSSystemTimeZoneDidChange] {
      observe(.default, name) { controller, _ in controller.applyVisibility() }
    }
    showFirstLaunchLanguage()
  }

  /// Presents the one-time first-launch language entry. Only a first launch with no
  /// settings file shows it; confirming persists immediately (follow system keeps
  /// following the system but ends the entry), and canceling or closing writes nothing,
  /// so a canceled entry returns on the next launch. The menu bar language submenu keeps
  /// switching the language afterwards.
  func showFirstLaunchLanguage() {
    guard firstLaunch, languagePicker == nil else { return }
    let picker = LanguagePickerWindow(following: AppLanguage.resolved(saved: settings.language))
    picker.onChoose = { [weak self] choice in
      guard let self else { return false }
      var updated = self.settings
      updated.language = choice?.rawValue
      return self.change(updated)
    }
    picker.onClose = { [weak self] in self?.languagePicker = nil }
    languagePicker = picker
    guard let window = picker.window else { return }
    if let presentLanguageWindow {
      presentLanguageWindow(window)
    } else {
      window.center()
      NSApp.activate(ignoringOtherApps: true)
      window.makeKeyAndOrderFront(nil)
    }
  }

  private func observe(
    _ center: NotificationCenter, _ name: Notification.Name,
    action: @escaping @MainActor (AppController, String?) -> Void
  ) {
    let token = center.addObserver(forName: name, object: nil, queue: .main) {
      [weak self] notification in
      let activated =
        notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      let identity = activated?.bundleIdentifier ?? activated?.executableURL?.absoluteString
      MainActor.assumeIsolated { if let self { action(self, identity) } }
    }
    observers.append((center, token))
  }

  func rebuildOverlays() throws {
    guard let image = paperImage else {
      throw NSError(
        domain: "SuePaper", code: 4,
        userInfo: [NSLocalizedDescriptionKey: "No paper texture loaded"])
    }
    let replacements = screensProvider().map {
      let overlay = Overlay(screen: $0, image: image, strength: strength)
      (overlay.contentView as? TextureView)?.textureScale = textureScale
      return overlay
    }
    let previous = overlays
    overlays = replacements
    if displayError == .displaysFailed { displayError = nil }
    applyVisibility()
    for overlay in previous { overlay.close() }
  }

  static func identity(_ app: NSRunningApplication?) -> String? {
    guard let app else { return nil }
    return app.bundleIdentifier ?? app.executableURL?.absoluteString
  }

  func applyVisibility() {
    applyVisibility(foreground: foregroundIdentityProvider())
  }

  private func applyVisibility(foreground: String?) {
    updateVisibility(foreground: foreground, reorder: true)
  }

  private func updateVisibility(foreground: String?, reorder: Bool) {
    updateScheduleTimer()
    let now = Date()
    let zone = TimeZone.current
    let result = visibility.evaluate(
      settings: settings, foreground: foreground, previewIntensity: previewIntensity,
      now: now, zone: zone)
    let visible = result.state.isVisible
    toggleItem?.state = settings.enabled ? .on : .off
    if let visibilityItem {
      let title = AppLanguage.resolved(saved: settings.language).visibilityTitle(result.state)
      if visibilityItem.title != title {
        visibilityItem.title = title
        visibilityItem.setAccessibilityLabel(title)
      }
    }
    for overlay in overlays {
      guard reorder || overlay.isVisible != visible else { continue }
      if visible { overlay.orderFrontRegardless() } else { overlay.orderOut(nil) }
    }
    statusItem?.button?.appearsDisabled = !visible
    if let panel = scheduleWindow, panel.window?.isVisible == true {
      panel.refresh(
        result.rules, settings: settings.schedule, now: now, zone: zone, manual: settings.enabled,
        state: result.state)
    }
  }

  private func updateScheduleTimer() {
    guard
      settings.schedule.timed || settings.schedule.sunset
        || scheduleWindow?.window?.isVisible == true
    else {
      scheduleTimer?.invalidate()
      scheduleTimer = nil
      return
    }
    guard scheduleTimer == nil else { return }
    let timer = Timer(timeInterval: 2, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.updateVisibility(
          foreground: self?.foregroundIdentityProvider(), reorder: false)
      }
    }
    scheduleTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  private func record(_ error: Error, notice: MenuNotice) {
    switch notice {
    case .displaysFailed, .renderFailed:
      displayError = notice
      if notice == .renderFailed { intensityPanel?.editor.finishEditor.showRenderFailure() }
    case .loadFailed, .partialSettings, .saveFailed:
      lastError = notice
    }
    // Avoid logging app identities, paths, or other desktop metadata.
    fputs("MattePulp: \(notice.logSummary) (\((error as NSError).code))\n", stderr)
  }

  private func refreshChrome(_ text: MenuText) {
    statusItem?.button?.toolTip = text.product
    statusItem?.button?.setAccessibilityLabel(text.product)
    statusItem?.menu?.title = text.product
  }

  private func tileKey(_ value: Settings, finish: PaperFinish? = nil) -> TileKey {
    TileKey(
      texture: value.texture, tone: value.tone, finish: finish ?? value.finish,
      systemDark: NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
  }

  private func display(_ image: CGImage, key: TileKey, scale: CGFloat) {
    if displayError == .renderFailed {
      displayError = nil
      intensityPanel?.editor.finishEditor.clearRenderFailure()
    }
    displayedKey = key
    paperImage = image
    textureScale = scale
    for overlay in overlays {
      guard let view = overlay.contentView as? TextureView else { continue }
      if view.image !== image { view.image = image }
      view.textureScale = scale
    }
  }

  private func refreshFinish() {
    let key = tileKey(settings, finish: previewFinish)
    if displayedKey == key, let image = paperImage {
      renderer.cancel()
      display(image, key: key, scale: (previewFinish ?? settings.finish).scale)
      return
    }
    renderer.preview(key) { [weak self] renderedKey, result in
      guard let self else { return }
      switch result {
      case .success(let image):
        let finish = self.previewFinish ?? self.settings.finish
        guard renderedKey == self.tileKey(self.settings, finish: finish) else {
          self.refreshFinish()
          return
        }
        self.display(image, key: renderedKey, scale: finish.scale)
      case .failure(let error):
        self.record(error, notice: .renderFailed)
      }
    }
  }

  private func cancelFinish() {
    previewFinish = nil
    renderer.cancel()
    let key = tileKey(settings)
    do {
      display(try renderer.image(key), key: key, scale: settings.finish.scale)
    } catch {
      record(error, notice: .renderFailed)
    }
  }

  @discardableResult
  private func change(_ updated: Settings, savingFinish: Bool = false) -> Bool {
    let editor = intensityPanel?.editor
    defer { editor?.syncPaper(settings) }
    guard settingsFile != nil else {
      if savingFinish { cancelFinish() }
      lastError = .loadFailed
      editor?.finishEditor.showSaveFailure()
      return false
    }
    let draft = savingFinish || updated.texture != settings.texture ? nil : previewFinish
    let key = tileKey(updated, finish: draft)
    let image: CGImage
    do {
      image = try renderer.image(key)
    } catch {
      if savingFinish { cancelFinish() }
      record(error, notice: .renderFailed)
      return false
    }
    do {
      try settingsFile?.save(updated)
      renderer.cancel()
      previewFinish = draft
      display(image, key: key, scale: (draft ?? updated.finish).scale)
      previewIntensity = nil
      updateStrength()
      editor?.percent = settings.intensity
      editor?.finishEditor.clearSaveFailure()
      lastError = nil
      refreshChrome(MenuText.resolved(saved: settings.language))
      applyVisibility()
      return true
    } catch {
      if savingFinish { cancelFinish() }
      record(error, notice: .saveFailed)
      editor?.finishEditor.showSaveFailure()
      return false
    }
  }

  @objc func toggle() {
    // Only a failed load permits a session-only switch. Save failures still roll back.
    guard settingsFile != nil else {
      sessionSettings.enabled.toggle()
      applyVisibility()
      return
    }
    var updated = settings
    updated.enabled.toggle()
    change(updated)
  }

  @objc func selectTexture(_ item: NSMenuItem) {
    guard Settings.textures.indices.contains(item.tag) else { return }
    var updated = settings
    updated.texture = Settings.textures[item.tag]
    change(updated)
  }

  @objc func selectTone(_ item: NSMenuItem) {
    guard let id = item.representedObject as? String, let tone = PaperTone(rawValue: id),
      tone != settings.tone
    else { return }
    var updated = settings
    updated.tone = tone
    change(updated)
  }

  /// Shows the keyboard-focusable intensity panel anchored at the menu bar item. The
  /// panel is nonactivating: it takes keyboard focus without activating this app, so
  /// the last external foreground application (and any exclusion of it) stays in effect
  /// while the intensity is adjusted.
  @objc func openIntensity(_ item: NSMenuItem) {
    if let panel = intensityPanel {
      panel.close()
      return
    }
    guard let button = statusItem?.button, let buttonWindow = button.window else { return }
    let buttonRect = buttonWindow.convertToScreen(button.convert(button.bounds, to: nil))
    let screen =
      NSScreen.screens.first { $0.frame.intersects(buttonRect) } ?? NSScreen.screens.first
    guard let screen else { return }
    let panel = makeIntensityPanel(visibleFrame: screen.visibleFrame)
    let size = panel.frame.size
    let visible = screen.visibleFrame
    var origin = NSPoint(x: buttonRect.minX, y: buttonRect.minY - size.height - 8)
    origin.x = min(max(origin.x, visible.minX + 8), visible.maxX - size.width - 8)
    if origin.y < visible.minY + 8 || origin.y + size.height > visible.maxY {
      origin.y = max(visible.minY + 8, visible.maxY - size.height - 8)
    }
    if let presentIntensityPanel {
      presentIntensityPanel(panel, origin)
    } else {
      panel.setFrameOrigin(origin)
      panel.makeKeyAndOrderFront(nil)
    }
    panel.makeFirstResponder(panel.editor.slider)
  }

  func makeIntensityPanel(visibleFrame: NSRect) -> IntensityPanel {
    let text = MenuText.resolved(saved: settings.language)
    let view = IntensitySliderView(
      intensity: previewIntensity ?? settings.intensity, swatches: panelSwatches, text: text)
    view.syncPaper(settings)
    view.finishEditor.onPreview = { [weak self] draft in
      self?.previewFinish = draft
      self?.refreshFinish()
    }
    view.finishEditor.onCancel = { [weak self] in self?.cancelFinish() }
    view.finishEditor.onSave = { [weak self] finish in
      guard let self else { return false }
      var updated = self.settings
      updated.finish = finish
      return self.change(updated, savingFinish: true)
    }
    view.onPaperChange = { [weak self] texture, tone in
      guard let self else { return }
      var updated = self.settings
      updated.texture = texture
      updated.tone = tone
      self.change(updated)
    }
    view.onPreview = { [weak self] value in self?.previewIntensity(value) }
    view.onCommit = { [weak self] in self?.commitIntensity() }
    view.onCancel = { [weak self] in self?.cancelIntensityPreview() }
    let panel = IntensityPanel(
      view: view, title: text.paperSettings, visibleFrame: visibleFrame)
    intensityPanel = panel
    panel.delegate = self
    return panel
  }

  /// Live preview from the slider: adjust the alpha of the loaded paper.
  /// Disabled, snoozed and excluded overlays stay hidden because visibility is reapplied.
  func previewIntensity(_ value: Int) {
    guard Settings.intensityRange.contains(value) else { return }
    previewIntensity = value
    updateStrength()
    applyVisibility()
  }

  /// Persists the previewed intensity. On storage failure the overlays and slider UI
  /// return to the persisted level so the screen never shows a value that was not saved.
  func commitIntensity() {
    let value = previewIntensity
    previewIntensity = nil
    guard let value else { return }
    if value == settings.intensity {
      restorePersistedIntensity()
      return
    }
    var updated = settings
    updated.intensity = value
    if !change(updated) { restorePersistedIntensity() }
  }

  /// Discards an uncommitted preview without touching storage and restores overlays
  /// and slider UI to the last persisted intensity.
  func cancelIntensityPreview() {
    guard previewIntensity != nil else { return }
    restorePersistedIntensity()
  }

  private func restorePersistedIntensity() {
    previewIntensity = nil
    updateStrength()
    intensityPanel?.editor.percent = settings.intensity
    applyVisibility()
  }

  @objc func snooze(_ item: NSMenuItem) { snooze(for: TimeInterval(item.tag * 60)) }

  func snooze(for seconds: TimeInterval) {
    snoozeTimer?.invalidate()
    visibility.snoozeUntil = Date().addingTimeInterval(seconds)
    let timer = Timer(timeInterval: seconds, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.resume() }
    }
    snoozeTimer = timer
    RunLoop.main.add(timer, forMode: .common)
    applyVisibility()
  }

  @objc func resume() {
    snoozeTimer?.invalidate()
    snoozeTimer = nil
    visibility.snoozeUntil = nil
    applyVisibility()
  }

  @objc func toggleExclusion() {
    guard let identity = menuForeground else { return }
    var updated = settings
    if updated.exclusions.contains(identity) {
      updated.exclusions.removeAll { $0 == identity }
    } else {
      updated.exclusions.append(identity)
    }
    change(updated)
  }

  @objc func selectLanguage(_ item: NSMenuItem) {
    guard let raw = item.representedObject as? String,
      raw.isEmpty || AppLanguage(rawValue: raw) != nil
    else {
      return
    }
    var updated = settings
    let choice = raw.isEmpty ? nil : raw
    guard updated.language != choice else { return }
    updated.language = choice
    change(updated)
  }

  @objc func showSchedule() {
    if scheduleWindow?.window?.isVisible != true {
      let language = MenuText.resolved(saved: settings.language).language
      scheduleWindow = ScheduleWindow(language: language, settings: settings.schedule) {
        [weak self] rules in
        guard let self else { return false }
        var updated = self.settings
        updated.schedule = rules
        return self.change(updated)
      }
    }
    if let window = scheduleWindow?.window {
      if let presentScheduleWindow {
        presentScheduleWindow(window)
      } else {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
      }
    }
    applyVisibility()
  }

  @objc func showSettingsFolder() {
    NSWorkspace.shared.open(settingsURL.deletingLastPathComponent())
  }

  @objc func quit() { NSApp.terminate(nil) }

  @objc func changeLoginItem(_ item: NSMenuItem) {
    let enabled = item.tag == 1
    do {
      try loginItem.setEnabled(enabled)
      let state = loginItem.status()
      loginItemChangeFailed =
        enabled ? (state != .on && state != .requiresApproval) : state != .off
    } catch {
      loginItemChangeFailed = loginItem.status() != .requiresApproval || !enabled
      let error = error as NSError
      NSLog("Could not change launch at login (%@, %ld)", error.domain, error.code)
    }
  }

  func appendLoginItemMenu(to menu: NSMenu, text: MenuText) {
    let state = loginItem.status()
    let action = state == .on || state == .off ? #selector(changeLoginItem(_:)) : nil
    let item = menu.addItem(withTitle: text.launchAtLogin, action: action, keyEquivalent: "")
    item.target = self
    item.tag = state == .off ? 1 : 0
    item.state = state == .on ? .on : .off
    item.isEnabled = action != nil
    item.setAccessibilityLabel(item.title)

    if state == .requiresApproval {
      menu.addItem(withTitle: text.loginApproval, action: nil, keyEquivalent: "").isEnabled = false
      let remove = menu.addItem(
        withTitle: text.removeLoginItem, action: #selector(changeLoginItem(_:)), keyEquivalent: "")
      remove.target = self
      remove.setAccessibilityLabel(remove.title)
    } else if state == .unavailable {
      menu.addItem(withTitle: text.loginUnavailable, action: nil, keyEquivalent: "").isEnabled =
        false
    }
    if loginItemChangeFailed {
      menu.addItem(withTitle: text.loginChangeFailed, action: nil, keyEquivalent: "").isEnabled =
        false
    }
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    populateMenu(menu, foreground: NSWorkspace.shared.frontmostApplication)
  }

  func populateMenu(_ menu: NSMenu, foreground: NSRunningApplication?) {
    menu.removeAllItems()
    let text = MenuText.resolved(saved: settings.language)
    refreshChrome(text)
    menuForeground =
      foreground?.processIdentifier == ProcessInfo.processInfo.processIdentifier
      ? nil : Self.identity(foreground)
    func item(
      _ title: String, _ action: Selector?, tag: Int = 0,
      checked: Bool = false, represented: String? = nil, parent: NSMenu? = nil
    ) {
      let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
      entry.target = self
      entry.tag = tag
      entry.state = checked ? .on : .off
      entry.representedObject = represented
      entry.setAccessibilityLabel(title)
      (parent ?? menu).addItem(entry)
    }
    func submenu(_ title: String, _ child: NSMenu) {
      let entry = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      entry.submenu = child
      entry.setAccessibilityLabel(title)
      menu.addItem(entry)
    }
    item(
      settingsFile == nil ? text.sessionToggle : text.toggle, #selector(toggle),
      checked: settings.enabled)
    toggleItem = menu.items.last
    let textureMenu = NSMenu(title: text.textureMenu)
    for (index, texture) in textures.catalog.enumerated() {
      item(
        MenuText.textureTitle(id: texture.id, language: text.language),
        #selector(selectTexture(_:)), tag: index,
        checked: texture.id == settings.texture, parent: textureMenu)
      if let swatch = swatches[texture.id] {
        textureMenu.items.last?.image = NSImage(
          cgImage: swatch, size: NSSize(width: 18, height: 18))
      }
    }
    submenu(text.textureMenu, textureMenu)
    item(text.intensityTitle(settings.intensity), #selector(openIntensity(_:)))
    let toneMenu = NSMenu(title: text.toneMenu)
    for tone in PaperTone.allCases {
      item(
        text.toneTitle(tone), #selector(selectTone(_:)), checked: tone == settings.tone,
        represented: tone.rawValue, parent: toneMenu)
    }
    submenu(text.toneMenu, toneMenu)
    let languageMenu = NSMenu(title: text.languageMenu)
    for choice in AppLanguage.allCases {
      item(
        choice.menuTitle, #selector(selectLanguage(_:)),
        checked: settings.language == choice.rawValue, represented: choice.rawValue,
        parent: languageMenu)
    }
    item(
      text.language.followTitle, #selector(selectLanguage(_:)), checked: settings.language == nil,
      represented: "", parent: languageMenu)
    submenu(text.languageMenu, languageMenu)
    menu.addItem(.separator())
    let result = visibility.evaluate(
      settings: settings, foreground: Self.identity(foreground), previewIntensity: previewIntensity)
    item(text.language.visibilityTitle(result.state), nil)
    visibilityItem = menu.items.last
    visibilityItem?.isEnabled = false
    item(ScheduleWindow.title(text.language) + "…", #selector(showSchedule))
    item(text.snooze5, #selector(snooze(_:)), tag: 5)
    item(text.snooze15, #selector(snooze(_:)), tag: 15)
    if visibility.snoozeUntil.map({ $0 > Date() }) == true {
      item(text.resume, #selector(resume))
    }
    if let identity = menuForeground {
      let excluded = settings.exclusions.contains(identity)
      let name = foreground?.localizedName ?? text.unnamedApp
      item(
        text.exclusionTitle(name: name, excluded: excluded),
        #selector(toggleExclusion), checked: excluded)
    }
    if let lastError {
      item(text.notice(lastError), nil)
      item(text.showSettingsFolder, #selector(showSettingsFolder))
    }
    if let displayError { item(text.notice(displayError), nil) }
    menu.addItem(.separator())
    appendLoginItemMenu(to: menu, text: text)
    menu.addItem(.separator())
    item(text.quit, #selector(quit))
  }

  func windowWillClose(_ notification: Notification) {
    // Discard any uncommitted preview so cancelling never writes unsaved values.
    cancelIntensityPreview()
    if intensityPanel === notification.object as? NSPanel {
      if previewFinish != nil { cancelFinish() }
      intensityPanel = nil
    }
  }

  func shutdown() {
    appearanceObservation = nil
    intensityPanel?.close()
    renderer.cancel()
    intensityPanel = nil
    languagePicker?.close()
    languagePicker = nil
    snoozeTimer?.invalidate()
    snoozeTimer = nil
    scheduleTimer?.invalidate()
    scheduleTimer = nil
    scheduleWindow?.close()
    scheduleWindow = nil
    for (center, token) in observers { center.removeObserver(token) }
    observers.removeAll()
    for overlay in overlays { overlay.close() }
    overlays.removeAll()
    if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }
    statusItem = nil
    if lock >= 0 {
      flock(lock, LOCK_UN)
      close(lock)
      lock = -1
    }
  }
}
