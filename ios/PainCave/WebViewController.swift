import UIKit
import UniformTypeIdentifiers
import WebKit

/// Shows the shared React UI (out/ios/web) and connects it to the core.
final class WebViewController: UIViewController {
    private static let start = URL(string: "paincave://app/index.html")!
    private let core: Core
    private var webView: WKWebView!
    private var insets = ""

    init(core: Core) {
        self.core = core
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var prefersStatusBarHidden: Bool { true }

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(BundleFiles(), forURLScheme: "paincave")
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "core")
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isInspectable = true
        webView.isOpaque = false
        webView.backgroundColor = UIColor(named: "LaunchBackground")
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.allowsLinkPreview = false
        view = UIView()
        for child in [core.overlay.view, webView!] {
            child.frame = view.bounds
            child.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(child)
        }
        core.sendToUI = { [weak webView] in webView?.evaluateJavaScript("window.__paincaveEvent?.(\($0))") }
        core.share = { [weak self] in self?.share($0, at: $1) }
        webView.load(URLRequest(url: Self.start))
    }

    private func share(_ file: URL, at point: CGPoint) {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // iPadOS shows it as a popover and needs to know where
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(origin: point, size: CGSize(width: 1, height: 1))
        sheet.popoverPresentationController?.permittedArrowDirections = .up
        present(sheet, animated: true)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyInsets()
    }

    /// Leaves room for the window controls iPadOS draws over the top left corner of a windowed app.
    private func applyInsets(force: Bool = false) {
        let guide = view.edgeInsets(for: .safeArea(cornerAdaptation: .horizontal))
        let css = "--inset-left:\(guide.left)px;--inset-right:\(guide.right)px;--inset-top:\(guide.top)px"
        guard force || css != insets else { return }
        insets = css
        webView.evaluateJavaScript("document.documentElement.style.cssText = '\(css)'")
    }
}

extension WebViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { applyInsets(force: true) }

    /// iOS may drop the web view's process in the background. The ride lives in the core; the UI picks it up again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: Self.start))
    }
}

extension WebViewController: WKUIDelegate {
    /// Links (target=_blank) open in the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme == "https" { UIApplication.shared.open(url) }
        return nil
    }
}

extension WebViewController: WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: String], let method = body["method"], let args = body["args"] else {
            return replyHandler(nil, "Malformed message")
        }
        core.call(method: method, args: args, reply: replyHandler)
    }
}

/// Serves the bundled UI under paincave://app/ (module scripts don't load from file URLs).
private final class BundleFiles: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.resourceURL!.appending(path: "ios/web").standardizedFileURL

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        let file = root.appending(path: url.path()).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type": type, "Content-Length": String(data.count)
        ])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
