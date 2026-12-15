"""Valve VPK v1/v2 包（game/dota/pak01_dir.vpk 加 pak01_NNN.vpk 分卷）。

目录树的结构：扩展名 → 路径 → 文件名，三层都是 \\0 结尾的字符串，空串表示这一层结束。
每个文件条目是 CRC、预载字节数、分卷号、偏移、长度、结束标记（0xFFFF），
后面紧跟预载字节。分卷号 0x7FFF 表示数据就在目录文件里，树后面。
"""

import struct
from pathlib import Path

INLINE = 0x7FFF


class Vpk:
    def __init__(self, dir_path):
        self.dir_path = Path(dir_path)
        data = self.dir_path.read_bytes()
        sig, ver, tree_size = struct.unpack_from("<III", data, 0)
        if sig != 0x55AA1234:
            raise ValueError(f"{dir_path} 不是 VPK")
        header = 28 if ver == 2 else 12
        self._data = data
        self._tree_end = header + tree_size
        self._index = {}
        p = header

        def cstr():
            nonlocal p
            j = data.index(b"\0", p)
            s = data[p:j].decode("utf-8", "replace")
            p = j + 1
            return s

        while p < self._tree_end:
            ext = cstr()
            if not ext:
                break
            while True:
                path = cstr()
                if not path:
                    break
                while True:
                    name = cstr()
                    if not name:
                        break
                    _crc, preload, arc, off, length, _term = struct.unpack_from("<IHHIIH", data, p)
                    p += 18
                    full = f"{name}.{ext}" if path == " " else f"{path}/{name}.{ext}"
                    self._index[full] = (p, preload, arc, off, length)
                    p += preload

    def __contains__(self, path):
        return path in self._index

    def files(self):
        return self._index.keys()

    def read(self, path):
        try:
            pre_at, preload, arc, off, length = self._index[path]
        except KeyError:
            raise FileNotFoundError(f"VPK 里没有 {path}") from None
        pre = self._data[pre_at:pre_at + preload]
        if not length:
            return pre
        if arc == INLINE:
            start = self._tree_end + off
            return pre + self._data[start:start + length]
        part = self.dir_path.with_name(self.dir_path.name.replace("_dir.vpk", f"_{arc:03d}.vpk"))
        with open(part, "rb") as f:
            f.seek(off)
            return pre + f.read(length)
