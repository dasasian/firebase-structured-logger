#!/bin/sh
# Runs the logic tests on the Mac and the tests of what only iOS has on one simulator, among them
# those that need an app of their own, then holds the public names against public-names.txt.
#
#   swift/test.sh          the everyday check
#   swift/test.sh all      every test on the simulator, before a release
#
# Either takes a destination and more xcodebuild options: 'platform=iOS Simulator,name=iPhone 17'
set -eu
cd "$(dirname "$0")/.."

if [ "${1:-}" = all ]; then
    shift
    only=
    swift test --filter UploadSymbolsTests
else
    only=-only-testing:FirebaseStructuredLoggerTests/IPhoneTests
    swift test
fi
if [ $# -gt 0 ]; then
    destination=$1
    shift
else
    simulator=$(xcrun simctl list devices available | grep -m1 '^ *iPhone' | grep -oE '[0-9A-F-]{36}')
    destination="platform=iOS Simulator,id=$simulator"
fi
derived=${DERIVED_DATA:-.build/xcode}

xcodebuild test -scheme FirebaseStructuredLogger-Package -destination "$destination" -derivedDataPath "$derived" $only "$@"

case $destination in
    *id=*) presenting=${destination##*id=}; presenting=${presenting%%,*} ;;
    *) presenting=$(xcrun simctl list devices available | grep -m1 -F "${destination##*name=} (" | grep -oE '[0-9A-F-]{36}') ;;
esac
swift/PresentationTests/run.sh "$presenting"

found=$(mktemp)
trap 'rm -f "$found"' EXIT
python3 swift/public-names.py "$derived/Build/Products/Debug-iphonesimulator" > "$found"
if ! diff -u swift/public-names.txt "$found"; then
    echo "The public names differ from swift/public-names.txt. Only the names of swift/CLAUDE.md, \"Every public name\", are public."
    exit 1
fi
echo "Public names: as listed."
