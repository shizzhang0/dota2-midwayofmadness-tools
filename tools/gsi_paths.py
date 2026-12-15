"""列出 GSI 录制里出现过的字段，或者和基准录制对比，找出只在活动对局里出现的字段和取值。

用法：
  python tools/gsi_paths.py <录制>...                          列出所有字段
  python tools/gsi_paths.py <活动录制>... --baseline <标准局录制>...  只看活动独有的

录制文件是 records/ 下的 raw_*.jsonl.gz（一行一包，本项目和 dota2-game-helper2 的格式相同，
helper2 录的标准对局可以直接拿来当基准）。也认没压缩的 .jsonl。

路径怎么写：
- key 里的数字换成 #：player0…player9、o0…o167、ability0… 都算同一个字段
- 数组写成 []；字符串本身是 JSON 的（events[].data）拆开接着走，写成 {}
- 跳过顶层的 previously / added：它们是相对上一包的增量，结构和正文重复
"""

import argparse
import gzip
import json
import re
import sys
from collections import Counter
from pathlib import Path

SKIP_TOP = {"previously", "added"}
# 一个字段最多记多少种不同取值。超过的当作高基数（坐标、时间、名字……），对比取值时略过
MAX_VALUES = 200
DIGITS = re.compile(r"\d+")


class Stat:
    __slots__ = ("count", "types", "values", "overflow", "lo", "hi")

    def __init__(self):
        self.count = 0
        self.types = set()
        self.values = Counter()
        self.overflow = False
        self.lo = self.hi = None

    def add(self, v):
        self.count += 1
        self.types.add(type(v).__name__)
        if isinstance(v, bool) or v is None or isinstance(v, str):
            if v in self.values or len(self.values) < MAX_VALUES:
                self.values[v] += 1
            else:
                self.overflow = True
        elif isinstance(v, (int, float)):
            self.lo = v if self.lo is None else min(self.lo, v)
            self.hi = v if self.hi is None else max(self.hi, v)

    def sample(self, n=5):
        if self.values:
            vals = [repr(v) for v, _ in self.values.most_common(n)]
            more = "+" if self.overflow else ""
            return f"{len(self.values)}{more} 种：" + ", ".join(vals)
        if self.lo is not None:
            return f"{self.lo} … {self.hi}"
        return ""


def walk(o, path, stats, top=False):
    if isinstance(o, dict):
        if not o:
            stats.setdefault(path + "{empty}", Stat()).add(None)
        for k, v in o.items():
            if top and k in SKIP_TOP:
                continue
            key = DIGITS.sub("#", k)
            walk(v, f"{path}.{key}" if path else key, stats)
    elif isinstance(o, list):
        for item in o:
            walk(item, path + "[]", stats)
    elif isinstance(o, str) and o.startswith("{"):
        try:
            walk(json.loads(o), path + "{}", stats)
        except ValueError:
            stats.setdefault(path, Stat()).add(o)
    else:
        stats.setdefault(path, Stat()).add(o)


def load(files):
    stats, packets = {}, 0
    for f in files:
        opener = gzip.open if f.suffix == ".gz" else open
        try:
            with opener(f, "rt", encoding="utf-8") as fh:
                for line in fh:
                    try:
                        v = json.loads(line)
                    except ValueError:
                        continue  # 进程被杀时最后一行可能是半截
                    packets += 1
                    walk(v, "", stats, top=True)
        except (OSError, EOFError) as e:
            # gzip 没正常收尾（进程被杀）时读到末尾会报错，前面读到的照样算
            print(f"注意：{f.name} 没读完（{e}），按已读到的部分算", file=sys.stderr)
    return stats, packets


def show(stats, paths):
    width = max((len(p) for p in paths), default=0)
    for p in sorted(paths):
        s = stats[p]
        print(f"  {p:<{width}}  {s.count:>7}  {'/'.join(sorted(s.types)):<10}  {s.sample()}")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="+", type=Path)
    ap.add_argument("--baseline", nargs="+", type=Path, default=[])
    ap.add_argument("--limit", type=int, default=12, help="新取值每个字段最多列几个，0 = 全列（默认 12）")
    a = ap.parse_args()

    target, n = load(a.files)
    print(f"目标：{len(a.files)} 个文件，{n} 包，{len(target)} 个字段")
    if not a.baseline:
        show(target, target.keys())
        return

    base, bn = load(a.baseline)
    print(f"基准：{len(a.baseline)} 个文件，{bn} 包，{len(base)} 个字段\n")

    only = [p for p in target if p not in base]
    print(f"== 只在目标里出现的字段（{len(only)}）")
    show(target, only)

    print("\n== 两边都有、但目标里出现了新取值的字段（只比低基数的字符串字段）")
    for p in sorted(target):
        t, b = target[p], base.get(p)
        if b is None or not t.values or t.overflow or b.overflow:
            continue
        new = sorted((v for v in t.values if v not in b.values), key=lambda v: -t.values[v])
        if new:
            shown = new[: a.limit] if a.limit else new
            more = f" …（还有 {len(new) - len(shown)} 种，--limit 0 全列）" if len(shown) < len(new) else ""
            vals = ", ".join(repr(v) for v in shown)
            print(f"  {p}  新增 {len(new)} 种：{vals}{more}")

    gone = [p for p in base if p not in target]
    print(f"\n== 只在基准里出现的字段（{len(gone)}，目标里没有）")
    print("  " + ", ".join(sorted(gone)) if gone else "  （无）")


if __name__ == "__main__":
    main()
