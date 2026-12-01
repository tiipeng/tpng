import Foundation

/// Where a company's Zentrale is and how this phone signs in, read from what the founder pastes: the bot's answer to
/// /zentrale, the sign-in link alone, or the bare address (a Zentrale in Tailscale needs no key). The key is used once
/// to set the Zentrale's own cookie and is never stored by the app.
struct Connection: Equatable {
    /// Scheme, host and port of the Zentrale.
    let base: URL
    /// The sign-in link with its key; nil when the address alone is enough.
    let signIn: URL?

    init?(text: String) {
        let words = text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        var candidate = words.first { $0.lowercased().hasPrefix("https://") || $0.lowercased().hasPrefix("http://") }
        if candidate == nil, words.count == 1, let only = words.first, only.contains("."), !only.contains("://") {
            candidate = "https://" + only
        }
        guard let link = candidate, let parts = URLComponents(string: link), let scheme = parts.scheme?.lowercased(),
              ["http", "https"].contains(scheme), let host = parts.host, !host.isEmpty else { return nil }
        var root = URLComponents()
        root.scheme = scheme
        root.host = host
        root.port = parts.port
        guard let base = root.url else { return nil }
        self.base = base
        if let key = parts.queryItems?.first(where: { $0.name == "t" })?.value, !key.isEmpty {
            var signIn = root
            signIn.path = "/signin"
            signIn.queryItems = [URLQueryItem(name: "t", value: key)]
            self.signIn = signIn.url
        } else {
            self.signIn = nil
        }
    }

    /// The page to open first: the sign-in link once, otherwise the Zentrale itself.
    var start: URL { signIn ?? base }
}

/// The company this phone is connected to; only its address is kept.
enum SavedCompany {
    private static let key = "zentrale"

    static func load(_ defaults: UserDefaults = .standard) -> URL? {
        defaults.string(forKey: key).flatMap(URL.init(string:))
    }

    static func save(_ base: URL?, _ defaults: UserDefaults = .standard) {
        if let base { defaults.set(base.absoluteString, forKey: key) } else { defaults.removeObject(forKey: key) }
    }
}
