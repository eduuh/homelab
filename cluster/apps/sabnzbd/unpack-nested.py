#!/usr/bin/env python3
import filecmp
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def unpack_nested(directory):
    root = Path(directory).resolve(strict=True)
    archives = sorted(
        path for path in root.rglob("*")
        if path.suffix.lower() == ".rar" and not path.is_symlink()
    )
    for archive in archives:
        part = re.search(r"\.part(\d+)\.rar$", archive.name, re.IGNORECASE)
        if part and int(part[1]) != 1:
            continue
        # SAB scans the incomplete directory non-recursively, missing season subfolders.
        with tempfile.TemporaryDirectory(prefix=".sab-unpack-", dir=root.parent) as stage:
            subprocess.run(
                ["unrar", "x", "-o-", "-p-", "-idq", str(archive), stage + "/"],
                check=True,
            )
            for source in sorted(Path(stage).rglob("*")):
                if source.is_symlink():
                    raise ValueError(f"Refusing archived symlink: {source.name}")
                if not source.is_file():
                    continue
                destination = archive.parent / source.relative_to(stage)
                if not destination.resolve().is_relative_to(root):
                    raise ValueError(f"Extraction escaped download: {destination}")
                destination.parent.mkdir(parents=True, exist_ok=True)
                if destination.exists():
                    if not filecmp.cmp(source, destination, shallow=False):
                        raise FileExistsError(f"Different file already exists: {destination}")
                else:
                    os.link(source, destination)
            print(f"Extracted {archive.relative_to(root)}", flush=True)


if __name__ == "__main__":
    if os.environ.get("SAB_PP_STATUS", "0") != "0":
        sys.exit("Skipping extraction because SAB post-processing failed")
    unpack_nested(os.environ["SAB_COMPLETE_DIR"])
