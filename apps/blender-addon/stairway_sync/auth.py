import base64
import hashlib
import http.server
import json
import os
import secrets
import threading
import urllib.parse
import webbrowser

from . import api, connected_page

PRESET_URLS = {
    "PROD": ("https://app.projectstairway.net", "https://api.projectstairway.net"),
    "DEV": ("https://dev-app.projectstairway.net", "https://dev-api.projectstairway.net"),
}

_ACTIVE_LOCK = threading.Lock()
_ACTIVE_SERVER = None
_STORE_CACHE = None


def resolve_urls(preset: str, custom_web_url: str, custom_api_url: str) -> tuple[str, str]:
    if preset in PRESET_URLS:
        return PRESET_URLS[preset]
    web = (custom_web_url or PRESET_URLS["PROD"][0]).strip().rstrip("/")
    api_url = (custom_api_url or web).strip().rstrip("/")
    return web, api_url


def _auth_store_path() -> str:
    cfg_dir = ""
    try:
        import bpy

        cfg_dir = bpy.utils.user_resource("CONFIG") or ""
    except ImportError:
        pass
    cfg_dir = cfg_dir or os.path.join(os.path.expanduser("~"), ".config", "stairway_sync")
    os.makedirs(cfg_dir, exist_ok=True)
    return os.path.join(cfg_dir, "stairway_sync_auth.json")


def _read_store() -> dict:
    global _STORE_CACHE
    if _STORE_CACHE is not None:
        return _STORE_CACHE
    path = _auth_store_path()
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
            _STORE_CACHE = data if isinstance(data, dict) else {}
    except Exception:
        _STORE_CACHE = {}
    return _STORE_CACHE


def _write_store(data: dict) -> None:
    global _STORE_CACHE
    _STORE_CACHE = dict(data)
    path = _auth_store_path()
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)


def load_settings() -> dict:
    store = _read_store()
    entry = store.get("_settings")
    return entry if isinstance(entry, dict) else {}


def save_settings(preset: str, custom_web_url: str, custom_api_url: str, workspace_dir: str) -> None:
    store = _read_store()
    store["_settings"] = {
        "server_preset": preset,
        "custom_web_url": custom_web_url,
        "custom_api_url": custom_api_url,
        "workspace_dir": workspace_dir,
    }
    _write_store(store)


def load_saved_session(api_base_url: str) -> dict:
    store = _read_store()
    entry = store.get(api_base_url.rstrip("/"))
    return entry if isinstance(entry, dict) else {}


def save_saved_session(api_base_url: str, token: str, user_id: str, username: str, role: str) -> None:
    store = _read_store()
    store[api_base_url.rstrip("/")] = {
        "token": token,
        "user_id": user_id,
        "username": username,
        "role": role,
    }
    _write_store(store)


def clear_saved_session(api_base_url: str) -> None:
    store = _read_store()
    key = api_base_url.rstrip("/")
    if key in store:
        del store[key]
        _write_store(store)


class _CallbackResult:
    def __init__(self, expected_state: str):
        self.expected_state = expected_state
        self.done = threading.Event()
        self.token = ""
        self.username = ""
        self.role = ""
        self.error = ""


def _html_page(title: str, body: str, show_steve: bool = False) -> bytes:
    return connected_page.render_status_html(title, body, show_steve=show_steve)


def start_discord_loopback_login(web_base_url: str, api_base_url: str, on_complete):
    global _ACTIVE_SERVER

    state = secrets.token_hex(16)
    code_verifier = secrets.token_urlsafe(48)
    code_challenge = base64.urlsafe_b64encode(hashlib.sha256(code_verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    result = _CallbackResult(state)

    def _finish_with_code(code: str, username: str = "", role: str = "") -> None:
        exchanged = api.exchange_addon_code(api_base_url, code, code_verifier)
        result.token = str(exchanged.get("token") or "")
        result.username = str(exchanged.get("username") or username)
        result.role = str(exchanged.get("role") or role)
        if not result.token:
            raise RuntimeError("Token exchange returned no token.")

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _send_html(self, status: int, title: str, body: str, show_steve: bool = False) -> None:
            payload = _html_page(title, body, show_steve=show_steve)
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", web_base_url)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            self._send_html(405, "Authorization update required", "Submit authorization from the Project Stairway browser page (POST required).")

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            is_form = ctype == "application/x-www-form-urlencoded"
            try:
                length = int(self.headers.get("Content-Length") or "0")
                if length <= 0 or length > 16384:
                    raise ValueError("Invalid request body length.")
                raw = self.rfile.read(length).decode("utf-8")
                if is_form:
                    form = urllib.parse.parse_qs(raw, keep_blank_values=False)
                    req_state = (form.get("state") or [""])[0]
                    code = (form.get("code") or [""])[0]
                    username = (form.get("username") or [""])[0]
                    role = (form.get("role") or [""])[0]
                else:
                    body = json.loads(raw)
                    req_state = str(body.get("state") or "")
                    code = str(body.get("code") or "")
                    username = str(body.get("username") or "")
                    role = str(body.get("role") or "")
            except Exception:
                if is_form:
                    self._send_html(400, "Authorization failed", "Malformed authorization payload. Return to Blender and try again.")
                else:
                    self.send_response(400)
                    self.send_header("Access-Control-Allow-Origin", web_base_url)
                    self.end_headers()
                return

            if not req_state or not secrets.compare_digest(req_state, result.expected_state) or not code:
                # keep waiting for the real browser post rather than letting a stray probe abort login
                if is_form:
                    self._send_html(400, "Authorization failed", "Invalid state or missing authorization code. Return to Blender and try again.")
                else:
                    self.send_response(400)
                    self.send_header("Access-Control-Allow-Origin", web_base_url)
                    self.end_headers()
                return

            try:
                _finish_with_code(code, username, role)
            except Exception as err:
                result.error = str(err)
                if is_form:
                    self._send_html(400, "Connection failed", str(err))
                else:
                    self.send_response(400)
                    self.send_header("Access-Control-Allow-Origin", web_base_url)
                    self.end_headers()
                result.done.set()
                return

            if is_form:
                self._send_html(200, "Connected to Project Stairway", "You can close this tab and switch back to Blender.", show_steve=True)
            else:
                self.send_response(200)
                self.send_header("Access-Control-Allow-Origin", web_base_url)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"ok":true}')
            result.done.set()

    with _ACTIVE_LOCK:
        if _ACTIVE_SERVER is not None:
            try:
                _ACTIVE_SERVER.shutdown()
                _ACTIVE_SERVER.server_close()
            except Exception:
                pass
            _ACTIVE_SERVER = None

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        server.timeout = 1.0
        port = server.server_address[1]
        _ACTIVE_SERVER = server

    def serve_loop():
        try:
            while not result.done.is_set():
                server.handle_request()
        finally:
            try:
                server.server_close()
            except Exception:
                pass
            with _ACTIVE_LOCK:
                global _ACTIVE_SERVER
                if _ACTIVE_SERVER is server:
                    _ACTIVE_SERVER = None
            on_complete(result)

    def timeout_guard():
        if not result.done.wait(300):
            result.error = "Discord authorization timed out after 5 minutes."
            result.done.set()

    threading.Thread(target=serve_loop, daemon=True).start()
    threading.Thread(target=timeout_guard, daemon=True).start()

    auth_url = (
        f"{web_base_url.rstrip('/')}/profile/blender-authorize"
        f"?port={port}&state={urllib.parse.quote(state)}&code_challenge={urllib.parse.quote(code_challenge)}"
    )
    webbrowser.open(auth_url)
