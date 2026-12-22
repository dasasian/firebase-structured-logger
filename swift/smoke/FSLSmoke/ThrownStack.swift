import Foundation

let throwHookSetting = "throwHook"
private let mostThrownFrames = 48

/// Off at launch, the hook is not installed at all.
@MainActor
func applyThrowHookSetting() {
    let on = UserDefaults.standard.bool(forKey: throwHookSetting)
    if on && !fslInstallThrowHook() {
        RecordStore.shared.note("This Swift runtime has no throw handler: logged stacks only")
    }
    fslSetThrowHookEnabled(on)
}

/// Where this very error object was thrown, as `StackLine` text. Nil when that is not known.
func thrownStackLines(of error: any Error) -> String? {
    var frames = [UnsafeMutableRawPointer?](repeating: nil, count: mostThrownFrames)
    let box = unsafeBitCast(error as any Error, to: UnsafeRawPointer.self)
    let count = fslThrownStack(box, &frames, mostThrownFrames)
    let lines = frames.prefix(count).compactMap { frame in
        frame.flatMap { StackLine(returnAddress: UInt(bitPattern: $0))?.text }
    }
    return lines.isEmpty ? nil : lines.joined(separator: "\n")
}
