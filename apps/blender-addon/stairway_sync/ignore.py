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


def is_ignored_path(rel_posix_path: str) -> bool:
    parts = [part for part in rel_posix_path.split("/") if part]
    for part in parts:
        lower = part.lower()
        if lower in IGNORED_NAMES or lower.startswith(".stairway"):
            return True
    if parts:
        tail = parts[-1].lower()
        if any(tail.endswith(suffix) for suffix in IGNORED_SUFFIXES):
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
    target = os.path.realpath(os.path.join(root_real, *rel.split("/")))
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
