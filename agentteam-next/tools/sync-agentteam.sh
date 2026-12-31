#!/usr/bin/env bash
# sync-agentteam.sh —— agentteam-next 框架同步脚本：把框架源（本脚本上两级）刷新进目标项目的 agentteam-next/
# 用法: sync-agentteam.sh <目标项目根> [--dry-run] [--backup] [--easy]
# 保护面: 目标项目里的 agentteam-next/PROJECT.md 与 workspace/ 永不覆盖（详见 START-HERE.md §六 框架升级）
# 退出码: 0=成功/无事可做  1=复制失败  2=参数错误或目标未接入（--easy 追加：无 git 仓/工作区 dirty 也=2）
# 行数账: 本脚本 236 行 vs CODING_STYLE §8 建议值 120——豁免见主控 D-018①＋D-019①（--easy 为新增完整功能路径；
#         需求单明令「不引入新脚本文件」，同文件模式扩展；先例 selfcheck 570/520）
set -euo pipefail

FW_SRC="$(cd "$(dirname "$0")/.." && pwd)"   # 框架源目录 = 本脚本所在 tools/ 的上级

# 打印用法并以参数错误码退出（--easy 段是 --easy 行为的唯一完整真源）
usage() {
  echo "用法: sync-agentteam.sh <目标项目根> [--dry-run] [--backup] [--easy]" >&2
  echo "  --dry-run  只列将要复制的动作，不写盘" >&2
  echo "  --backup   同步前把目标 agentteam-next/ 打包备份到 /tmp" >&2
  echo "  --easy     一键升级：把 START-HERE.md §六 手工八步机械串联成一条命令（日常升级推荐）" >&2
  echo "             八步：0 读当前版次（无 VERSION＝旧版装机，正常）" >&2
  echo "                   1 升级前 git 检查点（输出主回退点 hash，干净仓 HEAD 即检查点）" >&2
  echo "                   2 预览（rsync -n 校验，与手工 --dry-run 一致，无差异时静默）＋强制备份（无开关）" >&2
  echo "                   3 正式同步（保护面三排除同手工）" >&2
  echo "                   4 核对 .gitattributes（有差异自动 cp，与手工同语义）" >&2
  echo "                   5 收口提交 upgrade commit（不改 PROJECT.md，只提醒登记 §7）" >&2
  echo "                   6 自检基准对拍（升级前 selfcheck 存基准，升级后 diff，一致才 PASS）" >&2
  echo "                   7 远端同步提示（人工执行 git subtree push，脚本不自动 push）" >&2
  echo "             前置闸（不满足即 rc2 中止，零写盘）：目标必须是 git 仓；工作区必须干净" >&2
  echo "             （dirty 会逐行打印未提交清单；无 git 仓按 START-HERE §二.3 必有 git 仓）" >&2
  echo "             退出码：0=全链成功（含幂等重入无事可做） 1=执行中失败 2=前置状态不满足/参数错误" >&2
  echo "             任一步失败输出 [easy:step-N]（N 与 §六 步号 0~7 对齐）＋手工路径指路，即停不自动回滚（回退请手工 git reset --hard <步 1 主回退点>）" >&2
  echo "             成功输出与手工八步逐字一致；--easy 内置预览与强制 backup，不可与 --dry-run/--backup 组合（参数错误 = rc2）" >&2
  echo "             自检基准只存不判：升级前本就 FAIL 属现状记录，步 6 只判「同步没把判据搞漂移」" >&2
  echo "             手工八步见 START-HERE.md §六 —— 仍是第一公民（教学与故障排查）" >&2
  exit 2
}

# 解析命令行参数：唯一位置参数 = 目标项目根
parse_args() {
  ROOT="" DRY=0 BACKUP=0 EASY=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) DRY=1 ;;
      --backup)  BACKUP=1 ;;
      --easy)    EASY=1 ;;
      -h|--help) usage ;;
      -*)        echo "未知参数: $1" >&2; usage ;;
      *)
        if [ -n "$ROOT" ]; then echo "多余的位置参数: $1" >&2; usage; fi
        ROOT="$1" ;;
    esac
    shift
  done
  [ -n "$ROOT" ] || usage
  # 互斥：--easy 的预览与强制 backup 是内置语义，外挂开关冗余或制造「能关 backup」的歧义面
  if [ "$EASY" = 1 ] && { [ "$DRY" = 1 ] || [ "$BACKUP" = 1 ]; }; then
    echo "--easy 内置预览与强制 backup，不可与 --dry-run/--backup 组合" >&2
    usage
  fi
}

# 前置检查：目标必须是已接入框架的项目（agentteam-next/ 存在）
check_target() {
  if [ ! -d "$ROOT/agentteam-next" ]; then
    echo "目标未接入框架：$ROOT/agentteam-next/ 不存在（首装见 START-HERE.md §一）" >&2
    exit 2
  fi
}

# --easy 失败输出：两行制走 stderr（行 1 原因＋行 2 手工路径指路），成功输出走 stdout 与手工逐字一致
easy_fail() {
  echo "[easy:step-$1] $2" >&2
  echo "  ↳ 手工路径：START-HERE.md §六 步 $1 —— $3" >&2
}

# --easy 前置闸：git 仓检查 + dirty 检查（均 rc2 中止＋零写盘）
easy_precheck() {
  if ! git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    easy_fail 1 "目标不是 git 仓：$ROOT（已装机项目按 START-HERE.md §二.3 必有 git 仓）" \
      "先在目标项目根 git init 并首装框架，或确认传的是项目根而非框架目录"
    exit 2
  fi
  local dirty
  dirty="$(git -C "$ROOT" status --porcelain || true)"
  if [ -n "$dirty" ]; then
    echo "[easy:step-1] 工作区不干净：存在未提交变更，升级中止（零写盘）" >&2
    printf '%s\n' "$dirty"
    easy_fail 1 "请先处理未提交变更" \
      "自行 commit 后重跑 --easy，或改走手工路径 START-HERE.md §六 步 1（升级前 git 检查点）"
    exit 2
  fi
}

# --easy 前置自检基准（步 6 比对用）：只存不判；建立失败即刻 rc1 中止（零写盘，此时 backup/sync 均未发生）
# --easy 前置自检基准（步 6 比对用）：只存不判——判据 FAIL 属现状记录（selfcheck rc1 正常），不算执行失败
easy_base() {
  BASE="/tmp/agentteam-easy-base-$(date +%Y%m%d-%H%M%S).txt"
  if ! command -v node >/dev/null 2>&1; then
    easy_fail 6 "无法建立自检基准（node 不存在）" \
      "node <项目根>/agentteam-next/tools/selfcheck.mjs <项目根>，先修到能跑再升级"
    exit 1
  fi
  node "$ROOT/agentteam-next/tools/selfcheck.mjs" "$ROOT" > "$BASE" 2>&1 || true
  if [ ! -s "$BASE" ]; then
    easy_fail 6 "无法建立自检基准（selfcheck 无输出，执行失败）" \
      "node <项目根>/agentteam-next/tools/selfcheck.mjs <项目根>，先修到能跑再升级"
    exit 1
  fi
  echo "自检基准: $BASE"
}

# 同步前备份：把目标 agentteam-next/ 打包到 /tmp（--backup 用）
do_backup() {
  local ts out
  ts="$(date +%Y%m%d-%H%M%S)"
  out="/tmp/agentteam-sync-${ts}.tar.gz"
  tar czf "$out" -C "$ROOT" agentteam-next
  echo "已备份: $out"
}

# rsync 复制路径：--exclude 保护项目实档（含 .gitattributes：SRC_REPO 源仓根件不进 FW 内，D-059 R4-3/D-060；混居源无此件零影响）；--dry-run 时换成 -n 只列不做
rsync_copy() {
  local dry=()
  if [ "$DRY" = 1 ]; then dry=(-n); fi
  rsync -a "${dry[@]}" --exclude=.git --exclude=.gitattributes --exclude=/PROJECT.md --exclude=/workspace/ \
    "$FW_SRC"/ "$ROOT/agentteam-next"/
}

# cp 降级路径：无 rsync 时逐项复制，跳过受保护项；dotglob 保证隐藏文件也带上
cp_copy() {
  local item base
  shopt -s dotglob nullglob
  for item in "$FW_SRC"/*; do
    base="$(basename "$item")"
    case "$base" in
      .git|PROJECT.md|workspace) echo "跳过(保护): $base" ;;
      *)
        if [ "$DRY" = 1 ]; then
          echo "将复制: $base"
        else
          cp -r "$item" "$ROOT/agentteam-next/" || return 1
        fi ;;
    esac
  done
}

# --easy 八步串联（冻结表逐行实现；每步成功输出与手工路径逐字一致，失败才加 [easy:step-N] 前缀）
easy_run() {
  local dirty hash newver post
  CKPT="/tmp/agentteam-easy-ckpt-$(date +%Y%m%d-%H%M%S).txt"
  # 步 0：读当前版次（无 VERSION＝旧版装机，正常，不构成失败）
  cat "$ROOT/agentteam-next/VERSION" 2>/dev/null || echo "无 VERSION＝旧版装机（正常）"
  # 步 1：升级前 git 检查点（前置闸已保证干净；防御 TOCTOU 仍非空则补提交，否则 HEAD 即检查点）
  dirty="$(git -C "$ROOT" status --porcelain || true)"
  if [ -n "$dirty" ]; then
    git -C "$ROOT" add -A
    git -C "$ROOT" commit -m "checkpoint: 框架升级前" || { easy_fail 1 "升级前检查点提交失败" "git add -A && git commit -m \"checkpoint: 框架升级前\""; exit 1; }
  fi
  hash="$(git -C "$ROOT" rev-parse --short HEAD)"
  echo "主回退点: $hash"; echo "$hash" > "$CKPT"
  # 步 2+3：预览（rsync -n 输出与手工步 2 逐字一致）＋强制备份（无开关）＋正式同步
  DRY=1
  if command -v rsync >/dev/null 2>&1; then
    rsync_copy || { easy_fail 2 "预览失败：rsync -n 退出码非 0" "命令①加 --dry-run：只列不写，确认列出的都是框架文件"; exit 1; }
  else
    cp_copy || { easy_fail 2 "预览失败：cp 降级路径出错" "命令①加 --dry-run：只列不写，确认列出的都是框架文件"; exit 1; }
  fi
  do_backup || { easy_fail 2 "强制备份打包失败" "备份到 /tmp（tar czf /tmp/agentteam-sync-<时间>.tar.gz）"; exit 1; }
  DRY=0
  if command -v rsync >/dev/null 2>&1; then
    rsync_copy || { easy_fail 3 "正式同步失败：rsync 退出码非 0" "命令①去掉 --dry-run（建议加 --backup）"; exit 1; }
  else
    echo "未装 rsync，降级用 cp（保护语义相同）"
    cp_copy || { easy_fail 3 "正式同步失败：cp 降级路径出错" "命令①去掉 --dry-run（建议加 --backup）"; exit 1; }
  fi
  # 步 4：核对 .gitattributes（项目根副本不在 rsync 路径内，模板更新不会自动到达）
  if ! diff -q "$ROOT/agentteam-next/templates/gitattributes" "$ROOT/.gitattributes" >/dev/null 2>&1; then
    cp "$ROOT/agentteam-next/templates/gitattributes" "$ROOT/.gitattributes" || { easy_fail 4 "gitattributes 复制失败" "cp agentteam-next/templates/gitattributes .gitattributes"; exit 1; }
    echo "已更新 .gitattributes（与模板同步）"
  else
    echo "gitattributes 一致，跳过"
  fi
  # 步 5：收口提交（脚本永不写 PROJECT.md 只提醒；幂等重入无变更→跳过，V-8）
  newver="$(cat "$ROOT/agentteam-next/VERSION" 2>/dev/null || echo "未知版次")"
  if [ -z "$(git -C "$ROOT" status --porcelain)" ]; then
    echo "框架无变更，跳过收口提交（已是最新）"
    echo "请登记 PROJECT.md §7（如尚未登记）：框架升级至 ${newver}"
  else
    git -C "$ROOT" add -A
    git -C "$ROOT" commit -m "upgrade: 框架升级至 ${newver}" || { easy_fail 5 "收口提交失败" "git add -A && git commit -m \"upgrade: 框架升级至 <版本>\""; exit 1; }
    echo "请登记 PROJECT.md §7（变更 #N：框架升级至 ${newver}）——脚本不改实档"
  fi
  # 步 6：自检基准对拍（只判「同步没把判据搞漂移」；漂移＝停，只报告不自动回滚）
  post="/tmp/agentteam-easy-post-$(date +%Y%m%d-%H%M%S).txt"
  node "$ROOT/agentteam-next/tools/selfcheck.mjs" "$ROOT" > "$post" 2>&1 || true
  if [ ! -s "$post" ]; then
    easy_fail 6 "升级后 selfcheck 执行失败" "node <项目根>/agentteam-next/tools/selfcheck.mjs <项目根>，先修到能跑"
    exit 1
  fi
  if diff "$BASE" "$post" >/dev/null 2>&1; then
    echo "PASS: 自检基准一致"
  else
    echo "[easy:step-6] 自检基准漂移：升级前后 selfcheck 输出不一致，diff 如下" >&2
    diff "$BASE" "$post" || true
    easy_fail 6 "基准漂了＝停（只报告不自动回滚）" "手工回退: git reset --hard $(cat "$CKPT")；与升级前输出比对，基准漂了＝停"
    rm -f "$post"; exit 1
  fi
  rm -f "$post" "$BASE" "$CKPT"
  # 步 7：远端同步提示（人工执行；不自动 push——网络/TLS 环境不可控，D-057 Q6；C11 不设自动判据见详设 T-1）
  echo "步 7（提示）：远端同步需人工执行——git subtree push --prefix=agentteam-next origin master（主控执行；未同步则远端滞后本地）"
  echo "同步完成。请 git diff --stat 确认改动只落在框架文件内。"
  exit 0
}
main() {
  parse_args "$@"
  check_target
  # 防自同步：框架源就是目标本身时直接无事可做
  if [ "$(cd "$FW_SRC" && pwd)" = "$(cd "$ROOT/agentteam-next" && pwd)" ]; then
    echo "框架源与目标相同，无事可做"
    exit 0
  fi
  if [ "$EASY" = 1 ]; then
    easy_precheck
    easy_base
    easy_run
  fi
  if [ "$BACKUP" = 1 ]; then do_backup; fi
  if command -v rsync >/dev/null 2>&1; then
    rsync_copy || { echo "复制失败" >&2; exit 1; }
  else
    echo "未装 rsync，降级用 cp（保护语义相同）"
    cp_copy || { echo "复制失败" >&2; exit 1; }
  fi
  if [ "$DRY" = 1 ]; then
    echo "dry-run 完成，未写盘。去掉 --dry-run 才会真正同步。"
  else
    echo "同步完成。请 git diff --stat 确认改动只落在框架文件内。"
  fi
}

main "$@"
