import FirebaseStructuredLogger
import SwiftUI

struct ReportProblemButton: View {
    let screenshot: Data?
    @State private var openedFrom: FSL.Labels = [:]
    @State private var isReporting = false
    @State private var text = ""

    var body: some View {
        Button("Report a problem", fslAction: "open_report") {
            openedFrom = FSL.currentPlaceLabels()
            isReporting = true
        }
        .sheet(isPresented: $isReporting) {
            Form {
                TextField("What happened?", text: $text)
                Button("Send", fslAction: "send_report") {
                    let files = screenshot.map { ["screenshot.png": $0] } ?? [:]
                    FSL.sendFeedback(text, labels: openedFrom, attachments: files)
                    isReporting = false
                }
            }
            .fslScreen("Feedback")
        }
    }
}
