import Foundation
import Testing
@testable import tpng

/// The connect screen takes whatever the founder pastes and keeps only the address.
struct ConnectionTests {
    @Test func readsTheBotsWholeAnswer() throws {
        let text = "Zentrale: https://hq.example.org/signin?t=abc123\nThe link signs in this device. Don't pass it on."
        let c = try #require(Connection(text: text))
        #expect(c.base.absoluteString == "https://hq.example.org")
        #expect(c.signIn?.absoluteString == "https://hq.example.org/signin?t=abc123")
        #expect(c.start == c.signIn)
    }

    @Test func keepsThePortAndDropsAnythingElse() throws {
        let c = try #require(Connection(text: "http://192.168.1.20:8790/signin?t=k&x=1#top"))
        #expect(c.base.absoluteString == "http://192.168.1.20:8790")
        #expect(c.signIn?.absoluteString == "http://192.168.1.20:8790/signin?t=k")
    }

    @Test func anAddressWithoutKeyOpensTheZentraleItself() throws {
        let c = try #require(Connection(text: "  mac.tail1234.ts.net:8443 "))
        #expect(c.base.absoluteString == "https://mac.tail1234.ts.net:8443")
        #expect(c.signIn == nil)
        #expect(c.start == c.base)
    }

    @Test func textWithoutAnAddressIsNoConnection() {
        #expect(Connection(text: "") == nil)
        #expect(Connection(text: "send /zentrale to the bot") == nil)
        #expect(Connection(text: "ftp://example.org") == nil)
    }

    @Test func onlyTheAddressIsKept() throws {
        let defaults = try #require(UserDefaults(suiteName: "tpng-tests"))
        let c = try #require(Connection(text: "https://hq.example.org/signin?t=secret"))
        SavedCompany.save(c.base, defaults)
        #expect(SavedCompany.load(defaults)?.absoluteString == "https://hq.example.org")
        #expect(defaults.dictionaryRepresentation().values.contains { "\($0)".contains("secret") } == false)
        SavedCompany.save(nil, defaults)
        #expect(SavedCompany.load(defaults) == nil)
    }
}
