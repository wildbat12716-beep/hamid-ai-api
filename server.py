#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
FreeLLM AI Studio - سرور محلی و پروکسی به FreeLLMAPI

فقط با کتابخانه استاندارد پایتون کار می‌کند (بدون نصب پکیج).
 - فایل‌های ثابت رابط (index.html / style.css / script.js) را سرو می‌کند
 - درخواست‌های چت را به FreeLLMAPI (سازگار با OpenAI) پروکسی می‌کند (رفع CORS)
 - کلید API فقط اینجا (config.json) نگهداری می‌شود و هرگز به مرورگر برنمی‌گردد
 - فقط روی 127.0.0.1 گوش می‌دهد

اجرا:  python server.py
"""

import argparse
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import ipaddress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"
EXAMPLE_PATH = BASE_DIR / "config.example.json"

HOST = "127.0.0.1"          # عمداً ثابت است: فقط localhost
DEFAULT_PORT = 8000
MAX_BODY_BYTES = 8 * 1024 * 1024

STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/script.js": ("script.js", "application/javascript; charset=utf-8"),
}

DEFAULTS = {
    "api_base_url": "http://127.0.0.1:31415/v1",
    "api_keys": [],          # تا ۱۰ کلید؛ به‌صورت چرخشی استفاده می‌شوند
    "timeout_seconds": 120,
    # فقط با ویرایش دستی config.json قابل تغییر است (از طریق رابط قابل تغییر نیست)
    "allow_remote_api": False,
}

CHAT_ALLOWED_KEYS = {"model", "messages", "stream", "temperature", "max_tokens", "top_p"}
ALLOWED_ROLES = {"system", "user", "assistant"}
MAX_KEYS = 10


# ----------------------------------------------------------------------------
# پیکربندی
# ----------------------------------------------------------------------------
class ConfigError(ValueError):
    pass


def is_loopback_host(hostname):
    if not hostname:
        return False
    if hostname.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(hostname.strip("[]")).is_loopback
    except ValueError:
        return False


def normalize_base_url(url, allow_remote=False):
    """آدرس پایه API را اعتبارسنجی و تمیز می‌کند (مثلاً http://127.0.0.1:31415/v1)."""
    if not isinstance(url, str) or not url.strip():
        raise ConfigError("آدرس API خالی است.")
    url = url.strip().rstrip("/")
    for suffix in ("/chat/completions", "/models"):
        if url.endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ConfigError("آدرس باید با http:// یا https:// شروع شود.")
    if not parsed.hostname:
        raise ConfigError("نام میزبان در آدرس پیدا نشد.")
    if parsed.username or parsed.password:
        raise ConfigError("درج نام کاربری/گذرواژه در آدرس مجاز نیست.")
    if parsed.query or parsed.fragment:
        raise ConfigError("آدرس نباید شامل query یا fragment باشد.")
    if not allow_remote and not is_loopback_host(parsed.hostname):
        raise ConfigError(
            "برای امنیت، فقط آدرس‌های محلی (localhost / 127.0.0.1) مجاز است. "
            'برای آدرس غیرمحلی باید در config.json مقدار "allow_remote_api" را true کنید.'
        )
    return url


class Config:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.data = dict(DEFAULTS)
        self.data["api_keys"] = []
        self._load()

    def _load(self):
        src = self.path if self.path.exists() else EXAMPLE_PATH
        try:
            with open(src, encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                for key in DEFAULTS:
                    if key in raw:
                        self.data[key] = raw[key]
                # سازگاری با نسخه‌ی قبلی (یک کلید)
                if isinstance(raw.get("api_key"), str) and raw["api_key"].strip() and not raw.get("api_keys"):
                    self.data["api_keys"] = [raw["api_key"].strip()]
        except (OSError, ValueError) as exc:
            print(f"[warn] خواندن {src.name} ممکن نشد ({exc}); از مقادیر پیش‌فرض استفاده می‌شود.")

        self.data["allow_remote_api"] = self.data.get("allow_remote_api") is True
        keys = self.data.get("api_keys")
        clean = []
        for k in keys if isinstance(keys, list) else []:
            if isinstance(k, str) and k.strip() and k.strip() not in clean:
                clean.append(k.strip())
        self.data["api_keys"] = clean[:MAX_KEYS]
        self._rr = 0
        try:
            self.data["timeout_seconds"] = max(5, min(600, int(self.data["timeout_seconds"])))
        except (TypeError, ValueError):
            self.data["timeout_seconds"] = DEFAULTS["timeout_seconds"]
        try:
            self.data["api_base_url"] = normalize_base_url(
                self.data["api_base_url"], self.data["allow_remote_api"]
            )
        except ConfigError as exc:
            print(f"[warn] آدرس API در پیکربندی معتبر نیست ({exc}); آدرس پیش‌فرض جایگزین شد.")
            self.data["api_base_url"] = DEFAULTS["api_base_url"]

        if not self.path.exists():
            self.save()

    def save(self):
        with self.lock:
            tmp = self.path.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.data, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.path)
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass

    def snapshot(self):
        with self.lock:
            return dict(self.data)

    def update(self, api_base_url=None, api_key=None, clear_key=False, timeout_seconds=None, remove_key_index=None):
        with self.lock:
            if api_base_url is not None:
                self.data["api_base_url"] = normalize_base_url(
                    api_base_url, self.data["allow_remote_api"]
                )
            if clear_key:
                self.data["api_keys"] = []
            if isinstance(remove_key_index, int) and not isinstance(remove_key_index, bool):
                if 0 <= remove_key_index < len(self.data["api_keys"]):
                    del self.data["api_keys"][remove_key_index]
            if api_key is not None and api_key.strip():
                # چند کلید را می‌توان با فاصله/خط جدید/ویرگول یکجا وارد کرد
                new_keys = [k for k in re.split(r"[\s,;]+", api_key.strip()) if k]
                keys = list(self.data["api_keys"])
                for k in new_keys:
                    if k not in keys:
                        keys.append(k)
                if len(keys) > MAX_KEYS:
                    raise ConfigError(f"حداکثر {MAX_KEYS} کلید قابل ذخیره است (الان {len(self.data['api_keys'])} کلید دارید).")
                self.data["api_keys"] = keys
            if timeout_seconds is not None:
                try:
                    self.data["timeout_seconds"] = max(5, min(600, int(timeout_seconds)))
                except (TypeError, ValueError):
                    raise ConfigError("مقدار timeout نامعتبر است.")
        self.save()

    def key_order(self):
        """فهرست کلیدها به‌ترتیب چرخشی: [(شماره‌ی کلید، کلید), ...]"""
        with self.lock:
            keys = list(self.data["api_keys"])
            if not keys:
                return [(None, "")]
            start = self._rr % len(keys)
            self._rr += 1
            return [((start + i) % len(keys), keys[(start + i) % len(keys)]) for i in range(len(keys))]

    def public_view(self):
        d = self.snapshot()
        hints = [("••••" + (k[-4:] if len(k) >= 12 else "")) for k in d["api_keys"]]
        return {
            "api_base_url": d["api_base_url"],
            "has_key": bool(hints),
            "key_count": len(hints),
            "key_hints": hints,
            "max_keys": MAX_KEYS,
            "timeout_seconds": d["timeout_seconds"],
            "allow_remote_api": d["allow_remote_api"],
        }


CONFIG = Config(CONFIG_PATH)


# ----------------------------------------------------------------------------
# ارتباط با FreeLLMAPI
# ----------------------------------------------------------------------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """جلوگیری از ریدایرکت (تا کلید API به جای دیگری ارسال نشود)."""

    def redirect_request(self, *args, **kwargs):
        return None


# ProxyHandler({}) یعنی پروکسی سیستم/VPN نادیده گرفته شود تا ترافیک localhost به بیرون نرود.
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _open_once(method, path, cfg, key, body=None, accept="application/json", timeout=None):
    url = cfg["api_base_url"] + path
    headers = {"Accept": accept, "User-Agent": "FreeLLM-AI-Studio/1.0"}
    if key:
        headers["Authorization"] = "Bearer " + key
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    return OPENER.open(req, timeout=timeout or cfg["timeout_seconds"])


FAILOVER_CODES = (401, 403, 429)


def open_upstream(method, path, cfg, body=None, accept="application/json", timeout=None):
    """درخواست با چرخش کلیدها؛ در خطای ۴۰۱/۴۰۳/۴۲۹ کلید بعدی امتحان می‌شود. خروجی: (پاسخ، شماره‌ی کلید)"""
    order = CONFIG.key_order()
    for n, (idx, key) in enumerate(order):
        try:
            return _open_once(method, path, cfg, key, body, accept, timeout), idx
        except urllib.error.HTTPError as exc:
            if exc.code in FAILOVER_CODES and n < len(order) - 1:
                exc.close()
                continue
            raise


HTTP_HINTS = {
    400: "درخواست توسط FreeLLMAPI پذیرفته نشد (پارامتر یا مدل نامعتبر).",
    401: "کلید API نامعتبر است یا ارسال نشده. کلید را در تنظیمات وارد کنید.",
    403: "دسترسی با این کلید مجاز نیست.",
    404: "مسیر یا مدل پیدا نشد. آدرس API و نام مدل را بررسی کنید.",
    408: "زمان درخواست در سرور FreeLLMAPI تمام شد.",
    429: "سقف نرخ درخواست پر شده است؛ کمی بعد دوباره تلاش کنید یا مدل Auto را انتخاب کنید.",
    500: "خطای داخلی در FreeLLMAPI.",
    502: "FreeLLMAPI نتوانست به ارائه‌دهنده‌ی مدل وصل شود.",
    503: "سرویس موقتاً در دسترس نیست (احتمالاً همه‌ی ارائه‌دهنده‌ها به سقف رسیده‌اند).",
}


def error_from_http(exc):
    try:
        raw = exc.read(65536)
    except Exception:
        raw = b""
    text = raw.decode("utf-8", "replace")
    msg = None
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            err = parsed.get("error", parsed)
            if isinstance(err, dict):
                msg = err.get("message") or err.get("detail")
            elif isinstance(err, str):
                msg = err
            msg = msg or parsed.get("message") or parsed.get("detail")
    except ValueError:
        pass
    msg = str(msg or text.strip()[:500] or exc.reason)
    hint = HTTP_HINTS.get(exc.code) or (HTTP_HINTS[500] if exc.code >= 500 else "")
    return exc.code, {
        "error": {
            "message": msg,
            "status": exc.code,
            "source": "upstream",
            "hint": hint,
            "detail": text[:2000],
        }
    }


def error_from_exception(exc, cfg):
    reason = getattr(exc, "reason", exc)
    url = cfg["api_base_url"]
    if isinstance(reason, (socket.timeout, TimeoutError)):
        status = 504
        hint = f"پاسخی از {url} در مهلت مقرر ({cfg['timeout_seconds']} ثانیه) نرسید."
    elif isinstance(reason, ConnectionRefusedError):
        status = 502
        hint = f"اتصال به {url} رد شد. مطمئن شوید FreeLLMAPI اجرا است و پورت درست است."
    elif isinstance(reason, socket.gaierror):
        status = 502
        hint = f"نام میزبان در آدرس {url} پیدا نشد."
    else:
        status = 502
        hint = f"اتصال به {url} برقرار نشد."
    return status, {
        "error": {
            "message": f"{type(reason).__name__}: {reason}",
            "status": status,
            "source": "proxy",
            "hint": hint,
            "detail": url,
        }
    }


def validate_chat_payload(obj):
    if not isinstance(obj, dict):
        return None, "بدنه‌ی درخواست باید یک شیء JSON باشد."
    clean = {k: v for k, v in obj.items() if k in CHAT_ALLOWED_KEYS}
    model = clean.get("model")
    if not isinstance(model, str) or not model.strip() or len(model) > 200:
        return None, "نام مدل نامعتبر است."
    msgs = clean.get("messages")
    if not isinstance(msgs, list) or not msgs:
        return None, "فهرست پیام‌ها خالی است."
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") not in ALLOWED_ROLES or not isinstance(m.get("content"), str):
            return None, "قالب پیام‌ها نامعتبر است."
    clean["messages"] = [{"role": m["role"], "content": m["content"]} for m in msgs]
    if "stream" in clean:
        clean["stream"] = bool(clean["stream"])
    if "temperature" in clean:
        t = clean["temperature"]
        if isinstance(t, bool) or not isinstance(t, (int, float)) or not (0 <= t <= 2):
            return None, "temperature باید عددی بین ۰ تا ۲ باشد."
    if "max_tokens" in clean:
        n = clean["max_tokens"]
        if isinstance(n, bool) or not isinstance(n, int) or n <= 0:
            return None, "max_tokens نامعتبر است."
    if "top_p" in clean:
        p = clean["top_p"]
        if isinstance(p, bool) or not isinstance(p, (int, float)) or not (0 <= p <= 1):
            return None, "top_p نامعتبر است."
    return clean, None


# ----------------------------------------------------------------------------
# سرور HTTP
# ----------------------------------------------------------------------------
CLIENT_GONE = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)


class Handler(BaseHTTPRequestHandler):
    server_version = "FreeLLMStudio/1.0"
    protocol_version = "HTTP/1.0"      # پایان پاسخ = بستن اتصال؛ برای Streaming ساده و مطمئن است
    allowed_hosts = set()

    # ---- ابزارهای عمومی ----
    def log_message(self, fmt, *args):
        path = getattr(self, "path", "")
        if path.startswith("/api/") and not path.startswith("/api/health"):
            sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")

    def send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._security_headers()
            self.end_headers()
            self.wfile.write(body)
        except CLIENT_GONE:
            pass

    def send_error_json(self, status, message, hint=""):
        self.send_json(status, {"error": {"message": message, "status": status, "source": "proxy", "hint": hint}})

    def _guard(self):
        """دفاع در برابر DNS-rebinding و درخواست‌های بین‌سایتی."""
        host = (self.headers.get("Host") or "").lower()
        if host not in self.allowed_hosts:
            self.send_error_json(403, "میزبان (Host) مجاز نیست.")
            return False
        origin = self.headers.get("Origin")
        if origin:
            if urllib.parse.urlparse(origin).netloc.lower() not in self.allowed_hosts:
                self.send_error_json(403, "درخواست از مبدأ غیرمجاز (Origin).")
                return False
        return True

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length < 0:
            self.send_error_json(400, "Content-Length نامعتبر است.")
            return None
        if length > MAX_BODY_BYTES:
            self.send_error_json(413, "حجم درخواست بیش از حد مجاز است.")
            return None
        raw = self.rfile.read(length) if length else b""
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError):
            self.send_error_json(400, "بدنه‌ی درخواست JSON معتبر نیست.")
            return None

    # ---- مسیریابی ----
    def do_GET(self):
        if not self._guard():
            return
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/config":
            return self.send_json(200, CONFIG.public_view())
        if path == "/api/models":
            return self.handle_models()
        if path == "/api/health":
            return self.handle_health()
        if path in STATIC_FILES:
            return self.serve_static(path)
        self.send_error_json(404, "پیدا نشد.")

    def do_POST(self):
        if not self._guard():
            return
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/chat":
            return self.handle_chat()
        if path == "/api/config":
            return self.handle_config_update()
        self.send_error_json(404, "پیدا نشد.")

    def do_OPTIONS(self):
        self.send_error_json(405, "این سرور فقط درخواست هم‌مبدأ می‌پذیرد (CORS لازم نیست).")

    # ---- فایل‌های ثابت ----
    def serve_static(self, path):
        name, ctype = STATIC_FILES[path]
        try:
            data = (BASE_DIR / name).read_bytes()
        except OSError:
            return self.send_error_json(404, f"فایل {name} کنار server.py پیدا نشد.")
        try:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self._security_headers()
            if name == "index.html":
                self.send_header(
                    "Content-Security-Policy",
                    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                    "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
                )
            self.end_headers()
            self.wfile.write(data)
        except CLIENT_GONE:
            pass

    # ---- تنظیمات ----
    def handle_config_update(self):
        body = self._read_json()
        if body is None:
            return
        if not isinstance(body, dict):
            return self.send_error_json(400, "بدنه باید شیء JSON باشد.")
        try:
            CONFIG.update(
                api_base_url=body.get("api_base_url"),
                api_key=body.get("api_key") if isinstance(body.get("api_key"), str) else None,
                clear_key=body.get("clear_key") is True,
                remove_key_index=body.get("remove_key_index"),
                timeout_seconds=body.get("timeout_seconds"),
            )
        except ConfigError as exc:
            return self.send_error_json(400, str(exc))
        except OSError as exc:
            return self.send_error_json(500, f"ذخیره‌ی config.json ممکن نشد: {exc}")
        self.send_json(200, CONFIG.public_view())

    # ---- مدل‌ها ----
    def handle_models(self):
        cfg = CONFIG.snapshot()
        try:
            resp, _ = open_upstream("GET", "/models", cfg, timeout=15)
            with resp:
                data = resp.read(4 * 1024 * 1024)
                body = json.loads(data.decode("utf-8"))
            self.send_json(200, body)
        except urllib.error.HTTPError as exc:
            status, payload = error_from_http(exc)
            self.send_json(status, payload)
        except ValueError:
            self.send_error_json(502, "پاسخ /models معتبر (JSON) نبود.", "آدرس API را بررسی کنید؛ باید به /v1 ختم شود.")
        except (urllib.error.URLError, OSError) as exc:
            status, payload = error_from_exception(exc, cfg)
            self.send_json(status, payload)

    # ---- وضعیت اتصال ----
    def handle_health(self):
        cfg = CONFIG.snapshot()
        t0 = time.perf_counter()
        result = {"state": "offline", "ok": False, "status": None, "latency_ms": None, "message": "", "base_url": cfg["api_base_url"]}
        try:
            resp, _ = open_upstream("GET", "/models", cfg, timeout=5)
            with resp:
                resp.read(1024)
                result.update(state="online", ok=True, status=resp.status, message="اتصال برقرار است.")
        except urllib.error.HTTPError as exc:
            status, payload = error_from_http(exc)
            result["status"] = status
            result["message"] = payload["error"]["message"]
            if status in (401, 403):
                result["state"] = "auth"
                result["message"] = "سرور پاسخ می‌دهد ولی کلید API پذیرفته نشد. " + payload["error"]["message"]
            else:
                result["state"] = "error"
        except (urllib.error.URLError, OSError) as exc:
            _, payload = error_from_exception(exc, cfg)
            result["message"] = payload["error"]["hint"] + " (" + payload["error"]["message"] + ")"
        result["latency_ms"] = round((time.perf_counter() - t0) * 1000)
        self.send_json(200, result)

    # ---- چت (پروکسی با پشتیبانی Streaming) ----
    def handle_chat(self):
        body = self._read_json()
        if body is None:
            return
        clean, err = validate_chat_payload(body)
        if err:
            return self.send_error_json(400, err)
        cfg = CONFIG.snapshot()
        stream = bool(clean.get("stream"))
        payload = json.dumps(clean, ensure_ascii=False).encode("utf-8")
        try:
            resp, key_idx = open_upstream(
                "POST", "/chat/completions", cfg, body=payload,
                accept="text/event-stream" if stream else "application/json",
            )
        except urllib.error.HTTPError as exc:
            status, data = error_from_http(exc)
            return self.send_json(status, data)
        except (urllib.error.URLError, OSError) as exc:
            status, data = error_from_exception(exc, cfg)
            return self.send_json(status, data)

        with resp:
            try:
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                if key_idx is not None:
                    self.send_header("x-key-slot", str(key_idx + 1))
                for name in ("x-routed-via", "x-request-id"):
                    value = resp.headers.get(name)
                    if value:
                        self.send_header(name, value)
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Accel-Buffering", "no")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                reader = getattr(resp, "read1", resp.read)
                while True:
                    chunk = reader(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except CLIENT_GONE:
                return      # کاربر «توقف» را زده؛ اتصال بالادستی با خروج از with بسته می‌شود
            except (socket.timeout, OSError) as exc:
                if stream:
                    _, data = error_from_exception(exc, cfg)
                    try:
                        self.wfile.write(("data: " + json.dumps(data, ensure_ascii=False) + "\n\n").encode("utf-8"))
                        self.wfile.flush()
                    except CLIENT_GONE:
                        pass


class QuietThreadingServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="FreeLLM AI Studio - local server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", DEFAULT_PORT)),
                        help="پورت (پیش‌فرض 8000)")
    parser.add_argument("--open", action="store_true", help="باز کردن خودکار مرورگر")
    args = parser.parse_args()

    Handler.allowed_hosts = {f"127.0.0.1:{args.port}", f"localhost:{args.port}"}
    try:
        httpd = QuietThreadingServer((HOST, args.port), Handler)
    except OSError as exc:
        print(f"\n[خطا] پورت {args.port} در دسترس نیست: {exc}")
        print(f"      برنامه‌ی دیگری از آن استفاده می‌کند؟ پورت دیگری امتحان کنید:  python server.py --port {args.port + 1}")
        sys.exit(1)

    cfg = CONFIG.snapshot()
    url = f"http://127.0.0.1:{args.port}"
    print("=" * 60)
    print("  hamid ai api")
    print(f"  Web UI    : {url}")
    print(f"  API       : {cfg['api_base_url']}")
    print(f"  API keys  : {len(cfg['api_keys'])} (max {MAX_KEYS}); set them in Settings")
    print("  Listening : 127.0.0.1 only (localhost)")
    print("  Stop      : Ctrl+C")
    print("=" * 60)
    if args.open:
        import webbrowser
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nبسته شد.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
