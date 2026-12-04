#!/usr/bin/env python3
"""检查 styles.css 双主题 token 的文本对比度是否达到 WCAG AA（4.5:1）。

只覆盖 token 级文本配对：不包含透明度叠加、渐变、禁用态与第三方内容样式。
"""

from pathlib import Path
import re
import sys

CSS = Path(__file__).resolve().parent.parent / "apps" / "desktop" / "src" / "styles.css"
MIN = 4.5

PAIRS = [
    ("ink", "bg"),
    ("ink", "surface"),
    ("ink", "surface-2"),
    ("ink-muted", "bg"),
    ("ink-muted", "surface"),
    ("ink-muted", "surface-2"),
    ("ink-faint", "bg"),
    ("ink-faint", "surface"),
    ("ink-faint", "surface-2"),
    ("accent", "bg"),
    ("accent", "surface"),
    ("accent", "surface-2"),
    ("warm", "bg"),
    ("warm", "surface"),
    ("warm", "surface-2"),
    ("danger", "bg"),
    ("danger", "surface"),
    ("danger", "surface-2"),
    ("on-accent", "accent"),
    ("on-accent", "accent-hover"),
    # 设计标准治理第一批 WP-A 新增语义色
    ("success", "bg"),
    ("success", "surface"),
    ("success", "surface-2"),
    ("teal", "bg"),
    ("teal", "surface"),
    ("teal", "surface-2"),
    ("on-scrim", "scrim"),
]


ROOT_RULE = re.compile(
    r"^\s*:root(?P<dark>\[data-theme\s*=\s*['\"]dark['\"]\])?"
    r"(?:\[data-accent\s*=\s*['\"](?P<accent>[\w-]+)['\"]\])?"
    r"\s*\{(?P<body>[^{}]*)\}",
    re.MULTILINE,
)


def palettes(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    rules = []
    for match in ROOT_RULE.finditer(text):
        dark, accent, body = match.group("dark", "accent", "body")
        values = dict(re.findall(r"--([\w-]+)\s*:\s*([^;]+)(?:;|$)", body))
        rules.append((bool(dark), accent, values))

    for dark, marker in ((False, ":root"), (True, ":root[data-theme='dark']")):
        if not any(rule_dark == dark and accent is None for rule_dark, accent, _ in rules):
            raise SystemExit(f"未找到 {marker}")

    accents = dict.fromkeys(accent for _, accent, _ in rules if accent is not None)
    if not accents:
        raise SystemExit("未找到 :root[data-accent='…']")

    # 同等特异性保留源顺序，权重更高的覆盖在后。
    rules.sort(key=lambda rule: int(rule[0]) + int(rule[1] is not None))
    for dark, theme in ((False, "light"), (True, "dark")):
        for accent in (None, *accents):
            palette = {}
            for rule_dark, rule_accent, values in rules:
                if (not rule_dark or dark) and (rule_accent is None or rule_accent == accent):
                    palette.update(values)
            yield f"{theme}/{accent}" if accent else theme, palette


def color(palette, name):
    visited = set()
    while name in palette and name not in visited:
        visited.add(name)
        value = palette[name].strip()
        if re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            return value
        alias = re.fullmatch(r"var\(\s*--([\w-]+)\s*\)", value)
        if not alias:
            return None
        name = alias[1]
    return None


def luminance(color):
    channels = [int(color[index:index + 2], 16) / 255 for index in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def ratio(fg, bg):
    high, low = sorted((luminance(fg), luminance(bg)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def main():
    text = CSS.read_text(encoding="utf-8")
    failures = []
    for theme, palette in palettes(text):
        for fg, bg in PAIRS:
            foreground, background = color(palette, fg), color(palette, bg)
            if foreground is None or background is None:
                failures.append(f"{theme}: 缺少 token --{fg} 或 --{bg}")
                continue
            value = ratio(foreground, background)
            mark = "PASS" if value >= MIN else "FAIL"
            print(f"{theme:5s} {fg:10s} on {bg:11s} {value:5.2f}:1 {mark}")
            if value < MIN:
                failures.append(f"{theme}: --{fg} on --{bg} = {value:.2f}:1")
    if failures:
        print("\n对比度未达标：")
        for item in failures:
            print(f"  - {item}")
        return 1
    print(f"\n双主题 token 文本配对全部达到 AA（>{MIN}:1）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
