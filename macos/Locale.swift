import Foundation

enum AppLanguage: String, CaseIterable {
  case zhHans = "zh-Hans"
  case zhHant = "zh-Hant"
  case en
  case ja, ko, es, fr, de

  var menuTitle: String {
    switch self {
    case .zhHans: "简体中文"
    case .en: "English"
    case .zhHant: "繁體中文"
    case .ja: "日本語"
    case .ko: "한국어"
    case .es: "Español"
    case .fr: "Français"
    case .de: "Deutsch"
    }
  }

  static func resolved(saved: String?, preferred: [String] = Locale.preferredLanguages)
    -> AppLanguage
  {
    if let saved, let language = AppLanguage(rawValue: saved) { return language }
    for identifier in preferred {
      let parts = identifier.lowercased().split(whereSeparator: { "-_.".contains($0) })
      guard let code = parts.first else { continue }
      if code == "zh" {
        if parts.contains("hans") || parts.contains("chs") { return .zhHans }
        return parts.contains(where: { ["hant", "cht", "tw", "hk", "mo"].contains($0) })
          ? .zhHant : .zhHans
      }
      if let language = AppLanguage(rawValue: String(code)) { return language }
    }
    return .en
  }

  func text(
    _ zh: String, _ en: String, hant: String, ja: String, ko: String, es: String, fr: String,
    de: String
  ) -> String {
    switch self {
    case .zhHans: zh
    case .en: en
    case .zhHant: hant
    case .ja: ja
    case .ko: ko
    case .es: es
    case .fr: fr
    case .de: de
    }
  }

  func visibilityTitle(_ state: Visibility.State) -> String {
    switch state {
    case .disabled:
      text(
        "手动关闭", "Manually disabled", hant: "手動關閉", ja: "手動でオフ", ko: "수동으로 끔",
        es: "Desactivado manualmente", fr: "Désactivation manuelle", de: "Manuell deaktiviert")
    case .snoozed:
      text(
        "打盹中", "Snoozed", hant: "暫停中", ja: "一時停止中", ko: "일시 정지됨", es: "En pausa", fr: "En pause",
        de: "Pausiert")
    case .excluded:
      text(
        "前台应用已排除", "Frontmost app is excluded", hant: "已排除前景應用程式", ja: "最前面のアプリは対象外",
        ko: "현재 앱 제외됨", es: "App activa excluida", fr: "App active exclue",
        de: "Aktive App ausgeschlossen")
    case .outsideSchedule:
      text(
        "当前不在定时时段内", "Outside scheduled hours", hant: "目前不在排程時段內",
        ja: "スケジュール時間外", ko: "예약 시간 외", es: "Fuera del horario",
        fr: "En dehors des horaires", de: "Außerhalb des Zeitplans")
    case .zeroIntensity:
      text(
        "强度为 0%，纸纹不可见", "Hidden at 0% intensity", hant: "強度為 0%，紙紋不可見",
        ja: "強度が 0% のため非表示", ko: "강도가 0%여서 숨김", es: "Oculta por intensidad del 0 %",
        fr: "Masqué à 0 % d’intensité", de: "Bei 0 % Stärke ausgeblendet")
    case .scheduled:
      text(
        "按定时规则显示纸纹", "Visible on schedule", hant: "依排程顯示紙紋",
        ja: "スケジュールに従って表示中", ko: "예약에 따라 표시 중", es: "Visible según el horario",
        fr: "Visible selon les horaires", de: "Nach Zeitplan sichtbar")
    case .visible:
      text(
        "纸纹显示中", "Paper visible", hant: "紙紋顯示中", ja: "紙の質感を表示中", ko: "종이 질감 표시 중",
        es: "Textura visible", fr: "Texture visible", de: "Papierstruktur sichtbar")
    }
  }

  var followTitle: String {
    text(
      "跟随系统", "Follow system", hant: "跟隨系統", ja: "システムに合わせる", ko: "시스템 언어 사용",
      es: "Idioma del sistema", fr: "Langue du système", de: "Systemsprache")
  }
  var pickerTitle: String {
    text(
      "选择语言", "Choose Language", hant: "選擇語言", ja: "言語を選択", ko: "언어 선택", es: "Elegir idioma",
      fr: "Choisir la langue", de: "Sprache auswählen")
  }
}

enum MenuNotice {
  case partialSettings
  case loadFailed
  case displaysFailed
  case renderFailed
  case saveFailed

  var logSummary: String {
    switch self {
    case .partialSettings: "Partial settings recovery"
    case .loadFailed: "Could not load settings; using defaults"
    case .displaysFailed: "Could not update displays"
    case .renderFailed: "Could not render paper finish"
    case .saveFailed: "Change not saved; check settings storage and app resources"
    }
  }
}

struct MenuText {
  let language: AppLanguage
  let product: String
  let toggle: String
  let textureMenu: String
  let intensityMenu: String
  let snooze5: String
  let snooze15: String
  let resume: String
  let languageMenu: String
  let launchAtLogin: String
  let loginApproval: String
  let removeLoginItem: String
  let loginUnavailable: String
  let loginChangeFailed: String
  let quit: String
  let loadFailed: String
  let displaysFailed: String
  let saveFailed: String

  static func resolved(
    saved: String?, preferred: [String] = Locale.preferredLanguages
  ) -> MenuText {
    make(AppLanguage.resolved(saved: saved, preferred: preferred))
  }

  static func make(_ language: AppLanguage) -> MenuText {
    switch language {
    case .zhHans:
      return MenuText(
        language: language,
        product: "柔纸",
        toggle: "启用纸张纹理",
        textureMenu: "纹理",
        intensityMenu: "纸纹强度",
        snooze5: "暂停 5 分钟",
        snooze15: "暂停 15 分钟",
        resume: "立即恢复",
        languageMenu: "语言",
        launchAtLogin: "登录时启动",
        loginApproval: "登录项需要系统批准",
        removeLoginItem: "移除登录项",
        loginUnavailable: "登录项状态不可用",
        loginChangeFailed: "未能更改登录启动",
        quit: "退出柔纸",
        loadFailed: "设置只读，请修复或移走 settings.json 后重启",
        displaysFailed: "未能更新显示器",
        saveFailed: "更改没有保存，请检查设置存储和应用资源")
    case .en:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "Enable paper texture",
        textureMenu: "Texture",
        intensityMenu: "Intensity",
        snooze5: "Snooze 5 minutes",
        snooze15: "Snooze 15 minutes",
        resume: "Resume now",
        languageMenu: "Language",
        launchAtLogin: "Launch at login",
        loginApproval: "Login item needs system approval",
        removeLoginItem: "Remove login item",
        loginUnavailable: "Login item status unavailable",
        loginChangeFailed: "Could not change launch at login",
        quit: "Quit MattePulp",
        loadFailed: "Read-only. Repair or move settings.json and relaunch",
        displaysFailed: "Could not update displays",
        saveFailed: "Change not saved; check settings storage and app resources")
    case .zhHant:
      return MenuText(
        language: language,
        product: "柔紙",
        toggle: "啟用紙張紋理",
        textureMenu: "紋理",
        intensityMenu: "強度",
        snooze5: "暫停 5 分鐘",
        snooze15: "暫停 15 分鐘",
        resume: "立即恢復",
        languageMenu: "語言",
        launchAtLogin: "登入時啟動",
        loginApproval: "登入項目需要系統核准",
        removeLoginItem: "移除登入項目",
        loginUnavailable: "無法取得登入項目狀態",
        loginChangeFailed: "無法變更登入啟動設定",
        quit: "結束柔紙",
        loadFailed: "設定唯讀，請修復或移走 settings.json 後重新啟動",
        displaysFailed: "無法更新顯示器",
        saveFailed: "變更未儲存，請檢查設定儲存位置和應用程式資源")
    case .ja:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "紙の質感を有効にする",
        textureMenu: "質感",
        intensityMenu: "強さ",
        snooze5: "5 分間停止",
        snooze15: "15 分間停止",
        resume: "今すぐ再開",
        languageMenu: "言語",
        launchAtLogin: "ログイン時に起動",
        loginApproval: "ログイン項目にはシステムの承認が必要です",
        removeLoginItem: "ログイン項目を削除",
        loginUnavailable: "ログイン項目の状態を取得できません",
        loginChangeFailed: "ログイン時の起動を変更できません",
        quit: "MattePulp を終了",
        loadFailed: "読み取り専用。settings.json を修復または移動して再起動",
        displaysFailed: "ディスプレイを更新できません",
        saveFailed: "保存できません。設定の保存先とアプリのリソースを確認してください")
    case .ko:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "종이 질감 켜기",
        textureMenu: "질감",
        intensityMenu: "강도",
        snooze5: "5분간 일시 정지",
        snooze15: "15분간 일시 정지",
        resume: "지금 재개",
        languageMenu: "언어",
        launchAtLogin: "로그인 시 실행",
        loginApproval: "로그인 항목에 시스템 승인 필요",
        removeLoginItem: "로그인 항목 제거",
        loginUnavailable: "로그인 항목 상태를 확인할 수 없음",
        loginChangeFailed: "로그인 시 실행을 변경할 수 없음",
        quit: "MattePulp 종료",
        loadFailed: "읽기 전용. settings.json을 복구하거나 옮긴 후 다시 시작하세요",
        displaysFailed: "디스플레이를 업데이트할 수 없음",
        saveFailed: "저장할 수 없습니다. 설정 저장 위치와 앱 리소스를 확인하세요")
    case .es:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "Activar textura de papel",
        textureMenu: "Textura",
        intensityMenu: "Intensidad",
        snooze5: "Pausar 5 minutos",
        snooze15: "Pausar 15 minutos",
        resume: "Reanudar ahora",
        languageMenu: "Idioma",
        launchAtLogin: "Abrir al iniciar sesión",
        loginApproval: "El inicio automático requiere aprobación del sistema",
        removeLoginItem: "Eliminar ítem de inicio",
        loginUnavailable: "Estado de inicio no disponible",
        loginChangeFailed: "No se pudo cambiar el inicio automático",
        quit: "Salir de MattePulp",
        loadFailed: "Solo lectura. Repara o mueve settings.json y reinicia la app",
        displaysFailed: "No se pudieron actualizar las pantallas",
        saveFailed: "No se guardaron los cambios. Revisa el almacenamiento y los recursos de la app"
      )
    case .fr:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "Activer la texture du papier",
        textureMenu: "Texture",
        intensityMenu: "Intensité",
        snooze5: "Pause de 5 minutes",
        snooze15: "Pause de 15 minutes",
        resume: "Reprendre",
        languageMenu: "Langue",
        launchAtLogin: "Ouvrir à la connexion",
        loginApproval: "Autorisation du système requise à la connexion",
        removeLoginItem: "Supprimer des éléments d’ouverture",
        loginUnavailable: "État de l’ouverture indisponible",
        loginChangeFailed: "Impossible de modifier l’ouverture à la connexion",
        quit: "Quitter MattePulp",
        loadFailed: "Lecture seule. Corrigez ou déplacez settings.json et relancez l’app",
        displaysFailed: "Impossible de mettre à jour les écrans",
        saveFailed: "Échec de l’enregistrement. Vérifiez le stockage et les ressources de l’app")
    case .de:
      return MenuText(
        language: language,
        product: "MattePulp",
        toggle: "Papierstruktur aktivieren",
        textureMenu: "Struktur",
        intensityMenu: "Stärke",
        snooze5: "5 Minuten pausieren",
        snooze15: "15 Minuten pausieren",
        resume: "Jetzt fortsetzen",
        languageMenu: "Sprache",
        launchAtLogin: "Bei Anmeldung starten",
        loginApproval: "Anmeldeobjekt benötigt Systemfreigabe",
        removeLoginItem: "Anmeldeobjekt entfernen",
        loginUnavailable: "Status des Anmeldeobjekts nicht verfügbar",
        loginChangeFailed: "Autostart konnte nicht geändert werden",
        quit: "MattePulp beenden",
        loadFailed:
          "Schreibgeschützt. settings.json reparieren oder verschieben und App neu starten",
        displaysFailed: "Bildschirme konnten nicht aktualisiert werden",
        saveFailed: "Änderung nicht gespeichert. Speicherort und App-Ressourcen prüfen")
    }
  }

  static func textureTitle(id: String, language: AppLanguage) -> String {
    switch id {
    case "ClassicMatte":
      language.text(
        "经典哑光", "Classic Matte", hant: "經典霧面", ja: "マット", ko: "무광", es: "Mate clásico",
        fr: "Mat classique", de: "Klassisch matt")
    case "WhisperWeave":
      language.text(
        "织物纹理", "Whisper Weave", hant: "織物紋理", ja: "織物", ko: "직물", es: "Tejido", fr: "Tissage",
        de: "Gewebe")
    case "Parchment":
      language.text(
        "羊皮纸", "Sunbaked Parchment", hant: "羊皮紙", ja: "羊皮紙", ko: "양피지", es: "Pergamino",
        fr: "Parchemin", de: "Pergament")
    case "VellumMist":
      language.text(
        "薄纱雾面", "Vellum Mist", hant: "薄紗霧面", ja: "薄絹", ko: "안개 비단", es: "Vitela", fr: "Vélin",
        de: "Transparentpapier")
    case "RicePaper":
      language.text(
        "云纤宣纸", "Rice Paper", hant: "雲纖宣紙", ja: "ライスペーパー", ko: "화선지", es: "Papel de arroz",
        fr: "Papier de riz", de: "Reispapier")
    case "CottonRag":
      language.text(
        "冷压棉纸", "Cotton Rag", hant: "冷壓棉紙", ja: "コットン紙", ko: "면지", es: "Algodón", fr: "Coton",
        de: "Baumwollpapier")
    case "BambooLaid":
      language.text(
        "竹帘纹纸", "Bamboo Laid", hant: "竹簾紋紙", ja: "竹簀紙", ko: "대나무 종이", es: "Bambú", fr: "Bambou",
        de: "Bambuspapier")
    case "Mulberry":
      language.text(
        "桑皮纸", "Mulberry", hant: "桑皮紙", ja: "桑紙", ko: "뽕나무 종이", es: "Morera", fr: "Mûrier",
        de: "Maulbeerpapier")
    default: id
    }
  }

  func exclusionTitle(name: String, excluded: Bool) -> String {
    if excluded {
      return language.text(
        "取消排除 \(name)", "Include \(name)", hant: "取消排除 \(name)", ja: "\(name) を含める",
        ko: "\(name) 포함", es: "Incluir \(name)", fr: "Inclure \(name)", de: "\(name) einbeziehen")
    }
    return language.text(
      "排除 \(name)", "Exclude \(name)", hant: "排除 \(name)", ja: "\(name) を除外", ko: "\(name) 제외",
      es: "Excluir \(name)", fr: "Exclure \(name)", de: "\(name) ausschließen")
  }

  var paperTextures: String {
    language.text(
      "纸张纹理", "Paper textures", hant: "紙張紋理", ja: "紙の質感", ko: "종이 질감", es: "Texturas de papel",
      fr: "Textures du papier", de: "Papierstrukturen")
  }

  var paperSettings: String {
    language.text(
      "纸纹设置", "Paper Settings", hant: "紙紋設定", ja: "用紙設定", ko: "종이 설정", es: "Ajustes de papel",
      fr: "Réglages du papier", de: "Papiereinstellungen")
  }
  func intensityTitle(_ percent: Int) -> String {
    "\(paperSettings) - \(percent)%…"
  }

  var toneMenu: String {
    language.text(
      "色调", "Tone", hant: "色調", ja: "色調", ko: "색조", es: "Tono", fr: "Teinte", de: "Farbton")
  }

  func toneTitle(_ tone: PaperTone) -> String {
    switch tone {
    case .original:
      language.text(
        "原色", "Original", hant: "原色", ja: "原色", ko: "원본", es: "Original", fr: "Original",
        de: "Original")
    case .lightWarm:
      language.text(
        "浅暖", "Light Warm", hant: "淺暖", ja: "淡い暖色", ko: "연한 온색", es: "Cálido suave",
        fr: "Chaud léger", de: "Leicht warm")
    case .warmPaper:
      language.text(
        "暖纸", "Warm Paper", hant: "暖紙", ja: "暖色紙", ko: "따뜻한 종이", es: "Papel cálido",
        fr: "Papier chaud", de: "Warmes Papier")
    }
  }

  var showSettingsFolder: String {
    language.text(
      "打开设置文件夹", "Open Settings Folder", hant: "開啟設定資料夾", ja: "設定フォルダを開く",
      ko: "설정 폴더 열기", es: "Abrir carpeta de ajustes", fr: "Ouvrir le dossier des réglages",
      de: "Einstellungsordner öffnen")
  }

  var sessionToggle: String {
    toggle
      + language.text(
        "（仅本次运行）", " (this session only)", hant: "（僅限本次執行）", ja: "（今回のみ）",
        ko: " (이번 실행에만)", es: " (solo esta sesión)", fr: " (pour cette session)",
        de: " (nur für diese Sitzung)")
  }

  func notice(_ notice: MenuNotice) -> String {
    switch notice {
    case .partialSettings:
      language.text(
        "部分设置已恢复，保存时将备份原文件", "Settings partially recovered. Saving will back up the original",
        hant: "已復原部分設定，儲存時將備份原檔", ja: "設定を一部復元。保存時に元のファイルをバックアップします",
        ko: "설정 일부 복구됨. 저장 시 원본을 백업합니다",
        es: "Recuperación parcial. Se copiará el original al guardar",
        fr: "Récupération partielle. Une copie sera créée à l’enregistrement",
        de: "Teilweise wiederhergestellt. Beim Speichern wird das Original gesichert")
    case .loadFailed: loadFailed
    case .displaysFailed: displaysFailed
    case .renderFailed: language.finishRenderFailed
    case .saveFailed: saveFailed
    }
  }

  var unnamedApp: String {
    language.text(
      "当前应用", "current app", hant: "目前的應用程式", ja: "現在のアプリ", ko: "현재 앱", es: "app actual",
      fr: "app active", de: "aktive App")
  }
}

extension AppLanguage {
  var paperAutoSave: String {
    text(
      "纸张、强度和色调自动保存", "Paper, intensity and tone save automatically",
      hant: "紙張、強度和色調自動儲存", ja: "用紙・強さ・色調は自動保存", ko: "종이, 강도, 색조는 자동 저장됩니다",
      es: "Papel, intensidad y tono se guardan al instante",
      fr: "Papier, intensité et teinte enregistrés aussitôt",
      de: "Papier, Stärke und Farbton werden automatisch gespeichert")
  }
  var finishHint: String {
    text(
      "预览满意后，保存这张纸的质感", "Preview the finish, then save it for this paper.",
      hant: "預覽滿意後，儲存這張紙的質感", ja: "プレビュー後、この用紙の質感を保存できます",
      ko: "미리 본 후 이 종이의 질감을 저장하세요.", es: "Previsualiza el acabado y guárdalo para este papel.",
      fr: "Prévisualisez la finition puis enregistrez-la pour ce papier.",
      de: "Struktur prüfen und für dieses Papier speichern.")
  }
  var finishCancelled: String {
    text(
      "已取消质感预览", "Finish preview cancelled", hant: "已取消質感預覽", ja: "質感のプレビューを取り消しました",
      ko: "질감 미리 보기 취소됨", es: "Vista previa del acabado cancelada",
      fr: "Aperçu de la finition annulé", de: "Strukturvorschau abgebrochen")
  }
  var finishTitle: String {
    text(
      "质感", "Finish", hant: "質感", ja: "質感", ko: "질감", es: "Acabado", fr: "Finition", de: "Struktur")
  }
  var finishAdvanced: String {
    text(
      "高级调节", "Advanced", hant: "進階調整", ja: "詳細設定", ko: "고급 조절", es: "Ajustes avanzados",
      fr: "Réglages avancés", de: "Feineinstellungen")
  }
  var finishReset: String {
    text(
      "恢复原版", "Restore original", hant: "還原原版", ja: "元に戻す", ko: "원본 복원", es: "Restaurar",
      fr: "Rétablir l’original", de: "Original herstellen")
  }
  var finishCancel: String {
    text(
      "取消", "Cancel", hant: "取消", ja: "キャンセル", ko: "취소", es: "Cancelar", fr: "Annuler",
      de: "Abbrechen")
  }
  var finishSave: String {
    text(
      "保存质感", "Save finish", hant: "儲存質感", ja: "質感を保存", ko: "질감 저장", es: "Guardar",
      fr: "Enregistrer", de: "Speichern")
  }
  var finishSaved: String {
    text(
      "已保存质感", "Finish saved", hant: "已儲存質感", ja: "質感を保存しました", ko: "질감 저장됨", es: "Acabado guardado",
      fr: "Finition enregistrée", de: "Struktur gespeichert")
  }
  var finishRenderFailed: String {
    text(
      "无法渲染纸张质感", "Could not render the paper finish", hant: "無法算繪紙張質感",
      ja: "紙の質感を描画できません", ko: "종이 질감을 렌더링할 수 없습니다",
      es: "No se pudo mostrar el acabado del papel",
      fr: "Impossible d’afficher la finition du papier",
      de: "Papierstruktur konnte nicht dargestellt werden")
  }
  var finishFailed: String {
    text(
      "未保存，请检查设置文件", "Not saved. Check the settings file.", hant: "未儲存，請檢查設定檔",
      ja: "保存できません。設定ファイルを確認してください", ko: "저장 실패. 설정 파일을 확인하세요.",
      es: "Error al guardar. Revisa la configuración.",
      fr: "Échec de l’enregistrement. Vérifiez les réglages.",
      de: "Nicht gespeichert. Einstellungsdatei prüfen.")
  }
  var finishPreview: String {
    text(
      "正在预览，尚未保存", "Preview · Unsaved", hant: "正在預覽，尚未儲存", ja: "プレビュー（未保存）", ko: "미리 보기 · 저장 안 됨",
      es: "Vista previa sin guardar", fr: "Aperçu non enregistré", de: "Vorschau · Ungespeichert")
  }
  var finishBackground: String {
    text(
      "适配底色", "Background", hant: "適配底色", ja: "背景", ko: "배경", es: "Fondo", fr: "Arrière-plan",
      de: "Hintergrund")
  }
  var presetLabels: [String] {
    [
      text(
        "原版", "Original", hant: "原版", ja: "オリジナル", ko: "원본", es: "Original", fr: "Original",
        de: "Original"),
      text(
        "明暗适配", "Adaptive", hant: "明暗適配", ja: "明暗に合わせる", ko: "밝기 맞춤", es: "Adaptativo",
        fr: "Adaptatif", de: "Adaptiv"),
      text(
        "细腻低噪", "Fine grain", hant: "細緻低噪", ja: "きめ細かい", ko: "고운 입자", es: "Grano fino",
        fr: "Grain fin", de: "Feine Körnung"),
      text(
        "粗颗粒", "Coarse grain", hant: "粗顆粒", ja: "粗い粒子", ko: "거친 입자", es: "Grano grueso",
        fr: "Gros grain", de: "Grobe Körnung"),
      text(
        "自然长纤", "Natural long fibers", hant: "自然長纖", ja: "自然な長繊維", ko: "천연 장섬유",
        es: "Fibras largas naturales", fr: "Fibres longues naturelles", de: "Natürliche Langfasern"),
      text(
        "自定义", "Custom", hant: "自訂", ja: "カスタム", ko: "사용자 설정", es: "Personalizado",
        fr: "Personnalisé", de: "Benutzerdefiniert"),
    ]
  }
  var modeLabels: [String] {
    [
      text(
        "跟随系统", "Follow system", hant: "跟隨系統", ja: "システムに合わせる", ko: "시스템 설정",
        es: "Seguir el sistema", fr: "Selon le système", de: "Systemeinstellung"),
      text("浅底", "Light", hant: "淺底", ja: "明るい背景", ko: "밝게", es: "Claro", fr: "Clair", de: "Hell"),
      text(
        "深底", "Dark", hant: "深底", ja: "暗い背景", ko: "어둡게", es: "Oscuro", fr: "Sombre", de: "Dunkel"),
    ]
  }
  var knobLabels: [String] {
    [
      text(
        "纹理尺度", "Texture scale", hant: "紋理尺度", ja: "テクスチャ倍率", ko: "무늬 크기", es: "Escala de textura",
        fr: "Échelle du motif", de: "Strukturgröße"),
      text(
        "颗粒反差", "Grain contrast", hant: "顆粒反差", ja: "粒子のコントラスト", ko: "입자 대비",
        es: "Contraste de grano", fr: "Contraste du grain", de: "Kornkontrast"),
      text(
        "纸底浓度", "Paper density", hant: "紙底濃度", ja: "紙の濃度", ko: "종이 농도", es: "Densidad del papel",
        fr: "Densité du papier", de: "Papierdichte"),
      text(
        "纤维密度", "Fiber density", hant: "纖維密度", ja: "繊維密度", ko: "섬유 밀도", es: "Densidad de fibras",
        fr: "Densité des fibres", de: "Faserdichte"),
      text(
        "明暗适配", "Adaptation", hant: "明暗適配", ja: "明暗調整", ko: "밝기 적응", es: "Adaptación",
        fr: "Adaptation", de: "Anpassung"),
      text(
        "颗粒柔化", "Grain softening", hant: "顆粒柔化", ja: "粒子のぼかし", ko: "입자 부드럽게",
        es: "Suavizado de grano", fr: "Lissage du grain", de: "Kornglättung"),
    ]
  }
}
