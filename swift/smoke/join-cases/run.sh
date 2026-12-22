#!/bin/zsh
# Plays the cases that could join a stack to the wrong error, on a booted Simulator.
#   swift/smoke/join-cases/run.sh <simulator udid> <iOS version, e.g. 18.5>
set -e
here=${0:a:h}
out=$(mktemp -d)
target=arm64-apple-ios$2-simulator
export SDKROOT=$(xcrun --sdk iphonesimulator --show-sdk-path)
for source in $here/../FSLSmoke/ThrowHook.c $here/OtherHandler.c; do
  xcrun --sdk iphonesimulator clang -target $target -isysroot $SDKROOT -O2 -Wall -c $source -o $out/${source:t:r}.o
done
xcrun swiftc -target $target -sdk $SDKROOT -O -wmo -swift-version 6 -parse-as-library \
  -import-objc-header $here/Bridge.h $here/Cases.swift $out/ThrowHook.o $out/OtherHandler.o -o $out/cases
xcrun simctl spawn $1 $out/cases
