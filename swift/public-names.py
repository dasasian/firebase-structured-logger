"""Prints every public name of the two products, from the compiler's symbol graph.

Usage: public-names.py <folder with the built .swiftmodule files>
"""
import json
import pathlib
import platform
import re
import subprocess
import sys
import tempfile

MODULES = ["FirebaseStructuredLogger", "FirebaseStructuredLoggerTesting"]


SDK = subprocess.check_output(["xcrun", "--sdk", "iphonesimulator", "--show-sdk-path"], text=True).strip()
TARGET = f"{platform.machine()}-apple-ios17.0-simulator"


def unavailable_names(products):
    """The symbol graph leaves unavailable declarations out, so the compiler is asked about them."""
    with tempfile.TemporaryDirectory() as folder:
        caller = pathlib.Path(folder, "caller.swift")
        caller.write_text('import FirebaseStructuredLogger\nfunc f() { FSL.initLogger(appId: "a", releaseId: "r") }\n')
        compiled = subprocess.run(
            ["xcrun", "swiftc", "-typecheck", "-swift-version", "6", "-sdk", SDK, "-target", TARGET, "-I", products, str(caller)],
            capture_output=True, text=True,
        )
    told = re.search(r"error: (.*)", compiled.stderr)
    yield f"FirebaseStructuredLogger: calling FSL.initLogger: {told.group(1) if told else 'compiles'}"


def names(products):
    for module in MODULES:
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run(
                ["xcrun", "swift-symbolgraph-extract", "-module-name", module, "-I", products, "-sdk", SDK,
                 "-target", TARGET, "-minimum-access-level", "public", "-skip-synthesized-members", "-output-dir", folder],
                check=True,
            )
            for graph in pathlib.Path(folder).glob("*.symbols.json"):
                content = json.loads(graph.read_text())
                paths = {symbol["identifier"]["precise"]: ".".join(symbol["pathComponents"]) for symbol in content["symbols"]}
                for symbol in content["symbols"]:
                    yield f"{module}: {paths[symbol['identifier']['precise']]} ({symbol['kind']['identifier']})"
                for relation in content["relationships"]:
                    if relation["kind"] == "conformsTo" and relation["source"] in paths:
                        conformed = relation.get("targetFallback", relation["target"])
                        yield f"{module}: {paths[relation['source']]} conforms to {conformed}"


print("\n".join(sorted({*names(sys.argv[1]), *unavailable_names(sys.argv[1])})))
