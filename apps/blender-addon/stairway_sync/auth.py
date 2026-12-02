import http.server
import json
import secrets
import threading
import urllib.parse
import webbrowser

PRESET_URLS = {
    "PROD": ("https://app.projectstairway.net", "https://api.projectstairway.net"),
    "DEV": ("https://dev-app.projectstairway.net", "https://dev-api.projectstairway.net"),
}

_ACTIVE_LOCK = threading.Lock()
_ACTIVE_SERVER = None


def resolve_urls(preset: str, custom_web_url: str, custom_api_url: str) -> tuple[str, str]:
    if preset in PRESET_URLS:
        return PRESET_URLS[preset]
    web = (custom_web_url or PRESET_URLS["PROD"][0]).strip().rstrip("/")
    api = (custom_api_url or web).strip().rstrip("/")
    return web, api


class _CallbackResult:
    def __init__(self, expected_state: str):
        self.expected_state = expected_state
        self.done = threading.Event()
        self.token = ""
        self.username = ""
        self.role = ""
        self.error = ""


def _html_page(title: str, body: str) -> bytes:
    doc = (
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<title>{title}</title>"
        "<style>body{font-family:system-ui,sans-serif;background:#111318;color:#f3f4f6;"
        "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}"
        ".card{max-width:440px;padding:28px;border:1px solid #272b36;border-radius:12px;background:#181b22}"
        "h1{font-size:18px;margin:0 0 8px}p{color:#a1a7b3;font-size:14px;line-height:1.5;margin:0}</style>"
        f"</head><body><div class='card'><h1>{title}</h1><p>{body}</p></div></body></html>"
    )
    return doc.encode("utf-8")


def start_discord_loopback_login(web_base_url: str, on_complete):
    global _ACTIVE_SERVER

    state = secrets.token_hex(16)
    result = _CallbackResult(state)

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", web_base_url)
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            query = urllib.parse.parse_qs(parsed.query)
            req_state = (query.get("state") or [""])[0]
            token = (query.get("token") or [""])[0]
            username = (query.get("username") or [""])[0]
            role = (query.get("role") or [""])[0]
            if req_state != result.expected_state or not token:
                payload = _html_page("Authorization failed", "Invalid state or missing token. Return to Blender and try again.")
                self.send_response(400)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                result.error = "Invalid state or missing token."
                result.done.set()
                return

            result.token = token
            result.username = username
            result.role = role
            payload = _html_page("Connected to Project Stairway", "You can close this tab and switch back to Blender.")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            result.done.set()

        def do_POST(self):
            # accept POST JSON callback as fallback so tokens stay out of browser history when supported
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            try:
                length = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(min(length, 16384)).decode("utf-8")
                body = json.loads(raw)
            except Exception:
                self.send_response(400)
                self.end_headers()
                return

            if body.get("state") != result.expected_state or not body.get("token"):
                self.send_response(400)
                self.send_header("Access-Control-Allow-Origin", web_base_url)
                self.end_headers()
                return

            result.token = str(body["token"])
            result.username = str(body.get("username") or "")
            result.role = str(body.get("role") or "")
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

    auth_url = f"{web_base_url.rstrip('/')}/profile/blender-authorize?port={port}&state={urllib.parse.quote(state)}"
    webbrowser.open(auth_url)
