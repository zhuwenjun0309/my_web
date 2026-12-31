#!/usr/bin/env bash
# dist.sh —— 从混居仓生成本框架的「纯框架产物」：产物 cp -r 进项目根即可用（零手工 cp）
# 用法: dist.sh <输出目录> [--dry-run]
# 语义面: 本脚本「丢弃」本仓档案（排除 .git/・整棵 workspace/・实档 PROJECT.md）；与 sync 的「保留」正好相反
# 退出码: 0=成功  1=复制失败（I/O/权限/磁盘满）  2=参数错误或输出目录非空
# 行数账: 见详细设计 #7-D1.7（≤120 行惯例值，本义为「文档行数指针」，不编造真源）
set -euo pipefail

FW_SRC="$(cd "$(dirname "$0")/.." && pwd)"
EXCLUDES=(.git .gitattributes workspace PROJECT.md)   # 唯一真源：两分支共用本数组

usage() {
  cat >&2 <<EOF
用法: dist.sh <输出目录> [--dry-run]
  <输出目录>   生成 <输出目录>/agentteam-next/ 纯框架产物；目录须为空或不存在
  --dry-run    只打印写入/排除清单，不建目录、不落盘
退出码: 0=成功  1=复制失败  2=参数错误/输出目录非空
EOF
}

OUT=""
DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 2 ;;
    --dry-run) DRY=1 ;;
    -*) echo "未知参数：$1" >&2; usage; exit 2 ;;
    *)
      if [ -n "$OUT" ]; then echo "未知参数：$1（输出目录只许一个）" >&2; usage; exit 2; fi
      OUT="$1" ;;
  esac
  shift
done
if [ -z "$OUT" ]; then usage; exit 2; fi

# ③ 输出目录非空即退 2（含只有 .git/ 的情形）
if [ -e "$OUT" ] && [ ! -d "$OUT" ]; then echo "不覆盖：$OUT 已存在且不是目录" >&2; exit 2; fi
if [ -d "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then
  echo "不覆盖：输出目录非空 → $OUT" >&2
  echo "  前 3 个条目：" >&2
  ls -A "$OUT" | head -n 3 | sed 's/^/    /' >&2
  exit 2
fi

# ⑤ --dry-run：只列清单，不建目录、不落盘
if [ "$DRY" = 1 ]; then
  cat <<EOF
[dist] 输出目录：$OUT（空/不存在 ✅）
[dist] 将写入（4 件出厂件 ＋ 框架树）：
  PROJECT.md            ← templates/PROJECT.md
  workspace/DECISIONS.md← templates/决策台账.md
  .gitattributes        ← templates/gitattributes
  INSTALL.md            ← templates/INSTALL.md
[dist] 将排除：.git/  workspace/（整棵）  PROJECT.md（实档）  .gitattributes（源仓根件）
[dry-run] 未写入任何文件
EOF
  exit 0
fi

mkdir -p "$OUT/agentteam-next"

# ⑥ 复制：rsync 优先；DIST_NO_RSYNC=1 或无 rsync 走 cp 降级（排除集合逐项同语义）
if [ "${DIST_NO_RSYNC:-0}" != "1" ] && command -v rsync >/dev/null 2>&1; then
  rsync -a --exclude=.git --exclude=.gitattributes --exclude=/workspace --exclude=/PROJECT.md \
    "$FW_SRC/" "$OUT/agentteam-next/"
else
  shopt -s dotglob nullglob
  for item in "$FW_SRC"/*; do
    case "$(basename "$item")" in .git|.gitattributes|workspace|PROJECT.md) continue ;; esac
    cp -r "$item" "$OUT/agentteam-next/" || { echo "复制失败：$item" >&2; exit 1; }
  done
fi

# 铺 4 件母版（顺序无关但必须全部执行）
mkdir -p "$OUT/agentteam-next/workspace"
cp "$FW_SRC/templates/PROJECT.md"    "$OUT/agentteam-next/PROJECT.md"
cp "$FW_SRC/templates/决策台账.md"    "$OUT/agentteam-next/workspace/DECISIONS.md"
cp "$FW_SRC/templates/gitattributes" "$OUT/agentteam-next/.gitattributes"
cp "$FW_SRC/templates/INSTALL.md"    "$OUT/agentteam-next/INSTALL.md"

# ⑦ 收尾自证
if [ ! -f "$OUT/agentteam-next/START-HERE.md" ]; then
  echo "产物不完整：缺 START-HERE.md" >&2
  exit 1
fi

echo "[dist] 完成：$OUT/agentteam-next/（$(find "$OUT/agentteam-next" -type f | wc -l) 件）"
