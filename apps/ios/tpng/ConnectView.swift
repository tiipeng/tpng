import SwiftUI

/// The first screen: the founder pastes the link the company's bot sends on /zentrale.
struct ConnectView: View {
    @Environment(AppModel.self) private var model
    let note: String?
    @State private var typed = ""
    @State private var problem: String?
    @FocusState private var typing: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                PingMark()
                    .frame(width: 64, height: 64)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 10) {
                    Text("Your company, on your phone")
                        .font(.system(size: 32, weight: .semibold))
                        .foregroundStyle(Palette.ink)
                    Text("See what your team is doing, answer the CEO and decide what waits for you.")
                        .font(.body)
                        .foregroundStyle(Palette.secondary)
                }
                if let message = problem ?? note {
                    Label(message, systemImage: "exclamationmark.circle")
                        .font(.callout)
                        .foregroundStyle(.red)
                        .accessibilityAddTraits(.isStaticText)
                }
                VStack(alignment: .leading, spacing: 14) {
                    Step(number: 1, text: "Send /zentrale to your company's bot in Telegram.")
                    Step(number: 2, text: "Copy the link it answers with.")
                    Step(number: 3, text: "Paste it here. It signs in this phone only.")
                }
                VStack(spacing: 12) {
                    Button {
                        use(UIPasteboard.general.string ?? "")
                    } label: {
                        Label("Paste the link", systemImage: "doc.on.clipboard")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    HStack(spacing: 8) {
                        TextField("Or type the link", text: $typed)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .submitLabel(.go)
                            .focused($typing)
                            .onSubmit { use(typed) }
                            .padding(.horizontal, 14)
                            .frame(height: 48)
                            .background(.white, in: RoundedRectangle(cornerRadius: 12))
                        Button("Connect") { use(typed) }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                            .disabled(typed.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 48)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.background.ignoresSafeArea())
    }

    private func use(_ text: String) {
        if model.connect(text) {
            problem = nil
        } else {
            problem = String(localized: "There is no link in that. Copy the whole answer of the bot, or just the link.")
        }
    }
}

private struct Step: View {
    let number: Int
    let text: LocalizedStringKey

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .font(.footnote.weight(.semibold).monospacedDigit())
                .foregroundStyle(Palette.secondary)
                .frame(width: 22, height: 22)
                .background(Circle().strokeBorder(Palette.secondary.opacity(0.35)))
            Text(text)
                .font(.body)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The tpng mark: two open rings around a yellow dot.
struct PingMark: View {
    var body: some View {
        Canvas { context, size in
            let unit = min(size.width, size.height) / 100
            let ink = GraphicsContext.Shading.color(Color(red: 0x16 / 255, green: 0x16 / 255, blue: 0x2E / 255))
            func ring(_ radius: CGFloat, _ dash: [CGFloat], _ rotate: Double) {
                var c = context
                c.translateBy(x: 50 * unit, y: 50 * unit)
                c.rotate(by: .degrees(rotate))
                let path = Path { $0.addArc(center: .zero, radius: radius * unit, startAngle: .zero, endAngle: .degrees(360), clockwise: false) }
                c.stroke(path, with: ink, style: StrokeStyle(lineWidth: 6 * unit, lineCap: .round, dash: dash.map { $0 * unit }))
            }
            ring(44, [206, 70], -52)
            ring(30, [132, 57], -58)
            let dot = Path(ellipseIn: CGRect(x: 35 * unit, y: 35 * unit, width: 30 * unit, height: 30 * unit))
            context.fill(dot, with: .color(Color(red: 1, green: 0xD4 / 255, blue: 0x3B / 255)))
            context.stroke(dot, with: ink, lineWidth: 5.5 * unit)
        }
    }
}
