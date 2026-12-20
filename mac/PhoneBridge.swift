// Act only on the verified chat's accessibility elements. Never paste or send
// global keystrokes: focus may move to another application during a request.
import AppKit
import ApplicationServices
import Security

typealias Element = AXUIElement
let input = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String:Any] ?? [:]
let command = input["command"] as? String ?? ""
let codex = input["agent"] as? String == "codex"
let title = input["title"] as? String ?? ""
let anchors = input["anchors"] as? [String] ?? []
let uuid = input["uuid"] as? String ?? ""
let text = input["text"] as? String ?? ""
let pending = input["pending"] as? Bool == true
func folded(_ s: String) -> String {
    s.lowercased().filter { $0.isLetter || $0.isNumber }
}
let choice = input["choice"] as? [String:Any]
let desired = choice?["model"] as? String ?? ""
let effort = choice?["effort"] as? String ?? ""
let baseModels = Set([folded(desired), folded(desired.replacingOccurrences(of: "gemini-4-",with:"gemini-"))])
let effortNames: [String:[String]] = [
    "low":["low","低"], "medium":["medium","中","中等"], "high":["high","高"],
    "xhigh":["xhigh","extra","extrahigh","超高","极高"], "max":["max","maximum","最大"],
    "ultra":["ultra","超级"], "persistent":["persistent","持续"], "none":["none","无"]
]
func allowedEffort(_ value: String, _ any: Bool) -> Bool {
    if any {return value.isEmpty || effortNames.values.joined().contains(value)}
    return effort.isEmpty ? (value.isEmpty || effortNames.values.joined().contains(value)) : effortNames[effort]?.contains(value) == true
}
func matchesModel(_ label: String, _ any: Bool) -> Bool {
    let key = folded(label)
    for m in baseModels where !m.isEmpty && key.hasPrefix(m) {
        if allowedEffort(String(key.dropFirst(m.count)),any) {return true}
    }
    return false
}
func selection(_ label: String) -> String {
    var value = label.lowercased()
    for prefix in ["select model, current: ", "选择模型，当前：", "选择模型，当前为", "model: "] where value.hasPrefix(prefix) {
        value = String(value.dropFirst(prefix.count))
        break
    }
    return value.components(separatedBy: ". applies to ").first ?? value
}
// ProseMirror can expose a terminal line break for its empty paragraph.
// Preserve whitespace and every other character, including internal newlines.
func editorText(_ value:String) -> String {
    if codex && value.hasSuffix("\n") { return String(value.dropLast()) }
    return value
}
#if OKH_MODEL_LABEL_TEST
if command == "editorText" {
    print(editorText(text),terminator:"")
    exit(0)
}
print(matchesModel(selection(text),false) ? "matches" : "different")
exit(0)
#endif
let previous = NSWorkspace.shared.frontmostApplication
var activated: NSRunningApplication?
func finish(_ result: String) -> Never {
    if let app = activated, app.isActive, let prior = previous, prior != app { _ = prior.activate(options: []) }
    print(result)
    exit(0)
}
func attr(_ el: Element,_ key:String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el,key as CFString,&value) == .success else {return nil}
    return value
}
func str(_ el: Element,_ key:String) -> String { attr(el,key) as? String ?? "" }
func normalized(_ value:String) -> String {value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")}
func name(_ el:Element) -> String {
    let label = str(el,"AXTitle")
    return normalized(label.isEmpty ? str(el,"AXDescription") : label).lowercased()
}
func parent(_ el:Element) -> Element? {
    guard let p=attr(el,"AXParent") else {return nil}
    return (p as! Element)
}
func find(_ el:Element,_ role:String,_ depth:Int=64) -> [Element] {
    var result=[Element](), seen=0
    func visit(_ item:Element,_ left:Int) {
        seen += 1
        if seen > 18000 || left < 0 {return}
        let r = str(item,"AXRole")
        if r == role { result.append(item);return }
        if r == "AXWebArea" && !CFEqual(item,el) {return}
        if r == "AXStaticText" || r == "AXImage" {return}
        for child in attr(item,"AXChildren") as? [Element] ?? [] {visit(child,left-1)}
    }
    visit(el,depth)
    return result
}
if command == "access" {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String:true] as CFDictionary
    finish(AXIsProcessTrustedWithOptions(opts) ? "ready":"access")
}
guard AXIsProcessTrusted() else {finish("access")}
let bundle = codex ? "com.openai.codex" : "com.google.antigravity"
if command == "new", NSRunningApplication.runningApplications(withBundleIdentifier:bundle).isEmpty,
   let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier:bundle),
   installed.deletingLastPathComponent().path == "/Applications" {
    NSWorkspace.shared.openApplication(at:installed,configuration:.init(),completionHandler:nil)
    for _ in 0..<25 {
        if !NSRunningApplication.runningApplications(withBundleIdentifier:bundle).isEmpty {break}
        RunLoop.current.run(until: Date(timeIntervalSinceNow:0.2))
    }
}
let apps = NSRunningApplication.runningApplications(withBundleIdentifier:bundle)
guard apps.count == 1,let app=apps.first,
      let url=app.bundleURL, url.deletingLastPathComponent().path == "/Applications" else {finish("closed")}
let team = codex ? "2DC432GLL2" : "EQHXZ8M8AV"
let rule = "identifier \"\(bundle)\" and anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
var code: SecCode?
var requirement: SecRequirement?
guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, [], &code) == errSecSuccess,
      let code, SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
      let requirement, SecCodeCheckValidity(code, [], requirement) == errSecSuccess else {finish("identity")}
activated = app
_ = app.activate(options: [])
let root=AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root,2)
_ = AXUIElementSetAttributeValue(root,"AXManualAccessibility" as CFString,kCFBooleanTrue)
RunLoop.current.run(until: Date(timeIntervalSinceNow:0.5))
for _ in 0..<8 where !app.isActive {RunLoop.current.run(until: Date(timeIntervalSinceNow:0.1))}
let creating = command == "new"
let folder = input["folder"] as? String ?? ""
func webPages() -> [Element] {
    let windows = attr(root,"AXWindows") as? [Element] ?? []
    return windows.flatMap {find($0,"AXWebArea",16)}.filter {
        guard let url=attr($0,"AXURL") as? URL else {return false}
        return codex ? url.scheme == "app" : url.host == "127.0.0.1"
    }
}
let newTitles = ["新聊天","新建聊天","新对话","新建对话","新会话","新建会话","new chat","new conversation","new thread"]
func newPage(_ el: Element) -> Bool {
    guard let url = attr(el,"AXURL") as? URL else {return false}
    if codex {
        let heading = normalized(str(el,"AXTitle")).lowercased()
        return url.scheme == "app" && (newTitles.contains(heading) || ["new","/new"].contains(url.path))
    }
    return url.host=="127.0.0.1" && ["","/","/new","/c/new"].contains(url.path)
}
if creating {
    guard !text.isEmpty else {finish("editor")}
    for _ in 0..<18 {
        if !webPages().isEmpty {break}
        Thread.sleep(forTimeInterval:0.25)
    }
    let pages = webPages()
    guard pages.count==1, let current = pages.first else {finish("window")}
    if !newPage(current) {
        let currentEditors = find(current,"AXTextArea")
        if currentEditors.contains(where:{!normalized(str($0,"AXValue")).isEmpty}) {finish("draft")}
        let links = codex ? [] : find(current,"AXLink",12).filter { link in
            guard let url = attr(link,"AXURL") as? URL, let here = attr(current,"AXURL") as? URL else {return false}
            return url.host == here.host && url.port == here.port && url.path == "/" && url.query == nil && newTitles.contains(name(link))
        }
        let buttons = links.isEmpty ? find(current,"AXButton",20).filter { b in
            let label = name(b)
            return newTitles.contains(where:{label == $0 || label.hasPrefix($0+" (") || label.hasPrefix($0+"⌘")})
        } : links
        guard buttons.count==1, let button=buttons.first, app.isActive,
              AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else {finish("new")}
        Thread.sleep(forTimeInterval:0.6)
    }
}
func currentPage(_ page:Element) -> Bool {
    if creating {return newPage(page)}
    guard let url=attr(page,"AXURL") as? URL else {return false}
    if codex {
        return url.scheme == "app" && !title.isEmpty && normalized(str(page,"AXTitle")) == normalized(title)
    }
    return !uuid.isEmpty && url.host == "127.0.0.1" && url.path == "/c/"+uuid
}
func verified(_ page:Element) -> Bool {
    guard currentPage(page) else {return false}
    if creating || !codex {return true}
    // Codex can use the same app:// URL for every thread. Also require
    // the visible message text of the selected thread, never a title alone.
    guard !anchors.isEmpty else {return false}
    let values = Set(find(page,"AXStaticText").map {normalized(str($0,"AXValue"))})
    return anchors.allSatisfy {values.contains(normalized($0))}
}
var candidates=[Element]()
for _ in 0..<4 {
    let windows=attr(root,"AXWindows") as? [Element] ?? []
    candidates=windows.flatMap{find($0,"AXWebArea",16)}.filter(currentPage)
    if !candidates.isEmpty {break}
    Thread.sleep(forTimeInterval:0.35)
}
guard candidates.count==1, let page=candidates.first else {finish("wrong")}
guard verified(page) else {finish("anchor")}
let editors=find(page,"AXTextArea").filter { e in
    !codex || ((attr(e,"AXDOMClassList") as? [String] ?? []).contains("ProseMirror") &&
       (name(e).contains("codex") || name(e).isEmpty))
}
guard editors.count == 1,let box=editors.first else {finish("editor")}
func boxText() -> String? { (attr(box,"AXValue") as? String).map(editorText) }
func container() -> Element? {
    var p=parent(box)
    if codex {
        for _ in 0..<6 {
            guard let current = p, str(current,"AXRole") != "AXWebArea" else { return nil }
            let controls = find(current,"AXButton",12)
            if controls.contains(where: {
                let label = name($0)
                return ["send","queue","stop","发送","排队","停止","引导"].contains(where: {label.hasPrefix($0)})
            }) {return current}
            p = parent(current)
        }
        return parent(box)
    }
    for _ in 0..<10 {
        guard let current=p else {return nil}
        if (attr(current,"AXDOMClassList") as? [String] ?? []).contains("surface-composer-card") {return current}
        p=parent(current)
    }
    return nil
}
guard let area=container() else {finish("editor")}
let stops=["stop","stop task","stop generating","stop response","cancel generation","stop generation","cancel current step","stop current turn","停止","停止生成","停止任务","停止回复"]
let sends=["send","send message","send prompt","send now","queue","queue message","queue follow-up","steer","发送","发送消息","加入队列","排队","排队发送","引导"]
func buttons(_ labels:[String])->[Element] {
    find(area,"AXButton",15).filter { b in
        let value=name(b)
        return (attr(b,"AXEnabled") as? Bool == true) &&
            labels.contains {value == $0 || value.hasPrefix($0+" (") || value.hasPrefix($0+"（")}
    }
}
let active=buttons(stops + (codex ? [] : ["cancel"]))
if command=="probe" {finish(active.count==1 ? "running":"ready")}
func press(_ button:Element) {
    guard verified(page), let current=container(), CFEqual(area,current),
          find(area,"AXButton",15).contains(where:{CFEqual($0,button)}),
          AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else {finish("uncertain")}
}
if command=="stop" {
    guard pending,active.count==1,let button=active.first else {finish("idle")}
    press(button)
    for _ in 0..<20 {
        Thread.sleep(forTimeInterval:0.1)
        if currentPage(page) && container() != nil && buttons(stops).isEmpty {finish("stopped")}
    }
    finish("uncertain")
}
// Only use the verified composer and its native menu. Never type a prompt until
// the requested model and effort are both visible on the composer control.
func visibleLabel(_ item: Element) -> String {
    let value = name(item)
    if !value.isEmpty { return value }
    return find(item,"AXStaticText",5).map {str($0,"AXValue")}.joined(separator:" ")
}
func selectedLabel(_ item: Element) -> String { selection(visibleLabel(item)) }
func modelButton() -> Element? {
    var p: Element? = area
    for _ in 0..<(codex ? 6 : 1) {
        guard let scope = p, str(scope,"AXRole") != "AXWebArea" else {break}
        let matches = ["AXPopUpButton","AXButton","AXMenuButton"].flatMap { find(scope,$0,12) }.filter {
            let label = folded(selectedLabel($0))
            return label.count <= 90 && (codex ? label.hasPrefix("gpt") : label.hasPrefix("gemini"))
        }
        if matches.count == 1 {return matches.first}
        if matches.count > 1 {break}
        p = parent(scope)
    }
    return nil
}
func modelReady() -> Bool {
    if choice == nil {return true}
    guard let b = modelButton() else {return false}
    return matchesModel(selectedLabel(b),false)
}
func chooseModel() {
    guard choice != nil, !modelReady() else {return}
    guard !pending, active.isEmpty else {finish("active")}
    guard !desired.isEmpty, let trigger = modelButton() else {finish("selector")}
    func click(_ node: Element) {
        guard app.isActive else {finish("inactive")}
        guard currentPage(page) else {finish("wrong")}
        guard boxText() == "" else {finish("draft")}
        guard verified(page) else {finish("anchor")}
        guard attr(node,"AXEnabled") as? Bool != false,
              AXUIElementPerformAction(node,kAXPressAction as CFString) == .success else {finish("option")}
        Thread.sleep(forTimeInterval:0.32)
    }
    func actions(_ root: Element) -> [Element] {
        var rows = [Element]()
        func visit(_ e: Element, _ n: Int) {
            let role = str(e,"AXRole")
            if ["AXMenuItem","AXButton","AXRadioButton","AXCheckBox","AXListBoxOption","AXMenuItemRadio","AXMenuItemCheckbox"].contains(role) {
                rows.append(e)
                return
            }
            if n==0 || ["AXWebArea","AXStaticText","AXTextArea"].contains(role) {return}
            for c in attr(e,"AXChildren") as? [Element] ?? [] {visit(c,n-1)}
        }
        visit(root,12)
        return rows
    }
    func option(_ match: (String) -> Bool) -> Element? {
        var groups = [Element]()
        func search(_ e: Element, _ n: Int) {
            if n <= 0 || CFEqual(e,area) {return}
            let role = str(e,"AXRole")
            let css = (attr(e,"AXDOMClassList") as? [String] ?? []).joined(separator:" ").lowercased()
            if ["AXMenu","AXListBox","AXPopover","AXDialog"].contains(role) ||
                ["popover-content","model-selector","menu-content","dropdown-menu","model-picker","floating-ui"].contains(where:{css.contains($0)}) {
                groups.append(e)
                return
            }
            if ["AXWebArea","AXStaticText","AXTextArea","AXButton","AXArticle","AXScrollArea"].contains(role) {return}
            for c in attr(e,"AXChildren") as? [Element] ?? [] {search(c,n-1)}
        }
        for el in attr(page,"AXChildren") as? [Element] ?? [] {search(el,14)}
        let choices = groups.flatMap(actions).filter {match(visibleLabel($0))}
        return choices.count==1 ? choices.first : nil
    }
    let selectorLabel = name(trigger)
    let triggerParent = parent(trigger)
    click(trigger)
    // Antigravity exposes a pop-up button and a nested menu. Pressing the
    // parent model directly would select its old effort and close the menu.
    if !codex {
        func popup() -> Element? {
            // Chromium can expose the popover as a sibling with a changing
            // role. Bind it to the trigger and require the model list inside.
            if let p = triggerParent {
                let panels = (attr(p,"AXChildren") as? [Element] ?? []).filter { el in
                    !CFEqual(el,trigger) && name(el) == selectorLabel &&
                        find(el,"AXStaticText",6).contains { folded(str($0,"AXValue")).hasPrefix("gemini") }
                }
                if panels.count == 1 {return panels[0]}
            }
            let candidates = ["AXGroup", "AXMenu", "AXDialog"].flatMap { role -> [Element] in
                var hits = [Element]()
                func walk(_ el: Element, _ depth: Int) {
                    let kind = str(el,"AXRole")
                    if kind == role && name(el) == selectorLabel { hits.append(el); return }
                    if depth == 0 || ["AXStaticText","AXButton","AXLink","AXTextArea","AXArticle"].contains(kind) {return}
                    for child in attr(el,"AXChildren") as? [Element] ?? [] {walk(child,depth-1)}
                }
                walk(area,12)
                if hits.isEmpty {
                    for node in attr(page,"AXChildren") as? [Element] ?? [] where name(node) == selectorLabel && str(node,"AXRole") == role {
                        hits.append(node)
                    }
                }
                return hits
            }
            return candidates.count == 1 ? candidates[0] : nil
        }
        var opened = popup()
        for _ in 0..<5 where opened == nil {
            Thread.sleep(forTimeInterval:0.15)
            opened = popup()
        }
        guard let menu = opened else {finish("picker")}
        func dismiss(_ code: String) -> Never {
            if app.isActive && verified(page) { _ = AXUIElementPerformAction(menu,"AXCancel" as CFString) }
            finish(code)
        }
        let rows = find(menu,"AXStaticText",6).compactMap { label -> Element? in
            guard baseModels.contains(folded(str(label,"AXValue"))), let row = parent(label),
                  let first = find(row,"AXStaticText",3).first, CFEqual(first,label) else {return nil}
            return row
        }
        guard rows.count == 1, let row = rows.first else {dismiss("row")}
        let parts = find(row,"AXStaticText",4).map {str($0,"AXValue")}
        if effort.isEmpty || (parts.count > 1 && allowedEffort(folded(parts[1]),false)) {
            click(row)
        } else {
            guard app.isActive, verified(page), normalized(str(box,"AXValue")).isEmpty else {dismiss("wrong")}
            _ = AXUIElementSetAttributeValue(row, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            Thread.sleep(forTimeInterval:0.1)
            func submenu() -> Element? {
                let menus = (attr(menu,"AXChildren") as? [Element] ?? []).flatMap { find($0,"AXMenu",10) }
                    .filter { name($0) == name(row) }
                return menus.count == 1 ? menus.first : nil
            }
            if submenu() == nil {
                // Only an arrow, addressed to the verified app and focused
                // model item. Never send Enter, prompt text or global events.
                guard let focused = attr(root,"AXFocusedUIElement"), CFEqual(row,focused),
                      app.isActive, verified(page) else {dismiss("strength")}
                for down in [true,false] {
                    let event = CGEvent(keyboardEventSource:nil, virtualKey:124, keyDown:down)
                    event?.flags = []
                    event?.postToPid(app.processIdentifier)
                }
                Thread.sleep(forTimeInterval:0.32)
            }
            guard let sub = submenu() else {dismiss("strength")}
            let levels = actions(sub).filter {allowedEffort(folded(visibleLabel($0)),false)}
            guard levels.count == 1, let level = levels.first else {dismiss("strength")}
            click(level)
        }
        guard verified(page), modelReady() else {dismiss("model")}
        return
    }
    if let exact = option({matchesModel($0,false)}) {click(exact)}
    else if let row = option({matchesModel($0,true)}) {click(row)}
    if !modelReady(), !effort.isEmpty {
        // Some pickers close after a model change and keep a separate strength menu.
        if let row = option({allowedEffort(folded($0),false)}) {click(row)}
        else if let same = modelButton(), matchesModel(selectedLabel(same),true), !modelReady() {
            click(same)
            if let row = option({allowedEffort(folded($0),false)}) {click(row)}
        }
    }
    guard verified(page) else {finish("anchor")}
    guard let selected = modelButton() else {finish("selector")}
    guard matchesModel(selectedLabel(selected),true) else {finish("modelRow")}
    guard modelReady() else {finish("strength")}
}

guard (command=="applyModel" && choice != nil && text.isEmpty) || ((command=="send" || creating) && !text.isEmpty) else {finish("editor")}
func correctProject() -> Bool {
    if !creating {return true}
    let none = ["选择项目","不在项目中工作","select project","no project","work outside a project"]
    var region = area
    for _ in 0..<3 {
        guard let p = parent(region), str(p,"AXRole") != "AXWebArea",
              find(p,"AXTextArea",12).count == 1, find(p,"AXButton",12).count < 22 else { break }
        region = p
    }
    let controls = find(region,"AXButton",12) + find(region,"AXPopUpButton",12)
    let matches = controls.filter { e in
        if folder.isEmpty {return none.contains(name(e))}
        let label = name(e)
        let path = str(e,"AXHelp")
        return (label == folder.lowercased() || path == folder) && !label.isEmpty
    }
    return matches.count == 1 && (folder.isEmpty || name(matches[0]) == URL(fileURLWithPath:folder).lastPathComponent.lowercased() || name(matches[0]) == folder.lowercased())
}
guard boxText() == "",
      !find(area,"AXButton").contains(where:{name($0).contains("remove attachment") || name($0).contains("移除附件")}) else {finish("draft")}
guard verified(page), boxText() == "" else {finish("wrong")}
chooseModel()
guard verified(page),modelReady() else {finish("model")}
if command == "applyModel" { finish("ready") }
let focus = AXUIElementSetAttributeValue(box,kAXFocusedAttribute as CFString,kCFBooleanTrue)
guard focus == .success else {finish("editor")}
Thread.sleep(forTimeInterval:0.18)
// Changing focus can cause the editor to remount. Only use the verified,
// still-empty editor, and never fall back to global keyboard input.
guard verified(page) else {finish("anchor")}
guard boxText() == "" else {finish("draft")}
_ = AXUIElementSetAttributeValue(box,kAXSelectedTextAttribute as CFString,text as CFString)
Thread.sleep(forTimeInterval:0.24)
if boxText() == "" {
    guard verified(page), modelReady(), boxText() == "" else {finish("write")}
    _ = AXUIElementSetAttributeValue(box,kAXValueAttribute as CFString,text as CFString)
    Thread.sleep(forTimeInterval:0.24)
}
// Antigravity sometimes acknowledges AX writes but stays empty. Only use
// printable text addressed to its focused input. Codex uses ProseMirror and
// can transform key events, so stop there if both direct writes failed.
if boxText() == "" {
    guard !codex, text.utf16.count <= 512, text.rangeOfCharacter(from: .controlCharacters) == nil,
          text.allSatisfy({String($0).utf16.count <= 4}),
          verified(page), modelReady(), let current = container(), CFEqual(current,area) else {finish("insert")}
    var prefix = ""
    for char in text {
        guard app.isActive, currentPage(page),
              let focused = attr(root,"AXFocusedUIElement"), CFEqual(focused,box) else {finish("focus")}
        guard let value = boxText(),
              prefix.hasPrefix(value.replacingOccurrences(of:"\u{00a0}",with:" ")) else {finish("partial")}
        let units = Array(String(char).utf16)
        for down in [true,false] {
            guard let event = CGEvent(keyboardEventSource:nil, virtualKey:0, keyDown:down) else {finish("write")}
            event.flags = []
            event.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)
            event.postToPid(app.processIdentifier)
        }
        prefix.append(char)
        Thread.sleep(forTimeInterval:0.012)
    }
    Thread.sleep(forTimeInterval:0.25)
}
guard let entered = boxText(), !entered.isEmpty else {finish("insert")}
guard entered == text else {finish("write")}
if creating && !correctProject() {
    guard normalized(str(box,"AXValue")) == normalized(text) else {finish("write")}
    activated = nil
    finish("review")
}
for _ in 0..<16 {
    Thread.sleep(forTimeInterval:0.12)
    let actions=buttons(sends)
    if actions.count != 1 {continue}
    guard boxText() == text,let button=actions.first else {finish("write")}
    let queued=name(button).hasPrefix("queue") || name(button).contains("队")
    guard modelReady(),correctProject() else {finish("write")}
    press(button)
    if creating {finish("sent")}
    for _ in 0..<15 {
        Thread.sleep(forTimeInterval:0.12)
        if currentPage(page), let now=attr(box,"AXValue") as? String, normalized(now).isEmpty {finish(queued ? "queued" : "sent")}
    }
    finish("uncertain")
}
if verified(page), let current=attr(box,"AXValue") as? String, current.isEmpty {finish("empty")}
finish("write")
