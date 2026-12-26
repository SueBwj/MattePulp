import Foundation

enum PaperTone: String, CaseIterable, Codable {
  case original = "Original"
  case lightWarm = "LightWarm"
  case warmPaper = "WarmPaper"
}

struct Settings: Codable, Equatable {
  static let textures = [
    "ClassicMatte", "WhisperWeave", "Parchment", "VellumMist", "RicePaper", "CottonRag",
    "BambooLaid", "Mulberry",
  ]
  static let intensityRange = 0...100
  static let baseOpacity = 30.0
  static let defaultOpacity = 20.0
  // Keep the original opacity on disk, including values between slider stops.
  private enum CodingKeys: String, CodingKey {
    case enabled, texture, tone, exclusions, language, schedule, paperFinishes
    case opacity = "intensity"
  }
  var enabled = true
  var texture = "ClassicMatte"
  private(set) var opacity = Settings.defaultOpacity
  var intensity: Int {
    get { Int((opacity * 100 / Self.baseOpacity).rounded()) }
    set { opacity = Double(newValue) * Self.baseOpacity / 100 }
  }
  private var paperFinishes: [String: FinishValue]?
  var finish: PaperFinish {
    get { PaperFinish(entry: paperFinishes?[texture]) }
    set {
      let entry = newValue.merging(into: paperFinishes?[texture])
      if paperFinishes == nil { paperFinishes = [:] }
      paperFinishes?[texture] = entry
    }
  }
  var tone = PaperTone.original
  // Bundle identifiers, or executable URLs for apps without a bundle identifier.
  var exclusions: [String] = []
  /// Saved interface language. Nil follows the system UI language.
  var language: String?
  var schedule = ScheduleSettings()

  init() {}

  private struct Exclusion: Decodable {
    let identity: String?

    init(from decoder: Decoder) {
      identity = try? decoder.singleValueContainer().decode(String.self)
    }
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    enabled = (try? values.decode(Bool.self, forKey: .enabled)) ?? true
    texture = (try? values.decode(String.self, forKey: .texture)) ?? "ClassicMatte"
    opacity = (try? values.decode(Double.self, forKey: .opacity)) ?? Self.defaultOpacity
    tone = (try? values.decode(PaperTone.self, forKey: .tone)) ?? .original
    exclusions =
      (try? values.decode([Exclusion].self, forKey: .exclusions))?.compactMap(\.identity) ?? []
    language = try? values.decode(String.self, forKey: .language)
    schedule = (try? values.decode(ScheduleSettings.self, forKey: .schedule)) ?? ScheduleSettings()
    paperFinishes = try? values.decode([String: FinishValue].self, forKey: .paperFinishes)
    normalize()
  }

  mutating func normalize() {
    if !Self.textures.contains(texture) { texture = "ClassicMatte" }
    if !(0...Self.baseOpacity).contains(opacity) || (opacity * 10).rounded() != opacity * 10 {
      opacity = Self.defaultOpacity
    }
    if let language, AppLanguage(rawValue: language) == nil { self.language = nil }
    exclusions = Array(
      Set(
        exclusions.map {
          $0.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty })
    ).sorted()
  }

  static func load(from url: URL) throws -> Settings {
    try SettingsFile(url: url).settings
  }

  @discardableResult
  func save(to url: URL) throws -> Data {
    var normalized = self
    normalized.normalize()
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(),
      withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    let data = try encoder.encode(normalized)
    try data.write(to: url, options: .atomic)
    return data
  }
}

/// Only a successful read (or a genuinely missing file) permits subsequent writes.
struct SettingsFile {
  let url: URL
  private(set) var settings: Settings
  private var source: Data?
  private(set) var needsBackup = false
  var firstLaunch: Bool { source == nil }

  private static func read(_ url: URL) throws -> Data? {
    do {
      return try Data(contentsOf: url)
    } catch CocoaError.fileReadNoSuchFile {
      // A dangling symlink is still an existing user file.
      if (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) != nil {
        throw CocoaError(.fileReadUnknown)
      }
      return nil
    }
  }

  init(url: URL) throws {
    self.url = url
    source = try Self.read(url)
    guard let source else {
      settings = Settings()
      return
    }
    settings = try JSONDecoder().decode(Settings.self, from: source)
    // Missing keys are normal in older files. Preserve the original if any supplied
    // value (including an unknown key) would be dropped or changed by normalization.
    if let original = try? JSONSerialization.jsonObject(with: source) {
      let normalized = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings))
      needsBackup = !Self.contains(normalized, original)
    } else {
      needsBackup = true
    }
  }

  private static func contains(_ normalized: Any, _ original: Any) -> Bool {
    if let fields = original as? [String: Any], let values = normalized as? [String: Any] {
      return fields.allSatisfy { key, value in
        guard let saved = values[key] else { return false }
        return contains(saved, value)
      }
    }
    if let a = original as? NSNumber, let b = normalized as? NSNumber,
      CFGetTypeID(a) != CFGetTypeID(b)
    {
      return false
    }
    return (original as? NSObject)?.isEqual(normalized) == true
  }

  mutating func save(_ updated: Settings) throws {
    guard try Self.read(url) == source else { throw CocoaError(.fileWriteFileExists) }
    if needsBackup, let source {
      let backup = url.deletingLastPathComponent()
        .appendingPathComponent("settings-original-\(UUID().uuidString).json")
      try source.write(to: backup, options: .withoutOverwriting)
      needsBackup = false
    }
    source = try updated.save(to: url)
    settings = updated
  }
}

struct Visibility {
  var snoozeUntil: Date?

  func isSnoozed(at now: Date) -> Bool { snoozeUntil.map { $0 > now } ?? false }

  enum State: CaseIterable {
    case disabled, snoozed, excluded, outsideSchedule, zeroIntensity, scheduled, visible

    var isVisible: Bool { self == .visible || self == .scheduled }
  }

  func evaluate(
    settings: Settings, foreground: String?, previewIntensity: Int? = nil,
    now: Date = Date(), zone: TimeZone = .current
  ) -> (rules: MatteScheduleEvaluation, state: State) {
    let snoozed = isSnoozed(at: now)
    let excluded = foreground.map(settings.exclusions.contains) ?? false
    let rules = settings.schedule.evaluate(
      now: now, zone: zone, manual: settings.enabled, suppressed: snoozed || excluded)
    if !settings.enabled { return (rules, .disabled) }
    if snoozed { return (rules, .snoozed) }
    if excluded { return (rules, .excluded) }
    if rules.visible == 0 { return (rules, .outsideSchedule) }
    // A legacy opacity can be positive even if it rounds to 0% on the slider.
    if previewIntensity.map({ $0 == 0 }) ?? (settings.opacity == 0) {
      return (rules, .zeroIntensity)
    }
    if rules.timed == MATTE_RULE_ACTIVE || rules.sunset == MATTE_RULE_ACTIVE {
      return (rules, .scheduled)
    }
    return (rules, .visible)
  }
}
