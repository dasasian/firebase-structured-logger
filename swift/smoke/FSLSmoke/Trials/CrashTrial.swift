@MainActor
func startCrashTrial() {
    RecordStore.shared.note("Crash button pressed")
    openCorruptFile()
}
