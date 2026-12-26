// Only a visible, named Google Gemini chat. No cookies, global keys or clipboard.
import AppKit
import ApplicationServices
import CryptoKit
import Security

typealias AX = AXUIElement
typealias JSON = [String: Any]
func emit(_ object: JSON) {
    guard var bytes = try? JSONSerialization.data(withJSONObject: object) else { exit(1) }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}
func fail(_ code: String) -> Never {
    emit(["error": code])
    exit(0)
}
func get(_ node: AX, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
}
func str(_ e: AX, _ k: String) -> String {
    let value = get(e, k)
    return (value as? String) ?? (value as? NSAttributedString)?.string ?? ""
}
func role(_ e: AX) -> String { str(e, "AXRole") }
func ident(_ e: AX) -> String { str(e, "AXIdentifier") }
func scan(_ e: AX, _ depth: Int = 14, _ match: (AX) -> Bool) -> [AX] {
    if match(e) { return [e] }
    if depth <= 0 { return [] }
    return (get(e, "AXChildren") as? [AX] ?? []).flatMap { scan($0, depth - 1, match) }
}
func clean(_ s: String) -> String {
    s.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
}
func digest(_ s: String) -> String {
    SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
}
func text(_ node: AX) -> String {
    let parts = scan(node) { role($0) == "AXStaticText" }
    return clean(parts.map { el in
        let value = str(el, "AXValue")
        return value.isEmpty ? str(el, "AXDescription") : value
    }.joined(separator: "\n"))
}
let args =
    (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? JSON ?? [:]
let action = args["action"] as? String ?? "inspect"
let bundle = "com.google.GeminiMacOS"
// Check the specific client where macOS offers per-app grants.
func windowAccess(_ prompt: Bool = false) -> Bool {
    var options: [String: Any] = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt]
    #if compiler(>=6.4.4)
    if #available(macOS 27.3, *) {
        options[kAXTrustedCheckOptionTargetBundleIdentifier as String] = bundle
    }
    #endif
    return AXIsProcessTrustedWithOptions(options as CFDictionary)
}
if action == "permissionStatus" {
    emit(["trusted": windowAccess()])
    exit(0)
}
if action == "availability" {
    // Installation discovery must never read chat content or request AX access.
    let present = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) != nil
    let running = !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty
    emit(["state": running ? "running" : (present ? "closed" : "missing")])
    exit(0)
}
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else {
    fail("closed")
}
var code: SecCode?
var requirement: SecRequirement?
let rule =
    "identifier \"com.google.GeminiMacOS\" and anchor apple generic and certificate leaf[subject.OU] = EQHXZ8M8AV"
guard
    SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, [], &code)
        == errSecSuccess,
    let code, SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
    let requirement, SecCodeCheckValidity(code, [], requirement) == errSecSuccess
else { fail("identity") }
guard windowAccess() else { fail("access") }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 1)
func window() -> AX {
    let list = (get(root, "AXWindows") as? [AX] ?? []).filter { str($0, "AXSubrole") == "AXStandardWindow" }
    guard list.count == 1, let w = list.first, get(w, "AXMinimized") as? Bool == false,
        (get(w, "AXSheets") as? [AX] ?? []).isEmpty
    else { fail("window") }
    return w
}
let win = window()
let title = str(win, "AXTitle")
guard title.hasPrefix("Gemini - "), title.count <= 200,
    !["Gemini - 新对话", "Gemini - New chat", "Gemini - New Chat"].contains(title)
else { fail("title") }
func verify() {
    let w = window()
    guard CFEqual(w, win), str(w, "AXTitle") == title, !app.isTerminated else { fail("target") }
}
let temporaryPrompts = ["通过临时对话提问", "Ask in Temporary Chat", "Ask in a temporary chat"]
func editor() -> AX {
    verify()
    let inputs = scan(win) { role($0) == "AXTextArea" }
    guard inputs.count == 1, let box = inputs.first else { fail("input") }
    guard (["问问 Gemini", "Ask Gemini"] + temporaryPrompts).contains(str(box, "AXDescription"))
    else { fail("mode") }
    // Gemini's native editor can expose a writable value without AXEnabled.
    var writable: DarwinBoolean = false
    guard get(box, "AXEnabled") as? Bool != false,
        AXUIElementIsAttributeSettable(box, kAXValueAttribute as CFString, &writable) == .success,
        writable.boolValue else { fail("disabled") }
    return box
}
// Identify the latest user heading and its own reply. Never extract the
// sidebar, tool panels or another turn as a response.
func pair() -> (question: String, answer: String, stamp: String)? {
    let lists = scan(win) { role($0) == "AXScrollArea" && !scan($0, 12, { ident($0) == "copy-button" }).isEmpty }
    guard lists.count == 1, let chat = lists.first else { return nil }
    let rows = scan(chat) { role($0) == "AXRow" }
    var reply = ""
    for row in rows.reversed() {
        if !scan(row, 14, { ident($0) == "copy-button" }).isEmpty {
            if !reply.isEmpty { return nil }
            reply = text(row)
        } else if let heading = scan(row, 14, { role($0) == "AXHeading" || str($0, "AXSubrole") == "AXHeading" }).first {
            let q =
                [str(heading, "AXTitle"), str(heading, "AXValue"), str(heading, "AXDescription"), text(heading)]
                .map(clean).first { !$0.isEmpty } ?? ""
            guard !q.isEmpty, !reply.isEmpty else { return nil }
            return (q, reply, digest(title + "\u{0}" + q + "\u{0}" + reply))
        } else if !reply.isEmpty { return nil }
    }
    return nil
}
func idle() -> Bool {
    scan(win) { ["stop_button", "stop_generation_button", "chat-input-mode-assign"].contains(ident($0)) }.isEmpty
}
func requireEmpty(_ box: AX) {
    guard scan(win, 14, { ident($0) == "send_button" }).isEmpty,
        let draft = get(box, "AXValue") as? String, draft.isEmpty
    else { fail("draft") }
}
func selector() -> AX? {
    let controls = scan(win) { role($0) == "AXButton" && ident($0) == "tab_stop_model_selector" }
    return controls.count == 1 ? controls.first : nil
}
func modelName() -> String? {
    guard let button = selector() else { return nil }
    let label = str(button, "AXDescription")
    let name = clean(String(label.prefix { !["，", ","].contains($0) }))
    return !name.isEmpty && name.count <= 60 && !name.contains("\n") ? name : nil
}
func popups() -> [AX] { scan(win) { role($0) == "AXPopover" } }
func waitFor(_ test: () -> Bool) -> Bool {
    for _ in 0..<20 {
        Thread.sleep(forTimeInterval: 0.07)
        if test() { return true }
    }
    return false
}
// Match only a newly opened native model popover. Never look for matching
// words in the transcript or press an arbitrary button by title.
func models(_ anchor: String, _ choice: String?) -> Never {
    let box = editor()
    requireEmpty(box)
    guard idle(), pair()?.stamp == anchor else { fail("target") }
    // Wait for the native window to be active before pressing the selector.
    // Otherwise the first press after a response may merely focus the window.
    let previous = NSWorkspace.shared.frontmostApplication
    if !app.isActive {
        _ = app.activate(options: [])
        guard waitFor({ app.isActive }) else { fail("menu") }
    }
    verify()
    guard idle(), pair()?.stamp == anchor, CFEqual(editor(), box) else { fail("target") }
    requireEmpty(box)
    guard popups().isEmpty, let button = selector(), let current = modelName(),
          AXUIElementPerformAction(button, kAXPressAction as CFString) == .success,
          waitFor({ popups().count == 1 }), let popup = popups().first else { fail("menu") }
    func dismiss() {
        if popups().contains(where: { CFEqual(popup, $0) }) {
            if AXUIElementPerformAction(popup, "AXCancel" as CFString) != .success {
                _ = AXUIElementPerformAction(button, kAXPressAction as CFString)
            }
            _ = waitFor { popups().isEmpty }
        }
    }
    let entries = scan(popup) { role($0) == "AXButton" }.compactMap { item -> (AX, String)? in
        let label = [str(item, "AXTitle"), str(item, "AXDescription")].map(clean).first { !$0.isEmpty } ?? ""
        guard label.count <= 140, !label.isEmpty, !label.contains("\n"),
              get(item, "AXEnabled") as? Bool != false else { return nil }
        return (item, label)
    }
    func includes(_ label: String, _ name: String) -> Bool {
        label.components(separatedBy: CharacterSet(charactersIn: "、,，")).map(clean).contains(name)
    }
    guard entries.count >= 2, entries.count <= 24, Set(entries.map { $0.1 }).count == entries.count,
          entries.filter({ includes($0.1, current) }).count == 1 else { dismiss(); fail("menu") }
    if let choice {
        guard let entry = entries.first(where: { $0.1 == choice }) else { dismiss(); fail("model") }
        if includes(choice, current) { dismiss() } else {
            verify()
            guard idle(), pair()?.stamp == anchor, CFEqual(editor(), box),
                  popups().count == 1, CFEqual(popups().first, popup),
                  AXUIElementPerformAction(entry.0, kAXPressAction as CFString) == .success,
                  waitFor({ popups().isEmpty && includes(choice, modelName() ?? "") }) else {
                dismiss()
                fail("model")
            }
        }
    } else { dismiss() }
    verify()
    guard popups().isEmpty, let active = modelName(), pair()?.stamp == anchor,
          choice == nil || includes(choice!, active) else { fail("model") }
    if app.isActive, let prior = previous, prior != app { _ = prior.activate(options: []) }
    emit(["model": active, "options": entries.map { $0.1 }])
    exit(0)
}
if action == "inspect" {
    let box = editor()
    requireEmpty(box)
    guard idle() else { fail("busy") }
    guard let p = pair() else {
        guard !scan(win, 14, { ident($0) == "copy-button" }).isEmpty else { fail("reply") }
        guard !scan(win, 14, { role($0) == "AXHeading" || str($0, "AXSubrole") == "AXHeading" }).isEmpty else { fail("heading") }
        fail("chat")
    }
    verify()
    emit(["model": modelName() ?? "", "title": String(title.dropFirst(9)), "anchor": p.stamp,
          "temporary": temporaryPrompts.contains(str(box, "AXDescription"))])
    exit(0)
}
guard let expected = args["title"] as? String, title == "Gemini - " + expected,
    let anchor = args["anchor"] as? String
else { fail("target") }
let isTemporary = args["temporary"] as? Bool ?? false
guard temporaryPrompts.contains(str(editor(), "AXDescription")) == isTemporary else { fail("target") }
if action == "models" { models(anchor, args["choice"] as? String) }
guard let message = args["text"] as? String, !clean(message).isEmpty, ["send", "read"].contains(action)
else { fail("target") }
if action == "send" {
    let expectedModel = args["model"] as? String
    guard expectedModel == nil || expectedModel == modelName() else { fail("model") }
    let box = editor()
    guard idle(), pair()?.stamp == anchor else { fail("target") }
    requireEmpty(box)
    verify()
    guard AXUIElementSetAttributeValue(box, "AXValue" as CFString, message as CFString) == .success else {
        fail("write")
    }
    Thread.sleep(forTimeInterval: 0.35)
    let submit = scan(win) { ident($0) == "send_button" && role($0) == "AXButton" }
    guard submit.count == 1, let button = submit.first, get(button, "AXEnabled") as? Bool == true,
        idle(), pair()?.stamp == anchor, CFEqual(editor(), box), str(box, "AXValue") == message,
        expectedModel == nil || expectedModel == modelName()
    else { fail("write") }
    verify()
    emit(["posting": true, "before": [anchor]])
    guard AXUIElementPerformAction(button, "AXPress" as CFString) == .success else { fail("unknown") }
}
let until = Date().addingTimeInterval(165)
var seen = ""
while Date() < until {
    Thread.sleep(forTimeInterval: 1.2)
    verify()
    guard idle(), let next = pair(), next.stamp != anchor, next.question == clean(message) else {
        seen = ""
        continue
    }
    if seen == next.stamp {
        verify()
        emit(["answer": next.answer, "anchor": next.stamp])
        exit(0)
    }
    seen = next.stamp
}
fail("timeout")
