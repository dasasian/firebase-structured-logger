#!/bin/sh
# Runs the Swift tests on a simulator, then holds the public names against public-names.txt.
#
#   swift/test.sh ['platform=iOS Simulator,name=iPhone 17'] [more xcodebuild options]
set -eu
cd "$(dirname "$0")/.."

if [ $# -gt 0 ]; then
    destination=$1
    shift
else
    simulator=$(xcrun simctl list devices available | grep -m1 '^ *iPhone' | grep -oE '[0-9A-F-]{36}')
    destination="platform=iOS Simulator,id=$simulator"
fi
derived=${DERIVED_DATA:-.build/xcode}

xcodebuild test -scheme FirebaseStructuredLogger-Package -destination "$destination" -derivedDataPath "$derived" "$@"

found=$(mktemp)
trap 'rm -f "$found"' EXIT
python3 swift/public-names.py "$derived/Build/Products/Debug-iphonesimulator" > "$found"
if ! diff -u swift/public-names.txt "$found"; then
    echo "The public names differ from swift/public-names.txt. Only the names of swift/CLAUDE.md, \"Every public name\", are public."
    exit 1
fi
echo "Public names: as listed."
