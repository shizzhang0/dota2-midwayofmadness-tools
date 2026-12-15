"""还原一局录制的过程：状态变化、英雄阵亡、技能栏、小地图单位的出场时间、事件类型。

用法：python tools/match_timeline.py <录制>...

活动玩法里 GSI 不直接给关卡进度（map 段没有新字段，events 只有普通的 CHAT_MESSAGE_*），
关卡推进只能从小地图上什么时候出现了什么怪看出来，所以单位按首次出现排序列出。
见 docs/gsi-dark-carnival.md。
"""

import gzip
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path


def clock(c):
    if c is None:
        return "  ?  "
    sign = "-" if c < 0 else ""
    c = abs(int(c))
    return f"{sign}{c // 60}:{c % 60:02d}"


def load(f: Path):
    pkts = []
    opener = gzip.open if f.suffix == ".gz" else open
    try:
        with opener(f, "rt", encoding="utf-8") as fh:
            for line in fh:
                try:
                    pkts.append(json.loads(line))
                except ValueError:
                    pass  # 进程被杀时最后一行可能是半截
    except (OSError, EOFError) as e:
        print(f"注意：{f.name} 没读完（{e}），按已读到的部分算", file=sys.stderr)
    return pkts


def report(f: Path):
    pkts = load(f)
    print("=" * 80)
    print(f"{f.name}：{len(pkts)} 包")
    at = lambda p: (p.get("map") or {}).get("clock_time")

    # map：状态变化和最后的样子
    states, last_map = [], {}
    for p in pkts:
        m = p.get("map") or {}
        last_map.update(m)
        st = (m.get("game_state"), m.get("win_team"), m.get("paused"))
        if st[0] and (not states or states[-1][1:] != st):
            states.append((m.get("clock_time"),) + st)
    print("状态（时钟, game_state, win_team, paused）：")
    for c, gs, win, paused in states:
        print(f"  {clock(c):>6}  {gs}  win={win}  paused={paused}")
    keys = ("name", "customgamename", "radiant_score", "dire_score", "win_team")
    print("最后的 map：", {k: last_map.get(k) for k in keys})

    # 英雄和玩家
    hero = next((p["hero"]["name"] for p in pkts if (p.get("hero") or {}).get("name")), None)
    deaths, alive, level = [], True, 0
    for p in pkts:
        h = p.get("hero") or {}
        if "alive" in h:
            if alive and h["alive"] is False:
                deaths.append(clock(at(p)))
            alive = h["alive"]
        level = max(level, h.get("level") or 0)
    player = {}
    for p in pkts:
        player.update({k: v for k, v in (p.get("player") or {}).items() if not isinstance(v, dict)})
    print(f"英雄 {hero}，最高 {level} 级，阵亡 {len(deaths)} 次：{', '.join(deaths)}")
    keys = ("team_name", "kills", "deaths", "assists", "last_hits", "gpm", "xpm")
    print("最后的 player：", {k: player.get(k) for k in keys})

    # 技能栏：小游戏会临时替换栏位，所以按（栏位, 名字）统计
    slots = Counter()
    for p in pkts:
        for s, a in (p.get("abilities") or {}).items():
            slots[(s, a.get("name"))] += 1
    print("技能栏（栏位: 名字 ×包数）：")
    for (s, n), c in sorted(slots.items()):
        print(f"  {s}: {n} ×{c}")
    neutral = Counter()
    for p in pkts:
        for s, it in (p.get("items") or {}).items():
            if s.startswith("neutral") and isinstance(it, dict) and it.get("name") not in (None, "empty"):
                neutral[it["name"]] += 1
    print("中立栏：", dict(neutral))

    # 小地图单位：首次 / 最后出现、同时最多几个、阵营
    span, peak, teams = {}, Counter(), defaultdict(set)
    for p in pkts:
        c, n = at(p), Counter()
        for o in (p.get("minimap") or {}).values():
            if not isinstance(o, dict):
                continue
            u = o.get("unitname") or o.get("name") or o.get("image")
            n[u] += 1
            if o.get("team") is not None:
                teams[u].add(o["team"])
            span.setdefault(u, [c, c])[1] = c
        for u, k in n.items():
            peak[u] = max(peak[u], k)
    print(f"小地图单位 {len(span)} 种（首次 ~ 最后，同时最多，阵营）：")
    for u, (a, b) in sorted(span.items(), key=lambda kv: kv[1][0] if kv[1][0] is not None else -1e9):
        print(f"  {clock(a):>6} ~ {clock(b):>6}  ×{peak[u]:<4} team={sorted(teams[u])}  {u}")

    # 事件：generic_event 的 data 是 JSON 字符串，按 type 统计
    kinds, gtypes = Counter(), Counter()
    for p in pkts:
        for e in p.get("events") or []:
            kinds[e.get("event_type")] += 1
            if e.get("event_type") == "generic_event":
                try:
                    gtypes[json.loads(e.get("data") or "{}").get("type", "?")] += 1
                except ValueError:
                    gtypes["(data 不是 JSON)"] += 1
    print("events：", dict(kinds))
    if gtypes:
        print("  generic_event 的 data.type：", dict(gtypes.most_common()))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for f in sys.argv[1:]:
        report(Path(f))


if __name__ == "__main__":
    main()
