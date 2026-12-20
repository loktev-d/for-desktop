import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

import pefile

root = Path(__file__).resolve().parent
exe, output, *wheels = map(Path, sys.argv[1:])
available = {p.name.lower(): p for folder in wheels for p in folder.rglob("*.dll")}
plugins = ["coreelements", "videotestsrc", "d3d11", "nvcodec", "amfcodec", "qsv"]
share = exe.stem == "stoyak-share"
if share:
    plugins.extend(["app", "videoparsersbad"])
pending = [exe] + [available[f"gst{name}.dll"] for name in plugins]
system = set()
bundle = {}
exports = {}


def inspect(path):
    binary = pefile.PE(str(path), fast_load=True)
    if binary.FILE_HEADER.Machine != 0x8664:
        raise ValueError(f"Expected x64: {path}")
    return binary


def verify_symbols(name, dependency):
    if name not in exports:
        with inspect(available[name]) as binary:
            binary.parse_data_directories(directories=[0])
            exports[name] = {s.name or s.ordinal for s in binary.DIRECTORY_ENTRY_EXPORT.symbols}
    for symbol in dependency.imports:
        key = symbol.name or symbol.ordinal
        if key not in exports[name]:
            raise ValueError(f"Missing export {name} {key}")


while pending:
    path = pending.pop()
    if path in bundle:
        continue
    bundle[path] = ("plugins/" if path.parent.name == "gstreamer-1.0" else "") + path.name
    with inspect(path) as binary:
        binary.parse_data_directories(directories=[1, 13])
        for table in ["DIRECTORY_ENTRY_IMPORT", "DIRECTORY_ENTRY_DELAY_IMPORT"]:
            for dep in getattr(binary, table, []):
                name = dep.dll.decode().lower()
                if name in available:
                    verify_symbols(name, dep)
                    pending.append(available[name])
                elif not name.startswith("api-ms-"):
                    system.add(name)

print("Windows imports", sorted(system))
folder = "Stoyak-Share" if share else "Stoyak-Stream-Probe"
for doc in ["SHARE.md" if share else "README.md", "PLAN.md", "NOTICE.txt"]:
    bundle[root / doc] = doc
if share:
    bundle[root / "Cargo.lock"] = "Cargo.lock"
    for license_file in (root / "licenses").glob("*.txt"):
        bundle[license_file] = f"licenses/{license_file.name}"
with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
    for path, dest in bundle.items():
        archive.write(path, f"{folder}/{dest}")
with ZipFile(output) as archive:
    if bad := archive.testzip():
        raise ValueError(bad)
    print(output, len(archive.namelist()), "files", output.stat().st_size, "bytes")
