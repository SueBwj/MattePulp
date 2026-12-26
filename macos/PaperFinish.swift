import Foundation

struct PaperFinish: Equatable {
  enum Preset: String, CaseIterable {
    case original, adaptive, fine, coarse, fiber, custom
  }

  enum Appearance: String, CaseIterable {
    case auto, light, dark
  }

  static let limits = [50...250, 0...200, 0...100, 0...100, 0...100, 0...100]
  var preset: Preset = .original
  var appearance: Appearance = .auto
  var custom: [Int]?

  var controls: [Int] {
    switch preset {
    case .original: [100, 100, 100, 0, 0, 0]
    case .adaptive: [100, 110, 85, 0, 80, 0]
    case .fine: [85, 80, 80, 0, 18, 78]
    case .coarse: [175, 150, 100, 0, 0, 0]
    case .fiber: [130, 125, 92, 65, 10, 0]
    case .custom: custom ?? PaperFinish().controls
    }
  }

  var scale: CGFloat { CGFloat(controls[0]) / 100 }

  init() {}

  init(entry: FinishValue?) {
    guard case .object(let fields) = entry else { return }
    if case .array(let values) = fields["custom"], values.count == Self.limits.count {
      let knobs = values.compactMap { value -> Int? in
        guard case .number(let n) = value else { return nil }
        return Int(exactly: n)
      }
      if knobs.count == values.count && zip(Self.limits, knobs).allSatisfy({ $0.contains($1) }) {
        custom = knobs
      }
    }
    if case .string(let name) = fields["preset"], let choice = Preset(rawValue: name),
      choice != .custom || custom != nil
    {
      preset = choice
    }
    if case .string(let mode) = fields["appearance"] {
      appearance = Appearance(rawValue: mode) ?? .auto
    }
  }

  func merging(into entry: FinishValue?) -> FinishValue {
    var fields: [String: FinishValue] = [:]
    if case .object(let existing) = entry { fields = existing }
    fields["preset"] = .string(preset.rawValue)
    fields["appearance"] = .string(appearance.rawValue)
    if let custom { fields["custom"] = .array(custom.map { .number(Double($0)) }) }
    return .object(fields)
  }
}

// Keep unrecognized paper IDs and fields intact when another paper is edited.
enum FinishValue: Codable, Equatable {
  case object([String: FinishValue])
  case array([FinishValue])
  case string(String)
  case number(Double)
  case boolean(Bool)
  case null

  init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer()
    if value.decodeNil() {
      self = .null
    } else if let flag = try? value.decode(Bool.self) {
      self = .boolean(flag)
    } else if let n = try? value.decode(Double.self) {
      self = .number(n)
    } else if let s = try? value.decode(String.self) {
      self = .string(s)
    } else if let items = try? value.decode([FinishValue].self) {
      self = .array(items)
    } else {
      self = .object(try value.decode([String: FinishValue].self))
    }
  }

  func encode(to encoder: Encoder) throws {
    var value = encoder.singleValueContainer()
    switch self {
    case .object(let fields): try value.encode(fields)
    case .array(let items): try value.encode(items)
    case .string(let s): try value.encode(s)
    case .number(let n): try value.encode(n)
    case .boolean(let flag): try value.encode(flag)
    case .null: try value.encodeNil()
    }
  }
}
