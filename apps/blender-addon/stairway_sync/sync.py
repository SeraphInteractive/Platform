from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import mimetypes
import os
import shutil
import threading
import time
import zlib

from . import api
from .ignore import is_blocked_extension, is_ignored_path, load_ignore_patterns, normalize_workspace_relpath, safe_local_path

HASH_BUFFER_BYTES = 2 * 1024 * 1024
DEFAULT_DIRECT_LIMIT_BYTES = 25 * 1024 * 1024
DEFAULT_HARD_LIMIT_BYTES = 2 * 1024 * 1024 * 1024
MULTIPART_CONCURRENCY = 4


class SyncStatusState:
    def __init__(self):
        self.lock = threading.Lock()
        self.busy = False
        self.progress = 0.0
        self.status_text = "Idle"
        self.error_text = ""
        self.last_warnings: list[str] = []
        self.link_issues: list[dict] = []
        self.entries: list[dict] = []
        self.checkpoints: list[dict] = []
        self.active_claims: list[dict] = []
        self.manageable_shots: list[dict] = []
        self.dept_by_id: dict[str, str] = {}
        self.actor_role: str = ""
        self.upload_requests: list[dict] = []
        self.direct_limit_bytes = DEFAULT_DIRECT_LIMIT_BYTES
        self.hard_max_file_bytes = DEFAULT_HARD_LIMIT_BYTES
        self.required_blender_version = ""
        self.enforce_link_checks = False
        self.can_bypass_approval = False
        self.can_write_assets = False
        self.can_read_all_depts = False
        self.is_frozen = False
        self.pending_approval_payload: dict | None = None
        self.active_request_id: str = ""
        self.active_request_status: str = ""

    def snapshot(self) -> dict:
        with self.lock:
            return {
                "busy": self.busy,
                "progress": self.progress,
                "status_text": self.status_text,
                "error_text": self.error_text,
                "last_warnings": list(self.last_warnings),
                "link_issues": [dict(item) for item in self.link_issues],
                "entries": list(self.entries),
                "checkpoints": list(self.checkpoints),
                "active_claims": list(self.active_claims),
                "manageable_shots": list(self.manageable_shots),
                "dept_by_id": dict(self.dept_by_id),
                "actor_role": self.actor_role,
                "upload_requests": list(self.upload_requests),
                "direct_limit_bytes": self.direct_limit_bytes,
                "hard_max_file_bytes": self.hard_max_file_bytes,
                "required_blender_version": self.required_blender_version,
                "enforce_link_checks": self.enforce_link_checks,
                "can_bypass_approval": self.can_bypass_approval,
                "can_write_assets": self.can_write_assets,
                "can_read_all_depts": self.can_read_all_depts,
                "is_frozen": self.is_frozen,
                "pending_approval_payload": self.pending_approval_payload,
                "active_request_id": self.active_request_id,
                "active_request_status": self.active_request_status,
            }

    def update(self, **kwargs):
        with self.lock:
            for key, value in kwargs.items():
                setattr(self, key, value)


SYNC_STATE = SyncStatusState()


def _load_hash_cache(workspace_root: str) -> dict:
    cache_path = os.path.join(workspace_root, ".stairway-index.json")
    try:
        with open(cache_path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_hash_cache(workspace_root: str, cache: dict) -> None:
    os.makedirs(workspace_root, exist_ok=True)
    cache_path = os.path.join(workspace_root, ".stairway-index.json")
    tmp_path = f"{cache_path}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as handle:
        json.dump(cache, handle, indent=2)
    os.replace(tmp_path, cache_path)


def _trash_file(workspace_root: str, rel: str, abs_path: str) -> None:
    if not os.path.exists(abs_path):
        return
    trash_root = os.path.join(workspace_root, ".stairway-trash", time.strftime("%Y%m%d_%H%M%S"))
    dest = os.path.join(trash_root, *rel.split("/"))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.move(abs_path, dest)


def _sha256_file(path: str) -> tuple[str, int]:
    hasher = hashlib.sha256()
    size = 0
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(HASH_BUFFER_BYTES)
            if not chunk:
                break
            hasher.update(chunk)
            size += len(chunk)
    return hasher.hexdigest(), size


def compute_cached_hash(workspace_root: str, rel_path: str, abs_path: str, cache: dict) -> tuple[str, int]:
    st = os.stat(abs_path)
    cached = cache.get(rel_path)
    if (
        isinstance(cached, dict)
        and cached.get("size") == st.st_size
        and cached.get("mtime_ns") == st.st_mtime_ns
        and isinstance(cached.get("sha256"), str)
    ):
        return cached["sha256"], int(st.st_size)

    digest, size = _sha256_file(abs_path)
    prev = cached if isinstance(cached, dict) else {}
    cache[rel_path] = {
        "size": size,
        "mtime_ns": st.st_mtime_ns,
        "sha256": digest,
        "synced_sha256": prev.get("synced_sha256", ""),
        "synced_version": prev.get("synced_version", 0),
    }
    return digest, size


def _is_valid_blend_file(abs_path: str) -> bool:
    if not abs_path.lower().endswith(".blend"):
        return True
    try:
        with open(abs_path, "rb") as handle:
            head = handle.read(4096)
    except OSError:
        return False
    if len(head) >= 12 and head[:7] == b"BLENDER":
        return True
    if head.startswith(b"\x1f\x8b\x08"):
        try:
            out = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(head, 64)
            return len(out) >= 7 and out[:7] == b"BLENDER"
        except zlib.error:
            return False
    if head.startswith(b"\x28\xb5\x2f\xfd"):
        return True
    return False


def scan_local_scope(
    workspace_root: str,
    scope_prefixes: list[str],
    skipped_warnings: list[str] | None = None,
) -> tuple[list[dict], dict]:
    cache = _load_hash_cache(workspace_root)
    results = []
    if not os.path.isdir(workspace_root):
        return results, cache

    extra_ignores = load_ignore_patterns(workspace_root)
    clean_prefixes = [normalize_workspace_relpath(p).rstrip("/") for p in scope_prefixes if p]
    for dirpath, dirnames, filenames in os.walk(workspace_root, followlinks=False):
        rel_dir = os.path.relpath(dirpath, workspace_root).replace(os.sep, "/")
        if rel_dir == ".":
            rel_dir = ""
        kept_dirs = []
        for d in dirnames:
            d_path = os.path.join(dirpath, d)
            rel_d = f"{rel_dir}/{d}".lstrip("/")
            if os.path.islink(d_path):
                if skipped_warnings is not None and (not clean_prefixes or any(rel_d == p or rel_d.startswith(p + "/") for p in clean_prefixes)):
                    skipped_warnings.append(f"Skipped symlink directory (blocked): {rel_d}")
                continue
            if not is_ignored_path(rel_d + "/", extra_ignores):
                kept_dirs.append(d)
        dirnames[:] = kept_dirs
        for name in filenames:
            abs_path = os.path.join(dirpath, name)
            rel_path = os.path.relpath(abs_path, workspace_root).replace(os.sep, "/")
            in_scope = not clean_prefixes or any(rel_path == p or rel_path.startswith(p + "/") for p in clean_prefixes)
            if os.path.islink(abs_path):
                if skipped_warnings is not None and in_scope:
                    skipped_warnings.append(f"Skipped symlink file (blocked): {rel_path}")
                continue
            if is_ignored_path(rel_path, extra_ignores):
                continue
            if is_blocked_extension(rel_path):
                if skipped_warnings is not None and in_scope:
                    skipped_warnings.append(f"Skipped unsafe/executable file (blocked): {rel_path}")
                continue
            if not in_scope:
                continue
            digest, size = compute_cached_hash(workspace_root, rel_path, abs_path, cache)
            content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
            cached = cache.get(rel_path) or {}
            results.append({
                "path": rel_path,
                "abs_path": abs_path,
                "sha256": digest,
                "sizeBytes": size,
                "contentType": content_type,
                "baseVersion": int(cached.get("synced_version") or 0),
            })

    _save_hash_cache(workspace_root, cache)
    return results, cache


def _extract_active_request(requests: list[dict]) -> tuple[str, str]:
    for req in requests:
        st = req.get("status", "")
        if st in ("pending", "approved"):
            return str(req.get("id") or ""), st
    return "", ""


def _apply_manifest_snapshot(manifest: dict, user_id: str, api_url: str, token: str) -> None:
    entries = manifest.get("entries", [])
    checkpoints = manifest.get("checkpoints", [])
    active_claims = manifest.get("activeClaims", [])
    if not active_claims and user_id:
        shots = api.get_my_active_shots(api_url, token)
        active_claims = [
            s for s in shots if s.get("status") in ("claimed", "submitted") and (s.get("claimer") or {}).get("id") == user_id
        ]
    actor_role = str(manifest.get("actorRole") or "")
    manageable_shots: list[dict] = []
    dept_by_id: dict[str, str] = {}
    if actor_role in ("supervisor", "admin", "super_admin"):
        try:
            all_shots = api.get_shots(api_url, token)
        except Exception:
            all_shots = []
        dept_rows: list[dict] = []
        try:
            dept_rows = api.get_departments(api_url, token)
            dept_by_id = {str(d.get("id")): str(d.get("slug")) for d in dept_rows if d.get("id") and d.get("slug")}
        except Exception:
            dept_rows = []
        specialties: set[str] = set()
        if actor_role == "supervisor":
            try:
                me = api.get_session_me(api_url, token)
                specialties = {str(s) for s in (me.get("specialties") or [])}
            except Exception:
                specialties = set()
        dept_specs = {str(d.get("id")): {str(s) for s in (d.get("supervisorSpecialties") or [])} for d in dept_rows}
        for s in all_shots:
            if s.get("status") == "approved":
                continue
            if actor_role in ("admin", "super_admin") or not dept_specs:
                manageable_shots.append(s)
            elif specialties & dept_specs.get(str(s.get("departmentId") or ""), set()):
                manageable_shots.append(s)
    requests = manifest.get("uploadRequests", [])
    req_id, req_status = _extract_active_request(requests)
    SYNC_STATE.update(
        entries=entries,
        checkpoints=checkpoints,
        active_claims=active_claims,
        manageable_shots=manageable_shots,
        dept_by_id=dept_by_id,
        actor_role=actor_role,
        upload_requests=requests,
        direct_limit_bytes=int(manifest.get("directUploadLimitBytes") or DEFAULT_DIRECT_LIMIT_BYTES),
        hard_max_file_bytes=int(manifest.get("hardMaxFileBytes") or DEFAULT_HARD_LIMIT_BYTES),
        required_blender_version=str(manifest.get("requiredBlenderVersion") or ""),
        enforce_link_checks=bool(manifest.get("enforceLinkChecks")),
        can_bypass_approval=bool(manifest.get("canBypassApproval")),
        can_write_assets=bool(manifest.get("canWriteAssets")),
        can_read_all_depts=bool(manifest.get("canReadAllDepts")),
        is_frozen=bool(manifest.get("isFrozen")),
        active_request_id=req_id,
        active_request_status=req_status,
    )


def filter_entries(entries: list[dict], scope: str, claims: list[dict], dept_slug: str) -> list[dict]:
    if scope == "ASSETS":
        return [e for e in entries if e.get("rootKind") == "assets"]
    if scope == "CLAIMED":
        claim_ids = {c.get("id") for c in claims}
        return [e for e in entries if e.get("rootKind") == "assets" or e.get("shotId") in claim_ids]
    if scope == "DEPT" and dept_slug:
        return [e for e in entries if e.get("rootKind") == "assets" or e.get("departmentSlug") == dept_slug]
    return entries


def handle_worker_error(api_url: str, err: Exception, status_label: str) -> None:
    if isinstance(err, api.ApiError) and err.status == 401:
        from . import auth

        auth.clear_saved_session(api_url)
        SYNC_STATE.update(
            entries=[],
            checkpoints=[],
            active_claims=[],
            manageable_shots=[],
            dept_by_id={},
            actor_role="",
            upload_requests=[],
            pending_approval_payload=None,
            active_request_id="",
            active_request_status="",
            error_text="Session expired or revoked - sign in again.",
            status_text="Signed out",
            progress=0.0,
        )
        return
    SYNC_STATE.update(error_text=str(err), status_text=status_label)


def refresh_manifest_snapshot(api_url: str, token: str, user_id: str) -> dict:
    manifest = api.get_manifest(api_url, token, include_deleted=True)
    _apply_manifest_snapshot(manifest, user_id, api_url, token)
    return manifest


def refresh_manifest_worker(api_url: str, token: str, user_id: str) -> None:
    try:
        SYNC_STATE.update(busy=True, error_text="", status_text="Fetching Stairway workspace manifest...")
        manifest = refresh_manifest_snapshot(api_url, token, user_id)
        active_count = sum(1 for e in manifest.get("entries", []) if not e.get("isDeleted"))
        SYNC_STATE.update(status_text=f"Synced catalog: {active_count} files", progress=1.0)
    except Exception as err:
        handle_worker_error(api_url, err, "Manifest refresh failed")
    finally:
        SYNC_STATE.update(busy=False)


def pull_workspace_worker(
    api_url: str,
    token: str,
    workspace_root: str,
    scope: str = "CLAIMED",
    dept_slug: str = "",
    user_id: str = "",
    force_overwrite: bool = False,
    open_filepath: str = "",
    open_is_dirty: bool = False,
) -> None:
    try:
        SYNC_STATE.update(busy=True, error_text="", progress=0.0, status_text="Fetching remote workspace state...")
        manifest = refresh_manifest_snapshot(api_url, token, user_id)
        if manifest.get("isFrozen"):
            raise RuntimeError("Workspace sync is frozen for your account.")
        entries_to_sync = filter_entries(
            manifest.get("entries", []),
            scope,
            SYNC_STATE.snapshot()["active_claims"],
            dept_slug,
        )
        SYNC_STATE.update(status_text="Checking local workspace files...")
        os.makedirs(workspace_root, exist_ok=True)
        cache = _load_hash_cache(workspace_root)
        open_real = os.path.realpath(os.path.abspath(open_filepath)) if open_filepath else ""
        extra_ignores = load_ignore_patterns(workspace_root)

        to_download = []
        conflicts: list[str] = []
        verifying_files: list[str] = []
        deleted_local = 0

        for entry in entries_to_sync:
            rel = entry["path"]
            if is_ignored_path(rel, extra_ignores) or is_blocked_extension(rel):
                continue
            abs_path = safe_local_path(workspace_root, rel)
            idx_rec = cache.get(rel) if isinstance(cache.get(rel), dict) else {}
            synced_sha = str(idx_rec.get("synced_sha256") or "")

            if entry.get("isDeleted"):
                if os.path.exists(abs_path) and rel in cache:
                    local_sha, _ = compute_cached_hash(workspace_root, rel, abs_path, cache)
                    if open_real and abs_path == open_real and open_is_dirty:
                        conflicts.append(f"Open unsaved file deleted remotely: {rel}")
                        continue
                    if synced_sha and local_sha != synced_sha and not force_overwrite:
                        conflicts.append(f"Modified locally but deleted on Cloud: {rel}")
                        continue
                    _trash_file(workspace_root, rel, abs_path)
                    cache.pop(rel, None)
                    deleted_local += 1
                continue

            if entry.get("shaVerified") is False:
                verifying_files.append(f"Waiting for server fingerprint check: {rel}")
                continue

            if os.path.exists(abs_path):
                local_sha, size = compute_cached_hash(workspace_root, rel, abs_path, cache)
                if local_sha == entry["objectSha256"]:
                    st = os.stat(abs_path)
                    cache[rel] = {
                        "size": size,
                        "mtime_ns": st.st_mtime_ns,
                        "sha256": local_sha,
                        "synced_sha256": entry["objectSha256"],
                        "synced_version": int(entry.get("version") or 1),
                    }
                    continue
                if open_real and abs_path == open_real and open_is_dirty:
                    conflicts.append(f"Save or close modified open .blend before pulling: {rel}")
                    continue
                if not force_overwrite and local_sha != synced_sha:
                    conflicts.append(f"Local uncommitted edit conflicts with Cloud v{entry.get('version')}: {rel}")
                    continue
            to_download.append((entry, abs_path))

        claims_snapshot = SYNC_STATE.snapshot()["active_claims"]
        claim_ids = {c.get("id") for c in claims_snapshot if c.get("id")}
        has_claim_files = any(
            e.get("shotId") in claim_ids and not e.get("isDeleted") for e in manifest.get("entries", [])
        )
        missing_claim_notice = ""
        if scope == "CLAIMED" and claims_snapshot and not has_claim_files:
            codes = ", ".join(str(c.get("shotCode") or "?") for c in claims_snapshot[:2])
            missing_claim_notice = codes

        if not to_download:
            _save_hash_cache(workspace_root, cache)
            if conflicts:
                SYNC_STATE.update(
                    last_warnings=conflicts + verifying_files,
                    error_text=conflicts[0],
                    status_text=f"Pull skipped {len(conflicts)} conflict(s)",
                    progress=1.0,
                )
            elif verifying_files:
                SYNC_STATE.update(
                    last_warnings=verifying_files,
                    status_text=f"Waiting on server fingerprint check for {len(verifying_files)} large file(s)",
                    progress=1.0,
                )
            elif deleted_local > 0:
                SYNC_STATE.update(status_text=f"Cleaned {deleted_local} removed file(s)", progress=1.0)
            elif missing_claim_notice:
                SYNC_STATE.update(
                    status_text=f"No starter files on server for {missing_claim_notice} - use Open Shot Scene to start fresh",
                    progress=1.0,
                )
            else:
                SYNC_STATE.update(status_text="Workspace already up to date", progress=1.0)
            return

        urls = api.create_download_urls(api_url, token, [item[0]["path"] for item in to_download])
        url_by_path = {item["path"]: item["url"] for item in urls}
        total_files = len(to_download)

        for idx, (entry, abs_path) in enumerate(to_download, start=1):
            rel = entry["path"]
            signed_url = url_by_path.get(rel)
            if not signed_url:
                raise RuntimeError(f"Missing download URL for {rel}")
            abs_path = safe_local_path(workspace_root, rel)
            if os.path.islink(abs_path):
                raise RuntimeError(f"Refusing to overwrite symlink in workspace: {rel}")
            os.makedirs(os.path.dirname(abs_path), exist_ok=True)
            tmp_path = f"{abs_path}.stairway-part"
            SYNC_STATE.update(
                status_text=f"Downloading ({idx}/{total_files}): {os.path.basename(rel)}",
                progress=(idx - 1) / max(1, total_files),
            )
            api.download_presigned_file(signed_url, tmp_path)
            digest, size = _sha256_file(tmp_path)
            if digest != entry["objectSha256"]:
                os.remove(tmp_path)
                raise RuntimeError(f"Checksum mismatch after downloading {rel}")
            if os.path.exists(abs_path):
                _trash_file(workspace_root, rel, abs_path)
            os.replace(tmp_path, abs_path)
            st = os.stat(abs_path)
            cache[rel] = {
                "size": size,
                "mtime_ns": st.st_mtime_ns,
                "sha256": digest,
                "synced_sha256": digest,
                "synced_version": int(entry.get("version") or 1),
            }

        _save_hash_cache(workspace_root, cache)
        summary = f"Pulled {total_files} file(s) from Cloud"
        if deleted_local > 0:
            summary += f", removed {deleted_local}"
        elif missing_claim_notice:
            summary = f"Pulled {total_files} file(s); no starter files for {missing_claim_notice} yet"
        if verifying_files:
            summary += f"; {len(verifying_files)} large file(s) verifying"
        if conflicts:
            SYNC_STATE.update(
                last_warnings=conflicts + verifying_files,
                error_text=conflicts[0],
                status_text=f"{summary} ({len(conflicts)} conflict skipped)",
                progress=1.0,
            )
        else:
            SYNC_STATE.update(last_warnings=verifying_files, status_text=summary, progress=1.0)
    except Exception as err:
        handle_worker_error(api_url, err, "Pull failed")
    finally:
        SYNC_STATE.update(busy=False)


def _upload_prepared_items(api_url: str, token: str, items: list[dict], local_by_path: dict[str, dict]) -> None:
    upload_items = [item for item in items if not item.get("alreadyExists")]
    if not upload_items:
        return
    total_bytes = sum(local_by_path[item["path"]]["sizeBytes"] for item in upload_items)
    total_bytes = max(1, total_bytes)
    progress_lock = threading.Lock()
    uploaded = 0

    def add_progress(delta: int, label: str) -> None:
        nonlocal uploaded
        with progress_lock:
            uploaded = max(0, uploaded + delta)
            SYNC_STATE.update(status_text=label, progress=min(0.94, uploaded / total_bytes))

    for idx, item in enumerate(upload_items, start=1):
        rel = item["path"]
        local_meta = local_by_path[rel]
        abs_path = local_meta["abs_path"]
        label = f"Uploading ({idx}/{len(upload_items)}): {os.path.basename(rel)}"
        SYNC_STATE.update(status_text=label)
        mode = item.get("mode")
        if mode == "single":
            upload = item["upload"]
            api.put_presigned_file_slice(
                upload["url"],
                upload.get("headers") or {},
                abs_path,
                0,
                local_meta["sizeBytes"],
                progress_cb=lambda d, lbl=label: add_progress(d, lbl),
            )
        elif mode == "multipart":
            upload_id = item["uploadId"]
            key = item["key"]
            part_size = int(item["partSizeBytes"])
            parts_spec = item["parts"]
            completed_parts: list[dict] = []

            def upload_part(part: dict) -> dict:
                part_num = int(part["partNumber"])
                offset = (part_num - 1) * part_size
                size_bytes = int(part.get("sizeBytes") or min(part_size, max(0, local_meta["sizeBytes"] - offset)))
                etag = api.put_presigned_file_slice(
                    part["url"],
                    {},
                    abs_path,
                    offset,
                    size_bytes,
                    progress_cb=lambda d, lbl=label: add_progress(d, lbl),
                )
                if not etag:
                    raise RuntimeError(f"Cloud storage did not return ETag for part {part_num} of {rel}")
                return {"partNumber": part_num, "eTag": etag}

            try:
                with ThreadPoolExecutor(max_workers=MULTIPART_CONCURRENCY) as pool:
                    futures = [pool.submit(upload_part, part) for part in parts_spec]
                    for fut in as_completed(futures):
                        completed_parts.append(fut.result())
                completed_parts.sort(key=lambda p: p["partNumber"])
                api.complete_multipart_upload(
                    api_url,
                    token,
                    {"key": key, "uploadId": upload_id, "sha256": local_meta["sha256"], "parts": completed_parts},
                )
            except Exception:
                try:
                    api.abort_multipart_upload(api_url, token, {"key": key, "uploadId": upload_id})
                except Exception:
                    pass
                raise


def push_scope_sync(
    api_url: str,
    token: str,
    workspace_root: str,
    scope_prefixes: list[str],
    department_slug: str,
    shot_id: str | None,
    message: str,
    warnings: list[str],
    upload_request_id: str | None = None,
    user_id: str = "",
) -> dict:
    SYNC_STATE.update(
        error_text="",
        progress=0.0,
        status_text="Refreshing remote state & scanning local changes...",
        pending_approval_payload=None,
    )
    fresh_manifest = refresh_manifest_snapshot(api_url, token, user_id)

    scan_warnings: list[str] = []
    local_files, cache = scan_local_scope(workspace_root, scope_prefixes, skipped_warnings=scan_warnings)
    if scan_warnings:
        warnings = list(warnings) + scan_warnings
        SYNC_STATE.update(last_warnings=scan_warnings)
    existing_map = {e["path"]: e for e in fresh_manifest.get("entries", []) if not e.get("isDeleted")}
    clean_prefixes = [normalize_workspace_relpath(p).rstrip("/") for p in scope_prefixes if p]

    changed = []
    conflicts = []
    for f in local_files:
        remote = existing_map.get(f["path"])
        if remote is not None and remote["objectSha256"] == f["sha256"]:
            # remote already matches disk; align synced metadata cleanly
            st = os.stat(f["abs_path"])
            cache[f["path"]] = {
                "size": f["sizeBytes"],
                "mtime_ns": st.st_mtime_ns,
                "sha256": f["sha256"],
                "synced_sha256": remote["objectSha256"],
                "synced_version": int(remote.get("version") or 1),
            }
            continue
        if remote is not None and f["baseVersion"] != int(remote.get("version") or 0):
            conflicts.append(f"{f['path']} (Cloud v{remote.get('version')}, local base v{f['baseVersion']})")
        changed.append(f)

    local_path_set = {f["path"] for f in local_files}
    deleted_files = []
    for tracked_path, rec in list(cache.items()):
        if tracked_path in local_path_set:
            continue
        if clean_prefixes and not any(tracked_path == p or tracked_path.startswith(p + "/") for p in clean_prefixes):
            continue
        remote = existing_map.get(tracked_path)
        if remote is not None and int(rec.get("synced_version") or 0) > 0:
            if int(rec.get("synced_version") or 0) != int(remote.get("version") or 0):
                conflicts.append(f"{tracked_path} (deleted locally, updated remotely to v{remote.get('version')})")
            deleted_files.append({"path": tracked_path, "baseVersion": int(remote.get("version") or 1)})

    if conflicts:
        _save_hash_cache(workspace_root, cache)
        raise RuntimeError(f"Sync conflict on {conflicts[0]}. Run Pull Latest first.")

    hard_max = int(SYNC_STATE.snapshot().get("hard_max_file_bytes") or DEFAULT_HARD_LIMIT_BYTES)
    for item in changed:
        if item["sizeBytes"] > hard_max:
            max_mb = max(1, int(hard_max / (1024 * 1024)))
            raise RuntimeError(f"{item['path']} exceeds max file limit ({max_mb} MB).")
        if item["path"].lower().endswith(".blend") and not _is_valid_blend_file(item["abs_path"]):
            raise RuntimeError(f"Invalid Blender (.blend) file header: {item['path']}")

    if not changed and not deleted_files:
        _save_hash_cache(workspace_root, cache)
        if not local_files and clean_prefixes and clean_prefixes[0].startswith("Shots/"):
            return {"status": "empty_shot_dir", "prefix": clean_prefixes[0], "changed": 0, "deleted": 0}
        return {"status": "unchanged", "changed": 0, "deleted": 0}

    prepare_files = [
        {
            "path": f["path"],
            "sha256": f["sha256"],
            "sizeBytes": f["sizeBytes"],
            "contentType": f["contentType"],
            "baseVersion": f["baseVersion"],
        }
        for f in changed
    ]

    if changed:
        local_by_path = {f["path"]: f for f in changed}
        prepare_payload = {
            "departmentSlug": department_slug,
            "shotId": shot_id,
            "uploadRequestId": upload_request_id,
            "files": prepare_files,
        }
        prep = api.prepare_uploads(api_url, token, prepare_payload)
        if prep.get("status") == "approval_required":
            limit_mb = int(prep.get("limitBytes") or DEFAULT_DIRECT_LIMIT_BYTES) / (1024 * 1024)
            new_mb = int(prep.get("totalNewBytes") or 0) / (1024 * 1024)
            SYNC_STATE.update(
                pending_approval_payload={
                    "departmentSlug": prep.get("departmentSlug") or department_slug,
                    "shotId": shot_id,
                    "note": message or "Blender workspace WIP push",
                    "files": prepare_files,
                },
                status_text=f"Approval needed ({new_mb:.1f} MB > {limit_mb:.0f} MB limit)",
                progress=0.0,
            )
            return {"status": "approval_required", "changed": len(changed), "deleted": len(deleted_files)}

        items = prep.get("items", [])
        _upload_prepared_items(api_url, token, items, local_by_path)

    SYNC_STATE.update(status_text="Saving WIP checkpoint...", progress=0.92)
    checkpoint_payload = {
        "departmentSlug": department_slug,
        "shotId": shot_id,
        "message": message or "Blender checkpoint",
        "uploadRequestId": upload_request_id,
        "warnings": warnings[:30],
        "files": prepare_files,
        "deletedFiles": deleted_files,
    }
    cp = api.commit_checkpoint(api_url, token, checkpoint_payload)
    for cf in cp.get("files", []):
        rel = cf.get("path", "")
        if cf.get("action") == "delete":
            cache.pop(rel, None)
        elif rel in cache:
            cache[rel]["synced_sha256"] = cf.get("sha256", "")
            cache[rel]["synced_version"] = int(cf.get("version") or 1)
    _save_hash_cache(workspace_root, cache)

    refresh_manifest_snapshot(api_url, token, user_id)
    SYNC_STATE.update(pending_approval_payload=None)
    return {"status": "pushed", "changed": len(changed), "deleted": len(deleted_files)}


def push_scope_worker(
    api_url: str,
    token: str,
    workspace_root: str,
    scope_prefixes: list[str],
    department_slug: str,
    shot_id: str | None,
    message: str,
    warnings: list[str],
    upload_request_id: str | None = None,
    user_id: str = "",
) -> None:
    try:
        SYNC_STATE.update(busy=True)
        res = push_scope_sync(
            api_url,
            token,
            workspace_root,
            scope_prefixes,
            department_slug,
            shot_id,
            message,
            warnings,
            upload_request_id=upload_request_id,
            user_id=user_id,
        )
        status = res["status"]
        if status == "approval_required":
            return
        if status == "empty_shot_dir":
            SYNC_STATE.update(
                status_text=f"No files in {res['prefix']} - use Open Shot Scene or save .blend there",
                progress=1.0,
            )
        elif status == "unchanged":
            SYNC_STATE.update(status_text="No file changes to save", progress=1.0)
        else:
            SYNC_STATE.update(
                status_text=f"Saved {res['changed']} WIP update(s), {res['deleted']} deletion(s)",
                progress=1.0,
            )
    except Exception as err:
        handle_worker_error(api_url, err, "Save WIP failed")
    finally:
        SYNC_STATE.update(busy=False)


def submit_shot_worker(
    api_url: str,
    token: str,
    workspace_root: str,
    department_slug: str,
    shot_code: str,
    shot_id: str,
    notes: str,
    warnings: list[str],
    video_path: str = "",
    video_content_type: str = "video/mp4",
    upload_request_id: str | None = None,
    user_id: str = "",
    sync_scene_files: bool = True,
    cleanup_video_after_upload: bool = False,
) -> None:
    try:
        SYNC_STATE.update(busy=True, error_text="", progress=0.05, status_text=f"Preparing {shot_code} submission...")
        scope_prefix = f"Shots/{department_slug}/{shot_code}"
        has_video = bool(video_path and os.path.isfile(video_path))
        if sync_scene_files:
            push_res = push_scope_sync(
                api_url,
                token,
                workspace_root,
                [scope_prefix],
                department_slug,
                shot_id,
                notes or "Blender submit checkpoint",
                warnings,
                upload_request_id=upload_request_id,
                user_id=user_id,
            )
            if push_res["status"] == "approval_required":
                # stop submission before attaching a stale cloud checkpoint while over quota
                return
            if push_res["status"] == "empty_shot_dir" and not has_video:
                raise RuntimeError(f"No files in {scope_prefix} and no playblast selected - use Open Shot Scene or pick a video first.")
        elif not has_video:
            raise RuntimeError("Pick or render a playblast video to submit without scene files.")

        video_key = None
        if has_video:
            size_bytes = os.path.getsize(video_path)
            up = api.request_deliverable_upload(
                api_url,
                token,
                shot_id,
                {
                    "kind": "video",
                    "fileName": os.path.basename(video_path),
                    "contentType": video_content_type,
                    "sizeBytes": size_bytes,
                },
            )
            SYNC_STATE.update(status_text="Uploading playblast video...", progress=0.82)
            api.put_presigned_file_slice(up["url"], up.get("headers") or {}, video_path, 0, size_bytes)
            video_key = up["key"]

        SYNC_STATE.update(status_text="Submitting to Grab-box...", progress=0.95)
        sub = api.submit_shot(
            api_url,
            token,
            shot_id,
            {
                "videoKey": video_key,
                "blendKey": None,
                "useSyncedCheckpoint": sync_scene_files,
                "notes": notes or "Submitted from Blender add-on",
            },
        )
        refresh_manifest_snapshot(api_url, token, user_id)
        SYNC_STATE.update(status_text=f"Submitted {shot_code} v{sub.get('version', '?')}", progress=1.0)
    except Exception as err:
        handle_worker_error(api_url, err, "Submission failed")
    finally:
        if cleanup_video_after_upload and video_path and os.path.isfile(video_path):
            try:
                os.remove(video_path)
            except OSError:
                pass
        SYNC_STATE.update(busy=False)
