import AppKit

/// Preview the selection locally until the user confirms.
@MainActor
final class LanguagePickerWindow: NSWindowController, NSWindowDelegate {
  /// Interface language the app would use with no saved choice (the system language).
  private let systemLanguage: AppLanguage
  /// Language the entry currently displays; follows the radio selection.
  private var display: AppLanguage
  private let intro = NSTextField(wrappingLabelWithString: "")
  private let followSystem = NSButton()
  private let choices = AppLanguage.allCases.map { language in
    let button = NSButton()
    button.title = language.menuTitle
    return button
  }
  private let note = NSTextField(wrappingLabelWithString: "")
  private let message = NSTextField(wrappingLabelWithString: "")
  private let ok = NSButton()
  private let cancel = NSButton()
  private var stack: NSStackView!
  /// Persists the selection; nil means follow system. Returns false to keep the window
  /// open with an inline retry message.
  var onChoose: ((AppLanguage?) -> Bool)?
  /// Notified once when the window closes for any reason.
  var onClose: (() -> Void)?

  init(following systemLanguage: AppLanguage) {
    self.systemLanguage = systemLanguage
    display = systemLanguage
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 360, height: 140),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    super.init(window: window)
    window.delegate = self
    for button in [followSystem] + choices {
      button.setButtonType(.radio)
      button.wantsLayer = true
      button.layer?.cornerRadius = 5
      button.target = self
      button.action = #selector(pick(_:))
    }
    followSystem.state = .on
    note.textColor = .secondaryLabelColor
    message.textColor = .systemRed
    cancel.keyEquivalent = "\u{1b}"
    cancel.target = self
    cancel.action = #selector(cancelSelection)
    // Return makes OK the window's default button. AppKit keeps the "\r" equivalent only
    // while the window is key and otherwise routes Return through defaultButtonCell.
    ok.keyEquivalent = "\r"
    ok.target = self
    ok.action = #selector(confirm)
    refreshText()
    let spacer = NSView()
    spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, cancel, ok])
    buttons.spacing = 8
    let stack = NSStackView(views: [intro, followSystem] + choices + [note, message, buttons])
    self.stack = stack
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 6
    for button in [followSystem] + choices {
      button.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
      button.heightAnchor.constraint(equalToConstant: 24).isActive = true
    }
    stack.setCustomSpacing(14, after: choices.last!)
    stack.translatesAutoresizingMaskIntoConstraints = false
    let content = window.contentView!
    content.addSubview(stack)
    // The bottom pin yields to the content size so intermediate states never stretch
    // the stack; settle() sizes the window to the exact natural height instead.
    let bottom = stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -16)
    bottom.priority = .defaultLow
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 20),
      stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -20),
      stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 18),
      bottom,
      buttons.widthAnchor.constraint(equalTo: stack.widthAnchor),
      note.widthAnchor.constraint(equalTo: stack.widthAnchor),
      intro.widthAnchor.constraint(equalTo: stack.widthAnchor),
      message.widthAnchor.constraint(equalTo: stack.widthAnchor),
    ])
    settle()
    window.initialFirstResponder = followSystem
  }

  required init?(coder: NSCoder) { nil }

  var selection: AppLanguage? {
    guard let index = choices.firstIndex(where: { $0.state == .on }) else { return nil }
    return AppLanguage.allCases[index]
  }

  private func refreshText() {
    window?.title = display.pickerTitle
    followSystem.title = display.followTitle + " · " + systemLanguage.menuTitle
    for button in [followSystem] + choices {
      button.layer?.backgroundColor =
        button.state == .on
        ? NSColor.systemGreen.withAlphaComponent(0.15).cgColor : nil
    }
    intro.stringValue = display.text(
      "首次启动：选择柔纸的界面语言。", "First launch: choose the interface language for MattePulp.",
      hant: "首次啟動：選擇柔紙的介面語言。", ja: "MattePulp の表示言語を選択してください。", ko: "MattePulp에서 사용할 언어를 선택하세요.",
      es: "Elige el idioma de MattePulp.", fr: "Choisissez la langue de MattePulp.",
      de: "Wähle die Sprache für MattePulp.")
    note.stringValue = display.text(
      "以后可随时在菜单栏「语言」菜单中更改。", "Change it anytime from the Language menu in the menu bar.",
      hant: "日後可在選單列的「語言」中更改。", ja: "後でメニューバーの「言語」から変更できます。", ko: "나중에 메뉴 막대의 언어 메뉴에서 변경할 수 있습니다.",
      es: "Puedes cambiarlo en «Idioma» en la barra de menús.",
      fr: "Modifiable dans « Langue » dans la barre des menus.",
      de: "Später in der Menüleiste unter „Sprache“ änderbar.")
    ok.title = display.text(
      "确定", "OK", hant: "確定", ja: "決定", ko: "확인", es: "Aceptar", fr: "Valider", de: "OK")
    cancel.title = display.text(
      "取消", "Cancel", hant: "取消", ja: "キャンセル", ko: "취소", es: "Cancelar", fr: "Annuler",
      de: "Abbrechen")
  }

  /// Lays out the entry, then sizes the window to the natural content height. Laying out
  /// first lets the wrapping labels wrap, so the measured height is exact for each
  /// language and for the inline retry message.
  private func settle() {
    window?.contentView?.layoutSubtreeIfNeeded()
    fit()
    window?.contentView?.layoutSubtreeIfNeeded()
  }

  private func fit() {
    if let window {
      window.setContentSize(NSSize(width: 360, height: stack.fittingSize.height + 34))
    }
  }

  @objc private func pick(_ sender: NSButton) {
    for button in [followSystem] + choices {
      button.state = button === sender ? .on : .off
    }
    display = selection ?? systemLanguage
    message.stringValue = ""
    refreshText()
    settle()
  }

  @objc private func confirm() {
    if let onChoose, !onChoose(selection) {
      message.stringValue = display.text(
        "保存失败。请重试。", "Could not save. Try again.", hant: "儲存失敗，請重試。", ja: "保存できません。再試行してください。",
        ko: "저장하지 못했습니다. 다시 시도하세요.", es: "No se pudo guardar. Inténtalo de nuevo.",
        fr: "Échec de l’enregistrement. Réessayez.",
        de: "Speichern fehlgeschlagen. Bitte erneut versuchen.")
      settle()
      return
    }
    close()
  }

  @objc private func cancelSelection() { close() }

  func windowWillClose(_ notification: Notification) { onClose?() }
}
