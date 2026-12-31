# RELEASE_CHECKLIST——框架改动发布前检查表

> 适用：改了 `agentteam-next/` 下任何文件（文档、模板、工具）之后、向用户宣布「改好了」之前。
> 主控执行或指派独立角色执行；每条**当场重跑**，不许引用上一轮的旧结果。

## 一、机械检查表

| # | 检查项 | 命令（在项目根执行，`<root>` = 项目根绝对路径） | 判据 |
|---|---|---|---|
| 1 | 语法 | `node --check agentteam-next/tools/selfcheck.mjs && node --check agentteam-next/tools/gate-check.mjs` | 两命令 rc 均为 0 |
| 2 | 环境自检 | `bash agentteam-next/tools/env-check.sh --project <root>` | rc 0；缺失建议项逐条记入回报 |
| 3 | 自检全过 | `node agentteam-next/tools/selfcheck.mjs <root> --json` | rc 0 且 `summary.errors` 为 0；有 WARN 逐条说明原因 |
| 4 | 交付门 | `node agentteam-next/tools/gate-check.mjs <root> --json` | rc 0 且无 FAIL 级条目 |
| 5 | 冒烟 | `bash agentteam-next/tools/smoke-test.sh <root>` | rc 0，且已知信号（B2 依赖类）逐条对得上预期 |
| 6 | 过滤参数 | `node agentteam-next/tools/selfcheck.mjs <root> --only=S5 --json` | rc 与 `checks` 数组只含 S5 一项 |
| 7 | 非法参数 | `node agentteam-next/tools/selfcheck.mjs <root> --only=NOPE` | rc 2 且输出指名非法 ID |
| 8 | 工作区干净 | `git status --porcelain`（改动已提交或已按流程暂存） | 输出符合当前阶段预期，无意外文件 |
| 9 | 属性文件 | `diff agentteam-next/templates/gitattributes .gitattributes` | 输出为空（有项目定制时说明差异点） |
| 10 | 入口可达 | `ls agentteam-next/START-HERE.md` | 文件存在，且 §一 两条命令可在新环境原样复制执行 |
| 11 | 版次文件 | `node agentteam-next/tools/close-out-check.mjs <root> --json` | rc 0 且无 FAIL（C1 版次格式；C4 短 hash 与**收口 commit 前的** `git rev-parse --short HEAD` 一致；C9 回滚干跑（--change=<N>））；语义版次定义见 CHANGELOG.md §版本规则 |
| 12 | 变更履历 | `node agentteam-next/tools/close-out-check.mjs <root> --json --change=<N>`（\<N\>＝本次变更编号） | rc 0 且无 FAIL（C2 版本互洽；C3 本次变更已登记） |
| 13 | README 对拍 | `node agentteam-next/tools/close-out-check.mjs <root> --json` | rc 0 且无 FAIL（C6 README 版本行；C7 目录树对拍＋同源防漂移＋§引用实存） |
| 14 | 台账同步 | `node agentteam-next/tools/close-out-check.mjs <root> --json` | rc 0 且无 FAIL（C10 收口面零未决：台账/框架面 untracked 与未 staged 改动=FAIL；根级临时件=WARN；staged 待入库=PASS 计数） |

## 一b、负向用例表

每条正向检查都有一组「故意喂错」的负向断言，清单与预期结果统一维护在
`tools/smoke-test.sh` 的断言注释里（含：占位符注入、坏参数、缺文件、坏 JSON、台账残留（C10 三态）各场景）。
本表不复制断言内容，只指针化——负向用例以冒烟脚本为准，冒烟跑过即本表过。

## 二、当场重跑数数

- 上表每条命令**现在**跑一遍，把 rc 与关键字段抄进回报；「上一轮跑过」不算数。
- 冒烟的通过/失败条数以本次输出为准逐条列出；有失败先分类（已知信号 / 新回归）再决定是否继续。

## 三、盲走

- 开一个**全新会话**，只给它 M3 那句话（`START-HERE.md` 头部的原文），不给任何其他上下文，
  看它能否独立完成开机判断。走不通 = 入口文档有洞，回去修 START-HERE。
- 盲走结论记入回报（走到哪一步、卡在哪句）。

## 四、提交信息

- 返修轮的提交信息必须**指名修的是哪条指控**（引用审查条目编号或检查项 ID），不写「fix bug」。
- 例：`fix(S5): 章节头匹配支持 N.M 子节（审查轮 1 条目 3）`。
- 主控打检查点时在 PROJECT.md §7 同步收口对应变更条目。

## 五、双 bash 验证

- 检查表命令在**两个独立的 bash 会话**里各跑一遍：防单会话内的环境残留（临时文件、
  导出变量、工作目录漂移）把假阳性洗成通过。
- 两轮结果不一致 = 有会话依赖，先找根因再谈发布。

## 六、维护规则

1. 本表条目超过 10 条机械可判时，超出的条目自动化挪进 `tools/selfcheck.mjs`，本表只留指针。
2. 给 selfcheck / gate-check 加任何新检查项，必须同步加负向测试（冒烟断言组），否则视为没写完。
3. 每条检查必须有「命令 + 判据」两要素，只有命令没有判据的条目不允许入表。
4. 已知信号（预期失败）必须有出处（哪次变更引入、为什么留着），无出处的失败一律当回归处理。

## 七、升级路径自证（发版必跑）

改了升级链路（`tools/sync-agentteam.sh`、`START-HERE.md` §六、`VERSION`）之后，发版前在 /tmp 最小 fixture 上实测「同步不伤用户数据」。判据三要素：命令＋判据见下方三步。

```bash
# 1. 造最小装机 fixture 并预置哨兵（即用即清）
FIX=/tmp/rel-$(date +%s) && mkdir -p "$FIX"
rsync -a --exclude=.git agentteam-next/ "$FIX"/agentteam-next/
echo "SENTINEL-用户决策-$(date +%s)" >> "$FIX"/agentteam-next/workspace/DECISIONS.md
echo "SENTINEL-实档-$(date +%s)" >> "$FIX"/agentteam-next/PROJECT.md
cp -r "$FIX"/agentteam-next/workspace /tmp/ws-before
# 2. 预览 + 正式同步
bash agentteam-next/tools/sync-agentteam.sh "$FIX" --dry-run
bash agentteam-next/tools/sync-agentteam.sh "$FIX" --backup
# 3. 断言（三条全过才算过）
diff -r /tmp/ws-before "$FIX"/agentteam-next/workspace        # 判据：输出为空（用户数据零覆盖）
grep -q "SENTINEL-实档" "$FIX"/agentteam-next/PROJECT.md       # 判据：rc 0（实档原样）
diff -r --exclude=workspace --exclude=PROJECT.md agentteam-next/ "$FIX"/agentteam-next/   # 判据：输出为空（框架文件与源一致）
rm -rf "$FIX" /tmp/ws-before /tmp/agentteam-sync-*.tar.gz      # 收尾零残留
```

```bash
# 4. --easy 全链自证（D-017 Q5-A）：第二个最小 fixture，单命令替代步 2 两行
FIX2=/tmp/rel-easy-$(date +%s) && mkdir -p "$FIX2"
rsync -a --exclude=.git agentteam-next/ "$FIX2"/agentteam-next/
echo "SENTINEL-用户决策-$(date +%s)" >> "$FIX2"/agentteam-next/workspace/DECISIONS.md
cd "$FIX2" && cp agentteam-next/templates/gitattributes .gitattributes && git init -q && git add -A && git commit -qm init && cd - >/dev/null   # 主回退点前置三连（闸 1/2 要求：无仓/dirty 均 rc2）——cp 必须在 commit 之前（cp-after-commit 会留 untracked 自 dirty，闸 2 拒 rc2；D-020②）
bash agentteam-next/tools/sync-agentteam.sh "$FIX2" --easy   # 判据：rc 0；成功输出不含 [easy:step-
#    断言（步 3 同款三条对 $FIX2 全过）＋ checkpoint/upgrade 两 commit 存在 + 幂等重跑 rc0（V-8）
rm -rf "$FIX2"                                               # 收尾零残留
```

- 本表只验「当前源 → 已装机」的保护面与到达性；跨版升级（旧装机无 VERSION 起步）、盲走、回退实走、幂等负例属变更验收链（满仓 fixture），不在发版日常。
- 远端同步自证（变更 #15）：--easy 输出含「步 7（提示）」行且 rc 仍 0——脚本不自动 push，`git subtree push --prefix=agentteam-next origin master` 由主控人工执行，未同步则远端滞后本地。
