@MainActor
func startFreezeTrial() {
    RecordStore.shared.note("Freeze button pressed")
    rebuildIndex()
}
