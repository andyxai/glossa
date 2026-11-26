#!/usr/bin/env bash
# 知识层阶段门（K5-3）：十段验收。
#   1 边界  2 迁移结构  3 交付物  4 TS 类型检查  5 TS 单测
#   6 评测集 harness  7 Rust 定向单测  8 Rust 迁移链  9 四线评测  10 汇总与未覆盖
# 断言到具体模块与最少用例数，避免「零命中仍 pass」的假绿；
# 阈值全部取自实际跑数，只降不虚增。
# 真实模型质量、真机与签名不在本脚本内，见 ACCEPTANCE §7。
set -euo pipefail

cd "$(dirname "$0")/.."

RUN_DIR="${ACCEPTANCE_RUN_DIR:-runs/knowledge-layer/$(date +%Y%m%d)-eval}"
mkdir -p "$RUN_DIR"
exec > >(tee "$RUN_DIR/acceptance.log") 2>&1

die() {
  echo "知识层验收失败：$1" >&2
  exit 1
}

echo "== 1. 边界检查 =="
node scripts/check-boundaries.mjs
node scripts/check-design.mjs

echo "== 2. 迁移结构 =="
schema_version=$(sed -n 's/^pub const SCHEMA_VERSION: i64 = \([0-9][0-9]*\);$/\1/p' apps/desktop/src-tauri/src/db.rs)
# 其他工作流可能继续加迁移；知识层只要求自己的 74–78 仍在链上、版本不低于 78。
[ "$schema_version" -ge 78 ] || die "SCHEMA_VERSION=${schema_version}，期望 ≥78"
for table in knowledge_index_state wiki_fts domain_fts domains domain_books domain_concepts \
  domain_topics domain_pages domain_jobs knowledge_changes knowledge_conflicts; do
  grep -q "CREATE TABLE $table\|CREATE VIRTUAL TABLE $table" apps/desktop/src-tauri/src/db/schema.rs \
    || die "缺少表 $table"
done
for version in 74 75 76 77 78; do
  grep -q "version: $version," apps/desktop/src-tauri/src/db/schema.rs || die "缺少迁移 $version"
done

echo "== 3. 交付物存在性 =="
for file in \
  packages/knowledge/src/mindmap.ts \
  packages/knowledge/src/domain-mindmap.ts \
  packages/knowledge/src/domain-compile.ts \
  packages/knowledge/src/domain-run.ts \
  packages/knowledge/src/domain-synthesis.ts \
  packages/knowledge/src/topics.ts \
  packages/knowledge/src/synthesis.ts \
  apps/desktop/src-tauri/src/knowledge_search.rs \
  apps/desktop/src-tauri/src/knowledge_domain.rs \
  apps/desktop/src-tauri/src/knowledge_changes.rs \
  apps/desktop/src-tauri/src/knowledge_pack.rs \
  apps/desktop/src-tauri/src/domain_mastery.rs \
  apps/desktop/src/lib/knowledge-api.ts \
  apps/desktop/src/components/domain/DomainsView.tsx \
  apps/desktop/src/components/knowledge/ConflictsPanel.tsx \
  apps/desktop/src/components/knowledge/DomainMindmapPanel.tsx \
  apps/desktop/src/components/knowledge/KnowledgeSearchPanel.tsx \
  tools/eval/knowledge/run.mjs \
  tools/eval/knowledge/framework/run.mjs \
  tools/eval/knowledge/framework/gold/body-relations-10ch.json \
  tools/eval/knowledge/framework/gold/keypoint-outlines-10ch.json \
  tools/eval/knowledge/fixtures/books.json \
  tools/eval/knowledge/fixtures/domain.json \
  tools/eval/knowledge/fixtures/queries.json \
  tools/eval/knowledge/fixtures/changesets.json \
  tools/eval/knowledge/fixtures/conflicts.json; do
  [ -f "$file" ] || die "缺少交付文件 $file"
done

echo "== 4. TypeScript 类型检查 =="
npm run typecheck

echo "== 5. TypeScript 单测 =="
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

# 实测 133 例；阈值取实测值，不虚增。
ts_suite "knowledge 包" @glossa/knowledge 133

echo "== 6. 评测集 harness（3 书 / 50 查询 / 20 变更单 / 10 冲突） =="
eval_out=$(node tools/eval/knowledge/run.mjs) || {
  printf '%s\n' "$eval_out"
  die "评测集 harness 未全绿"
}
printf '%s\n' "$eval_out"
printf '%s\n' "$eval_out" | grep -q '0 失败' || die "评测集 harness 未报告 0 失败"
printf '%s\n' "$eval_out" | grep -q '报告：' || die "评测集 harness 未输出报告路径"

echo "== 7. Rust 定向单测 =="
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
  [ "$pass" -ge "$min" ] || die "$label 通过数 $pass < ${min}，疑似零命中"
  echo "$label 通过 $pass 个用例"
}

# 各阈值均为 2026-11-07 实测值。
rust_filter "知识检索" knowledge_search:: 6
rust_filter "领域对象与编译" knowledge_domain:: 13
rust_filter "变更单与冲突" knowledge_changes:: 14
rust_filter "领域包" knowledge_pack:: 6
rust_filter "概念笔记" concept_notes:: 9
# K4-2：成员过滤复习、偏好合并、排除/归档/坏 JSON。
rust_filter "领域掌握与出题偏好" domain_mastery:: 7

echo "== 8. Rust 迁移链 =="
rust_filter "迁移链" db::schema::tests:: 10
rust_filter "数据库回归" db:: 40

echo "== 9. 知识骨架四线评测（§10.1） =="
# 脚本自测永远跑：证明 A/B/C/D 四条线的判定方向立得住，不依赖真实产物。
node tools/eval/knowledge/framework/run.mjs --self-test || die "四线评测脚本自测未通过"

# 真实产物走环境变量：记录导出、上一批记录、L0 图谱报告、题目导出、金标目录。
# 只给记录时，B/D/C 题目链会如实报 not-run，不冒充通过。
framework_note=""
if [ -n "${FRAMEWORK_RECORDS:-}" ]; then
  framework_args=(--records "$FRAMEWORK_RECORDS" --out "$RUN_DIR/framework.json")
  if [ -n "${FRAMEWORK_PREVIOUS:-}" ]; then framework_args+=(--previous "$FRAMEWORK_PREVIOUS"); fi
  if [ -n "${FRAMEWORK_L0_REPORT:-}" ]; then framework_args+=(--report "$FRAMEWORK_L0_REPORT"); fi
  if [ -n "${FRAMEWORK_QUESTIONS:-}" ]; then framework_args+=(--questions "$FRAMEWORK_QUESTIONS"); fi
  if [ -n "${FRAMEWORK_GOLD:-}" ]; then framework_args+=(--gold "$FRAMEWORK_GOLD"); fi
  framework_out=$(node tools/eval/knowledge/framework/run.mjs "${framework_args[@]}" 2>&1) || true
  printf '%s\n' "$framework_out"
  # 硬线：A 结构必须 pass，C 检测器必须全中（给了题目导出时链也必须 100%）；B/D 如实上报不设门。
  framework_note=$(node -e '
const fs = require("node:fs")
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
const { A, B, C, D } = r.lines
const hard = []
if (A.status !== "pass") hard.push(`A=${A.status}（结构未过）`)
if (!C.measured.detector) hard.push("C 检测器未测")
else if (C.measured.detector.hit !== C.measured.detector.total) hard.push("C 检测器自测有未命中")
if (C.measured.chain && C.measured.chain.linked !== C.measured.chain.ok) hard.push("C 题目链有断点")
if (hard.length) { console.error("四线硬线未过：" + hard.join("；")); process.exit(1) }
const open = []
for (const [id, line] of Object.entries({ A, B, C, D })) if (line.status !== "pass") open.push(id + "=" + line.status)
console.log("四线状态：A=" + A.status + " B=" + B.status + " C=" + C.status + " D=" + D.status)
console.log(open.length ? "非通线：" + open.join("，") + "（原因见 " + process.argv[1] + "）" : "四线全通")
' "$RUN_DIR/framework.json") || die "四线评测硬线未过（A 结构 / C 可追溯）"
  printf '%s\n' "$framework_note"
else
  framework_note="未提供 FRAMEWORK_RECORDS：A/B/C/D 四线未实测（不冒充通过）"
  echo "$framework_note"
fi

echo "== 10. 汇总与未覆盖 =="
case "$framework_note" in
  未提供*) echo "十段本地检查通过；第 9 段仅运行评测工装自测。" ;;
  *非通线*) echo "十段本地检查通过；第 9 段硬门（A 结构 / C 可追溯）通过，部分评测线仍未通过。" ;;
  *) echo "十段全部通过。" ;;
esac
echo "未覆盖：真实模型编译质量（编译端口可注入，自动用例用夹具）、5 条查询人工复核（K5-3.2）、真机与签名；见 ACCEPTANCE §3、§7。"
echo "$framework_note"
echo "评测报告：$RUN_DIR/report.json"
echo "验收日志：$RUN_DIR/acceptance.log"
