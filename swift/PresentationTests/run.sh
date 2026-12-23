#!/bin/sh
# Builds the app of main.swift with the package's sources, runs it on a simulator and fails unless
# every case passed. The simulator is booted when it is not, and shut down again then.
#
#   swift/PresentationTests/run.sh SIMULATOR-ID
set -eu
here=$(cd "$(dirname "$0")" && pwd)
simulator=$1
app_id=com.dasasian.fsl.presentation-tests
build=$(mktemp -d)
booted_here=
cleanUp() {
    rm -rf "$build"
    if [ -n "$booted_here" ]; then xcrun simctl shutdown "$simulator"; fi
}
trap cleanUp EXIT

compile() {
    xcrun -sdk iphonesimulator swiftc -swift-version 6 -target "$(uname -m)-apple-ios17.0-simulator" "$@"
}
compile -emit-library -static -emit-module -module-name FirebaseStructuredLogger -package-name fsl \
    -emit-module-path "$build/FirebaseStructuredLogger.swiftmodule" -o "$build/libFirebaseStructuredLogger.a" \
    "$here"/../Sources/FirebaseStructuredLogger/*.swift
mkdir "$build/PresentationTests.app"
cp "$here/Info.plist" "$build/PresentationTests.app/"
compile -I "$build" -L "$build" -lFirebaseStructuredLogger -o "$build/PresentationTests.app/PresentationTests" "$here/main.swift"
codesign --force --sign - "$build/PresentationTests.app"

if ! xcrun simctl list devices booted | grep -q "$simulator"; then
    xcrun simctl boot "$simulator"
    booted_here=yes
fi
xcrun simctl bootstatus "$simulator" > /dev/null
xcrun simctl install "$simulator" "$build/PresentationTests.app"
xcrun simctl privacy "$simulator" grant camera "$app_id"
xcrun simctl launch --console-pty --terminate-running-process "$simulator" "$app_id" | tee "$build/output" | grep -E "^(CASE|FAIL|DONE)" || true
grep -q "DONE failures=0" "$build/output"
xcrun simctl uninstall "$simulator" "$app_id"
