#!/usr/bin/env python3
"""Verify and relocate one pinned Splash bundle on an arm64 Mac."""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import posixpath
import subprocess
import tarfile
import tempfile


MANIFEST = Path(__file__).resolve().parents[2] / "backends/splash-manifest.json"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect_archive(archive, bundle):
    root = bundle["root"]
    members = archive.getmembers()
    seen = set()
    for member in members:
        path = PurePosixPath(member.name)
        if not path.parts or path.parts[0] != root or ".." in path.parts or path in seen:
            raise ValueError(f"Unexpected or duplicate archive path: {member.name}")
        seen.add(path)
        if member.issym() or member.islnk():
            target = member.linkname
            if target.startswith("/"):
                raise ValueError(f"Absolute archive link: {member.name} -> {target}")
            if member.issym():
                target = posixpath.join(str(path.parent), target)
            if PurePosixPath(posixpath.normpath(target)).parts[:1] != (root,):
                raise ValueError(f"Archive link escapes the bundle: {member.name}")
        elif not (member.isdir() or member.isfile()):
            raise ValueError(f"Unexpected archive member: {member.name}")
    unpacked = sum(member.size for member in members if member.isfile())
    if unpacked != bundle["unpacked_bytes"]:
        raise ValueError(f"Unexpected unpacked size: {unpacked}")
    print(f"{len(members)} archive entries, {unpacked} regular-file bytes", flush=True)
    return members


def probe(root, work_dir, release):
    paths = release["entrypoints"]
    metadata = json.loads((root / paths["release_metadata"]).read_text())
    if metadata["version"] != release["engine_version"]:
        raise ValueError("Bundle release metadata does not match the manifest")
    for notice in release["notices"].values():
        if sha256(root / notice["path"]) != notice["sha256"]:
            raise ValueError(f"Unexpected license or notice bytes: {notice['path']}")
    python = root / paths["python"]
    engine = root / paths["engine"]
    for executable in (python.resolve(strict=True), engine):
        subprocess.run(["codesign", "--verify", "--strict", "--verbose=2", executable], check=True)
        subprocess.run(["codesign", "-dv", "--verbose=2", executable], check=True)

    home = work_dir / "home"
    home.mkdir()
    env = {
        "PATH": "/nonexistent",
        "HOME": str(home),
        "PYTHONPATH": str(root),
        "PYTHONNOUSERSITE": "1",
        "HF_HUB_OFFLINE": "1",
    }
    script = """
import importlib
from pathlib import Path
import sys

root = Path(sys.argv[1])
server = importlib.import_module(sys.argv[2])
prepare = importlib.import_module(sys.argv[3])
assert Path(sys.executable).resolve().is_relative_to(root)
assert Path(server.__file__).resolve().is_relative_to(root)
assert Path(prepare.__file__).resolve().is_relative_to(root)
assert callable(getattr(prepare, sys.argv[4]))
print(f"Python {sys.version.split()[0]} imported {server.__name__} and {prepare.__name__} from the relocated bundle.")
"""
    subprocess.run(
        [python, "-B", "-s", "-P", "-c", script, root, paths["server_module"],
         paths["prepare_module"], paths["prepare_function"]],
        cwd=work_dir, env=env, check=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("release_id")
    args = parser.parse_args()
    manifest = json.loads(MANIFEST.read_text())
    release = next((entry for entry in manifest["releases"]
                    if entry["release_id"] == args.release_id), None)
    if not release:
        parser.error(f"unknown Splash release ID {args.release_id}")
    bundle = release["bundle"]
    if args.archive.stat().st_size != bundle["size"] or sha256(args.archive) != bundle["sha256"]:
        raise ValueError("Archive size or SHA-256 does not match the manifest")
    with tempfile.TemporaryDirectory(prefix="atomic-splash-") as directory:
        work_dir = Path(directory).resolve()
        with tarfile.open(args.archive, "r:gz") as archive:
            members = inspect_archive(archive, bundle)
            archive.extractall(work_dir, members=members, filter="data")
        root = work_dir / "moved bundle"
        (work_dir / bundle["root"]).rename(root)
        probe(root, work_dir, release)


if __name__ == "__main__":
    main()
