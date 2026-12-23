import FirebaseStructuredLogger
import SwiftUI

struct ContentView: View {
    var body: some View {
        NavigationStack {
            List {
                Section("Press") {
                    ForEach(Trial.allCases, id: \.self) { trial in
                        Button(trial.title, fslAction: trial.step) { trial.run() }
                    }
                }
                SetupSection()
                ScreensSection()
                FeedbackSection()
                SentSection()
            }
            .fslScreen("Trials", route: "/trials")
            .navigationTitle("fsl smoke")
        }
    }
}

private struct SetupSection: View {
    @AppStorage("consent") private var consent = ConsentChoice.granted.rawValue
    @AppStorage("offline") private var isOffline = false

    var body: some View {
        Section("Consent and sending") {
            Picker("Consent", selection: $consent) {
                ForEach(ConsentChoice.allCases, id: \.rawValue) { choice in
                    Text(choice.rawValue).tag(choice.rawValue)
                }
            }
            .onChange(of: consent) { FSL.setConsent(ConsentChoice.saved.consent) }
            Toggle("Refuse every send", isOn: $isOffline.fslAction("refuse_sends"))
            Button("Send a test log", fslAction: "send_test_log") { FSL.sendTestLog() }
        }
    }
}

private struct ScreensSection: View {
    @State private var isShowingHelp = false

    var body: some View {
        Section("Screens") {
            NavigationLink("Open an order") {
                List {
                    Text("Order 42").fslView("OrderSummary")
                    Button("Log a warning here", fslAction: "warn_on_order") { FSL.warning("smoke: warning on the order screen") }
                }
                .fslScreen("Order", route: "/orders/:id", ids: ["42"])
            }
            Button("Open help", fslAction: "open_help") { isShowingHelp = true }
                .sheet(isPresented: $isShowingHelp) {
                    Button("Log a warning and close", fslAction: "warn_on_help") {
                        FSL.warning("smoke: warning on the help sheet")
                        isShowingHelp = false
                    }
                    .fslScreen("Help")
                }
        }
    }
}

private struct FeedbackSection: View {
    @State private var text = "smoke: feedback with a picture"

    var body: some View {
        Section("Feedback") {
            TextField("What happened", text: $text)
            Button("Send feedback with a picture", fslAction: "send_feedback") {
                let picture = ImageRenderer(content: Text(text).padding().background(.yellow)).uiImage?.pngData()
                FSL.sendFeedback(text, attachments: picture.map { ["screenshot.png": $0] } ?? [:])
            }
        }
    }
}

private struct SentSection: View {
    private let outbox = Outbox.shared

    var body: some View {
        Section("Given to the log function, newest first") {
            if !outbox.entries.isEmpty {
                ShareLink("Share all", items: outbox.files)
                Button("Clear this list") { outbox.clear() }
            }
            ForEach(outbox.entries) { entry in
                NavigationLink {
                    EntryView(file: entry.id)
                } label: {
                    VStack(alignment: .leading) {
                        Text(entry.title)
                        Text(entry.result).font(.caption).foregroundStyle(entry.result == "sent" ? .green : .orange)
                    }
                }
            }
        }
    }
}

private struct EntryView: View {
    let file: URL

    var body: some View {
        ScrollView {
            Text((try? String(contentsOf: file, encoding: .utf8)) ?? "unreadable")
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .padding()
        }
        .toolbar { ShareLink(item: file) }
    }
}
