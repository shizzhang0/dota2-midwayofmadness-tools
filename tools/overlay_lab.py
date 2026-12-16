#!/usr/bin/env python3
"""覆盖层测试台：在浏览器里模拟游戏画面和 GSI 数据，看覆盖层怎么显示、怎么操作。不需要 Dota，也不用编译程序。

    python tools/overlay_lab.py                # 起本地服务并打开浏览器
    python tools/overlay_lab.py --port 8078 --no-open

只在 127.0.0.1 上、以仓库为根提供 ui/ 和 tools/overlay-lab/ 两个目录（测试台和覆盖层要同源才能互相发消息），
别的路径一律 404，根路径跳到测试台。不让浏览器缓存：改了 ui/ 下的文件，测试台里点"重新载入覆盖层"或刷新就生效。
"""
import argparse
import functools
import http.server
import posixpath
import sys
import urllib.parse
import webbrowser
from pathlib import Path

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent.parent
LAB = "/tools/overlay-lab/"
ALLOWED = ("/ui/", LAB)


class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows 上 MIME 类型取自注册表，.js 有时被登记成 text/plain，浏览器就拒绝把它当 ES 模块加载
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".html": "text/html",
        ".png": "image/png",
        ".svg": "image/svg+xml",
    }

    def do_GET(self):
        if self._route():
            super().do_GET()

    def do_HEAD(self):
        if self._route():
            super().do_HEAD()

    def _route(self):
        """根路径跳到测试台；只放行 ui/ 和测试台自己，仓库里别的东西（.git、源码）不对外"""
        # 先解码、再规整：不然 /ui/%2e%2e/.git/config 这种绕得过前缀检查
        raw = urllib.parse.unquote(self.path.split("?", 1)[0].split("#", 1)[0])
        norm = posixpath.normpath(raw)
        if norm == "/" or (norm == LAB.rstrip("/") and not raw.endswith("/")):
            self.send_response(302)
            self.send_header("Location", LAB)
            self.end_headers()
            return False
        if "\\" in raw or not (norm + "/").startswith(ALLOWED):
            self.send_error(404)
            return False
        return True

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        # 每个图标一行太吵，只报出错的请求
        if len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8078)
    ap.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    args = ap.parse_args()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), functools.partial(Handler, directory=str(ROOT)))
    url = f"http://127.0.0.1:{args.port}{LAB}"
    print(f"覆盖层测试台：{url}（Ctrl+C 停止）", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
