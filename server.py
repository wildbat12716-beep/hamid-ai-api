#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Hamid AI API - public, per-user-key edition. Standard library only."""
import argparse, ipaddress, json, os, socket, sys, time, urllib.error, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = Path(__file__).resolve().parent
PORT_DEFAULT = 8000
MAX_BODY = 8 * 1024 * 1024
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/script.js": ("script.js", "application/javascript; charset=utf-8"),
}
CHAT_KEYS = {"model", "messages", "stream", "temperature", "max_tokens", "top_p"}
ROLES = {"system", "user", "assistant"}

class ConfigError(ValueError):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

def normalize_api_url(value, local_request=False):
    if not isinstance(value, str) or not value.strip():
        raise ConfigError("آدرس API را وارد کنید.")
    value = value.strip().rstrip("/")
    for suffix in ("/chat/completions", "/models"):
        if value.endswith(suffix):
            value = value[:-len(suffix)].rstrip("/")
    p = urllib.parse.urlsplit(value)
    if p.scheme not in ("https", "http") or not p.hostname:
        raise ConfigError("آدرس API معتبر نیست؛ نمونه: https://api.example.com/v1")
    if p.username or p.password or p.query or p.fragment:
        raise ConfigError("آدرس API نباید نام کاربری، رمز، query یا fragment داشته باشد.")
    host = p.hostname.lower()
    local_names = {"localhost", "127.0.0.1", "::1"}
    if p.scheme != "https":
        if not (local_request and host in local_names):
            raise ConfigError("برای استفاده آنلاین، آدرس API باید با https:// شروع شود.")
    if host not in local_names:
        try:
            infos = socket.getaddrinfo(host, p.port or (443 if p.scheme == "https" else 80), type=socket.SOCK_STREAM)
            ips = {ipaddress.ip_address(x[4][0].split("%")[0]) for x in infos}
            if not ips or any(not ip.is_global for ip in ips):
                raise ConfigError("این میزبان عمومی اینترنت نیست و برای امنیت پذیرفته نمی‌شود.")
        except socket.gaierror:
            raise ConfigError("نام میزبان API پیدا نشد؛ آدرس را بررسی کنید.")
        except ValueError:
            raise ConfigError("آدرس IP معتبر نیست.")
    return value

def credentials(body, local_request):
    if not isinstance(body, dict):
        raise ConfigError("بدنه درخواست باید JSON باشد.")
    url = normalize_api_url(body.get("api_base_url", ""), local_request)
    key = body.get("api_key", "")
    if not isinstance(key, str) or not key.strip() or len(key) > 4096:
        raise ConfigError("کلید API را در تنظیمات وارد کنید.")
    timeout = body.get("timeout_seconds", 120)
    try:
        timeout = max(5, min(600, int(timeout)))
    except (TypeError, ValueError):
        timeout = 120
    return url, key.strip(), timeout

def json_error(exc):
    try:
        raw = exc.read(1024 * 1024).decode("utf-8", "replace")
        data = json.loads(raw)
        msg = data.get("error", {}).get("message") if isinstance(data.get("error"), dict) else None
        if not msg:
            msg = data.get("message") if isinstance(data, dict) else None
        return {"error": {"message": str(msg or f"API پاسخ HTTP {exc.code} داد.",)[:500], "status": exc.code}}
    except Exception:
        return {"error": {"message": f"API پاسخ HTTP {exc.code} داد.", "status": exc.code}}

def validate_chat(body):
    if not isinstance(body, dict):
        return None, "درخواست چت نامعتبر است."
    clean = {k: body[k] for k in CHAT_KEYS if k in body}
    model = clean.get("model")
    msgs = clean.get("messages")
    if not isinstance(model, str) or not model.strip() or len(model) > 200:
        return None, "نام مدل نامعتبر است."
    if not isinstance(msgs, list) or not msgs or len(msgs) > 250:
        return None, "فهرست پیام‌ها نامعتبر است."
    result = []
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") not in ROLES or not isinstance(m.get("content"), str):
            return None, "قالب پیام‌ها نامعتبر است."
        result.append({"role": m["role"], "content": m["content"][:100000]})
    clean["messages"] = result
    if "temperature" in clean:
        try:
            t = float(clean["temperature"])
            if not 0 <= t <= 2: raise ValueError()
            clean["temperature"] = t
        except Exception:
            return None, "temperature باید بین ۰ تا ۲ باشد."
    if "max_tokens" in clean and (not isinstance(clean["max_tokens"], int) or clean["max_tokens"] <= 0):
        return None, "max_tokens نامعتبر است."
    if "top_p" in clean:
        try:
            p = float(clean["top_p"])
            if not 0 <= p <= 1: raise ValueError()
            clean["top_p"] = p
        except Exception:
            return None, "top_p باید بین ۰ تا ۱ باشد."
    clean["stream"] = bool(clean.get("stream"))
    return clean, None

class Handler(BaseHTTPRequestHandler):
    server_version = "HamidAI/2.0"
    protocol_version = "HTTP/1.0"

    def log_message(self, fmt, *args):
        # Do not log request bodies, API keys, or query strings.
        path = self.path.split("?", 1)[0]
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % (self.command, path, *args[1:])) if False else "")

    def security(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

    def send_json(self, status, data):
        raw = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.security()
        self.end_headers()
        try: self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError): pass

    def error(self, status, message, hint=""):
        self.send_json(status, {"error": {"message": message, "status": status, "hint": hint}})

    def guard(self):
        host = (self.headers.get("Host") or "").lower()
        if not host or any(c in host for c in "\r\n/\\"):
            self.error(403, "میزبان درخواست معتبر نیست.")
            return False
        origin = self.headers.get("Origin")
        if origin:
            p = urllib.parse.urlsplit(origin)
            if p.netloc.lower() != host or p.scheme not in ("https", "http"):
                self.error(403, "درخواست بین‌سایتی مجاز نیست.")
                return False
        return True

    def read_body(self):
        try: n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.error(400, "حجم درخواست نامعتبر است."); return None
        if n < 0 or n > MAX_BODY:
            self.error(413, "حجم درخواست بیش از حد مجاز است."); return None
        try: return json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception:
            self.error(400, "JSON درخواست معتبر نیست."); return None

    def local_request(self):
        host = (self.headers.get("Host") or "").split(":", 1)[0].strip("[]").lower()
        return host in ("localhost", "127.0.0.1", "::1")

    def do_GET(self):
        if not self.guard(): return
        path = urllib.parse.urlsplit(self.path).path
        if path in STATIC:
            name, ctype = STATIC[path]
            try: raw = (BASE / name).read_bytes()
            except OSError:
                self.error(404, f"فایل {name} پیدا نشد."); return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.security()
            if name == "index.html":
                self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
            self.end_headers()
            try: self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError): pass
            return
        self.error(404, "پیدا نشد.")

    def do_POST(self):
        if not self.guard(): return
        path = urllib.parse.urlsplit(self.path).path
        body = self.read_body()
        if body is None: return
        try:
            url, key, timeout = credentials(body, self.local_request())
        except ConfigError as e:
            self.error(400, str(e)); return
        if path == "/api/chat":
            clean, err = validate_chat(body)
            if err:
                self.error(400, err); return
            self.proxy(url, key, timeout, "/chat/completions", clean, bool(clean.get("stream")))
        elif path == "/api/models":
            self.proxy(url, key, timeout, "/models", None, False)
        elif path == "/api/health":
            self.health(url, key, timeout)
        else:
            self.error(404, "پیدا نشد.")

    def upstream(self, url, key, timeout, path, data=None, accept="application/json"):
        headers = {"Authorization": "Bearer " + key, "Accept": accept, "User-Agent": "HamidAI/2.0"}
        raw = json.dumps(data, ensure_ascii=False).encode() if data is not None else None
        if raw is not None: headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url + path, data=raw, headers=headers, method="POST" if raw is not None else "GET")
        return OPENER.open(req, timeout=timeout)

    def health(self, url, key, timeout):
        start = time.perf_counter()
        result = {"state": "offline", "ok": False, "status": None, "latency_ms": None, "message": "", "base_url": url}
        try:
            with self.upstream(url, key, min(timeout, 12), "/models") as resp:
                resp.read(2048)
                result.update(state="online", ok=True, status=resp.status, message="اتصال برقرار است.")
        except urllib.error.HTTPError as e:
            result["status"] = e.code
            result["message"] = json_error(e)["error"]["message"]
            result["state"] = "auth" if e.code in (401, 403) else "error"
        except Exception as e:
            result["message"] = str(e)[:300] or "اتصال برقرار نشد."
        result["latency_ms"] = round((time.perf_counter() - start) * 1000)
        self.send_json(200, result)

    def proxy(self, url, key, timeout, path, payload, stream):
        try:
            resp = self.upstream(url, key, timeout, path, payload, "text/event-stream" if stream else "application/json")
        except urllib.error.HTTPError as e:
            self.send_json(e.code, json_error(e)); return
        except Exception as e:
            self.error(502, "ارتباط با API برقرار نشد.", str(e)[:300]); return
        with resp:
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
            self.send_header("Cache-Control", "no-cache, no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            try:
                reader = getattr(resp, "read1", resp.read)
                while True:
                    chunk = reader(8192)
                    if not chunk: break
                    self.wfile.write(chunk); self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass

    def do_OPTIONS(self):
        self.error(405, "CORS فعال نیست؛ درخواست باید از همین سایت ارسال شود.")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", PORT_DEFAULT)))
    args = parser.parse_args()
    server = ThreadingHTTPServer(("0.0.0.0", args.port), Handler)
    print(f"Hamid AI listening on 0.0.0.0:{args.port}", flush=True)
    server.serve_forever()

if __name__ == "__main__":
    main()
