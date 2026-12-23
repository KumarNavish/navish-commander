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

// MARK: which apps may be used
struct Policy {
  // Neither read nor touched: secrets, system prompts, remote desktops of other organizations.
  static var none = ["com.apple.keychainaccess", "com.apple.passwords", "com.1password", "com.agilebits", "com.bitwarden", "org.keepassxc", "com.lastpass",
    "com.dashlane", "com.apple.securityagent", "com.apple.localauthentication", "com.apple.coreservices.uiagent", "com.citrix", "com.microsoft.rdc", "com.teamviewer"]
  // Read only: security settings and programs in which a click could approve something for an agent.
  static var look = ["com.apple.systempreferences", "com.paloaltonetworks", "com.cisco", "com.microsoft.wdav", "com.crashplan", "com.code42", "com.anthropic", "com.openai",
    "com.t3tools", "com.google.antigravity", "com.apple.terminal", "com.googlecode.iterm2"]
  static var allow: [String] = []
  static var words = ["mobiliar", "casepath"]          // in an app name, a window title or a web address
  static func load(_ path: String) {
    guard let d = FileManager.default.contents(atPath: path), let j = try? JSONSerialization.jsonObject(with: d) as? J else { return }
    none += (j["block"] as? [String] ?? []).map { $0.lowercased() }; look += (j["lookOnly"] as? [String] ?? []).map { $0.lowercased() }
    allow = (j["allow"] as? [String] ?? []).map { $0.lowercased() }; words += (j["blockWords"] as? [String] ?? []).map { $0.lowercased() }
  }
  static func blockedText(_ s: String?) -> Bool { guard let s = s?.lowercased() else { return false }; return words.contains { s.contains($0) } }
  static func access(_ a: NSRunningApplication) -> String {
    let id = (a.bundleIdentifier ?? "").lowercased(), name = (a.localizedName ?? "").lowercased()
    if blockedText(name) || blockedText(id) || none.contains(where: { id.hasPrefix($0) }) { return "none" }
    if allow.contains(where: { id.hasPrefix($0) }) { return "full" }
    if look.contains(where: { id.hasPrefix($0) }) || ["t3 code", "claude", "chatgpt", "codex", "antigravity"].contains(where: { name.hasPrefix($0) }) { return "look" }
    return "full"
  }
}
func running(_ pid: pid_t) throws -> NSRunningApplication {
  guard let a = NSRunningApplication(processIdentifier: pid) else { throw Fail("APP_NOT_RUNNING", "no running app has process \(pid)") }
  return a
}
func allowed(_ pid: pid_t, write: Bool) throws {
  let a = try running(pid), x = Policy.access(a)
  if x == "none" { throw Fail("APP_BLOCKED", "\(a.localizedName ?? "This app") is on the list of apps that agents never see or use") }
  if write && x == "look" { throw Fail("APP_LOOK_ONLY", "\(a.localizedName ?? "This app") can be read but not operated by agents") }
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
  private var ids: [Key: Int] = [:], els: [Int: AXUIElement] = [:], next = 1; private let lock = NSLock()
  func id(_ e: AXUIElement) -> Int {
    lock.lock(); defer { lock.unlock() }
    if let i = ids[Key(e: e)] { return i }
    if els.count > 40000 { ids.removeAll(); els.removeAll() }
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
  var nodes: [J] = [], truncated = false
  func walk(_ e: AXUIElement, _ parent: Int, _ clip: CGRect, _ depth: Int) {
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
    if sub == "AXSecureTextField" { n["v"] = "(hidden)" } else if let t = str(at(4)) { n["v"] = String(t.prefix(400)); if t.count > 400 { n["len"] = t.count } }
    if (at(5) as? Bool) == false { n["off"] = true }
    if (at(6) as? Bool) == true { n["fo"] = true }
    if (at(7) as? Bool) == true { n["se"] = true }
    if let t = str(at(10)) { n["ph"] = t }
    if let t = str(at(11)) { n["h"] = String(t.prefix(120)) }
    if let x = at(12) as? Bool { n["ex"] = x }
    if let l = element(at(13) as CFTypeRef?), let t = str(attr(l, "AXValue")) ?? str(attr(l, "AXTitle")) { n["l"] = String(t.prefix(200)) }
    if let b = box { n["f"] = [Int(b.minX), Int(b.minY), Int(b.width), Int(b.height)] }
    if role == "AXWebArea" {
      let u = str(attr(e, "AXURL")); if let u = u { n["u"] = String(u.prefix(300)) }
      if Policy.blockedText(u) { n["n"] = "blocked page"; n["v"] = nil; n["d"] = nil; n["u"] = nil; nodes.append(n); return }
    }
    nodes.append(n)
    var kids = elements(at(14) as CFTypeRef?)
    if visible, TABLES.contains(role) {
      // Columns repeat the cells of the rows. A long table is read by its visible rows only.
      let rows = elements(attr(e, "AXVisibleRows")), head = element(attr(e, "AXHeader")).map { [$0] } ?? []; if !rows.isEmpty { kids = head + rows }
    } else if visible, role == "AXList", kids.count > 200 { let some = elements(attr(e, "AXVisibleChildren")); if !some.isEmpty { kids = some } }
    let inner = (role == "AXScrollArea" || role == "AXWebArea") ? (box.map { clip.intersection($0) } ?? clip) : clip
    for k in kids { walk(k, id, inner.isNull ? clip : inner, depth + 1) }
  }
  let titles: [J] = all.map { ["title": str(attr($0, "AXTitle")) ?? "", "minimized": (attr($0, "AXMinimized") as? Bool) ?? false] }
  if let r = q["root"] as? Int {                          // Only one part, for example the list that a button just opened.
    let e = try refs.get(r); try allowed(pidOf(e), write: false); walk(e, 0, .infinite, 0)
    return ["pid": Int(pid), "windows": [], "nodes": nodes, "truncated": truncated, "ms": Int((now() - started) * 1000), "seq": changes.count(pid)]
  }
  if let w = win {
    let title = str(attr(w, "AXTitle"))
    if Policy.blockedText(title) { throw Fail("APP_BLOCKED", "This window belongs to work that agents never see or use") }
    walk(w, 0, frame(w) ?? .infinite, 0)
  }
  // Open context menus hang below the application, not below a window.
  for k in elements(attr(app, "AXChildren")) where str(attr(k, "AXRole")) == "AXMenu" { walk(k, 0, .infinite, 0) }
  return ["pid": Int(pid), "windows": titles.filter { !Policy.blockedText($0["title"] as? String) }, "nodes": nodes, "truncated": truncated, "ms": Int((now() - started) * 1000), "seq": changes.count(pid), "waking": now() - (woken[pid] ?? -99) < 5]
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
func secure(_ e: AXUIElement?) -> Bool { guard let e = e else { return false }; return str(attr(e, "AXSubrole")) == "AXSecureTextField" }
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
func typeText(_ t: String, _ pid: pid_t?) {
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
  let target = windows(pid).first { w in title == nil || (str(attr(w, "AXTitle")) ?? "").lowercased().contains(title!.lowercased()) }
  let want = target.flatMap { frame($0) }, done = DispatchSemaphore(value: 0); var out: Result<(CGImage, CGRect), Error> = .failure(Fail("CAPTURE_TIMEOUT"))
  Task {
    do {
      let all = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false).windows.filter { $0.owningApplication?.processID == pid && $0.frame.width > 40 && $0.frame.height > 40 }
      func far(_ r: CGRect) -> Double { guard let w = want else { return -Double(r.width * r.height) }; return abs(r.minX - w.minX) + abs(r.minY - w.minY) + abs(r.width - w.width) + abs(r.height - w.height) }
      guard let w = all.min(by: { far($0.frame) < far($1.frame) }) else { throw Fail("NO_WINDOW", "the app has no window to capture") }
      if Policy.blockedText(w.title) { throw Fail("APP_BLOCKED", "This window belongs to work that agents never see or use") }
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
  private var item: NSStatusItem?, hide: Timer?; private let lock = NSLock(); private var epoch = 0, until = 0.0
  var stops: Int { lock.lock(); defer { lock.unlock() }; return epoch }
  var paused: Bool { lock.lock(); defer { lock.unlock() }; return now() < until }
  func show(_ text: String) { DispatchQueue.main.async { [self] in
    if item == nil { item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength); let m = NSMenu()
      for (t, s) in [("Stop what Commander is doing", #selector(stop)), ("No computer use for one hour", #selector(pause)), ("Allow computer use again", #selector(resume))] { let i = NSMenuItem(title: t, action: s, keyEquivalent: ""); i.target = self; m.addItem(i) }
      item?.menu = m }
    item?.button?.title = "● " + text; hide?.invalidate(); hide = Timer.scheduledTimer(withTimeInterval: 6, repeats: false) { [self] _ in if !paused, let i = item { NSStatusBar.system.removeStatusItem(i); item = nil } }
  } }
  @objc func stop() { lock.lock(); epoch += 1; lock.unlock() }
  @objc func pause() { lock.lock(); epoch += 1; until = now() + 3600; lock.unlock(); show("Commander is paused") }
  @objc func resume() { lock.lock(); until = 0; lock.unlock() }
}
let sign = Sign()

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
  func target() throws -> AXUIElement { let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: true); return e }
  if ["press", "set", "insert", "focus", "key", "text", "mouse", "menu", "shortcut", "activate", "open", "raise"].contains(op) {
    if sign.paused { throw Fail("PAUSED_BY_OWNER", "the owner paused computer use from the menu bar") }
    if sign.stops != s.stops { throw Fail("STOPPED_BY_OWNER", "the owner pressed Stop in the menu bar") }
    if op != "open", op != "activate" { front.hold(pid != 0 ? pid : ((try? refs.get(q["ref"] as? Int ?? 0)).map(pidOf) ?? 0)) }
  }
  switch op {
  case "hello": return ["version": 1, "accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "pid": Int(getpid())]
  case "begin": s.stops = sign.stops; if sign.paused { throw Fail("PAUSED_BY_OWNER", "the owner paused computer use from the menu bar") }
    if pid != 0 { try allowed(pid, write: true); guard locks.take(Int(pid), s.id, (q["timeoutMs"] as? Double ?? 5000) / 1000) else { throw Fail("APP_BUSY", "another agent is using this app") } }
    sign.show("Commander: " + ((try? running(pid).localizedName) ?? "working")); return [:]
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
  case "focused": try allowed(pid, write: false); guard let e = element(attr(appElement(pid), "AXFocusedUIElement")) else { return [:] }
    return ["ref": refs.id(e), "role": str(attr(e, "AXRole")) ?? "", "sub": str(attr(e, "AXSubrole")) ?? ""]
  case "actions": let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); var n: CFArray?; AXUIElementCopyActionNames(e, &n); return ["actions": n as? [String] ?? []]
  case "read": let e = try refs.get(q["ref"] as? Int ?? 0); try allowed(pidOf(e), write: false); if secure(e) { throw Fail("PASSWORD_FIELD", "password fields are never read") }
    let t = attr(e, "AXValue") as? String ?? str(attr(e, "AXValue")) ?? str(attr(e, "AXTitle")) ?? ""; let m = q["max"] as? Int ?? 20000; return ["text": String(t.prefix(m)), "length": t.count]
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
  case "menu": try allowed(pid, write: true); let e = try menu(pid, q["path"] as? [String] ?? []); return ["sure": try check(AXUIElementPerformAction(e, "AXPress" as CFString), "menu item")]
  case "openMenu": try allowed(pid, write: false); return menus.current(pid).map { ["ref": refs.id($0)] } ?? [:]
  case "closeMenu": try allowed(pid, write: true); menus.close(pid); return [:]
  case "menus": try allowed(pid, write: false); guard let bar = element(attr(appElement(pid), "AXMenuBar")) else { throw Fail("NO_MENU") }
    let top = elements(attr(bar, "AXChildren")), only = (q["name"] as? String).map(norm)
    return ["menus": top.dropFirst().compactMap { m -> J? in let t = str(attr(m, "AXTitle")) ?? ""; if let o = only, norm(t) != o { return nil }; return ["title": t, "items": only == nil ? [] : menuItems(m).compactMap { str(attr($0, "AXTitle")) }] }]
  case "shortcut": try allowed(pid, write: true); guard let e = shortcut(pid, q["mods"] as? Int ?? 0, (q["char"] as? String ?? "").lowercased()) else { throw Fail("NOT_SUPPORTED", "no menu item has this shortcut") }
    let title = str(attr(e, "AXTitle")) ?? ""; if q["dry"] as? Bool == true { return ["title": title] }
    if (attr(e, "AXEnabled") as? Bool) == false { throw Fail("DISABLED", "\(title) is disabled") }
    return ["title": title, "sure": try check(AXUIElementPerformAction(e, "AXPress" as CFString), title)]
  case "key", "text", "mouse":
    // The real keyboard and mouse belong to the owner. They are used only for the app in front, and never into a password field.
    try allowed(pid, write: true); let back = q["background"] as? Bool ?? false
    if !back, NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { throw Fail("NOT_IN_FRONT", "the app is not in front") }
    if op != "mouse", IsSecureEventInputEnabled() || secure(element(attr(appElement(pid), "AXFocusedUIElement"))) { throw Fail("PASSWORD_FIELD", "password fields are left to the owner") }
    let to: pid_t? = back ? pid : nil
    if !back { try handsOff() }
    if op == "mouse" { if !back { try mustOwn(pid, CGPoint(x: q["x"] as? Double ?? 0, y: q["y"] as? Double ?? 0)); try handsOff() }; mouse(q, to) } else if op == "text" { typeText(q["text"] as? String ?? "", to) }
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
      if Policy.blockedText(name) || Policy.none.contains(where: { id.hasPrefix($0) }) { throw Fail("APP_BLOCKED", "\(name) is on the list of apps that agents never see or use") } }
    if let t = q["target"] as? String {
      guard let u = t.contains("://") ? URL(string: t) : URL(fileURLWithPath: (t as NSString).expandingTildeInPath) else { throw Fail("BAD_REQUEST", t) }
      guard ["http", "https", "file"].contains(u.scheme?.lowercased() ?? "") else { throw Fail("BAD_REQUEST", "only web addresses and files can be opened") }
      if Policy.blockedText(u.absoluteString) { throw Fail("APP_BLOCKED", "this address belongs to work that agents never see or use") }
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
let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSHomeDirectory() + "/.local/state/navish-commander/computer.sock"
if CommandLine.arguments.count > 2 { Policy.load(CommandLine.arguments[2]) }
var lastUse = now(), open_ = 0; let useLock = NSLock()
func bye() { for p in woken.keys { AXUIElementSetAttributeValue(AXUIElementCreateApplication(p), "AXEnhancedUserInterface" as CFString, kCFBooleanFalse) }; unlink(path); exit(0) }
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
