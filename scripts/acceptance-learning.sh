#!/usr/bin/env bash
# 学习质量阶段门：迁移 78 + 边界 + 全量单测 + 六个机制定向用例。
# 断言到具体模块与最少用例数，避免「零命中仍 pass」的假绿。
set -euo pipefail

cd "$(dirname "$0")/.."

RUN_DIR="${ACCEPTANCE_RUN_DIR:-runs/learning-quality/$(date +%Y%m%d)}"
mkdir -p "$RUN_DIR"
exec > >(tee "$RUN_DIR/acceptance.log") 2>&1

die() {
  echo "学习质量验收失败：$1" >&2
  exit 1
}

echo "== 边界检查 =="
node scripts/check-boundaries.mjs
node scripts/check-design.mjs

echo "== 迁移 78 =="
schema_version=$(sed -n 's/^pub const SCHEMA_VERSION: i64 = \([0-9][0-9]*\);$/\1/p' apps/desktop/src-tauri/src/db.rs)
# 其他工作流可能继续加迁移；本门只要求 78 仍在链上、版本不低于 78。
[ "$schema_version" -ge 78 ] || die "SCHEMA_VERSION=${schema_version}，期望 ≥78"
grep -q 'version: 78,' apps/desktop/src-tauri/src/db/schema.rs || die "缺少迁移 78"
for table in retest_items concept_card_notes; do
  grep -q "CREATE TABLE $table" apps/desktop/src-tauri/src/db/schema.rs || die "缺少表 $table"
done
for column in predicted_confidence attribution attribution_note; do
  grep -q "ALTER TABLE quiz_answers ADD COLUMN $column" apps/desktop/src-tauri/src/db/schema.rs \
    || die "quiz_answers 缺少列 $column"
done
grep -q "ALTER TABLE quiz_questions ADD COLUMN form" apps/desktop/src-tauri/src/db/schema.rs || die "quiz_questions 缺 form"
grep -q "ALTER TABLE quiz_questions ADD COLUMN variant_of" apps/desktop/src-tauri/src/db/schema.rs || die "quiz_questions 缺 variant_of"
grep -q "ALTER TABLE review_logs ADD COLUMN verdict" apps/desktop/src-tauri/src/db/schema.rs || die "review_logs 缺 verdict"

echo "== 交付物 =="
for file in \
  packages/learning/src/review/recall.ts \
  packages/learning/src/quiz/mixed.ts \
  packages/learning/src/attribution.ts \
  packages/learning/src/retest.ts \
  packages/learning/src/calibration.ts \
  apps/desktop/src-tauri/src/concept_notes.rs \
  scripts/acceptance-learning.sh; do
  [ -f "$file" ] || die "缺少交付文件 $file"
done
grep -q "sourceType: 'recall_check'\|sourceType: \"recall_check\"\|'recall_check'" \
  apps/desktop/src/components/learning/LearningView.tsx \
  || die "回忆判定未写 recall_check 证据"
grep -q "chapterCheckQuestions" packages/learning/src/quiz/session.ts || die "章末顺序未实现"

echo "== TypeScript 类型检查 =="
npm run typecheck

ts_suite() {
  local label="$1"
  local pkg="$2"
  local min="$3"
  echo "-- TS 单测（${label}）"
  local out pass failn
  if ! out=$(npm test -w "$pkg" 2>&1); then
    echo "$out"
    die "$label 单测失败"
  fi
  pass=$(printf '%s\n' "$out" | sed -n 's/^ℹ pass \([0-9][0-9]*\)$/\1/p' | awk '{s+=$1} END{print s+0}')
  failn=$(printf '%s\n' "$out" | sed -n 's/^ℹ fail \([0-9][0-9]*\)$/\1/p' | awk '{s+=$1} END{print s+0}')
  [ "$failn" -eq 0 ] || die "$label 有 $failn 个失败用例"
  [ "$pass" -ge "$min" ] || die "$label 通过数 $pass < ${min}，疑似零命中"
  echo "$label 通过 $pass 个用例"
}

ts_suite "learning 包" @glossa/learning 150

echo "== Rust 定向用例 =="
rust_filter() {
  local label="$1"
  local filter="$2"
  local min="$3"
  local out pass
  if ! out=$(node scripts/tauri-profile.mjs desktop test --quiet "$filter" 2>&1); then
    echo "$out"
    die "$label 失败"
  fi
  pass=$(printf '%s\n' "$out" | sed -n 's/^test result: ok\. \([0-9][0-9]*\) passed.*/\1/p' | awk '{s+=$1} END{print s+0}')
  [ "$pass" -ge "$min" ] || die "$label 通过数 $pass < $min"
  echo "$label 通过 $pass 个用例"
}

rust_filter "概念笔记" concept_notes:: 7
rust_filter "复测调度" retest 5
rust_filter "错因采集" attribution 3
rust_filter "校准分桶" calibration 1

echo "== 学习质量自动验收通过 =="
echo "未覆盖：真机 UI 走查、真实模型出题质量；见 ACCEPTANCE §3。"

{
  echo "# 学习质量自动验收报告"
  echo
  echo "- 时间：$(date '+%Y-%m-%d %H:%M:%S %z')"
  echo "- SCHEMA_VERSION：$schema_version"
  echo "- 命令：\`bash scripts/acceptance-learning.sh\`"
  echo "- 结果：通过（退出码 0）"
  echo "- 日志：acceptance.log"
  echo "- 夹具：\`packages/learning/src/review/recall.test.ts\`（30 条回忆标注）、\`packages/learning/src/quiz/wrong-fixtures.test.ts\`（10 道错题）"
  echo "- 未覆盖：真机 UI 走查、真实模型出题质量（见 docs/history/iterations/learning-quality/ACCEPTANCE.md §3）"
} > "$RUN_DIR/report.md"
echo "报告：$RUN_DIR/report.md"
