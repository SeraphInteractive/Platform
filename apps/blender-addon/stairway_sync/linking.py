import os
import bpy

from .ignore import to_workspace_relpath

LARGE_PACKED_BYTES = 5 * 1024 * 1024


def _resolve_blend_path(raw_path: str) -> str:
    if not raw_path or raw_path == "<builtin>":
        return ""
    resolved = bpy.path.abspath(raw_path)
    return os.path.realpath(resolved)


def inspect_workspace_links(workspace_root: str) -> list[str]:
    warnings: list[str] = []
    if not workspace_root:
        warnings.append("Workspace folder is not set in add-on preferences.")
        return warnings

    root_real = os.path.realpath(os.path.abspath(workspace_root))

    if bpy.data.filepath:
        if to_workspace_relpath(root_real, bpy.data.filepath) is None:
            warnings.append("Current .blend file is saved outside your Stairway workspace folder.")
    else:
        warnings.append("Current .blend file is unsaved.")

    for lib in getattr(bpy.data, "libraries", []):
        if getattr(lib, "packed_file", None) is not None:
            warnings.append(f"Packed external library: {lib.name} (link externally from Assets/ instead)")
        resolved = _resolve_blend_path(getattr(lib, "filepath", ""))
        if not resolved:
            continue
        if to_workspace_relpath(root_real, resolved) is None:
            warnings.append(f"Library outside workspace: {lib.filepath}")
        elif not os.path.exists(resolved):
            warnings.append(f"Missing linked library on disk: {lib.filepath}")
        elif not str(lib.filepath).startswith("//"):
            warnings.append(f"Non-relative library path: {lib.filepath}")

    for img in getattr(bpy.data, "images", []):
        if getattr(img, "source", "") in ("VIEWER", "GENERATED"):
            continue
        packed = getattr(img, "packed_file", None)
        if packed is not None:
            size = getattr(packed, "size", 0)
            if size >= LARGE_PACKED_BYTES:
                mb = size / (1024 * 1024)
                warnings.append(f"Large packed image ({mb:.1f} MB): {img.name}")
            continue
        resolved = _resolve_blend_path(getattr(img, "filepath", ""))
        if not resolved:
            continue
        if to_workspace_relpath(root_real, resolved) is None:
            warnings.append(f"Image outside workspace: {img.filepath}")
        elif not os.path.exists(resolved):
            warnings.append(f"Missing external image: {img.filepath}")
        elif not str(img.filepath).startswith("//"):
            warnings.append(f"Non-relative image path: {img.filepath}")

    for snd in getattr(bpy.data, "sounds", []):
        if getattr(snd, "packed_file", None) is not None:
            continue
        resolved = _resolve_blend_path(getattr(snd, "filepath", ""))
        if resolved and to_workspace_relpath(root_real, resolved) is None:
            warnings.append(f"Sound outside workspace: {snd.filepath}")

    for cache in getattr(bpy.data, "cache_files", []):
        resolved = _resolve_blend_path(getattr(cache, "filepath", ""))
        if resolved and to_workspace_relpath(root_real, resolved) is None:
            warnings.append(f"Cache file outside workspace: {cache.filepath}")

    for font in getattr(bpy.data, "fonts", []):
        raw = getattr(font, "filepath", "")
        if not raw or raw == "<builtin>" or getattr(font, "packed_file", None) is not None:
            continue
        resolved = _resolve_blend_path(raw)
        if resolved and to_workspace_relpath(root_real, resolved) is None:
            warnings.append(f"Font outside workspace: {raw}")

    return warnings


def make_workspace_paths_relative() -> tuple[bool, str]:
    if not bpy.data.is_saved:
        return False, "Save the .blend file inside your Stairway workspace before making paths relative."
    try:
        bpy.ops.file.make_paths_relative()
        return True, "Converted local file links to Relative Paths (//)."
    except Exception as err:
        return False, f"Could not convert paths cleanly: {err}"
