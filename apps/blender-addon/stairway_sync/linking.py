import hashlib
import os
import shutil
import bpy

from .ignore import to_workspace_relpath

LARGE_PACKED_BYTES = 5 * 1024 * 1024


def _resolve_blend_path(raw_path: str, library=None) -> str:
    if not raw_path or raw_path == "<builtin>":
        return ""
    try:
        resolved = bpy.path.abspath(raw_path, library=library)
    except TypeError:
        resolved = bpy.path.abspath(raw_path)
    return os.path.realpath(os.path.abspath(resolved))


def _describe_owners(datablock, owner_map: dict) -> list[str]:
    users = owner_map.get(datablock) or ()
    labels: list[str] = []
    for owner in users:
        owner_type = type(owner).__name__
        owner_name = getattr(owner, "name", None) or repr(owner)
        if owner_type == "ShaderNodeTree" and getattr(owner, "is_embedded_data", False):
            labels.append("Shader NodeTree")
        else:
            labels.append(f"{owner_type} '{owner_name}'")
        if len(labels) >= 3:
            break
    return labels


def _path_exists_with_udim(resolved: str, raw_path: str, datablock) -> bool:
    if os.path.exists(resolved):
        return True
    if "<UDIM>" in raw_path or getattr(datablock, "source", "") == "TILED":
        parent = os.path.dirname(resolved)
        stem = os.path.basename(resolved).replace("<UDIM>", "")
        if os.path.isdir(parent):
            prefix = stem.split(".")[0] if stem else ""
            try:
                return any(prefix in name for name in os.listdir(parent))
            except OSError:
                return False
    return False


def _studio_version_warning(root_real: str, server_pin: str = "") -> dict | None:
    expected = (server_pin or "").strip()
    pin_path = os.path.join(root_real, ".stairway-blender-version")
    if not expected and os.path.isfile(pin_path):
        try:
            with open(pin_path, "r", encoding="utf-8") as handle:
                expected = handle.read().strip()
        except OSError:
            return None
    if not expected:
        return None
    running = f"{bpy.app.version[0]}.{bpy.app.version[1]}"
    if running == expected or expected.startswith(running + "."):
        return None
    return {
        "severity": "WARNING",
        "kind": "VERSION_MISMATCH",
        "asset_type": "Blender",
        "name": f"Blender {running}",
        "raw_path": "",
        "resolved_path": pin_path if os.path.isfile(pin_path) else "",
        "via_library": "",
        "used_by": [f"Studio requires Blender {expected}"],
        "summary": f"Running Blender {running}, studio pins {expected}.",
        "can_collect": False,
    }


def _make_issue(
    severity: str,
    kind: str,
    asset_type: str,
    datablock,
    raw_path: str,
    resolved: str,
    owner_map: dict,
    summary: str,
    can_collect: bool = False,
) -> dict:
    lib = getattr(datablock, "library", None)
    via_library = str(lib.filepath) if lib is not None else ""
    owners = _describe_owners(datablock, owner_map)
    if via_library and not any(via_library in o for o in owners):
        owners = [f"Inside linked {via_library}"] + owners[:2]
    where = f" [{', '.join(owners)}]" if owners else ""
    return {
        "severity": severity,
        "kind": kind,
        "asset_type": asset_type,
        "name": getattr(datablock, "name", str(datablock)),
        "raw_path": raw_path,
        "resolved_path": resolved,
        "via_library": via_library,
        "used_by": owners,
        "summary": f"{summary}{where}",
        "can_collect": can_collect and lib is None,
        "datablock_ref": datablock,
    }


def inspect_workspace_links_detailed(workspace_root: str, server_blender_pin: str = "") -> list[dict]:
    issues: list[dict] = []
    if not workspace_root:
        issues.append({
            "severity": "ERROR",
            "kind": "CONFIG",
            "asset_type": "Preferences",
            "name": "Workspace Folder",
            "raw_path": "",
            "resolved_path": "",
            "via_library": "",
            "used_by": [],
            "summary": "Workspace folder is not set in add-on preferences.",
            "can_collect": False,
        })
        issues.extend(inspect_embedded_scripts())
        return issues

    root_real = os.path.realpath(os.path.abspath(workspace_root))
    ver_warn = _studio_version_warning(root_real, server_pin=server_blender_pin)
    if ver_warn is not None:
        issues.append(ver_warn)

    if bpy.data.filepath:
        if to_workspace_relpath(root_real, bpy.data.filepath) is None:
            issues.append({
                "severity": "WARNING",
                "kind": "UNSAVED",
                "asset_type": "Scene",
                "name": os.path.basename(bpy.data.filepath),
                "raw_path": bpy.data.filepath,
                "resolved_path": os.path.realpath(bpy.data.filepath),
                "via_library": "",
                "used_by": ["Active .blend"],
                "summary": f"Current .blend is saved outside workspace: {bpy.data.filepath}",
                "can_collect": False,
            })
    else:
        issues.append({
            "severity": "WARNING",
            "kind": "UNSAVED",
            "asset_type": "Scene",
            "name": "Unsaved scene",
            "raw_path": "",
            "resolved_path": "",
            "via_library": "",
            "used_by": ["Active .blend"],
            "summary": "Current .blend file is unsaved.",
            "can_collect": False,
        })

    collections = [
        ("Linked .blend", getattr(bpy.data, "libraries", ()), False, False),
        ("Image", getattr(bpy.data, "images", ()), True, True),
        ("Sound", getattr(bpy.data, "sounds", ()), True, False),
        ("Cache (ABC/USD)", getattr(bpy.data, "cache_files", ()), False, False),
        ("Volume (.vdb)", getattr(bpy.data, "volumes", ()), False, False),
        ("MovieClip", getattr(bpy.data, "movieclips", ()), False, False),
        ("Font", getattr(bpy.data, "fonts", ()), True, False),
    ]

    flagged_blocks = []
    for _, items, _, _ in collections:
        flagged_blocks.extend(items)
    try:
        owner_map = bpy.data.user_map(subset=flagged_blocks) if flagged_blocks else {}
    except Exception:
        owner_map = {}

    for asset_type, items, can_be_packed, is_image in collections:
        for block in items:
            if is_image and getattr(block, "source", "") in ("VIEWER", "GENERATED"):
                continue
            packed = getattr(block, "packed_file", None)
            if packed is not None:
                if asset_type == "Linked .blend":
                    issues.append(_make_issue(
                        "ERROR",
                        "PACKED",
                        asset_type,
                        block,
                        getattr(block, "filepath", ""),
                        "",
                        owner_map,
                        f"Packed external library: {block.name} (link from Assets/ instead)",
                    ))
                elif is_image and getattr(packed, "size", 0) >= LARGE_PACKED_BYTES:
                    mb = getattr(packed, "size", 0) / (1024 * 1024)
                    issues.append(_make_issue(
                        "WARNING",
                        "PACKED",
                        asset_type,
                        block,
                        getattr(block, "filepath", ""),
                        "",
                        owner_map,
                        f"Large packed image ({mb:.1f} MB): {block.name}",
                    ))
                continue

            raw_path = getattr(block, "filepath", "") or ""
            if not raw_path or raw_path == "<builtin>":
                continue
            lib = getattr(block, "library", None)
            resolved = _resolve_blend_path(raw_path, library=lib)
            if not resolved:
                continue

            in_workspace = to_workspace_relpath(root_real, resolved) is not None
            exists = _path_exists_with_udim(resolved, raw_path, block)

            if not in_workspace:
                can_collect = exists and "<UDIM>" not in raw_path and getattr(block, "source", "") != "TILED"
                issues.append(_make_issue(
                    "ERROR",
                    "OUTSIDE_WORKSPACE",
                    asset_type,
                    block,
                    raw_path,
                    resolved,
                    owner_map,
                    f"{asset_type} outside Stairway workspace: {resolved}",
                    can_collect=can_collect,
                ))
            elif not exists:
                issues.append(_make_issue(
                    "ERROR",
                    "MISSING",
                    asset_type,
                    block,
                    raw_path,
                    resolved,
                    owner_map,
                    f"Missing {asset_type.lower()} on disk: {raw_path}",
                ))
            elif not str(raw_path).startswith("//"):
                issues.append(_make_issue(
                    "WARNING",
                    "NON_RELATIVE",
                    asset_type,
                    block,
                    raw_path,
                    resolved,
                    owner_map,
                    f"Non-relative {asset_type.lower()} path: {raw_path}",
                ))

    for scene in getattr(bpy.data, "scenes", ()):
        seq_ed = getattr(scene, "sequence_editor", None)
        if seq_ed is None:
            continue
        strips = getattr(seq_ed, "sequences_all", None) or getattr(seq_ed, "strips_all", ())
        for strip in strips:
            raw_path = getattr(strip, "filepath", "") or ""
            if not raw_path:
                continue
            resolved = _resolve_blend_path(raw_path)
            if resolved and to_workspace_relpath(root_real, resolved) is None:
                issues.append({
                    "severity": "ERROR",
                    "kind": "OUTSIDE_WORKSPACE",
                    "asset_type": "VSE Strip",
                    "name": getattr(strip, "name", "Strip"),
                    "raw_path": raw_path,
                    "resolved_path": resolved,
                    "via_library": "",
                    "used_by": [f"Scene '{scene.name}' Sequencer"],
                    "summary": f"Sequencer strip outside workspace: {resolved} [Scene '{scene.name}']",
                    "can_collect": False,
                })

    issues.extend(inspect_embedded_scripts())
    return issues


def inspect_embedded_scripts() -> list[dict]:
    findings: list[dict] = []
    for txt in getattr(bpy.data, "texts", ()):
        name = getattr(txt, "name", "Script")
        use_mod = bool(getattr(txt, "use_module", False))
        lower = name.lower()
        body = ""
        try:
            body = txt.as_string()[:2000] if hasattr(txt, "as_string") else ""
        except Exception:
            body = ""
        looks_python = use_mod or lower.endswith(".py") or any(k in body for k in ("import bpy", "import os", "subprocess", "exec(", "eval("))
        if not looks_python:
            continue
        findings.append({
            "severity": "WARNING",
            "kind": "EMBEDDED_SCRIPT",
            "asset_type": "Embedded Script",
            "name": name,
            "raw_path": "",
            "resolved_path": "",
            "via_library": "",
            "used_by": ["Register auto-run enabled (scripts disabled on safe open)" if use_mod else "Embedded Text datablock"],
            "summary": f"Embedded Python text '{name}' (auto-run={'ON' if use_mod else 'off'} - scripts disabled on open)",
            "can_collect": False,
        })

    scripted_owners: list[str] = []
    for col_name in ("objects", "meshes", "armatures", "materials", "node_groups", "worlds", "scenes", "cameras", "lights", "shape_keys"):
        for block in getattr(bpy.data, col_name, ()):
            anim = getattr(block, "animation_data", None)
            for fc in getattr(anim, "drivers", ()):
                drv = getattr(fc, "driver", None)
                if getattr(drv, "type", "") == "SCRIPTED":
                    scripted_owners.append(f"{block.name} ({col_name})")
                    break
    if scripted_owners:
        findings.append({
            "severity": "WARNING",
            "kind": "EMBEDDED_SCRIPT",
            "asset_type": "Scripted Drivers",
            "name": f"{len(scripted_owners)} datablock(s)",
            "raw_path": "",
            "resolved_path": "",
            "via_library": "",
            "used_by": scripted_owners[:4],
            "summary": f"{len(scripted_owners)} datablock(s) use scripted drivers (disabled on safe open; normal for Rigify rigs)",
            "can_collect": False,
        })
    return findings


def inspect_workspace_links(workspace_root: str, server_blender_pin: str = "") -> list[str]:
    return [item["summary"] for item in inspect_workspace_links_detailed(workspace_root, server_blender_pin=server_blender_pin)]


def _sha256_short(path: str) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()[:8]


def collect_external_files_into_workspace(workspace_root: str) -> tuple[int, list[str]]:
    if not bpy.data.is_saved or not bpy.data.filepath:
        return 0, ["Save your .blend file inside your Stairway workspace folder first."]

    root_real = os.path.realpath(os.path.abspath(workspace_root))
    blend_dir = os.path.dirname(os.path.realpath(bpy.data.filepath))
    if to_workspace_relpath(root_real, blend_dir) is None:
        return 0, ["Current .blend must be saved inside your Stairway workspace before collecting external assets."]

    issues = inspect_workspace_links_detailed(workspace_root)
    ext_dir = os.path.join(blend_dir, "external")
    copied = 0
    errors: list[str] = []

    for issue in issues:
        if issue.get("kind") != "OUTSIDE_WORKSPACE" or not issue.get("can_collect"):
            continue
        block = issue.get("datablock_ref")
        src = issue.get("resolved_path") or ""
        if block is None or not os.path.isfile(src):
            continue
        try:
            os.makedirs(ext_dir, exist_ok=True)
            base_name = os.path.basename(src)
            dest = os.path.join(ext_dir, base_name)
            if os.path.exists(dest):
                src_hash = _sha256_short(src)
                dest_hash = _sha256_short(dest)
                if src_hash != dest_hash:
                    stem, ext = os.path.splitext(base_name)
                    dest = os.path.join(ext_dir, f"{stem}_{src_hash}{ext}")
            if not os.path.exists(dest):
                shutil.copy2(src, dest)
            rel_blender = bpy.path.relpath(dest)
            block.filepath = rel_blender
            if hasattr(block, "reload"):
                try:
                    block.reload()
                except Exception:
                    pass
            copied += 1
        except Exception as err:
            errors.append(f"{getattr(block, 'name', src)}: {err}")

    if copied > 0:
        try:
            bpy.ops.file.make_paths_relative()
            bpy.ops.wm.save_mainfile()
        except Exception as err:
            errors.append(f"Copied {copied} file(s), but failed saving .blend: {err}")

    return copied, errors


def make_workspace_paths_relative(save_if_saved: bool = False) -> tuple[bool, str]:
    if not bpy.data.is_saved:
        return False, "Save the .blend file inside your Stairway workspace before making paths relative."
    try:
        bpy.ops.file.make_paths_relative()
        if save_if_saved and bpy.data.is_dirty:
            bpy.ops.wm.save_mainfile()
        return True, "Converted local file links to Relative Paths (//)."
    except Exception as err:
        return False, f"Could not convert paths cleanly: {err}"
