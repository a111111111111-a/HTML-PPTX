"""协作数据层：账号 / 会话 / 操作日志 / 讨论区 / 批注与备注。

所有数据保存在启动目录下的 ``.html-ppt-editor/``（隐藏目录，不会被演示扫描器当成文稿）：

- ``users.json``       账号（PBKDF2-HMAC-SHA256 密码哈希，不存明文）
- ``sessions.json``    登录会话（HttpOnly Cookie 的随机 token）
- ``audit.log``        操作日志（每行一条 JSON：时间 / 账号 / 动作 / 详情）
- ``collab.json``      讨论区消息 + 批注/备注（按 deck 分组）

批注 / 备注 / 讨论**不写入幻灯片 HTML**，所以放映（原演示外壳）时不会显示。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from pathlib import Path

DATA_DIRNAME = ".html-ppt-editor"
SESSION_COOKIE = "html_ppt_sid"
SESSION_TTL = 30 * 24 * 3600          # 30 天
PBKDF2_ITERATIONS = 200_000
MIN_PASSWORD_LEN = 4
MAX_TEXT_LEN = 4000


class CollabError(Exception):
    """用户可读的协作数据错误。"""


def _iso(ts_ms: int | None = None) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime((ts_ms or int(time.time() * 1000)) / 1000))


def _atomic_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def _load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _hash_password(password: str, salt_hex: str, iterations: int) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations
    ).hex()


def validate_username(username: str) -> str:
    u = str(username or "").strip()
    if not (2 <= len(u) <= 32):
        raise CollabError("用户名长度需要在 2–32 个字符之间")
    if any(ch.isspace() for ch in u) or any(ch in u for ch in "/\\<>\"'"):
        raise CollabError("用户名不能包含空格或 / \\ < > \" ' 等字符")
    return u


def validate_password(password: str) -> str:
    p = str(password or "")
    if len(p) < MIN_PASSWORD_LEN:
        raise CollabError(f"密码至少需要 {MIN_PASSWORD_LEN} 个字符")
    if len(p) > 200:
        raise CollabError("密码太长了")
    return p


def public_user(user: dict) -> dict:
    return {
        "username": user.get("username", ""),
        "display_name": user.get("display_name") or user.get("username", ""),
        "role": user.get("role", "user"),
        "created_at": user.get("created_at"),
        "created_by": user.get("created_by", ""),
    }


class CollabStore:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.users: dict[str, dict] = {}
        self.sessions: dict[str, dict] = {}
        self.discussions: dict[str, list] = {}
        self.annotations: dict[str, list] = {}
        self._load()

    # -- persistence ------------------------------------------------------
    def _load(self) -> None:
        with self.lock:
            users = _load_json(self.dir / "users.json", {})
            self.users = {}
            for u in users.get("users", []):
                if isinstance(u, dict) and u.get("username"):
                    self.users[str(u["username"])] = u
            now = time.time()
            sess = _load_json(self.dir / "sessions.json", {})
            self.sessions = {
                k: v for k, v in (sess or {}).items()
                if isinstance(v, dict) and float(v.get("expires", 0)) > now
            }
            collab = _load_json(self.dir / "collab.json", {})
            self.discussions = dict(collab.get("discussions") or {})
            self.annotations = dict(collab.get("annotations") or {})
            # 清理已不存在账号的会话
            self.sessions = {k: v for k, v in self.sessions.items() if v.get("username") in self.users}

    def _save_users(self) -> None:
        _atomic_json(self.dir / "users.json", {"users": list(self.users.values())})

    def _save_sessions(self) -> None:
        _atomic_json(self.dir / "sessions.json", self.sessions)

    def _save_collab(self) -> None:
        _atomic_json(self.dir / "collab.json",
                     {"discussions": self.discussions, "annotations": self.annotations})

    # -- users ------------------------------------------------------------
    def user_count(self) -> int:
        with self.lock:
            return len(self.users)

    def list_users(self) -> list[dict]:
        with self.lock:
            return [public_user(u) for u in sorted(self.users.values(), key=lambda x: x.get("created_at", 0))]

    def get_user(self, username: str) -> dict | None:
        with self.lock:
            u = self.users.get(username)
            return dict(u) if u else None

    def create_user(self, username: str, password: str, display_name: str = "",
                    role: str = "user", actor: str = "") -> dict:
        username = validate_username(username)
        password = validate_password(password)
        role = "admin" if role == "admin" else "user"
        display = (display_name or username).strip()[:40] or username
        with self.lock:
            if username in self.users:
                raise CollabError(f"账号已存在：{username}")
            salt = secrets.token_hex(16)
            user = {
                "username": username,
                "display_name": display,
                "role": role,
                "salt": salt,
                "hash": _hash_password(password, salt, PBKDF2_ITERATIONS),
                "iterations": PBKDF2_ITERATIONS,
                "created_at": int(time.time() * 1000),
                "created_by": actor,
            }
            self.users[username] = user
            self._save_users()
            return user

    def verify_user(self, username: str, password: str) -> dict | None:
        with self.lock:
            u = self.users.get(str(username or "").strip())
            if not u:
                return None
            try:
                calc = _hash_password(str(password or ""), u["salt"], int(u.get("iterations") or PBKDF2_ITERATIONS))
            except Exception:  # noqa: BLE001
                return None
            if hmac.compare_digest(calc, u.get("hash", "")):
                return u
            return None

    def set_password(self, username: str, password: str) -> None:
        password = validate_password(password)
        with self.lock:
            u = self.users.get(username)
            if not u:
                raise CollabError("账号不存在")
            salt = secrets.token_hex(16)
            u["salt"] = salt
            u["hash"] = _hash_password(password, salt, PBKDF2_ITERATIONS)
            u["iterations"] = PBKDF2_ITERATIONS
            self._save_users()
            # 修改密码后让该账号其他会话失效
            self.sessions = {k: v for k, v in self.sessions.items() if v.get("username") != username}
            self._save_sessions()

    def delete_user(self, username: str) -> None:
        with self.lock:
            if username not in self.users:
                raise CollabError("账号不存在")
            del self.users[username]
            self.sessions = {k: v for k, v in self.sessions.items() if v.get("username") != username}
            self._save_users()
            self._save_sessions()

    def admin_count(self) -> int:
        with self.lock:
            return sum(1 for u in self.users.values() if u.get("role") == "admin")

    # -- sessions ---------------------------------------------------------
    def create_session(self, username: str) -> str:
        token = secrets.token_urlsafe(32)
        with self.lock:
            self.sessions[token] = {
                "username": username,
                "created": time.time(),
                "expires": time.time() + SESSION_TTL,
            }
            self._save_sessions()
        return token

    def get_session_user(self, token: str | None) -> dict | None:
        if not token:
            return None
        with self.lock:
            sess = self.sessions.get(token)
            if not sess:
                return None
            if float(sess.get("expires", 0)) <= time.time():
                self.sessions.pop(token, None)
                self._save_sessions()
                return None
            u = self.users.get(sess.get("username", ""))
            return public_user(u) if u else None

    def delete_session(self, token: str | None) -> None:
        if not token:
            return
        with self.lock:
            if token in self.sessions:
                self.sessions.pop(token, None)
                self._save_sessions()

    # -- audit ------------------------------------------------------------
    def audit(self, action: str, username: str = "", detail=None) -> None:
        """追加一条操作日志（JSONL，audit.log）。"""
        entry = {
            "ts": int(time.time() * 1000),
            "time": _iso(),
            "action": str(action),
            "user": str(username or ""),
            "detail": detail if detail is not None else {},
        }
        line = json.dumps(entry, ensure_ascii=False, default=str)
        with self.lock:
            try:
                self.dir.mkdir(parents=True, exist_ok=True)
                with open(self.dir / "audit.log", "a", encoding="utf-8") as f:
                    f.write(line + "\n")
            except OSError:
                pass

    def recent_audit(self, limit: int = 100) -> list[dict]:
        path = self.dir / "audit.log"
        if not path.is_file():
            return []
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return []
        out = []
        for line in lines[-max(1, min(int(limit), 1000)):]:
            try:
                out.append(json.loads(line))
            except ValueError:
                continue
        return out

    # -- discussions ------------------------------------------------------
    def list_discussions(self, deck: str) -> list[dict]:
        with self.lock:
            return list(self.discussions.get(deck, []))

    def add_discussion(self, deck: str, text: str, user: dict, slide: int | None = None) -> dict:
        t = str(text or "").strip()
        if not t:
            raise CollabError("讨论内容不能为空")
        if len(t) > MAX_TEXT_LEN:
            raise CollabError(f"讨论内容最多 {MAX_TEXT_LEN} 字")
        item = {
            "id": secrets.token_hex(8),
            "username": user.get("username", ""),
            "display_name": user.get("display_name") or user.get("username", ""),
            "text": t,
            "slide": int(slide) if isinstance(slide, (int, float)) or (isinstance(slide, str) and slide.isdigit()) else None,
            "created_at": int(time.time() * 1000),
            "time": _iso(),
        }
        with self.lock:
            self.discussions.setdefault(deck, []).append(item)
            self._save_collab()
        return item

    def delete_discussion(self, deck: str, item_id: str, user: dict) -> bool:
        with self.lock:
            items = self.discussions.get(deck, [])
            for i, it in enumerate(items):
                if it.get("id") == item_id:
                    if it.get("username") != user.get("username") and user.get("role") != "admin":
                        raise CollabError("只能删除自己发表的内容")
                    items.pop(i)
                    self._save_collab()
                    return True
            return False

    # -- annotations / notes ---------------------------------------------
    def list_annotations(self, deck: str) -> list[dict]:
        with self.lock:
            return list(self.annotations.get(deck, []))

    def add_annotation(self, deck: str, slide: int, kind: str, text: str, user: dict,
                       anchor: dict | None = None) -> dict:
        t = str(text or "").strip()
        if not t:
            raise CollabError("批注 / 备注内容不能为空")
        if len(t) > MAX_TEXT_LEN:
            raise CollabError(f"内容最多 {MAX_TEXT_LEN} 字")
        kind = "note" if kind == "note" else "comment"
        item = {
            "id": secrets.token_hex(8),
            "kind": kind,
            "slide": int(slide),
            "username": user.get("username", ""),
            "display_name": user.get("display_name") or user.get("username", ""),
            "text": t,
            "anchor": anchor if isinstance(anchor, dict) else None,
            "created_at": int(time.time() * 1000),
            "time": _iso(),
        }
        with self.lock:
            self.annotations.setdefault(deck, []).append(item)
            self._save_collab()
        return item

    def delete_annotation(self, deck: str, item_id: str, user: dict) -> bool:
        with self.lock:
            items = self.annotations.get(deck, [])
            for i, it in enumerate(items):
                if it.get("id") == item_id:
                    if it.get("username") != user.get("username") and user.get("role") != "admin":
                        raise CollabError("只能删除自己创建的批注 / 备注")
                    items.pop(i)
                    self._save_collab()
                    return True
            return False
