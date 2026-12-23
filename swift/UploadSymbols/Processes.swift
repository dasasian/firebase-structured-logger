import Foundation

/// A reason to stop, written for the person who reads the build's log.
struct Stop: Error {
    var message: String
    init(_ message: String) { self.message = message }
}

/// The person's home folder as a shell has it.
let homeFolder = ProcessInfo.processInfo.environment["HOME"].flatMap { $0.count > 1 ? $0 : nil } ?? NSHomeDirectory()

func withoutHomeFolders(_ text: String) -> String {
    text.replacingOccurrences(of: homeFolder, with: "~")
        .replacing(#//Users/[^/\s'"]+/#, with: "~")
}

private let xcrun = "/usr/bin/xcrun"

/// Gives each line a tool writes, while it runs: a dSYM of a large app prints millions.
func eachLine(ofXcodeTool arguments: [String], _ body: (UnsafeMutablePointer<CChar>) -> Void) throws {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: xcrun)
    process.arguments = arguments
    process.standardOutput = output
    try process.run()
    let stream = fdopen(dup(output.fileHandleForReading.fileDescriptor), "r")!
    try output.fileHandleForWriting.close()
    setvbuf(stream, nil, _IOFBF, 1 << 20)
    var buffer: UnsafeMutablePointer<CChar>?
    var capacity = 0
    while true {
        var length = getline(&buffer, &capacity, stream)
        if length < 0 { break }
        if length > 0, buffer![length - 1] == 10 {
            length -= 1
            buffer![length] = 0
        }
        body(buffer!)
    }
    free(buffer)
    fclose(stream)
    process.waitUntilExit()
    if process.terminationStatus != 0 {
        throw Stop("\(arguments[0]) failed with status \(process.terminationStatus). Its own message is above.")
    }
}

struct Finished {
    var status: Int32
    var output: Data
    var errors: String
}

/// Runs a program to its end. `scratch` holds its input and output, so no pipe can fill up.
func run(
    _ executable: String, _ arguments: [String], environment: [String: String]? = nil, input: String? = nil,
    scratch: URL, secondsAtMost: Double? = nil
) throws -> Finished {
    let files = FileManager.default
    let base = scratch.appendingPathComponent(UUID().uuidString)
    let inputFile = base.appendingPathExtension("in")
    let outputFile = base.appendingPathExtension("out")
    let errorFile = base.appendingPathExtension("err")
    try Data((input ?? "").utf8).write(to: inputFile)
    files.createFile(atPath: outputFile.path, contents: nil)
    files.createFile(atPath: errorFile.path, contents: nil)
    defer {
        for file in [inputFile, outputFile, errorFile] { try? files.removeItem(at: file) }
    }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    if let environment { process.environment = environment }
    process.standardInput = try FileHandle(forReadingFrom: inputFile)
    process.standardOutput = try FileHandle(forWritingTo: outputFile)
    process.standardError = try FileHandle(forWritingTo: errorFile)
    let ended = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in ended.signal() }
    try process.run()
    if let secondsAtMost {
        if ended.wait(timeout: .now() + secondsAtMost) == .timedOut { kill(process.processIdentifier, SIGKILL) }
    }
    process.waitUntilExit()
    return Finished(
        status: process.terminationStatus,
        output: try Data(contentsOf: outputFile),
        errors: String(decoding: try Data(contentsOf: errorFile), as: UTF8.self)
    )
}

func xcodeTool(_ arguments: [String], input: String? = nil, scratch: URL) throws -> String {
    let finished = try run(xcrun, arguments, input: input, scratch: scratch)
    if finished.status != 0 {
        throw Stop("\(arguments[0]) failed: \(withoutHomeFolders(finished.errors).split(separator: "\n").first ?? "no message")")
    }
    return String(decoding: finished.output, as: UTF8.self)
}
