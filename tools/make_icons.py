#!/usr/bin/env python3
"""从几何定义生成程序图标（PNG + ICO）和覆盖层小图标。

做法照搬 dota2-game-helper2 的 tools/make_icons.py：不依赖图形库，自带一个极小的光栅化器，
形状全是能直接判定"点在不在里面"的（圆角矩形、多边形、圆、圆环、粗线段、星形，可以做差集、旋转），
超采样抗锯齿，PNG 和 ICO 手写。

图案都在 100×100 的设计画布里，后画的盖住先画的。改图标就改 DESIGNS 里的定义，然后：

    python tools/make_icons.py              # 生成 CHOSEN 那一个
    python tools/make_icons.py --preview 目录  # 把所有候选各渲染几档尺寸，挑图标用
"""
import argparse
import math
import struct
import sys
import zlib
from pathlib import Path

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = ROOT / "src-tauri" / "icons"
UI_ICON = ROOT / "ui" / "img" / "app-icon.png"


# ---------------------------------------------------------------- 形状：(判定函数, 包围盒)

def rrect(x0, y0, x1, y1, r):
    def hit(x, y):
        if x < x0 or x > x1 or y < y0 or y > y1:
            return False
        cx = min(max(x, x0 + r), x1 - r)
        cy = min(max(y, y0 + r), y1 - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
    return hit, (x0, y0, x1, y1)


def poly(pts):
    def hit(x, y):
        inside = False
        n = len(pts)
        for i in range(n):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % n]
            if (y1 > y) != (y2 > y) and x < x1 + (y - y1) / (y2 - y1) * (x2 - x1):
                inside = not inside
        return inside
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return hit, (min(xs), min(ys), max(xs), max(ys))


def circle(cx, cy, r):
    return (lambda x, y: (x - cx) ** 2 + (y - cy) ** 2 <= r * r), (cx - r, cy - r, cx + r, cy + r)


def ring(cx, cy, r_out, r_in):
    def hit(x, y):
        d = (x - cx) ** 2 + (y - cy) ** 2
        return r_in * r_in <= d <= r_out * r_out
    return hit, (cx - r_out, cy - r_out, cx + r_out, cy + r_out)


def seg(x0, y0, x1, y1, w):
    """粗线段，两头是圆头"""
    dx, dy = x1 - x0, y1 - y0
    ll = dx * dx + dy * dy
    h = w / 2

    def hit(x, y):
        t = max(0.0, min(1.0, ((x - x0) * dx + (y - y0) * dy) / ll))
        px, py = x0 + t * dx - x, y0 + t * dy - y
        return px * px + py * py <= h * h
    return hit, (min(x0, x1) - h, min(y0, y1) - h, max(x0, x1) + h, max(y0, y1) + h)


def star(cx, cy, r_out, r_in, n=5, rot=-90.0):
    pts = []
    for i in range(n * 2):
        r = r_out if i % 2 == 0 else r_in
        a = math.radians(rot + i * 180.0 / n)
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return poly(pts)


def diff(a, *cuts):
    """a 减去 cuts"""
    def hit(x, y):
        return a[0](x, y) and not any(c[0](x, y) for c in cuts)
    return hit, a[1]


def inter(a, b):
    def hit(x, y):
        return a[0](x, y) and b[0](x, y)
    bx = (max(a[1][0], b[1][0]), max(a[1][1], b[1][1]), min(a[1][2], b[1][2]), min(a[1][3], b[1][3]))
    return hit, bx


def rotate(shape, cx, cy, deg):
    """整体绕 (cx, cy) 转 deg 度（屏幕坐标，顺时针为正）"""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))

    def hit(x, y):
        dx, dy = x - cx, y - cy
        return shape[0](cx + dx * c + dy * s, cy - dx * s + dy * c)
    x0, y0, x1, y1 = shape[1]
    corners = [(cx + (px - cx) * c - (py - cy) * s, cy + (px - cx) * s + (py - cy) * c)
               for px, py in ((x0, y0), (x1, y0), (x0, y1), (x1, y1))]
    xs, ys = [p[0] for p in corners], [p[1] for p in corners]
    return hit, (min(xs), min(ys), max(xs), max(ys))


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def vgrad(top, bottom, y0=4, y1=96):
    """竖直渐变：颜色随 y 变"""
    t0, b0 = rgb(top), rgb(bottom)

    def color(x, y):
        k = min(1.0, max(0.0, (y - y0) / (y1 - y0)))
        return tuple(t0[i] + (b0[i] - t0[i]) * k for i in range(3))
    return color


# ---------------------------------------------------------------- 候选图案

GOLD, GOLD_DK, CRIMSON, CREAM, INK = "#f6c448", "#c99a2e", "#c8384a", "#f3ecd9", "#1c1229"
BG = vgrad("#34204f", "#4a1633")  # 深紫到暗红，和覆盖层面板一个色调


def plate():
    """底板：圆角方块"""
    return [(rrect(4, 4, 96, 96, 22), BG)]


def tent():
    """马戏帐篷：金红相间的尖顶、波浪檐边、门帘，顶上一面小旗"""
    layers = plate()
    layers.append((seg(50, 9, 50, 22, 2.6), GOLD))
    layers.append((poly([(50, 9), (65, 12.5), (50, 16)]), CRIMSON))
    walls = rrect(23, 55, 77, 85, 2)
    layers.append((walls, CREAM))
    for i, x in enumerate(range(23, 77, 9)):  # 墙上的竖条纹
        if i % 2 == 0:
            layers.append((inter(walls, rrect(x, 55, x + 4.5, 85, 0)), "#e6d7b6"))
    layers.append((rrect(41, 64, 59, 85, 0), INK))
    layers.append((circle(50, 64, 9), INK))
    xs = [15 + 70 / 6 * i for i in range(7)]
    for i in range(6):  # 檐边的半圆，被屋顶盖住上半
        layers.append((circle((xs[i] + xs[i + 1]) / 2, 55, 70 / 12), GOLD if i % 2 == 0 else CRIMSON))
    for i in range(6):  # 屋顶条纹：从尖顶放射出去
        layers.append((poly([(50, 20), (xs[i], 55), (xs[i + 1], 55)]), GOLD if i % 2 == 0 else CRIMSON))
    return layers


def ticket():
    """入场门票：斜放的金色票，两侧缺口、一排撕票孔、中间一颗星"""
    layers = plate()
    body = rrect(12, 31, 88, 69, 5)
    holes = [circle(33, y, 1.7) for y in range(36, 66, 6)]
    shape = diff(body, circle(12, 50, 7), circle(88, 50, 7), *holes)
    stub = inter(shape, rrect(0, 0, 33, 100, 0))
    layers.append((rotate(shape, 50, 50, -14), GOLD))
    layers.append((rotate(stub, 50, 50, -14), CRIMSON))
    layers.append((rotate(star(60, 50, 14, 6), 50, 50, -14), INK))
    layers.append((rotate(circle(22, 50, 3.2), 50, 50, -14), GOLD))
    return layers


def wheel():
    """摩天轮：金色轮圈和辐条，一圈红白吊舱，底下一个 A 字支架"""
    layers = plate()
    cx, cy = 50, 44
    layers.append((seg(cx, cy, 31, 86, 5), GOLD_DK))
    layers.append((seg(cx, cy, 69, 86, 5), GOLD_DK))
    layers.append((rrect(22, 84, 78, 89, 2.5), GOLD_DK))
    layers.append((ring(cx, cy, 31, 26.5), GOLD))
    for i in range(8):
        a = math.radians(i * 45 + 22.5)
        layers.append((seg(cx, cy, cx + 28 * math.cos(a), cy + 28 * math.sin(a), 2.4), GOLD))
    for i in range(8):
        a = math.radians(i * 45)
        layers.append((circle(cx + 31 * math.cos(a), cy + 31 * math.sin(a), 5.4), CRIMSON if i % 2 == 0 else CREAM))
    layers.append((circle(cx, cy, 6), CRIMSON))
    layers.append((circle(cx, cy, 2.4), GOLD))
    return layers


DESIGNS = {"tent": tent, "ticket": ticket, "wheel": wheel}
CHOSEN = "tent"


# ---------------------------------------------------------------- 光栅化、PNG、ICO

def render(layers, size):
    """→ RGBA 字节。图层倒着找：每个采样点取最上面盖住它的那层的颜色"""
    ss = 4 if size <= 64 else 3 if size <= 128 else 2
    scale = 100.0 / size
    top_down = list(reversed(layers))
    out = bytearray()
    for py in range(size):
        y_lo, y_hi = py * scale, (py + 1) * scale
        row = [(s, c) for s, c in top_down if s[1][1] <= y_hi and s[1][3] >= y_lo]
        for px in range(size):
            x_lo, x_hi = px * scale, (px + 1) * scale
            here = [(s, c) for s, c in row if s[1][0] <= x_hi and s[1][2] >= x_lo]
            r = g = b = n = 0.0
            for sy in range(ss):
                uy = (py + (sy + 0.5) / ss) * scale
                for sx in range(ss):
                    ux = (px + (sx + 0.5) / ss) * scale
                    for shape, color in here:
                        if shape[0](ux, uy):
                            cr, cg, cb = color(ux, uy) if callable(color) else rgb(color)
                            r += cr
                            g += cg
                            b += cb
                            n += 1
                            break
            if n == 0:
                out += b"\x00\x00\x00\x00"
            else:
                # 颜色按盖住的采样点平均，透明度按覆盖率；混在一起算边缘会被透明的黑拉暗
                out += bytes((round(r / n), round(g / n), round(b / n), round(255 * n / (ss * ss))))
    return bytes(out)


def png(size, rgba):
    raw = b"".join(b"\x00" + rgba[y * size * 4:(y + 1) * size * 4] for y in range(size))

    def chunk(tag, data):
        c = tag + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def dib(size, rgba):
    """ICO 里的传统位图条目。**256 以下必须用它，不能用 PNG**：小尺寸的 PNG 条目资源管理器有些路径认不出，
    表现是 exe 图标换不掉、看着像缓存问题（helper2 踩过）"""
    hdr = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    xor = bytearray()
    for y in range(size - 1, -1, -1):  # 位图自下而上存
        for x in range(size):
            r, g, b, a = rgba[(y * size + x) * 4:(y * size + x) * 4 + 4]
            xor += bytes((b, g, r, a))
    stride = ((size + 31) // 32) * 4  # AND 掩码全 0 但必须在，每行 4 字节对齐
    return bytes(hdr) + bytes(xor) + bytes(stride * size)


def ico(entries):
    head = struct.pack("<HHH", 0, 1, len(entries))
    off = len(head) + 16 * len(entries)
    table, blobs = b"", b""
    for size, data in entries:
        table += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), off)
        blobs += data
        off += len(data)
    return head + table + blobs


# tauri.conf.json 的 bundle.icon 引用前三个和 icon.ico；icon.png 给 README
NAMED = {"32x32.png": 32, "128x128.png": 128, "128x128@2x.png": 256, "icon.png": 512}
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
UI_SIZE = 132  # 覆盖层小图标 44 CSS 像素，按 3 倍屏准备


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--preview", metavar="目录", help="把所有候选按几档尺寸渲染到这个目录，不动项目里的图标")
    args = ap.parse_args()

    if args.preview:
        out = Path(args.preview)
        out.mkdir(parents=True, exist_ok=True)
        for name, make in DESIGNS.items():
            layers = make()
            for s in (256, 66, 32, 16):
                (out / f"{name}_{s}.png").write_bytes(png(s, render(layers, s)))
            print(f"{name}: 256 / 66 / 32 / 16 → {out}")
        return

    layers = DESIGNS[CHOSEN]()
    pixels = {}

    def px(s):
        if s not in pixels:
            pixels[s] = render(layers, s)
        return pixels[s]

    for name, s in NAMED.items():
        (ICON_DIR / name).write_bytes(png(s, px(s)))
    entries = [(s, png(s, px(s)) if s >= 256 else dib(s, px(s))) for s in ICO_SIZES]
    (ICON_DIR / "icon.ico").write_bytes(ico(entries))
    UI_ICON.parent.mkdir(parents=True, exist_ok=True)
    UI_ICON.write_bytes(png(UI_SIZE, px(UI_SIZE)))
    print(f"图标 {CHOSEN}：{', '.join(NAMED)}、icon.ico（{ICO_SIZES}）→ {ICON_DIR}")
    print(f"覆盖层小图标 {UI_SIZE}px → {UI_ICON}")


if __name__ == "__main__":
    main()
