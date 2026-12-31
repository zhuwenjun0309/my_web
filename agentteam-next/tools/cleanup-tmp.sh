#!/usr/bin/env bash
# cleanup-tmp.sh —— 清理 /tmp/agentteam-<slug>/ 会话目录（先列后删，--force 才真删）
# 用法: cleanup-tmp.sh <slug> [角色] [--force]
# slug 规范化: 目录名末段中非 [A-Za-z0-9._-] 的字符一律替换为 '_'（与 G9 同一函数语义）
# 退出码: 0=执行成功（含无残留）  2=参数错误或路径越界
set -euo pipefail

# 打印用法并以参数错误码退出
usage() {
  echo "用法: cleanup-tmp.sh <slug> [角色] [--force]" >&2
  echo "  --force  真正删除；缺省只列出将要删除的内容" >&2
  exit 2
}

# 解析参数：最多两个位置参数（slug、可选角色），--force 可混排
parse_args() {
  FORCE=0
  POSITIONAL=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --force)   FORCE=1 ;;
      -h|--help) usage ;;
      -*)        echo "未知参数: $1" >&2; usage ;;
      *)         POSITIONAL+=("$1") ;;
    esac
    shift
  done
  if [ "${#POSITIONAL[@]}" -lt 1 ]; then usage; fi
  if [ "${#POSITIONAL[@]}" -gt 2 ]; then echo "多余的位置参数" >&2; usage; fi
  SLUG="${POSITIONAL[0]}"
  ROLE="${POSITIONAL[1]:-}"   # 角色仅用于提示信息，可选
}

# slug 规范化：非法字符换 '_'；全空视为参数错误（防越权清空任意目录）
normalize_slug() {
  SLUG_NORM="$(printf '%s' "$SLUG" | tr -c '[:alnum:]._-' '_')"
  if [ -z "$SLUG_NORM" ]; then
    echo "slug 为空，拒绝执行" >&2
    exit 2
  fi
}

# 越界护栏：解析后的目标必须落在 /tmp/agentteam-* 内，否则拒绝（belt-and-suspenders）
guard_path() {
  local resolved
  resolved="$(realpath -m "$TARGET" 2>/dev/null || echo "$TARGET")"
  case "$resolved" in
    /tmp/agentteam-*) ;;
    *) echo "路径越界，拒绝执行: $resolved" >&2; exit 2 ;;
  esac
}

main() {
  parse_args "$@"
  normalize_slug
  TARGET="/tmp/agentteam-${SLUG_NORM}"
  guard_path
  if [ ! -e "$TARGET" ]; then
    echo "无残留: ${TARGET}"
    exit 0
  fi
  if [ "$FORCE" = 1 ]; then
    rm -rf "$TARGET"
    echo "已删除: ${TARGET}${ROLE:+（角色: ${ROLE}）}"
  else
    echo "将删除 ${TARGET} 以下内容（加 --force 真正执行）:"
    find "$TARGET" -maxdepth 2
  fi
  exit 0
}

main "$@"
