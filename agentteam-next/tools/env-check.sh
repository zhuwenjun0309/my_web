#!/usr/bin/env bash
# env-check.sh —— agentteam-next 环境自检：必需(★)/建议(☆)两级检查
# 用法: env-check.sh [--project <项目根>]
# 退出码: 0=全过  1=有必需项缺失  2=仅建议项缺失或参数错误
set -euo pipefail

REQUIRED_MISSING=0   # ★必需项缺失计数
SUGGEST_MISSING=0    # ☆建议项缺失计数
PROJECT=""           # --project 传入的目标项目根（可空）

# 打印一条通过项
pass() { echo "✓ $*"; }
# 打印并累计一条必需项缺失
fail_req() { echo "✗ [必需] $*"; REQUIRED_MISSING=$((REQUIRED_MISSING+1)); }
# 打印并累计一条建议项缺失
fail_sug() { echo "! [建议] $*"; SUGGEST_MISSING=$((SUGGEST_MISSING+1)); }

# 打印用法并以参数错误码退出
usage() {
  echo "用法: env-check.sh [--project <项目根>]" >&2
  exit 2
}

# 检查 1：bash ≥ 3.2（脚本族全部依赖数组/[[ ]] 等 bash 特性）
check_bash() {
  if (( BASH_VERSINFO[0] > 3 || (BASH_VERSINFO[0] == 3 && BASH_VERSINFO[1] >= 2) )); then
    pass "bash ${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"
  else
    fail_req "bash 版本过低（${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]} < 3.2），脚本族无法运行"
  fi
}

# 检查 2：git 在 PATH 且 user.name / user.email 已配置（git config 不带 --global，逐级取）
check_git() {
  if ! command -v git >/dev/null 2>&1; then
    fail_req "git 未安装（无法建仓/打基线/G6 门检）"
    return
  fi
  local name email
  name="$(git config user.name 2>/dev/null || true)"
  email="$(git config user.email 2>/dev/null || true)"
  if [ -n "$name" ] && [ -n "$email" ]; then
    pass "git（user.name=${name}）"
  else
    fail_req "git 已装但 user.name/user.email 未配置（基线提交会失败）"
  fi
}

# 检查 3：node ≥ 18（selfcheck/gate-check/token-report 均为 node 脚本）
check_node() {
  if ! command -v node >/dev/null 2>&1; then
    fail_req "node 未安装（selfcheck/gate-check 无法运行）"
    return
  fi
  local ver major
  ver="$(node -p 'process.versions.node' 2>/dev/null || true)"
  major="${ver%%.*}"
  if [ -n "$ver" ] && [ "$major" -ge 18 ] 2>/dev/null; then
    pass "node ${ver}"
  else
    fail_req "node 版本不可用或低于 18（实测: ${ver:-无法解析}）"
  fi
}

# 检查 4：/tmp 可写（sync 备份 / S9 探针 / 会话目录都落在 /tmp）
check_tmp() {
  local probe
  if probe="$(mktemp /tmp/agentteam-envcheck-XXXXXX 2>/dev/null)"; then
    rm -f "$probe"
    pass "/tmp 可写"
  else
    fail_req "/tmp 不可写（S9 探针与 --backup 无法工作）"
  fi
}

# 检查 5：rsync（☆）——缺则提示 sync 会降级为 cp
check_rsync() {
  if command -v rsync >/dev/null 2>&1; then
    pass "rsync"
  else
    fail_sug "缺 rsync，sync-agentteam.sh 将降级用 cp（保护语义相同，仅速度差异）"
  fi
}

# 检查 6：tar（☆）——缺则 --backup 不可用
check_tar() {
  if command -v tar >/dev/null 2>&1; then
    pass "tar"
  else
    fail_sug "缺 tar，sync-agentteam.sh --backup 将不可用"
  fi
}

# 检查 7：--project 指向的项目必须已接入框架（未装属于致命错，按设计立即 exit 2）
check_project() {
  if [ ! -d "$PROJECT/agentteam-next" ]; then
    echo "✗ [必需] $PROJECT/agentteam-next/ 不存在 —— 项目未接入框架（首装见 START-HERE.md §一）" >&2
    exit 2
  fi
  pass "项目已接入: $PROJECT/agentteam-next/"
}

# 解析参数：仅接受一个可选 --project <root>；--project 无跟随值是致命参数错
parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --project)
        if [ $# -lt 2 ]; then
          echo "--project 需要跟一个项目根路径" >&2
          usage
        fi
        PROJECT="$2"
        shift ;;
      -h|--help) usage ;;
      *) echo "未知参数: $1" >&2; usage ;;
    esac
    shift
  done
}

main() {
  parse_args "$@"
  if [ -n "$PROJECT" ]; then check_project; fi
  check_bash
  check_git
  check_node
  check_tmp
  check_rsync
  check_tar
  # 汇总判定：必需缺 → 1；仅建议缺 → 2；全过 → 0
  if [ "$REQUIRED_MISSING" -gt 0 ]; then
    echo "环境自检: ${REQUIRED_MISSING} 项必需缺失（退出码 1）" >&2
    exit 1
  elif [ "$SUGGEST_MISSING" -gt 0 ]; then
    echo "环境自检: ${SUGGEST_MISSING} 项建议缺失（退出码 2）" >&2
    exit 2
  fi
  echo "环境自检: 全部通过"
  exit 0
}

main "$@"
