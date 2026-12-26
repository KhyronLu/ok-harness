// Act only on the verified chat's accessibility elements. Never paste or send
// global keystrokes: focus may move to another application during a request.
import AppKit
import ApplicationServices
import Security

typealias Element = AXUIElement
let input = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String:Any] ?? [:]
let command = input["command"] as? String ?? ""
let codex = input["agent"] as? String == "codex"
let bundle = codex ? "com.openai.codex" : "com.google.antigravity"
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
if command == "permissionStatus" {
    print(windowAccess() ? "{\"trusted\":true}" : "{\"trusted\":false}")
    exit(0)
}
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
    "low":["low","低","轻度"], "medium":["medium","中","中等"], "high":["high","高"],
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
func editorText(_ value:String, count: Int? = nil, placeholder: String? = nil,
                disabledSend: Bool = false, idlePrompt: Bool = false) -> String {
    if codex {
        let content = value.hasSuffix("\n") ? String(value.dropLast()) : value
        return content.replacingOccurrences(of: "\u{00a0}", with: " ")
    }
    // An empty Chromium contenteditable may still expose its paragraph
    // marker. Never trim real drafts or rely on placeholder text alone.
    if count == 0 && value == placeholder {return ""}
    if idlePrompt && (value == "\n" || value == "\r\n") &&
        (count == nil || count == value.utf16.count) {return ""}
    if (count == 0 || (count == nil && disabledSend)) &&
        ["\n", "\r\n", "\u{200b}"].contains(value) {return ""}
    return value
}
func normalized(_ value:String) -> String {value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")}
func codexPage(_ url: URL, _ pageTitle: String, _ expected: String, _ thread: String?) -> Bool {
    guard url.scheme == "app", !expected.isEmpty else {return false}
    // A thread-specific route takes precedence over a stale document title.
    // Generic app URLs still require an exact title. Both need message anchors.
    let path = url.path.split(separator:"/")
    if let thread, let wanted = UUID(uuidString: thread),
       let key = path.last, let actual = UUID(uuidString:String(key)) {
        guard actual == wanted else {return false}
        if path.count == 2 && ["local","threads"].contains(String(path[0])) {return true}
    }
    let label = normalized(pageTitle), topic = normalized(expected)
    return label == topic || [" - Codex"," — Codex"," - ChatGPT"," — ChatGPT"].contains {label == topic + $0}
}
// Some Electron editors derive a key from the physical US layout even when
// Unicode is supplied. Never substitute Return or any command modifier.
func printableKey(_ ch: Character) -> (CGKeyCode, CGEventFlags) {
    let keys = Array("asdfhgzxcv bqweryt123465=97-80]ou[ip lj'k;\\,/nm.  `")
    if ch == " " {return (49,[])}
    let shifted = Array("!@#$%^&*()_+{}|:\"<>?~")
    if let index = shifted.firstIndex(of:ch),
       let key = keys.firstIndex(of:Array("1234567890-=[]\\;',./`")[index]) {
        return (CGKeyCode(key),.maskShift)
    }
    if ch.isASCII, let i = keys.firstIndex(of:Character(ch.lowercased())) {
        return (CGKeyCode(i),ch.isUppercase ? .maskShift : [])
    }
    return (0,[])
}
let outsideProject = ["选择项目","不在项目中工作","select project","no project","work outside a project","choose project"]
func outsideAntigravityProject(_ url: URL, _ label: String) -> Bool {
    guard url.host == "127.0.0.1",
          let parts = URLComponents(url:url,resolvingAgainstBaseURL:false) else {return false}
    let projects = (parts.queryItems ?? []).filter {$0.name == "project"}
    if projects.isEmpty {return outsideProject.contains(label)}
    guard projects.count == 1, projects[0].value == "outside-of-project" else {return false}
    return outsideProject.contains(label) || label == "select project, current: no project"
}
#if OKH_MODEL_LABEL_TEST
if command == "outsideProject", let url = URL(string:input["url"] as? String ?? "") {
    print(outsideAntigravityProject(url,text.lowercased()) ? "matches":"different")
    exit(0)
}
if command == "editorText" {
    print(editorText(text,count:input["count"] as? Int,placeholder: input["placeholder"] as? String,
                     disabledSend:input["disabledSend"] as? Bool == true,
                     idlePrompt:input["idlePrompt"] as? Bool == true),terminator:"")
    exit(0)
}
if command == "codexPage", let url = URL(string:input["url"] as? String ?? "") {
    print(codexPage(url,text,title,input["threadId"] as? String) ? "matches":"different")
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
    finish(windowAccess(true) ? "ready":"access")
}
guard windowAccess() else {finish("access")}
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
// Only borrow focus for a verified action. Previously even a failed lookup
// switched Spaces twice and made Harness look as if it had relaunched.
func activateForAction() {
    if app.isActive {return}
    guard command != "inspectWindow", command != "probe",
          let previous, previous.isActive, app.activate(options: []) else {finish("inactive")}
    activated = app
    for _ in 0..<12 where !app.isActive {RunLoop.current.run(until: Date(timeIntervalSinceNow:0.1))}
    guard app.isActive else {finish("inactive")}
    RunLoop.current.run(until: Date(timeIntervalSinceNow:0.15))
}
let root=AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root,2)
_ = AXUIElementSetAttributeValue(root,"AXManualAccessibility" as CFString,kCFBooleanTrue)
RunLoop.current.run(until: Date(timeIntervalSinceNow:0.5))
let creating = command == "new"
let draftOnly = creating && codex && input["draftOnly"] as? Bool == true
let folder = input["folder"] as? String ?? ""
func webPages() -> [Element] {
    let windows = attr(root,"AXWindows") as? [Element] ?? []
    return windows.flatMap {find($0,"AXWebArea",16)}.filter {
        guard let url=attr($0,"AXURL") as? URL else {return false}
        return codex ? url.scheme == "app" : url.host == "127.0.0.1"
    }
}
let newTitles = ["新聊天","新建聊天","新对话","新建对话","新会话","新建会话","new chat","new conversation","new thread"]
func composerControls(_ editor: Element) -> [Element] {
    var scope = editor
    var result = [Element]()
    for _ in 0..<16 {
        guard let p = parent(scope), str(p,"AXRole") != "AXWebArea" else {break}
        scope = p
        let buttons = ["AXButton","AXPopUpButton","AXMenuButton"].flatMap{find(p,$0,12)}
        if buttons.count > 24 || find(p,"AXTextArea",12).count != 1 {break}
        result = buttons
    }
    return result
}
func freshControls(_ page: Element) -> [Element] {
    let editors = find(page,"AXTextArea")
    guard editors.count == 1, let editor = editors.first,
          (attr(editor,"AXDOMClassList") as? [String] ?? []).contains("ProseMirror") else {return []}
    return composerControls(editor)
}
func newHeading(_ page: Element) -> Bool {
    let heading = normalized(str(page,"AXTitle")).lowercased()
    return newTitles.contains {heading == $0 || heading.hasPrefix($0+" - ") || heading.hasPrefix($0+" — ")}
}
let projectName = folder.isEmpty ? "" : URL(fileURLWithPath:folder).lastPathComponent
let uniqueProjectName = input["uniqueProjectName"] as? Bool == true
func projectControl(_ buttons: [Element]) -> Bool {
    let matches = buttons.filter { b in
        let label = name(b)
        let caption = find(b,"AXStaticText",4).map { normalized(str($0,"AXValue")).lowercased() }
        if folder.isEmpty {return outsideProject.contains(label) || (caption.count == 1 && outsideProject.contains(caption[0]))}
        let path = str(b,"AXHelp")
        if path.hasPrefix("/") {return path == folder}
        return label == folder.lowercased() || (uniqueProjectName &&
            (label == projectName.lowercased() || caption == [projectName.lowercased()]))
    }
    return matches.count == 1
}
func hasModel(_ buttons: [Element]) -> Bool {
    buttons.contains {folded(selection(name($0))).hasPrefix("gpt")}
}
func welcome(_ page: Element) -> Bool {
    let labels = find(page,"AXStaticText").map {str($0,"AXValue")} + find(page,"AXHeading").map(name)
    if folder.isEmpty {
        return labels.contains {["我们要构建什么","whatshouldwebuild","whatwouldyouliketobuild"].contains(folded($0))}
    }
    let t = folded(labels.joined())
    if uniqueProjectName {
        return t.contains(folded("你想让我们在"+projectName+"中构建什么")) ||
            t.contains(folded("What would you like us to build in "+projectName))
    }
    return false
}
func newPage(_ el: Element) -> Bool {
    guard let url = attr(el,"AXURL") as? URL else {return false}
    if codex {
        guard url.scheme == "app" else {return false}
        if newHeading(el) || ["new","/new"].contains(url.path) {return true}
        let buttons = freshControls(el)
        return hasModel(buttons) && welcome(el)
    }
    return url.host=="127.0.0.1" && ["","/","/new","/c/new"].contains(url.path)
}
func nativeNewChat() -> Element? {
    guard codex, let bar = attr(root,"AXMenuBar") else {return nil}
    let options = find(bar as! Element,"AXMenuItem",5).filter {
        newTitles.contains(name($0)) && attr($0,"AXEnabled") as? Bool == true
    }
    return options.count == 1 ? options[0] : nil
}
let sends=["send","send message","send prompt","send now","queue","queue message","queue follow-up","steer","发送","发送消息","加入队列","排队","排队发送","引导"]
func antigravityCard(_ editor: Element) -> Element? {
    var p = parent(editor)
    for _ in 0..<10 {
        guard let current=p else {return nil}
        if (attr(current,"AXDOMClassList") as? [String] ?? []).contains("surface-composer-card") {return current}
        p=parent(current)
    }
    return nil
}
func readEditor(_ editor: Element) -> String? {
    let value = attr(editor,"AXValue") as? String
    if codex {return value.map {editorText($0)}}
    if value == "" {return ""}
    let count = attr(editor,"AXNumberOfCharacters") as? Int
    guard let value else {return count == 0 ? "" : nil}
    let marker = ["\n", "\r\n", "\u{200b}"].contains(value)
    guard marker, let card = antigravityCard(editor) else {
        return editorText(value,count:count,placeholder:attr(editor,"AXPlaceholderValue") as? String)
    }
    let controls = find(card,"AXButton",15)
    let submit = controls.filter { button in
        let label = name(button)
        return sends.contains {label == $0 || label.hasPrefix($0+" (") || label.hasPrefix($0+"（")}
    }
    // After Backspace Chromium can expose a single newline with a count of
    // one. Require the empty prompt AND the voice action replacing Send.
    let idle = submit.isEmpty && controls.contains {
        name($0) == "start voice mode" && attr($0,"AXEnabled") as? Bool == true
    } && find(card,"AXStaticText",15).contains {
        let prompt = str($0,"AXValue").lowercased()
        return prompt.hasSuffix("输入消息，@ 引用，/ 选择操作") ||
            (prompt.contains("type a message") && prompt.contains("@") && prompt.contains("/"))
    }
    return editorText(value,count:count,disabledSend:submit.count == 1 &&
        attr(submit[0],"AXEnabled") as? Bool == false,idlePrompt:idle)
}
if creating {
    guard !text.isEmpty else {finish("editor")}
    for _ in 0..<18 {
        if !webPages().isEmpty {break}
        Thread.sleep(forTimeInterval:0.25)
    }
    let pages = webPages()
    guard pages.count==1, let current = pages.first else {finish("window")}
    if draftOnly && !newPage(current) {finish("draft")}
    if !newPage(current) {
        func checkBeforeLeaving() {
            for editor in find(current,"AXTextArea") {
                guard let value = readEditor(editor) else {finish("unreadable")}
                if !value.isEmpty {finish("draft")}
            }
        }
        checkBeforeLeaving()
        let priorURL = attr(current,"AXURL") as? URL
        activateForAction()
        let activePages = webPages()
        guard let priorURL, activePages.count == 1, CFEqual(current,activePages[0]),
              attr(current,"AXURL") as? URL == priorURL else {finish("wrong")}
        checkBeforeLeaving()
        let links = codex ? [] : find(current,"AXLink",12).filter { link in
            guard let url = attr(link,"AXURL") as? URL, let here = attr(current,"AXURL") as? URL else {return false}
            return url.host == here.host && url.port == here.port && url.path == "/" && url.query == nil && newTitles.contains(name(link))
        }
        let buttons = links.isEmpty ? find(current,"AXButton",20).filter { b in
            let label = name(b)
            return newTitles.contains(where:{label == $0 || label.hasPrefix($0+" (") || label.hasPrefix($0+"⌘") || label.hasPrefix($0+" ⌘")})
        } : links
        let menuItem = nativeNewChat()
        guard let button = menuItem ?? (buttons.count == 1 ? buttons.first : nil), app.isActive,
              AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else {finish("new")}
        Thread.sleep(forTimeInterval:0.6)
    }
}
func currentPage(_ page:Element) -> Bool {
    if creating {return newPage(page)}
    guard let url=attr(page,"AXURL") as? URL else {return false}
    if codex {
        return codexPage(url,str(page,"AXTitle"),title,input["threadId"] as? String)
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
// Explicit desktop actions may bring the requested thread back to the
// foreground. Navigation carries only an ID and is never identity evidence.
if codex, ["send","applyModel"].contains(command),
   let raw=input["threadId"] as? String, let id=UUID(uuidString:raw),
   let link=URL(string:"codex://threads/"+id.uuidString.lowercased()) {
    let pages = webPages()
    if pages.count == 1, let current=pages.first, !currentPage(current) {
        let currentBoxes = find(current,"AXTextArea")
        guard currentBoxes.count == 1, let currentBox = currentBoxes.first,
              let value = attr(currentBox,"AXValue") as? String else {finish("unreadable")}
        guard editorText(value).isEmpty else {finish("draft")}
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = false
        config.activates = false
        NSWorkspace.shared.open([link],withApplicationAt:url,configuration:config,completionHandler:nil)
        for _ in 0..<24 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow:0.12))
            if webPages().contains(where:verified) {break}
        }
    }
}
var candidates=[Element]()
for _ in 0..<4 {
    let windows=attr(root,"AXWindows") as? [Element] ?? []
    candidates=windows.flatMap{find($0,"AXWebArea",16)}.filter(currentPage)
    if !candidates.isEmpty {break}
    Thread.sleep(forTimeInterval:0.35)
}
guard candidates.count==1, let page=candidates.first else {
    finish(creating ? "newPage":"wrong")
}
guard verified(page) else {finish("anchor")}
let pageTitle = str(page,"AXTitle")
let editors=find(page,"AXTextArea").filter { e in
    !codex || ((attr(e,"AXDOMClassList") as? [String] ?? []).contains("ProseMirror") &&
       (creating || name(e).contains("codex") || name(e).isEmpty))
}
guard editors.count == 1,let box=editors.first else {finish("editor")}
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
    return antigravityCard(box)
}
guard let area=container() else {finish("editor")}
let stops=["stop","stop task","stop generating","stop response","cancel generation","stop generation","cancel current step","stop current turn","停止","停止生成","停止任务","停止回复"]
func buttons(_ labels:[String])->[Element] {
    find(area,"AXButton",15).filter { b in
        let value=name(b)
        return (attr(b,"AXEnabled") as? Bool == true) &&
            labels.contains {value == $0 || value.hasPrefix($0+" (") || value.hasPrefix($0+"（")}
    }
}
func boxText() -> String? {readEditor(box)}
func checkComposer(_ expected: String) {
    guard let current=container(), CFEqual(current,area), let value=boxText() else {finish("unreadable")}
    guard value == expected else {finish("draft")}
    guard !find(area,"AXButton",15).contains(where:{
        let label = name($0)
        return label.contains("remove attachment") || label.contains("移除附件")
    }) else {finish("attachment")}
}
let active=buttons(stops + (codex ? [] : ["cancel"]))
if command=="probe" {finish(active.count==1 ? "running":"ready")}
if command=="inspectWindow" {
    checkComposer("")
    finish(active.isEmpty ? "ready" : "running")
}
func press(_ button:Element) {
    guard app.isActive, verified(page), let current=container(), CFEqual(area,current),
          find(area,"AXButton",15).contains(where:{CFEqual($0,button)}),
          command == "stop" || boxText() == text,
          AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else {finish("uncertain")}
}
if command=="stop" {
    guard pending,active.count==1,let button=active.first else {finish("idle")}
    activateForAction()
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
        checkComposer("")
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
    let selectorLabel = name(trigger)
    let triggerParent = parent(trigger)
    // Antigravity exposes a pop-up button and a nested menu. Pressing the
    // parent model directly would select its old effort and close the menu.
    if !codex {
        click(trigger)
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

    // Codex renders the model submenu and the effort slider as menu items
    // outside the composer. Only consider items added by this picker.
    var rowsBefore = [Element]()
    func option(_ match: (String) -> Bool) -> Element? {
        let choices = find(page,"AXMenuItem").filter { row in
            !rowsBefore.contains(where:{CFEqual(row,$0)}) && match(visibleLabel(row))
        }
        return choices.count == 1 ? choices.first : nil
    }
    func key(_ code: CGKeyCode, _ el: Element) -> Bool {
        guard app.isActive, verified(page), boxText() == "",
              attr(el,"AXEnabled") as? Bool != false else {return false}
        _ = AXUIElementSetAttributeValue(el,kAXFocusedAttribute as CFString,kCFBooleanTrue)
        Thread.sleep(forTimeInterval:0.12)
        guard let focused = attr(root,"AXFocusedUIElement"), CFEqual(el,focused),
              app.isActive, currentPage(page), boxText() == "" else {return false}
        for down in [true,false] {
            let event = CGEvent(keyboardEventSource:nil, virtualKey:code, keyDown:down)
            event?.flags = []
            event?.postToPid(app.processIdentifier)
        }
        Thread.sleep(forTimeInterval:0.42)
        return true
    }
    func closePicker(_ el:Element) {
        guard attr(el,"AXExpanded") as? Bool == true else {return}
        // Escape belongs to the focused menu item. Focusing the trigger
        // first can leave Electron's popover open even after a valid change.
        if let focused = attr(root,"AXFocusedUIElement"),
           let row = find(page,"AXMenuItem").first(where:{CFEqual($0,focused)}) {
            _ = key(53,row)
        }
        if attr(el,"AXExpanded") as? Bool == true {_ = key(53,el)}
        if attr(el,"AXExpanded") as? Bool == true, app.isActive, verified(page), boxText() == "" {
            _ = AXUIElementSetAttributeValue(box,kAXFocusedAttribute as CFString,kCFBooleanTrue)
            Thread.sleep(forTimeInterval:0.2)
        }
    }
    func openPicker(_ el:Element) {
        closePicker(el)
        guard attr(el,"AXExpanded") as? Bool != true else {finish("picker")}
        rowsBefore = find(page,"AXMenuItem")
        for _ in 0..<2 {
            guard key(36,el) else {finish("picker")}
            if attr(el,"AXExpanded") as? Bool == true {return}
        }
        finish("picker")
    }
    func select(_ item: Element?, _ failure: String) {
        guard let item, key(36,item) else {
            closePicker(trigger)
            finish(failure)
        }
    }
    openPicker(trigger)
    if !matchesModel(selectedLabel(trigger),true) {
        let submenu = option {["选择模型","select model","choose model"].contains($0.lowercased())}
        if let submenu {select(submenu,"picker")}
        select(option {folded($0) == folded(desired)},"row")
    }
    guard let same = modelButton(), matchesModel(selectedLabel(same),true) else {finish("modelRow")}
    if !modelReady(), !effort.isEmpty {
        if attr(same,"AXExpanded") as? Bool != true {openPicker(same)}
        let levels = ["low","medium","high","xhigh","max","ultra","persistent"]
        func currentLevel() -> Int? {
            let key = folded(selectedLabel(same))
            guard let base = baseModels.first(where:{!$0.isEmpty && key.hasPrefix($0)}) else {return nil}
            let suffix = String(key.dropFirst(base.count))
            return levels.firstIndex {effortNames[$0]?.contains(suffix) == true}
        }
        guard let wanted = levels.firstIndex(of:effort) else {closePicker(same);finish("strength")}
        // The desktop may omit levels. Read the actual value after every step.
        for _ in levels {
            guard let index = currentLevel(), index != wanted else {break}
            if effort == "persistent" || levels[index] == "persistent" {
                select(option {effortNames["persistent"]?.contains(folded($0)) == true},"strength")
            } else {
                guard let slider = option({["强度","推理强度","effort","reasoning effort"].contains($0.lowercased())}),
                      key(index < wanted ? 124 : 123,slider) else {break}
            }
            guard let now = currentLevel(), abs(now-wanted) < abs(index-wanted) else {break}
        }
    }
    closePicker(same)
    guard verified(page) else {finish("anchor")}
    guard let selected = modelButton() else {finish("selector")}
    guard matchesModel(selectedLabel(selected),true) else {finish("modelRow")}
    guard modelReady() else {finish("strength")}
}

guard (command=="applyModel" && choice != nil && text.isEmpty) || ((command=="send" || creating) && !text.isEmpty) else {finish("editor")}
func correctProject() -> Bool {
    if !creating {return true}
    if codex { return projectControl(composerControls(box)) }
    var region = area
    for _ in 0..<3 {
        guard let p = parent(region), str(p,"AXRole") != "AXWebArea",
              find(p,"AXTextArea",12).count == 1, find(p,"AXButton",12).count < 22 else { break }
        region = p
    }
    let controls = find(region,"AXButton",12) + find(region,"AXPopUpButton",12)
    let matches = controls.filter { e in
        if folder.isEmpty {
            guard let url = attr(page,"AXURL") as? URL else {return false}
            return outsideAntigravityProject(url,name(e))
        }
        let label = name(e)
        let path = str(e,"AXHelp")
        return (label == folder.lowercased() || path == folder) && !label.isEmpty
    }
    return matches.count == 1 && (folder.isEmpty || name(matches[0]) == URL(fileURLWithPath:folder).lastPathComponent.lowercased() || name(matches[0]) == folder.lowercased())
}
let initialText = draftOnly ? text : ""
checkComposer(initialText)
if command == "applyModel" && modelReady() {finish("ready")}
activateForAction()
guard verified(page) else {finish("wrong")}
checkComposer(initialText)
if creating && codex && !correctProject() {finish("project")}
if !draftOnly {chooseModel()}
guard verified(page),modelReady() else {finish("model")}
if command == "applyModel" { finish("ready") }
if creating && codex && !correctProject() {finish("project")}
let focus = AXUIElementSetAttributeValue(box,kAXFocusedAttribute as CFString,kCFBooleanTrue)
guard focus == .success else {finish("editor")}
Thread.sleep(forTimeInterval:0.18)
// Changing focus can cause the editor to remount. Only use the verified,
// still-empty editor, and never fall back to global keyboard input.
guard verified(page) else {finish("anchor")}
checkComposer(initialText)
if !draftOnly {
    _ = AXUIElementSetAttributeValue(box,kAXSelectedTextAttribute as CFString,text as CFString)
    Thread.sleep(forTimeInterval:0.24)
    if boxText() == "" {
        guard verified(page), modelReady(), boxText() == "" else {finish("write")}
        _ = AXUIElementSetAttributeValue(box,kAXValueAttribute as CFString,text as CFString)
        Thread.sleep(forTimeInterval:0.24)
    }
    // An Electron field may acknowledge AX writes without receiving any text.
    // Never retry a partial write or type into a different field.
    if boxText() == "" {
        guard text.utf16.count <= 512, text.rangeOfCharacter(from: .controlCharacters) == nil,
              text.allSatisfy({String($0).utf16.count <= 4}),
              verified(page), modelReady(), let current = container(), CFEqual(current,area) else {finish("insert")}
        var prefix = ""
        for char in text {
            guard app.isActive, (codex ? str(page,"AXTitle") == pageTitle : currentPage(page)),
                  let focused = attr(root,"AXFocusedUIElement"), CFEqual(focused,box) else {finish("focus")}
            guard let value = boxText(),
                  prefix.hasPrefix(value.replacingOccurrences(of:"\u{00a0}",with:" ")) else {finish("partial")}
            let units = Array(String(char).utf16)
            let (key,flags) = codex ? printableKey(char) : (CGKeyCode(0), CGEventFlags())
            for down in [true,false] {
                guard let event = CGEvent(keyboardEventSource:nil, virtualKey:key, keyDown:down) else {finish("write")}
                event.flags = flags
                event.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)
                event.postToPid(app.processIdentifier)
            }
            prefix.append(char)
            Thread.sleep(forTimeInterval:0.012)
        }
        Thread.sleep(forTimeInterval:0.25)
    }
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
    checkComposer(text)
    if codex && !queued && !pending {
        // Codex can acknowledge AXPress on its arrow while leaving the
        // composer untouched. Submit once to the verified focused editor.
        guard app.isActive, verified(page), let current = container(), CFEqual(area,current),
              modelReady(), correctProject(), boxText() == text,
              let focused = attr(root,"AXFocusedUIElement"), CFEqual(box,focused),
              let down = CGEvent(keyboardEventSource:nil, virtualKey:36, keyDown:true),
              let up = CGEvent(keyboardEventSource:nil, virtualKey:36, keyDown:false) else {finish("focus")}
        down.flags = []
        up.flags = []
        down.postToPid(app.processIdentifier)
        up.postToPid(app.processIdentifier)
    } else { press(button) }
    if creating {
        if !codex {finish("sent")}
        // AXPress can succeed before the client processes the submission.
        // Keep the window active until it clears the draft or navigates.
        for _ in 0..<30 {
            Thread.sleep(forTimeInterval:0.12)
            if boxText() == "" || str(page,"AXTitle") != pageTitle {finish("sent")}
        }
        if boxText() == text {finish("unconfirmed")}
        finish("uncertain")
    }
    for _ in 0..<15 {
        Thread.sleep(forTimeInterval:0.12)
        if currentPage(page), let now=attr(box,"AXValue") as? String, normalized(now).isEmpty {finish(queued ? "queued" : "sent")}
    }
    finish("uncertain")
}
if verified(page), let current=attr(box,"AXValue") as? String, current.isEmpty {finish("empty")}
finish("write")
