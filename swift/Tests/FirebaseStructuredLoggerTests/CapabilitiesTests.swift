import XCTest

final class CapabilitiesTests: XCTestCase {
    private struct Section {
        let title: String
        let text: String

        var headings: [String] {
            text.split(separator: "\n").filter { $0.hasPrefix("### ") }.map { String($0.dropFirst(4)) }
        }
    }

    private static let testsFolder = URL(filePath: #filePath).deletingLastPathComponent()
    private static let swiftFolder = testsFolder.deletingLastPathComponent().deletingLastPathComponent()

    private static let namesAnAppDoesNotWrite = [
        "LogPayload.encode(to:)": "a JSONEncoder calls it",
        "FSL.LabelKey.init(stringLiteral:)": "a string literal calls it",
        "LogSeverity.init(rawValue:)": "comes with the raw values, which are Cloud Logging's",
        "LogPayload.Breadcrumb.Kind.init(rawValue:)": "comes with the raw values, which are the payload's",
    ]

    private func guide() throws -> String {
        try String(contentsOf: Self.swiftFolder.appending(path: "CAPABILITIES.md"), encoding: .utf8)
    }

    private func sections() throws -> [Section] {
        try guide().components(separatedBy: "\n## ").dropFirst().map { part in
            Section(title: String(part.prefix { $0 != "\n" }), text: part)
        }
    }

    private func swiftBlocks(in text: String) -> [String] {
        text.components(separatedBy: "\n```swift\n").dropFirst().map { $0.components(separatedBy: "\n```")[0] }
    }

    private func codeSpansAndBlocks(of text: String) -> String {
        let fenced = text.components(separatedBy: "```")
        let blocks = fenced.enumerated().filter { $0.offset % 2 == 1 }.map(\.element)
        let spans = fenced.enumerated().filter { $0.offset % 2 == 0 }.flatMap { _, prose in
            prose.components(separatedBy: "`").enumerated().filter { $0.offset % 2 == 1 }.map(\.element)
        }
        return (blocks + spans).joined(separator: "\n")
    }

    private func compiledExamples() throws -> [String: String] {
        let folder = Self.testsFolder.appending(path: "GuideExamples")
        var examples: [String: String] = [:]
        for file in try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) {
            var lines = try String(contentsOf: file, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false)
            lines = Array(lines.drop { !$0.hasPrefix("import ") })
            while lines.last?.isEmpty == true || lines.last == "#endif" { lines.removeLast() }
            examples[file.lastPathComponent] = lines.joined(separator: "\n")
        }
        return examples
    }

    func testEverySectionHasTheFourHeadingsInOrder() throws {
        XCTAssertEqual(try sections().map(\.title), [
            "Setup and sending", "Consent", "Errors and warnings", "Breadcrumbs", "Screens and views", "Actions",
            "User and labels", "Feedback and attachments", "Crash and freeze reports", "Readable stacks",
            "Timing traces", "Entries that wait, are refused or dropped", "Testing what an app logs",
        ])
        for section in try sections() {
            XCTAssertEqual(section.headings, ["Gives", "Fits when", "Add", "Mistakes"], section.title)
        }
    }

    func testNoSectionPointsAtAnother() throws {
        let pointer = try NSRegularExpression(
            pattern: #"\bsee above\b|\bas mentioned\b|\bsee below\b|\bsee section\b|\bsection "|\bthe previous section\b"#,
            options: .caseInsensitive
        )
        for section in try sections() {
            let whole = NSRange(section.text.startIndex..., in: section.text)
            XCTAssertNil(pointer.firstMatch(in: section.text, range: whole), "\(section.title) points at another section")
        }
    }

    func testEverySwiftBlockIsTheTextOfACompiledExample() throws {
        let examples = try compiledExamples()
        for section in try sections() {
            for (index, block) in swiftBlocks(in: section.text).enumerated() {
                XCTAssertTrue(
                    examples.values.contains(block),
                    "Swift block \(index + 1) of \"\(section.title)\" differs from every file in GuideExamples"
                )
            }
        }
        let blocks = Set(swiftBlocks(in: try guide()))
        for (file, example) in examples {
            XCTAssertTrue(blocks.contains(example), "GuideExamples/\(file) is not a Swift block of CAPABILITIES.md")
        }
    }

    func testEveryNameAnAppWritesIsInTheGuide() throws {
        let listed = try String(contentsOf: Self.swiftFolder.appending(path: "public-names.txt"), encoding: .utf8)
        let code = codeSpansAndBlocks(of: try guide())
        var checked = 0
        var leftOut: Set<String> = []
        for line in listed.split(separator: "\n") where line.hasSuffix(")") {
            let parts = line.split(separator: " ")
            guard parts.count == 3, parts[2].hasPrefix("(swift.") else { continue }
            let name = String(parts[1])
            if Self.namesAnAppDoesNotWrite[name] != nil {
                leftOut.insert(name)
                continue
            }
            checked += 1
            let pattern = patternThatShows(name, kind: String(parts[2]))
            XCTAssertNotNil(code.range(of: pattern, options: .regularExpression), "CAPABILITIES.md does not show \(name)")
        }
        XCTAssertGreaterThan(checked, 90)
        XCTAssertEqual(leftOut, Set(Self.namesAnAppDoesNotWrite.keys), "a name that is left out is no longer public")
    }

    private func patternThatShows(_ name: String, kind: String) -> String {
        let base = String(name.prefix { $0 != "(" })
        let path = base.split(separator: ".").map(String.init)
        let last = NSRegularExpression.escapedPattern(for: path[path.count - 1])
        if name.hasPrefix("Button.init(") { return #"\bButton\([^\n]*fslAction:"# }
        if kind == "(swift.init)" { return #"\b"# + NSRegularExpression.escapedPattern(for: path[path.count - 2]) + #"\("# }
        if path.count == 1 { return #"\b"# + last + #"\b"# }
        if kind == "(swift.method)" || kind == "(swift.type.method)" {
            let owner = path.first == "FSL" ? NSRegularExpression.escapedPattern(for: path.dropLast().joined(separator: ".")) : ""
            return owner + #"\."# + last + #"\b"#
        }
        if kind == "(swift.property)" || kind == "(swift.enum.case)" { return #"\."# + last + #"\b"# }
        return #"\b"# + last + #"\b"#
    }
}
