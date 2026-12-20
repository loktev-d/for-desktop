import subprocess
import sys
from pathlib import Path

import pefile

root = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
out.mkdir(parents=True, exist_ok=True)
for lib in ["glib-2.0", "gio-2.0", "gobject-2.0", "gstreamer-1.0", "gstapp-1.0", "gstbase-1.0"]:
    dll, = root.rglob(f"{lib}-0.dll")
    definition = out / f"{lib}.def"
    with pefile.PE(str(dll), fast_load=True) as binary:
        binary.parse_data_directories(directories=[0])
        exports = []
        for symbol in binary.DIRECTORY_ENTRY_EXPORT.symbols:
            if not symbol.name:
                continue
            section = binary.get_section_by_rva(symbol.address)
            suffix = "" if section.IMAGE_SCN_MEM_EXECUTE else " DATA"
            exports.append(symbol.name.decode("ascii") + suffix)
        definition.write_text(f'LIBRARY "{dll.name}"\nEXPORTS\n' + "\n".join(exports) + "\n")
    subprocess.run(["llvm-lib", "/machine:x64", f"/def:{definition}", f"/out:{out / (lib + '.lib')}"], check=True)
    name = lib.replace("gstapp", "gstreamer_app").replace("gstbase", "gstreamer_base")
    key = "SYSTEM_DEPS_" + name.upper().replace("-", "_").replace(".", "_")
    for field, value in [("NO_PKG_CONFIG", "1"), ("LIB", lib), ("SEARCH_NATIVE", out)]:
        print(f"{key}_{field}={value}")
