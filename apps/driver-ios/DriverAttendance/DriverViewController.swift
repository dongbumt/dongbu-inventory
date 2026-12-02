import UIKit
import WebKit

@MainActor
final class DriverViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private static let host = "dongbumt.github.io"
    private static let path = "/dongbu-inventory/driver-attendance.html"
    private static let page = URL(string: "https://\(host)\(path)?native=1")!
    private static let channel = "DBMTDriverNative"

    private let tracker = DriverLocationTracker()
    private var webView: WKWebView!
    private let retryButton = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.95, green: 0.96, blue: 0.95, alpha: 1)

        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(DriverMessageHandler(owner: self), name: Self.channel)
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        retryButton.setTitle("배송기사 화면 다시 열기", for: .normal)
        retryButton.titleLabel?.font = .preferredFont(forTextStyle: .body)
        retryButton.addTarget(self, action: #selector(loadDriverPage), for: .touchUpInside)
        retryButton.isHidden = true
        retryButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(retryButton)

        let safeArea = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            webView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor),
            retryButton.centerXAnchor.constraint(equalTo: safeArea.centerXAnchor),
            retryButton.centerYAnchor.constraint(equalTo: safeArea.centerYAnchor),
            retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])

        tracker.onStatusChange = { [weak self] status in self?.sendStatus(status) }
        loadDriverPage()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        NotificationCenter.default.addObserver(
            self, selector: #selector(updateLocationAuthorization),
            name: UIApplication.didBecomeActiveNotification, object: nil
        )
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        NotificationCenter.default.removeObserver(self, name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func updateLocationAuthorization() {
        tracker.refreshAuthorization()
    }

    @objc private func loadDriverPage() {
        retryButton.isHidden = true
        webView.load(URLRequest(url: Self.page))
    }

    private static func isTrustedPage(_ url: URL?) -> Bool {
        guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme == "https" && parts.host == host &&
            (parts.port == nil || parts.port == 443) && parts.user == nil && parts.password == nil &&
            parts.percentEncodedPath == path
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let url = action.request.url
        if action.targetFrame?.isMainFrame == true && Self.isTrustedPage(url) {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
           Self.isTrustedPage(action.sourceFrame.request.url), let url, url.scheme == "https" {
            UIApplication.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled {
            retryButton.isHidden = false
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadDriverPage()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
    ) {
        guard frame.isMainFrame, Self.isTrustedPage(frame.request.url), Self.isTrustedPage(webView.url),
              presentedViewController == nil, view.window != nil else {
            completionHandler(false)
            return
        }
        let alert = UIAlertController(title: "동부엠티 배송기사", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "취소", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "확인", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == Self.channel, message.webView === webView,
              message.frameInfo.isMainFrame,
              origin.`protocol` == "https", origin.host == Self.host, origin.port == 0 || origin.port == 443,
              Self.isTrustedPage(message.frameInfo.request.url), Self.isTrustedPage(webView.url),
              let json = message.body as? String, json.utf8.count <= 2048,
              let payload = try? JSONDecoder().decode(DriverMessage.self, from: Data(json.utf8)) else { return }

        switch payload.type {
        case "start":
            guard let token = payload.token, (16...512).contains(token.utf8.count),
                  let attendanceId = payload.attendanceId else { return }
            tracker.start(token: token, attendanceId: attendanceId, interactive: payload.interactive == true)
        case "stop":
            tracker.stop()
        case "status":
            sendStatus(tracker.status)
        default:
            break
        }
    }

    private func sendStatus(_ status: DriverLocationTracker.Status) {
        guard Self.isTrustedPage(webView.url), let data = try? JSONEncoder().encode(status),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('dbmt-native-tracking-status',{detail:\(json)}));")
    }

    private struct DriverMessage: Decodable {
        let type: String
        let token: String?
        let attendanceId: UUID?
        let interactive: Bool?
    }
}

@MainActor
private final class DriverMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: DriverViewController?

    init(owner: DriverViewController) {
        self.owner = owner
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receive(message)
    }
}
