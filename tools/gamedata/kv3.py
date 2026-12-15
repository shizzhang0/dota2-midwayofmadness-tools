"""Source 2 编译资源里的 KV3 二进制（.vdata_c 的 DATA 块），只做了 v5 + LZ4。

活动的池子定义（scripts/dark_carnival_game_mode_item_pool.vdata_c 等）就是这种格式。
格式没有官方文档，下面的布局是对着这几个文件解出来的；解完会检查每段数据都刚好用完、
结束标记对得上，布局猜错了会直接报错，不会悄悄给出错的数据。

  头部 30 个 u32（120 字节）：
    w0 魔数 0x4B563305   w5 压缩方式（1 = LZ4）
    w7/w8/w9  buffer1 的字节数 / int 个数 / 8 字节值个数
    w10 类型字节数       w18–21 buffer1、buffer2 的解压后 / 压缩后大小
    w22–25 buffer2 的字节数 / 2 字节值个数 / int 个数 / 8 字节值个数
    w27 对象个数
  后面是两个 LZ4 块：
    buffer1：字符串（在字节段里）→ int（第一个是字符串个数）→ 8 字节值。
             除字符串外的部分是类型 25（辅助缓冲区数组）的元素。
    buffer2：每个对象的成员数 → 字节 → 2 字节 → int → 8 字节 → 类型 → 结束标记 0xFFEEDD00。
  每段只在有内容时才按自己的宽度对齐。
"""

import struct

MAGIC_V5 = 0x4B563305
END_MARKER = 0xFFEEDD00


def load(resource):
    """整个 .vdata_c 文件的字节 → Python 对象（dict / list / str / 数字）"""
    return decode(data_block(resource))


def data_block(res):
    _size, _hv, _v, block_off, block_count = struct.unpack_from("<IHHII", res, 0)
    p = 8 + block_off
    for _ in range(block_count):
        kind = res[p:p + 4]
        off, size = struct.unpack_from("<II", res, p + 4)
        if kind == b"DATA":
            start = p + 4 + off
            return res[start:start + size]
        p += 12
    raise ValueError("资源里没有 DATA 块")


def lz4_block(src, out_size):
    dst = bytearray()
    i = 0
    while i < len(src):
        token = src[i]
        i += 1
        lit = token >> 4
        if lit == 15:
            while True:
                b = src[i]
                i += 1
                lit += b
                if b != 255:
                    break
        dst += src[i:i + lit]
        i += lit
        if i >= len(src):
            break
        off = src[i] | (src[i + 1] << 8)
        i += 2
        match = token & 15
        if match == 15:
            while True:
                b = src[i]
                i += 1
                match += b
                if b != 255:
                    break
        match += 4
        start = len(dst) - off
        for k in range(match):  # 可能和自己重叠，只能逐字节复制
            dst.append(dst[start + k])
    if len(dst) != out_size:
        raise ValueError(f"LZ4 解出 {len(dst)} 字节，应为 {out_size}")
    return bytes(dst)


class _Stream:
    def __init__(self, items):
        self.items, self.i = items, 0

    def next(self):
        v = self.items[self.i]
        self.i += 1
        return v

    def left(self):
        return len(self.items) - self.i


def _align(p, n):
    return (p + n - 1) & ~(n - 1)


class _Streams:
    """一组数据流：字节、2 字节、4 字节、8 字节（8 字节先存原始字节，按类型再解释）"""

    def __init__(self, buf, p, n_bytes, n_shorts, n_ints, n_eight):
        self.bytes = _Stream(buf[p:p + n_bytes])
        p += n_bytes
        if n_shorts:
            p = _align(p, 2)
        self.shorts = _Stream(struct.unpack_from(f"<{n_shorts}h", buf, p))
        p += n_shorts * 2
        if n_ints:
            p = _align(p, 4)
        self.ints = _Stream(struct.unpack_from(f"<{n_ints}i", buf, p))
        p += n_ints * 4
        if n_eight:
            p = _align(p, 8)
        self.eight = _Stream([buf[p + k * 8:p + k * 8 + 8] for k in range(n_eight)])
        self.end = p + n_eight * 8

    def left(self):
        return {k: s.left() for k, s in vars(self).items() if isinstance(s, _Stream) and s.left()}


def strings(data):
    """只取字符串表，不解结构。贴图的资源信息块里有还没支持的类型，但要找的标记都在字符串里"""
    w = struct.unpack_from("<30I", data, 0)
    if w[0] != MAGIC_V5 or w[5] != 1:
        raise ValueError("不是 LZ4 压缩的 KV3 v5")
    b1 = lz4_block(data[120:120 + w[19]], w[18])
    n_strings = struct.unpack_from("<i", b1, _align(w[7], 4))[0]
    return b1[:w[7]].split(b"\0")[:n_strings]


def decode(data):
    w = struct.unpack_from("<30I", data, 0)
    if w[0] != MAGIC_V5:
        raise ValueError(f"不是 KV3 v5：{w[0]:#x}")
    if w[5] != 1:
        raise ValueError(f"只支持 LZ4 压缩（compression={w[5]}）")
    n_bytes1, n_ints1, n_eight1 = w[7], w[8], w[9]
    n_types = w[10]
    u1, c1, u2, c2 = w[18:22]
    n_bytes2, n_shorts2, n_ints2, n_eight2 = w[22:26]
    n_objects = w[27]
    b1 = lz4_block(data[120:120 + c1], u1)
    b2 = lz4_block(data[120 + c1:120 + c1 + c2], u2)

    aux = _Streams(b1, 0, n_bytes1, 0, n_ints1, n_eight1)
    if aux.end != len(b1):
        raise ValueError(f"buffer1 长度对不上：{aux.end} != {len(b1)}")
    n_strings = aux.ints.next()
    raw = b1[:n_bytes1]
    strings, p = [], 0
    for _ in range(n_strings):
        j = raw.index(b"\0", p)
        strings.append(raw[p:j].decode("utf-8"))
        p = j + 1
    aux.bytes.i = p  # 字符串后面剩下的字节（如果有）是辅助数组的数据

    members = _Stream(struct.unpack_from(f"<{n_objects}i", b2, 0))
    main = _Streams(b2, n_objects * 4, n_bytes2, n_shorts2, n_ints2, n_eight2)
    types = _Stream(b2[main.end:main.end + n_types])
    marker = struct.unpack_from("<I", b2, main.end + n_types)[0]
    if marker != END_MARKER or main.end + n_types + 4 != len(b2):
        raise ValueError(f"结束标记不对：{marker:#x}（布局猜错了）")

    def next_type():
        t = types.next()
        if t & 0x80:  # 带标记（资源引用之类），标记字节跟在后面
            types.next()
            t &= 0x3F
        return t

    def value(t, s):
        if t == 1:
            return None
        if t == 2:
            return s.bytes.next() != 0
        if t in (3, 4, 5):
            return struct.unpack({3: "<q", 4: "<Q", 5: "<d"}[t], s.eight.next())[0]
        if t == 6:
            i = main.ints.next()  # 字符串下标总在主 int 流里
            return "" if i < 0 else strings[i]
        if t == 8:
            return [value(next_type(), s) for _ in range(s.ints.next())]
        if t == 9:
            obj = {}
            for _ in range(members.next()):
                key = strings[main.ints.next()]
                obj[key] = value(next_type(), main)
            return obj
        if t == 10:
            n = s.ints.next()
            et = next_type()
            return [value(et, s) for _ in range(n)]
        if t == 11:
            return s.ints.next()
        if t == 12:
            return s.ints.next() & 0xFFFFFFFF
        if t in (13, 14):
            return t == 13
        if t in (15, 16):
            return t - 15
        if t in (17, 18):
            return float(t - 17)
        if t == 19:
            return round(struct.unpack("<f", struct.pack("<i", s.ints.next()))[0], 6)
        if t in (20, 21):
            v = s.shorts.next()
            return v if t == 20 else v & 0xFFFF
        if t == 23:
            return s.bytes.next()
        if t == 24:
            n = main.bytes.next()
            et = next_type()
            return [value(et, main) for _ in range(n)]
        if t == 25:
            n = main.bytes.next()
            et = next_type()
            return [value(et, aux) for _ in range(n)]
        raise ValueError(f"还没支持的 KV3 类型 {t}")

    root = value(next_type(), main)
    left = {"对象": members.left(), "类型": types.left(),
            **{"主" + k: v for k, v in main.left().items()},
            **{"辅" + k: v for k, v in aux.left().items()}}
    left = {k: v for k, v in left.items() if v}
    if left:
        raise ValueError(f"有数据没用完：{left}")
    return root
