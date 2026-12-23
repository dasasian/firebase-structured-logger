@testable import FirebaseStructuredLogger
import Foundation
import MetricKit
import ObjectiveC
import os
import XCTest

let appUUID = UUID(uuidString: "11111111-2222-3333-4444-555555555555")!
let systemUUID = UUID(uuidString: "99999999-8888-7777-6666-555555555555")!

/// A call stack tree written from the frame at its top down: each is a binary and an offset.
func chain(_ frames: [(String, UInt64)]) -> [ReportFrame] {
    var below: [ReportFrame] = []
    for (binary, offset) in frames.reversed() {
        below = [ReportFrame(binary: binary, uuid: binary == "App" ? appUUID : systemUUID, offset: offset, samples: 1, subFrames: below)]
    }
    return below
}

func crash(
    pid: Int32? = 100, version: String = "1.0", build: String = "1", end: Date,
    type: String = "EXC_BREAKPOINT", stack: [(String, UInt64)] = [("libswiftCore", 0x10), ("App", 0x45dc), ("dyld", 0x20)]
) -> CrashReport {
    CrashReport(kind: .crash, errorType: type, processId: pid, appVersion: version, appBuild: build, end: end, threadRoots: chain(stack))
}

func freeze(pid: Int32? = 100, seconds: Double = 6.2, end: Date) -> CrashReport {
    CrashReport(
        kind: .freeze(seconds: seconds), errorType: "Hang", processId: pid, appVersion: "1.0", appBuild: "1", end: end,
        threadRoots: chain([("dyld", 0x20), ("App", 0x500), ("App", 0x600)])
    )
}

/// MetricKit's own objects and their own JSON, made with initialisers Apple does not publish. Only
/// tests may do this.
enum MetricKitObjects {
    private typealias Object = UnsafeMutableRawPointer

    private static func make<Function>(_ className: String, _ selector: String, as type: Function.Type, _ initialise: (Function, Object, Selector) -> Object?) throws -> AnyObject {
        _ = [MXCallStackTree.self, MXMetaData.self, MXDiagnosticPayload.self] as [AnyClass]
        let selector = NSSelectorFromString(selector)
        guard let subject = NSClassFromString(className), let method = class_getInstanceMethod(subject, selector),
              let allocated = (subject as AnyObject).perform(NSSelectorFromString("alloc"))
        else { throw XCTSkip("this iOS has no \(className) \(NSStringFromSelector(selector))") }
        let function = unsafeBitCast(method_getImplementation(method), to: Function.self)
        let made = try XCTUnwrap(initialise(function, allocated.toOpaque(), selector))
        return Unmanaged<AnyObject>.fromOpaque(made).takeRetainedValue()
    }

    static func tree(_ frames: [(String, UInt64)]) throws -> AnyObject {
        typealias Frame = @convention(c) (Object, Selector, NSString, NSUUID, NSNumber, NSNumber, NSNumber, Int, NSArray) -> Object?
        var below: [AnyObject] = []
        for (binary, offset) in frames.reversed() {
            let frame = try make("MXCallStackFrame", "initWithBinaryName:binaryUUID:address:binaryOffset:sampleCount:withDepth:subFrameArray:", as: Frame.self) {
                $0($1, $2, binary as NSString, appUUID as NSUUID, NSNumber(value: 0x1_0000_0000 + offset), NSNumber(value: offset), 1, 0, below as NSArray)
            }
            below = [frame]
        }
        typealias Thread = @convention(c) (Object, Selector, NSArray, Bool) -> Object?
        let thread = try make("MXCallStackThread", "initWithTopCallStackFrames:isAttributedThread:", as: Thread.self) { $0($1, $2, below as NSArray, true) }
        return try make("MXCallStackTree", "initWithThreadArray:aggregatedByProcess:", as: Thread.self) { $0($1, $2, [thread] as NSArray, false) }
    }

    static func metaData(pid: Int32) throws -> AnyObject {
        typealias Meta = @convention(c) (Object, Selector, NSString, NSString, NSString, NSString, NSString, NSString, Int32, Bool) -> Object?
        return try make("MXMetaData", "initWithRegionFormat:osVersion:deviceType:appBuildVersion:platformArchitecture:bundleID:pid:isTestFlightApp:", as: Meta.self) {
            $0($1, $2, "GB", "iPhone OS 18.5 (22F76)", "iPhone17,1", "7", "arm64e", "com.example.app", pid, false)
        }
    }

    static func payload(pid: Int32, end: Date, stack: [(String, UInt64)], hang: Double) throws -> MXDiagnosticPayload {
        typealias Crash = @convention(c) (Object, Selector, AnyObject, NSString, NSArray, Int32, NSString, NSString, NSString, NSNumber, NSNumber, NSNumber, AnyObject) -> Object?
        typealias Hang = @convention(c) (Object, Selector, AnyObject, NSString, NSArray, Int32, AnyObject, NSMeasurement) -> Object?
        typealias Payload = @convention(c) (Object, Selector, NSDate, NSDate, NSDictionary) -> Object?
        let meta = try metaData(pid: pid)
        let callStack = try tree(stack)
        let crash = try make("MXCrashDiagnostic", "initWithMetaData:applicationVersion:signpostData:pid:terminationReason:applicationSpecificInfo:virtualMemoryRegionInfo:exceptionType:exceptionCode:signal:stackTrace:", as: Crash.self) {
            $0($1, $2, meta, "2.0", [], pid, "reason", "info", "region", 6, 1, 5, callStack)
        }
        let duration = NSMeasurement(doubleValue: hang, unit: UnitDuration.milliseconds)
        let freeze = try make("MXHangDiagnostic", "initWithMetaData:applicationVersion:signpostData:pid:callStack:hangDuration:", as: Hang.self) {
            $0($1, $2, meta, "2.0", [], pid, callStack, duration)
        }
        let before27 = "initWithTimeStampBegin:withTimeStampEnd:withDiagnostics:"
        let isBefore27 = class_getInstanceMethod(MXDiagnosticPayload.self, NSSelectorFromString(before27)) != nil
        let made = try make("MXDiagnosticPayload", isBefore27 ? before27 : "initWithStartDate:endDate:diagnostics:", as: Payload.self) {
            $0($1, $2, end.addingTimeInterval(-3600) as NSDate, end as NSDate, ["crashDiagnostics": [crash], "hangDiagnostics": [freeze]] as NSDictionary)
        }
        return try XCTUnwrap(made as? MXDiagnosticPayload)
    }
}
