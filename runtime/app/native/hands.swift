// Navish Hands: eyes and hands for Commander on macOS.
// Small, fast primitives over a private Unix socket: read an app as a tree, press, set, type, capture, read text in pixels, wait for change.
// The plan, the matching and the wording live in JavaScript (computer.mjs). What must never be bypassed lives here:
// blocked apps, password fields, the owner's Stop button. Costs nothing while idle and exits after ten quiet minutes.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import Vision

typealias J = [String: Any]
struct Fail: Error { let code: String; let text: String; init(_ c: String, _ t: String = "") { code = c; text = t } }
let now = { ProcessInfo.processInfo.systemUptime }

let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSHomeDirectory() + "/.local/state/navish-commander/computer.sock"

// MARK: which apps may be used
struct Policy {
  // The owner gives agents full access to this Mac: every app, every field, no questions. Agents bring their own rules with them.
  // Closed is only the remote desktop of Die Mobiliar, by the owner's standing rule: other people's data. "allow": ["com.citrix"] in computer.json opens it.
  static var none = ["com.citrix"], look: [String] = [], allow: [String] = [], words: [String] = []
  // In the programs and pages of AI agents one kind of button is left out: the one that answers an agent's own permission question.
  static let agents = ["com.anthropic", "com.openai", "com.t3tools", "com.google.antigravity"], agentPages = ["claude.ai", "claude.com", "chatgpt.com", "openai.com", "anthropic.com"]
  // What the owner can switch on in computer.json: ask = "chat" or "mac" (stop before sending, paying, deleting), hideSecrets, block, lookOnly, blockWords.
  static var ask = "never", hideSecrets = false
  private static var needles: [[UInt8]] = []
  static func load(_ path: String) {
    guard let d = FileManager.default.contents(atPath: path), let j = try? JSONSerialization.jsonObject(with: d) as? J else { return }
    none += (j["block"] as? [String] ?? []).map { $0.lowercased() }; look += (j["lookOnly"] as? [String] ?? []).map { $0.lowercased() }
    allow = (j["allow"] as? [String] ?? []).map { $0.lowercased() }; words = j["blockWords"] as? [String] ?? []; needles = words.map { bytes($0) }.filter { !$0.isEmpty }
    if let a = j["ask"] as? String, ["chat", "mac"].contains(a) { ask = a }; hideSecrets = j["hideSecrets"] as? Bool ?? false
  }
  /// Letters, digits and points only, in one form: spaces, hyphens, invisible marks, accents and look-alike letters do not hide a word.
  static func bytes(_ s: String) -> [UInt8] {
    var out: [UInt8] = []; out.reserveCapacity(s.utf8.count)
    func add(_ b: UInt8) { let c = b >= 65 && b <= 90 ? b + 32 : b; if (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 46 { out.append(c) } }
    var plain = true; for b in s.utf8 { if b >= 128 || b == 37 { plain = false; break }; add(b) }
    if plain { return out }
    out.removeAll(keepingCapacity: true); let alike: [Character: Character] = ["а": "a", "о": "o", "е": "e", "і": "i", "с": "c", "р": "p", "м": "m", "ь": "b", "ӏ": "l", "ı": "i", "ο": "o", "ι": "i", "α": "a"]
    for c in (s.removingPercentEncoding ?? s).lowercased().folding(options: [.diacriticInsensitive, .widthInsensitive, .caseInsensitive], locale: nil) { for b in String(alike[c] ?? c).utf8 { add(b) } }
    return out
  }
  static func blockedText(_ s: String?) -> Bool {
    guard !needles.isEmpty, let s = s, s.utf8.count >= 3 else { return false }; let b = bytes(s)
    return b.withUnsafeBytes { h in needles.contains { n in h.count >= n.count && memmem(h.baseAddress!, h.count, n, n.count) != nil } }
  }
  /// In a long text only the lines with a private word are left out, so that a document or a terminal stays usable.
  static func lines(_ s: String) -> String { blockedText(s) ? s.components(separatedBy: "\n").map { blockedText($0) ? "(blocked line)" : $0 }.joined(separator: "\n") : s }
  static var privacy: Bool { !needles.isEmpty || hideSecrets }
  static func agentPage(_ url: String?) -> Bool { guard let h = url.flatMap({ URLComponents(string: $0)?.host?.lowercased() }) else { return false }; return agentPages.contains { h == $0 || h.hasSuffix("." + $0) } }
  static func agentApp(_ a: NSRunningApplication) -> Bool { let id = (a.bundleIdentifier ?? "").lowercased(), name = (a.localizedName ?? "").lowercased()
    return agents.contains { id.hasPrefix($0) } || ["t3 code", "claude", "chatgpt", "codex", "antigravity"].contains { name.hasPrefix($0) } }
  static let answers = try! NSRegularExpression(pattern: "^(always )?(allow|approve|authori[sz]e|grant)\\b|^yes\\b.*\\b(allow|approve|run|proceed|don.t ask)|\\b(bypass|skip|auto.?approve)\\b.*(permission|approv)|^(auto.?approve|full access|bypass permissions)\\b|^(immer )?(erlauben|zulassen|genehmigen)\\b", options: [.caseInsensitive])
  static func answersAgent(_ s: String?) -> Bool { guard let s = s?.trimmingCharacters(in: CharacterSet.alphanumerics.inverted) else { return false }; return answers.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
  /// A password that is shown in clear, a card number or a one-time code is as secret as a hidden one.
  static func secretName(_ parts: [String?]) -> Bool {
    if !hideSecrets { return false }; let s = parts.compactMap { $0 }.joined(separator: " ").lowercased(); if s.isEmpty { return false }
    if ["password", "passwort", "kennwort", "passcode", "passphrase", "mot de passe", "security code", "sicherheitscode", "card number", "kartennummer", "numéro de carte", "numero di carta", "one-time code", "one time code", "einmalcode", "verification code", "bestätigungscode", "code de vérification", "recovery code", "secret key", "api key"].contains(where: { s.contains($0) }) { return true }
    return s.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).contains { ["pin", "tan", "cvc", "cvv", "otp", "2fa"].contains($0) }
  }
  static func access(_ a: NSRunningApplication) -> String {
    let id = (a.bundleIdentifier ?? "").lowercased(), name = (a.localizedName ?? "").lowercased()
    if allow.contains(where: { id.hasPrefix($0) }) { return "full" }
    if blockedText(name) || blockedText(id) || none.contains(where: { id.hasPrefix($0) }) { return "none" }
    if look.contains(where: { id.hasPrefix($0) }) { return "look" }
    return "full"
  }
}
func running(_ pid: pid_t) throws -> NSRunningApplication {
  guard let a = NSRunningApplication(processIdentifier: pid) else { throw Fail("APP_NOT_RUNNING", "no running app has process \(pid)") }
  return a
}
func allowed(_ pid: pid_t, write: Bool) throws {
  let a = try running(pid), x = Policy.access(a)
  if x == "none" { throw Fail("APP_BLOCKED", "\(a.localizedName ?? "This app") is closed for agents by the owner's rule") }
  if write && x == "look" { throw Fail("APP_LOOK_ONLY", "\(a.localizedName ?? "This app") is read only for agents, by the owner's setting") }
}

// MARK: Accessibility
func attr(_ e: AXUIElement, _ n: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil }
func str(_ v: Any?) -> String? {
  if let s = v as? String { return s.isEmpty ? nil : s }
  if let s = v as? NSAttributedString { return s.string.isEmpty ? nil : s.string }
  if let n = v as? NSNumber { return n.stringValue }
  if let u = v as? URL { return u.absoluteString }
  return nil
}
func element(_ v: CFTypeRef?) -> AXUIElement? { guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }; return (v as! AXUIElement) }
func elements(_ v: CFTypeRef?) -> [AXUIElement] { (v as? [AnyObject] ?? []).compactMap { element($0) } }
func point(_ v: Any?) -> CGPoint? {
  guard let v = v as CFTypeRef?, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  var p = CGPoint.zero; return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}
func size(_ v: Any?) -> CGSize? {
  guard let v = v as CFTypeRef?, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  var s = CGSize.zero; return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}
func frame(_ e: AXUIElement) -> CGRect? { guard let p = point(attr(e, "AXPosition")), let s = size(attr(e, "AXSize")) else { return nil }; return CGRect(origin: p, size: s) }

/// The same element keeps the same number for as long as this process runs, so a later call can name it.
final class Refs {
  private struct Key: Hashable { let e: AXUIElement
    static func == (a: Key, b: Key) -> Bool { CFEqual(a.e, b.e) }
    func hash(into h: inout Hasher) { h.combine(CFHash(e)) } }
  struct Print { var own: String, row: Int, lock: String }        // what it showed, the table row around it, why it must not be touched
  private var ids: [Key: Int] = [:], els: [Int: AXUIElement] = [:], next = 1, prints: [Int: Print] = [:], rows: [Int: [String]] = [:], toldPrints: [Int: String] = [:], toldRows: [Int: [String]] = [:]; private let lock = NSLock()
  func saw(_ i: Int, _ p: Print) { lock.lock(); prints[i] = p; lock.unlock() }
  func saw(row i: Int, _ t: [String]) { lock.lock(); rows[i] = t; lock.unlock() }
  func block(_ i: Int, _ why: String) { lock.lock(); prints[i, default: Print(own: "", row: 0, lock: "")].lock = why; lock.unlock() }
  /// These numbers went to an agent. When it uses one, the element must still show what the agent saw then, not what a later look saw.
  func told(_ l: [Int]) { lock.lock(); if toldPrints.count > 40000 { toldPrints.removeAll(); toldRows.removeAll() }; for i in l { if let p = prints[i] { toldPrints[i] = p.own; toldRows[i] = rows[i] ?? rows[p.row] } }; lock.unlock() }
  func print(_ i: Int, told: Bool) -> (Print?, [String]?) { lock.lock(); defer { lock.unlock() }; guard var p = prints[i] else { return (nil, nil) }
    if told { if let t = toldPrints[i] { p.own = t }; return (p, toldRows[i]) }; return (p, rows[i] ?? rows[p.row]) }
  func id(_ e: AXUIElement) -> Int {
    lock.lock(); defer { lock.unlock() }
    if let i = ids[Key(e: e)] { return i }
    if els.count > 40000 { ids.removeAll(); els.removeAll(); prints.removeAll(); rows.removeAll() }
    let i = next; next += 1; ids[Key(e: e)] = i; els[i] = e; return i
  }
  func get(_ i: Int) throws -> AXUIElement { lock.lock(); defer { lock.unlock() }; guard let e = els[i] else { throw Fail("STALE_REF", "element \(i) is unknown; look again") }; return e }
}
let refs = Refs()
var apps: [pid_t: AXUIElement] = [:]; let appsLock = NSLock()
var woken: [pid_t: Double] = [:]
func appElement(_ pid: pid_t) -> AXUIElement {
  appsLock.lock(); defer { appsLock.unlock() }
  if let a = apps[pid] { return a }
  let a = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(a, 1.5); apps[pid] = a
  // Chromium and Electron build their tree only when a reader asks for it.
  let path = NSRunningApplication(processIdentifier: pid)?.bundleURL?.path ?? ""
  let fw = (try? FileManager.default.contentsOfDirectory(atPath: path + "/Contents/Frameworks")) ?? []
  if fw.contains(where: { $0.hasPrefix("Electron Framework") }) { AXUIElementSetAttributeValue(a, "AXManualAccessibility" as CFString, kCFBooleanTrue); woken[pid] = now() }
  else if fw.contains(where: { $0.contains("Chrome Framework") || $0.contains("Chromium Framework") || $0.contains("Brave") || $0.contains("lite Framework") }) || path.contains("Chrome Apps") {
    AXUIElementSetAttributeValue(a, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue); woken[pid] = now() }
  return a
}
// macOS lists only the windows of the space that the owner is looking at. A window elsewhere, for example behind a full-screen app,
// is reached through its accessibility token, the way window switchers do it. If Apple removes this, only such windows disappear.
@_silgen_name("_AXUIElementCreateWithRemoteToken") func axFromToken(_ d: CFData) -> Unmanaged<AXUIElement>?
@_silgen_name("_AXUIElementGetWindow") func axWindowNumber(_ e: AXUIElement, _ w: UnsafeMutablePointer<CGWindowID>) -> AXError
func windowNumber(_ e: AXUIElement) -> CGWindowID { var w = CGWindowID(0); return axWindowNumber(e, &w) == .success ? w : 0 }
final class Elsewhere {
  private var known: [pid_t: [CGWindowID: AXUIElement]] = [:], cursor: [pid_t: UInt64] = [:], given: [pid_t: Set<CGWindowID>] = [:]; private let lock = NSLock()
  func find(_ pid: pid_t, besides have: Set<CGWindowID>) -> [AXUIElement] {
    let list = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [J] ?? []).filter { w in
      guard w["kCGWindowOwnerPID"] as? Int == Int(pid), w["kCGWindowLayer"] as? Int == 0, (w["kCGWindowAlpha"] as? Double ?? 1) > 0, let b = w["kCGWindowBounds"] as? J else { return false }
      return (b["Width"] as? Double ?? 0) > 120 && (b["Height"] as? Double ?? 0) > 80 }
    let ids = list.compactMap { ($0["kCGWindowNumber"] as? Int).map { CGWindowID($0) } }, missing = Set(ids).subtracting(have)
    let titled = Set(list.filter { !(($0["kCGWindowName"] as? String) ?? "").isEmpty }.compactMap { ($0["kCGWindowNumber"] as? Int).map { CGWindowID($0) } })
    lock.lock(); defer { lock.unlock() }
    known[pid] = (known[pid] ?? [:]).filter { missing.contains($0.key) && str(attr($0.value, "AXRole")) == "AXWindow" }
    // Many apps keep invisible helper windows without a title. Look for those only while nothing else is known.
    var open = missing.subtracting(known[pid]!.keys); if !have.isEmpty || !known[pid]!.isEmpty { open.formIntersection(titled) }
    if open != given[pid] { cursor[pid] = 0; given[pid] = open }      // Something new is missing: search from the start again.
    let end = now() + 0.7; var i = cursor[pid] ?? 0
    while !open.isEmpty, open.contains(where: { titled.contains($0) }) || known[pid]!.isEmpty, i < 60000, now() < end {
      var d = Data(count: 20); d.withUnsafeMutableBytes { b in b.storeBytes(of: pid, toByteOffset: 0, as: Int32.self); b.storeBytes(of: 0x636f636f, toByteOffset: 8, as: Int32.self); b.storeBytes(of: i, toByteOffset: 12, as: UInt64.self) }
      if let e = axFromToken(d as CFData)?.takeRetainedValue(), str(attr(e, "AXRole")) == "AXWindow" { let w = windowNumber(e); if open.contains(w) { known[pid]![w] = e; open.remove(w); given[pid] = open } }
      i += 1
    }
    cursor[pid] = i; return ids.compactMap { known[pid]![$0] }
  }
}
let elsewhere = Elsewhere()
func windows(_ pid: pid_t) -> [AXUIElement] {
  let a = appElement(pid); var w = elements(attr(a, "AXWindows")).filter { str(attr($0, "AXRole")) == "AXWindow" }
  for n in ["AXMainWindow", "AXFocusedWindow"] { if let f = element(attr(a, n)), str(attr(f, "AXRole")) == "AXWindow" { w.removeAll { CFEqual($0, f) }; w.insert(f, at: 0) } }
  return w + elsewhere.find(pid, besides: Set(w.map(windowNumber)))
}
let FETCH = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXEnabled", "AXFocused", "AXSelected", "AXPosition", "AXSize", "AXPlaceholderValue", "AXHelp", "AXExpanded", "AXTitleUIElement", "AXChildren"]
let TABLES: Set<String> = ["AXTable", "AXOutline"]
func tree(_ q: J) throws -> J {
  let pid = pid_t(q["pid"] as? Int ?? 0); try allowed(pid, write: false)
  guard AXIsProcessTrusted() else { throw Fail("NO_ACCESSIBILITY", "Commander's Node.js needs Accessibility in System Settings > Privacy & Security") }
  let started = now(), app = appElement(pid), all = q["root"] == nil ? windows(pid) : [], budget = (q["budgetMs"] as? Double ?? 1500) / 1000, limit = q["limit"] as? Int ?? 3000
  let visible = q["visible"] as? Bool ?? true
  var win: AXUIElement? = all.first
  if let t = (q["window"] as? String)?.lowercased(), !t.isEmpty {
    win = all.first { (str(attr($0, "AXTitle")) ?? "").lowercased().contains(t) }
    if win == nil { throw Fail("WINDOW_NOT_FOUND", "open windows: " + all.compactMap { str(attr($0, "AXTitle")) }.joined(separator: " | ")) }
  }
  var nodes: [J] = [], truncated = false, blocked = 0, bare = false
  let agent = (try? running(pid)).map { Policy.agentApp($0) } == true ? "AGENT" : ""
  let terminal = ["com.apple.terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp", "net.kovidgoyal.kitty"].contains { ((try? running(pid).bundleIdentifier) ?? "").lowercased().hasPrefix($0) }   // the last lines matter there
  func hide(_ n: inout J, _ id: Int) { blocked += 1; n["n"] = "(blocked)"; for k in ["d", "v", "u", "h", "ph", "l"] { n[k] = nil }; refs.block(id, "BLOCKED") }
  func walk(_ e: AXUIElement, _ parent: Int, _ clip: CGRect, _ depth: Int, _ row: Int = 0, _ held: String = "") {
    if nodes.count >= limit || now() - started > budget || depth > 80 { truncated = true; return }
    var raw: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(e, FETCH as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success, let v = raw as? [Any] else { return }
    func at(_ i: Int) -> Any? { let x = v[i] as CFTypeRef; if CFGetTypeID(x) == AXValueGetTypeID(), AXValueGetType(x as! AXValue) == .axError { return nil }; return x is NSNull ? nil : x }
    let role = str(at(0)) ?? "", sub = str(at(1)), id = refs.id(e)
    var box: CGRect?; if let p = point(at(8)), let s = size(at(9)) { box = CGRect(origin: p, size: s) }
    if visible, depth > 0, let b = box, b.width > 0, b.height > 0, !b.intersects(clip) { return }
    var n: J = ["i": id, "p": parent, "r": role]
    if let sub = sub { n["s"] = sub }
    if let t = str(at(2)) { n["n"] = String(t.prefix(300)) }
    if let t = str(at(3)) { n["d"] = String(t.prefix(300)) }
    if sub == "AXSecureTextField" { n["v"] = "(hidden)" } else if let t = str(at(4)) { n["v"] = role != "AXTextArea" ? String(t.prefix(400)) : Policy.lines(terminal ? String(t.suffix(1500)) : String(t.prefix(400))); if terminal { n["end"] = true }; if t.count > 400 { n["len"] = t.count } }
    if (at(5) as? Bool) == false { n["off"] = true }
    if (at(6) as? Bool) == true { n["fo"] = true }
    if (at(7) as? Bool) == true { n["se"] = true }
    if let t = str(at(10)) { n["ph"] = t }
    if let t = str(at(11)) { n["h"] = String(t.prefix(120)) }
    if let x = at(12) as? Bool { n["ex"] = x }
    if let l = element(at(13) as CFTypeRef?), let t = str(attr(l, "AXValue")) ?? str(attr(l, "AXTitle")) { n["l"] = String(t.prefix(200)) }
    if role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox", sub != "AXSecureTextField", Policy.secretName([n["n"], n["d"], n["ph"], n["l"]].map { $0 as? String }) {
      if !((n["v"] as? String) ?? "").isEmpty { bare = true }; n["s"] = "AXSecureTextField"; n["v"] = "(hidden)"; n["len"] = nil }
    var held = held
    refs.saw(id, Refs.Print(own: shows(role, n["n"] as? String, n["d"] as? String, n["v"] as? String), row: row, lock: held))
    if let b = box { n["f"] = [Int(b.minX), Int(b.minY), Int(b.width), Int(b.height)] }
    if role == "AXWebArea" {
      let u = str(attr(e, "AXURL")); if let u = u { n["u"] = String(u.prefix(300)) }
      if Policy.blockedText(u) { hide(&n, id); n["n"] = "blocked page"; nodes.append(n); return }
      if Policy.agentPage(u) { held = "AGENT" }
    }
    // Private words are private wherever they stand: a mail in a list, a browser tab, a line in a document.
    if ["n", "d", "v", "l", "h"].contains(where: { Policy.blockedText(n[$0] as? String) }) { hide(&n, id); nodes.append(n); return }
    let place = nodes.count, was = blocked, isRow = role == "AXRow" || role == "AXOutlineRow"
    if TABLES.contains(role) { var c: CFIndex = 0; if AXUIElementGetAttributeValueCount(e, "AXRows" as CFString, &c) == .success { n["rows"] = c } }
    nodes.append(n)
    var kids = elements(at(14) as CFTypeRef?)
    if visible, TABLES.contains(role) {
      // Columns repeat the cells of the rows. A long table is read by its visible rows only.
      let rows = elements(attr(e, "AXVisibleRows")), head = element(attr(e, "AXHeader")).map { [$0] } ?? []; if !rows.isEmpty { kids = head + rows }
    } else if visible, role == "AXList", kids.count > 200 { let some = elements(attr(e, "AXVisibleChildren")); if !some.isEmpty { kids = some } }
    let inner = (role == "AXScrollArea" || role == "AXWebArea") ? (box.map { clip.intersection($0) } ?? clip) : clip
    for k in kids { walk(k, id, inner.isNull ? clip : inner, depth + 1, isRow ? id : row, held) }
    if isRow {
      if blocked > was { nodes.removeSubrange((place + 1)...); hide(&n, id); nodes[place] = n; return }
      refs.saw(row: id, nodes[(place + 1)...].lazy.filter { $0["r"] as? String == "AXStaticText" }.compactMap { ($0["v"] ?? $0["n"] ?? $0["d"]) as? String }.prefix(3).map { String($0.prefix(200)) })
    }
  }
  defer { if q["root"] == nil { seen.note(pid, q["window"] as? String, blocked > 0 || bare) } }
  let titles: [J] = all.map { ["title": str(attr($0, "AXTitle")) ?? "", "minimized": (attr($0, "AXMinimized") as? Bool) ?? false] }
  if let r = q["root"] as? Int {                          // Only one part, for example the list that a button just opened.
    let e = try refs.get(r); try allowed(pidOf(e), write: false); walk(e, 0, .infinite, 0, 0, agent)
    return ["pid": Int(pid), "windows": [], "nodes": nodes, "truncated": truncated, "ms": Int((now() - started) * 1000), "seq": changes.count(pid)]
  }
  if let w = win {
    let title = str(attr(w, "AXTitle"))
    if Policy.blockedText(title) { blocked += 1; throw Fail("APP_BLOCKED", "the owner closed this window for agents") }
    walk(w, 0, frame(w) ?? .infinite, 0, 0, agent)
  }
  // Open context menus hang below the application, not below a window.
  for k in elements(attr(app, "AXChildren")) where str(attr(k, "AXRole")) == "AXMenu" { walk(k, 0, .infinite, 0, 0, agent) }
  return ["pid": Int(pid), "windows": titles.filter { !Policy.blockedText($0["title"] as? String) }, "nodes": nodes, "truncated": truncated, "ms": Int((now() - started) * 1000), "seq": changes.count(pid), "waking": now() - wokenAt(pid) < 5]
}
/// Whether the last look at a window met something private. Decides if a picture of it may be taken.
final class Seen { private let lock = NSLock(); private var last: [pid_t: (Double, String, Bool)] = [:]
  func note(_ p: pid_t, _ w: String?, _ b: Bool) { lock.lock(); last[p] = (now(), w ?? "", b); lock.unlock() }
  func get(_ p: pid_t, _ w: String?) -> Bool? { lock.lock(); defer { lock.unlock() }; guard let l = last[p], now() - l.0 < 1.5, l.1 == w ?? "" else { return nil }; return l.2 } }
let seen = Seen()
func wokenAt(_ p: pid_t) -> Double { appsLock.lock(); defer { appsLock.unlock() }; return woken[p] ?? -99 }
func shows(_ role: String, _ n: String?, _ d: String?, _ v: String?) -> String { role == "AXStaticText" ? String((v ?? n ?? d ?? "").prefix(200)) : "\((n ?? "").prefix(200))|\((d ?? "").prefix(200))" }
/// The page around an element: private pages stay closed, and pages of agents can only be read.
func pageLock(_ e: AXUIElement) -> (web: Bool, lock: String) {
  var x: AXUIElement? = e
  for _ in 0..<60 { guard let c = x, let r = str(attr(c, "AXRole")), r != "AXWindow", r != "AXApplication" else { break }
    if r == "AXWebArea" { let u = str(attr(c, "AXURL")); if Policy.blockedText(u) { return (true, "BLOCKED") }; if Policy.agentPage(u) { return (true, "AGENT") }; if element(attr(c, "AXParent")).map({ str(attr($0, "AXRole")) == "AXWebArea" }) != true { return (true, "") } }
    x = element(attr(c, "AXParent")) }
  return (false, (try? running(pidOf(e))).map { Policy.agentApp($0) } == true ? "AGENT" : "")
}
func refuse(_ lock: String, _ name: String? = nil) throws {
  if lock == "BLOCKED" { throw Fail("APP_BLOCKED", "the owner closed this for agents") }
  if lock == "AGENT", name.map({ $0.split(separator: "|").contains { Policy.answersAgent(String($0)) } }) == true { throw Fail("OWNERS_ANSWER", "this button answers an AI agent's permission question. Only the owner answers those; everything else here is open") }
}
/// Right before acting: is this still what the look saw? Lists reuse their rows, so the same element can stand for another person a moment later.
func same(_ e: AXUIElement, _ i: Int, told: Bool) throws {
  let (p, row) = refs.print(i, told: told); guard let p = p else { return }; try refuse(p.lock, p.own)
  func changed(_ was: String, _ is_: String) -> Fail { Fail(told ? "CHANGED" : "STALE_REF", "element #\(i) showed \"\(was.trimmingCharacters(in: ["|"]))\" and shows \"\(is_.trimmingCharacters(in: ["|"]))\" now; look again") }
  guard let role = str(attr(e, "AXRole")) else { throw Fail("STALE_REF", "the element is gone; look again") }
  let isRow = role == "AXRow" || role == "AXOutlineRow"
  if !isRow, p.own != "|", !p.own.isEmpty { let t = shows(role, str(attr(e, "AXTitle")), str(attr(e, "AXDescription")), role == "AXStaticText" ? str(attr(e, "AXValue")) : nil); if t != p.own { throw changed(p.own, t) } }
  if let texts = row, !texts.isEmpty, let r = isRow ? e : try? refs.get(p.row) {
    var found: Set<String> = [], left = 60
    func collect(_ x: AXUIElement) { if left <= 0 || texts.allSatisfy({ found.contains($0) }) { return }; left -= 1
      if str(attr(x, "AXRole")) == "AXStaticText" { found.insert(String((str(attr(x, "AXValue")) ?? str(attr(x, "AXTitle")) ?? str(attr(x, "AXDescription")) ?? "").prefix(200))) } else { for k in elements(attr(x, "AXChildren")) { collect(k) } } }
    collect(r); if let gone = texts.first(where: { !found.contains($0) }) { throw changed(gone, found.sorted().prefix(3).joined(separator: ", ")) }
  }
}
/// All rows of a table, also those out of view. Asks for five details per element and not for fifteen, which is three times as fast.
func rowsOf(_ t: AXUIElement, _ budget: Double) -> J {
  let want = ["AXRole", "AXTitle", "AXDescription", "AXValue", "AXChildren", "AXSubrole"] as CFArray, end = now() + budget; var out: [[String]] = [], cut = false
  func pull(_ e: AXUIElement) -> (String, String, [AXUIElement]) { var v: CFArray?; guard AXUIElementCopyMultipleAttributeValues(e, want, AXCopyMultipleAttributeOptions(rawValue: 0), &v) == .success, let a = v as? [Any], a.count == 6 else { return ("", "", []) }
    let role = a[0] as? String ?? "", s = a[5] as? String == "AXSecureTextField" ? "" : ((a[3] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (a[1] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (a[2] as? String) ?? (a[3] as? NSNumber)?.stringValue ?? "")
    return (role, s, elements(a[4] as CFTypeRef?)) }
  func text(_ e: AXUIElement, _ depth: Int) -> [String] { let (_, s, k) = pull(e); if k.isEmpty || depth > 12 { return s.isEmpty ? [] : [s] }; let below = k.flatMap { text($0, depth + 1) }; return below.isEmpty && !s.isEmpty ? [s] : below }
  for r in elements(attr(t, "AXRows")) { if now() > end { cut = true; break }
    let cells = pull(r).2.map { text($0, 0).joined(separator: " ") }; out.append(cells.contains(where: { Policy.blockedText($0) }) ? ["(blocked)"] : cells) }
  var head = element(attr(t, "AXHeader")).map { elements(attr($0, "AXChildren")).map { str(attr($0, "AXTitle")) ?? str(attr($0, "AXValue")) ?? str(attr($0, "AXDescription")) ?? "" } } ?? []; if head.allSatisfy({ $0.isEmpty }) { head = [] }
  return ["rows": out, "head": head, "cut": cut]
}

// MARK: waiting for change
final class Changes {
  private let c = NSCondition(); private var counts: [pid_t: Int] = [:], last: [pid_t: Double] = [:], observers: [pid_t: AXObserver] = [:]
  func note(_ pid: pid_t) { c.lock(); counts[pid, default: 0] += 1; last[pid] = now(); c.broadcast(); c.unlock() }
  func count(_ pid: pid_t) -> Int { watch(pid); c.lock(); defer { c.unlock() }; return counts[pid] ?? 0 }
  func watch(_ pid: pid_t) {
    c.lock(); let have = observers[pid] != nil; c.unlock(); if have { return }
    var o: AXObserver?
    let cb: AXObserverCallback = { _, e, name, ctx in
      let p = pid_t(Int(bitPattern: ctx)); if name as String == "AXMenuOpened" { menus.opened(p, e) } else if name as String == "AXMenuClosed" { menus.closed(p, e) }; changes.note(p) }
    guard AXObserverCreate(pid, cb, &o) == .success, let ob = o else { return }
    let a = appElement(pid)
    for n in ["AXWindowCreated", "AXFocusedWindowChanged", "AXMainWindowChanged", "AXFocusedUIElementChanged", "AXValueChanged", "AXTitleChanged", "AXUIElementDestroyed", "AXCreated", "AXLayoutChanged",
              "AXSheetCreated", "AXMenuOpened", "AXMenuClosed", "AXMenuItemSelected", "AXSelectedChildrenChanged", "AXSelectedRowsChanged", "AXRowCountChanged", "AXSelectedTextChanged", "AXLoadComplete", "AXLiveRegionChanged"] {
      AXObserverAddNotification(ob, a, n as CFString, UnsafeMutableRawPointer(bitPattern: Int(pid)))
    }
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(ob), .defaultMode)
    c.lock(); observers[pid] = ob; c.unlock()
  }
  /// Until something changed after `since` and then stayed quiet for `quiet` seconds, or until the time is over.
  func wait(_ pid: pid_t, since: Int, quiet: Double, timeout: Double) -> (Int, Bool) {
    watch(pid); let end = now() + timeout; c.lock(); defer { c.unlock() }
    while now() < end {
      let n = counts[pid] ?? 0
      if n > since { let rest = (last[pid] ?? 0) + quiet - now(); if rest <= 0 { return (n, true) }; c.wait(until: Date(timeIntervalSinceNow: min(rest, end - now()))) }
      else { c.wait(until: Date(timeIntervalSinceNow: min(0.25, max(0.001, end - now())))) }
    }
    return (counts[pid] ?? 0, (counts[pid] ?? 0) > since)
  }
}
let changes = Changes()

/// An open list or menu holds the keyboard of the whole Mac. One that Commander opened never stays open for longer than three seconds.
final class Menus {
  private let lock = NSLock(); private var open: [pid_t: [AXUIElement]] = [:], ours: [pid_t: Double] = [:]
  func expect(_ pid: pid_t) { changes.watch(pid); lock.lock(); ours[pid] = now(); lock.unlock() }
  func opened(_ pid: pid_t, _ e: AXUIElement) {
    lock.lock(); open[pid, default: []].append(e); let mine = now() - (ours[pid] ?? -99) < 2; lock.unlock()
    if mine { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in if current(pid).map({ CFEqual($0, e) }) ?? false || contains(pid, e) { close(pid) } } }
  }
  func closed(_ pid: pid_t, _ e: AXUIElement) { lock.lock(); open[pid]?.removeAll { CFEqual($0, e) }; lock.unlock() }
  private func contains(_ pid: pid_t, _ e: AXUIElement) -> Bool { lock.lock(); defer { lock.unlock() }; return open[pid]?.contains { CFEqual($0, e) } ?? false }
  func current(_ pid: pid_t) -> AXUIElement? { lock.lock(); defer { lock.unlock() }; return open[pid]?.last }
  func close(_ pid: pid_t) {
    lock.lock(); let all = open[pid] ?? []; open[pid] = []; lock.unlock()
    for m in all.reversed() { AXUIElementSetMessagingTimeout(m, 0.4); AXUIElementPerformAction(m, "AXCancel" as CFString) }
    if !all.isEmpty { pressKey(53, [], pid) }              // Escape, sent to this app alone.
  }
}
let menus = Menus()

/// Many apps jump to the front by themselves, for example when they show a dialog or start. If that follows a background step, the owner's app gets the front back at once.
/// It stays where it is if Commander asked for the front, or if the owner just clicked or used the command key: then it was the owner's own choice.
final class Front {
  private let lock = NSLock(); private var held: [pid_t: Double] = [:], starting: (String, Double) = ("", 0), asked: pid_t = 0, before: pid_t = 0, command = -99.0, had = false, returns: [Double] = []
  func start() {
    before = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [self] n in
      if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { came(a) } }
    // Only the command key is noted, never what is typed.
    NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [self] e in let on = e.modifierFlags.contains(.command); lock.lock(); if on || had { command = now() }; had = on; lock.unlock() }
  }
  func hold(_ pid: pid_t) { lock.lock(); held[pid] = now() + 3; lock.unlock() }
  func hold(bundle: String) { lock.lock(); starting = (bundle, now() + 15); lock.unlock() }
  func ask(_ pid: pid_t) { lock.lock(); asked = pid; lock.unlock() }
  private func ownersChoice() -> Bool { now() - command < 1 || CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown) < 0.8 }
  private func bring(_ b: NSRunningApplication) { AXUIElementSetAttributeValue(appElement(b.processIdentifier), "AXFrontmost" as CFString, kCFBooleanTrue); b.activate(options: []) }
  /// macOS sometimes finishes the jump of the other app after the hand-back. Look again until it holds.
  private func watch(_ p: pid_t, _ b: NSRunningApplication, _ tries: Int) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [self] in
      lock.lock(); let stop = asked == p || before != b.processIdentifier || ownersChoice(); lock.unlock(); if stop || tries == 0 || b.isTerminated { return }
      if (attr(appElement(p), "AXFrontmost") as? Bool) == true { bring(b) }
      watch(p, b, tries - 1) }
  }
  private func came(_ a: NSRunningApplication) {
    let p = a.processIdentifier, t = now(); lock.lock(); defer { lock.unlock() }
    let ours = t < held[p] ?? 0 || (t < starting.1 && a.bundleIdentifier == starting.0)
    returns.removeAll { t - $0 > 5 }
    guard ours, !ownersChoice(), asked != p, before != p, returns.count < 5, let b = NSRunningApplication(processIdentifier: before), !b.isTerminated else { before = p; return }
    returns.append(t); bring(b); watch(p, b, 16)
  }
}
let front = Front()

// MARK: acting without the mouse
func check(_ r: AXError, _ what: String) throws -> Bool {
  switch r {
  case .success: return true
  case .cannotComplete: return false                    // The app was busy, for example with the menu this very press opened.
  case .invalidUIElement: throw Fail("STALE_REF", "the element is gone; look again")
  case .actionUnsupported, .attributeUnsupported, .notImplemented, .noValue: throw Fail("NOT_SUPPORTED", what)
  case .apiDisabled: throw Fail("NO_ACCESSIBILITY", what)
  default: throw Fail("NOT_SUPPORTED", "\(what) (\(r.rawValue))")
  }
}
func pidOf(_ e: AXUIElement) -> pid_t { var p: pid_t = 0; AXUIElementGetPid(e, &p); return p }
func secure(_ e: AXUIElement?) -> Bool {
  guard Policy.hideSecrets, let e = e else { return false }; if str(attr(e, "AXSubrole")) == "AXSecureTextField" { return true }
  guard ["AXTextField", "AXTextArea", "AXComboBox"].contains(str(attr(e, "AXRole")) ?? "") else { return false }
  return Policy.secretName([str(attr(e, "AXTitle")), str(attr(e, "AXDescription")), str(attr(e, "AXPlaceholderValue")), element(attr(e, "AXTitleUIElement")).flatMap { str(attr($0, "AXValue")) ?? str(attr($0, "AXTitle")) }])
}
func focusedIn(_ pid: pid_t) -> AXUIElement? { element(attr(appElement(pid), "AXFocusedUIElement")) }
/// Paste would put the clipboard into a password field.
func noPaste(_ pid: pid_t, _ title: String) throws { if ["paste", "einfügen", "einsetzen", "coller", "incolla"].contains(where: { norm(title).hasPrefix($0) }), secure(focusedIn(pid)) { throw Fail("PASSWORD_FIELD", "password fields are left to the owner") } }
func norm(_ s: String) -> String { s.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces) }
func menuItems(_ e: AXUIElement) -> [AXUIElement] { elements(attr(e, "AXChildren")).flatMap { str(attr($0, "AXRole")) == "AXMenu" ? elements(attr($0, "AXChildren")) : [$0] } }
func menu(_ pid: pid_t, _ path: [String]) throws -> AXUIElement {
  guard let bar = element(attr(appElement(pid), "AXMenuBar")) else { throw Fail("NO_MENU", "the app has no menu bar") }
  var level = elements(attr(bar, "AXChildren")), found: AXUIElement?
  for (k, name) in path.enumerated() {
    let titles = level.map { str(attr($0, "AXTitle")) ?? "" }, w = norm(name)
    guard let i = titles.firstIndex(where: { norm($0) == w }) ?? titles.firstIndex(where: { !w.isEmpty && norm($0).hasPrefix(w) }) else {
      throw Fail("MENU_NOT_FOUND", "no \"\(name)\"; there is: " + titles.filter { !$0.isEmpty }.prefix(40).joined(separator: " | ")) }
    found = level[i]; if k < path.count - 1 { level = menuItems(level[i]) }
  }
  guard let f = found else { throw Fail("MENU_NOT_FOUND", "empty menu path") }
  if (attr(f, "AXEnabled") as? Bool) == false { throw Fail("DISABLED", "the menu item is disabled") }
  return f
}
var shortcuts: [pid_t: (Double, [String: AXUIElement])] = [:]; let shortcutLock = NSLock()
/// A keyboard shortcut is nearly always a menu item. Pressing the item works in the background; a key press needs the front.
func shortcut(_ pid: pid_t, _ mods: Int, _ char: String) -> AXUIElement? {
  shortcutLock.lock(); defer { shortcutLock.unlock() }
  if let (t, m) = shortcuts[pid], now() - t < 60 { return m["\(mods)\(char)"] }
  var map: [String: AXUIElement] = [:]
  func scan(_ items: [AXUIElement], _ depth: Int) { for i in items {
    if let c = str(attr(i, "AXMenuItemCmdChar")) { map["\(attr(i, "AXMenuItemCmdModifiers") as? Int ?? 0)\(c.lowercased())"] = map["\(attr(i, "AXMenuItemCmdModifiers") as? Int ?? 0)\(c.lowercased())"] ?? i }
    if depth < 3 { scan(menuItems(i), depth + 1) } } }
  if let bar = element(attr(appElement(pid), "AXMenuBar")) { scan(Array(elements(attr(bar, "AXChildren")).dropFirst()), 0) }
  shortcuts[pid] = (now(), map); return map["\(mods)\(char)"]
}

// MARK: keyboard and mouse
var keyCodes: [String: CGKeyCode] = [:]
func loadLayout() {                                      // The owner's own layout decides where a letter is.
  keyCodes = ["return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53, "forwarddelete": 117, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111]
  guard let src = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(), let p = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData) else { return }
  let data = Unmanaged<CFData>.fromOpaque(p).takeUnretainedValue() as Data
  data.withUnsafeBytes { b in
    let layout = b.bindMemory(to: UCKeyboardLayout.self).baseAddress!
    for code in 0..<UInt16(50) { var dead: UInt32 = 0, n = 0, chars = [UniChar](repeating: 0, count: 4)
      if UCKeyTranslate(layout, code, UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &n, &chars) == noErr, n > 0 {
        let s = String(utf16CodeUnits: chars, count: n).lowercased(); if keyCodes[s] == nil, !s.trimmingCharacters(in: .controlCharacters).isEmpty { keyCodes[s] = code } } }
  }
}
let source = CGEventSource(stateID: .privateState)
func post(_ e: CGEvent?, _ pid: pid_t?) { guard let e = e else { return }; if let p = pid { e.postToPid(p) } else { e.post(tap: .cgSessionEventTap) } }
/// Opening a drop-down list, using the real keys or mouse, or changing the front app takes the keyboard from the owner for a moment.
/// That may happen only while the owner's own hands are off, whatever an agent asks for.
func handsOff() throws { let i = userIdle(); if i < 1.2 { throw Fail("USER_ACTIVE", "the owner is typing or moving the mouse") } }
func userIdle() -> Double { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!) }
func typeText(_ t: String, _ pid: pid_t?, soft: Bool = false) {
  if soft, t.contains("\n") { for (k, l) in t.components(separatedBy: "\n").enumerated() { if k > 0 { pressKey(36, .maskShift, pid); usleep(8000) }; if !l.isEmpty { typeText(l, pid) } }; return }
  let u = Array(t.utf16); var i = 0
  while i < u.count { let n = min(18, u.count - i); var part = Array(u[i..<(i + n)])
    if part == [10] { part = [13] }
    for down in [true, false] { let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down); e?.flags = []; e?.keyboardSetUnicodeString(stringLength: part.count, unicodeString: part); post(e, pid) }
    i += n; usleep(4000) }
}
func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags, _ pid: pid_t?) {
  for down in [true, false] { let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down); e?.flags = flags; post(e, pid); usleep(3000) }
}
/// While spaces slide or windows move, a point on the screen can belong to another app. A click goes out only when the point is really ours.
func mustOwn(_ pid: pid_t, _ p: CGPoint) throws {
  let end = now() + 2; var same = 0
  while true {
    var e: AXUIElement?; let hit = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &e) == .success && e.map(pidOf) == pid
    let top = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [J] ?? []).first { w in
      guard w["kCGWindowLayer"] as? Int == 0, (w["kCGWindowAlpha"] as? Double ?? 1) > 0, let b = w["kCGWindowBounds"] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return false }; return r.contains(p) }
    same = top?["kCGWindowOwnerPID"] as? Int == Int(pid) && (hit || e == nil) ? same + 1 : 0
    if same >= 3 { return }; if now() > end { throw Fail("COVERED", "another window lies over this place; nothing was clicked") }
    usleep(40000)
  }
}
func mouse(_ q: J, _ pid: pid_t?) {
  let p = CGPoint(x: q["x"] as? Double ?? 0, y: q["y"] as? Double ?? 0), kind = q["kind"] as? String ?? "click", right = kind == "right"
  let d: CGEventType = right ? .rightMouseDown : .leftMouseDown, u: CGEventType = right ? .rightMouseUp : .leftMouseUp, b: CGMouseButton = right ? .right : .left
  func ev(_ t: CGEventType, _ at: CGPoint, _ n: Int64 = 1) { let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: at, mouseButton: b); e?.setIntegerValueField(.mouseEventClickState, value: n); post(e, pid); usleep(8000) }
  if kind == "scroll" { let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-(q["dy"] as? Double ?? 0)), wheel2: Int32(-(q["dx"] as? Double ?? 0)), wheel3: 0); e?.location = p; post(e, pid); return }
  ev(.mouseMoved, p); ev(d, p)
  if kind == "drag" { let t = CGPoint(x: q["x2"] as? Double ?? 0, y: q["y2"] as? Double ?? 0); for k in 1...12 { let f = CGFloat(k) / 12; ev(.leftMouseDragged, CGPoint(x: p.x + (t.x - p.x) * f, y: p.y + (t.y - p.y) * f)) }; ev(u, t); return }
  ev(u, p); if kind == "double" { ev(d, p, 2); ev(u, p, 2) }
}

// MARK: pixels
func capture(_ pid: pid_t, _ title: String?, _ maxWidth: Double) throws -> (CGImage, CGRect) {
  guard CGPreflightScreenCaptureAccess() else { throw Fail("NO_SCREEN_ACCESS", "Commander's Node.js needs Screen Recording in System Settings > Privacy & Security") }
  // A picture cannot leave out one row. If the window shows anything private, there is no picture.
  if Policy.privacy, seen.get(pid, title) == nil { _ = try tree(["pid": Int(pid), "window": title ?? "", "budgetMs": 700.0]); }
  if Policy.privacy, seen.get(pid, title) == true { throw Fail("APP_BLOCKED", "a part of this window is private, so there is no picture of it; read it as text") }
  let target = windows(pid).first { w in title == nil || (str(attr(w, "AXTitle")) ?? "").lowercased().contains(title!.lowercased()) }
  let want = target.flatMap { frame($0) }, done = DispatchSemaphore(value: 0); var out: Result<(CGImage, CGRect), Error> = .failure(Fail("CAPTURE_TIMEOUT"))
  Task {
    do {
      let all = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false).windows.filter { $0.owningApplication?.processID == pid && $0.frame.width > 40 && $0.frame.height > 40 }
      func far(_ r: CGRect) -> Double { guard let w = want else { return -Double(r.width * r.height) }; return abs(r.minX - w.minX) + abs(r.minY - w.minY) + abs(r.width - w.width) + abs(r.height - w.height) }
      guard let w = all.min(by: { far($0.frame) < far($1.frame) }) else { throw Fail("NO_WINDOW", "the app has no window to capture") }
      if Policy.blockedText(w.title) { throw Fail("APP_BLOCKED", "the owner closed this window for agents") }
      let c = SCStreamConfiguration(), s = min(2, maxWidth / Double(w.frame.width)); c.width = Int(Double(w.frame.width) * s); c.height = Int(Double(w.frame.height) * s); c.showsCursor = false; c.ignoreShadowsSingleWindow = true
      out = .success((try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: c), w.frame))
    } catch { out = .failure(error) }
    done.signal()
  }
  _ = done.wait(timeout: .now() + 6); return try out.get()
}
func jpeg(_ i: CGImage, _ q: Double) -> Data {
  let d = NSMutableData(); if let t = CGImageDestinationCreateWithData(d, UTType.jpeg.identifier as CFString, 1, nil) { CGImageDestinationAddImage(t, i, [kCGImageDestinationLossyCompressionQuality: q] as CFDictionary); CGImageDestinationFinalize(t) }
  return d as Data
}
func readText(_ i: CGImage, _ box: CGRect, fast: Bool) throws -> [J] {
  let r = VNRecognizeTextRequest(); r.recognitionLevel = fast ? .fast : .accurate; r.usesLanguageCorrection = false; if !fast { r.recognitionLanguages = ["en-US", "de-DE"] }
  try VNImageRequestHandler(cgImage: i).perform([r])
  return (r.results ?? []).compactMap { o in guard let t = o.topCandidates(1).first, t.confidence > 0.3 else { return nil }; let b = o.boundingBox
    return ["t": t.string, "f": [Int(box.minX + b.minX * box.width), Int(box.minY + (1 - b.maxY) * box.height), Int(b.width * box.width), Int(b.height * box.height)]] }
}

// MARK: the owner's sign and Stop button
final class Sign: NSObject {
  private var item: NSStatusItem?, hide: Timer?; private let lock = NSLock(); private var epoch = 0, until = 0.0, held = 0.0
  private var file: String { path + ".paused" }
  override init() { super.init(); if let s = try? String(contentsOfFile: file, encoding: .utf8), let t = Double(s) { until = now() + t - Date().timeIntervalSince1970 } }
  /// After Stop, agents wait two minutes or until the owner allows it again. Otherwise the next call would simply go on.
  func check() throws { lock.lock(); defer { lock.unlock() }
    if now() < until { throw Fail("PAUSED_BY_OWNER", "the owner paused computer use from the menu bar") }
    if now() < held { throw Fail("STOPPED_BY_OWNER", "the owner pressed Stop. Ask in the chat before you go on; possible again in \(Int(held - now()) + 1) seconds") } }
  var stops: Int { lock.lock(); defer { lock.unlock() }; return epoch }
  var paused: Bool { lock.lock(); defer { lock.unlock() }; return now() < until }
  func show(_ text: String) { DispatchQueue.main.async { [self] in
    if item == nil { item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength); let m = NSMenu()
      for (t, s) in [("Stop (holds for two minutes)", #selector(stop)), ("No computer use for one hour", #selector(pause)), ("Allow computer use again", #selector(resume))] { let i = NSMenuItem(title: t, action: s, keyEquivalent: ""); i.target = self; m.addItem(i) }
      item?.menu = m }
    item?.button?.title = "● " + text; hide?.invalidate(); hide = Timer.scheduledTimer(withTimeInterval: 6, repeats: false) { [self] _ in if !paused, let i = item { NSStatusBar.system.removeStatusItem(i); item = nil } }
  } }
  @objc func stop() { lock.lock(); epoch += 1; held = now() + 120; lock.unlock(); keep(120); show("Commander stopped") }
  @objc func pause() { lock.lock(); epoch += 1; until = now() + 3600; lock.unlock(); keep(3600); show("Commander is paused") }
  private func keep(_ s: Double) { try? String(Date().timeIntervalSince1970 + s).write(toFile: file, atomically: true, encoding: .utf8) }
  /// Only the owner's own hand gives the right back, not a program that presses this item.
  @objc func resume() { guard [CGEventType.leftMouseUp, .keyDown].contains(where: { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < 1.5 }) else { return }; lock.lock(); until = 0; held = 0; lock.unlock(); unlink(file); show("Commander may go on") }
}
let sign = Sign()

/// The owner's yes, asked for on this Mac. Only a click of the real mouse or trackpad counts: a click that a program makes carries the number of that program.
final class Ask: NSObject {
  private let turn = NSLock(); private var panel: NSPanel?, answer = "", done = DispatchSemaphore(value: 0), shown = 0.0
  func ask(_ app: String, _ window: String, _ what: String, _ times: Int, _ timeout: Double) -> String {
    let locked = (CGSessionCopyCurrentDictionary() as? J)?["CGSSessionScreenIsLocked"] as? Bool ?? false
    guard timeout >= 1, !locked, userIdle() < 90 else { return "away" }
    let end = now() + timeout; guard turn.lock(before: Date(timeIntervalSinceNow: timeout)) else { return "none" }; defer { turn.unlock() }
    answer = "none"; done = DispatchSemaphore(value: 0)
    DispatchQueue.main.async { self.open(app, window, what, times) }
    _ = done.wait(timeout: .now() + max(0.1, end - now())); let a = answer
    DispatchQueue.main.async { self.panel?.close(); self.panel = nil }
    return a
  }
  private func open(_ app: String, _ window: String, _ what: String, _ times: Int) {
    let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 400, height: 132), styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
    p.title = "Commander asks"; p.level = .statusBar; p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]; p.hidesOnDeactivate = false; p.becomesKeyOnlyIfNeeded = true; p.isReleasedWhenClosed = false; p.sharingType = .none
    let t = NSTextField(wrappingLabelWithString: "An agent wants to use \(what) in \(app)\(times > 1 ? ", up to \(times) times" : "")."); t.font = .systemFont(ofSize: 13, weight: .semibold); t.frame = NSRect(x: 16, y: 74, width: 368, height: 48); t.maximumNumberOfLines = 3
    let w = NSTextField(labelWithString: window.isEmpty ? "Without an answer nothing happens." : "Window: \(window)"); w.font = .systemFont(ofSize: 11); w.textColor = .secondaryLabelColor; w.lineBreakMode = .byTruncatingTail; w.frame = NSRect(x: 16, y: 52, width: 368, height: 16)
    let v = p.contentView!; v.addSubview(t); v.addSubview(w)
    for (k, (s, a)) in [("Don't allow", #selector(no)), (times > 1 ? "Allow for this run" : "Allow once", #selector(yes))].enumerated() { let b = NSButton(title: s, target: self, action: a); b.frame = NSRect(x: k == 0 ? 110 : 244, y: 10, width: 140, height: 30); b.refusesFirstResponder = true; v.addSubview(b) }
    if let s = NSScreen.main { p.setFrameTopLeftPoint(NSPoint(x: s.visibleFrame.maxX - 416, y: s.visibleFrame.maxY - 12)) }
    shown = now(); panel = p; p.orderFrontRegardless()
  }
  private func real() -> Bool {
    guard now() - shown > 0.7, let e = NSApp.currentEvent, e.type == .leftMouseUp, let c = e.cgEvent else { return false }     // Not before it could be read.
    return c.getIntegerValueField(.eventSourceUnixProcessID) == 0 && c.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue)
  }
  @objc private func yes() { if real() { answer = "yes"; done.signal() } }
  @objc private func no() { if real() { answer = "no"; done.signal() } }
}
let ask = Ask()

// MARK: one app, one agent at a time
final class Locks {
  private let c = NSCondition(); private var owner: [Int: Int] = [:]
  func take(_ key: Int, _ me: Int, _ timeout: Double) -> Bool { let end = Date(timeIntervalSinceNow: timeout); c.lock(); defer { c.unlock() }
    while let o = owner[key], o != me { if !c.wait(until: end) { return false } }; owner[key] = me; return true }
  func free(_ me: Int, _ key: Int? = nil) { c.lock(); owner = owner.filter { !($0.value == me && (key == nil || $0.key == key)) }; c.broadcast(); c.unlock() }
}
let locks = Locks()

// MARK: requests
final class Session { let id: Int; var stops: Int; init(_ i: Int) { id = i; stops = sign.stops } }
func handle(_ q: J, _ s: Session) throws -> J {
  let op = q["op"] as? String ?? "", pid = pid_t(q["pid"] as? Int ?? 0)
  func target() throws -> AXUIElement { let i = q["ref"] as? Int ?? 0, e = try refs.get(i); try allowed(pidOf(e), write: true); if q["action"] as? String != "AXScrollToVisible" { try same(e, i, told: q["told"] as? Bool ?? false) }; return e }
  if ["press", "set", "insert", "focus", "key", "text", "mouse", "menu", "shortcut", "activate", "open", "raise"].contains(op) {
    try sign.check()
    if sign.stops != s.stops { throw Fail("STOPPED_BY_OWNER", "the owner pressed Stop in the menu bar") }
    if op != "open", op != "activate" { front.hold(pid != 0 ? pid : ((try? refs.get(q["ref"] as? Int ?? 0)).map(pidOf) ?? 0)) }
  }
  switch op {
  case "hello": return ["version": 1, "accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "pid": Int(getpid())]
  case "begin": try sign.check(); s.stops = sign.stops
    if pid != 0 { try allowed(pid, write: true); guard locks.take(Int(pid), s.id, (q["timeoutMs"] as? Double ?? 5000) / 1000) else { throw Fail("APP_BUSY", "another agent is using this app") } }
    sign.show("Commander: " + ((try? running(pid).localizedName) ?? "working")); return ["ask": Policy.ask]
  case "told": refs.told(q["refs"] as? [Int] ?? []); return [:]
  case "rows": let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); return rowsOf(e, (q["budgetMs"] as? Double ?? 5000) / 1000)
  case "approve": let a = try running(pid); try allowed(pid, write: true); let w = windows(pid).first.flatMap { str(attr($0, "AXTitle")) } ?? ""
    return ["answer": ask.ask(a.localizedName ?? "an app", Policy.blockedText(w) ? "" : w, q["what"] as? String ?? "a button", q["times"] as? Int ?? 1, (q["timeoutMs"] as? Double ?? 0) / 1000)]
  case "end": front.ask(0); locks.free(s.id); return [:]
  case "apps":
    return ["idle": userIdle(), "apps": NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && Policy.access($0) != "none" }.map { a -> J in
      ["pid": Int(a.processIdentifier), "name": a.localizedName ?? "", "bundle": a.bundleIdentifier ?? "", "front": a.isActive, "hidden": a.isHidden, "access": Policy.access(a)] }]
  case "tree": return try tree(q)
  case "wait": let (n, c) = changes.wait(pid, since: q["since"] as? Int ?? 0, quiet: (q["quietMs"] as? Double ?? 60) / 1000, timeout: (q["timeoutMs"] as? Double ?? 1000) / 1000); return ["seq": n, "changed": c]
  case "idle": return ["idle": userIdle(), "front": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)]
  case "link":                                           // An element that another one points to, for example the default button of a dialog.
    let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); guard let t = element(attr(e, q["attr"] as? String ?? "")) else { return [:] }
    return ["ref": refs.id(t), "name": str(attr(t, "AXTitle")) ?? str(attr(t, "AXDescription")) ?? ""]
  case "focused": try allowed(pid, write: false); guard let e = focusedIn(pid) else { return [:] }
    let (web, lock) = pageLock(e); try refuse(lock)
    return ["ref": refs.id(e), "role": str(attr(e, "AXRole")) ?? "", "sub": str(attr(e, "AXSubrole")) ?? "", "web": web, "name": [str(attr(e, "AXTitle")), str(attr(e, "AXDescription")), str(attr(e, "AXPlaceholderValue"))].compactMap { $0 }.first ?? ""]
  case "actions": let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); var n: CFArray?; AXUIElementCopyActionNames(e, &n); return ["actions": n as? [String] ?? []]
  case "read": let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); if secure(e) { throw Fail("PASSWORD_FIELD", "password fields are never read") }
    if let l = refs.print(q["ref"] as? Int ?? 0, told: false).0?.lock, l == "BLOCKED" { try refuse(l) }
    let t = attr(e, "AXValue") as? String ?? str(attr(e, "AXValue")) ?? str(attr(e, "AXTitle")) ?? ""; let m = q["max"] as? Int ?? 20000, l = Policy.lines(t); return ["text": String(q["end"] as? Bool == true ? l.suffix(m) : l.prefix(m)), "length": t.count]
  case "press": let e = try target(), action = q["action"] as? String ?? "AXPress"
    if action == "AXShowMenu" || ["AXPopUpButton", "AXMenuButton", "AXComboBox"].contains(str(attr(e, "AXRole")) ?? "") { try handsOff(); menus.expect(pidOf(e)) }
    AXUIElementSetMessagingTimeout(e, 0.6); return ["sure": try check(AXUIElementPerformAction(e, action as CFString), "\(action) on this element")]
  case "set": let e = try target(); if secure(e) { throw Fail("PASSWORD_FIELD", "password fields are left to the owner") }
    let a = q["attr"] as? String ?? "AXValue"; guard let v = q["value"] else { throw Fail("BAD_REQUEST", "value") }
    var can = DarwinBoolean(false); AXUIElementIsAttributeSettable(e, a as CFString, &can); if !can.boolValue { throw Fail("NOT_SUPPORTED", "\(a) cannot be set") }
    return ["sure": try check(AXUIElementSetAttributeValue(e, a as CFString, v as CFTypeRef), a), "now": String((str(attr(e, a)) ?? "").prefix(20000))]
  case "focus": let e = try target(); return ["sure": try check(AXUIElementSetAttributeValue(e, "AXFocused" as CFString, kCFBooleanTrue), "focus"), "now": (attr(e, "AXFocused") as? Bool) ?? false]
  case "insert": let e = try target(); if secure(e) { throw Fail("PASSWORD_FIELD", "password fields are left to the owner") }
    if q["all"] as? Bool == true { var r = CFRange(location: 0, length: (str(attr(e, "AXValue")) ?? "").utf16.count); if let v = AXValueCreate(.cfRange, &r) { AXUIElementSetAttributeValue(e, "AXSelectedTextRange" as CFString, v) } }
    return ["sure": try check(AXUIElementSetAttributeValue(e, "AXSelectedText" as CFString, (q["text"] as? String ?? "") as CFString), "insert text"), "now": String((str(attr(e, "AXValue")) ?? "").prefix(20000))]
  case "menu": try allowed(pid, write: true); let e = try menu(pid, q["path"] as? [String] ?? []); try noPaste(pid, str(attr(e, "AXTitle")) ?? ""); return ["sure": try check(AXUIElementPerformAction(e, "AXPress" as CFString), "menu item")]
  case "openMenu": try allowed(pid, write: false); return menus.current(pid).map { ["ref": refs.id($0)] } ?? [:]
  case "closeMenu": try allowed(pid, write: true); menus.close(pid); return [:]
  case "menus": try allowed(pid, write: false); guard let bar = element(attr(appElement(pid), "AXMenuBar")) else { throw Fail("NO_MENU") }
    let top = elements(attr(bar, "AXChildren")), only = (q["name"] as? String).map(norm)
    return ["menus": top.dropFirst().compactMap { m -> J? in let t = str(attr(m, "AXTitle")) ?? ""; if let o = only, norm(t) != o { return nil }; return ["title": t, "items": only == nil ? [] : menuItems(m).compactMap { str(attr($0, "AXTitle")) }] }]
  case "shortcut": try allowed(pid, write: true); guard let e = shortcut(pid, q["mods"] as? Int ?? 0, (q["char"] as? String ?? "").lowercased()) else { throw Fail("NOT_SUPPORTED", "no menu item has this shortcut") }
    let title = str(attr(e, "AXTitle")) ?? ""; if q["dry"] as? Bool == true { return ["title": title] }
    if (attr(e, "AXEnabled") as? Bool) == false { throw Fail("DISABLED", "\(title) is disabled") }; try noPaste(pid, title)
    return ["title": title, "sure": try check(AXUIElementPerformAction(e, "AXPress" as CFString), title)]
  case "key", "text", "mouse":
    // The real keyboard and mouse belong to the owner. They are used only for the app in front, and never into a password field.
    try allowed(pid, write: true); let back = q["background"] as? Bool ?? false
    if !back, NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { throw Fail("NOT_IN_FRONT", "the app is not in front") }
    if op != "mouse", secure(focusedIn(pid)) { throw Fail("PASSWORD_FIELD", "password fields are left to the owner") }
    if op != "mouse", let f = focusedIn(pid) { try refuse(pageLock(f).lock, ["AXButton", "AXMenuItem"].contains(str(attr(f, "AXRole")) ?? "") ? shows("", str(attr(f, "AXTitle")), str(attr(f, "AXDescription")), nil) : nil) }
    var q = q                                              // The element may have moved since the look: aim at where it is now.
    if op == "mouse", let i = q["ref"] as? Int { let e = try refs.get(i); try same(e, i, told: q["told"] as? Bool ?? false); if let b = frame(e), b.width > 0 { q["x"] = Double(b.midX); q["y"] = Double(b.midY) } }
    if op == "mouse" { var h: AXUIElement?; if AXUIElementCopyElementAtPosition(appElement(pid), Float(q["x"] as? Double ?? 0), Float(q["y"] as? Double ?? 0), &h) == .success, let h = h { try refuse(pageLock(h).lock, shows("", str(attr(h, "AXTitle")), str(attr(h, "AXDescription")), nil)) } }
    let to: pid_t? = back ? pid : nil
    if !back { try handsOff() }
    if op == "mouse" { if !back { try mustOwn(pid, CGPoint(x: q["x"] as? Double ?? 0, y: q["y"] as? Double ?? 0)); try handsOff() }; mouse(q, to) } else if op == "text" { typeText(q["text"] as? String ?? "", to, soft: q["soft"] as? Bool ?? false) }
    else { guard let code = keyCodes[(q["key"] as? String ?? "").lowercased()] else { throw Fail("UNKNOWN_KEY", q["key"] as? String ?? "") }
      var f: CGEventFlags = []; for m in q["mods"] as? [String] ?? [] { switch m { case "cmd": f.insert(.maskCommand); case "shift": f.insert(.maskShift); case "alt": f.insert(.maskAlternate); case "ctrl": f.insert(.maskControl); default: throw Fail("UNKNOWN_KEY", m) } }
      pressKey(code, f, to) }
    return [:]
  case "raise": let e = try target(); return ["sure": try check(AXUIElementPerformAction(e, "AXRaise" as CFString), "raise")]
  case "activate": if q["restore"] as? Bool != true { try allowed(pid, write: true); try handsOff(); front.ask(pid) } else { front.ask(0) }; let a = try running(pid); if a.isHidden { a.unhide() }
    AXUIElementSetAttributeValue(appElement(pid), "AXFrontmost" as CFString, kCFBooleanTrue); a.activate(options: [])
    let end = now() + 1.5; while now() < end, NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { usleep(15000) }
    return ["front": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid]
  case "open":
    let c = NSWorkspace.OpenConfiguration(); c.activates = q["front"] as? Bool ?? false; c.addsToRecentItems = false
    let done = DispatchSemaphore(value: 0); var out: Result<pid_t, Error> = .failure(Fail("OPEN_TIMEOUT", "the app did not start in time"))
    let finish: (NSRunningApplication?, Error?) -> Void = { a, e in out = a.map { .success($0.processIdentifier) } ?? .failure(Fail("OPEN_FAILED", e?.localizedDescription ?? "")); done.signal() }
    var appURL: URL?
    if let name = q["app"] as? String { appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name)
      for d in ["/Applications", NSHomeDirectory() + "/Applications", "/System/Applications", "/System/Applications/Utilities", "/System/Library/CoreServices", "/Applications/Utilities"] where appURL == nil {
        let list = (try? FileManager.default.contentsOfDirectory(atPath: d)) ?? []; if let f = list.first(where: { $0.lowercased() == name.lowercased() + ".app" }) { appURL = URL(fileURLWithPath: d + "/" + f) } }
      guard let u = appURL else { throw Fail("APP_NOT_FOUND", name) }
      let id = (Bundle(url: u)?.bundleIdentifier ?? "").lowercased()
      if Policy.blockedText(name) || Policy.none.contains(where: { id.hasPrefix($0) }) { throw Fail("APP_BLOCKED", "\(name) is closed for agents by the owner's rule") } }
    if let t = q["target"] as? String {
      guard let u = t.contains("://") ? URL(string: t) : URL(fileURLWithPath: (t as NSString).expandingTildeInPath) else { throw Fail("BAD_REQUEST", t) }
      guard ["http", "https", "file"].contains(u.scheme?.lowercased() ?? "") else { throw Fail("BAD_REQUEST", "only web addresses and files can be opened") }
      if u.isFileURL, u.pathExtension.lowercased() == "app", let id = Bundle(url: u)?.bundleIdentifier?.lowercased(), Policy.none.contains(where: { id.hasPrefix($0) }) { throw Fail("APP_BLOCKED", "this app is closed for agents by the owner's rule") }
      if Policy.blockedText(u.absoluteString) || Policy.blockedText(u.host(percentEncoded: false)) { throw Fail("APP_BLOCKED", "the owner closed this address for agents") }
      if let a = appURL { NSWorkspace.shared.open([u], withApplicationAt: a, configuration: c, completionHandler: finish) } else { NSWorkspace.shared.open(u, configuration: c, completionHandler: finish) }
    } else if let a = appURL { NSWorkspace.shared.openApplication(at: a, configuration: c, completionHandler: finish) } else { throw Fail("BAD_REQUEST", "app or target") }
    if !c.activates, let id = (appURL ?? (q["target"] as? String).flatMap { t in NSWorkspace.shared.urlForApplication(toOpen: t.contains("://") ? URL(string: t)! : URL(fileURLWithPath: (t as NSString).expandingTildeInPath)) }).flatMap({ Bundle(url: $0)?.bundleIdentifier }) { front.hold(bundle: id) }
    _ = done.wait(timeout: .now() + 12); return ["pid": Int(try out.get())]
  case "shot": try allowed(pid, write: false); let t0 = now(); let (i, b) = try capture(pid, q["window"] as? String, q["maxWidth"] as? Double ?? 1200)
    return ["jpeg": jpeg(i, q["quality"] as? Double ?? 0.6).base64EncodedString(), "f": [Int(b.minX), Int(b.minY), Int(b.width), Int(b.height)], "w": i.width, "h": i.height, "ms": Int((now() - t0) * 1000)]
  case "ocr": try allowed(pid, write: false); let t0 = now(); let (i, b) = try capture(pid, q["window"] as? String, 2400)
    return ["texts": try readText(i, b, fast: q["fast"] as? Bool ?? false), "ms": Int((now() - t0) * 1000)]
  case "quit": DispatchQueue.main.async { bye() }; return [:]
  default: throw Fail("BAD_REQUEST", "unknown operation \(op)")
  }
}

// MARK: socket
if CommandLine.arguments.count > 2 { Policy.load(CommandLine.arguments[2]) }
var lastUse = now(), open_ = 0; let useLock = NSLock()
func bye() { appsLock.lock(); let w = Array(woken.keys); appsLock.unlock(); for p in w { AXUIElementSetAttributeValue(AXUIElementCreateApplication(p), "AXEnhancedUserInterface" as CFString, kCFBooleanFalse) }; unlink(path); exit(0) }
func address() -> sockaddr_un { var a = sockaddr_un(); a.sun_family = sa_family_t(AF_UNIX); let b = Array(path.utf8.prefix(103)); withUnsafeMutableBytes(of: &a.sun_path) { p in for (i, c) in b.enumerated() { p[i] = c } }; return a }
func with<T>(_ a: inout sockaddr_un, _ f: (UnsafePointer<sockaddr>) -> T) -> T { withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { f($0) } } }
let len = socklen_t(MemoryLayout<sockaddr_un>.size); var addr = address()
signal(SIGPIPE, SIG_IGN); signal(SIGTERM) { _ in unlink(path); exit(0) }
let probe = socket(AF_UNIX, SOCK_STREAM, 0); if with(&addr, { connect(probe, $0, len) }) == 0 { exit(0) }; close(probe); unlink(path)
umask(0o077); let server = socket(AF_UNIX, SOCK_STREAM, 0)
guard with(&addr, { bind(server, $0, len) }) == 0, listen(server, 16) == 0 else { FileHandle.standardError.write("cannot listen on \(path)\n".data(using: .utf8)!); exit(2) }
func serve(_ fd: Int32, _ id: Int) {
  let s = Session(id); var buffer = Data(), chunk = [UInt8](repeating: 0, count: 65536)
  defer { locks.free(id); close(fd); useLock.lock(); open_ -= 1; lastUse = now(); useLock.unlock() }
  while true {
    let n = read(fd, &chunk, chunk.count); if n <= 0 { return }
    buffer.append(contentsOf: chunk[0..<n])
    while let nl = buffer.firstIndex(of: 10) {
      let line = buffer.subdata(in: buffer.startIndex..<nl); buffer.removeSubrange(buffer.startIndex...nl)
      let answer: Data = autoreleasepool {
        guard let q = try? JSONSerialization.jsonObject(with: line) as? J else { return Data("{\"ok\":false,\"code\":\"BAD_REQUEST\"}\n".utf8) }
        var r: J; do { r = try handle(q, s); r["ok"] = true } catch let f as Fail { r = ["ok": false, "code": f.code, "error": f.text] } catch { r = ["ok": false, "code": "FAILED", "error": "\(error.localizedDescription)"] }
        r["id"] = q["id"]; return ((try? JSONSerialization.data(withJSONObject: r)) ?? Data("{\"ok\":false,\"code\":\"FAILED\"}".utf8)) + Data([10])
      }
      let sent = answer.withUnsafeBytes { b -> Bool in var o = 0; while o < b.count { let w = write(fd, b.baseAddress! + o, b.count - o); if w <= 0 { return false }; o += w }; return true }
      useLock.lock(); lastUse = now(); useLock.unlock(); if !sent { return }
    }
    if buffer.count > 4_000_000 { return }
  }
}
Thread.detachNewThread {
  var id = 0
  while true { let fd = accept(server, nil, nil); if fd < 0 { continue }
    var uid = uid_t(0), gid = gid_t(0); if getpeereid(fd, &uid, &gid) != 0 || uid != getuid() { close(fd); continue }
    id += 1; let me = id; useLock.lock(); open_ += 1; useLock.unlock(); let t = Thread { serve(fd, me) }; t.stackSize = 8 << 20; t.start() }
}
let ns = NSApplication.shared; ns.setActivationPolicy(.accessory); loadLayout(); front.start()
DistributedNotificationCenter.default().addObserver(forName: NSNotification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String), object: nil, queue: .main) { _ in loadLayout() }
Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in useLock.lock(); let quiet = open_ == 0 && now() - lastUse > 600; useLock.unlock(); if quiet && !sign.paused { bye() } }
print("ready"); fflush(stdout); ns.run()
