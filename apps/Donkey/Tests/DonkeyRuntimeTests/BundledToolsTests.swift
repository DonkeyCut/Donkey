import DonkeyRuntime
import Foundation
import Testing

/// The bundled CLI tools ship inside the app, so resolution is a path question, not an install question:
/// an explicit `DONKEY_TOOLS_DIR` (how a test process points at the repo's vendor copy) wins, otherwise
/// the app's own `Resources/donkey-tools`. These lock that order and the "are the tools really here" check.
@Suite
struct BundledToolsTests {
    @Test
    func overrideWinsAndMustExist() {
        let real = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("donkey-tools-test-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: real, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: real) }

        setenv("DONKEY_TOOLS_DIR", real.path, 1)
        #expect(BundledTools.resolvedDirectory()?.path == real.path)

        // A path that doesn't exist is not a usable override: resolution falls through to the app copy
        // (nil in a test runner, whose Bundle.main is the test binary) rather than handing back a
        // directory nothing can run from.
        setenv("DONKEY_TOOLS_DIR", real.path + "-gone", 1)
        #expect(BundledTools.resolvedDirectory()?.path != real.path + "-gone")

        // An empty override reads as unset.
        setenv("DONKEY_TOOLS_DIR", "", 1)
        #expect(BundledTools.resolvedDirectory()?.path != "")
        unsetenv("DONKEY_TOOLS_DIR")
    }

    @Test
    func toolsPresenceIsDecidedByFfmpeg() {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("donkey-tools-test-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        #expect(!BundledTools.hasTools(at: dir))
        let ffmpeg = dir.appendingPathComponent("ffmpeg")
        FileManager.default.createFile(atPath: ffmpeg.path, contents: Data("#!/bin/sh\n".utf8))
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: ffmpeg.path)
        #expect(BundledTools.hasTools(at: dir))
    }

    @Test
    func everySelfExtractingToolIsAlsoABundledTool() {
        // The library-validation exception list names tools the bundle actually ships; a name that drifted
        // out of `executableNames` would be signed for nothing.
        #expect(BundledTools.selfExtractingExecutableNames.isSubset(of: BundledTools.executableNames))
    }

    @Test
    func theMediaToolsExportsDependOnAreDeclared() {
        // Cut's export and probe paths run these by bare name off the PATH built from the tools directory.
        #expect(BundledTools.executableNames.contains("ffmpeg"))
        #expect(BundledTools.executableNames.contains("ffprobe"))
    }

    @Test
    func theSwiftListMatchesWhatTheBuildStages() throws {
        // Two lists name the shipped tools: this one, and REQUIRED_TOOLS in
        // scripts/ensure-bundled-tools.sh (which packaging validates the baked app against). They
        // have to agree — a tool in only one of them either ships unannounced or is declared and
        // never staged. Read the script's own `--list` output rather than re-typing the names.
        let script = Self.repoRoot.appendingPathComponent("scripts/ensure-bundled-tools.sh")
        try #require(FileManager.default.isReadableFile(atPath: script.path))

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [script.path, "--list"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()

        let staged = Set(
            (String(data: data, encoding: .utf8) ?? "")
                .split(whereSeparator: \.isNewline)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
        )
        #expect(staged == BundledTools.executableNames)
    }

    @Test
    func aToolOffItsPinIsRefused() throws {
        // ffmpeg-release and ytdlp-release name what the app ships, so a tools directory holding
        // another version of either is stale and must not be packaged.
        #expect(try ensureToolsStatus() == 0)
        #expect(try ensureToolsStatus(ffmpegVersion: "7.1.1") != 0)
        #expect(try ensureToolsStatus(ytdlpVersion: "2026.08.19") != 0)
    }

    @Test
    func aToolsReleaseIsNotLatest() throws {
        // The README installs the app from /releases/latest, so a tools release that GitHub marks
        // as latest leaves that link without a Donkey.dmg.
        let create = try publishedReleaseCommand()
        #expect(create.contains("--latest=false"))
    }

    private static let repoRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // DonkeyRuntimeTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // Donkey
        .deletingLastPathComponent()  // apps
        .deletingLastPathComponent()  // <repo root>

    /// The exit status of ensure-bundled-tools.sh over a directory of stub tools. Each stub answers
    /// its version flag with the version given, or with its pin.
    private func ensureToolsStatus(
        ffmpegVersion: String = "$FFMPEG_VERSION",
        ytdlpVersion: String = "$YTDLP_VERSION"
    ) throws -> Int32 {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("donkey-tools-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        // The stubs source the release files, so a bump needs no change here.
        let pins = Self.repoRoot.appendingPathComponent("site/src/cut/worker").path
        let stubs = [
            "ffmpeg": ". '\(pins)/ffmpeg-release'\necho \"ffmpeg version \(ffmpegVersion) Copyright\"",
            "ffprobe": "exit 0",
            "yt-dlp": ". '\(pins)/ytdlp-release'\necho \"\(ytdlpVersion)\"",
        ]
        for (name, body) in stubs {
            let tool = dir.appendingPathComponent(name)
            try "#!/bin/sh\n\(body)\n".write(to: tool, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tool.path)
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [Self.repoRoot.appendingPathComponent("scripts/ensure-bundled-tools.sh").path]
        process.environment = ProcessInfo.processInfo.environment
            .merging(["DONKEY_TOOLS_DIR": dir.path]) { _, new in new }
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        return process.terminationStatus
    }

    /// The `gh release create` line publish-bundled-tools.sh runs. The script works from a copy of
    /// its own directory layout, with a stub build and a stub `gh` that records its arguments.
    private func publishedReleaseCommand() throws -> String {
        let files = FileManager.default
        let root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("donkey-publish-test-\(UUID().uuidString)", isDirectory: true)
        let version = "test-\(UUID().uuidString)"
        defer {
            try? files.removeItem(at: root)
            try? files.removeItem(atPath: "/tmp/donkey-tools-\(version)-arm64.tar.gz")
        }

        let scripts = root.appendingPathComponent("scripts")
        let bin = root.appendingPathComponent("bin")
        let manifest = root.appendingPathComponent(
            "apps/Donkey/Sources/DonkeyRuntime/Resources/bundled-tools.json")
        for dir in [scripts, bin, manifest.deletingLastPathComponent()] {
            try files.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        try "{}".write(to: manifest, atomically: true, encoding: .utf8)

        let publish = scripts.appendingPathComponent("publish-bundled-tools.sh")
        try files.copyItem(
            at: Self.repoRoot.appendingPathComponent("scripts/publish-bundled-tools.sh"), to: publish)

        // `gh release view` fails, as it does for a version nobody has published.
        let log = root.appendingPathComponent("gh.log")
        let tools = root.appendingPathComponent("vendor/donkey-tools").path
        let stubs = [
            scripts.appendingPathComponent("fetch-bundled-tools.sh"):
                "mkdir -p '\(tools)' && cd '\(tools)' && touch ffmpeg ffprobe yt-dlp && chmod 755 *",
            bin.appendingPathComponent("gh"):
                "echo \"$*\" >> '\(log.path)'\n[ \"$2\" != view ]",
        ]
        for (stub, body) in stubs {
            try "#!/bin/sh\n\(body)\n".write(to: stub, atomically: true, encoding: .utf8)
            try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: stub.path)
        }

        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = "\(bin.path):/usr/bin:/bin"
        environment["DONKEY_TOOLS_SIGN_IDENTITY"] = "-"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [publish.path, version]
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        try #require(process.terminationStatus == 0)

        let calls = try String(contentsOf: log, encoding: .utf8).split(separator: "\n")
        return String(try #require(calls.first { $0.hasPrefix("release create") }))
    }
}
