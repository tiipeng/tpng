import SwiftUI

@main
struct TpngApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onOpenURL { model.open($0) }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        switch model.screen {
        case .connect(let note):
            ConnectView(note: note)
        case .zentrale(let base, let start):
            ZentraleScreen(base: base, start: start)
                .id(start)
        }
    }
}

/// The app's colours: the Zentrale's light grey, ink and the accent.
enum Palette {
    static let background = Color(red: 0xF5 / 255, green: 0xF5 / 255, blue: 0xF7 / 255)
    static let ink = Color(red: 0x1D / 255, green: 0x1D / 255, blue: 0x1F / 255)
    static let secondary = Color(red: 0x6E / 255, green: 0x6E / 255, blue: 0x73 / 255)
}
