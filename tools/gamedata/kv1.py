"""Valve KeyValues 文本格式（items.txt、npc_items_custom.txt、本地化文件这些）。

  "key" "value"
  "key" { "子key" "值" ... }

支持 // 注释、[$WIN32] 这种平台条件（直接忽略）、#base 引用（跳过，不展开）、
字符串里的 \\n \\t \\" \\\\ 转义。同一层出现重复的 key 时后面的覆盖前面的。
"""

import re

_TOKEN = re.compile(r'\s+|//[^\n]*|"((?:[^"\\]|\\.)*)"|([{}])|(\[[^\]\n]*\])|([^\s{}"]+)', re.S)
_ESCAPES = {"n": "\n", "t": "\t", "\\": "\\", '"': '"'}


def decode_text(raw):
    """游戏里的文本文件有 UTF-16（本地化）也有 UTF-8（带不带 BOM 都有）"""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig", "replace")


def _unescape(s):
    if "\\" not in s:
        return s
    return re.sub(r"\\(.)", lambda m: _ESCAPES.get(m.group(1), "\\" + m.group(1)), s)


def _tokens(text):
    """→ (是不是括号, 内容)。分开标出来，免得把字符串 "{" 当成块开始"""
    for m in _TOKEN.finditer(text):
        quoted, brace, _cond, bare = m.groups()
        if quoted is not None:
            yield False, _unescape(quoted)
        elif brace:
            yield True, brace
        elif bare:
            yield False, bare
        # 空白、注释、平台条件都丢掉


def loads(text):
    """KV 文本 → dict。顶层一般只有一个 key（"DOTAAbilities"、"lang"），原样保留。"""
    root = {}
    stack = [root]
    key = None
    toks = _tokens(text)
    for brace, tok in toks:
        cur = stack[-1]
        if key is None:
            if brace and tok == "}":
                if len(stack) == 1:
                    raise ValueError("多出来的 }")
                stack.pop()
            elif brace:
                raise ValueError("{ 前面缺 key")
            elif tok in ("#base", "#include"):
                next(toks, None)
            else:
                key = tok
        else:
            if brace and tok == "{":
                child = {}
                cur[key] = child
                stack.append(child)
            elif brace:
                raise ValueError(f"{key} 后面缺值")
            else:
                cur[key] = tok
            key = None
    if len(stack) != 1 or key is not None:
        raise ValueError("文件在块中间结束了")
    return root


def load_bytes(raw):
    return loads(decode_text(raw))


def first_block(doc):
    """取顶层唯一那个块的内容（"DOTAAbilities" { ... } → { ... }）"""
    if len(doc) != 1:
        raise ValueError(f"顶层应只有一个块，实际 {list(doc)[:5]}")
    return next(iter(doc.values()))
