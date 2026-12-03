import fnmatch
import os
import posixpath

IGNORED_NAMES = frozenset({
    "quit.blend",
    "__pycache__",
    ".ds_store",
    "thumbs.db",
    "desktop.ini",
    ".git",
    ".stairway-index.json",
    ".stairway-trash",
})

IGNORED_SUFFIXES = (
    ".blend1",
    ".blend2",
    ".blend@",
    ".tmp",
    ".bak",
    ".swp",
)

BLOCKED_EXTENSIONS = frozenset({
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".bat",
    ".cmd",
    ".ps1",
    ".psm1",
    ".psd1",
    ".vbs",
    ".vbe",
    ".js",
    ".jse",
    ".mjs",
    ".cjs",
    ".wsf",
    ".wsh",
    ".msi",
    ".msix",
    ".msp",
    ".scr",
    ".com",
    ".pif",
    ".hta",
    ".cpl",
    ".jar",
    ".sh",
    ".bash",
    ".zsh",
    ".ksh",
    ".csh",
    ".appimage",
    ".dmg",
    ".pkg",
    ".deb",
    ".rpm",
    ".apk",
    ".run",
    ".lnk",
    ".url",
    ".reg",
    ".inf",
})


def is_blocked_extension(rel_posix_path: str) -> bool:
    name = rel_posix_path.replace("\\", "/").split("/")[-1].strip().rstrip(". ").lower()
    if not name:
        return False
    return any(name.endswith(ext) for ext in BLOCKED_EXTENSIONS)


def load_ignore_patterns(workspace_root: str) -> tuple[str, ...]:
    ignore_file = os.path.join(workspace_root, ".stairwayignore")
    if not os.path.isfile(ignore_file):
        return ()
    patterns: list[str] = []
    try:
        with open(ignore_file, "r", encoding="utf-8") as handle:
            for raw_line in handle:
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                patterns.append(line.replace("\\", "/").lstrip("/"))
    except OSError:
        return ()
    return tuple(patterns)


def is_ignored_path(rel_posix_path: str, extra_patterns: tuple[str, ...] = ()) -> bool:
    clean = rel_posix_path.replace("\\", "/").lstrip("/")
    parts = [part for part in clean.split("/") if part]
    for part in parts:
        lower = part.lower()
        if lower in IGNORED_NAMES or lower.startswith(".stairway"):
            return True
    if parts:
        tail = parts[-1].lower()
        if any(tail.endswith(suffix) for suffix in IGNORED_SUFFIXES):
            return True
    for pat in extra_patterns:
        trimmed = pat.rstrip("/")
        if not trimmed:
            continue
        if pat.endswith("/"):
            if clean == trimmed or clean.startswith(trimmed + "/") or any(fnmatch.fnmatch(p, trimmed) for p in parts):
                return True
        elif fnmatch.fnmatch(clean, trimmed) or (parts and fnmatch.fnmatch(parts[-1], trimmed)):
            return True
    return False


def normalize_workspace_relpath(raw_path: str) -> str:
    cleaned = raw_path.replace("\\", "/").strip().lstrip("/")
    normalized = posixpath.normpath(cleaned)
    if normalized in ("", ".") or normalized.startswith("../") or normalized == "..":
        raise ValueError(f"unsafe relative path: {raw_path}")
    return normalized


def safe_local_path(workspace_root: str, rel_posix_path: str) -> str:
    rel = normalize_workspace_relpath(rel_posix_path)
    root_real = os.path.realpath(os.path.abspath(workspace_root))
    probe = root_real
    for part in rel.split("/"):
        probe = os.path.join(probe, part)
        if os.path.islink(probe):
            raise ValueError(f"Symlinks are blocked in workspace: {rel_posix_path}")
    target = os.path.realpath(probe)
    if target != root_real and not target.startswith(root_real + os.sep):
        raise ValueError(f"path escapes workspace root: {rel_posix_path}")
    return target


def to_workspace_relpath(workspace_root: str, abs_path: str) -> str | None:
    root_real = os.path.realpath(os.path.abspath(workspace_root))
    target_real = os.path.realpath(os.path.abspath(abs_path))
    if target_real != root_real and not target_real.startswith(root_real + os.sep):
        return None
    rel = os.path.relpath(target_real, root_real).replace(os.sep, "/")
    if rel == "." or rel.startswith("../"):
        return None
    return rel
