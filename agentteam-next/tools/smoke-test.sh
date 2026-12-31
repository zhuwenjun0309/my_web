#!/usr/bin/env bash
# smoke-test.sh —— agentteam-next 全流程冒烟（详设 §4.4 AD-5）：安装→建仓→自检→门检→负向注入→sync 保护→清理
# 用法: smoke-test.sh（无参数）；退出码 0=全部通过，1=有步骤失败
set -euo pipefail

FW_SRC="$(cd "$(dirname "$0")/.." && pwd)"           # 框架源 = 本脚本所在 tools/ 的上级
TOOLS="$FW_SRC/tools"                                # 工具目录
T="$(mktemp -d /tmp/agentteam-smoke-XXXXXX)"         # 冒烟沙箱，脚本退出时整体清理
PROJ="$T/proj"                                       # 主冒烟项目
PROJ2="$T/proj2"                                     # sync 保护语义的第二个假项目
FAILS=0                                              # 失败步骤累计
trap 'rm -rf "$T"' EXIT

# 记录一步通过
step_pass() { echo "[PASS] $*"; }
# 记录一步失败并计数
step_fail() { echo "[FAIL] $*"; FAILS=$((FAILS+1)); }

# 运行命令并断言退出码匹配期望正则（如 '^(0|2)$'），不匹配计一次失败
# Q1（遗留清单）：失败时把该命令输出末 15 行一并打印，避免"失败但无明细、无从归因"
expect_rc() {
  local desc="$1" want="$2"
  shift 2
  local rc=0 out=""
  out=$("$@" 2>&1) || rc=$?
  if [[ "$rc" =~ ^($want)$ ]]; then
    step_pass "$desc (rc=$rc)"
  else
    step_fail "$desc（期望 rc~$want，实际 $rc）"
    echo "  ── assert 上下文：$1 输出末 15 行 ──"
    printf '%s\n' "${out:-<无输出>}" | tail -n 15 | sed 's/^/  | /'
  fi
}

# 安装框架骨架（模板态）到目标项目：rsync 优先（--exclude 含 .gitattributes：SRC_REPO 源仓根件不进 FW 内，D-060），缺 rsync 降级 cp；
# 排除 .git / workspace/ / PROJECT.md（本体实档与运行态不随安装分发），
# 再落出厂模板两件（PROJECT.md ＋ workspace/DECISIONS.md）与 .gitattributes。
# 冒烟绿≠真机免检：fixture 为出厂模板态（PITFALLS 2026-12-29 条目）。
install_fw() {
  local dst="$1"
  mkdir -p "$dst/agentteam-next/workspace/deliverables" \
           "$dst/agentteam-next/workspace/dialogs" \
           "$dst/agentteam-next/workspace/refs"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --exclude=.git --exclude=.gitattributes --exclude=/workspace --exclude=/PROJECT.md \
      "$FW_SRC/" "$dst/agentteam-next/"
  else
    shopt -s dotglob nullglob
    local item
    for item in "$FW_SRC"/*; do
      case "$(basename "$item")" in .git|.gitattributes|workspace|PROJECT.md) continue ;; esac   # .gitattributes：SRC_REPO 源仓根件不进 FW 内（D-060 ③ cp 回退分支同防线）
      cp -r "$item" "$dst/agentteam-next/"
    done
  fi
  cp "$FW_SRC/templates/PROJECT.md" "$dst/agentteam-next/PROJECT.md"
  cp "$FW_SRC/templates/workspace-决策台账.md" "$dst/agentteam-next/workspace/DECISIONS.md"
  cp "$FW_SRC/templates/gitattributes" "$dst/.gitattributes"
}

# 目标项目建仓：git init -b master + 幂等 .gitignore + 基线提交 + 打 tag（在子 shell 里 cd，不污染调用方）
build_repo() {
  local root="$1"
  (
    cd "$root"
    git init -b master >/dev/null 2>&1
    if [ ! -f .gitignore ]; then printf 'node_modules/\n*.log\n.DS_Store\n' > .gitignore; fi
    git add -A
    git -c user.name=smoke -c user.email=smoke@example.com commit -m baseline >/dev/null 2>&1
    git tag baseline-c0
  )
}

# —— 步骤①：临时项目目录（mkdtemp 已给出 $T）——
mkdir -p "$PROJ" "$PROJ2" && step_pass "1. 临时项目目录" || step_fail "1. 临时项目目录"

# —— 步骤②：安装框架骨架 ——
( install_fw "$PROJ" ) && step_pass "2. 框架安装" || step_fail "2. 框架安装"

# —— 步骤③：目标项目建仓 + 基线 ——
build_repo "$PROJ" && step_pass "3. 建仓+基线" || step_fail "3. 建仓+基线"

# —— 步骤④：env-check（已接入项目应 rc∈{0,2}）——
expect_rc "4. env-check --project" '^(0|2)$' bash "$TOOLS/env-check.sh" --project "$PROJ"

# —— 步骤⑤：selfcheck 未开机模式 rc==0 且 totalChecks>0 ——
rc=0
SELF_JSON="$(node "$TOOLS/selfcheck.mjs" "$PROJ" --json 2>/dev/null)" || rc=$?
if [ "$rc" -eq 0 ]; then
  step_pass "5a. selfcheck 未开机 rc==0"
else
  step_fail "5a. selfcheck 未开机（rc=$rc，期望 0）"
fi
if printf '%s' "$SELF_JSON" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.exit(j.totalChecks>0?0:1)'; then
  step_pass "5b. totalChecks>0"
else
  step_fail "5b. totalChecks<=0 或 JSON 不可解析"
fi

# —— 步骤⑥：gate-check 新项目 rc==1（G4 缺交付物=正确 FAIL）——
expect_rc "6. gate-check 新项目 rc==1" '^1$' node "$TOOLS/gate-check.mjs" "$PROJ"

# —— 步骤⑦：向 PROJECT.md 注入「变更 #1 + {{TODO:probe}}」→ selfcheck rc==1（S1 命中）——
{
  printf '\n### 变更 #1：冒烟（%s）\n' "$(date +%F)"
  printf '{{TODO:probe}}\n'
} >> "$PROJ/agentteam-next/PROJECT.md"
expect_rc "7. 注入后 selfcheck rc==1（S1 命中）" '^1$' node "$TOOLS/selfcheck.mjs" "$PROJ"

# —— 步骤⑧：mkdir 越权目录 agentteam/ → selfcheck rc==1（S3）——
mkdir -p "$PROJ/agentteam"
expect_rc "8. S3 越权目录 rc==1" '^1$' node "$TOOLS/selfcheck.mjs" "$PROJ"

# —— 步骤⑨：负向参数四个（全部应 rc==2）——
expect_rc "9a. selfcheck 无参数"      '^2$' node "$TOOLS/selfcheck.mjs"
expect_rc "9b. selfcheck --only=NOPE" '^2$' node "$TOOLS/selfcheck.mjs" "$PROJ" --only=NOPE
expect_rc "9c. gate-check 无参数"     '^2$' node "$TOOLS/gate-check.mjs"
expect_rc "9d. sync-agentteam.sh 无参数" '^2$' bash "$TOOLS/sync-agentteam.sh"

# —— 步骤⑩：sync 保护语义（脚本侧独立覆盖 S9）：先埋标记再同步，断言标记原样 ——
( install_fw "$PROJ2" )
printf '【项目真实档案-不许覆盖】\n' > "$PROJ2/agentteam-next/PROJECT.md"
mkdir -p "$PROJ2/agentteam-next/workspace/deliverables"
printf '【工作区标记-不许覆盖】\n' > "$PROJ2/agentteam-next/workspace/deliverables/mark.md"
if bash "$TOOLS/sync-agentteam.sh" "$PROJ2"; then
  step_pass "10a. sync 执行"
else
  step_fail "10a. sync 执行"
fi
if grep -q '【项目真实档案-不许覆盖】' "$PROJ2/agentteam-next/PROJECT.md" \
   && grep -q '【工作区标记-不许覆盖】' "$PROJ2/agentteam-next/workspace/deliverables/mark.md"; then
  step_pass "10b. 保护面未被覆盖"
else
  step_fail "10b. 保护面被覆盖"
fi

# —— 步骤⑪：close-out-check 正负例（变更 #9；RC §六.2 加判据必配负向）——
# 正例用专用 fixture：C4 需 git 仓且 VERSION 尾 hash 与 HEAD 对齐（收口前时点模拟）
FIX3="$T/co" && mkdir -p "$FIX3"
rsync -a --exclude=.git --exclude=.gitattributes "$FW_SRC/" "$FIX3"/agentteam-next/   # FIX3 同防线：SRC_REPO 源仓根件不进 FW 内（D-060 R4-1 第 4 处）
( cd "$FIX3" && cp agentteam-next/templates/gitattributes .gitattributes \
  && git init -q && git add -A && git commit -qm co-baseline )            # cp 必须在 commit 前（D-020②）
SHORT=$(git -C "$FIX3" rev-parse --short HEAD)
sed -i "s/ [0-9a-f]\{7,8\}\$/ $SHORT/" "$FIX3"/agentteam-next/VERSION && git -C "$FIX3" add agentteam-next/VERSION   # C4 对齐 fixture HEAD＋staged 入 index（C10 零未决前提，变更 #13）
expect_rc "11a. close-out-check 正例 rc0" '^0$' node "$TOOLS/close-out-check.mjs" "$FIX3" --json
VER=$(sed -n 's/^agentteam-next v\([0-9.]*\) .*/\1/p' "$FIX3"/agentteam-next/VERSION)   # 取 fixture 现值（D-037：负例对任意现版成立，勿拿主仓 VERSION）
sed -i "s/\*\*当前版本\*\*：v$VER/**当前版本**：v0.999.999/" "$FIX3"/agentteam-next/README.md
expect_rc "11b. README 版本行篡旧 rc1"    '^1$' node "$TOOLS/close-out-check.mjs" "$FIX3"
CO_OUT=$(node "$TOOLS/close-out-check.mjs" "$FIX3" || true)               # || true 吸收 rc1（set -o pipefail 下 node|grep 直连必翻车，R4-3）
if echo "$CO_OUT" | grep -q 'C6'; then step_pass "11c. FAIL 指名 C6"; else step_fail "11c. 未指名 C6"; fi
sed -i 's/\*\*当前版本\*\*：v1\.005\.999/**当前版本**：v1.006.000/' "$FIX3"/agentteam-next/README.md
expect_rc "11d. close-out --only=NOPE rc2" '^2$' node "$TOOLS/close-out-check.mjs" "$FIX3" --only=NOPE
expect_rc "11e. close-out 缺参 rc2"        '^2$' node "$TOOLS/close-out-check.mjs"

# 11f：台账面＋框架面双 untracked → C10 FAIL（D-046 Q2-a 两分支一次覆盖；需求单 §3.5 旧 11g 语义并入此条，§0.2 勘正）
printf 'probe\n' > "$FIX3"/agentteam-next/c10-stray.txt && mkdir -p "$FIX3"/agentteam/workspace/dialogs && printf 'probe\n' > "$FIX3"/agentteam/workspace/dialogs/c10-probe.md && mkdir -p "$FIX3"/agentteam/workspace/deliverables && printf 'probe\n' > "$FIX3"/agentteam/workspace/deliverables/c10-探针.md   # CJK 名防回归（D-048②：quotepath 引号包裹曾致台账面误分级 WARN）
rc=0
CO_OUT=$(node "$TOOLS/close-out-check.mjs" "$FIX3" --only=C10) || rc=$?
if [ "$rc" -eq 1 ] && echo "$CO_OUT" | grep -q 'C10'; then step_pass "11f. C10 台账/框架面 untracked rc1（指名）"; else step_fail "11f. untracked 态（rc=$rc，期望 1 且指名 C10）"; fi
# 11g：已跟踪件追加＝未 staged ` M` → FAIL（D-046 Q4 口径）
printf 'x\n' >> "$FIX3"/agentteam-next/PITFALLS.md
expect_rc "11g. C10 未 staged rc1" '^1$' node "$TOOLS/close-out-check.mjs" "$FIX3" --only=C10
# 11h：全部 staged＝C9② 正常态 → PASS 计数（grep「待入库」防 SKIP 假绿：SKIP 也 rc0，唯有计数提示证明走了 PASS 分支）
git -C "$FIX3" add -A
rc=0
CO_OUT=$(node "$TOOLS/close-out-check.mjs" "$FIX3" --only=C10) || rc=$?
if [ "$rc" -eq 0 ] && echo "$CO_OUT" | grep -q '待入库'; then step_pass "11h. staged 待入库 PASS rc0（计数提示）"; else step_fail "11h. staged 态（rc=$rc，期望 0 且输出含「待入库」）"; fi
# —— 步骤⑫：install_fw 模板态负例对照（变更 #10；脏 FW_SRC 双路径，改前改后证据内建）——
# 脏源副本：开机态实档 PROJECT.md（S5 单机理：引用必不存在的框架外固定占位路径 agentteam/）
DIRTY_FW_SRC="$T/dirty-fw" && rsync -a --exclude=.git "$FW_SRC/" "$DIRTY_FW_SRC"/
{
  printf '# PROJECT（实档模拟）\n\n引用 `agentteam/PROJECT.md §7`（框架外遗留指针）\n\n## 7. 变更记录\n\n### 变更 #1：遗留实档（%s）\n' "$(date +%F)"
} > "$DIRTY_FW_SRC/PROJECT.md"
mkdir -p "$DIRTY_FW_SRC/workspace" && printf '实档台账 D-001\n' > "$DIRTY_FW_SRC/workspace/DECISIONS.md"
# 路径 A：裸整装（改造前 install_fw 语义，仅排 .git）→ 实档进 fixture → selfcheck S5 命中 rc1
PROJ3="$T/proj3" && mkdir -p "$PROJ3"
rsync -a --exclude=.git "$DIRTY_FW_SRC/" "$PROJ3/agentteam-next/"
expect_rc "12a. 脏源裸整装 selfcheck rc1（S5 框架外命中，改前形态）" '^1$' node "$TOOLS/selfcheck.mjs" "$PROJ3"
# 路径 B：install_fw 模板态 → 出厂模板落地 → selfcheck rc0
PROJ4="$T/proj4" && mkdir -p "$PROJ4" && git -C "$PROJ4" init -q   # 装机后必建仓（D-031：免 S3 WARN，保 rc0 正例语义完整）
( install_fw "$PROJ4" )
expect_rc "12b. install_fw 模板态 selfcheck rc0（改后形态）" '^0$' node "$TOOLS/selfcheck.mjs" "$PROJ4"

# —— 步骤⑬（D-104）：S12 改动面对拍·装机形态三态（此前恒 SKIP，等于护栏不存在）——
S12P="$T/s12" && mkdir -p "$S12P" && ( install_fw "$S12P" ) && git -C "$S12P" init -q
REQ="$S12P/agentteam-next/workspace/deliverables/需求变更说明.md"
{
  printf '## 变更 #1\n\n### #1-3 影响范围（§3）\n\n- `agentteam-next/tools/gate-check.mjs`\n'
} > "$REQ"
git -C "$S12P" add -A >/dev/null && git -C "$S12P" -c user.name=t -c user.email=t@t commit -qm s12base
printf '\n// s12 probe\n' >> "$S12P/agentteam-next/tools/gate-check.mjs"
rc=0; S12_OUT=$(node "$TOOLS/selfcheck.mjs" "$S12P" --change=1 --only=S12) || rc=$?
if [ "$rc" -eq 0 ] && echo "$S12_OUT" | grep -q '⊆ 变更'; then step_pass "13a. S12 装机形态·清单内改动 PASS"; else step_fail "13a. S12 清单内（rc=$rc，期望 0 且命中「⊆ 变更」）"; fi
printf '\n# s12 stray\n' >> "$S12P/agentteam-next/tools/smoke-test.sh"
rc=0; S12_OUT=$(node "$TOOLS/selfcheck.mjs" "$S12P" --change=1 --only=S12) || rc=$?
if [ "$rc" -eq 1 ] && echo "$S12_OUT" | grep -q '框架面越界'; then step_pass "13b. S12 框架面越界 FAIL（指名文件）"; else step_fail "13b. S12 越界（rc=$rc，期望 1 且命中「框架面越界」）"; fi
git -C "$S12P" checkout -q -- .
printf 'x\n' >> "$S12P/agentteam-next/PROJECT.md"; printf 'y\n' > "$S12P/agentteam-next/workspace/deliverables/新中文台账.md"
rc=0; S12_OUT=$(node "$TOOLS/selfcheck.mjs" "$S12P" --change=1 --only=S12) || rc=$?
if [ "$rc" -eq 2 ] && echo "$S12_OUT" | grep -q '容忍级' && ! echo "$S12_OUT" | grep -q '❌'; then step_pass "13c. S12 台账/数据面豁免 WARN（rc=2 仅 WARN，不判红，中文路径不转义）"; else step_fail "13c. S12 台账豁免（rc=$rc，期望 2 且命中「容忍级」且无 FAIL）"; fi
rm -f "$REQ"
rc=0; S12_OUT=$(node "$TOOLS/selfcheck.mjs" "$S12P" --change=1 --only=S12) || rc=$?
if [ "$rc" -eq 1 ] && echo "$S12_OUT" | grep -q '找不到需求文档'; then step_pass "13d. S12 缺需求文档 FAIL（不再静默 SKIP）"; else step_fail "13d. S12 缺文档（rc=$rc，期望 1 且命中「找不到需求文档」）"; fi

# —— 步骤⑭（变更 #7）：dist.sh 出厂产物冒烟（D-106／#7-D4）——
DIST_OUT="$T/dist" && rm -rf "$DIST_OUT"
rc=0; D_OUT=$(bash "$TOOLS/dist.sh" --dry-run "$DIST_OUT") || rc=$?
if [ "$rc" -eq 0 ] && echo "$D_OUT" | grep -q '未写入任何文件' && [ ! -e "$DIST_OUT" ]; then step_pass "14a. dist.sh --dry-run rc0 且约定格式（不落盘）"; else step_fail "14a. dist dry-run（rc=$rc，期望 0 且命中「未写入任何文件」且未建产物）"; fi
rc=0; D_OUT=$(bash "$TOOLS/dist.sh" "$DIST_OUT") || rc=$?
DIST_FW="$DIST_OUT/agentteam-next"
DIST_WS="$DIST_FW/workspace"
WS_ONLY=$(ls -A --color=never "$DIST_WS" 2>/dev/null)
if [ "$rc" -eq 0 ] && [ "$WS_ONLY" = "DECISIONS.md" ] && [ ! -d "$DIST_FW/.git" ]; then step_pass "14b. 产物 workspace/ 仅 DECISIONS.md（D-105⑤：ls -A 恰为台账；无 .git）"; else step_fail "14b. workspace 白名单（rc=$rc，期望 ls -A 恰为 DECISIONS.md；实际：${WS_ONLY:-<空>}）"; fi
if cmp -s "$DIST_FW/workspace/DECISIONS.md" "$FW_SRC/templates/决策台账.md" && cmp -s "$DIST_FW/PROJECT.md" "$FW_SRC/templates/PROJECT.md" && cmp -s "$DIST_FW/.gitattributes" "$FW_SRC/templates/gitattributes" && cmp -s "$DIST_FW/INSTALL.md" "$FW_SRC/templates/INSTALL.md"; then step_pass "14c. 四件母版字节等价（决策台账/PROJECT/.gitattributes/INSTALL）"; else step_fail "14c. 母版字节不等价"; fi
SFI="$T/dist-proj" && mkdir -p "$SFI" && cp -a "$DIST_FW" "$SFI/agentteam-next" && git -C "$SFI" init -q
rc=0; S_OUT=$(node "$TOOLS/selfcheck.mjs" "$SFI" --json) || rc=$?
S14D="$T/s14d.json"; echo "$S_OUT" > "$S14D"
if [ "$rc" -eq 0 ] && node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const sk=j.checks.filter(c=>["SKIP","INFO"].includes(c.status));const ids=sk.map(c=>c.id).sort().join(",");const g=id=>sk.find(c=>c.id===id)||{};const ok=j.summary.fail===0&&j.summary.warn===0&&j.summary.pass===10&&ids==="S1,S12,S2"&&g("S1").status==="INFO"&&g("S2").status==="INFO"&&g("S12").status==="SKIP";if(!ok){console.log("FAIL skip="+ids+" | "+sk.map(c=>c.id+":"+c.status+":"+c.note.slice(0,30)).join(" | "));process.exit(1)};console.log("OK")' "$S14D" >/dev/null 2>&1; then step_pass "14d. 产物 selfcheck rc0：skip 身份锁 {S1,S2,S12} ≡ INFO/INFO/SKIP（10 PASS/0 WARN/0 FAIL）"; else step_fail "14d. 产物 selfcheck（rc=$rc，期望 skip 恰 {S1,S2,S12} 且 INFO/INFO/SKIP；实际：$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const sk=j.checks.filter(c=>["SKIP","INFO"].includes(c.status));console.log(sk.map(c=>c.id+":"+c.status+":"+c.note.slice(0,30)).join(" | "))' "$S14D" 2>/dev/null)）"; fi
NE="$T/dist-nonempty" && mkdir -p "$NE" && printf 'keep\n' > "$NE/keep.txt"
rc=0; bash "$TOOLS/dist.sh" "$NE" >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 2 ] && [ -f "$NE/keep.txt" ] && [ ! -e "$NE/agentteam-next" ]; then step_pass "14e. 非空目录 rc2 且未动一个字节"; else step_fail "14e. 非空目录（rc=$rc，期望 2 且 keep.txt 在、无产物）"; fi
CP_OUT="$T/dist-cp" && rm -rf "$CP_OUT"
rc=0; DIST_NO_RSYNC=1 bash "$TOOLS/dist.sh" "$CP_OUT" >/dev/null 2>&1 || rc=$?
cp "$FW_SRC/templates/gitattributes" "$SFI/.gitattributes"  # 产物根带 .gitattributes（用户照 INSTALL.md 第 2 步做的事）
node "$TOOLS/selfcheck.mjs" "$SFI" --json 2>/dev/null > "$T/s3prod.json" || true
S3P_OK=$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const s3=j.checks.find(c=>c.id==="S3");process.stdout.write(s3&&s3.note.includes("项目根已带 .gitattributes")?"1":"0")' "$T/s3prod.json")
mkdir -p "$T/sub3/agentteam-next" && cp "$FW_SRC/templates/gitattributes" "$T/sub3/agentteam-next/.gitattributes"
node "$TOOLS/selfcheck.mjs" "$T/sub3" --json 2>/dev/null > "$T/s3sub.json" || true
S3S_OK=$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const s3=j.checks.find(c=>c.id==="S3");process.stdout.write(s3&&s3.note.includes("业务代码换行符未受保护")?"1":"0")' "$T/s3sub.json")
if [ "$rc" -eq 0 ] && diff -r "$DIST_FW" "$CP_OUT/agentteam-next" >/dev/null 2>&1 && [ "$S3P_OK" = "1" ] && [ "$S3S_OK" = "1" ]; then step_pass "14f. cp 降级等价 ＋ S3 分级锁（产物「项目根已带」/子树件「业务代码未受保护」）"; else step_fail "14f. cp 降级或 S3 分级（rc=$rc，S3产=$S3P_OK 子=$S3S_OK）"; fi
rc=0; D_OUT=$(bash "$TOOLS/dist.sh" --dry-run "$T/dist-dry") || rc=$?
NDRY=$(echo "$D_OUT" | grep -c '← templates/' || true)
if [ "$rc" -eq 0 ] && [ "$NDRY" -eq 4 ] && [ ! -e "$T/dist-dry" ]; then step_pass "14g. dry-run 清单含 4 个建立行且不落盘"; else step_fail "14g. dry-run 清单（rc=$rc，←templates 行=${NDRY}，期望 4 且不落盘）"; fi
mv "$SFI/agentteam-next/templates/gitattributes" "$T/ga.bak"
rc=0; node "$TOOLS/selfcheck.mjs" "$SFI" >/dev/null 2>&1 || rc=$?
mv "$T/ga.bak" "$SFI/agentteam-next/templates/gitattributes"
rc2=0; node "$TOOLS/selfcheck.mjs" "$SFI" >/dev/null 2>&1 || rc2=$?
if [ "$rc" -eq 1 ] && [ "$rc2" -eq 0 ]; then step_pass "14h. 撤母版→S5 FAIL、移回→恢复 PASS（D-108 白名单不是洞）"; else step_fail "14h. D-108 负例（撤母版 rc=$rc 期望 1；恢复 rc=$rc2 期望 0）"; fi

# —— 步骤⑮：汇总判定 ——
if [ "$FAILS" -eq 0 ]; then
  echo "SMOKE OK"
  exit 0
fi
echo "SMOKE FAILED: ${FAILS} 项失败"
exit 1
