import AppKit

@MainActor
final class ScheduleWindow: NSWindowController {
  private let language: AppLanguage
  private let timed = NSButton()
  private let sunset = NSButton()
  private let start = NSTextField(string: "")
  private let end = NSTextField(string: "")
  private let latitude = NSTextField(string: "")
  private let longitude = NSTextField(string: "")
  private let status = NSTextField(wrappingLabelWithString: "")
  private let next = NSTextField(wrappingLabelWithString: "")
  private let message = NSTextField(wrappingLabelWithString: "")
  private let save: (ScheduleSettings) -> Bool
  private var previewMinute: Double?
  private var previewZone: TimeZone?
  private var previewRules: ScheduleSettings?

  static func title(_ language: AppLanguage) -> String {
    language.text(
      "定时与日落", "Schedule & Sunset", hant: "排程與日落", ja: "スケジュールと日没", ko: "일정 및 일몰",
      es: "Horario y puesta de sol", fr: "Horaires et coucher du soleil",
      de: "Zeitplan und Sonnenuntergang")
  }

  init(
    language: AppLanguage, settings: ScheduleSettings, save: @escaping (ScheduleSettings) -> Bool
  ) {
    self.language = language
    self.save = save
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 470, height: 360),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = Self.title(language)
    window.isReleasedWhenClosed = false
    super.init(window: window)
    let timedLabel = language.text(
      "启用定时", "Enable daily schedule", hant: "啟用每日排程", ja: "毎日のスケジュールを有効にする", ko: "매일 일정 사용",
      es: "Activar horario diario", fr: "Activer les horaires quotidiens",
      de: "Täglichen Zeitplan aktivieren")
    let sunsetLabel = language.text(
      "启用日落", "Enable sunset to sunrise", hant: "啟用日落至日出", ja: "日没から日の出まで有効にする", ko: "일몰부터 일출까지 사용",
      es: "Activar del ocaso al amanecer", fr: "Activer du coucher au lever du soleil",
      de: "Von Sonnenuntergang bis Sonnenaufgang aktivieren")
    for (button, label, checked) in [
      (timed, timedLabel, settings.timed), (sunset, sunsetLabel, settings.sunset),
    ] {
      button.setButtonType(.switch)
      button.title = label
      button.state = checked ? .on : .off
    }
    start.stringValue = settings.start
    end.stringValue = settings.end
    latitude.stringValue = settings.latitude
    longitude.stringValue = settings.longitude
    start.placeholderString = "21:00"
    end.placeholderString = "06:00"
    latitude.placeholderString = "−90 … 90"
    longitude.placeholderString = "−180 … 180"
    let grid = NSGridView(views: [
      [
        label(
          language.text(
            "开始时间（24 小时）", "Start time (24-hour)", hant: "開始時間（24 小時）", ja: "開始時刻（24 時間）",
            ko: "시작 시간(24시간)", es: "Inicio (24 h)", fr: "Début (24 h)", de: "Beginn (24 Std.)"),
          for: start), start,
      ],
      [
        label(
          language.text(
            "结束时间（24 小时）", "End time (24-hour)", hant: "結束時間（24 小時）", ja: "終了時刻（24 時間）",
            ko: "종료 시간(24시간)", es: "Fin (24 h)", fr: "Fin (24 h)", de: "Ende (24 Std.)"), for: end),
        end,
      ],
    ])
    let location = NSGridView(views: [
      [
        label(
          language.text(
            "纬度", "Latitude", hant: "緯度", ja: "緯度", ko: "위도", es: "Latitud", fr: "Latitude",
            de: "Breitengrad"), for: latitude), latitude,
      ],
      [
        label(
          language.text(
            "经度", "Longitude", hant: "經度", ja: "経度", ko: "경도", es: "Longitud", fr: "Longitude",
            de: "Längengrad"), for: longitude), longitude,
      ],
    ])
    for table in [grid, location] {
      table.columnSpacing = 12
      table.rowSpacing = 7
      table.column(at: 0).width = 190
      table.xPlacement = .leading
      table.yPlacement = .center
      for row in 0..<table.numberOfRows {
        table.row(at: row).height = 24
      }
      table.heightAnchor.constraint(equalToConstant: 2 * 24 + table.rowSpacing).isActive = true
    }
    for field in [start, end, latitude, longitude] {
      field.widthAnchor.constraint(equalToConstant: 125).isActive = true
    }
    let note = NSTextField(
      wrappingLabelWithString: language.text(
        "任一规则符合时自动覆盖。坐标仅保存在本机。", "Either rule can allow coverage. Coordinates stay on this device.",
        hant: "符合任一規則即套用紙紋。座標僅存於本機。", ja: "いずれかの条件で有効になります。座標は端末にのみ保存されます。",
        ko: "규칙 하나만 충족해도 적용됩니다. 좌표는 기기에만 저장됩니다.",
        es: "Basta con cumplir una regla. Las coordenadas se guardan solo en este dispositivo.",
        fr: "Une seule règle suffit. Les coordonnées restent sur cet appareil.",
        de: "Eine Regel genügt. Die Koordinaten bleiben auf diesem Gerät."))
    note.textColor = .secondaryLabelColor
    message.textColor = .systemRed
    let cancel = NSButton(
      title: language.text(
        "关闭", "Close", hant: "關閉", ja: "閉じる", ko: "닫기", es: "Cerrar", fr: "Fermer", de: "Schließen"),
      target: self, action: #selector(close))
    cancel.keyEquivalent = "\u{1b}"
    let apply = NSButton(
      title: language.text(
        "保存", "Save", hant: "儲存", ja: "保存", ko: "저장", es: "Guardar", fr: "Enregistrer",
        de: "Speichern"), target: self, action: #selector(applyRules))
    apply.keyEquivalent = "\r"
    let spacer = NSView()
    spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, cancel, apply])
    buttons.spacing = 8
    let stack = NSStackView(views: [
      timed, grid, sunset, location, note, status, next, message, buttons,
    ])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 9
    stack.setCustomSpacing(15, after: grid)
    stack.setCustomSpacing(15, after: location)
    stack.translatesAutoresizingMaskIntoConstraints = false
    let content = window.contentView!
    content.addSubview(stack)
    let bottom = stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -16)
    bottom.priority = .defaultLow
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 20),
      stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -20),
      stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 18),
      bottom,
      buttons.widthAnchor.constraint(equalTo: stack.widthAnchor),
      status.heightAnchor.constraint(greaterThanOrEqualToConstant: 34),
      next.heightAnchor.constraint(greaterThanOrEqualToConstant: 17),
      message.heightAnchor.constraint(greaterThanOrEqualToConstant: 34),
    ])
    for label in [note, status, next, message] {
      label.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }
    content.layoutSubtreeIfNeeded()
    window.setContentSize(NSSize(width: 470, height: stack.fittingSize.height + 34))
    window.initialFirstResponder = timed
    window.center()
  }

  required init?(coder: NSCoder) { nil }

  private func label(_ title: String, for field: NSTextField) -> NSTextField {
    field.setAccessibilityLabel(title)
    return NSTextField(labelWithString: title)
  }

  @objc private func applyRules() {
    window?.makeFirstResponder(nil)
    var draft = ScheduleSettings()
    draft.timed = timed.state == .on
    draft.sunset = sunset.state == .on
    draft.start = start.stringValue
    draft.end = end.stringValue
    draft.latitude = latitude.stringValue
    draft.longitude = longitude.stringValue
    if !save(draft) {
      message.stringValue = language.text(
        "保存失败。请重试。", "Could not save. Try again.", hant: "儲存失敗，請重試。", ja: "保存できません。再試行してください。",
        ko: "저장하지 못했습니다. 다시 시도하세요.", es: "No se pudo guardar. Inténtalo de nuevo.",
        fr: "Échec de l’enregistrement. Réessayez.",
        de: "Speichern fehlgeschlagen. Bitte erneut versuchen.")
    } else if draft.timed && !draft.validTime {
      message.stringValue = language.text(
        "请输入不同的开始和结束时间，格式为 HH:mm。", "Enter two different times in HH:mm format.",
        hant: "請輸入兩個不同的時間（HH:mm）。", ja: "異なる時刻を HH:mm で入力してください。",
        ko: "서로 다른 두 시간을 HH:mm 형식으로 입력하세요.", es: "Introduce dos horas distintas en formato HH:mm.",
        fr: "Saisissez deux heures différentes au format HH:mm.",
        de: "Zwei verschiedene Uhrzeiten im Format HH:mm eingeben.")
    } else if draft.sunset && !draft.blankLocation && !draft.validLocation {
      message.stringValue = language.text(
        "请输入纬度 −90 到 90、经度 −180 到 180，或清空两项。",
        "Enter latitude −90 to 90 and longitude −180 to 180, or clear both.",
        hant: "請輸入緯度 −90 至 90、經度 −180 至 180，或清空兩項。", ja: "緯度 −90〜90、経度 −180〜180 を入力するか両方を空にしてください。",
        ko: "위도 −90~90, 경도 −180~180을 입력하거나 모두 비우세요.",
        es: "Latitud de −90 a 90 y longitud de −180 a 180, o deja ambas en blanco.",
        fr: "Latitude de −90 à 90 et longitude de −180 à 180, ou effacez les deux.",
        de: "Breite −90 bis 90 und Länge −180 bis 180 eingeben oder beide leeren.")
    } else {
      message.stringValue = ""
    }
  }

  func refresh(
    _ result: MatteScheduleEvaluation, settings: ScheduleSettings, now: Date, zone: TimeZone,
    manual: Bool, snoozed: Bool, excluded: Bool
  ) {
    let current: String
    if !manual {
      current = language.text(
        "手动关闭", "Manually disabled", hant: "手動關閉", ja: "手動でオフ", ko: "수동으로 끔",
        es: "Desactivado manualmente", fr: "Désactivation manuelle", de: "Manuell deaktiviert")
    } else if snoozed {
      current = language.text(
        "打盹中", "Snoozed", hant: "暫停中", ja: "一時停止中", ko: "일시 정지됨", es: "En pausa", fr: "En pause",
        de: "Pausiert")
    } else if excluded {
      current = language.text(
        "前台应用已排除", "Frontmost app is excluded", hant: "已排除前景應用程式", ja: "最前面のアプリは対象外",
        ko: "현재 앱 제외됨", es: "App activa excluida", fr: "App active exclue",
        de: "Aktive App ausgeschlossen")
    } else {
      current =
        result.visible != 0
        ? language.text(
          "覆盖已开启", "Coverage on", hant: "紙紋已開啟", ja: "有効", ko: "켜짐", es: "Capa activa",
          fr: "Filtre actif", de: "Filter aktiv")
        : language.text(
          "覆盖已关闭", "Coverage off", hant: "紙紋已關閉", ja: "無効", ko: "꺼짐", es: "Capa inactiva",
          fr: "Filtre inactif", de: "Filter aus")
    }
    let solar: String
    if result.sunset == MATTE_RULE_UNAVAILABLE {
      if settings.blankLocation {
        solar = language.text(
          "日落暂不可用，请输入坐标", "Sunset unavailable (enter coordinates)", hant: "無法取得日落時間（請輸入座標）",
          ja: "日没不明（座標を入力）", ko: "일몰 정보 없음(좌표 입력)", es: "Ocaso no disponible (faltan coordenadas)",
          fr: "Soleil indisponible (coordonnées manquantes)",
          de: "Sonnenuntergang unbekannt (Koordinaten fehlen)")
      } else if !settings.validLocation {
        solar = language.text(
          "日落暂不可用，坐标无效", "Sunset unavailable (invalid coordinates)", hant: "無法取得日落時間（座標無效）",
          ja: "日没不明（座標が無効）", ko: "일몰 정보 없음(잘못된 좌표)",
          es: "Ocaso no disponible (coordenadas incorrectas)",
          fr: "Soleil indisponible (coordonnées incorrectes)",
          de: "Sonnenuntergang unbekannt (ungültige Koordinaten)")
      } else {
        solar = language.text(
          "日落暂不可用，缺少太阳事件", "Sunset unavailable (missing solar events)", hant: "無法取得日落時間（缺少日出或日落）",
          ja: "日没不明（日出没データなし）", ko: "일출 또는 일몰 정보 없음", es: "Faltan datos solares",
          fr: "Données solaires manquantes", de: "Sonnendaten fehlen")
      }
    } else {
      solar =
        language.text(
          "日落 ", "Sunset ", hant: "日落 ", ja: "日没 ", ko: "일몰 ", es: "Ocaso ", fr: "Soleil ",
          de: "Sonnenuntergang ") + ruleStatus(result.sunset)
    }
    status.stringValue =
      current
      + language.text(
        " · 定时 ", " · Schedule ", hant: " · 排程 ", ja: " · 予定 ", ko: " · 일정 ", es: " · Horario ",
        fr: " · Horaires ", de: " · Zeitplan ") + ruleStatus(result.timed)
      + " · " + solar
    let minute = floor(now.timeIntervalSince1970 / 60)
    guard previewMinute != minute || previewZone != zone || previewRules != settings else { return }
    previewMinute = minute
    previewZone = zone
    previewRules = settings
    let preview = settings.evaluate(
      now: now, zone: zone, manual: manual, suppressed: false, preview: true)
    if preview.hasNext != 0 {
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.timeZone = zone
      formatter.dateFormat = "yyyy-MM-dd HH:mm XXX"
      let instant = Date(timeIntervalSince1970: Double(preview.nextMinute) * 60)
      next.stringValue =
        language.text(
          "下次自动变化（预计）", "Next automatic change (est.) ", hant: "預計下次自動變更 ", ja: "次の自動変更予定 ",
          ko: "다음 자동 변경 예정 ", es: "Próximo cambio previsto ", fr: "Prochain changement prévu ",
          de: "Nächste Änderung voraussichtlich ")
        + formatter.string(from: instant)
    } else {
      next.stringValue = language.text(
        "未来 48 小时没有预计的自动变化", "No automatic change expected within 48 hours", hant: "未來 48 小時內無預計變更",
        ja: "48 時間以内の変更予定なし", ko: "48시간 내 자동 변경 없음", es: "Sin cambios previstos en 48 horas",
        fr: "Aucun changement prévu sous 48 h", de: "Keine Änderung in den nächsten 48 Stunden")
    }
  }

  private func ruleStatus(_ code: Int32) -> String {
    switch code {
    case MATTE_RULE_UNAVAILABLE:
      language.text(
        "不可用", "unavailable", hant: "無法使用", ja: "利用不可", ko: "사용 불가", es: "no disponible",
        fr: "indisponible", de: "nicht verfügbar")
    case MATTE_RULE_INACTIVE:
      language.text(
        "时段外", "outside hours", hant: "時段外", ja: "時間外", ko: "시간 외", es: "fuera de horario",
        fr: "hors plage", de: "außerhalb")
    case MATTE_RULE_ACTIVE:
      language.text(
        "时段内", "within hours", hant: "時段內", ja: "時間内", ko: "시간 내", es: "en horario",
        fr: "dans la plage", de: "innerhalb")
    default:
      language.text(
        "已禁用", "disabled", hant: "已停用", ja: "オフ", ko: "비활성화", es: "desactivado", fr: "désactivé",
        de: "deaktiviert")
    }
  }
}
