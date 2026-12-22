import SwiftUI

struct ContentView: View {
    private let store = RecordStore.shared
    @AppStorage(throwHookSetting) private var recordsThrows = true

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Toggle("Record where errors are thrown", isOn: $recordsThrows)
                        .onChange(of: recordsThrows) { applyThrowHookSetting() }
                }
                Section("Press") {
                    ForEach(Trial.allCases, id: \.self) { trial in
                        Button(trial.title) { trial.run() }
                    }
                }
                Section("Logged and received, newest first") {
                    ForEach(store.records) { record in
                        NavigationLink {
                            RecordView(file: store.file(of: record))
                        } label: {
                            RecordRow(record: record)
                        }
                    }
                }
            }
            .navigationTitle("fsl smoke")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Send again") { store.sendWaiting() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    ShareLink("Share all", items: store.sharedFiles)
                }
            }
        }
    }
}

private struct RecordRow: View {
    let record: Record

    var body: some View {
        VStack(alignment: .leading) {
            Text(record.title)
            Text(record.arrivedAt).font(.caption).foregroundStyle(.secondary)
            if record.payload != nil {
                if let sentAt = record.sentAt {
                    Text("sent \(sentAt)").font(.caption).foregroundStyle(.green)
                } else {
                    Text("not sent: \(record.sendProblem ?? "waiting")").font(.caption).foregroundStyle(.orange)
                }
            }
        }
    }
}

private struct RecordView: View {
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
