import AppKit
import WebKit
import UniformTypeIdentifiers

/// Web content lives in sibling views. The app bridge, local cookie jar
/// and upload handler are never installed in those views.
@MainActor
final class PreviewTabs: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private weak var parent: WKWebView?
    private let base: String
    private let store = WKWebsiteDataStore.nonPersistent()
    private var pages: [String: WKWebView] = [:]
    private var observations: [String: [NSKeyValueObservation]] = [:]
    private var failed = Set<String>()
    private var active: String?
    private var covered = true

    init(parent: WKWebView, base: String) {
        self.parent = parent
        self.base = base
    }

    private func accepted(_ url: URL?) -> Bool {
        guard let u = url, let scheme = u.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = u.host, !host.isEmpty, u.user == nil, u.password == nil,
              u.absoluteString.utf8.count <= 8192 else { return false }
        let loopback = ["localhost", "127.0.0.1", "[::1]", "::1"]
        return !loopback.contains(host.lowercased()) || u.port != URL(string: base)?.port
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let app = parent, message.webView === app, message.frameInfo.isMainFrame,
              app.url?.absoluteString.hasPrefix(base) == true,
              message.frameInfo.request.url?.absoluteString.hasPrefix(base) == true,
              let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return }
        if cmd == "closeAll" { closeAll(); return }
        if cmd == "save" { saveCopy(body); return }
        guard let id = body["id"] as? String, UUID(uuidString: id) != nil else { return }
        if cmd == "show" {
            guard let text = body["url"] as? String, let url = URL(string: text), accepted(url) else { return }
            show(id, url: url)
            return
        }
        guard let page = pages[id] else { return }
        if cmd == "close" { close(id); return }
        guard id == active else { return }
        switch cmd {
        case "hide":
            active = nil
            page.isHidden = true
        case "cover":
            covered = true
            page.isHidden = true
        case "place":
            guard let container = app.superview,
                  let x = body["x"] as? CGFloat, let y = body["y"] as? CGFloat,
                  let w = body["w"] as? CGFloat, let h = body["h"] as? CGFloat,
                  [x,y,w,h].allSatisfy({ $0.isFinite && $0 >= 0 && $0 < 100000 }),
                  y >= 62, w > 0, h > 0 else { page.isHidden = true; return }
            let top = container.isFlipped ? y : container.bounds.height - y - h
            let frame = NSRect(x: x, y: top, width: w, height: h).intersection(container.bounds)
            guard !frame.isEmpty else { page.isHidden = true; return }
            covered = body["hidden"] as? Bool ?? true
            page.frame = frame
            page.isHidden = covered || failed.contains(id)
        case "back": if page.canGoBack { page.goBack() }
        case "forward": if page.canGoForward { page.goForward() }
        case "reload": page.reload()
        case "navigate":
            guard let text = body["url"] as? String, let url = URL(string: text), accepted(url) else { return }
            page.load(URLRequest(url:url))
        default: break
        }
    }

    private func show(_ id: String, url: URL) {
        guard let container = parent?.superview else { return }
        if let current = active { pages[current]?.isHidden = true }
        active = id
        covered = true
        if let existing = pages[id] { report(existing); return }
        guard pages.count < 12 else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        let page = WKWebView(frame: .zero, configuration: config)
        page.isHidden = true
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = true
        pages[id] = page
        container.addSubview(page)
        observations[id] = [
            page.observe(\.url, options: [.new]) { [weak self] p, _ in
                DispatchQueue.main.async { self?.report(p) }
            },
            page.observe(\.title, options: [.new]) { [weak self] p, _ in
                DispatchQueue.main.async { self?.report(p) }
            },
            page.observe(\.isLoading, options: [.new]) { [weak self] p, _ in
                DispatchQueue.main.async { self?.report(p) }
            }
        ]
        page.load(URLRequest(url: url))
    }

    private func report(_ page: WKWebView) {
        guard let id = active, pages[id] === page, let app = parent,
              app.url?.absoluteString.hasPrefix(base) == true else { return }
        let data: [String: Any] = [
            "id":id, "title":String((page.title ?? "").prefix(250)),
            "url": accepted(page.url) ? (page.url?.absoluteString ?? "") : "",
            "loading":page.isLoading, "failed":failed.contains(id),
            "canBack":page.canGoBack, "canForward":page.canGoForward
        ]
        app.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('okh-browser', {detail: info}))",
                                arguments:["info":data], in:nil, in:.page, completionHandler:nil)
    }

    private func close(_ id: String) {
        if active == id { active = nil }
        observations.removeValue(forKey: id)
        let page = pages.removeValue(forKey: id)
        page?.stopLoading()
        page?.removeFromSuperview()
        failed.remove(id)
    }

    func closeAll() {
        for id in Array(pages.keys) { close(id) }
    }

    private func saveCopy(_ body: [String:Any]) {
        guard let window = parent?.window, window.attachedSheet == nil,
              let name = body["name"] as? String else { return }
        let data: Data
        let type: UTType
        if let text = body["text"] as? String {
            data = Data(text.utf8)
            type = UTType(filenameExtension: (name as NSString).pathExtension, conformingTo: .plainText) ?? .plainText
        } else if let encoded = body["data"] as? String, let bytes = Data(base64Encoded: encoded),
                  let src = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let uti = CGImageSourceGetType(src) as? String, let imageType = UTType(uti),
                  [.png,.jpeg,.webP].contains(imageType) {
            data = bytes
            type = imageType
        } else { return }
        guard data.count <= 8388608 else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.nameFieldStringValue = URL(fileURLWithPath: name).lastPathComponent
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let target = panel.url else { return }
            do { try data.write(to: target, options: .atomic) }
            catch { NSAlert(error:error).runModal() }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard accepted(action.request.url), !action.shouldPerformDownload else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame == nil {
            if action.navigationType == .linkActivated, let url = action.request.url {
                webView.load(URLRequest(url:url))
            }
            decisionHandler(.cancel)
        } else { decisionHandler(.allow) }
    }

    func webView(_ page: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if let id = active, pages[id] === page {
            failed.remove(id)
            page.isHidden = covered
            report(page)
        }
    }

    func webView(_ page: WKWebView, didFinish navigation: WKNavigation!) {
        if let id = pages.first(where: { $0.value === page })?.key {
            failed.remove(id)
            page.isHidden = id != active || covered
        }
        report(page)
    }

    private func errorPage(_ page: WKWebView, _ error: Error?) {
        if let error, (error as NSError).code == URLError.cancelled.rawValue { return }
        guard let id = pages.first(where: { $0.value === page })?.key else { return }
        failed.insert(id)
        page.isHidden = true
        report(page)
    }

    func webView(_ page: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        errorPage(page, error)
    }

    func webView(_ page: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        errorPage(page, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { errorPage(webView, nil) }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        completionHandler(nil)
    }
}
