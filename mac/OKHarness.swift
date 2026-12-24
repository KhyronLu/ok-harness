import AppKit
import UserNotifications
import WebKit

@main
final class Harness: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, UNUserNotificationCenterDelegate {
    private var window: NSWindow!
    private let view = WKWebView(frame: .zero)
    private lazy var preview = PreviewTabs(parent: view, base: base)
    private let port = Int(ProcessInfo.processInfo.environment["OKH_PORT"] ?? "") ?? 43127
    private var base: String { "http://127.0.0.1:\(port)/" }
    private let launched = Date()
    private var loads = 0
    private var webExits = 0
    private var recoveries: [Date] = []
    private var failing = false
    private var requestedRoom: String?

    static func main() {
        if SystemJobs.run(CommandLine.arguments) { return }
        let app = NSApplication.shared
        let delegate = Harness()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Set before launch finishes, so a click that opened the app arrives too.
        if Bundle.main.bundleIdentifier != nil { UNUserNotificationCenter.current().delegate = self }
        if misplaced() { return }
        let menu = NSMenu()
        let main = NSMenu()
        let item = menu.addItem(withTitle: "OK Harness", action: nil, keyEquivalent: "")
        item.submenu = main
        main.addItem(withTitle: "运行状态…", action: #selector(showStatus), keyEquivalent: "").target = self
        main.addItem(.separator())
        main.addItem(withTitle: "在浏览器打开", action: #selector(browser), keyEquivalent: "b").target = self
        main.addItem(withTitle: "重新连接", action: #selector(reconnect), keyEquivalent: "r").target = self
        main.addItem(.separator())
        main.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        main.addItem(withTitle: "退出 OK Harness", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "编辑")
        menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
        for (title, selector, key) in [("撤销","undo:","z"), ("重做","redo:","Z"), ("剪切","cut:","x"), ("复制","copy:","c"), ("粘贴","paste:","v"), ("全选","selectAll:","a")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        window = NSWindow(contentRect: NSRect(x: 0,y: 0,width: 1280,height: 820),styleMask: [.titled,.resizable,.miniaturizable,.closable],backing: .buffered,defer: false)
        window.title = "OK Harness"
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 520,height: 490)
        window.center()
        window.setFrameAutosaveName("OKHarness")
        view.navigationDelegate = self
        view.uiDelegate = self
        let container = NSView(frame: window.contentView!.bounds)
        window.contentView = container
        view.frame = container.bounds
        view.autoresizingMask = [.width, .height]
        view.configuration.userContentController.add(preview, name: "okhPreview")
        container.addSubview(view)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        reconnect()
    }

    @objc func browser() { connect(external: true) }
    @objc func reconnect() { connect(external: false) }

    // Only process-local counters. Never log window titles or conversation contents.
    @objc private func showStatus() {
        let alert = NSAlert()
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let start = DateFormatter.localizedString(from: launched, dateStyle: .medium, timeStyle: .medium)
        alert.messageText = "OK Harness \(version) · 运行状态"
        alert.informativeText = """
        启动时间  \(start)
        应用进程号  \(ProcessInfo.processInfo.processIdentifier)
        主页面加载次数  \(loads)
        网页进程异常退出次数  \(webExits)

        窗口切换不会改变启动时间和进程号。
        """
        alert.beginSheetModal(for: window)
    }

    // From a disk image, or a download macOS runs from a temporary copy, the
    // background service would keep that place busy and lose its files later.
    private func misplaced() -> Bool {
        let url = Bundle.main.bundleURL
        let readOnly = (try? url.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true
        guard readOnly || url.path.contains("/AppTranslocation/") else { return false }
        let alert = NSAlert()
        alert.messageText = "请先把 OK Harness 放进「应用程序」"
        alert.informativeText = "现在是从磁盘映像或临时位置打开的，这样后台服务无法稳定运行。把图标拖到「应用程序」后，再从那里打开。"
        alert.addButton(withTitle: "打开「应用程序」文件夹")
        alert.addButton(withTitle: "退出")
        if alert.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications")) }
        NSApp.terminate(nil)
        return true
    }

    // A page process that died leaves a blank window. Load the page again, but
    // stop after a few times in a minute instead of reloading forever.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webExits += 1
        let now = Date()
        recoveries = recoveries.filter { now.timeIntervalSince($0) < 60 } + [now]
        if recoveries.count > 3 { failure("页面连续异常退出。对话都保存在本机，可以重试，或重新启动 Mac 后再打开。") }
        else { webView.reload() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let issue = error as NSError
        // Cancelled, or handed to the browser by the policy below.
        if issue.code == NSURLErrorCancelled || issue.domain == "WebKitErrorDomain" { return }
        failure("页面没有打开，后台服务可能刚刚停止。")
    }

    private func connect(external: Bool) {
        let task = Process()
        let pipe = Pipe()
        guard let root = Bundle.main.resourceURL else { return }
        task.executableURL = root.appendingPathComponent("node")
        task.arguments = [root.appendingPathComponent("server/main.mjs").path, "--desktop"]
        task.currentDirectoryURL = root
        task.environment = SystemJobs.environment(root)
        task.standardOutput = pipe
        task.terminationHandler = { process in
            let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
            let code = String(decoding: bytes,as: UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
            DispatchQueue.main.async {
                guard process.terminationStatus == 0,code.count == 43, let url = URL(string:self.base+"#"+code) else {
                    // On failure the service prints one line saying why.
                    self.failure(process.terminationStatus == 0 ? "" : String(code.suffix(200)))
                    return
                }
                if external { NSWorkspace.shared.open(url) }
                else {
                    self.preview.closeAll()
                    self.view.load(URLRequest(url:url))
                }
            }
        }
        do { try task.run() } catch { failure() }
    }

    func failure(_ reason: String = "") {
        if failing { return }
        failing = true
        let alert=NSAlert()
        alert.messageText="未能连接本地服务"
        alert.informativeText=reason.isEmpty ? "请检查端口 \(port)，然后重试。" : reason
        alert.addButton(withTitle: "重试")
        alert.addButton(withTitle: "稍后")
        let again = alert.runModal() == .alertFirstButtonReturn
        failing = false
        if again { recoveries = []; reconnect() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, webView.url?.absoluteString.hasPrefix(base) == true else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.prompt = "添加"
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url else { decisionHandler(.cancel);return }
        if url.absoluteString.hasPrefix(base) && action.targetFrame?.isMainFrame == true { decisionHandler(.allow);return }
        if action.targetFrame?.isMainFrame == false && ["about:srcdoc", "about:blank"].contains(url.absoluteString) {
            decisionHandler(.allow)
            return
        }
        if action.sourceFrame.isMainFrame && action.navigationType == .linkActivated && ["https","http"].contains(url.scheme) && url.user == nil && url.password == nil {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    // The service already left out the conversation the user is looking at.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound, .list])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let room = response.notification.request.content.userInfo["room"] as? String
        DispatchQueue.main.async {
            if let room, room.range(of: "^[0-9A-Za-z-]{8,64}$", options: .regularExpression) != nil {
                self.requestedRoom = room
                if self.loads > 0 { self.openRequestedRoom() }
            }
            if self.window?.isMiniaturized == true { self.window.deminiaturize(nil) }
            self.window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            done()
        }
    }

    private func openRequestedRoom() {
        guard let room = requestedRoom else { return }
        requestedRoom = nil
        view.evaluateJavaScript("localStorage.room='\(room)';window.dispatchEvent(new CustomEvent('okh-open',{detail:'\(room)'}))")
    }

    // Asked once, by the visible app, after its page has opened.
    private func askForNotifications() {
        guard Bundle.main.bundleIdentifier != nil, ProcessInfo.processInfo.environment["OKH_NOTIFY"] != "off" else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined else { return }
            center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loads += 1
        openRequestedRoom()
        if loads == 1 { askForNotifications() }
        #if HARNESS_QA
        DispatchQueue.main.asyncAfter(deadline:.now()+3){
            webView.evaluateJavaScript("Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent.includes('OKH跨端验收'))?.click()") { _, _ in
                DispatchQueue.main.asyncAfter(deadline:.now()+1.5) {
                    webView.evaluateJavaScript("""
                    (()=>{const ok=document.body.innerText.includes('跨端同步成功')
                    if(ok){const el=document.querySelector('textarea')
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'只回复「收到桌面端」，不使用工具。')
                    el.dispatchEvent(new Event('input',{bubbles:true}))}
                    return JSON.stringify([document.title,ok,document.querySelectorAll('.message').length])})()
                    """) { result, _ in
                        print(result as? String ?? "failed")
                        webView.evaluateJavaScript("if(document.body.innerText.includes('跨端同步成功'))document.querySelector('button.send')?.click()") { _,_ in
                            DispatchQueue.main.asyncAfter(deadline:.now()+1){NSApp.terminate(nil)}
                        }
                    }
                }
            }
        }
        #endif
    }
}
