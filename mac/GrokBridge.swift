// macOS Accessibility bridge for the installed Grok Bot. Message grouping and
// composer identification adapted from Ryan Thomas, grok-bot-mcp (MIT).
// See vendor/grok-bot-mcp/LICENSE. No clipboard, global keys or private API.
import AppKit
import ApplicationServices
import Security

typealias Element = AXUIElement
typealias Object = [String: Any]

func emit(_ result: Object) {
    guard var bytes = try? JSONSerialization.data(withJSONObject: result) else { exit(1) }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}
var restoreWindow: (() -> Void)?
func fail(_ code: String) -> Never {
    restoreWindow?()
    emit(["error": code])
    exit(0)
}
func attr(_ element: Element, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}
func str(_ el: Element, _ key: String) -> String { attr(el, key) as? String ?? "" }
func name(_ el: Element) -> String {
    let title = str(el, "AXTitle")
    return title.isEmpty ? str(el, "AXDescription") : title
}
func children(_ el: Element) -> [Element] { attr(el, "AXChildren") as? [Element] ?? [] }
// Stop at a match. In particular, a conversation article can contain another
// article whose accessible name is the actual message, not a second turn.
func matches(_ root: Element, depth: Int = 16, _ test: (Element) -> Bool) -> [Element] {
    var out = [Element]()
    func visit(_ el: Element, _ level: Int) {
        if level > depth { return }
        if test(el) { out.append(el); return }
        for item in children(el) { visit(item, level + 1) }
    }
    visit(root, 0)
    return out
}
func normalized(_ text: String) -> String {
    text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}
func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

// An explicit handoff never reads a window or requests Accessibility. Only
// Grok Bot accepts text, using the documented prompt link (a draft, not Send).
func openTransfer(_ request: Object) -> Never {
    let clients = ["antigravity": "com.google.antigravity", "gemini": "com.google.GeminiMacOS",
                   "grok": "com.anysphere.sand"]
    guard let client = request["client"] as? String, let target = clients[client] else { fail("invalid") }
    var link: URL?
    if request["body"] != nil || request["bot"] != nil {
        guard client == "grok", let body = request["body"] as? String, let id = request["bot"] as? String,
              body.utf16.count <= 1000, !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !body.unicodeScalars.contains(where: { $0.value < 32 || (127...159).contains($0.value)
                  || $0.value == 0x2028 || $0.value == 0x2029 }),
              id.range(of: #"\A[A-Za-z0-9_-]{0,128}\z"#, options: .regularExpression) != nil
        else { fail("invalid") }
        // Match encodeURIComponent, including escaping '+' even in query values.
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
        let prefix = "grokbot://app/v1/prompt?" + (id.isEmpty ? "" : "id=\(id)&") + "text="
        guard let encoded = body.addingPercentEncoding(withAllowedCharacters: allowed),
              prefix.utf8.count + encoded.utf8.count <= 2048, let url = URL(string: prefix + encoded)
        else { fail("invalid") }
        link = url
    }
    #if OKH_TRANSFER_TEST
    emit(["bundle": target, "matches": link?.absoluteString == (request["expected"] as? String)])
    exit(0)
    #else
    let workspace = NSWorkspace.shared
    guard let destination = workspace.urlForApplication(withBundleIdentifier: target) else { fail("missing") }
    // Explicitly address the signed app, independent of the default URL handler.
    let team = client == "grok" ? "DCNK4UB866" : "EQHXZ8M8AV"
    let rule = "identifier \"\(target)\" and anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
    var code: SecStaticCode?
    var requirement: SecRequirement?
    guard SecStaticCodeCreateWithPath(destination as CFURL, [], &code) == errSecSuccess, let code,
          SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
          SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSDoNotValidateResources), requirement) == errSecSuccess
    else { fail("identity") }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = true
    config.createsNewApplicationInstance = false
    config.addsToRecentItems = false
    config.promptsUserIfNeeded = false
    let draft = link != nil
    func done(_ app: NSRunningApplication?, _ error: Error?) {
        guard error == nil, app?.bundleIdentifier == target else { fail("open") }
        emit(["opened": true, "draft": draft])
        exit(0)
    }
    if let link {
        workspace.open([link], withApplicationAt: destination, configuration: config, completionHandler: done)
    } else {
        workspace.openApplication(at: destination, configuration: config, completionHandler: done)
    }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 12))
    fail("open")
    #endif
}
let request = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? Object ?? [:]
let action = request["action"] as? String ?? "probe"
if action == "openTransfer" { openTransfer(request) }
let bundle = "com.anysphere.sand"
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
guard NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) != nil else { fail("missing") }
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { fail("closed") }
if action == "access" {
    if !windowAccess(true) { fail("access") }
}
guard windowAccess() else { fail("access") }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 2)
_ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
func area() -> Element? {
    let windows = attr(root, "AXWindows") as? [Element] ?? []
    let pages = windows.flatMap { matches($0, depth: 11) { str($0, "AXRole") == "AXWebArea" } }
    return pages.count == 1 ? pages[0] : nil
}
func showBot() {
    guard !app.isActive, !app.isTerminated, let url = app.bundleURL else { return }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    configuration.createsNewApplicationInstance = false
    configuration.addsToRecentItems = false
    configuration.promptsUserIfNeeded = false
    NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in }
    RunLoop.current.run(until: Date().addingTimeInterval(0.65))
}
func activePage() -> Element {
    if let web = area() { return web }
    guard action != "probe" else { fail("window") }
    if action == "connect" {
        let previous = NSWorkspace.shared.frontmostApplication
        showBot()
        restoreWindow = { if app.isActive, previous != app { previous?.activate(options: []) } }
    }
    for _ in 0..<18 {
        pause(0.18)
        if let web = area() { return web }
    }
    fail("window")
}
// Electron suspends rendering of occluded windows. Bring the selected Bot
// forward for an explicit exchange only. Never take focus back from the user.
if ["send","read","select","returnToChat","connect"].contains(action), !app.isActive {
    let previous = NSWorkspace.shared.frontmostApplication
    let hidden = app.isHidden
    showBot()
    restoreWindow = {
        if app.isActive, previous != app {
            previous?.activate(options: [])
            if hidden { app.hide() }
        }
    }
    guard app.isActive else { fail("window") }
}
// A full-screen artifact can suspend the conversation's accessibility tree.
// Only an explicit user action may dismiss this specific preview. Never press
// a similarly named control inside the embedded page or an unrelated sheet.
func previewBack(_ web: Element) -> Element? {
    let dialogs = matches(web, depth: 4) { str($0,"AXSubrole") == "AXApplicationDialog" }
    guard dialogs.count == 1 else { return nil }
    let buttons = matches(dialogs[0], depth: 3) {
        str($0,"AXRole") == "AXButton" && ["返回聊天","Back to chat","Return to chat"].contains(name($0))
    }
    return buttons.count == 1 ? buttons[0] : nil
}
func chatPage() -> Element {
    let web = activePage()
    guard let back = previewBack(web) else { return web }
    guard action == "returnToChat" else { fail("preview") }
    guard app.isActive, attr(back,"AXEnabled") as? Bool == true,
          AXUIElementPerformAction(back, kAXPressAction as CFString) == .success else { fail("preview") }
    for _ in 0..<18 {
        pause(0.18)
        if let updated = area(), previewBack(updated) == nil,
           let main = findRole("AXLandmarkMain", in: updated),
           findRole("AXApplicationLog", in: main) != nil { return updated }
    }
    fail("preview")
}
let page = chatPage()
func findRole(_ subrole: String, in el: Element) -> Element? {
    matches(el, depth: 6) { str($0, "AXSubrole") == subrole }.first
}
let expected = (action == "select" ? nil : request["bot"] as? String)
struct Chat {
    let header: Element
    let bot: String
    let log: Element
    let input: Element
    let controls: [Element]
    let entries: [Element]
    let busy: Bool
    var send: Element? {
        controls.first { ["发送消息", "Send message","发送","Send"].contains(name($0)) && (attr($0,"AXEnabled") as? Bool == true) }
    }
    var draft: String? { attr(input, "AXValue") as? String }
    var empty: Bool { draft.map { $0 == "" || $0 == "\n" || $0 == "\r\n" } ?? false }
    init() {
        guard let main = findRole("AXLandmarkMain", in: page),
              let heading = matches(main, depth: 4, { str($0,"AXRole") == "AXHeading" }).first,
              let stream = findRole("AXApplicationLog", in: main),
              ["对话记录","Conversation transcript"].contains(name(stream)),
              let side = matches(page, depth: 7, { ["Bot 列表", "Bot list"].contains(name($0)) }).first
        else { fail("layout") }
        let selected = name(heading)
        if selected.isEmpty || (expected != nil && expected != selected) || (!name(main).isEmpty && name(main) != selected) {
            fail("switched")
        }
        let buttons = matches(side, depth: 10) { str($0,"AXRole") == "AXButton" }
        let hit = buttons.filter { name($0) == selected || name($0).hasPrefix(selected + ", ") }
        guard hit.count == 1 else { fail("ambiguous") }
        let ui = matches(main, depth: 12) { el in
            if CFEqual(el,stream) { return true }
            let role = str(el,"AXRole")
            return role == "AXButton" || role == "AXTextArea" || role == "AXTextField"
        }.filter { !CFEqual($0,stream) }
        let boxes = ui.filter { ["Prompt","提示词"].contains(name($0)) && str($0,"AXRole") != "AXButton" }
        guard boxes.count == 1 else { fail("composer") }
        bot = selected
        header = heading
        log = stream
        input = boxes[0]
        controls = ui.filter { str($0,"AXRole") == "AXButton" }
        entries = buttons
        busy = ["Working","工作中","处理中","正在工作","正在处理"].contains { name(hit[0]).contains(", " + $0) }
            || controls.contains { name($0).hasPrefix("停止") || name($0).hasPrefix("Stop") || ["End call","结束通话"].contains(name($0)) }
    }
    var turns: [Turn] {
        matches(log, depth: 7) { str($0,"AXSubrole") == "AXDocumentArticle" }.compactMap(Turn.init)
    }
}
struct Turn {
    let article: Element
    let label: String
    let sender: String
    var mine: Bool { ["你","You"].contains(sender) }
    init?(_ el: Element) {
        let heading = name(el)
        guard let span = heading.range(of: #" \d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?$"#, options: .regularExpression) else { return nil }
        label = heading
        sender = String(heading[..<span.lowerBound]).replacingOccurrences(of: "^Message from ", with: "", options: .regularExpression)
        article = el
    }
    var text: String {
        let inside = children(article).flatMap { matches($0, depth: 7) { str($0,"AXSubrole") == "AXDocumentArticle" } }
        return inside.map { node in
            let body = name(node)
            return body.hasPrefix(sender + " ") ? String(body.dropFirst(sender.count + 1)) : body
        }.filter { !$0.isEmpty }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
func botName(_ el: Element) -> String {
    // Only the Bot button's leading name is needed. Never return the preview.
    let text = matches(el, depth: 5) { str($0, "AXRole") == "AXStaticText" }.first
    if let text, let label = attr(text,"AXValue") as? String, !label.isEmpty,
       name(el) == label || name(el).hasPrefix(label + ", ") { return label }
    return name(el).components(separatedBy: ", ").first ?? ""
}
func status(_ chat: Chat) -> Never {
    restoreWindow?()
    var result: Object = ["bot":chat.bot, "count":chat.entries.count, "busy":chat.busy, "draft":!chat.empty || chat.send != nil]
    if action == "list" { result["names"] = chat.entries.map(botName).filter { !$0.isEmpty } }
    emit(result)
    exit(0)
}
let chat = Chat()
if ["probe", "connect", "list", "access","returnToChat"].contains(action) { status(chat) }
if action == "select" {
    guard let target = request["target"] as? String, !target.isEmpty else { fail("invalid") }
    guard let previous = request["bot"] as? String, previous == chat.bot else { fail("switched") }
    if target == chat.bot { status(chat) }
    guard !chat.busy else { fail("busy") }
    let choices = chat.entries.filter { botName($0) == target }
    guard choices.count == 1 else { fail("ambiguous") }
    guard name(chat.header) == chat.bot, chat.empty, chat.send == nil else { fail("draft") }
    guard AXUIElementPerformAction(choices[0], "AXPress" as CFString) == .success else { fail("changed") }
    for _ in 0..<16 {
        pause(0.2)
        if let main = findRole("AXLandmarkMain",in:page), name(main) == target {
            pause(0.35)
            let opened = Chat()
            guard opened.bot == target else { fail("changed") }
            status(opened)
        }
    }
    fail("changed")
}
guard let message = request["text"] as? String, !message.isEmpty, message.utf8.count <= 100000, expected == chat.bot else { fail("invalid") }
let before: [String]
if action == "send" {
    guard !chat.busy else { fail("busy") }
    guard chat.empty && chat.send == nil else { fail("draft") }
    before = chat.turns.filter { $0.mine }.map { $0.label }
    guard name(chat.header) == chat.bot, chat.empty else { fail("changed") }
    guard AXUIElementSetAttributeValue(chat.input,"AXFocused" as CFString,kCFBooleanTrue) == .success else { fail("write") }
    pause(0.2)
    guard name(chat.header) == chat.bot, chat.empty else { fail("changed") }
    guard AXUIElementSetAttributeValue(chat.input, "AXValue" as CFString, message as CFString) == .success else { fail("write") }
    var pressed = false
    for _ in 0..<10 {
        pause(0.14)
        let now = Chat()
        guard CFEqual(now.input,chat.input), now.bot == chat.bot, !now.busy else { fail("changed") }
        guard let button = now.send else { continue }
        guard let draft = now.draft, normalized(draft) == normalized(message), name(now.header) == chat.bot else { fail("changed") }
        emit(["posting":true, "before":before])
        guard AXUIElementPerformAction(button, "AXPress" as CFString) == .success else { fail("uncertain") }
        pressed = true
        break
    }
    if !pressed { fail("write") }
} else if action == "read", let labels = request["before"] as? [String] {
    before = labels
} else { fail("invalid") }

var last = ""
var stable = 0
var found = false
let deadline = Date().addingTimeInterval(175)
while Date() < deadline {
    pause(1)
    let now = Chat()
    let turns = now.turns
    guard let index = turns.lastIndex(where: { $0.mine }), !before.contains(turns[index].label) else {
        if found { fail("changed") }
        continue
    }
    let echo = turns[index].text
    if normalized(echo) != normalized(message) {
        if echo.isEmpty && !found { continue }
        fail("changed")
    }
    found = true
    let replies = turns.suffix(from:index+1)
    guard replies.allSatisfy({ $0.sender == chat.bot }) else { fail("changed") }
    let result = replies.map { $0.text }.filter { !$0.isEmpty }.joined(separator:"\n\n")
    stable = !now.busy && !result.isEmpty && result == last ? stable + 1 : 0
    if stable >= 2 {
        restoreWindow?()
        emit(["answer":result])
        exit(0)
    }
    last = result
}
fail(found ? "timeout" : "uncertain")
