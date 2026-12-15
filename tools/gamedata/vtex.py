"""Source 2 贴图（.vtex_c）→ PNG。只做了界面图标用到的几种格式：DXT1、DXT5、RGBA8888、BGRA8888，
以及直接内嵌 PNG 文件的 PNG_RGBA8888 / PNG_DXT5。

DATA 块（相对块开头）：
  0  u16 版本   2 u16 flags   4 4×f32 反射率
  20 u16 宽     22 u16 高      24 u16 深度
  26 u8 格式    27 u8 mip 层数  28 u32 picmip0
  32 u32 附加数据偏移（相对这个字段自己）  36 u32 附加数据条数
像素数据接在 DATA 块后面，一直到文件结尾，mip 从小到大排，所以最大的那层在最后。
附加数据里如果有"压缩过的 mip 大小"（类型 4，第一个 int 为 1），每层是单独的 LZ4 块。

界面图标大多编译时做了 YCoCg 转换（RED2 块的 m_SpecialDependencies 里有
"Texture Compiler Version Image YCoCg Conversion"）：DXT5 的 R/G 存 Co/Cg、B 存缩放、A 存亮度，
解完 DXT 还要转回 RGB，不然颜色发绿发白。
"""

import struct
import zlib

from . import kv3
from .kv3 import lz4_block

DXT1, DXT5, RGBA8888, BGRA8888 = 1, 2, 4, 28
PNG_FORMATS = (16, 18)  # 像素数据就是一个完整的 PNG 文件
BLOCK_BYTES = {DXT1: 8, DXT5: 16}
PIXEL_BYTES = {RGBA8888: 4, BGRA8888: 4}


def _blocks(res):
    _size, _hv, _v, block_off, count = struct.unpack_from("<IHHII", res, 0)
    p = 8 + block_off
    out = {}
    for _ in range(count):
        kind = res[p:p + 4].decode("ascii", "replace")
        off, size = struct.unpack_from("<II", res, p + 4)
        out[kind] = (p + 4 + off, size)
        p += 12
    return out


def _is_ycocg(res, blocks):
    if "RED2" in blocks:
        start, size = blocks["RED2"]
        return any(b"YCoCg Conversion" in s for s in kv3.strings(res[start:start + size]))
    if "REDI" in blocks:  # 老格式的资源信息块，不是 KV3，直接找字符串
        start, size = blocks["REDI"]
        return b"YCoCg Conversion" in res[start:start + size]
    return False


def _from_ycocg(rgba):
    out = bytearray(len(rgba))
    for i in range(0, len(rgba), 4):
        co_raw, cg_raw, scale, y = rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]
        s = (scale >> 3) + 1
        co, cg = int((co_raw - 128) / s), int((cg_raw - 128) / s)
        out[i] = min(255, max(0, y + co - cg))
        out[i + 1] = min(255, max(0, y + cg))
        out[i + 2] = min(255, max(0, y - co - cg))
        out[i + 3] = 255
    return bytes(out)


def _mip_size(fmt, w, h):
    if fmt in BLOCK_BYTES:
        return max(1, (w + 3) // 4) * max(1, (h + 3) // 4) * BLOCK_BYTES[fmt]
    return w * h * PIXEL_BYTES[fmt]


def to_png(res, shrink_from=None):
    """整个 .vtex_c → PNG 字节。宽高都不小于 shrink_from 时缩小一半（内嵌 PNG 的原样输出）"""
    blocks = _blocks(res)
    start, size = blocks["DATA"]
    fmt = res[start + 26]
    if fmt in PNG_FORMATS:
        pixels = res[start + size:]
        i = pixels.find(b"\x89PNG")
        j = pixels.find(b"IEND", i)
        if i < 0 or j < 0:
            raise ValueError("内嵌 PNG 找不到")
        return bytes(pixels[i:j + 8])
    w, h, rgba = load(res)
    if shrink_from and w >= shrink_from and h >= shrink_from:
        w, h, rgba = shrink(w, h, rgba, 2)
    return png(w, h, rgba)


def load(res):
    """→ (宽, 高, RGBA 字节)，取最大的那层 mip"""
    blocks = _blocks(res)
    start, size = blocks["DATA"]
    w, h, _depth, fmt, mips = struct.unpack_from("<HHHBB", res, start + 20)
    if fmt not in BLOCK_BYTES and fmt not in PIXEL_BYTES:
        raise ValueError(f"还没支持的贴图格式 {fmt}")
    extra_at = start + 32 + struct.unpack_from("<I", res, start + 32)[0]
    extra_count = struct.unpack_from("<I", res, start + 36)[0]
    compressed = None
    for i in range(extra_count):
        p = extra_at + i * 12
        kind, off, _sz = struct.unpack_from("<III", res, p)
        if kind == 4:
            q = p + 4 + off
            flag, _unk, n = struct.unpack_from("<iii", res, q)
            if flag == 1:
                compressed = struct.unpack_from(f"<{n}i", res, q + 12)

    pixels = res[start + size:]
    want = _mip_size(fmt, w, h)
    if compressed:
        last = sum(compressed[:-1])
        raw = lz4_block(pixels[last:last + compressed[-1]], want)
    else:
        raw = pixels[len(pixels) - want:]
    if len(raw) != want:
        raise ValueError(f"像素数据 {len(raw)} 字节，应为 {want}")

    if fmt == RGBA8888:
        return w, h, bytes(raw)
    if fmt == BGRA8888:
        out = bytearray(raw)
        out[0::4], out[2::4] = raw[2::4], raw[0::4]
        return w, h, bytes(out)
    rgba = _decode_dxt(raw, w, h, fmt == DXT5)
    return w, h, _from_ycocg(rgba) if _is_ycocg(res, blocks) else rgba


def _rgb565(c):
    r, g, b = (c >> 11) & 31, (c >> 5) & 63, c & 31
    return (r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2)


def _decode_dxt(raw, w, h, has_alpha):
    out = bytearray(w * h * 4)
    bw, bh = (w + 3) // 4, (h + 3) // 4
    step = 16 if has_alpha else 8
    p = 0
    for by in range(bh):
        for bx in range(bw):
            if has_alpha:
                a0, a1 = raw[p], raw[p + 1]
                abits = int.from_bytes(raw[p + 2:p + 8], "little")
                if a0 > a1:
                    alphas = [a0, a1] + [((7 - i) * a0 + i * a1) // 7 for i in range(1, 7)]
                else:
                    alphas = [a0, a1] + [((5 - i) * a0 + i * a1) // 5 for i in range(1, 5)] + [0, 255]
                q = p + 8
            else:
                q = p
            c0, c1, cbits = struct.unpack_from("<HHI", raw, q)
            r0, r1 = _rgb565(c0), _rgb565(c1)
            if has_alpha or c0 > c1:
                colors = [r0 + (255,), r1 + (255,),
                          tuple((2 * x + y) // 3 for x, y in zip(r0, r1)) + (255,),
                          tuple((x + 2 * y) // 3 for x, y in zip(r0, r1)) + (255,)]
            else:
                colors = [r0 + (255,), r1 + (255,), tuple((x + y) // 2 for x, y in zip(r0, r1)) + (255,), (0, 0, 0, 0)]
            for i in range(16):
                x, y = bx * 4 + (i & 3), by * 4 + (i >> 2)
                if x >= w or y >= h:
                    continue
                r, g, b, a = colors[(cbits >> (2 * i)) & 3]
                if has_alpha:
                    a = alphas[(abits >> (3 * i)) & 7]
                o = (y * w + x) * 4
                out[o:o + 4] = bytes((r, g, b, a))
            p += step
    return bytes(out)


def shrink(w, h, rgba, factor):
    """按 factor 整数倍缩小（方框平均），图标在界面上显示得比原图小，没必要存原尺寸"""
    nw, nh = w // factor, h // factor
    out = bytearray(nw * nh * 4)
    n = factor * factor
    for y in range(nh):
        for x in range(nw):
            acc = [0, 0, 0, 0]
            for dy in range(factor):
                row = ((y * factor + dy) * w + x * factor) * 4
                for dx in range(factor):
                    o = row + dx * 4
                    for c in range(4):
                        acc[c] += rgba[o + c]
            o = (y * nw + x) * 4
            out[o:o + 4] = bytes(v // n for v in acc)
    return nw, nh, bytes(out)


def png(w, h, rgba):
    """RGBA → PNG 字节（每行用 Sub 过滤，压缩率比不过滤好不少）"""
    rows = bytearray()
    stride = w * 4
    for y in range(h):
        line = rgba[y * stride:(y + 1) * stride]
        rows.append(1)
        rows += line[:4]
        rows += bytes((line[i] - line[i - 4]) & 255 for i in range(4, stride))

    def chunk(kind, data):
        c = kind + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    head = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")
