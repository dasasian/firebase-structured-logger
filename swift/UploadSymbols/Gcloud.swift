import Foundation

private let keyFileVariable = "GOOGLE_APPLICATION_CREDENTIALS"
private let deprecatedKeyFileVariable = "FIREBASE_SERVICE_ACCOUNT_PATH"
private let credentialsOfOneGcloudProcess = "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE"
private let secondsALoginShellMayTake = 30.0
private let variablesXcodeSetsThatMisleadOtherTools = ["SDKROOT", "TOOLCHAINS", "DEVELOPER_DIR", "PYTHONPATH", "PYTHONHOME"]
private let marker = "\u{1}fsl-environment\u{1}"

struct KeyFile {
    var path: String
    var variable: String
}

func keyFile(named environment: [String: String]) throws -> KeyFile? {
    let deprecated = environment[deprecatedKeyFileVariable].flatMap { $0.isEmpty ? nil : $0 }
    let variable = deprecated == nil ? keyFileVariable : deprecatedKeyFileVariable
    guard let named = deprecated ?? environment[keyFileVariable], !named.isEmpty else { return nil }
    if deprecated != nil {
        print("warning: upload-symbols: \(deprecatedKeyFileVariable) is deprecated. Use \(keyFileVariable).")
    }
    var path = named
    if path == "~" || path.hasPrefix("~/") { path = homeFolder + path.dropFirst() }
    path = URL(fileURLWithPath: path).path
    var isFolder: ObjCBool = false
    guard FileManager.default.fileExists(atPath: path, isDirectory: &isFolder), !isFolder.boolValue else {
        throw Stop("\(variable) names \(withoutHomeFolders(path)), which is not a file. Nothing was uploaded. Fix the path, or unset \(variable) to sign in without a key file.")
    }
    guard let handle = FileHandle(forReadingAtPath: path), (try? handle.read(upToCount: 1)) != nil else {
        throw Stop("\(variable) names \(withoutHomeFolders(path)), which cannot be read. Xcode's sandbox hides the files of the project folder: add the key file to this step's Input Files, or keep it outside the project.")
    }
    try? handle.close()
    return KeyFile(path: path, variable: variable)
}

private func environmentOfALoginShell(_ flags: [String], _ own: [String: String], scratch: URL) -> [String: String]? {
    guard let shell = getpwuid(getuid()).flatMap({ $0.pointee.pw_shell }).map({ String(cString: $0) }) else { return nil }
    let finished = try? run(
        shell, flags + ["-c", "printf '\\001fsl-environment\\001'; /usr/bin/env -0"],
        environment: own, scratch: scratch, secondsAtMost: secondsALoginShellMayTake
    )
    guard let finished, finished.status == 0,
          let afterTheMarker = String(decoding: finished.output, as: UTF8.self).components(separatedBy: marker).last
    else { return nil }
    var environment: [String: String] = [:]
    for pair in afterTheMarker.split(separator: "\0") {
        guard let equals = pair.firstIndex(of: "=") else { continue }
        environment[String(pair[..<equals])] = String(pair[pair.index(after: equals)...])
    }
    return environment.isEmpty ? nil : environment
}

struct Gcloud {
    var path: String
    var environment: [String: String]
}

func findGcloud(_ environment: [String: String], scratch: URL) throws -> Gcloud {
    var own = environment
    for name in variablesXcodeSetsThatMisleadOtherTools { own[name] = nil }
    let inherited = (own["PATH"] ?? "").split(separator: ":").filter { !$0.contains(".app/Contents/") }.map(String.init)
    own["PATH"] = (inherited + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":")

    func executable(in environment: [String: String]) -> String? {
        (environment["PATH"] ?? "").split(separator: ":").map { "\($0)/gcloud" }
            .first { FileManager.default.isExecutableFile(atPath: $0) }
    }
    let login = environmentOfALoginShell(["-l"], own, scratch: scratch)
    if let named = environment["FSL_GCLOUD"], !named.isEmpty {
        guard FileManager.default.isExecutableFile(atPath: named) else {
            throw Stop("FSL_GCLOUD names \(withoutHomeFolders(named)), which is not a program. Nothing was uploaded.")
        }
        return Gcloud(path: named, environment: login ?? own)
    }
    if let login, let path = executable(in: login) { return Gcloud(path: path, environment: login) }
    if let interactive = environmentOfALoginShell(["-i", "-l"], own, scratch: scratch), let path = executable(in: interactive) {
        return Gcloud(path: path, environment: interactive)
    }
    if let path = executable(in: own) { return Gcloud(path: path, environment: own) }
    throw Stop("gcloud was not found, so no symbol maps were uploaded. Install the Google Cloud CLI (https://cloud.google.com/sdk/docs/install), or set FSL_GCLOUD to the path of gcloud.")
}

private func mentionsAny(_ text: String, _ parts: [String]) -> Bool {
    parts.contains { text.contains($0) }
}

private func whatToDo(after errors: String, _ key: KeyFile?) -> String {
    if mentionsAny(errors, ["PERMISSION_DENIED", "HTTPError 403", "does not have permission", "does not have storage."]) {
        let who = key.map { "the service account of the key file named by \($0.variable)" } ?? "the account gcloud is signed in as"
        return "Give the role roles/storage.objectUser on the bucket to \(who)."
    }
    if mentionsAny(errors, ["Reauthentication", "problem reauthenticating", "active account", "valid credentials", "gcloud auth login"]) {
        return "Run gcloud auth login on this Mac, or set \(keyFileVariable) to the path of a service account's key file."
    }
    if mentionsAny(errors, ["HTTPError 404", "BucketNotFoundException", "does not exist"]) {
        return "Check the name of the bucket."
    }
    return "Run the build again when the cause is fixed, or set FSL_UPLOAD_MAPS=off to build without maps."
}

/// Uploads the folder `tree` of staged maps to the top of the bucket, compressed on the way and stored as it is.
func upload(_ tree: URL, to bucket: String, with gcloud: Gcloud, key: KeyFile?, scratch: URL) throws {
    var environment = gcloud.environment
    if let key { environment[credentialsOfOneGcloudProcess] = key.path }
    let finished = try run(
        gcloud.path,
        ["--quiet", "storage", "cp", "--recursive", "--gzip-in-flight-all", "--content-type=application/json",
         tree.path, "gs://\(bucket)/"],
        environment: environment, scratch: scratch
    )
    if finished.status == 0 { return }
    let said = withoutHomeFolders(finished.errors)
    let lines = said.split(separator: "\n").map(String.init)
    let failures = lines.filter { $0.hasPrefix("ERROR") }
    for line in lines.suffix(20) where !line.hasPrefix("ERROR") { print("gcloud: \(line)") }
    let cause = (failures.isEmpty ? Array(lines.suffix(3)) : Array(failures.prefix(3))).joined(separator: " ")
    throw Stop("The upload to gs://\(bucket) failed. gcloud said: \(cause.replacingOccurrences(of: "ERROR: ", with: "")) \(whatToDo(after: said, key))")
}
