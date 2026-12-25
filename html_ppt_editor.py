#!/usr/bin/env python3
"""HTML 演示编辑器入口（WPS 风格，纯 Python 标准库）。

用法::

    python html_ppt_editor.py                      # 启动时提示输入要编辑的路径
    python html_ppt_editor.py "C:\\Users\\Lenovo\\Desktop\\1"
    python html_ppt_editor.py "C:\\Users\\Lenovo\\Desktop\\1\\deck-3k\\index.html"  # 直接打开这份演示
    python html_ppt_editor.py --port 8765 --no-browser
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from ppt_editor import __version__  # noqa: E402
from ppt_editor import decks as decklib  # noqa: E402
from ppt_editor.server import serve  # noqa: E402


def resolve_target(raw: str, base: Path) -> tuple[Path, str | None]:
    """把用户输入的路径解析为 (扫描目录, 启动后直接打开的文稿 ID 或 None)。

    输入可以是目录，也可以是一个 ``.html`` 文件（此时扫描其所在目录并直接打开该文稿）。
    路径前后带引号（Windows「复制文件地址」）/ ~ / 环境变量都可以。无效时抛 ValueError。
    """
    text = str(raw or "").strip().strip('"').strip("'").strip()
    if not text:
        p = base
    else:
        p = Path(os.path.expandvars(os.path.expanduser(text)))
        if not p.is_absolute():
            p = base / p
    try:
        p = p.resolve()
    except OSError as exc:
        raise ValueError(f"无法解析路径：{raw}（{exc}）") from exc
    if p.is_file():
        if p.suffix.lower() not in (".html", ".htm"):
            raise ValueError("这是一个文件，不是目录，也不是 HTML 文件")
        return p.parent, p.relative_to(p.parent).as_posix()
    if p.is_dir():
        return p, None
    raise ValueError("路径不存在")


def prompt_for_target(default: Path, ask=None) -> tuple[Path, str | None] | None:
    """启动时在终端提示输入路径。返回 (目录, 初始文稿ID)；用户输入 q 退出时返回 None。"""
    ask = ask or input
    print()
    print("─" * 62)
    print("  HTML 演示编辑器 · 启动")
    print("─" * 62)
    print(f"  当前目录：{default}")
    print("  请输入要编辑的 HTML 演示所在目录（直接回车使用当前目录）")
    print("  可以输入文件夹路径，也可以输入某个 .html 文件的路径；输入 q 退出。")
    print()
    while True:
        try:
            raw = ask("  路径 > ")
        except (EOFError, KeyboardInterrupt):
            print()
            return default, None
        raw = str(raw).strip()
        if raw.lower() in ("q", "quit", "exit"):
            return None
        try:
            return resolve_target(raw, default)
        except ValueError as exc:
            print(f"  ⚠ {exc}，请重新输入。")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="html_ppt_editor",
        description="HTML 演示编辑器 · 在浏览器里以 WPS 演示风格编辑本地 HTML PPT",
    )
    parser.add_argument(
        "directory",
        nargs="?",
        default=None,
        help="要扫描的目录或 .html 文件；不传时启动后会提示输入路径（直接回车 = 当前目录）",
    )
    parser.add_argument(
        "--ask",
        action="store_true",
        help="即使给了目录，也在启动时提示输入路径（回车沿用给定目录）",
    )
    parser.add_argument("--port", type=int, default=0, help="监听端口（默认 8765，被占用时自动选择空闲端口）")
    parser.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    parser.add_argument(
        "--open-deck",
        default=None,
        help="启动后直接打开的文稿 ID（自动更新重启时用于恢复当前演示）",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser


def main(argv: list[str] | None = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)

    # 更新助手模式：下载好的新 exe 以 `--apply-update <plan.json>` 启动，
    # 等旧进程退出 → 覆盖旧 exe → 带上相同参数/目录重启（不进入正常服务流程）。
    if raw_argv and raw_argv[0] == "--apply-update":
        from ppt_editor.updater import run_apply_update

        return run_apply_update(raw_argv)

    args = build_parser().parse_args(raw_argv)
    cwd = Path.cwd()

    if args.ask or not args.directory:
        try:
            default = (Path(args.directory).expanduser() if args.directory else cwd).resolve()
        except OSError:
            default = cwd
        if default.is_file():
            default = default.parent
        prompted = prompt_for_target(default)
        if prompted is None:
            print("已取消。")
            return 0
        target, initial = prompted
    else:
        try:
            target, initial = resolve_target(args.directory, cwd)
        except ValueError as exc:
            print(f"错误：{exc}", file=sys.stderr)
            return 2

    # initial 是输入文件相对扫描目录的路径；把它换成发现流程里真正的文稿 ID
    # （例如 root 恰好是 deck 目录时，index.html 对应的 ID 是 "."，而不是 "index.html"）
    initial_deck = None
    if initial:
        initial_deck = decklib.deck_id_for_file(target, target / initial)
    if getattr(args, "open_deck", None):
        # 自动更新重启时恢复之前正在看的文稿
        initial_deck = args.open_deck
    try:
        serve(target, port=args.port, open_browser=not args.no_browser, initial_deck=initial_deck)
    except OSError as exc:
        print(f"错误：无法监听端口：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
