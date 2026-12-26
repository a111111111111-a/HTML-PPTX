"""HTML 演示编辑器 · 本地 HTTP 服务（Python 标准库，无第三方依赖）。"""

from __future__ import annotations

import html as html_module
import json
import mimetypes
import os
import posixpath
import re
import secrets
import sys
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath

from . import __version__
from . import collab as collablib
from . import decks as decklib
from . import updater as updaterlib

APP_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = APP_DIR / "web"
MAX_BODY = 80 * 1024 * 1024  # 80 MB：足够 4K 单文件离线版整包写回

EXTRA_MIME = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
}


def _mime_for(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in EXTRA_MIME:
        return EXTRA_MIME[ext]
    guess, _ = mimetypes.guess_type(str(path))
    return guess or "application/octet-stream"


def _quote_path(rel: str) -> str:
    return urllib.parse.quote(rel, safe="/")


class AppState:
    def __init__(self, root: Path, token: str):
        self.root = Path(root).resolve()
        # 安全边界：网页端只能访问启动时指定目录以内的内容。
        # root 可以在网页里切到 allowed_root 内的子目录，但不能超出 allowed_root。
        self.allowed_root = self.root
        self.token = token
        self.lock = threading.RLock()
        # 协作数据（账号 / 会话 / 操作日志 / 讨论 / 批注）放在启动目录的隐藏目录里
        self.data_dir = self.allowed_root / collablib.DATA_DIRNAME
        try:
            self.collab = collablib.CollabStore(self.data_dir)
        except OSError:
            import tempfile
            self.data_dir = Path(tempfile.gettempdir()) / "html-ppt-editor-data"
            self.collab = collablib.CollabStore(self.data_dir)
        # 启动时通过磁盘路径直接指定某份 HTML 时，网页会跳过选择页自动打开它
        self.initial_deck: str | None = None
        # 最近一次在网页中打开的文稿 ID（自动更新重启后用于恢复当前演示）
        self.last_deck: str | None = None
        # 浏览器端上报的“有未保存修改”状态（自动更新重启前用来避免丢失编辑）
        self.client_dirty = False
        self.client_heartbeat = 0.0
        self.update_status: dict = {
            "current": __version__, "state": "idle", "latest": None,
            "message": "等待检查更新", "interval": updaterlib.CHECK_INTERVAL,
        }
        # 服务端管理台管理的目录列表（持久化在 .html-ppt-editor/settings.json）
        self.directories: list[dict] = []
        self._load_directories()

    # -- 服务端管理台：目录管理 -------------------------------------------
    def _save_settings(self) -> None:
        try:
            collablib._atomic_json(self.data_dir / "settings.json", {
                "directories": self.directories,
                "active": str(self.root),
            })
        except OSError:
            pass

    def _load_directories(self) -> None:
        data = collablib._load_json(self.data_dir / "settings.json", {})
        dirs: list[dict] = []
        for item in (data.get("directories") or []):
            if not isinstance(item, dict) or not item.get("path"):
                continue
            try:
                rp = str(Path(str(item["path"])).expanduser().resolve())
            except OSError:
                continue
            if not any(d["path"] == rp for d in dirs):
                dirs.append({"path": rp, "label": str(item.get("label") or "")})
        root_s = str(self.root)
        if not any(d["path"] == root_s for d in dirs):
            dirs.append({"path": root_s, "label": self.root.name or root_s})
        self.directories = dirs
        self._save_settings()

    def directory_list(self) -> list[dict]:
        out = []
        for d in self.directories:
            p = Path(d["path"])
            out.append({
                "path": d["path"],
                "label": d.get("label") or p.name or d["path"],
                "active": d["path"] == str(self.root),
                "exists": p.is_dir(),
            })
        return out

    def add_directory(self, path: str, label: str = "") -> Path:
        raw = str(path or "").strip()
        if not raw:
            raise decklib.DeckError("请输入目录路径")
        p = Path(raw).expanduser()
        if not p.is_absolute():
            p = self.root / p
        p = p.resolve()
        if not p.is_dir():
            raise decklib.DeckError(f"目录不存在：{path}")
        s = str(p)
        if not any(d["path"] == s for d in self.directories):
            self.directories.append({"path": s, "label": str(label or "").strip() or p.name or s})
            self._save_settings()
        return p

    def remove_directory(self, path: str) -> None:
        raw = str(path or "").strip()
        if not raw:
            raise decklib.DeckError("缺少目录路径")
        try:
            s = str(Path(raw).expanduser().resolve())
        except OSError as exc:
            raise decklib.DeckError(f"无法访问目录：{raw}") from exc
        if s == str(self.root):
            raise decklib.DeckError("不能移除当前正在使用的目录，请先切换到其他目录")
        before = len(self.directories)
        self.directories = [d for d in self.directories if d["path"] != s]
        if len(self.directories) == before:
            raise decklib.DeckError("该目录不在管理列表中")
        self._save_settings()

    def activate_directory(self, path: str) -> Path:
        p = self.add_directory(path)
        with self.lock:
            self.root = p
            # 管理台切换目录后，旧的 allowedRoot 边界随之更新（普通用户已不能切目录）
            self.allowed_root = p
            self.initial_deck = None
            self.last_deck = None
            self.client_dirty = False
        self._save_settings()
        return p

    def set_root(self, path: str) -> Path:
        p = Path(path).expanduser()
        if not p.is_absolute():
            p = (self.root / p)
        p = p.resolve()
        if not p.is_dir():
            raise decklib.DeckError(f"目录不存在：{path}")
        # 不允许通过网页里的路径输入 / 目录选择器跑到启动目录之外
        if not decklib._is_under(p, self.allowed_root):
            raise decklib.DeckError(
                "为保护本机文件，网页端只能访问启动时指定目录内的内容；"
                "要访问其他目录请重新启动程序并在启动时输入该路径"
            )
        with self.lock:
            self.root = p
            self.initial_deck = None
            self.last_deck = None
            self.client_dirty = False
        return p


def _deck_urls(deck_id: str, kind: str) -> dict[str, str]:
    # 当扫描目录本身就是一份多文件工程时，ID 为 "."（相对根目录）
    if deck_id in ("", "."):
        if kind == "multi":
            return {"baseUrl": "/raw/slides/", "shellUrl": "/raw/index.html"}
        return {"baseUrl": "/raw/", "shellUrl": "/raw/"}
    q = _quote_path(deck_id)
    if kind == "multi":
        return {
            "baseUrl": f"/raw/{q}/slides/",
            "shellUrl": f"/raw/{q}/index.html",
        }
    parent = PurePosixPath(deck_id).parent.as_posix()
    base = "/raw/" + (_quote_path(parent) + "/" if parent not in ("", ".") else "")
    return {"baseUrl": base, "shellUrl": f"/raw/{q}"}


def _bootstrap_payload(state: AppState) -> dict:
    root = state.root
    return {
        "token": state.token,
        "root": str(root),
        "rootName": root.name or str(root),
        "decks": decklib.discover_decks(root),
        "version": __version__,
        "sep": os.sep,
        "home": str(Path.home()),
        "initialDeck": state.initial_deck,
        "allowedRoot": str(state.allowed_root),
    }


def _inject_preview_html(html: str, base_url: str, shared_css: str = "") -> str:
    """把一页 slide 的 HTML 变成独立的预览文档（补 base 与共享 CSS）。"""
    injection = '<base data-ppt-preview-base href="' + html_module.escape(base_url, quote=True) + '">'
    if shared_css:
        injection += "<style data-ppt-preview-shared>" + shared_css + "</style>"
    m = re.search(r"<head\b[^>]*>", html, re.IGNORECASE)
    if m:
        return html[:m.end()] + injection + html[m.end():]
    m = re.search(r"<html\b[^>]*>", html, re.IGNORECASE)
    if m:
        return html[:m.end()] + "<head>" + injection + "</head>" + html[m.end():]
    return injection + html


def _list_dirs(path_str: str, allowed_root: Path | None = None) -> dict:
    """列出目录的子文件夹（界面里的目录选择器）。

    安全边界：只允许浏览 ``allowed_root``（启动时指定的目录）及其子目录。
    ``path`` 为空时回到 allowed_root，不暴露驱动器 / 主目录 / 其他路径；
    上级目录最多只能回到 allowed_root，不会越过它。
    """
    allowed = (Path(allowed_root).expanduser() if allowed_root else Path.cwd()).resolve()
    if not path_str:
        p = allowed
    else:
        p = Path(path_str).expanduser()
        if not p.is_absolute():
            p = allowed / p
        try:
            if p.is_file():
                p = p.parent
            p = p.resolve()
        except OSError as exc:
            raise decklib.DeckError(f"无法访问目录：{path_str}") from exc
        if not p.is_dir():
            raise decklib.DeckError(f"目录不存在：{path_str}")
        if not decklib._is_under(p, allowed):
            raise decklib.DeckError(
                "为保护本机文件，网页端只能访问启动时指定目录内的内容；"
                "要访问其他目录请重新启动程序并在启动时输入该路径"
            )

    dirs = []
    try:
        for child in sorted(p.iterdir(), key=lambda c: c.name.lower()):
            try:
                if child.is_dir() and not child.name.startswith(".") and child.name not in (
                    "node_modules", "__pycache__", decklib.BACKUP_DIRNAME
                ):
                    # 过滤掉指向 allowed_root 之外的符号链接 / 联接
                    if decklib._is_under(child, allowed):
                        dirs.append({"name": child.name, "path": str(child)})
            except OSError:
                continue
    except OSError as exc:
        raise decklib.DeckError(f"无法读取目录：{path_str}") from exc

    parent = ""
    if p != allowed:
        pp = p.parent
        if decklib._is_under(pp, allowed):
            parent = str(pp)
    return {
        "path": str(p),
        "parent": parent,
        "dirs": dirs,
        "allowedRoot": str(allowed),
    }


def _list_dirs_any(path_str: str) -> dict:
    """服务端管理台用的目录浏览器（仅本机管理员接口调用）：可以浏览任意目录 / 驱动器。"""
    if not path_str:
        drives = []
        if os.name == "nt":
            for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
                candidate = f"{letter}:\\"
                if os.path.isdir(candidate):
                    drives.append({"name": candidate, "path": candidate})
        if drives:
            return {"path": "", "parent": "", "dirs": drives, "drives": True}
        p = Path.home()
        return {
            "path": str(p),
            "parent": str(p.parent) if p.parent != p else "",
            "dirs": [{"name": d.name, "path": str(d)} for d in sorted(p.iterdir(), key=lambda c: c.name.lower()) if d.is_dir()],
            "drives": False,
        }
    p = Path(path_str).expanduser()
    try:
        p = p.resolve()
        if p.is_file():
            p = p.parent
    except OSError as exc:
        raise decklib.DeckError(f"无法访问目录：{path_str}") from exc
    if not p.is_dir():
        raise decklib.DeckError(f"目录不存在：{path_str}")
    dirs = []
    try:
        for child in sorted(p.iterdir(), key=lambda c: c.name.lower()):
            try:
                if child.is_dir() and not child.name.startswith(".") and child.name not in (
                    "node_modules", "__pycache__", decklib.BACKUP_DIRNAME
                ):
                    dirs.append({"name": child.name, "path": str(child)})
            except OSError:
                continue
    except OSError as exc:
        raise decklib.DeckError(f"无法读取目录：{path_str}") from exc
    return {"path": str(p), "parent": "" if p.parent == p else str(p.parent), "dirs": dirs, "drives": False}


class EditorHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr: tuple[str, int], state: AppState):
        self.state = state
        super().__init__(addr, Handler)


class Handler(BaseHTTPRequestHandler):
    server_version = f"HtmlPptEditor/{__version__}"
    protocol_version = "HTTP/1.1"

    # -- 基础收发 ---------------------------------------------------------
    def log_message(self, fmt, *args):  # noqa: D401
        if os.environ.get("PPT_EDITOR_DEBUG"):
            super().log_message(fmt, *args)

    def _send_bytes(self, status: int, body: bytes, content_type: str,
                    extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_json(self, obj, status: int = 200, extra: dict | None = None) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        headers = {"Cache-Control": "no-store"}
        if extra:
            headers.update(extra)
        self._send_bytes(status, body, "application/json; charset=utf-8", headers)

    def _send_error_json(self, status: int, message: str) -> None:
        self._send_json({"error": message}, status)

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > MAX_BODY:
            raise decklib.DeckError("请求内容过大")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            raise decklib.DeckError(f"请求不是合法的 JSON：{exc}") from exc
        if not isinstance(data, dict):
            raise decklib.DeckError("请求 JSON 必须是对象")
        return data

    def _check_token(self) -> bool:
        token = self.headers.get("X-Editor-Token") or ""
        return bool(token) and secrets.compare_digest(token, self.server.state.token)

    # -- 登录 / 会话 / 本机判定 -------------------------------------------
    def _cookie_token(self):
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            name, sep, value = part.strip().partition("=")
            if sep and name == collablib.SESSION_COOKIE:
                return value.strip()
        return None

    def _current_user(self):
        store = self.server.state.collab
        return store.get_session_user(self._cookie_token())

    def _hostname(self) -> str:
        host = (self.headers.get("Host") or "").strip().lower()
        if not host:
            return ""
        if host.startswith("["):
            return host.split("]", 1)[0] + "]"
        return host.split(":", 1)[0]

    def _is_local_request(self) -> bool:
        """本机请求：客户端地址是回环 + Host 是 localhost / 127.0.0.1（防止通过端口转发 / 隧道远程建号）。"""
        addr = (self.client_address[0] if self.client_address else "") or ""
        return addr in ("127.0.0.1", "::1") and self._hostname() in ("127.0.0.1", "localhost", "::1", "[::1]")

    def _origin_ok(self) -> bool:
        """浏览器 POST 的 Origin 校验：有 Origin 时必须与 Host 同源；没有 Origin 的非浏览器请求允许（另有 token 校验）。"""
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return True
        if origin == "null":
            return False
        try:
            netloc = (urllib.parse.urlsplit(origin).netloc or "").lower()
        except ValueError:
            return False
        return netloc == (self.headers.get("Host") or "").strip().lower()

    def _auth_status(self) -> dict:
        user = self._current_user()
        store = self.server.state.collab
        local = self._is_local_request()
        return {
            "authenticated": bool(user),
            "user": user,
            "needsSetup": store.user_count() == 0,
            "isLocal": local,
            "canManageUsers": bool(user and local and user.get("role") == "admin"),
        }

    @staticmethod
    def _session_cookie(token: str) -> str:
        return (f"{collablib.SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; "
                f"Max-Age={collablib.SESSION_TTL}")

    @staticmethod
    def _clear_cookie() -> str:
        return f"{collablib.SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"

    def _admin_local_gate(self):
        """管理员 + 本机请求才可管理账号。返回 (user, None) 或 (None, (status, message))。"""
        user = self._current_user()
        if not user:
            return None, (401, "未登录或登录已过期，请刷新页面登录")
        if not self._is_local_request():
            return None, (403, "账号只能在运行本机的服务端创建 / 管理（远程端不能创建账号）")
        if user.get("role") != "admin":
            return None, (403, "需要管理员账号")
        return user, None

    # -- 路由 -------------------------------------------------------------
    def do_GET(self):  # noqa: N802
        try:
            self._route_get()
        except decklib.DeckNotFound as exc:
            self._send_error_json(404, str(exc))
        except decklib.DeckError as exc:
            self._send_error_json(400, str(exc))
        except collablib.CollabError as exc:
            self._send_error_json(400, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001
            self._send_error_json(500, f"服务器错误：{exc}")

    def do_POST(self):  # noqa: N802
        try:
            self._route_post()
        except decklib.DeckNotFound as exc:
            self._send_error_json(404, str(exc))
        except decklib.DeckError as exc:
            self._send_error_json(400, str(exc))
        except collablib.CollabError as exc:
            self._send_error_json(400, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001
            self._send_error_json(500, f"服务器错误：{exc}")

    def do_HEAD(self):  # noqa: N802
        # 本编辑器只处理 GET/POST；HEAD 返回 501 即可
        self.send_response(501)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _route_get(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        state: AppState = self.server.state

        if path in ("/", "/index.html"):
            return self._serve_web_file("index.html")
        if path.startswith("/static/"):
            return self._serve_web_file(path[len("/static/"):])
        if path in ("/admin", "/admin/"):
            # 服务端管理台：只允许运行本机的浏览器访问（远程 Host / 非回环 → 403）
            if not self._is_local_request():
                return self._send_bytes(
                    403,
                    '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px">'
                    '<h2>仅限本机访问</h2><p>服务端管理台只能在运行编辑器的电脑上打开。</p></body>'.encode("utf-8"),
                    "text/html; charset=utf-8", {"Cache-Control": "no-store"})
            return self._serve_web_file("admin.html")

        if path == "/api/health":
            return self._send_json({"ok": True, "version": __version__})
        if path == "/api/auth/status":
            return self._send_json(self._auth_status())

        # 除登录状态 / health / 静态资源外，所有 API 与 /raw/ 文件都需要登录
        user = None
        if path.startswith("/api/") or path.startswith("/raw/"):
            user = self._current_user()
            if not user:
                return self._send_error_json(401, "未登录或登录已过期，请刷新页面登录")

        if path == "/api/bootstrap":
            with state.lock:
                payload = _bootstrap_payload(state)
            local = self._is_local_request()
            payload["user"] = user
            payload["isLocal"] = local
            payload["canManageUsers"] = bool(local and user.get("role") == "admin")
            return self._send_json(payload)
        if path == "/api/deck":
            deck_id = (query.get("id") or [""])[0]
            with state.lock:
                root = state.root
                deck = decklib.load_deck(root, deck_id)
                deck.update(_deck_urls(deck_id, deck["kind"]))
                state.last_deck = deck_id
            return self._send_json({"deck": deck})
        if path == "/api/update":
            # 自动更新状态（界面 / 调试用）：idle / checking / downloading / ready / restarting / error
            payload = dict(state.update_status)
            payload["clientDirty"] = bool(state.client_dirty)
            payload["clientHeartbeatAge"] = (
                round(time.time() - state.client_heartbeat, 1) if state.client_heartbeat else None
            )
            return self._send_json(payload)
        if path == "/api/activity":
            # 只读查询（POST 在下面）：用于诊断 / 测试
            return self._send_json({
                "dirty": bool(state.client_dirty),
                "heartbeatAge": (
                    round(time.time() - state.client_heartbeat, 1) if state.client_heartbeat else None
                ),
            })
        if path == "/api/collab":
            # 讨论区 + 批注/备注（按 deck 分组；独立数据文件，不在幻灯片 HTML 里 → 放映时不显示）
            deck_id = (query.get("deck") or [""])[0]
            if not deck_id:
                raise decklib.DeckError("缺少文稿 ID")
            return self._send_json({
                "discussions": state.collab.list_discussions(deck_id),
                "annotations": state.collab.list_annotations(deck_id),
            })
        if path == "/api/admin/users":
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            return self._send_json({"users": state.collab.list_users()})
        if path == "/api/admin/directories":
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            return self._send_json({"directories": state.directory_list(), "active": str(state.root)})
        if path == "/api/admin/listdirs":
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            return self._send_json(_list_dirs_any((query.get("path") or [""])[0]))
        if path == "/api/audit":
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            try:
                limit = int((query.get("limit") or ["100"])[0])
            except ValueError:
                limit = 100
            return self._send_json({"entries": state.collab.recent_audit(limit)})
        if path == "/api/listdirs":
            # 旧接口：仅本机管理员可调用（编辑网页已不再提供目录选择；管理台用 /api/admin/listdirs）
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            return self._send_json(_list_dirs((query.get("path") or [""])[0], state.allowed_root))
        if path == "/api/backups":
            deck_id = (query.get("id") or [""])[0]
            with state.lock:
                return self._send_json({"backups": decklib.list_backups(state.root, deck_id)})
        if path == "/api/slide-preview":
            # 返回可直接放进 iframe 的单页预览（独立文档：注入 base + 共享 CSS，脚本照常运行）
            deck_id = (query.get("id") or [""])[0]
            try:
                idx = int((query.get("index") or ["0"])[0])
            except ValueError:
                raise decklib.DeckError("index 必须是数字")
            with state.lock:
                deck = decklib.load_deck(state.root, deck_id)
                urls = _deck_urls(deck_id, deck["kind"])
            if idx < 0 or idx >= len(deck["slides"]):
                raise decklib.DeckNotFound("幻灯片不存在")
            html = deck["slides"][idx]["html"]
            doc = _inject_preview_html(html, urls["baseUrl"], deck.get("sharedCss") or "")
            return self._send_bytes(200, doc.encode("utf-8"), "text/html; charset=utf-8",
                                    {"Cache-Control": "no-store"})
        if path.startswith("/raw/"):
            rel = urllib.parse.unquote(path[len("/raw/"):])
            return self._serve_raw(rel)
        self._send_error_json(404, "接口不存在")

    def _route_auth_post(self, path: str):
        """登录 / 初始化管理员 / 退出（不需要 X-Editor-Token，但同源 Origin 已校验）。"""
        state: AppState = self.server.state
        store = state.collab
        data = self._read_json()

        if path == "/api/auth/login":
            username = str(data.get("username") or "").strip()
            password = str(data.get("password") or "")
            found = store.verify_user(username, password)
            if not found:
                store.audit("auth.login.fail", username, {"ip": self.client_address[0]})
                time.sleep(0.12)
                return self._send_error_json(401, "用户名或密码不正确")
            token = store.create_session(username)
            store.audit("auth.login", username, {})
            return self._send_json({"ok": True, "user": collablib.public_user(found)},
                                   extra={"Set-Cookie": self._session_cookie(token)})

        if path == "/api/auth/logout":
            token = self._cookie_token()
            u = store.get_session_user(token)
            if token:
                store.delete_session(token)
            if u:
                store.audit("auth.logout", u["username"], {})
            return self._send_json({"ok": True}, extra={"Set-Cookie": self._clear_cookie()})

        if path == "/api/auth/setup":
            if not self._is_local_request():
                return self._send_error_json(403, "账号只能在运行本机的服务端创建")
            if store.user_count() != 0:
                return self._send_error_json(400, "已存在账号，请直接登录")
            username = str(data.get("username") or "").strip()
            password = str(data.get("password") or "")
            display = str(data.get("display_name") or "").strip() or username
            try:
                user = store.create_user(username, password, display, role="admin", actor="setup")
            except collablib.CollabError as exc:
                return self._send_error_json(400, str(exc))
            token = store.create_session(username)
            store.audit("admin.user.create", username,
                        {"username": username, "role": "admin", "setup": True})
            return self._send_json({"ok": True, "user": collablib.public_user(user)},
                                   extra={"Set-Cookie": self._session_cookie(token)})

        return self._send_error_json(404, "接口不存在")

    def _route_post(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        state: AppState = self.server.state

        # 登录 / 初始化 / 退出：未登录时还没有 X-Editor-Token，单独处理（仍校验同源 Origin）
        if path.startswith("/api/auth/"):
            if not self._origin_ok():
                return self._send_error_json(403, "跨站请求被拒绝")
            return self._route_auth_post(path)

        if not self._check_token():
            return self._send_error_json(403, "缺少或无效的编辑器令牌（请刷新页面）")
        if not self._origin_ok():
            return self._send_error_json(403, "跨站请求被拒绝")
        user = self._current_user()
        if not user:
            return self._send_error_json(401, "未登录或登录已过期，请刷新页面登录")
        data = self._read_json()

        if path == "/api/root":
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            raw = str(data.get("path") or "")
            with state.lock:
                old_root = str(state.root)
                probe = Path(raw).expanduser() if raw else state.root
                if not probe.is_absolute():
                    probe = state.root / probe
                try:
                    probe = probe.resolve()
                except OSError:
                    probe = None
                if probe is not None and probe.is_file():
                    # 允许直接输入 .html 文件：扫描其所在目录，并直接打开这份文稿
                    if probe.suffix.lower() not in (".html", ".htm"):
                        raise decklib.DeckError("这是一个文件，不是目录，也不是 HTML 文件")
                    state.set_root(str(probe.parent))
                    state.initial_deck = decklib.deck_id_for_file(probe.parent, probe)
                else:
                    state.set_root(raw)
                payload = _bootstrap_payload(state)
            state.collab.audit("root.switch", user["username"],
                               {"from": old_root, "to": str(state.root)})
            local = self._is_local_request()
            payload["user"] = user
            payload["isLocal"] = local
            payload["canManageUsers"] = bool(local and user.get("role") == "admin")
            return self._send_json(payload)

        if path == "/api/save":
            deck_id = str(data.get("id") or "")
            if not deck_id:
                raise decklib.DeckError("缺少文稿 ID")
            with state.lock:
                result = decklib.save_deck(state.root, deck_id, data)
            labels = [str(s.get("label") or "") for s in (data.get("slides") or []) if isinstance(s, dict)]
            state.collab.audit("save", user["username"], {
                "deck": deck_id,
                "slides": len(labels),
                "labels": labels[:40],
                "summary": str(data.get("summary") or "")[:200],
                "backup": result.get("backup"),
            })
            return self._send_json(result)

        if path == "/api/backup/restore":
            deck_id = str(data.get("id") or "")
            name = str(data.get("name") or "")
            if not deck_id:
                raise decklib.DeckError("缺少文稿 ID")
            with state.lock:
                result = decklib.restore_backup(state.root, deck_id, name)
            state.collab.audit("backup.restore", user["username"],
                               {"deck": deck_id, "backup": name})
            return self._send_json(result)

        if path == "/api/activity":
            # 网页端上报未保存状态 / 心跳，自动更新重启前会等未保存内容保存完
            with state.lock:
                state.client_dirty = bool(data.get("dirty"))
                state.client_heartbeat = time.time()
            return self._send_json({"ok": True})

        if path == "/api/discussions":
            deck_id = str(data.get("deck") or "")
            if not deck_id:
                raise decklib.DeckError("缺少文稿 ID")
            slide = data.get("slide")
            item = state.collab.add_discussion(deck_id, str(data.get("text") or ""), user,
                                               slide if isinstance(slide, (int, float)) or (isinstance(slide, str) and slide.isdigit()) else None)
            state.collab.audit("discussion.add", user["username"],
                               {"deck": deck_id, "id": item["id"], "slide": item.get("slide")})
            return self._send_json({"ok": True, "item": item})

        if path == "/api/discussions/delete":
            deck_id = str(data.get("deck") or "")
            ok = state.collab.delete_discussion(deck_id, str(data.get("id") or ""), user)
            if not ok:
                raise decklib.DeckError("消息不存在")
            state.collab.audit("discussion.delete", user["username"], {"deck": deck_id, "id": data.get("id")})
            return self._send_json({"ok": True})

        if path == "/api/annotations":
            deck_id = str(data.get("deck") or "")
            if not deck_id:
                raise decklib.DeckError("缺少文稿 ID")
            try:
                slide = int(data.get("slide"))
            except (TypeError, ValueError):
                raise decklib.DeckError("缺少幻灯片页码")
            kind = str(data.get("kind") or "comment")
            anchor = data.get("anchor") if isinstance(data.get("anchor"), dict) else None
            if anchor is not None:
                # 只保留最小字段，防止前端传过大的对象
                anchor = {
                    "path": anchor.get("path") if isinstance(anchor.get("path"), list) else [],
                    "tag": str(anchor.get("tag") or "")[:30],
                    "snippet": str(anchor.get("snippet") or "")[:120],
                }
            item = state.collab.add_annotation(deck_id, slide, kind, str(data.get("text") or ""), user, anchor)
            state.collab.audit("annotation.add", user["username"],
                               {"deck": deck_id, "id": item["id"], "slide": slide, "kind": item["kind"]})
            return self._send_json({"ok": True, "item": item})

        if path == "/api/annotations/delete":
            deck_id = str(data.get("deck") or "")
            ok = state.collab.delete_annotation(deck_id, str(data.get("id") or ""), user)
            if not ok:
                raise decklib.DeckError("批注不存在")
            state.collab.audit("annotation.delete", user["username"], {"deck": deck_id, "id": data.get("id")})
            return self._send_json({"ok": True})

        if path.startswith("/api/admin/"):
            admin, err = self._admin_local_gate()
            if err:
                return self._send_error_json(*err)
            if path == "/api/admin/directories":
                p = state.add_directory(str(data.get("path") or ""), str(data.get("label") or ""))
                state.collab.audit("admin.directory.add", admin["username"], {"path": str(p)})
                return self._send_json({"ok": True, "directories": state.directory_list(), "active": str(state.root)})
            if path == "/api/admin/directories/activate":
                p = state.activate_directory(str(data.get("path") or ""))
                state.collab.audit("admin.directory.activate", admin["username"], {"path": str(p)})
                return self._send_json({"ok": True, "root": str(state.root), "active": str(state.root),
                                        "directories": state.directory_list(),
                                        "decks": decklib.discover_decks(state.root)})
            if path == "/api/admin/directories/remove":
                state.remove_directory(str(data.get("path") or ""))
                state.collab.audit("admin.directory.remove", admin["username"], {"path": data.get("path")})
                return self._send_json({"ok": True, "directories": state.directory_list(), "active": str(state.root)})
            if path == "/api/admin/users":
                username = str(data.get("username") or "").strip()
                password = str(data.get("password") or "")
                display = str(data.get("display_name") or "").strip() or username
                role = "admin" if data.get("role") == "admin" else "user"
                created = state.collab.create_user(username, password, display, role, actor=admin["username"])
                state.collab.audit("admin.user.create", admin["username"],
                                   {"username": username, "role": role, "display_name": display})
                return self._send_json({"ok": True, "user": collablib.public_user(created)})
            if path == "/api/admin/users/password":
                username = str(data.get("username") or "")
                state.collab.set_password(username, str(data.get("password") or ""))
                state.collab.audit("admin.user.password", admin["username"], {"username": username})
                return self._send_json({"ok": True})
            if path == "/api/admin/users/delete":
                username = str(data.get("username") or "")
                if username == admin["username"]:
                    raise decklib.DeckError("不能删除当前登录的账号")
                target = state.collab.get_user(username)
                if not target:
                    raise decklib.DeckError("账号不存在")
                if target.get("role") == "admin" and state.collab.admin_count() <= 1:
                    raise decklib.DeckError("至少需要保留一个管理员账号")
                state.collab.delete_user(username)
                state.collab.audit("admin.user.delete", admin["username"], {"username": username})
                return self._send_json({"ok": True})
            return self._send_error_json(404, "接口不存在")

        self._send_error_json(404, "接口不存在")

    # -- 文件服务 ---------------------------------------------------------
    def _serve_web_file(self, rel: str):
        rel = urllib.parse.unquote(rel)
        target = (WEB_DIR / rel).resolve()
        if not target.is_file() or not decklib._is_under(target, WEB_DIR):
            return self._send_error_json(404, "页面资源不存在")
        body = target.read_bytes()
        self._send_bytes(200, body, _mime_for(target), {"Cache-Control": "no-cache"})

    def _resolve_raw(self, rel: str) -> Path | None:
        rel = rel.replace("\\", "/").lstrip("/")
        root = self.server.state.root
        # 逐段规范化，拒绝任何越界
        normalized = posixpath.normpath("/" + rel).lstrip("/")
        target = (root / normalized).resolve()
        if not decklib._is_under(target, root):
            return None
        if target.is_dir():
            index = target / "index.html"
            if index.is_file():
                return index
            return None
        if not target.is_file():
            return None
        return target

    def _serve_raw(self, rel: str):
        target = self._resolve_raw(rel)
        if target is None:
            return self._send_error_json(404, "文件不存在")
        try:
            size = target.stat().st_size
        except OSError:
            return self._send_error_json(404, "文件不存在")
        mime = _mime_for(target)
        range_header = self.headers.get("Range")
        extra = {
            "Cache-Control": "no-store",
            "Accept-Ranges": "bytes",
        }
        start, end = 0, size - 1
        status = 200
        if range_header and range_header.startswith("bytes="):
            spec = range_header[6:].split(",")[0].strip()
            try:
                a, b = spec.split("-", 1)
                if a == "":
                    start = max(0, size - int(b))
                    end = size - 1
                else:
                    start = int(a)
                    end = int(b) if b else size - 1
                start = max(0, min(start, size - 1))
                end = max(start, min(end, size - 1))
                status = 206
                extra["Content-Range"] = f"bytes {start}-{end}/{size}"
            except Exception:  # noqa: BLE001
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        length = end - start + 1 if size else 0
        try:
            with target.open("rb") as fh:
                fh.seek(start)
                data = fh.read(length)
        except OSError:
            return self._send_error_json(404, "文件不存在")
        self._send_bytes(status, data, mime, extra)


def _port_is_free(port: int) -> bool:
    """Windows 的 SO_REUSEADDR 会允许多个 socket 绑定同一端口，所以先主动探测一下。"""
    import socket as socketlib

    probe = socketlib.socket(socketlib.AF_INET, socketlib.SOCK_STREAM)
    try:
        probe.settimeout(0.25)
        return probe.connect_ex(("127.0.0.1", port)) != 0
    except OSError:
        return True
    finally:
        probe.close()


def create_server(root: Path | str, port: int = 0,
                  initial_deck: str | None = None) -> tuple[EditorHTTPServer, str]:
    root = Path(root).expanduser().resolve()
    if not root.is_dir():
        raise decklib.DeckError(f"目录不存在：{root}")
    token = secrets.token_urlsafe(24)
    state = AppState(root, token)
    state.initial_deck = initial_deck
    if port:
        server = EditorHTTPServer(("127.0.0.1", port), state)
    else:
        # 优先 8765；被占用则让系统分配一个空闲端口
        server = None
        if _port_is_free(8765):
            try:
                server = EditorHTTPServer(("127.0.0.1", 8765), state)
            except OSError:
                server = None
        if server is None:
            server = EditorHTTPServer(("127.0.0.1", 0), state)
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    return server, url


def serve(root: Path | str, port: int = 0, open_browser: bool = True,
          initial_deck: str | None = None) -> None:
    server, url = create_server(root, port, initial_deck=initial_deck)
    state: AppState = server.state
    line = "=" * 64
    print(line)
    print(f"  HTML 演示编辑器  v{__version__}  ·  WPS 风格本地编辑器")
    print(f"  编辑目录：{state.root}")
    if initial_deck:
        shown = (state.root.name or str(state.root)) if initial_deck in (".", "") else initial_deck
        print(f"  直接打开：{shown}")
    admin_url = url.rstrip("/") + "/admin"
    print(f"  打开地址：{url}")
    print(f"  服务端管理台：{admin_url}  （仅本机可打开：管理用户 / 目录 / 操作日志）")
    print("  停止服务：Ctrl + C")
    if updaterlib.updater_enabled():
        print("  自动更新：每 3 分钟检查 GitHub Releases，有新版本会自动下载并重启")
    # 顺手把发现的演示列出来（只读，最多 10 条）
    kind_label = {"multi": "多文件工程", "single": "单文件离线版", "page": "单页 HTML"}
    try:
        found = decklib.discover_decks(state.root)
    except Exception:  # noqa: BLE001
        found = []
    if found:
        print(f"  发现 {len(found)} 份 HTML 演示：")
        for idx, d in enumerate(found[:10]):
            extra = " …" if idx == 9 and len(found) > 10 else ""
            print(f"    · [{kind_label.get(d['kind'], d['kind'])}] {d['title']}（{d['slideCount']} 页）{extra}")
    else:
        print("  提示：该目录下没有发现 HTML 演示；请在服务端管理台中添加 / 切换目录后重新扫描。")
    if state.collab.user_count() == 0:
        print("  还没有账号：请在本机打开「服务端管理台」创建管理员账号。")
    print(line)
    sys.stdout.flush()
    if open_browser:
        # 首次运行（还没有账号）→ 打开服务端管理台完成初始化；否则打开展示编辑器
        target = admin_url if state.collab.user_count() == 0 else url
        threading.Timer(0.6, lambda: webbrowser.open(target)).start()

    # 自动更新：仅打包后的 Windows exe 启用（源码运行不自动替换自身）
    update_service = None
    if updaterlib.updater_enabled():
        try:
            actual_port = server.server_address[1]
            update_service = updaterlib.UpdateService(
                state,
                lambda: updaterlib.build_restart_args(state, actual_port, open_browser),
                __version__,
                on_shutdown=server.shutdown,
            )
            update_service.start()
        except Exception as exc:  # noqa: BLE001
            print(f"[更新] 初始化自动更新失败：{exc}")

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\n正在关闭编辑器服务…")
    finally:
        if update_service is not None:
            update_service.stop()
        server.shutdown()
        server.server_close()
