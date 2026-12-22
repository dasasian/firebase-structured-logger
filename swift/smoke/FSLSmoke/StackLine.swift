import Foundation
import MachO

/// One frame as text: `<binary> <UUID> 0x<offset>`, with ` pc` after it when the offset is the
/// instruction that was running. Without ` pc` the offset is where a call returns to, so a
/// reader looks up one byte earlier. The offset is counted from the binary's load address.
struct StackLine {
    var binary: String
    var uuid: UUID
    var offset: UInt64
    var isRunningInstruction = false

    var text: String {
        "\(binary) \(uuid.uuidString) 0x\(String(offset, radix: 16))" + (isRunningInstruction ? " pc" : "")
    }

    /// Nil when the address is in no loaded binary, or in one with no UUID.
    init?(returnAddress: UInt) {
        var image = Dl_info()
        guard let pointer = UnsafeRawPointer(bitPattern: returnAddress),
              dladdr(pointer, &image) != 0,
              let base = image.dli_fbase,
              let path = image.dli_fname,
              let uuid = Self.uuid(ofImageAt: base)
        else { return nil }
        binary = URL(filePath: String(cString: path)).lastPathComponent
        self.uuid = uuid
        offset = UInt64(returnAddress - UInt(bitPattern: base))
    }

    init(binary: String, uuid: UUID, offset: UInt64, isRunningInstruction: Bool) {
        self.binary = binary
        self.uuid = uuid
        self.offset = offset
        self.isRunningInstruction = isRunningInstruction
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
