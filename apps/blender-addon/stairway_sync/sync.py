import hashlib
import json
import mimetypes
import os
import threading

from . import api
from .ignore import is_ignored_path, normalize_workspace_relpath, safe_local_path

HASH_BUFFER_BYTES = 2 * 1024 * 1024
DEFAULT_DIRECT_LIMIT_BYTES = 25 * 1024 * 1024


class SyncStatusState:
    def __init__(self):
        self.lock = threading.Lock()
        self.busy = False
        self.progress = 0.0
        self.status_text = "Idle"
        self.error_text = ""
        self.last_warnings: list[str] = []
        self.entries: list[dict] = []
        self.checkpoints: list[dict] = []
        self.active_claims: list[dict] = []
        self.upload_requests: list[dict] = []
        self.direct_limit_bytes = DEFAULT_DIRECT_LIMIT_BYTES
        self.can_bypass_approval = False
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
                "entries": list(self.entries),
                "checkpoints": list(self.checkpoints),
                "active_claims": list(self.active_claims),
                "upload_requests": list(self.upload_requests),
                "direct_limit_bytes": self.direct_limit_bytes,
                "can_bypass_approval": self.can_bypass_approval,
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
    cache[rel_path] = {"size": size, "mtime_ns": st.st_mtime_ns, "sha256": digest}
    return digest, size


def scan_local_scope(workspace_root: str, scope_prefixes: list[str]) -> list[dict]:
    cache = _load_hash_cache(workspace_root)
    results = []
    if not os.path.isdir(workspace_root):
        return results

    clean_prefixes = [normalize_workspace_relpath(p).rstrip("/") for p in scope_prefixes if p]
    for dirpath, dirnames, filenames in os.walk(workspace_root):
        dirnames[:] = [d for d in dirnames if not is_ignored_path(d)]
        for name in filenames:
            abs_path = os.path.join(dirpath, name)
            rel_path = os.path.relpath(abs_path, workspace_root).replace(os.sep, "/")
            if is_ignored_path(rel_path):
                continue
            if clean_prefixes and not any(rel_path == p or rel_path.startswith(p + "/") for p in clean_prefixes):
                continue
            digest, size = compute_cached_hash(workspace_root, rel_path, abs_path, cache)
            content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
            results.append({
                "path": rel_path,
                "abs_path": abs_path,
                "sha256": digest,
                "sizeBytes": size,
                "contentType": content_type,
            })

    _save_hash_cache(workspace_root, cache)
    return results


def refresh_manifest_worker(api_url: str, token: str, user_id: str) -> None:
    try:
        SYNC_STATE.update(busy=True, error_text="", status_text="Fetching Stairway workspace manifest...")
        manifest = api.get_manifest(api_url, token)
        entries = manifest.get("entries", [])
        checkpoints = manifest.get("checkpoints", [])
        active_claims = manifest.get("activeClaims", [])
        if not active_claims and user_id:
            shots = api.get_my_active_shots(api_url, token)
            active_claims = [
                s for s in shots if s.get("status") in ("claimed", "submitted") and (s.get("claimer") or {}).get("id") == user_id
            ]
        requests = manifest.get("uploadRequests", [])
        latest_req = requests[0] if requests else None
        SYNC_STATE.update(
            entries=entries,
            checkpoints=checkpoints,
            active_claims=active_claims,
            upload_requests=requests,
            direct_limit_bytes=int(manifest.get("directUploadLimitBytes") or DEFAULT_DIRECT_LIMIT_BYTES),
            can_bypass_approval=bool(manifest.get("canBypassApproval")),
            active_request_id=(latest_req or {}).get("id", ""),
            active_request_status=(latest_req or {}).get("status", ""),
            status_text=f"Synced catalog: {len(entries)} files",
            progress=1.0,
        )
    except Exception as err:
        SYNC_STATE.update(error_text=str(err), status_text="Manifest refresh failed")
    finally:
        SYNC_STATE.update(busy=False)


def pull_workspace_worker(api_url: str, token: str, workspace_root: str, entries_to_sync: list[dict]) -> None:
    try:
        SYNC_STATE.update(busy=True, error_text="", progress=0.0, status_text="Checking local workspace files...")
        os.makedirs(workspace_root, exist_ok=True)
        cache = _load_hash_cache(workspace_root)
        to_download = []
        for entry in entries_to_sync:
            if entry.get("isDeleted"):
                continue
            rel = entry["path"]
            abs_path = safe_local_path(workspace_root, rel)
            if os.path.exists(abs_path):
                local_sha, _ = compute_cached_hash(workspace_root, rel, abs_path, cache)
                if local_sha == entry["objectSha256"]:
                    continue
            to_download.append((entry, abs_path))

        if not to_download:
            _save_hash_cache(workspace_root, cache)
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
            os.replace(tmp_path, abs_path)
            st = os.stat(abs_path)
            cache[rel] = {"size": size, "mtime_ns": st.st_mtime_ns, "sha256": digest}

        _save_hash_cache(workspace_root, cache)
        SYNC_STATE.update(status_text=f"Pulled {total_files} file(s) from R2", progress=1.0)
    except Exception as err:
        SYNC_STATE.update(error_text=str(err), status_text="Pull failed")
    finally:
        SYNC_STATE.update(busy=False)


def _upload_prepared_items(api_url: str, token: str, items: list[dict], local_by_path: dict[str, dict]) -> None:
    total = len(items)
    for idx, item in enumerate(items, start=1):
        if item.get("alreadyExists"):
            continue
        rel = item["path"]
        local_meta = local_by_path[rel]
        abs_path = local_meta["abs_path"]
        SYNC_STATE.update(
            status_text=f"Uploading ({idx}/{total}): {os.path.basename(rel)}",
            progress=(idx - 1) / max(1, total),
        )
        mode = item.get("mode")
        if mode == "single":
            upload = item["upload"]
            with open(abs_path, "rb") as handle:
                raw = handle.read()
            api.put_presigned_bytes(upload["url"], upload.get("headers") or {}, raw, len(raw))
        elif mode == "multipart":
            upload_id = item["uploadId"]
            key = item["key"]
            part_size = int(item["partSizeBytes"])
            parts_spec = item["parts"]
            completed_parts = []
            try:
                with open(abs_path, "rb") as handle:
                    for part in parts_spec:
                        part_num = int(part["partNumber"])
                        chunk = handle.read(part_size)
                        etag = api.put_presigned_bytes(part["url"], {}, chunk, len(chunk))
                        if not etag:
                            raise RuntimeError(f"R2 did not return ETag for part {part_num} of {rel}")
                        completed_parts.append({"partNumber": part_num, "eTag": etag})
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
) -> None:
    try:
        SYNC_STATE.update(
            busy=True,
            error_text="",
            progress=0.0,
            status_text="Scanning local workspace changes...",
            pending_approval_payload=None,
        )
        local_files = scan_local_scope(workspace_root, scope_prefixes)
        if not local_files:
            SYNC_STATE.update(error_text="No syncable files found inside the selected folder.", status_text="Nothing to push")
            return

        existing_map = {e["path"]: e for e in SYNC_STATE.snapshot()["entries"] if not e.get("isDeleted")}
        changed = [
            f
            for f in local_files
            if f["path"] not in existing_map or existing_map[f["path"]]["objectSha256"] != f["sha256"]
        ]
        if not changed:
            SYNC_STATE.update(status_text="No file changes to push", progress=1.0)
            return

        local_by_path = {f["path"]: f for f in changed}
        prepare_payload = {
            "departmentSlug": department_slug,
            "shotId": shot_id,
            "uploadRequestId": upload_request_id,
            "files": [
                {
                    "path": f["path"],
                    "sha256": f["sha256"],
                    "sizeBytes": f["sizeBytes"],
                    "contentType": f["contentType"],
                }
                for f in changed
            ],
        }
        prep = api.prepare_uploads(api_url, token, prepare_payload)
        if prep.get("status") == "approval_required":
            limit_mb = int(prep.get("limitBytes") or DEFAULT_DIRECT_LIMIT_BYTES) / (1024 * 1024)
            new_mb = int(prep.get("totalNewBytes") or 0) / (1024 * 1024)
            SYNC_STATE.update(
                pending_approval_payload={
                    "departmentSlug": department_slug,
                    "shotId": shot_id,
                    "note": message or "Blender workspace push",
                    "files": prepare_payload["files"],
                },
                status_text=f"Approval needed ({new_mb:.1f} MB > {limit_mb:.0f} MB limit)",
                progress=0.0,
            )
            return

        items = prep.get("items", [])
        _upload_prepared_items(api_url, token, items, local_by_path)

        SYNC_STATE.update(status_text="Saving checkpoint...", progress=0.95)
        checkpoint_payload = {
            "departmentSlug": department_slug,
            "shotId": shot_id,
            "message": message or "Blender checkpoint",
            "uploadRequestId": upload_request_id,
            "warnings": warnings[:30],
            "files": prepare_payload["files"],
            "deletedPaths": [],
        }
        api.commit_checkpoint(api_url, token, checkpoint_payload)

        manifest = api.get_manifest(api_url, token)
        SYNC_STATE.update(
            entries=manifest.get("entries", []),
            checkpoints=manifest.get("checkpoints", []),
            upload_requests=manifest.get("uploadRequests", []),
            pending_approval_payload=None,
            active_request_id="",
            active_request_status="",
            status_text=f"Pushed {len(changed)} file(s) to R2",
            progress=1.0,
        )
    except Exception as err:
        SYNC_STATE.update(error_text=str(err), status_text="Push failed")
    finally:
        SYNC_STATE.update(busy=False)
