#!/usr/bin/env bash
# 本机前端与仓库检查门；原生测试另跑 npm run test:rust。
# 用法：bash scripts/check-all.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 仓库与文档一致性 =="
npm run check:repository

echo "== 架构边界 =="
node scripts/check-boundaries.mjs

echo "== 对比度（WCAG AA token 级）=="
python3 scripts/contrast-check.py

echo "== 设计标准（token/字体/颜色/原语守卫）=="
npm run check:design

echo "== 编码格式 =="
npm run check:format

echo "== 类型检查 =="
npm run typecheck

echo "== 单元测试 =="
npm test

echo "== 测试工装契约 =="
npm run test:tooling

echo "== UI 断言 + 覆盖守卫 + 指标基线 =="
npm run test:ui

echo "== 全部通过 =="
