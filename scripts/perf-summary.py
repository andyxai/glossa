#!/usr/bin/env python3
"""汇总 perf.log 的耗时分布，供出口 4 采样使用。

用法：python3 scripts/perf-summary.py [日志路径] [--kind search]
默认读取 macOS 应用数据目录下的 logs/perf.log。
翻页 P95 至少需要 20 个样本；不足时只打印分布并给出提示。
"""

import json
import os
import sys
from pathlib import Path

DEFAULT_LOG = Path.home() / "Library/Application Support/com.glossa.reader/logs/perf.log"
KINDS = ("startup", "open", "page-turn", "search")
MIN_P95_SAMPLES = 20


def percentile(values, fraction):
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, int(round(fraction * (len(ordered) - 1)))))
    return ordered[index]


def main(argv):
    args = [item for item in argv if not item.startswith("--")]
    kind_filter = None
    for item in argv:
        if item.startswith("--kind="):
            kind_filter = item.split("=", 1)[1]
    path = Path(args[1]) if len(args) > 1 else DEFAULT_LOG
    if not path.exists():
        print(f"未找到 {path}；先在应用里完成启动、开书、翻页、搜索。")
        return 1

    buckets = {kind: [] for kind in KINDS}
    skipped = 0
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
            buckets.setdefault(row.get("kind"), []).append(float(row["ms"]))
        except (json.JSONDecodeError, KeyError, TypeError, ValueError):
            skipped += 1

    print(f"{'kind':10s} {'n':>3s} {'min':>8s} {'p50':>8s} {'p95':>8s} {'max':>8s}  判定")
    for kind in KINDS:
        values = buckets.get(kind, [])
        if kind_filter and kind != kind_filter:
            continue
        if not values:
            print(f"{kind:10s}   0        -        -        -        -  无样本")
            continue
        p95 = percentile(values, 0.95)
        note = ""
        if kind == "page-turn" and len(values) < MIN_P95_SAMPLES:
            note = f"样本不足 {MIN_P95_SAMPLES}，p95 仅供参考"
        print(
            f"{kind:10s} {len(values):3d} {min(values):8.1f} {percentile(values, 0.5):8.1f} "
            f"{p95:8.1f} {max(values):8.1f}  {note}"
        )
    if skipped:
        print(f"\n跳过无法解析的行：{skipped}")
    print("\n阈值（出口 4）：冷启动 ≤2000ms、打开 50MB ≤2000ms、翻页 p95 ≤100ms、百万字搜索 ≤1000ms。")
    print("注意：startup 以页面 timeOrigin 为起点，不含进程冷启动；冷启动需外部计时。")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
