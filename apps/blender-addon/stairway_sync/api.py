import http.client
import json
import ssl
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_TIMEOUT_SECONDS = 30
UPLOAD_TIMEOUT_SECONDS = 180


class ApiError(RuntimeError):
    def __init__(self, status: int, message: str, code: str | None = None):
        super().__init__(message)
        self.status = status
        self.code = code


def normalize_base_url(url: str) -> str:
    value = (url or "").strip().rstrip("/")
    if not value:
        raise ValueError("Server URL is required.")
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme not in ("https", "http"):
        raise ValueError("Server URL must use http:// or https://.")
    if parsed.scheme == "http" and parsed.hostname not in ("127.0.0.1", "localhost"):
        raise ValueError("Only localhost URLs may use plain http://.")
    return value


def _ssl_context():
    return ssl.create_default_context()


def request_json(
    base_url: str,
    method: str,
    path: str,
    token: str | None = None,
    payload: dict | None = None,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
) -> dict:
    root = normalize_base_url(base_url)
    url = f"{root}{path}"
    headers = {"Accept": "application/json", "User-Agent": "ProjectStairwayBlenderAddon/0.1.0"}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        msg = f"HTTP {err.code}"
        code = None
        try:
            body = json.loads(raw)
            msg = body.get("detail") or body.get("message") or body.get("title") or msg
            code = body.get("code")
        except Exception:
            if raw.strip():
                msg = raw[:200]
        raise ApiError(err.code, msg, code) from err
    except urllib.error.URLError as err:
        raise ApiError(0, f"Network error: {err.reason}") from err


def put_presigned_bytes(url: str, headers: dict, body: bytes | bytearray | memoryview, content_length: int) -> str | None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" and parsed.hostname not in ("127.0.0.1", "localhost"):
        raise ApiError(0, "Refusing non-HTTPS storage upload URL.")

    conn_cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    conn = conn_cls(parsed.hostname, port, timeout=UPLOAD_TIMEOUT_SECONDS)
    try:
        req_path = parsed.path or "/"
        if parsed.query:
            req_path = f"{req_path}?{parsed.query}"
        send_headers = {str(k): str(v) for k, v in (headers or {}).items()}
        send_headers.setdefault("Content-Length", str(content_length))
        conn.request("PUT", req_path, body=body, headers=send_headers)
        resp = conn.getresponse()
        resp_body = resp.read()
        if resp.status < 200 or resp.status >= 300:
            raise ApiError(resp.status, f"Storage upload failed ({resp.status}): {resp_body[:200].decode('utf-8', errors='replace')}")
        etag = resp.getheader("ETag") or resp.getheader("etag")
        return etag.strip('"') if etag else None
    finally:
        conn.close()


def download_presigned_file(url: str, dest_tmp_path: str, progress_cb=None) -> int:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" and parsed.hostname not in ("127.0.0.1", "localhost"):
        raise ApiError(0, "Refusing non-HTTPS storage download URL.")

    req = urllib.request.Request(url, headers={"User-Agent": "ProjectStairwayBlenderAddon/0.1.0"}, method="GET")
    total_written = 0
    with urllib.request.urlopen(req, timeout=UPLOAD_TIMEOUT_SECONDS, context=_ssl_context()) as resp:
        total_header = resp.headers.get("Content-Length")
        total_expected = int(total_header) if total_header and total_header.isdigit() else 0
        with open(dest_tmp_path, "wb") as handle:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                total_written += len(chunk)
                if progress_cb:
                    progress_cb(total_written, total_expected)
    return total_written


def get_session_me(api_base_url: str, token: str) -> dict:
    return request_json(api_base_url, "GET", "/api/v1/auth/me", token=token).get("data", {})


def get_manifest(api_base_url: str, token: str, department_slug: str | None = None, shot_id: str | None = None) -> dict:
    params = {}
    if department_slug:
        params["departmentSlug"] = department_slug
    if shot_id:
        params["shotId"] = shot_id
    query = f"?{urllib.parse.urlencode(params)}" if params else ""
    return request_json(api_base_url, "GET", f"/api/v1/workspace/manifest{query}", token=token).get("data", {})


def get_my_active_shots(api_base_url: str, token: str) -> list:
    data = request_json(api_base_url, "GET", "/api/v1/shots?perPage=50", token=token).get("data", [])
    return data if isinstance(data, list) else []


def create_download_urls(api_base_url: str, token: str, paths: list[str]) -> list[dict]:
    resp = request_json(api_base_url, "POST", "/api/v1/workspace/download-urls", token=token, payload={"paths": paths})
    return resp.get("data", {}).get("items", [])


def prepare_uploads(api_base_url: str, token: str, payload: dict) -> dict:
    return request_json(api_base_url, "POST", "/api/v1/workspace/uploads/prepare", token=token, payload=payload).get("data", {})


def complete_multipart_upload(api_base_url: str, token: str, payload: dict) -> dict:
    return request_json(api_base_url, "POST", "/api/v1/workspace/uploads/multipart/complete", token=token, payload=payload).get("data", {})


def abort_multipart_upload(api_base_url: str, token: str, payload: dict) -> None:
    request_json(api_base_url, "POST", "/api/v1/workspace/uploads/multipart/abort", token=token, payload=payload)


def create_upload_request(api_base_url: str, token: str, payload: dict) -> dict:
    return request_json(api_base_url, "POST", "/api/v1/workspace/upload-requests", token=token, payload=payload).get("data", {})


def get_upload_request(api_base_url: str, token: str, request_id: str) -> dict:
    return request_json(api_base_url, "GET", f"/api/v1/workspace/upload-requests/{urllib.parse.quote(request_id)}", token=token).get("data", {})


def commit_checkpoint(api_base_url: str, token: str, payload: dict) -> dict:
    return request_json(api_base_url, "POST", "/api/v1/workspace/checkpoints", token=token, payload=payload).get("data", {})


def logout_token(api_base_url: str, token: str) -> None:
    try:
        request_json(api_base_url, "POST", "/api/v1/auth/logout", token=token)
    except Exception:
        # best-effort remote revoke on sign out
        pass
