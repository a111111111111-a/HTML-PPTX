"""HTML-PPTX 自动更新（Windows 打包版 exe 专用）。

流程：
1. 运行中的 exe 每 180 秒请求 GitHub ``releases`` 列表，按版本规则选出最新版本
   （数字核心大者更新；核心相同时 ``test`` < 无后缀 < ``beta``）；
2. 若该 tag 版本比当前新：下载 ``HTML-PPTX.exe``，并用同名 ``.sha256`` 资产校验；
3. 若浏览器端报告有未保存修改，则暂缓重启，等保存后（或页面关闭后）再继续；
4. 以“更新助手”模式启动下载好的新 exe：等旧进程完全退出 → 用新文件覆盖旧 exe →
   带上旧的扫描目录、端口、当前文稿重新启动，从而继承旧版本正在运行的路径。

只有 PyInstaller 冻结的 Windows exe 才会启动 ``UpdateService``；源码运行时不会自动替换。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

APP_REPO = "a111111111111-a/HTML-PPTX"
ASSET_NAME = "HTML-PPTX.exe"
CHECKSUM_NAME = "HTML-PPTX.exe.sha256"
API_RELEASES = f"https://api.github.com/repos/{APP_REPO}/releases?per_page=30"
USER_AGENT = "HTML-PPTX-updater/1.0"
CHECK_INTERVAL = 180.0        # 3 分钟
INITIAL_DELAY = 12.0          # 启动后稍作等待，避免刚打开就打断输入
DIRTY_WAIT_LIMIT = 300.0      # 有未保存修改时，本次等待保存的最长时间


def log(msg: str) -> None:
    try:
        print(f"[更新] {msg}", flush=True)
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------------------
# 版本比较
# ---------------------------------------------------------------------------


def _suffix_rank(suffix: str) -> int:
    """后缀等级：test(0) < 无后缀(1) < beta(2)。未识别的后缀按无后缀同级。"""
    s = (suffix or "").lower()
    if not s:
        return 1
    if s.startswith("test"):
        return 0
    if s.startswith("beta"):
        return 2
    return 1


def version_key(version: str) -> tuple:
    """把 ``v0.1.0`` / ``0.1.0.test`` / ``0.1.0.beta`` 这类版本名变成可比较的 key。

    规则：**数字大版本越后**——数字核心逐段比较（缺位补 0），数字更大的永远更新；
    数字核心相同时按后缀等级：``test`` < 无后缀 < ``beta``；
    同等级再按后缀字符串比较（例如 beta1 < beta2）。
    """
    s = str(version or "").strip()
    if s[:1] in ("v", "V"):
        s = s[1:]
    m = re.match(r"^(\d+(?:\.\d+)*)(?:[.\-+_]?(.*))?$", s)
    if not m:
        # 不认识的命名：放到最后，避免误更新
        return ((10**9,), 1, s.lower())
    nums = tuple(int(x) for x in m.group(1).split("."))
    numbers = nums + (0,) * (8 - len(nums)) if len(nums) < 8 else nums
    suffix = (m.group(2) or "").strip("._-+ ").lower()
    return (numbers, _suffix_rank(suffix), suffix)


_VERSION_RE = re.compile(r"^[vV]?(\d+(?:\.\d+)*)(?:[.\-+_]?(.*))?$")


def is_version_like(version: str) -> bool:
    return bool(_VERSION_RE.match(str(version or "").strip()))


def is_newer(candidate: str, current: str) -> bool:
    if not is_version_like(candidate):
        return False
    if not is_version_like(current):
        return True
    return version_key(candidate) > version_key(current)


def select_asset(release: dict, name: str = ASSET_NAME) -> dict | None:
    """在 release.assets 里找 HTML-PPTX.exe（不区分大小写）。"""
    for asset in release.get("assets") or []:
        if str(asset.get("name") or "").lower() == name.lower():
            return asset
    return None


def find_checksum_asset(release: dict) -> dict | None:
    for asset in release.get("assets") or []:
        n = str(asset.get("name") or "").lower()
        if n.endswith(".sha256"):
            return asset
    return None


def parse_checksum(text: str) -> str | None:
    m = re.search(r"\b([0-9a-fA-F]{64})\b", str(text or ""))
    return m.group(1).lower() if m else None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def updater_enabled() -> bool:
    """只有冻结的 Windows exe 才启用自动更新（源码运行绝不替换自己）。"""
    return sys.platform == "win32" and bool(getattr(sys, "frozen", False))


def build_restart_args(state, port: int, open_browser: bool) -> list[str]:
    """更新后重新启动用的命令行：继承当前扫描目录、实际端口、当前打开的文稿。"""
    args = [str(getattr(state, "root", "") or "."), "--port", str(int(port))]
    if not open_browser:
        args.append("--no-browser")
    last = getattr(state, "last_deck", None)
    if last:
        args += ["--open-deck", str(last)]
    return args


# ---------------------------------------------------------------------------
# 更新助手（由下载好的新 exe 以 ``--apply-update <plan.json>`` 模式运行）
# ---------------------------------------------------------------------------


def _apply_log(msg: str) -> None:
    try:
        path = Path(tempfile.gettempdir()) / "html-pptx-updater.log"
        with open(path, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")
    except Exception:  # noqa: BLE001
        pass


def _wait_process_exit(pid: int, timeout: float = 30.0) -> bool:
    """等指定 PID 退出（Windows 用 WaitForSingleObject；其它平台轮询）。"""
    if not pid or pid <= 0:
        return True
    if os.name == "nt":
        try:
            import ctypes

            k32 = ctypes.windll.kernel32
            k32.OpenProcess.restype = ctypes.c_void_p
            k32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
            k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
            k32.WaitForSingleObject.restype = ctypes.c_ulong
            k32.CloseHandle.argtypes = [ctypes.c_void_p]

            SYNCHRONIZE = 0x00100000
            handle = k32.OpenProcess(SYNCHRONIZE, False, int(pid))
            if not handle:
                return True  # 已经不存在
            try:
                k32.WaitForSingleObject(handle, int(timeout * 1000))
            finally:
                k32.CloseHandle(handle)
            return True
        except Exception:  # noqa: BLE001
            pass
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except OSError:
            return True
        time.sleep(0.2)
    return False


def run_apply_update(argv: list[str]) -> int:
    """更新助手入口：``argv == ['--apply-update', '<plan.json>']``。"""
    if len(argv) < 2:
        return 2
    plan_path = Path(argv[1])
    try:
        plan = json.loads(plan_path.read_text(encoding="utf-8"))
        pid = int(plan.get("pid") or 0)
        parent_pid = int(plan.get("parent_pid") or 0)
        exe = Path(plan["exe"])
        new_exe = Path(plan["new_exe"])
        args = list(plan.get("args") or [])
        cwd = str(plan.get("cwd") or exe.parent)
    except Exception as exc:  # noqa: BLE001
        _apply_log(f"apply-update: bad plan: {exc!r}")
        return 2

    _apply_log(f"apply-update start: old pid={pid} parent={parent_pid} -> new {new_exe} ({plan.get('tag', '')})")
    if not new_exe.is_file():
        _apply_log("apply-update: new exe missing")
        return 1

    # 1) 等旧进程（以及 PyInstaller onefile 的 bootloader 父进程）彻底退出
    ok1 = _wait_process_exit(pid, 30.0)
    ok2 = True
    if parent_pid and parent_pid != os.getpid():
        ok2 = _wait_process_exit(parent_pid, 20.0)
    _apply_log(f"apply-update: waits done old={ok1} parent={ok2}")

    # 2) 把新 exe 复制到旧 exe 同目录（同卷）再原子覆盖
    staged = exe.with_name(exe.name + ".update-new")
    for attempt in range(60):
        try:
            shutil.copyfile(new_exe, staged)
            break
        except OSError as exc:
            _apply_log(f"apply-update: copy to staging failed (try {attempt}): {exc!r}")
            time.sleep(0.25)
    else:
        return 1

    for attempt in range(240):  # 最多约 60 秒
        try:
            os.replace(str(staged), str(exe))
            _apply_log(f"apply-update: replaced {exe}")
            break
        except OSError as exc:
            if attempt % 20 == 0:
                _apply_log(f"apply-update: replace retry {attempt}: {exc!r}")
            time.sleep(0.25)
    else:
        _apply_log("apply-update: replace failed after retries")
        return 1

    # 3) 用同样的参数 / 工作目录启动新版本
    try:
        creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
        subprocess.Popen([str(exe)] + args, cwd=cwd if os.path.isdir(cwd) else str(exe.parent),
                         close_fds=True, creationflags=creationflags)
        _apply_log(f"apply-update: started new exe with args={args!r} cwd={cwd!r}")
    except Exception as exc:  # noqa: BLE001
        _apply_log(f"apply-update: spawn failed: {exc!r}")
        return 1

    try:
        plan_path.unlink(missing_ok=True)
    except OSError:
        pass
    return 0


# ---------------------------------------------------------------------------
# 后台更新服务
# ---------------------------------------------------------------------------


class UpdateService:
    def __init__(self, state, restart_args_fn, current_version: str, on_shutdown,
                 env: dict | None = None):
        env = env if env is not None else os.environ
        self.state = state
        self.restart_args_fn = restart_args_fn
        self.current_version = current_version
        self.on_shutdown = on_shutdown
        self.interval = _float_env(env, "PPT_EDITOR_UPDATE_INTERVAL", CHECK_INTERVAL)
        self.initial_delay = _float_env(env, "PPT_EDITOR_UPDATE_INITIAL_DELAY", INITIAL_DELAY)
        self.api_url = env.get("PPT_EDITOR_UPDATE_URL") or API_RELEASES
        self.enabled = env.get("PPT_EDITOR_UPDATE_DISABLE", "").lower() not in ("1", "true", "yes")
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._etag: str | None = None
        self._pending: dict | None = None
        self._status = {
            "current": current_version, "state": "idle", "latest": None,
            "message": "等待检查更新", "interval": self.interval,
        }
        self._sync_state()

    # 状态同步给 /api/update，方便界面或调试查看
    def _sync_state(self) -> None:
        try:
            self.state.update_status = dict(self._status)
        except Exception:  # noqa: BLE001
            pass

    def _set_status(self, state: str, **kw) -> None:
        self._status.update(kw)
        self._status["state"] = state
        self._sync_state()

    def start(self) -> None:
        if not self.enabled:
            return
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run, name="html-pptx-updater", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    # -- 后台循环 ---------------------------------------------------------
    def _run(self) -> None:
        if self._stop.wait(self.initial_delay):
            return
        while not self._stop.is_set():
            try:
                self._tick()
            except Exception as exc:  # noqa: BLE001
                log(f"检查更新失败：{exc!r}")
                self._set_status("error", message=f"检查更新失败：{exc}")
            if self._stop.wait(self.interval):
                break

    def _tick(self) -> None:
        if self._pending is None:
            self._set_status("checking", message="正在检查更新…")
            release = self._fetch_release()
            if not release:
                self._set_status("idle", message="暂无可用更新")
                return
            tag = str(release.get("tag_name") or release.get("name") or "")
            if not tag or not is_newer(tag, self.current_version):
                self._set_status("idle", latest=tag or None, message="已是最新版本")
                return
            asset = select_asset(release)
            if not asset:
                self._set_status("error", latest=tag, message="新版本里没有 HTML-PPTX.exe 资产")
                return
            self._set_status("downloading", latest=tag, message=f"发现新版本 {tag}，正在下载…")
            log(f"发现新版本 {tag}（当前 {self.current_version}），下载 {asset.get('name')}"
                f"（{asset.get('size', '?')} 字节）")
            try:
                dest = self._download_release(release, asset, tag)
            except Exception as exc:  # noqa: BLE001
                log(f"下载 / 校验失败：{exc}")
                self._set_status("error", latest=tag, message=f"下载或校验失败：{exc}")
                return
            self._pending = {"tag": tag, "path": str(dest)}
            self._set_status("ready", latest=tag, message=f"新版本 {tag} 已下载并校验，准备重启…")
            log(f"新版本 {tag} 已下载并通过校验：{dest}")

        tag = self._pending["tag"]
        if bool(getattr(self.state, "client_dirty", False)):
            self._set_status("ready", latest=tag,
                             message="有未保存的修改，等待保存（或关闭页面）后自动重启更新")
        if not self._wait_safe():
            self._set_status("ready", latest=tag,
                             message="有未保存的修改，等待保存（或关闭页面）后自动重启更新")
            log("检测到浏览器里有未保存的修改，暂缓重启；保存或关闭页面后会自动继续更新")
            return
        self._handoff()

    # -- GitHub API -------------------------------------------------------
    def _fetch_release(self):
        """读取 releases 列表，按版本规则选出“最新的更新版本”。

        不用 /releases/latest：GitHub 的 latest 会排除 prerelease，而本项目的版本顺序是
        数字核心大者更新；核心相同时 test < 无后缀 < beta。因此这里取出所有非草稿发布，
        用 version_key 自己挑出最大版本（这样 beta 即使标成 prerelease 也会被看到）。
        """
        headers = {"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"}
        if self._etag:
            headers["If-None-Match"] = self._etag
        req = urllib.request.Request(self.api_url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                self._etag = r.headers.get("ETag") or self._etag
                data = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (304, 404):
                return None
            raise RuntimeError(f"GitHub API HTTP {e.code}") from e
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise RuntimeError(f"无法连接 GitHub：{exc}") from exc
        if isinstance(data, dict):  # 兼容自定义 URL 返回单个 release 对象（测试）
            return None if data.get("draft") else data
        if isinstance(data, list):
            candidates = [
                r for r in data
                if isinstance(r, dict) and not r.get("draft")
                and is_version_like(str(r.get("tag_name") or ""))
            ]
            if not candidates:
                return None
            return max(candidates, key=lambda r: version_key(str(r.get("tag_name") or "")))
        return None

    # -- 下载 / 校验 ------------------------------------------------------
    def _download_release(self, release: dict, asset: dict, tag: str) -> Path:
        url = asset.get("browser_download_url") or asset.get("url")
        if not url:
            raise RuntimeError("资产缺少下载地址")
        safe_tag = re.sub(r"[^A-Za-z0-9._-]", "_", tag) or "latest"
        dest = Path(tempfile.gettempdir()) / f"HTML-PPTX-update-{safe_tag}.exe"
        part = dest.with_name(dest.name + ".part")
        try:
            self._download_to(url, part)
            expected_size = asset.get("size")
            if expected_size and part.stat().st_size != int(expected_size):
                raise RuntimeError("下载大小与 Release 资产不一致")
            checksum_asset = find_checksum_asset(release)
            expected_sha = None
            if checksum_asset:
                curl = checksum_asset.get("browser_download_url") or checksum_asset.get("url")
                if curl:
                    expected_sha = parse_checksum(self._fetch_text(curl))
            if expected_sha:
                actual = sha256_file(part)
                if actual != expected_sha:
                    raise RuntimeError("SHA-256 校验不匹配")
            else:
                with open(part, "rb") as f:
                    if f.read(2) != b"MZ":
                        raise RuntimeError("下载的文件不是有效的 Windows 可执行文件")
            os.replace(str(part), str(dest))
            return dest
        except Exception:
            try:
                part.unlink(missing_ok=True)
            except OSError:
                pass
            raise

    @staticmethod
    def _download_to(url: str, dest: Path) -> None:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
            shutil.copyfileobj(r, f, 1024 * 256)

    @staticmethod
    def _fetch_text(url: str) -> str:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read(1024 * 64).decode("utf-8", "replace")

    # -- 安全重启 / 交接 -------------------------------------------------
    def _wait_safe(self, timeout: float = DIRTY_WAIT_LIMIT) -> bool:
        """如果浏览器报告有未保存修改，就等它保存（或页面失联）后再重启。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self._stop.is_set():
                return False
            if not bool(getattr(self.state, "client_dirty", False)):
                return True
            hb = float(getattr(self.state, "client_heartbeat", 0.0) or 0.0)
            if hb and (time.time() - hb) > 120.0:
                return True  # 页面已关闭 / 失联，不再等待
            time.sleep(1.0)
        return False

    def _handoff(self) -> None:
        tag = self._pending["tag"]
        new_exe = Path(self._pending["path"])
        exe = Path(sys.executable)
        try:
            args = list(self.restart_args_fn())
        except Exception:  # noqa: BLE001
            args = []
        plan = {
            "pid": os.getpid(),
            "parent_pid": os.getppid() if getattr(sys, "frozen", False) else 0,
            "exe": str(exe),
            "new_exe": str(new_exe),
            "args": args,
            "cwd": os.getcwd(),
            "tag": tag,
        }
        plan_path = Path(tempfile.gettempdir()) / f"html-pptx-update-plan-{os.getpid()}.json"
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        helper_log = Path(tempfile.gettempdir()) / "html-pptx-update-helper.log"
        try:
            with open(helper_log, "ab") as lf:
                subprocess.Popen([str(new_exe), "--apply-update", str(plan_path)],
                                 close_fds=True, creationflags=flags,
                                 stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT)
        except Exception as exc:  # noqa: BLE001
            log(f"启动更新助手失败：{exc!r}")
            self._set_status("error", latest=tag, message=f"启动更新助手失败：{exc}")
            return
        self._set_status("restarting", latest=tag, message=f"正在重启并覆盖旧版本（{tag}）…")
        log(f"已启动更新助手，即将重启并更新到 {tag}…")
        self._stop.set()
        try:
            self.on_shutdown()
        except Exception as exc:  # noqa: BLE001
            log(f"关闭旧服务失败：{exc!r}")


def _float_env(env: dict, name: str, default: float) -> float:
    try:
        v = float(env.get(name, default))
        return v if v > 0 else default
    except (TypeError, ValueError):
        return default
