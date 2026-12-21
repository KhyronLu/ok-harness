import AppKit
import WebKit

// Run the actual macOS browser bridge in an offscreen, disposable window.
// The fixture below has a separate data store from the installed app.
@main
@MainActor final class PreviewTest: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let container = NSView(frame: NSRect(x: 0, y: 0, width: 1480, height: 862))
    lazy var main: WKWebView = {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        return WKWebView(frame: container.bounds, configuration: config)
    }()
    static func main() {
        let app = NSApplication.shared
        let test = PreviewTest()
        app.delegate = test
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(test) { app.run() }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        Task {
            do {
                try await test()
                print("Verified native project discovery, preview, resizing, history, isolation and closing")
                exit(0)
            } catch {
                print("Native preview test failed", (error as NSError).domain)
                exit(1)
            }
        }
    }
    private func ensure(_ value: Bool, _ label: String) throws {
        if !value { throw NSError(domain: label, code: 1) }
    }
    private func until(_ label: String, _ check: () async throws -> Bool) async throws {
        for _ in 0..<150 {
            if try await check() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        try ensure(false,label)
    }
    private func script(_ js: String, in page: WKWebView? = nil) async throws -> Bool {
        try await (page ?? main).evaluateJavaScript(js) as? Bool ?? false
    }
    private var site: WKWebView? {
        container.subviews.compactMap { $0 as? WKWebView }.first { $0 !== self.main && !$0.isHidden }
    }
    // The test service replaces both native controls. No real client is used.
    func rejectedSends() async throws {
        for (agent, code) in [("codex","wrong"), ("antigravity","draft")] {
            try await until("select-" + agent) { try await self.script("""
            (()=>{if (document.querySelector('.timeline')?.textContent.includes('Native test for \(agent)')) return true
              document.querySelector('.project-row button[aria-expanded=false]')?.click()
              Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent.includes('QA-\(agent)'))?.click()
              return false})()
            """) }
            _ = try await script("""
            (()=>{window.qaPage=true
              const input=document.querySelector('.box textarea')
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'draft-\(agent)')
              input.dispatchEvent(new Event('input',{bubbles:true}))
              return true})()
            """)
            try await until("ready-" + agent) { try await self.script("!!document.querySelector('.box button.send:enabled')") }
            _ = try await script("document.querySelector('.box button.send').click();true")
            try await until("reject-" + agent) { try await self.script("""
              !!document.querySelector('.window-warning')?.textContent.includes('blocked-\(code)')
            """) }
            _ = try await script("document.querySelector('button[aria-label=检查原窗口]').click();true")
            try await until("recheck-" + agent) { try await self.script("""
              !!document.querySelector('small[role=status]')?.textContent.includes('已匹配原窗口')
            """) }
            try ensure(try await script("""
              window.qaPage === true && document.querySelector('.box textarea').value === 'draft-\(agent)'
              && !!document.querySelector('.box button.send:enabled')
            """), "draft-or-page-lost-" + agent)
        }
    }
    func test() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let base = env["QA_BASE"], base.hasPrefix("http://127.0.0.1:"),
              let fragment = env["QA_PAIR"], let url = URL(string:base+"#"+fragment) else {
            throw NSError(domain:"fixture",code:1)
        }
        window = NSWindow(contentRect: NSRect(x:-5000,y:-5000,width:1480,height:862),
                          styleMask:[.titled],backing:.buffered,defer:false)
        window.contentView = container
        let bridge = PreviewTabs(parent: main, base: base)
        main.configuration.userContentController.add(bridge, name:"okhPreview")
        container.addSubview(main)
        main.load(URLRequest(url:url))
        if env["QA_BLOCK_SEND"] == "1" {
            try await rejectedSends()
            return
        }
        try await until("missing-conversation") { try await self.script("""
        (()=>{if (document.querySelector('.rich a')) return true;
          Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent.includes('Fixture'))?.click()
          return false})()
        """) }
        _ = try await script("document.querySelector('.sync-intro button').click();true")
        try await until("project-preview") { try await self.script("document.querySelectorAll('.sync-project-row').length === 1") }
        try ensure(try await script("!document.querySelector('.sync-storage input').checked"), "unexpected-bulk-save")
        _ = try await script("document.querySelector('.project-sync button[type=submit]').click();true")
        try await until("project-list") { try await self.script("!document.querySelector('dialog[open]') && !!document.querySelector('.project-row')") }
        _ = try await script("document.querySelector('.rich a').click();true")
        do { try await until("separate-webview") { self.site?.title == "Isolated" } } catch {
            let state = try await main.evaluateJavaScript("JSON.stringify([!!window.webkit?.messageHandlers?.okhPreview,!!document.querySelector('.browser-pane'),document.querySelector('.native-browser')?.getBoundingClientRect(),document.querySelector('.browser-page')?.textContent.slice(0,80)])")
            print("Preview", state, "Web views", container.subviews.compactMap{ $0 as? WKWebView }.map{ ($0.frame,$0.isHidden,$0.title ?? "") })
            throw error
        }
        guard let page = site else { throw NSError(domain:"no-site",code:1) }
        try ensure(page.frame.width >= 300 && page.frame.maxY < container.bounds.maxY - 70, "placement")
        try ensure(page.configuration.websiteDataStore !== main.configuration.websiteDataStore, "cookie-store")
        try ensure(try await script("!window.webkit?.messageHandlers?.okhPreview",in:page), "bridge-leak")
        try await until("title") { try await self.script("document.querySelector('.tab-current')?.textContent.includes('Isolated')===true") }
        let originalWidth = page.frame.width
        _ = try await script("""
        (() => {const separator = document.querySelector('.browser-pane .divider')
          separator.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}))
          return true})()
        """)
        try await until("resize") { abs(page.frame.width - originalWidth + 40)<3 }
        _ = try await script("document.body.classList.add('resizing');true")
        try await until("drag-cover") { page.isHidden }
        _ = try await script("document.body.classList.remove('resizing');true")
        try await until("drag-restore") { !page.isHidden }
        _ = try await script("document.querySelector('.browser-pane .divider').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true")
        try await until("reset") { abs(page.frame.width - originalWidth)<3 }
        _ = try await script("document.querySelector('a').click();true",in:page)
        try await until("next-page") { page.title == "Second" }
        try await until("back-enabled") { try await self.script("!document.querySelector('button[title=后退]').disabled") }
        _ = try await script("document.querySelector('button[title=后退]').click();true")
        try await until("back") { page.title == "Isolated" }
        _ = try await script("document.querySelector('button[title=打开方式]').click();true")
        try await until("cover") { page.isHidden }
        _ = try await script("document.querySelector('.open-method button').click();true")
        try await until("uncover") { !page.isHidden }
        if env["QA_PUBLIC_GITHUB"] == "1" {
            _ = try await script("document.querySelectorAll('.rich a')[1].click();true")
            try await until("github") { self.site?.url?.host == "github.com" && self.site?.title?.lowercased().contains("ok-harness")==true }
            print("Verified public GitHub repository in native side view")
        }
        _ = try await script("document.querySelector('button[title=关闭预览]').click();true")
        try await until("removed") { self.container.subviews.count == 1 }
    }
}
