import Foundation
import Observation
import WebKit

/// What the app shows: the connect screen, or the Zentrale of the connected company.
@MainActor @Observable
final class AppModel {
    enum Screen: Equatable {
        case connect(note: String?)
        case zentrale(base: URL, start: URL)
    }

    private(set) var screen: Screen

    init() {
        if let base = SavedCompany.load() {
            screen = .zentrale(base: base, start: base)
        } else {
            screen = .connect(note: nil)
        }
    }

    /// Connects to the company in the pasted text; false if there is no address in it.
    @discardableResult
    func connect(_ text: String) -> Bool {
        guard let c = Connection(text: text) else { return false }
        SavedCompany.save(c.base)
        screen = .zentrale(base: c.base, start: c.start)
        return true
    }

    /// The Zentrale says this phone is not signed in (any more).
    func signedOut() {
        screen = .connect(note: String(localized: "This phone is not signed in any more. Send /zentrale to your bot and paste the new link."))
    }

    /// The sign-in link was refused.
    func linkRefused() {
        SavedCompany.save(nil)
        screen = .connect(note: String(localized: "The link is not valid. Send /zentrale to your bot and paste the newest one."))
    }

    /// Forgets the company and its sign-in on this phone.
    func disconnect() {
        SavedCompany.save(nil)
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        screen = .connect(note: nil)
    }

    /// tpng://connect?link=… connects, tpng://disconnect forgets the company.
    func open(_ url: URL) {
        guard url.scheme == "tpng" else { return }
        switch url.host {
        case "connect":
            let link = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "link" }?.value
            if let link { connect(link) }
        case "disconnect":
            disconnect()
        default:
            break
        }
    }
}
