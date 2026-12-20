// Act only on the verified chat's accessibility elements. Never paste or send
// global keystrokes: focus may move to another application during a request.
import AppKit
import ApplicationServices

typealias Element = AXUIElement
let input = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String:Any] ?? [:]
let command = input["command"] as? String ?? ""
let codex = input["agent"] as? String == "codex"
let title = input["title"] as? String ?? ""
let anchors = input["anchors"] as? [String] ?? []
let uuid = input["uuid"] as? String ?? ""
let text = input["text"] as? String ?? ""
let pending = input["pending"] as? Bool == true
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
let apps = NSRunningApplication.runningApplications(withBundleIdentifier:bundle)
guard apps.count == 1,let app=apps.first,
      let url=app.bundleURL, url.deletingLastPathComponent().path == "/Applications" else {finish("closed")}
activated = app
_ = app.activate(options: [])
let root=AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root,2)
_ = AXUIElementSetAttributeValue(root,"AXManualAccessibility" as CFString,kCFBooleanTrue)
Thread.sleep(forTimeInterval:0.5)
func currentPage(_ page:Element) -> Bool {
    guard let url=attr(page,"AXURL") as? URL else {return false}
    if codex {
        return url.scheme == "app" && !title.isEmpty && normalized(str(page,"AXTitle")) == normalized(title)
    }
    return !uuid.isEmpty && url.host == "127.0.0.1" && url.path == "/c/"+uuid
}
func verified(_ page:Element) -> Bool {
    guard currentPage(page) else {return false}
    if !codex {return true}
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
guard candidates.count==1, let page=candidates.first, verified(page) else {finish("wrong")}
let editors=find(page,"AXTextArea").filter { e in
    !codex || ((attr(e,"AXDOMClassList") as? [String] ?? []).contains("ProseMirror") &&
       (name(e).contains("codex") || name(e).isEmpty))
}
guard editors.count == 1,let box=editors.first else {finish("editor")}
func container() -> Element? {
    var p=parent(box)
    if codex {return p}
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
let active=buttons(stops)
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
guard command=="send", !text.isEmpty else {finish("editor")}
guard let draft=attr(box,"AXValue") as? String, normalized(draft).isEmpty,
      !find(area,"AXButton").contains(where:{name($0).contains("remove attachment") || name($0).contains("移除附件")}) else {finish("draft")}
guard verified(page), normalized(str(box,"AXValue")).isEmpty else {finish("wrong")}
let focus = AXUIElementSetAttributeValue(box,kAXFocusedAttribute as CFString,kCFBooleanTrue)
guard focus == .success else {finish("editor")}
// Changing focus can cause the editor to remount. Only use the verified,
// still-empty editor, and never fall back to global keyboard input.
guard verified(page), let empty=attr(box,"AXValue") as? String, empty.isEmpty else {finish("draft")}
if AXUIElementSetAttributeValue(box,kAXSelectedTextAttribute as CFString,text as CFString) != .success {
    guard verified(page), let value=attr(box,"AXValue") as? String, value.isEmpty,
          AXUIElementSetAttributeValue(box,kAXValueAttribute as CFString,text as CFString) == .success else {finish("write")}
}
for _ in 0..<16 {
    Thread.sleep(forTimeInterval:0.12)
    let actions=buttons(sends)
    if actions.count != 1 {continue}
    guard normalized(str(box,"AXValue")) == normalized(text),let button=actions.first else {finish("write")}
    let queued=name(button).hasPrefix("queue") || name(button).contains("队")
    press(button)
    for _ in 0..<15 {
        Thread.sleep(forTimeInterval:0.12)
        if currentPage(page), let now=attr(box,"AXValue") as? String, normalized(now).isEmpty {finish(queued ? "queued" : "sent")}
    }
    finish("uncertain")
}
if verified(page), let current=attr(box,"AXValue") as? String, current.isEmpty {finish("empty")}
finish("write")
