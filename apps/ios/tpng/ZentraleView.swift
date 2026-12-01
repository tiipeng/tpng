import SafariServices
import SwiftUI
import WebKit

/// The Zentrale of the connected company, full screen. Its own pages are made for the phone (safe areas, tab bar);
/// the app adds what a browser tab cannot: it stays signed in, pulls to refresh, opens other sites in Safari, says
/// when the Mac cannot be reached and goes back to the connect screen when the sign-in has ended.
struct ZentraleScreen: View {
    @Environment(AppModel.self) private var model
    let base: URL
    let start: URL
    @State private var state: LoadState = .loading
    @State private var reload = 0

    enum LoadState: Equatable { case loading, shown, unreachable(String) }

    var body: some View {
        ZStack {
            Palette.background.ignoresSafeArea()
            ZentraleWebView(base: base, start: start, reload: reload, state: $state,
                            signedOut: { model.signedOut() }, refused: { model.linkRefused() })
                .ignoresSafeArea()
                .opacity(state == .shown ? 1 : 0)
            switch state {
            case .loading:
                ProgressView().controlSize(.large)
            case .unreachable(let why):
                Unreachable(host: base.host ?? base.absoluteString, why: why,
                            retry: { state = .loading; reload += 1 }, disconnect: { model.disconnect() })
            case .shown:
                EmptyView()
            }
        }
    }
}

private struct Unreachable: View {
    let host: String
    let why: String
    let retry: () -> Void
    let disconnect: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 40, weight: .regular))
                .foregroundStyle(Palette.secondary)
            Text("The Zentrale cannot be reached")
                .font(.title3.weight(.semibold))
                .foregroundStyle(Palette.ink)
            Text("Is the Mac on and online? \(host)")
                .font(.callout)
                .foregroundStyle(Palette.secondary)
                .multilineTextAlignment(.center)
            Text(why)
                .font(.footnote)
                .foregroundStyle(Palette.secondary.opacity(0.8))
                .multilineTextAlignment(.center)
            Button("Try again", action: retry)
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .padding(.top, 8)
            Button("Connect another company", action: disconnect)
                .font(.callout)
        }
        .padding(32)
        .frame(maxWidth: 420)
    }
}

struct ZentraleWebView: UIViewRepresentable {
    let base: URL
    let start: URL
    let reload: Int
    @Binding var state: ZentraleScreen.LoadState
    let signedOut: () -> Void
    let refused: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // the Zentrale's sign-in cookie stays for its 90 days
        config.applicationNameForUserAgent = "tpng-ios/" + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1")
        config.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = UIColor(Palette.background)
        web.scrollView.contentInsetAdjustmentBehavior = .never // the pages keep their own safe-area spacing
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pulled(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        context.coordinator.lastReload = reload
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.lastReload != reload {
            context.coordinator.lastReload = reload
            web.load(URLRequest(url: web.url?.host == base.host ? web.url ?? base : base))
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: ZentraleWebView
        var lastReload = 0

        init(_ parent: ZentraleWebView) { self.parent = parent }

        @objc func pulled(_ control: UIRefreshControl) {
            (control.superview?.superview as? WKWebView)?.reload()
        }

        private func ours(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.host == parent.base.host && url.port == parent.base.port
        }

        private func openOutside(_ url: URL) {
            if ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
               let top = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first {
                var shown = top
                while let next = shown.presentedViewController { shown = next }
                shown.present(SFSafariViewController(url: url), animated: true)
            } else {
                UIApplication.shared.open(url)
            }
        }

        func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            if url.scheme == "tpng" {
                UIApplication.shared.open(url, options: [:], completionHandler: nil) // the app's own links, for example to connect another company
                return .cancel
            }
            if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return .allow }
            if ours(url) { return .allow }
            if action.targetFrame?.isMainFrame == false { return .allow } // embedded content of the page itself
            openOutside(url)
            return .cancel
        }

        func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            if response.isForMainFrame, let http = response.response as? HTTPURLResponse {
                if http.statusCode == 401 {
                    parent.signedOut()
                    return .cancel
                }
                if http.statusCode == 403, http.url?.path == "/signin" {
                    parent.refused()
                    return .cancel
                }
            }
            return .allow
        }

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            web.scrollView.refreshControl?.endRefreshing()
            parent.state = .shown
        }

        func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(web, error) }

        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(web, error) }

        private func failed(_ web: WKWebView, _ error: Error) {
            web.scrollView.refreshControl?.endRefreshing()
            let e = error as NSError
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
            if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // a cancelled navigation (our own decision)
            parent.state = .unreachable(e.localizedDescription)
        }

        func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.reload() }

        // target="_blank" links: other sites open in Safari, the Zentrale's own in place
        func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url {
                if ours(url) { web.load(action.request) } else { openOutside(url) }
            }
            return nil
        }

        // the Zentrale's alert() and confirm() as native dialogs
        func webView(_ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                present(message, buttons: [(String(localized: "OK"), .default, { done.resume() })])
            }
        }

        func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
            await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
                present(message, buttons: [(String(localized: "Cancel"), .cancel, { done.resume(returning: false) }),
                                           (String(localized: "OK"), .default, { done.resume(returning: true) })])
            }
        }

        private func present(_ message: String, buttons: [(String, UIAlertAction.Style, () -> Void)]) {
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            for (title, style, action) in buttons { alert.addAction(UIAlertAction(title: title, style: style) { _ in action() }) }
            guard var top = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first else {
                buttons.last?.2()
                return
            }
            while let next = top.presentedViewController { top = next }
            top.present(alert, animated: true)
        }
    }
}
