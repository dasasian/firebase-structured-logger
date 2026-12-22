import Foundation

private let throwsMeasured = 100_000
private let framesBelowTheThrow = 40

private enum CostError: Error { case expected }

@inline(never)
private func descend(_ remaining: Int) throws -> Int {
    if remaining == 0 { throw CostError.expected }
    let below = try descend(remaining - 1)
    print(below)
    return below + 1
}

private func caughtError() -> (any Error)? {
    do {
        _ = try descend(framesBelowTheThrow)
        return nil
    } catch {
        return error
    }
}

private func footprintInKilobytes() -> Int {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    return result == KERN_SUCCESS ? Int(info.phys_footprint / 1024) : 0
}

/// Times a throw from a deep stack, then the memory 100,000 of them leave, first with each
/// error dropped at once and then with all of them still alive.
func throwCostReport() -> String {
    let atStart = footprintInKilobytes()
    let time = ContinuousClock().measure {
        for _ in 0..<throwsMeasured { _ = caughtError() }
    }
    let afterDropped = footprintInKilobytes()
    let alive = (0..<throwsMeasured).compactMap { _ in caughtError() }
    let afterAlive = footprintInKilobytes()
    let frames = alive.last.flatMap(thrownStackLines(of:))?.split(separator: "\n").count ?? 0
    let perThrow = time / throwsMeasured
    let microseconds = Double(perThrow.components.attoseconds) / 1e12
    let hook = UserDefaults.standard.bool(forKey: throwHookSetting) ? "on" : "off"
    return String(
        format: "throw cost, hook %@: %.2f us a throw, %d thrown frames sent; footprint +%d KB after 100k dropped, +%d KB more with 100k alive",
        hook, microseconds, frames, afterDropped - atStart, afterAlive - afterDropped
    )
}
