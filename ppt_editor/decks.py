"""HTML 演示（PPT）文档的解析、发现与保存。

支持三种文稿形态（均从参考目录 ``C:\\Users\\Lenovo\\Desktop\\1`` 的结构提炼而来）：

``multi``
    多文件工程：``index.html``（含 ``window.DECK_MANIFEST = [...]``）
    + ``slides/*.html`` + ``shared/*.css``。例如 ``deck-3k/``。

``single``
    单文件离线版：一个 HTML 里内嵌 ``window.EMBEDDED_SLIDES = [...]``、
    ``window.SHARED_CSS = "..."`` 与 ``window.DECK_MANIFEST = [...]``。
    例如 ``初二十五班2026-2027元旦晚会_3K离线版.html``。

``page``
    普通单页 HTML（没有演示外壳），按一页幻灯片打开。

本模块只使用 Python 标准库，可在 Windows / macOS / Linux 下运行。
"""

from __future__ import annotations

import ast
import html as html_module
import json
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any

BACKUP_DIRNAME = ".ppt-editor-backups"
FORBIDDEN_DIRS = {".git", "node_modules", "__pycache__", BACKUP_DIRNAME}
EDITOR_MARKER = "html-ppt-editor-shell"
DEFAULT_WIDTH = 1920
DEFAULT_HEIGHT = 1080
MAX_BACKUPS = 24
CLOSE_BRACKETS = {"[": "]", "{": "}"}


class DeckError(Exception):
    """用户可读的文稿错误。"""


class DeckNotFound(DeckError):
    """文稿不存在。"""


# ---------------------------------------------------------------------------
# JS 字面量扫描（只处理演示文稿里常见的数组 / 对象 / 字符串）
# ---------------------------------------------------------------------------


def _scan_string(text: str, start: int) -> int:
    """返回从 text[start] 开始（必须为引号）的字符串字面量的结束下标（不含）。"""
    quote = text[start]
    j = start + 1
    n = len(text)
    while j < n:
        ch = text[j]
        if ch == "\\":
            j += 2
            continue
        if ch == quote:
            return j + 1
        j += 1
    raise DeckError("字符串字面量没有闭合")


def _scan_bracket(text: str, start: int) -> int:
    """返回从 text[start] 开始（必须为 [ 或 {）的括号配对的结束下标（不含）。"""
    opener = text[start]
    closer = CLOSE_BRACKETS[opener]
    depth = 0
    j = start
    n = len(text)
    while j < n:
        ch = text[j]
        if ch in "\"'`":
            j = _scan_string(text, j)
            continue
        if ch == opener:
            depth += 1
        elif ch == closer:
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    raise DeckError("数组/对象字面量没有闭合")


def _assignment_span(text: str, name: str) -> tuple[int, int, int] | None:
    """查找 ``window.<name> = <literal>``，返回 (语句起点, 值起点, 值终点)。"""
    pattern = re.compile(r"window\s*\.\s*" + re.escape(name) + r"\s*=\s*")
    for m in pattern.finditer(text):
        i = m.end()
        if i >= len(text):
            continue
        ch = text[i]
        try:
            if ch in "[{":
                end = _scan_bracket(text, i)
            elif ch in "\"'":
                end = _scan_string(text, i)
            else:
                continue
        except DeckError:
            continue
        return m.start(), i, end
    return None


def _js_string_to_value(raw: str) -> str:
    """把单引号 JS 字符串字面量转成 Python 字符串。"""
    try:
        val = ast.literal_eval(raw)
        if isinstance(val, str):
            return val
    except Exception:
        pass
    # 回退：去掉引号，处理常见转义
    inner = raw[1:-1]
    inner = inner.replace("\\'", "'").replace('\\"', '"')
    try:
        return json.loads('"' + inner.replace('\\', '\\\\').replace('"', '\\"') + '"')
    except Exception:
        return inner


def _loose_to_json(src: str) -> str:
    """把宽松的 JS 对象/数组字面量（未加引号的 key、单引号、尾逗号、注释）转成 JSON。"""
    out: list[str] = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            j = src.find("\n", i)
            i = n if j < 0 else j
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            j = src.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if ch in "\"'":
            j = _scan_string(src, i)
            raw = src[i:j]
            if ch == "'":
                val = _js_string_to_value(raw)
                out.append(json.dumps(val, ensure_ascii=False))
            else:
                out.append(raw)
            i = j
            continue
        if ch.isalpha() or ch in "_$":
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "_$"):
                j += 1
            word = src[i:j]
            if word in ("true", "false", "null"):
                out.append(word)
            elif word in ("undefined", "NaN"):
                out.append("null")
            else:
                k = j
                while k < n and src[k] in " \t\r\n":
                    k += 1
                if k < n and src[k] == ":":
                    out.append(json.dumps(word))
                else:
                    # 未知标识符：当作字符串（避免整份 manifest 解析失败）
                    out.append(json.dumps(word))
            i = j
            continue
        if ch == ",":
            k = i + 1
            while k < n and src[k] in " \t\r\n":
                k += 1
            if k < n and src[k] in "]}":
                i += 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def _parse_loose_literal(literal: str) -> Any:
    try:
        return json.loads(literal)
    except json.JSONDecodeError:
        pass
    return json.loads(_loose_to_json(literal))


# ---------------------------------------------------------------------------
# 解析
# ---------------------------------------------------------------------------


def parse_manifest(text: str) -> list[dict[str, str]]:
    """读取外壳 HTML 中的 ``window.DECK_MANIFEST``，返回 [{file,label}]。"""
    span = _assignment_span(text, "DECK_MANIFEST")
    if not span:
        raise DeckError("找不到 window.DECK_MANIFEST 清单")
    literal = text[span[1]:span[2]]
    try:
        data = _parse_loose_literal(literal)
    except Exception as exc:  # noqa: BLE001
        raise DeckError(f"无法解析 DECK_MANIFEST：{exc}") from exc
    if not isinstance(data, list):
        raise DeckError("DECK_MANIFEST 不是数组")
    entries: list[dict[str, str]] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        file_name = str(item.get("file", "") or "").strip().replace("\\", "/")
        label = str(item.get("label", "") or "").strip()
        if not file_name:
            continue
        if not label:
            label = Path(file_name).stem
        entries.append({"file": file_name, "label": label})
    return entries


def extract_embedded_slides(text: str) -> list[str]:
    """读取单文件外壳中的 ``window.EMBEDDED_SLIDES``（字符串数组）。"""
    span = _assignment_span(text, "EMBEDDED_SLIDES")
    if not span:
        raise DeckError("找不到 window.EMBEDDED_SLIDES")
    literal = text[span[1]:span[2]]
    try:
        data = json.loads(literal)
    except Exception as exc:  # noqa: BLE001
        raise DeckError(f"无法解析 EMBEDDED_SLIDES：{exc}") from exc
    if not isinstance(data, list) or not all(isinstance(x, str) for x in data):
        raise DeckError("EMBEDDED_SLIDES 不是字符串数组")
    return list(data)


def extract_shared_css(text: str) -> str:
    """读取单文件外壳中的 ``window.SHARED_CSS``（可能不存在 → 空串）。"""
    span = _assignment_span(text, "SHARED_CSS")
    if not span:
        return ""
    raw = text[span[1]:span[2]]
    if raw.startswith("'"):
        return _js_string_to_value(raw)
    try:
        value = json.loads(raw)
    except Exception:  # noqa: BLE001
        return ""
    return value if isinstance(value, str) else ""


def extract_title(text: str, fallback: str = "") -> str:
    m = re.search(r"<title[^>]*>([\s\S]*?)</title>", text, re.IGNORECASE)
    if not m:
        return fallback
    title = html_module.unescape(m.group(1))
    title = re.sub(r"\s+", " ", title).strip()
    return title or fallback


def detect_size(text: str) -> tuple[int, int]:
    """从外壳脚本里探测画布尺寸。"""
    m = re.search(r"DECK_WIDTH\s*=\s*(\d+)", text)
    n = re.search(r"DECK_HEIGHT\s*=\s*(\d+)", text)
    if m and n:
        return int(m.group(1)), int(n.group(1))
    m = re.search(r"\bW\s*=\s*(\d+)\s*,\s*H\s*=\s*(\d+)", text)
    if m:
        return int(m.group(1)), int(m.group(2))
    m = re.search(r"\bW\s*=\s*(\d+)\b[^;\n]{0,60}?\bH\s*=\s*(\d+)", text)
    if m:
        return int(m.group(1)), int(m.group(2))
    return DEFAULT_WIDTH, DEFAULT_HEIGHT


# ---------------------------------------------------------------------------
# 路径辅助
# ---------------------------------------------------------------------------


def _is_under(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return path.read_text(encoding="utf-8-sig", errors="replace")


def _normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


# ---------------------------------------------------------------------------
# 发现
# ---------------------------------------------------------------------------


def _walk_html(root: Path):
    root = root.resolve()
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [
            d for d in sorted(dirnames) if not d.startswith(".") and d not in FORBIDDEN_DIRS
        ]
        for name in sorted(filenames):
            if name.lower().endswith((".html", ".htm")):
                yield Path(dirpath) / name


def _dir_stats(path: Path) -> tuple[int, int]:
    """目录总大小与最近修改时间（毫秒时间戳）。"""
    size = 0
    mtime = 0.0
    try:
        for f in path.rglob("*"):
            try:
                if f.is_file():
                    st = f.stat()
                    size += st.st_size
                    if st.st_mtime > mtime:
                        mtime = st.st_mtime
            except OSError:
                continue
    except OSError:
        pass
    return size, int(mtime * 1000)


def _summary(root: Path, deck_id: str, kind: str, path: Path, title: str,
             width: int, height: int, count: int,
             size: int | None = None, modified: int | None = None) -> dict[str, Any]:
    try:
        st = path.stat()
        if size is None:
            size = st.st_size
        if modified is None:
            modified = int(st.st_mtime * 1000)
    except OSError:
        size = 0
        modified = 0
    name = path.name
    return {
        "id": deck_id,
        "kind": kind,
        "name": name,
        "title": title or name,
        "slideCount": count,
        "width": width,
        "height": height,
        "size": size,
        "modified": modified,
    }


def discover_decks(root: Path | str) -> list[dict[str, Any]]:
    """扫描目录（深度不限，自动跳过隐藏目录/依赖目录）下的所有 HTML 演示文稿。"""
    root = Path(root).resolve()
    if not root.is_dir():
        return []
    all_html = list(_walk_html(root))
    claimed: set[Path] = set()
    out: list[dict[str, Any]] = []

    # 1) 多文件工程：含 index.html + slides/ + DECK_MANIFEST
    for p in all_html:
        if p.name.lower() != "index.html":
            continue
        d = p.parent
        slides_dir = d / "slides"
        if not slides_dir.is_dir():
            continue
        try:
            text = _read(p)
        except OSError:
            continue
        if EDITOR_MARKER in text or "DECK_MANIFEST" not in text:
            continue
        try:
            manifest = parse_manifest(text)
        except DeckError:
            continue
        if not manifest:
            continue
        valid = []
        for e in manifest:
            target = (d / e["file"]).resolve()
            if _is_under(target, slides_dir) and target.is_file():
                valid.append(e)
        if not valid:
            continue
        claimed.add(p.resolve())
        for f in slides_dir.rglob("*.html"):
            claimed.add(f.resolve())
        width, height = detect_size(text)
        title = extract_title(text, d.name)
        deck_id = d.resolve().relative_to(root).as_posix()
        dir_size, dir_mtime = _dir_stats(d)
        out.append(_summary(root, deck_id, "multi", d, title, width, height, len(manifest),
                            size=dir_size, modified=dir_mtime))

    # 2) 其余 HTML：单文件离线版 / 普通单页
    for p in all_html:
        rp = p.resolve()
        if rp in claimed:
            continue
        try:
            text = _read(p)
        except OSError:
            continue
        if EDITOR_MARKER in text:
            continue
        title = extract_title(text, p.stem)
        width, height = detect_size(text)
        deck_id = rp.relative_to(root).as_posix()
        if "EMBEDDED_SLIDES" in text and "DECK_MANIFEST" in text:
            try:
                slides = extract_embedded_slides(text)
                manifest = parse_manifest(text)
            except DeckError:
                slides, manifest = [], []
            if slides:
                count = len(slides) or len(manifest)
                out.append(_summary(root, deck_id, "single", p, title, width, height, count))
                continue
        out.append(_summary(root, deck_id, "page", p, title, width, height, 1))

    order = {"multi": 0, "single": 1, "page": 2}
    out.sort(key=lambda d: (order.get(d["kind"], 9), d["title"].lower(), d["id"].lower()))
    return out


def deck_id_for_file(root: Path | str, file_path: Path | str) -> str | None:
    """给定扫描目录里的一个 HTML 文件，返回它对应的文稿 ID（多文件工程的入口 / 单文件 / 单页）。

    用户启动时直接输入 ``…/deck-3k/index.html`` 这类路径时，用它把文件变成「直接打开哪份文稿」。
    找不到（例如不是演示）时返回 None。
    """
    root = Path(root).resolve()
    target = Path(file_path).resolve()
    try:
        for d in discover_decks(root):
            if d["kind"] == "multi":
                entry = (root / d["id"] / "index.html").resolve()
                if entry == target:
                    return d["id"]
            elif (root / d["id"]).resolve() == target:
                return d["id"]
    except OSError:
        return None
    return None


# ---------------------------------------------------------------------------
# 读取整份文稿
# ---------------------------------------------------------------------------


def _classify(root: Path, deck_id: str) -> tuple[str, Path]:
    rel = str(deck_id).replace("\\", "/").strip("/")
    if not rel:
        raise DeckError("无效的文稿 ID")
    p = (root / rel).resolve()
    if not _is_under(p, root):
        raise DeckError("无效的文稿路径（必须在当前目录内）")
    if p.is_dir():
        if (p / "index.html").is_file():
            return "multi", p
        raise DeckNotFound(f"找不到文稿：{deck_id}")
    if p.is_file() and p.suffix.lower() in (".html", ".htm"):
        try:
            text = _read(p)
        except OSError as exc:
            raise DeckError(str(exc)) from exc
        if "EMBEDDED_SLIDES" in text and "DECK_MANIFEST" in text:
            try:
                if extract_embedded_slides(text):
                    return "single", p
            except DeckError:
                pass
        return "page", p
    raise DeckNotFound(f"找不到文稿：{deck_id}")


def load_deck(root: Path | str, deck_id: str) -> dict[str, Any]:
    """读取整份文稿（含全部幻灯片 HTML），供编辑器使用。"""
    root = Path(root).resolve()
    kind, path = _classify(root, deck_id)
    if kind == "multi":
        deck_dir = path
        index_path = deck_dir / "index.html"
        shell = _read(index_path)
        manifest = parse_manifest(shell)
        width, height = detect_size(shell)
        slides: list[dict[str, Any]] = []
        for entry in manifest:
            rel = entry["file"]
            target = (deck_dir / rel).resolve()
            if not _is_under(target, deck_dir / "slides"):
                raise DeckError(f"清单中的幻灯片路径越界：{rel}")
            if not target.is_file():
                raise DeckError(f"清单指向的幻灯片文件不存在：{rel}")
            slides.append({
                "label": entry["label"],
                "file": target.relative_to(deck_dir.resolve()).as_posix(),
                "html": _read(target),
            })
        if not slides:
            raise DeckError("这份文稿的 DECK_MANIFEST 为空")
        return {
            "id": deck_id,
            "kind": "multi",
            "name": deck_dir.name,
            "title": extract_title(shell, deck_dir.name),
            "width": width,
            "height": height,
            "slides": slides,
            "sharedCss": "",
            "slideCount": len(slides),
        }
    if kind == "single":
        shell = _read(path)
        embedded = extract_embedded_slides(shell)
        manifest = parse_manifest(shell)
        width, height = detect_size(shell)
        slides = []
        for i, html in enumerate(embedded):
            label = manifest[i]["label"] if i < len(manifest) else f"{i + 1:02d} 幻灯片"
            file_field = manifest[i]["file"] if i < len(manifest) else f"slides/slide-{i + 1:02d}.html"
            slides.append({"label": label, "file": file_field, "html": html})
        if not slides:
            raise DeckError("这份单文件文稿没有内嵌幻灯片")
        return {
            "id": deck_id,
            "kind": "single",
            "name": path.name,
            "title": extract_title(shell, path.stem),
            "width": width,
            "height": height,
            "slides": slides,
            "sharedCss": extract_shared_css(shell),
            "slideCount": len(slides),
        }
    # page
    text = _read(path)
    width, height = detect_size(text)
    return {
        "id": deck_id,
        "kind": "page",
        "name": path.name,
        "title": extract_title(text, path.stem),
        "width": width,
        "height": height,
        "slides": [{"label": "第 1 页", "file": "", "html": text}],
        "sharedCss": "",
        "slideCount": 1,
    }


# ---------------------------------------------------------------------------
# 备份
# ---------------------------------------------------------------------------


class _Backup:
    """一次保存只建立一个备份文件夹，保留被覆盖文件的原始内容。"""

    def __init__(self, root: Path):
        self.root = root.resolve()
        self.dir: Path | None = None

    def add(self, file_path: Path) -> None:
        file_path = file_path.resolve()
        if not file_path.is_file():
            return
        if not _is_under(file_path, self.root):
            return
        if self.dir is None:
            base = self.root / BACKUP_DIRNAME
            stamp = time.strftime("%Y%m%d-%H%M%S")
            candidate = base / stamp
            n = 1
            while candidate.exists():
                candidate = base / f"{stamp}-{n}"
                n += 1
            candidate.mkdir(parents=True, exist_ok=True)
            self.dir = candidate
        rel = file_path.relative_to(self.root)
        dst = self.dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(file_path, dst)
        except OSError:
            pass

    @property
    def name(self) -> str | None:
        return self.dir.name if self.dir else None


def prune_backups(root: Path, keep: int = MAX_BACKUPS) -> None:
    base = Path(root).resolve() / BACKUP_DIRNAME
    if not base.is_dir():
        return
    dirs = sorted((p for p in base.iterdir() if p.is_dir()), key=lambda p: p.name)
    for old in dirs[:-keep] if len(dirs) > keep else []:
        try:
            shutil.rmtree(old)
        except OSError:
            pass


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def _replace_assignment(text: str, name: str, literal: str) -> str:
    span = _assignment_span(text, name)
    if not span:
        raise DeckError(f"外壳中找不到 window.{name}，无法写回")
    return text[:span[1]] + literal + text[span[2]:]


def _js_json_literal(value: Any) -> str:
    """转成可安全嵌入 <script> 的 JSON 字面量（``</`` 会被转义）。"""
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/")


# ---------------------------------------------------------------------------
# 保存
# ---------------------------------------------------------------------------


def _clean_label(label: Any, index: int) -> str:
    text = str(label or "").strip()
    text = re.sub(r"\s+", " ", text)
    if not text:
        text = f"{index + 1:02d} 幻灯片"
    return text[:200]


def save_deck(root: Path | str, deck_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """把编辑结果写回磁盘。

    payload::

        {"slides": [{"label": "...", "html": "...", "file": "slides/xx.html" or null}]}

    写入前会把被覆盖的旧文件备份到 ``<root>/.ppt-editor-backups/<时间戳>/``。
    返回 ``{"ok": True, "files": [...], "backup": "...或None"}``。
    """
    root = Path(root).resolve()
    kind, path = _classify(root, deck_id)
    slides = payload.get("slides")
    if not isinstance(slides, list) or not slides:
        raise DeckError("演示文稿至少需要保留一页")
    for i, s in enumerate(slides):
        if not isinstance(s, dict) or not isinstance(s.get("html"), str):
            raise DeckError(f"第 {i + 1} 页数据格式不正确")
    backup = _Backup(root)

    if kind == "multi":
        return _save_multi(root, path, slides, backup)
    if kind == "single":
        return _save_single(root, path, slides, backup)
    return _save_page(root, path, slides, backup)


def _save_multi(root: Path, deck_dir: Path, slides: list[dict[str, Any]],
                backup: _Backup) -> dict[str, Any]:
    slides_dir = (deck_dir / "slides").resolve()
    index_path = deck_dir / "index.html"
    shell = _read(index_path)
    old_manifest = parse_manifest(shell)
    old_files = [e["file"] for e in old_manifest]

    used = {p.name.lower() for p in slides_dir.iterdir() if p.is_file()}
    new_entries: list[dict[str, str]] = []
    new_files: list[str] = []
    seen: set[str] = set()
    writes: list[tuple[Path, str]] = []

    for i, s in enumerate(slides):
        html = s["html"]
        label = _clean_label(s.get("label"), i)
        raw_file = str(s.get("file") or "").replace("\\", "/").strip()
        rel = ""
        if raw_file:
            cand = deck_dir / raw_file
            if not cand.exists() and (slides_dir / raw_file).is_file():
                cand = slides_dir / raw_file
            cand = cand.resolve()
            if not _is_under(cand, slides_dir):
                raise DeckError(f"非法的幻灯片路径：{raw_file}")
            rel = cand.relative_to(deck_dir.resolve()).as_posix()
        if not rel:
            n = i + 1
            while True:
                name = f"slide-{n:02d}.html"
                if name.lower() not in used and ("slides/" + name) not in seen:
                    break
                n += 1
            rel = "slides/" + name
            used.add(name.lower())
        if rel in seen:
            raise DeckError(f"幻灯片文件重复：{rel}")
        seen.add(rel)
        new_entries.append({"file": rel, "label": label})
        new_files.append(rel)
        writes.append((deck_dir / rel, html))

    for target, html in writes:
        if target.exists():
            current = _read(target)
            if current == html:
                continue
            backup.add(target)
        _atomic_write(target, html)

    manifest_literal = _js_json_literal(new_entries)
    new_shell = _replace_assignment(shell, "DECK_MANIFEST", manifest_literal)
    if new_shell != shell:
        backup.add(index_path)
        _atomic_write(index_path, new_shell)

    # 被删除的幻灯片：先备份再移出 slides 目录
    removed = [f for f in old_files if f not in seen]
    for rel in removed:
        target = (deck_dir / rel).resolve()
        if _is_under(target, slides_dir) and target.is_file():
            backup.add(target)
            try:
                target.unlink()
            except OSError:
                pass

    prune_backups(root)
    return {"ok": True, "kind": "multi", "files": new_files, "backup": backup.name}


def _save_single(root: Path, path: Path, slides: list[dict[str, Any]],
                 backup: _Backup) -> dict[str, Any]:
    shell = _read(path)
    old_manifest = parse_manifest(shell)
    manifest: list[dict[str, str]] = []
    htmls: list[str] = []
    for i, s in enumerate(slides):
        label = _clean_label(s.get("label"), i)
        raw_file = str(s.get("file") or "").strip()
        if not raw_file:
            raw_file = f"slides/slide-{i + 1:02d}.html"
        manifest.append({"file": raw_file.replace("\\", "/"), "label": label})
        htmls.append(s["html"])

    new_embedded = _js_json_literal(htmls)
    new_manifest = _js_json_literal(manifest)
    updated = _replace_assignment(shell, "EMBEDDED_SLIDES", new_embedded)
    updated = _replace_assignment(updated, "DECK_MANIFEST", new_manifest)
    # 概览标题里的「全套 N 页」随页数更新（只替换第一次出现）
    updated = re.sub(r"全套\s*\d+\s*页", f"全套 {len(slides)} 页", updated, count=1)
    if updated != shell:
        backup.add(path)
        _atomic_write(path, updated)
    prune_backups(root)
    return {"ok": True, "kind": "single",
            "files": [m["file"] for m in manifest], "backup": backup.name}


def _save_page(root: Path, path: Path, slides: list[dict[str, Any]],
               backup: _Backup) -> dict[str, Any]:
    if len(slides) != 1:
        raise DeckError("普通单页 HTML 不支持增删页面（请使用多文件工程或单文件离线版）")
    html = slides[0]["html"]
    if _read(path) != html:
        backup.add(path)
        _atomic_write(path, html)
    prune_backups(root)
    return {"ok": True, "kind": "page", "files": [], "backup": backup.name}


# ---------------------------------------------------------------------------
# 备份列表 / 恢复
# ---------------------------------------------------------------------------


def restore_backup(root: Path | str, deck_id: str, backup_name: str) -> dict[str, Any]:
    """把某次备份中属于该文稿的文件写回原位置。

    恢复前会把“当前状态”再备份一次，因此恢复操作本身也可以找回。
    """
    root = Path(root).resolve()
    kind, path = _classify(root, deck_id)
    base = (root / BACKUP_DIRNAME).resolve()
    if not backup_name or any(c in backup_name for c in ("/", "\\")) or backup_name in (".", ".."):
        raise DeckError("无效的备份名称")
    bdir = (base / backup_name).resolve()
    if not bdir.is_dir() or not _is_under(bdir, base):
        raise DeckNotFound("备份不存在")
    if kind == "multi":
        prefix = path.resolve().relative_to(root).as_posix() + "/"
    else:
        prefix = path.resolve().relative_to(root).as_posix()

    hits: list[Path] = []
    for f in bdir.rglob("*"):
        if not f.is_file():
            continue
        rel = f.relative_to(bdir).as_posix()
        if rel.startswith(prefix) or rel == prefix:
            hits.append(f)
    if not hits:
        raise DeckError("这个备份里没有当前文稿的文件")

    safety = _Backup(root)
    for src in hits:
        rel = src.relative_to(bdir)
        target = (root / rel).resolve()
        if not _is_under(target, root):
            continue
        safety.add(target)
        _atomic_write(target, _read(src))
    prune_backups(root)
    return {"ok": True, "restored": len(hits), "backup": safety.name}


def list_backups(root: Path | str, deck_id: str) -> list[dict[str, Any]]:
    """列出与某份文稿相关的备份（按时间新→旧）。"""
    root = Path(root).resolve()
    kind, path = _classify(root, deck_id)
    base = root / BACKUP_DIRNAME
    if not base.is_dir():
        return []
    if kind == "multi":
        prefix = path.resolve().relative_to(root).as_posix() + "/"
    else:
        prefix = path.resolve().relative_to(root).as_posix()
    items: list[dict[str, Any]] = []
    for d in sorted((p for p in base.iterdir() if p.is_dir()), key=lambda p: p.name, reverse=True):
        hits = []
        for f in d.rglob("*"):
            if f.is_file():
                rel = f.relative_to(d).as_posix()
                if rel.startswith(prefix) or rel == prefix:
                    hits.append(rel)
        if hits:
            items.append({"name": d.name, "files": hits})
    return items
