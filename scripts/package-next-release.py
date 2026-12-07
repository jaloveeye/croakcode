#!/usr/bin/env python3
"""Packages the standalone `next/` croakcode for its own release channel.

    scripts/package-next-release.py [--no-build] [--notes "..."] [targets...]

This path is deliberately non-destructive: it writes `croakcode-next`
archives and a `croakcode-next` manifest under `dist/release/next/`, leaving
the existing `croakcode` release built from `upstream/` untouched.

    croakcode-next-<version>-<target>.tar.gz   linux and darwin
    croakcode-next-<version>-<target>.zip      windows
    SHA256SUMS
    manifest.json

Archives contain only `bin/croakcode-next[.exe]`; the standalone binary reads
the existing `~/.croakcode` and per-project configuration at runtime.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import zipfile
from datetime import datetime, timezone

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION_FILE = os.path.join(REPO, "next", "version.ts")
ENTRY = os.path.join(REPO, "next", "cli.ts")
TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"]
BUN_TARGETS = {
    "linux-x64": "bun-linux-x64",
    "linux-arm64": "bun-linux-arm64",
    "darwin-x64": "bun-darwin-x64",
    "darwin-arm64": "bun-darwin-arm64",
    "windows-x64": "bun-windows-x64",
}
VERSION = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


def die(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    sys.exit(1)


def source_version() -> str:
    try:
        with open(VERSION_FILE, encoding="utf-8") as f:
            text = f.read()
    except OSError as error:
        die(f"cannot read {VERSION_FILE}: {error}")
    match = re.search(r'^export const VERSION = "([^"]+)"$', text, re.M)
    if not match:
        die(f"no VERSION export in {VERSION_FILE}")
    version = match.group(1)
    if not VERSION.match(version):
        die(f"unexpected version in {VERSION_FILE}: {version}")
    return version


def binary_path(root: str, target: str) -> str:
    name = "croakcode-next.exe" if target.startswith("windows") else "croakcode-next"
    return os.path.join(root, target, "bin", name)


def build(target: str, root: str) -> str:
    path = binary_path(root, target)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    done = subprocess.run(
        ["bun", "build", "--compile", ENTRY, "--outfile", path, f"--target={BUN_TARGETS[target]}"],
        cwd=REPO,
    )
    if done.returncode != 0:
        die(f"build failed for {target}")
    if not os.path.isfile(path) or os.path.getsize(path) == 0:
        die(f"build produced no binary for {target}: {path}")
    return path


def checked_binary(root: str, target: str) -> str:
    path = binary_path(root, target)
    if not os.path.isfile(path):
        die(f"missing binary for {target}: {path}; run without --no-build")
    if os.path.getsize(path) == 0:
        die(f"empty binary for {target}: {path}")
    return path


def archive(target: str, version: str, binary: str, out_dir: str) -> str:
    if target.startswith("windows"):
        name = f"croakcode-next-{version}-{target}.zip"
        with zipfile.ZipFile(os.path.join(out_dir, name), "w", zipfile.ZIP_DEFLATED) as z:
            z.write(binary, "bin/croakcode-next.exe")
        return name
    name = f"croakcode-next-{version}-{target}.tar.gz"
    with tarfile.open(os.path.join(out_dir, name), "w:gz") as t:
        info = t.gettarinfo(binary, "bin/croakcode-next")
        info.uid = info.gid = 0
        info.uname = info.gname = ""
        info.mode = 0o755
        with open(binary, "rb") as f:
            t.addfile(info, f)
    return name


def sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("targets", nargs="*", default=TARGETS)
    parser.add_argument("--no-build", action="store_true", help="package binaries already under --bin-root")
    parser.add_argument("--bin-root", default=os.path.join(REPO, "dist", "next-build"),
                        help="where build outputs live (default: dist/next-build)")
    parser.add_argument("--out-dir", help="release directory (default: dist/release/next/<version>)")
    parser.add_argument("--notes", default="", help="release notes written to manifest.json")
    args = parser.parse_args()
    targets = args.targets or TARGETS
    unknown = [target for target in targets if target not in TARGETS]
    if unknown:
        die(f"unknown targets {unknown}; choose from {TARGETS}")

    version = source_version()
    out_dir = args.out_dir or os.path.join(REPO, "dist", "release", "next", version)
    os.makedirs(out_dir, exist_ok=True)

    if not args.no_build and shutil.which("bun") is None:
        die("bun is not installed (https://bun.sh)")

    binaries = {
        target: checked_binary(args.bin_root, target) if args.no_build else build(target, args.bin_root)
        for target in targets
    }
    files = {}
    for target in targets:
        name = archive(target, version, binaries[target], out_dir)
        path = os.path.join(out_dir, name)
        files[target] = {"file": name, "sha256": sha256(path), "size": os.path.getsize(path)}
        print(f"{name:52} {files[target]['size'] // 1024 // 1024:4} MB  {files[target]['sha256'][:16]}")

    with open(os.path.join(out_dir, "SHA256SUMS"), "w", encoding="utf-8") as f:
        for item in files.values():
            f.write(f"{item['sha256']}  {item['file']}\n")
    manifest = {
        "product": "croakcode-next",
        "latest": version,
        "released": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "notes": args.notes,
        "files": files,
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"wrote {os.path.relpath(out_dir, REPO)}: {len(files)} archives, SHA256SUMS, manifest.json")
    print(f"version {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
