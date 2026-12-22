import Foundation
import MachO

enum NativeStack {
    static let linesKept = 100

    static func text(returnAddresses: some Sequence<NSNumber>) -> String {
        var lines: [String] = []
        for address in returnAddresses where lines.count < linesKept {
            if let line = line(returnAddress: address.uintValue) { lines.append(line) }
        }
        return lines.joined(separator: "\n")
    }

    static func line(returnAddress: UInt) -> String? {
        var image = Dl_info()
        guard let pointer = UnsafeRawPointer(bitPattern: returnAddress),
              dladdr(pointer, &image) != 0,
              let base = image.dli_fbase,
              let path = image.dli_fname,
              let uuid = uuid(ofImageAt: base)
        else { return nil }
        let binary = URL(filePath: String(cString: path)).lastPathComponent
        let offset = returnAddress - UInt(bitPattern: base)
        return "\(binary) \(uuid.uuidString) 0x\(String(offset, radix: 16))"
    }

    private static func uuid(ofImageAt base: UnsafeMutableRawPointer) -> UUID? {
        var command = UnsafeRawPointer(base).advanced(by: MemoryLayout<mach_header_64>.size)
        for _ in 0..<base.load(as: mach_header_64.self).ncmds {
            let load = command.loadUnaligned(as: load_command.self)
            if load.cmd == LC_UUID {
                return UUID(uuid: command.loadUnaligned(as: uuid_command.self).uuid)
            }
            command = command.advanced(by: Int(load.cmdsize))
        }
        return nil
    }
}
