"""Export report files and observe workload completion inside the isolated worker."""
from base64 import b64encode
from hashlib import sha256
from pathlib import Path
import re
import tarfile


WEB = {".html", ".htm", ".css", ".js", ".mjs", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".json"}


def unpack(project):
    with tarfile.open("/eval/report-source.tar") as archive:
        for entry in archive:
            path = project / entry.name
            if not path.resolve().is_relative_to(project):
                raise ValueError("Snapshot path leaves the workspace")
            if entry.isdir():
                path.mkdir(parents=True, exist_ok=True)
            elif entry.isfile():
                path.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(entry) as source:
                    path.write_bytes(source.read())
                if entry.mode & 0o111:
                    path.chmod(0o755)
            else:
                raise ValueError("Snapshot must contain only regular files and directories")
    return {p.relative_to(project).as_posix(): sha256(p.read_bytes()).hexdigest()
            for p in project.rglob("*") if p.is_file()}


def first_page(project, baseline):
    return next((p.relative_to(project).as_posix() for p in sorted(project.rglob("*.htm*"))
                 if p.suffix in (".html", ".htm") and p.is_file() and not p.is_symlink()
                 and p.relative_to(project).as_posix() not in baseline), None)


def export(project, baseline):
    files, pages = {}, []
    size = 0
    for path in sorted(project.rglob("*")):
        name = path.relative_to(project).as_posix()
        if name == "opencode.json" or name in baseline or path.suffix not in WEB or path.is_symlink() or not path.is_file():
            continue
        size += path.stat().st_size
        if size > 8 * 1024 * 1024 or len(files) >= 256:
            return {}, [], [], "artifact_bundle_limit"
        files[name] = b64encode(path.read_bytes()).decode()
        if path.suffix in (".html", ".htm"):
            pages.append(name)
    modified = []
    for name, digest in baseline.items():
        path = project / name
        if path.is_symlink() or not path.is_file() or sha256(path.read_bytes()).hexdigest() != digest:
            modified.append(name)
    return files, pages, sorted(modified), None


def local_links(answer):
    return sorted(set(re.findall(r"http://(?:127\.0\.0\.1|localhost):\d+(?:/[^\s)'\"\x60<>]*)?", answer)))
