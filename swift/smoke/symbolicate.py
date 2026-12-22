#!/usr/bin/env python3
"""Turn the address lines in a saved entry or raw MetricKit report into function, file and line.

    python3 -I swift/smoke/symbolicate.py <file.json> [...]

The dSYM of each line is found by its UUID, in Spotlight, Xcode's archives and DerivedData.
"""

import json
import re
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

STACK_LINE = re.compile(r"^(?P<binary>.+) (?P<uuid>[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}) "
                        r"0x(?P<offset>[0-9a-f]+)(?P<pc> pc)?$")
SMALLEST_PAGE_SIZE = 4096
DSYM_PLACES = (("Library/Developer/Xcode/Archives", "*/*.xcarchive/dSYMs/*.dSYM"),
               ("Library/Developer/Xcode/DerivedData", "*/Build/Products/*/*.dSYM"))


def output_of(*command):
    return subprocess.run(command, capture_output=True, text=True).stdout


def slices_in(dsym):
    """Each UUID inside `dsym`, with its DWARF file and architecture."""
    for line in output_of("dwarfdump", "--uuid", str(dsym)).splitlines():
        found = re.match(r"UUID: (\S+) \((\S+)\) (.+)$", line)
        if found:
            yield found[1].upper(), (found[3], found[2])


@lru_cache(maxsize=None)
def index_of_xcode_folders():
    dsyms = [dsym for folder, pattern in DSYM_PLACES for dsym in (Path.home() / folder).glob(pattern)]
    return {uuid: found for dsym in dsyms for uuid, found in slices_in(dsym)}


def in_spotlight(uuid):
    """Spotlight answers with archives and dSYMs, and leaves DerivedData out."""
    for candidate in map(Path, output_of("mdfind", f"com_apple_xcode_dsym_uuids == {uuid}").splitlines()):
        for dsym in candidate.glob("dSYMs/*.dSYM") if candidate.suffix == ".xcarchive" else [candidate]:
            found = dict(slices_in(dsym)).get(uuid)
            if found:
                return found
    return None


@lru_cache(maxsize=None)
def find_dsym(uuid):
    """The DWARF file and architecture that carry exactly this UUID, or None."""
    for source, look in (("Spotlight", in_spotlight), ("Xcode folders", lambda u: index_of_xcode_folders().get(u))):
        found = look(uuid)
        if found:
            print(f"dSYM for {uuid}: {source}", file=sys.stderr)
            return found
    return None


def frames_at(dwarf, arch, offset):
    """What atos says, innermost first: one line, or more where the compiler inlined calls."""
    lines = output_of("atos", "-o", dwarf, "-arch", arch, "-offset", "-i", hex(offset)).splitlines()
    return [line for line in lines if line.strip() and not line.startswith("0x")]


def offset_in_binary(address, field):
    if address is None or address < field:
        return field
    if (address - field) % SMALLEST_PAGE_SIZE and field % SMALLEST_PAGE_SIZE == 0:
        return address - field
    return field


def lines_of_tree(frame, depth=0):
    if "binaryUUID" in frame and "offsetIntoBinaryTextSegment" in frame:
        offset = offset_in_binary(frame.get("address"), frame["offsetIntoBinaryTextSegment"])
        pc = " pc" if depth == 0 else ""
        yield f"{frame.get('binaryName', '?')} {frame['binaryUUID'].upper()} 0x{offset:x}{pc}"
    for sub in frame.get("subFrames", []):
        yield from lines_of_tree(sub, depth + 1)


def stacks_in(value, where=""):
    """Every stack in the JSON, as (where it was found, its lines)."""
    if isinstance(value, dict):
        for number, stack in enumerate(value.get("callStacks", [])):
            lines = [line for root in stack.get("callStackRootFrames", []) for line in lines_of_tree(root)]
            blamed = ", the thread blamed" if stack.get("threadAttributed") else ""
            yield f"{where}.callStacks[{number}]{blamed}", lines
        for key, child in value.items():
            if key != "callStacks":
                yield from stacks_in(child, f"{where}.{key}")
    elif isinstance(value, list):
        for number, child in enumerate(value):
            yield from stacks_in(child, f"{where}[{number}]")
    elif isinstance(value, str):
        lines = value.split("\n")
        if any(STACK_LINE.match(line) for line in lines):
            yield where, lines


def symbolicate(line, missing):
    found = STACK_LINE.match(line)
    if not found:
        return [], False
    dsym = find_dsym(found["uuid"])
    if not dsym:
        missing[found["uuid"]] = found["binary"]
        return ["no dSYM with this UUID"], False
    offset = int(found["offset"], 16)
    frames = frames_at(*dsym, offset if found["pc"] else offset - 1)
    return (frames, True) if frames else (["the dSYM has nothing at this offset"], False)


def main(paths):
    if not paths:
        sys.exit(__doc__)
    missing, resolved, seen = {}, 0, 0
    for path in paths:
        stacks = list(stacks_in(json.loads(Path(path).read_text())))
        if not stacks:
            print(f"{path}: no address stack in this file")
        for where, lines in stacks:
            print(f"\n{path} {where}")
            for line in lines:
                print(f"  {line}")
                answers, ok = symbolicate(line, missing)
                seen += bool(STACK_LINE.match(line))
                resolved += ok
                for answer in answers:
                    print(f"      {answer}")
    print(f"\n{resolved} of {seen} lines symbolicated")
    if missing:
        print("No dSYM found for:")
        for uuid, binary in missing.items():
            print(f"  {binary} {uuid}")
        print("Looked in Spotlight, ~/Library/Developer/Xcode/Archives and DerivedData. For your own app, "
              "keep the archive or the build that made the installed copy. System libraries have no dSYM.")
    sys.exit(0 if resolved else 1)


if __name__ == "__main__":
    main(sys.argv[1:])
