"""HTML 演示编辑器 · 单元 / 集成测试（仅标准库）。

运行： python -m unittest discover -s tests -v
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import html_ppt_editor as ENTRY  # noqa: E402
from ppt_editor import decks as D  # noqa: E402
from ppt_editor import server as SRV  # noqa: E402
from ppt_editor import updater as U  # noqa: E402

REFERENCE_ROOT = Path(r"C:\Users\Lenovo\Desktop\1")


# ---------------------------------------------------------------------------
# 夹具
# ---------------------------------------------------------------------------


def _slide(title: str, body: str, script: str = "") -> str:
    s = script or '<script>window.__n = (window.__n || 0) + 1;</script>'
    # 故意使用 </ 转义形式模拟真实单文件构建结果（由 json.dumps 生成时替换）
    return (
        "<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"UTF-8\">\n"
        f"<title>{title}</title>\n<style>body{{margin:0;font-size:40px}}</style>\n</head>\n"
        f"<body><h1>{body}</h1>\n{s}</body>\n</html>"
    )


def make_multi_deck(root: Path, name: str = "deck-a") -> Path:
    d = root / name
    (d / "slides").mkdir(parents=True)
    (d / "shared").mkdir()
    (d / "shared" / "tokens.css").write_text("body{background:#fffbf4;}\n", encoding="utf-8")
    (d / "slides" / "a.html").write_text(_slide("A", "第一页内容"), encoding="utf-8")
    (d / "slides" / "b.html").write_text(_slide("B", "第二页内容"), encoding="utf-8")
    shell = (
        "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"><title>测试多文件工程</title></head><body>\n"
        "<script>\n  window.DECK_MANIFEST = [\n"
        "    { file: \"slides/a.html\", label: \"01 封面\" },\n"
        "    { file: \"slides/b.html\", label: \"02 内容\" }\n"
        "  ];\n  var W = 1280, H = 720;\n</script>\n</body></html>\n"
    )
    (d / "index.html").write_text(shell, encoding="utf-8")
    return d


def make_single_deck(root: Path, name: str = "offline.html") -> Path:
    slides = [
        _slide("One", "单文件第一页", "<script>var s = '<\\/script>'; window.__x = 1;</script>"),
        _slide("Two", "单文件第二页"),
    ]
    manifest = [
        {"file": "slides/1.html", "label": "第一页 · 单文件"},
        {"file": "slides/2.html", "label": "第二页 · 单文件"},
    ]
    shell = (
        "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"><title>测试离线单文件</title></head><body>\n"
        "<script>\n"
        "window.DECK_MANIFEST = " + json.dumps(manifest, ensure_ascii=False) + ";\n"
        "window.SHARED_CSS = " + json.dumps("body{color:#123456}", ensure_ascii=False) + ";\n"
        "window.EMBEDDED_SLIDES = " + json.dumps(slides, ensure_ascii=False).replace("</", "<\\/") + ";\n"
        "var W = 1920, H = 1080;\n"
        "</script>\n<div id=\"shell-marker\">SHELL</div>\n</body></html>\n"
    )
    p = root / name
    p.write_text(shell, encoding="utf-8")
    return p


class TempFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "root"
        self.root.mkdir()

    def tearDown(self):
        self.tmp.cleanup()


# ---------------------------------------------------------------------------
# 解析单元测试
# ---------------------------------------------------------------------------


class ParserTests(unittest.TestCase):
    def test_parse_json_manifest(self):
        text = 'window.DECK_MANIFEST = [{"file": "slides/01.html", "label": "封面"}];'
        self.assertEqual(D.parse_manifest(text), [{"file": "slides/01.html", "label": "封面"}])

    def test_parse_loose_js_manifest(self):
        text = """window.DECK_MANIFEST = [
            { file: "slides/01-cover.html", label: "封面 · 黑板剧场开场主屏" },
            { file: 'slides/02-plan.html', label: '40分钟弹性流程', },
        ]; // comment
        """
        got = D.parse_manifest(text)
        self.assertEqual(len(got), 2)
        self.assertEqual(got[0]["file"], "slides/01-cover.html")
        self.assertEqual(got[1]["label"], "40分钟弹性流程")

    def test_parse_manifest_with_brackets_in_strings(self):
        text = 'window.DECK_MANIFEST = [{"file":"slides/a[1].html","label":"A [x] }"}]'
        got = D.parse_manifest(text)
        self.assertEqual(got[0]["file"], "slides/a[1].html")
        self.assertEqual(got[0]["label"], "A [x] }")

    def test_extract_embedded_slides_and_shared_css(self):
        text = (
            'window.SHARED_CSS = "body{color:red}";\n'
            'window.EMBEDDED_SLIDES = ["<p>a</p>", "<p>b<\\/p>"];'
        )
        self.assertEqual(D.extract_shared_css(text), "body{color:red}")
        self.assertEqual(D.extract_embedded_slides(text), ["<p>a</p>", "<p>b</p>"])

    def test_detect_size_and_title(self):
        self.assertEqual(D.detect_size("var W = 2880, H = 1620;"), (2880, 1620))
        self.assertEqual(D.detect_size("window.DECK_WIDTH = 1920; window.DECK_HEIGHT = 1080;"), (1920, 1080))
        self.assertEqual(D.detect_size("nothing"), (1920, 1080))
        self.assertEqual(D.extract_title("<title> Hello &amp; World </title>"), "Hello & World")

    def test_parse_manifest_rejects_garbage(self):
        with self.assertRaises(D.DeckError):
            D.parse_manifest("<html>no manifest</html>")
        with self.assertRaises(D.DeckError):
            D.parse_manifest("window.DECK_MANIFEST = [oops")


# ---------------------------------------------------------------------------
# 发现 / 读取 / 保存
# ---------------------------------------------------------------------------


class DiscoveryAndSaveTests(TempFixture):
    def test_discovery_kinds_and_exclusions(self):
        make_multi_deck(self.root)
        make_single_deck(self.root)
        (self.root / "plain.html").write_text("<html><title>普通页</title><body>hi</body></html>", encoding="utf-8")
        (self.root / "web").mkdir()
        (self.root / "web" / "index.html").write_text(
            '<meta name="generator" content="html-ppt-editor-shell"><html></html>', encoding="utf-8"
        )
        (self.root / "node_modules" / "x").mkdir(parents=True)
        (self.root / "node_modules" / "x" / "index.html").write_text("<html></html>", encoding="utf-8")

        found = D.discover_decks(self.root)
        kinds = {d["id"]: d["kind"] for d in found}
        self.assertEqual(kinds.get("deck-a"), "multi")
        self.assertEqual(kinds.get("offline.html"), "single")
        self.assertEqual(kinds.get("plain.html"), "page")
        self.assertNotIn("web/index.html", kinds)
        self.assertNotIn("node_modules/x/index.html", kinds)

        m = next(d for d in found if d["id"] == "deck-a")
        self.assertEqual(m["slideCount"], 2)
        self.assertEqual((m["width"], m["height"]), (1280, 720))
        s = next(d for d in found if d["id"] == "offline.html")
        self.assertEqual(s["slideCount"], 2)
        self.assertEqual((s["width"], s["height"]), (1920, 1080))

    def test_load_multi_deck(self):
        make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        self.assertEqual(deck["kind"], "multi")
        self.assertEqual([s["label"] for s in deck["slides"]], ["01 封面", "02 内容"])
        self.assertEqual(deck["slides"][0]["file"], "slides/a.html")
        self.assertIn("第一页内容", deck["slides"][0]["html"])
        self.assertEqual(deck["title"], "测试多文件工程")

    def test_save_multi_roundtrip_reorder_add_delete(self):
        d = make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        s0 = dict(deck["slides"][0], label="新封面", html=deck["slides"][0]["html"].replace("第一页内容", "改过的内容"))
        s1 = dict(deck["slides"][1], label="内容页")
        new_slide = {"label": "新页面", "html": _slide("New", "新添加的一页"), "file": None}
        res = D.save_deck(self.root, "deck-a", {"slides": [s1, new_slide, s0]})
        self.assertTrue(res["ok"])
        self.assertEqual(len(res["files"]), 3)
        self.assertTrue(res["files"][1].startswith("slides/slide-"))
        self.assertTrue(res["backup"])

        # shell 清单已更新为 JSON 数组，顺序与标签正确
        shell = (d / "index.html").read_text(encoding="utf-8")
        parsed = D.parse_manifest(shell)
        self.assertEqual([e["label"] for e in parsed], ["内容页", "新页面", "新封面"])
        self.assertEqual(parsed[0]["file"], "slides/b.html")
        self.assertTrue((d / parsed[1]["file"]).is_file())

        reloaded = D.load_deck(self.root, "deck-a")
        self.assertEqual([s["label"] for s in reloaded["slides"]], ["内容页", "新页面", "新封面"])
        self.assertIn("改过的内容", reloaded["slides"][2]["html"])

        # 备份里保留了旧版本
        backup_dir = self.root / D.BACKUP_DIRNAME / res["backup"]
        self.assertTrue(any(backup_dir.rglob("index.html")))
        old_a = [p for p in backup_dir.rglob("a.html")]
        self.assertTrue(old_a)
        self.assertIn("第一页内容", old_a[0].read_text(encoding="utf-8"))

        # 现在删除一页（原来的 b.html 被移走后应进备份）
        deck2 = D.load_deck(self.root, "deck-a")
        remaining = deck2["slides"][1:]  # 去掉 b.html 那一页
        D.save_deck(self.root, "deck-a", {"slides": remaining})
        self.assertFalse((d / "slides" / "b.html").exists())
        deck3 = D.load_deck(self.root, "deck-a")
        self.assertEqual(len(deck3["slides"]), 2)

    def test_save_multi_rejects_bad_paths(self):
        make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        bad = dict(deck["slides"][0], file="../../outside.html")
        with self.assertRaises(D.DeckError):
            D.save_deck(self.root, "deck-a", {"slides": [bad]})
        self.assertFalse((self.root.parent / "outside.html").exists())

    def test_save_single_roundtrip(self):
        p = make_single_deck(self.root)
        deck = D.load_deck(self.root, "offline.html")
        self.assertEqual(deck["kind"], "single")
        self.assertEqual(deck["sharedCss"], "body{color:#123456}")
        self.assertEqual(deck["width"], 1920)
        self.assertEqual(len(deck["slides"]), 2)

        slides = [
            dict(deck["slides"][1], label="第二页 · 改"),
            {"label": "新页", "html": _slide("Three", "新加的单文件页"), "file": None},
            dict(deck["slides"][0], label="第一页 · 改", html=deck["slides"][0]["html"].replace("单文件第一页", "已更改")),
        ]
        res = D.save_deck(self.root, "offline.html", {"slides": slides})
        self.assertTrue(res["ok"])
        self.assertEqual(len(res["files"]), 3)
        text = p.read_text(encoding="utf-8")
        # 外壳其余代码不被破坏
        self.assertIn('<div id="shell-marker">SHELL</div>', text)
        self.assertIn("window.SHARED_CSS", text)

        reloaded = D.load_deck(self.root, "offline.html")
        self.assertEqual([s["label"] for s in reloaded["slides"]], ["第二页 · 改", "新页", "第一页 · 改"])
        self.assertIn("已更改", reloaded["slides"][2]["html"])
        self.assertEqual(reloaded["sharedCss"], "body{color:#123456}")
        self.assertEqual(reloaded["width"], 1920)
        # 单文件内嵌脚本中的 </script> 必须被转义，避免提前闭合
        raw = p.read_text(encoding="utf-8")
        emb_span = D._assignment_span(raw, "EMBEDDED_SLIDES")
        self.assertIsNotNone(emb_span)
        self.assertNotIn("</script>", raw[emb_span[1]:emb_span[2]])

    def test_save_page_rejects_multiple(self):
        p = self.root / "plain.html"
        p.write_text("<html><body>one</body></html>", encoding="utf-8")
        with self.assertRaises(D.DeckError):
            D.save_deck(self.root, "plain.html", {"slides": [{"label": "a", "html": "x"}, {"label": "b", "html": "y"}]})
        # 单页写入正常
        D.save_deck(self.root, "plain.html", {"slides": [{"label": "a", "html": "<html><body>changed</body></html>"}]})
        self.assertIn("changed", p.read_text(encoding="utf-8"))

    def test_path_traversal_and_missing_deck(self):
        make_multi_deck(self.root)
        with self.assertRaises(D.DeckError):
            D.load_deck(self.root, "../outside")
        with self.assertRaises(D.DeckNotFound):
            D.load_deck(self.root, "does-not-exist.html")

    def test_backup_prune(self):
        make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        for i in range(6):
            slides = [dict(deck["slides"][0], html=deck["slides"][0]["html"] + f"<!--{i}-->")]
            D.save_deck(self.root, "deck-a", {"slides": slides})
        D.prune_backups(self.root, keep=2)
        base = self.root / D.BACKUP_DIRNAME
        self.assertEqual(len([p for p in base.iterdir() if p.is_dir()]), 2)

    def test_restore_backup(self):
        make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        modified = deck["slides"][0]["html"].replace("第一页内容", "被改掉")
        D.save_deck(self.root, "deck-a", {"slides": [dict(deck["slides"][0], html=modified)]})
        changed = D.load_deck(self.root, "deck-a")
        self.assertEqual(len(changed["slides"]), 1)
        backups = D.list_backups(self.root, "deck-a")
        self.assertTrue(backups)
        res = D.restore_backup(self.root, "deck-a", backups[0]["name"])
        self.assertTrue(res["ok"])
        self.assertGreaterEqual(res["restored"], 1)
        restored = D.load_deck(self.root, "deck-a")
        self.assertEqual(len(restored["slides"]), 2)
        self.assertIn("第一页内容", restored["slides"][0]["html"])
        with self.assertRaises(D.DeckError):
            D.restore_backup(self.root, "deck-a", "../evil")
        with self.assertRaises(D.DeckError):
            D.restore_backup(self.root, "deck-a", "does-not-exist")

    def test_list_backups(self):
        make_multi_deck(self.root)
        deck = D.load_deck(self.root, "deck-a")
        D.save_deck(self.root, "deck-a", {"slides": [dict(deck["slides"][0], html="<html>x</html>")]})
        backups = D.list_backups(self.root, "deck-a")
        self.assertGreaterEqual(len(backups), 1)
        self.assertTrue(any("a.html" in f for f in backups[0]["files"]))


# ---------------------------------------------------------------------------
# HTTP API 集成测试
# ---------------------------------------------------------------------------


def _auth_setup_admin(base_url: str, username: str = "tester", password: str = "test-password") -> str:
    """在本机（测试请求来自回环 + Host 127.0.0.1）初始化一个管理员账号，返回 Cookie 对。"""
    payload = {"username": username, "display_name": "Tester", "password": password}
    req = urllib.request.Request(
        base_url.rstrip("/") + "/api/auth/setup",
        data=json.dumps(payload).encode("utf-8"), method="POST",
        headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        assert r.status == 200
        cookie = r.headers.get("Set-Cookie", "")
        return cookie.split(";", 1)[0]


class ServerTests(TempFixture):
    def setUp(self):
        super().setUp()
        make_multi_deck(self.root)
        make_single_deck(self.root)
        self.server, self.url = SRV.create_server(self.root, 0)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.cookie = _auth_setup_admin(self.url)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        super().tearDown()

    def _get(self, path):
        req = urllib.request.Request(self.url.rstrip("/") + path)
        if getattr(self, "cookie", None):
            req.add_header("Cookie", self.cookie)
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read(), dict(r.headers)

    def _post(self, path, payload, token=None):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url.rstrip("/") + path, data=data, method="POST")
        req.add_header("Content-Type", "application/json")
        if token is not None:
            req.add_header("X-Editor-Token", token)
        if getattr(self, "cookie", None):
            req.add_header("Cookie", self.cookie)
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read().decode("utf-8"))

    def test_bootstrap_and_deck(self):
        status, body, _ = self._get("/api/bootstrap")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertIn("token", data)
        self.assertTrue(data["token"])
        ids = {d["id"] for d in data["decks"]}
        self.assertEqual(ids, {"deck-a", "offline.html"})

        status, body, _ = self._get("/api/deck?id=deck-a")
        deck = json.loads(body)["deck"]
        self.assertEqual(deck["kind"], "multi")
        self.assertEqual(len(deck["slides"]), 2)
        self.assertTrue(deck["baseUrl"].startswith("/raw/deck-a/"))
        self.assertTrue(deck["shellUrl"].endswith("/index.html"))

    def test_auth_gate_and_login(self):
        base = self.url.rstrip("/")
        # 未登录：API 与 /raw/ 都 401
        for p in ("/api/bootstrap", "/api/deck?id=deck-a", "/raw/deck-a/slides/a.html"):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(base + p, timeout=5)
            self.assertEqual(ctx.exception.code, 401, p)
        with urllib.request.urlopen(base + "/api/auth/status", timeout=5) as r:
            st = json.loads(r.read())
        self.assertFalse(st["authenticated"])
        self.assertFalse(st["needsSetup"])
        self.assertTrue(st["isLocal"])
        # 错误密码 → 401
        req = urllib.request.Request(base + "/api/auth/login",
                                     data=json.dumps({"username": "tester", "password": "wrong"}).encode(),
                                     method="POST", headers={"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 401)
        # 正确密码 → 下发 HttpOnly 会话 Cookie，bootstrap 带 user / canManageUsers
        req = urllib.request.Request(base + "/api/auth/login",
                                     data=json.dumps({"username": "tester", "password": "test-password"}).encode(),
                                     method="POST", headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as r:
            cookie = r.headers.get("Set-Cookie", "").split(";", 1)[0]
        self.assertIn("html_ppt_sid=", cookie)
        with urllib.request.urlopen(urllib.request.Request(base + "/api/bootstrap", headers={"Cookie": cookie}), timeout=5) as r:
            boot = json.loads(r.read())
        self.assertEqual(boot["user"]["username"], "tester")
        self.assertTrue(boot["canManageUsers"])
        self.assertIn("token", boot)

    def test_admin_local_only_users_collab_and_audit(self):
        base = self.url.rstrip("/")
        token = json.loads(self._get("/api/bootstrap")[1])["token"]
        # 远程 Host（端口转发 / 隧道）即使已登录管理员也不能建号
        req = urllib.request.Request(base + "/api/admin/users",
                                     data=json.dumps({"username": "remote1", "password": "pass-1234"}).encode(),
                                     method="POST",
                                     headers={"Content-Type": "application/json", "X-Editor-Token": token,
                                              "Cookie": self.cookie, "Host": "evil.example:8765"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 403)
        # 本机管理员通过 UI 对应接口创建普通账号 bob
        status, res = self._post("/api/admin/users",
                                 {"username": "bob", "display_name": "Bob", "password": "bob-pass-1234", "role": "user"}, token)
        self.assertEqual(res["user"]["username"], "bob")
        # bob 登录
        req = urllib.request.Request(base + "/api/auth/login",
                                     data=json.dumps({"username": "bob", "password": "bob-pass-1234"}).encode(),
                                     method="POST", headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as r:
            bob_cookie = r.headers.get("Set-Cookie", "").split(";", 1)[0]
        with urllib.request.urlopen(urllib.request.Request(base + "/api/bootstrap", headers={"Cookie": bob_cookie}), timeout=5) as r:
            bob_boot = json.loads(r.read())
        bob_token = bob_boot["token"]
        self.assertFalse(bob_boot["canManageUsers"])
        # 普通成员不能管理账号
        req = urllib.request.Request(base + "/api/admin/users",
                                     data=json.dumps({"username": "x", "password": "xxxx"}).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "X-Editor-Token": bob_token,
                                              "Cookie": bob_cookie})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 403)

        def bob_post(path, payload):
            req = urllib.request.Request(base + path, data=json.dumps(payload).encode(), method="POST",
                                         headers={"Content-Type": "application/json", "X-Editor-Token": bob_token,
                                                  "Cookie": bob_cookie})
            with urllib.request.urlopen(req, timeout=10) as r:
                return json.loads(r.read())

        # 讨论区 + 批注 / 备注
        bob_post("/api/discussions", {"deck": "deck-a", "text": "讨论内容", "slide": 0})
        bob_post("/api/annotations", {"deck": "deck-a", "slide": 0, "kind": "note", "text": "备注内容", "anchor": None})
        with urllib.request.urlopen(urllib.request.Request(base + "/api/collab?deck=deck-a", headers={"Cookie": bob_cookie}), timeout=5) as r:
            col = json.loads(r.read())
        self.assertEqual(len(col["discussions"]), 1)
        self.assertEqual(col["annotations"][0]["kind"], "note")
        # 保存 → 修改日志
        bob_post("/api/save", {"id": "deck-a", "slides": [{"label": "x", "html": "<html><body>hi</body></html>"}],
                              "summary": "测试修改"})
        entries = [json.loads(line) for line in
                   (self.root / ".html-ppt-editor" / "audit.log").read_text(encoding="utf-8").splitlines()]
        acts = [(e["action"], e["user"]) for e in entries]
        self.assertIn(("admin.user.create", "tester"), acts)
        self.assertIn(("discussion.add", "bob"), acts)
        self.assertIn(("annotation.add", "bob"), acts)
        self.assertIn(("save", "bob"), acts)
        save_entry = [e for e in entries if e["action"] == "save" and e["user"] == "bob"][-1]
        self.assertEqual(save_entry["detail"]["deck"], "deck-a")
        self.assertEqual(save_entry["detail"]["summary"], "测试修改")
        # 讨论 / 批注 / 备注没有写进幻灯片 HTML → 放映时不显示
        for html_file in (self.root / "deck-a").rglob("*.html"):
            html = html_file.read_text(encoding="utf-8", errors="replace")
            self.assertNotIn("讨论内容", html)
            self.assertNotIn("备注内容", html)
        # 密码不明文保存
        users_raw = (self.root / ".html-ppt-editor" / "users.json").read_text(encoding="utf-8")
        self.assertNotIn("bob-pass-1234", users_raw)
        self.assertNotIn("test-password", users_raw)

    def test_save_requires_token(self):
        status, body, _ = self._get("/api/bootstrap")
        token = json.loads(body)["token"]
        slides = [{"label": "x", "html": "<html><body>hi</body></html>", "file": None}]
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._post("/api/save", {"id": "deck-a", "slides": slides})
        self.assertEqual(ctx.exception.code, 403)

        status, res = self._post("/api/save", {"id": "deck-a", "slides": slides}, token)
        self.assertEqual(status, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(len(res["files"]), 1)

    def test_raw_and_preview_and_traversal(self):
        status, body, headers = self._get("/raw/deck-a/slides/a.html")
        self.assertEqual(status, 200)
        self.assertIn("第一页内容", body.decode("utf-8"))
        self.assertIn("text/html", headers.get("Content-Type", ""))

        status, body, _ = self._get("/api/slide-preview?id=deck-a&index=0")
        text = body.decode("utf-8")
        self.assertIn("data-ppt-preview-base", text)
        self.assertIn("第一页内容", text)

        status, body, _ = self._get("/api/slide-preview?id=offline.html&index=0")
        text = body.decode("utf-8")
        self.assertIn("data-ppt-preview-shared", text)
        self.assertIn("单文件第一页", text)

        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/raw/../outside.html")
        self.assertIn(ctx.exception.code, (400, 403, 404))

    def test_backups_endpoint_and_restore(self):
        status, body, _ = self._get("/api/bootstrap")
        token = json.loads(body)["token"]
        status, body, _ = self._get("/api/deck?id=deck-a")
        deck = json.loads(body)["deck"]
        slides = [{"label": "改过的", "html": "<html><body>changed</body></html>", "file": "slides/a.html"}]
        self._post("/api/save", {"id": "deck-a", "slides": slides}, token)
        status, body, _ = self._get("/api/backups?id=deck-a")
        backups = json.loads(body)["backups"]
        self.assertTrue(backups)
        name = backups[0]["name"]
        status, res = self._post("/api/backup/restore", {"id": "deck-a", "name": name}, token)
        self.assertTrue(res["ok"])
        status, body, _ = self._get("/api/deck?id=deck-a")
        restored = json.loads(body)["deck"]
        self.assertEqual(len(restored["slides"]), 2)
        self.assertIn("第一页内容", restored["slides"][0]["html"])
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._post("/api/backup/restore", {"id": "deck-a", "name": "../evil"}, token)
        self.assertEqual(ctx.exception.code, 400)

    def test_activity_and_update_endpoints(self):
        status, body, _ = self._get("/api/bootstrap")
        token = json.loads(body)["token"]
        self._get("/api/deck?id=deck-a")
        self.assertEqual(self.server.state.last_deck, "deck-a")

        status, res = self._post("/api/activity", {"dirty": True}, token)
        self.assertTrue(self.server.state.client_dirty)
        self.assertGreater(self.server.state.client_heartbeat, 0)
        self._post("/api/activity", {"dirty": False}, token)
        self.assertFalse(self.server.state.client_dirty)

        status, body, _ = self._get("/api/update")
        data = json.loads(body)
        self.assertEqual(data["current"], ENTRY.__version__)
        self.assertIn("state", data)

        # 重启参数：继承当前根目录 / 实际端口 / 最近打开的文稿（自动更新重启用）
        args = U.build_restart_args(self.server.state, 8765, False)
        self.assertEqual(args[0], str(self.root.resolve()))
        self.assertIn("--port", args)
        self.assertIn("8765", args)
        self.assertIn("--no-browser", args)
        self.assertEqual(args[args.index("--open-deck") + 1], "deck-a")
        args2 = U.build_restart_args(self.server.state, 8765, True)
        self.assertNotIn("--no-browser", args2)

    def test_path_scope_limited_to_startup_root(self):
        outside = self.root.parent / "outside_scope"
        outside.mkdir()
        (outside / "secret.txt").write_text("TOP SECRET", encoding="utf-8")
        (self.root / "sub").mkdir()
        (self.root / "sub" / "x.txt").write_text("x", encoding="utf-8")

        # bootstrap 暴露 allowedRoot（启动目录）
        status, body, _ = self._get("/api/bootstrap")
        boot = json.loads(body)
        token = boot["token"]
        self.assertEqual(boot["allowedRoot"], str(self.root.resolve()))

        # 空 path 回到 allowedRoot（不再列出 Windows 驱动器 / 主目录）
        status, body, _ = self._get("/api/listdirs?path=")
        data = json.loads(body)
        self.assertEqual(data["path"], str(self.root.resolve()))
        self.assertEqual(data["allowedRoot"], str(self.root.resolve()))
        self.assertFalse(data.get("drives"))
        names = {d["name"] for d in data["dirs"]}
        self.assertIn("deck-a", names)
        self.assertIn("sub", names)

        # 浏览 allowedRoot 内的子目录可以，parent 能回到 allowedRoot
        status, body, _ = self._get("/api/listdirs?path=" + urllib.parse.quote(str(self.root / "sub")))
        data = json.loads(body)
        self.assertEqual(data["path"], str((self.root / "sub").resolve()))
        self.assertEqual(data["parent"], str(self.root.resolve()))

        # allowedRoot 的 parent 为空 —— 不能再向上越界
        status, body, _ = self._get("/api/listdirs?path=" + urllib.parse.quote(str(self.root)))
        self.assertEqual(json.loads(body)["parent"], "")

        # 列出启动目录之外的路径 → 拒绝
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/api/listdirs?path=" + urllib.parse.quote(str(outside)))
        self.assertEqual(ctx.exception.code, 400)
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/api/listdirs?path=" + urllib.parse.quote(str(self.root / ".." / outside.name)))
        self.assertEqual(ctx.exception.code, 400)

        # 通过 /api/root 切到启动目录之外 → 拒绝，root 不变
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._post("/api/root", {"path": str(outside)}, token)
        self.assertEqual(ctx.exception.code, 400)
        self.assertEqual(self.server.state.root, self.root.resolve())
        self.assertEqual(self.server.state.allowed_root, self.root.resolve())

        # 切到 allowedRoot 内的子目录可以；allowed_root 保持不变
        status, data = self._post("/api/root", {"path": "sub"}, token)
        self.assertEqual(data["root"], str((self.root / "sub").resolve()))
        self.assertEqual(data["allowedRoot"], str(self.root.resolve()))
        # 在子目录为 root 时，依然不能越出 allowedRoot（例如试图 ../.. 或绝对的外部路径）
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._post("/api/root", {"path": str(outside)}, token)
        self.assertEqual(ctx.exception.code, 400)
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/api/listdirs?path=" + urllib.parse.quote(str(outside)))
        self.assertEqual(ctx.exception.code, 400)
        # allowedRoot 自身仍可作为浏览起点
        status, body, _ = self._get("/api/listdirs?path=" + urllib.parse.quote(str(self.root)))
        self.assertEqual(json.loads(body)["path"], str(self.root.resolve()))
        # 回到启动目录仍然允许
        status, data = self._post("/api/root", {"path": str(self.root)}, token)
        self.assertEqual(data["root"], str(self.root.resolve()))

        # /raw 不能穿越到启动目录之外（原来已有越界校验，这里再确认）
        raw_path = "/raw/..%2Foutside_scope%2Fsecret.txt"
        try:
            status, body, _ = self._get(raw_path)
            leaked = b"TOP SECRET" in body
        except urllib.error.HTTPError as exc:
            leaked = False
            self.assertIn(exc.code, (400, 403, 404))
        self.assertFalse(leaked)

    def test_root_switch_and_listdirs(self):
        status, body, _ = self._get("/api/listdirs?path=" + urllib.parse.quote(str(self.root)))
        data = json.loads(body)
        self.assertIn("deck-a", [d["name"] for d in data["dirs"]])

        status, body, _ = self._get("/api/bootstrap")
        token = json.loads(body)["token"]
        status, data = self._post("/api/root", {"path": str(self.root / "deck-a")}, token)
        self.assertEqual(data["root"], str((self.root / "deck-a").resolve()))
        # 根目录本身就是一份多文件工程 → 相对 ID 为 "."
        self.assertEqual([d["id"] for d in data["decks"]], ["."])
        status, body, _ = self._get("/api/deck?id=.")
        loaded = json.loads(body)["deck"]
        self.assertEqual(loaded["kind"], "multi")
        self.assertTrue(loaded["baseUrl"].startswith("/raw/slides/"))
        status, body, _ = self._get("/api/slide-preview?id=.&index=0")
        self.assertIn("第一页内容", body.decode("utf-8"))

        # 越界目录被拒绝
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._post("/api/root", {"path": str(self.root / "no-such-dir")}, token)
        self.assertEqual(ctx.exception.code, 400)


# ---------------------------------------------------------------------------
# 启动时输入路径
# ---------------------------------------------------------------------------


class StartupPathTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.deck = self.base / "a" / "deck"
        self.deck.mkdir(parents=True)
        (self.deck / "index.html").write_text("<html><body>deck</body></html>", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_resolve_directory_relative_quoted_file(self):
        root, initial = ENTRY.resolve_target(str(self.deck), self.base)
        self.assertEqual(root, self.deck.resolve())
        self.assertIsNone(initial)

        root, initial = ENTRY.resolve_target("a/deck", self.base)  # 相对当前目录
        self.assertEqual(root, self.deck.resolve())

        root, initial = ENTRY.resolve_target('"' + str(self.deck / "index.html") + '"', self.base)
        self.assertEqual(root, self.deck.resolve())
        self.assertEqual(initial, "index.html")

        root, initial = ENTRY.resolve_target("  ", self.base)  # 空输入 = 默认目录
        self.assertEqual(root, self.base.resolve())

    def test_deck_id_for_file(self):
        # 目录级根：输入多文件工程的 index.html → 直接定位到该工程
        multi = self.base / "multi"
        (multi / "slides").mkdir(parents=True)
        (multi / "slides" / "1.html").write_text("<html><body>s1</body></html>", encoding="utf-8")
        (multi / "index.html").write_text(
            'window.DECK_MANIFEST = [{"file": "slides/1.html", "label": "x"}];', encoding="utf-8")
        self.assertEqual(D.deck_id_for_file(self.base, multi / "index.html"), "multi")
        # root 就是 deck 目录 → ID 为 "."
        self.assertEqual(D.deck_id_for_file(multi, multi / "index.html"), ".")
        # 单文件离线版 / 普通单页 → ID 是文件名
        single = self.base / "offline.html"
        single.write_text("<html><body>hi</body></html>", encoding="utf-8")
        self.assertEqual(D.deck_id_for_file(self.base, single), "offline.html")
        self.assertIsNone(D.deck_id_for_file(self.base, self.base / "note.txt"))

    def test_resolve_invalid(self):
        with self.assertRaises(ValueError):
            ENTRY.resolve_target("no-such-path-xyz", self.base)
        txt = self.base / "note.txt"
        txt.write_text("x", encoding="utf-8")
        with self.assertRaises(ValueError):
            ENTRY.resolve_target(str(txt), self.base)

    def test_prompt_retries_then_accepts(self):
        answers = iter(["no-such-path-xyz", str(self.deck)])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            got = ENTRY.prompt_for_target(self.base, ask=lambda _p: next(answers))
        self.assertEqual(got[0], self.deck.resolve())
        self.assertIsNone(got[1])
        self.assertIn("路径不存在", out.getvalue())

    def test_prompt_enter_uses_default_and_q_quits(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            got = ENTRY.prompt_for_target(self.base, ask=lambda _p: "")
        self.assertEqual(got[0], self.base.resolve())
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertIsNone(ENTRY.prompt_for_target(self.base, ask=lambda _p: "q"))

    def test_prompt_answers_file_path(self):
        with contextlib.redirect_stdout(io.StringIO()):
            got = ENTRY.prompt_for_target(
                self.base, ask=lambda _p: str(self.deck / "index.html"))
        self.assertEqual(got, (self.deck.resolve(), "index.html"))


class ServerInitialDeckTests(TempFixture):
    def setUp(self):
        super().setUp()
        make_multi_deck(self.root)
        make_single_deck(self.root)
        self.server, self.url = SRV.create_server(self.root, 0, initial_deck="deck-a")
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.cookie = _auth_setup_admin(self.url)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        super().tearDown()

    def _get(self, path):
        req = urllib.request.Request(self.url.rstrip("/") + path)
        if getattr(self, "cookie", None):
            req.add_header("Cookie", self.cookie)
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode("utf-8"))

    def _post(self, path, payload, token):
        headers = {"Content-Type": "application/json", "X-Editor-Token": token}
        if getattr(self, "cookie", None):
            headers["Cookie"] = self.cookie
        req = urllib.request.Request(
            self.url.rstrip("/") + path,
            data=json.dumps(payload).encode("utf-8"), method="POST",
            headers=headers)
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode("utf-8"))

    def test_bootstrap_exposes_initial_deck_and_vendor_script(self):
        data = self._get("/api/bootstrap")
        self.assertEqual(data["initialDeck"], "deck-a")
        # 内置的 Vanilla-Tilt 兼容脚本可被页面读取
        with urllib.request.urlopen(self.url.rstrip("/") + "/static/vendor/vanilla-tilt.min.js", timeout=5) as r:
            body = r.read().decode("utf-8")
        self.assertIn("VanillaTilt", body)
        self.assertLess(len(body), 20000)

    def test_root_post_with_html_file_opens_that_deck(self):
        token = self._get("/api/bootstrap")["token"]
        target = self.root / "deck-a" / "index.html"
        data = self._post("/api/root", {"path": str(target)}, token)
        self.assertEqual(Path(data["root"]), (self.root / "deck-a").resolve())
        # root 恰好是 deck 目录时，它的 index.html 在发现结果里的 ID 是 "."
        self.assertEqual(data["initialDeck"], ".")
        self.assertIn(".", [d["id"] for d in data["decks"]])

    def test_root_switch_clears_initial_deck(self):
        token = self._get("/api/bootstrap")["token"]
        data = self._post("/api/root", {"path": str(self.root)}, token)
        self.assertEqual(data["root"], str(self.root.resolve()))
        self.assertIsNone(data.get("initialDeck"))


# ---------------------------------------------------------------------------
# 自动更新（版本排序 / 资产选择 / 本地 HTTP 模拟下载校验）
# ---------------------------------------------------------------------------


def _serve_routes(routes: dict[str, bytes]):
    """给测试用的极简 HTTP 文件服务，返回 (server, base_url)。"""

    class H(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            path = urllib.parse.urlsplit(self.path).path
            data = routes.get(path)
            if data is None:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):  # noqa: D401
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    t.start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


class UpdaterTests(unittest.TestCase):
    def test_suffix_order_test_lt_plain_lt_beta(self):
        self.assertTrue(U.is_newer("0.1.0", "0.1.0.test"))
        self.assertTrue(U.is_newer("0.1.0.beta", "0.1.0"))
        self.assertTrue(U.is_newer("0.1.0.beta", "0.1.0.test"))
        self.assertFalse(U.is_newer("0.1.0.test", "0.1.0"))
        self.assertFalse(U.is_newer("0.1.0", "0.1.0.beta"))
        self.assertFalse(U.is_newer("0.1.0", "0.1.0"))
        self.assertFalse(U.is_newer("not-a-version", "0.1.0"))

    def test_numeric_core_always_wins(self):
        self.assertTrue(U.is_newer("0.2.0.test", "0.1.0.beta"))
        self.assertTrue(U.is_newer("0.1.1.test", "0.1.0.beta"))
        self.assertTrue(U.is_newer("1.0.0", "0.99.99.beta"))
        self.assertFalse(U.is_newer("0.1.0.beta", "0.1.1.test"))
        self.assertTrue(U.is_newer("v0.1.0", "0.0.9"))

    def test_select_asset_and_checksum(self):
        release = {"assets": [
            {"name": "notes.txt", "size": 1},
            {"name": "html-pptx.exe", "size": 10},
            {"name": "HTML-PPTX.exe.sha256", "size": 80},
        ]}
        self.assertEqual(U.select_asset(release)["size"], 10)
        self.assertEqual(U.find_checksum_asset(release)["name"], "HTML-PPTX.exe.sha256")
        self.assertEqual(U.parse_checksum("abc " + "a" * 64 + "\n"), "a" * 64)
        self.assertIsNone(U.parse_checksum("no checksum here"))

    def test_fetch_release_picks_newest_by_custom_order(self):
        items = [
            {"tag_name": "0.1.0.test", "draft": False, "prerelease": True, "assets": []},
            {"tag_name": "0.1.0", "draft": False, "prerelease": False, "assets": []},
            {"tag_name": "0.1.0.beta", "draft": False, "prerelease": True, "assets": []},
            {"tag_name": "0.2.0.test", "draft": True, "prerelease": True, "assets": []},
            {"tag_name": "junk", "draft": False, "assets": []},
        ]
        routes = {"/releases": json.dumps(items).encode("utf-8")}
        srv, base = _serve_routes(routes)
        try:
            state = types.SimpleNamespace(
                root=Path("."), last_deck=None, client_dirty=False, client_heartbeat=0.0)
            svc = U.UpdateService(state, lambda: [], "0.1.0.test", lambda: None,
                                  env={"PPT_EDITOR_UPDATE_URL": base + "/releases"})
            rel = svc._fetch_release()
            self.assertEqual(rel["tag_name"], "0.1.0.beta")  # beta > 无后缀 > test；草稿 0.2.0.test 忽略
            # 相对 0.1.0.test，最大的是 beta
            self.assertTrue(U.is_newer(rel["tag_name"], "0.1.0.test"))
        finally:
            srv.shutdown()
            srv.server_close()

    def test_download_and_checksum_local_http(self):
        fake_exe = b"MZ" + b"fake-binary" * 200
        digest = __import__("hashlib").sha256(fake_exe).hexdigest()
        routes = {
            "/exe": fake_exe,
            "/sum": (digest + "  HTML-PPTX.exe\n").encode("utf-8"),
        }
        srv, base = _serve_routes(routes)
        dest = None
        try:
            release = {"assets": [
                {"name": "HTML-PPTX.exe", "size": len(fake_exe),
                 "browser_download_url": base + "/exe"},
                {"name": "HTML-PPTX.exe.sha256", "size": 0,
                 "browser_download_url": base + "/sum"},
            ]}
            state = types.SimpleNamespace(
                root=Path("."), last_deck=None, client_dirty=False, client_heartbeat=0.0)
            svc = U.UpdateService(state, lambda: [], "0.0.1", lambda: None,
                                  env={"PPT_EDITOR_UPDATE_URL": base + "/releases"})
            dest = svc._download_release(release, U.select_asset(release), "9.9.9")
            self.assertTrue(dest.is_file())
            self.assertEqual(dest.read_bytes(), fake_exe)

            # 校验和不匹配时必须失败并清理 .part
            routes["/sum"] = (("0" * 64) + "  HTML-PPTX.exe\n").encode("utf-8")
            with self.assertRaises(Exception):
                svc._download_release(release, U.select_asset(release), "9.9.9")
        finally:
            srv.shutdown()
            srv.server_close()
            if dest is not None:
                Path(dest).unlink(missing_ok=True)
                Path(str(dest) + ".part").unlink(missing_ok=True)

    def test_updater_disabled_when_not_frozen(self):
        # 源码 / 测试运行时绝不自动替换（只有 PyInstaller 冻结的 Windows exe 才启用）
        self.assertFalse(U.updater_enabled())


# ---------------------------------------------------------------------------
# 对参考目录（C:\Users\Lenovo\Desktop\1）的真实结构检查（只读，不修改）
# ---------------------------------------------------------------------------


@unittest.skipUnless(REFERENCE_ROOT.is_dir(), "参考目录不存在，跳过真实结构检查")
class ReferenceStructureTests(unittest.TestCase):
    def test_reference_decks_discovered(self):
        items = D.discover_decks(REFERENCE_ROOT)
        ids = {d["id"]: d for d in items}
        self.assertIn("deck-3k", ids)
        self.assertEqual(ids["deck-3k"]["kind"], "multi")
        self.assertEqual(ids["deck-3k"]["slideCount"], 15)
        self.assertEqual(ids["deck-3k"]["width"], 2880)
        self.assertEqual(ids["deck-3k"]["height"], 1620)
        self.assertIn("design-demos/dir-1", ids)
        self.assertIn("design-demos/dir-2", ids)
        self.assertIn("design-demos/dir-3", ids)
        singles = [d for d in items if d["kind"] == "single"]
        self.assertEqual(len(singles), 2)
        self.assertTrue(all(d["slideCount"] == 15 for d in singles))
        sizes = {d["id"]: (d["width"], d["height"]) for d in singles}
        self.assertIn((2880, 1620), sizes.values())
        self.assertIn((3840, 2160), sizes.values())

    def test_reference_multi_load(self):
        deck = D.load_deck(REFERENCE_ROOT, "deck-3k")
        self.assertEqual(len(deck["slides"]), 15)
        self.assertEqual(deck["slides"][0]["file"], "slides/01-cover.html")
        self.assertIn("初二十五班", deck["slides"][0]["html"])

    def test_reference_single_load(self):
        name = "初二十五班2026-2027元旦晚会_3K离线版.html"
        deck = D.load_deck(REFERENCE_ROOT, name)
        self.assertEqual(deck["kind"], "single")
        self.assertEqual(len(deck["slides"]), 15)
        self.assertGreater(len(deck["sharedCss"]), 100000)
        self.assertIn("HAPPY NEW YEAR", deck["slides"][0]["html"])

    def test_reference_design_demo_loose_manifest(self):
        deck = D.load_deck(REFERENCE_ROOT, "design-demos/dir-1")
        self.assertEqual(deck["kind"], "multi")
        self.assertEqual(len(deck["slides"]), 2)
        self.assertEqual((deck["width"], deck["height"]), (1920, 1080))


if __name__ == "__main__":
    unittest.main(verbosity=2)
