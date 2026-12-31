# README——agentteam-next 框架说明

> 给「想知道这套东西为什么长这样」的人（人类或 AI）。操作指令一律从 `START-HERE.md` 进。
>
> **作者**：zhuwenjun ｜ **当前版本**：v2.004.000 ｜ 版本规则与变更履历见 [CHANGELOG.md](CHANGELOG.md)

## 一、这是什么

agentteam-next 是一个把多 agent 协作流程**文件化**的框架：六个角色（1 主控 + 5 队友）、
三档流程、五步开机、两条自检工具链。它不装任何运行时，本体就是一批 Markdown 文档 +
两个工具脚本，复制进你的项目根即可用。

如何开机：用户对主控说一句话——

```text
读 <项目根>/agentteam-next/START-HERE.md，然后开始工作。
```

主控自己读、自己判状态、自己走五步，不需要用户在旁边指挥。

## 二、前提

| 级别 | 项 | 缺失后果 |
|---|---|---|
| ★必需 | agent-teams 插件与队友工具（`spawn_teammate` / `send_message` / `team_task_*` / `list_agents`） | 拉不起队友，框架整个不工作 |
| ★必需 | `bash` / `git` / `node ≥18` / `/tmp` 可写 | 基线回退、自检、交付门全断 |
| 存在但禁用 | `wait_agent` | 用了白烧 token 且测出不可靠（`platform-facts.md` §六） |
| ☆建议 | `rsync` / `tar` / 队友模型与主控一致 | 降级方案见 `START-HERE.md` §一 |

## 三、目录全树

> `.gitattributes` 在框架源仓＝仓根树内实存件（与 `templates/gitattributes` 同源，C7 双形态锚点防漂移）；装机态＝项目根件（装机第二条 cp）——README 树以框架本体视角书写，单份双形态通用。
>
> 产物内还有一份 `.gitattributes` 内部件（dist 铺设，保护 `agentteam-next/` 子树）；`INSTALL.md` 同为 `tools/dist.sh` 产物件（只在出厂产物存在；混居开发场无此件属正常，S5 按母版存在性校验）。

```text
agentteam-next/
├── .gitignore             # 快照目录忽略规则（**/workspace/shadow-*）：自举影子副本干活期在树内、收口即销，不随变更入库
├── START-HERE.md          # 唯一入口：安装/开机/三档流程/文档导航
├── VERSION                 # 框架版次锚点：单行 agentteam-next v<主.次.补各三位> <日期> <源仓短hash>；升级自动携带，格式真源 RELEASE_CHECKLIST.md #11
├── CHANGELOG.md            # 变更履历：语义版次 + 改了什么，最新在上；格式真源见本文件头部维护规则
├── README.md               # 本文件：设计与约定
    # 产物根另有 INSTALL.md：产物自带装机说明（≤40 行，零手工 cp），dist 铺设，源仓无此件
├── PROJECT.md             # 项目档案模板（开机时填写；sync 升级不覆盖）
├── CODING_STYLE.md        # 编码规范：铁律/建议/项目级三层
├── DOC_CONVENTIONS.md     # 文档规范：格式、引用、白名单
├── RELEASE_CHECKLIST.md   # 发布前机械检查表
├── PITFALLS.md            # 历史踩坑记录（四类 + 追加区）
├── platform-facts.md      # DSH 平台实测事实库（主控维护）
├── docs/                 # 按需件（不在必读面）：START-HERE-安装与升级.md、START-HERE-开机五步.md
├── tools/                 # cleanup-tmp.sh / close-out-check.mjs / dist.sh / env-check.sh / fast-admit.mjs / fin-report.mjs / gate-check.mjs / load-report.mjs / selfcheck.mjs / smoke-test.sh / sync-agentteam.sh / token-report.mjs
├── roles/                  # 六个子目录（lead/ analyst/ arch/ dev/ reviewer/ qa/）各一份 ROLE.md；PLAYBOOK.md 与 spawn-prompts.md 在 roles/ 根下
├── templates/             # 16 份文档模板（立项访谈、需求变更、问题分析、PROJECT 出厂、workspace 台账出厂……）+ gitattributes
├── profiles/              # 语言参考档（如 cpp.md）
└── workspace/             # 运行时工作区：deliverables/ dialogs/ refs/ DECISIONS.md
```

出厂装配与框架升级是两件事（一张表说完）：

| 维度 | `tools/sync-agentteam.sh` | `tools/dist.sh` |
|---|---|---|
| 一句话 | 把框架**升级**进已接入项目 | 生成**可 `cp -r` 即用**的新产物 |
| 输入 | `<目标项目根>`（须已接入） | `<输出目录>`（须空或不存在） |
| 输出 | 就地刷新 `agentteam-next/` | 一棵干净的 `agentteam-next/` |
| 保护面 | `PROJECT.md`／`workspace/`／`.git` 永不覆盖 | 这些**根本不进产物** |
| 危险动作 | 覆盖框架面（`--backup` 兜底） | 无覆盖（非空即退 2） |
| 谁用 | 已有项目维护者 | 新项目首装者 |
| 幂等 | 可重复跑（rsync 增量） | 同目录**不可**重复（换目录） |
| 退出码 | 0／1／2 | 0／1／2 |

## 四、谁写的放在哪

| 来源 | 位置 | 例子 |
|---|---|---|
| agent 产出 | `workspace/deliverables/` | 立项访谈、需求变更说明、需求规格书、问题分析报告、架构设计、详细设计、审查报告、测试报告 |
| 人类给的材料 | `workspace/refs/` | 需求截图、旧代码说明、会议纪要 |
| 对话存档 | `workspace/dialogs/<角色名>.md` | 各角色逐轮记录，返修追溯的凭据 |
| 决策台账 | `workspace/DECISIONS.md` | D-001 起编号，用户拍板的事都记这里 |

## 五、六个角色

| 角色 | 干什么 | 绝不做什么 |
|---|---|---|
| lead 主控 | 派单、核实回报、阶段收口、对话用户 | 不替队友写码写文档 |
| analyst 分析 | 变更/问题先问清再落文档 | 不给实现结论 |
| arch 架构 | 需求→架构→详细设计 | 不写实现代码 |
| dev 实现 | 按详细设计写码，构建零告警 | 不改设计、不 commit |
| reviewer 审查 | 独立对照详设审实现 | 不顺手修码 |
| qa 验收 | 按验收标准跑真实验收 | 不改代码、不产报告外文件 |

实现者与验证者**永远分离**：谁写的谁不验，谁验的谁没写。

## 六、核心原则

1. **派活说人话**：任务描述给「做什么 + 为什么 + 边界 + 交付物路径」，不堆形容词。
2. **先跑再报**：任何「已完成」必须有可复现的命令与输出撑着，否则当没做。
3. **上报矛盾，不要裁决**：设计互相打架、现实与文档冲突时，把矛盾原样抛给主控，别自己猜一个答案糊弄过去。
4. **不脑补**：缺信息就问，问不到就明说「缺」，绝不拿编造的内容顶上。
5. **快照先于动作**：动大概率要回退的东西之前，先留可回退点（`git stash create`、备份文件、tag）。
6. **改动最小化**：只碰任务范围内声明的文件；顺手「修好」范围外的东西 = 制造未知回归。
7. **每轮可追溯**：改了什么、为什么改、验证结果，落盘到 dialogs 与变更记录里，事后能复盘。

## 七、四种工作分支（开机两种 ＋ 维护 ＋ 自举）

> 真源＝`START-HERE.md` §二 分支表；本节只让 README 能「读出」你在哪一支。四支互斥：先按**位置判据**定形态（仓根有 START-HERE 且无 `agentteam-next/`＝框架源仓；否则＝装机），再按台账定分支。

| 分支 | 状态 | 判据 | 入口 |
|---|---|---|---|
| **A-1** | 新项目 | `PROJECT.md` 全占位 ＋ 项目根无源码 | `START-HERE.md` §二 五步全套 |
| **B-1** | 存量接入 | 全占位 ＋ 根有源码或 git 历史（接入子步 B-2…B-9 见 `roles/PLAYBOOK.md` §8） | `START-HERE.md` §二 五步全套 |
| **C-1** | 维护 | `PROJECT.md` §7 已能数出真实「变更 #N」，改的是业务代码 | `START-HERE.md` §五，只做步骤 0 和 4 |
| **C-2** | **自举** | 当前变更清单含 `agentteam-next/` 下将实际修改的框架文件（**改框架自身**） | 步骤 0→4 ＋ `START-HERE.md` §五b 自举简则 |

判据一句话：**新装但代码是旧的 → B-1；档案已填且 §7 有变更 → C-1；变更对象就是框架自身 → C-2。**
自举（C-2）不是「维护的高配版」：它多了检查点 tag、`workspace/shadow-变更#N/` 影子快照、冻结区放行标注（§3 明列＋〔冻结区〕）与 `selfcheck --change=N` 改动面对拍——少任何一样，改框架就等于裸奔。

## 八、流程概览

```text
开机五步：环境自检 → 立项访谈 → 填 PROJECT → 建仓 → 拉齐六角色
三档流程：A-2 微改动（主控直改） / A-3 轻量（dev+主控验证） / A-4 完整（六角色链）
A-4 链路：分析 → 架构＋详设（同一派单）→（用户确认 ×3）→ 实现 → 审查∥验收（并行）→（用户确认）→ 收口
存量接入：B-1..B-9 逐步命令见 roles/PLAYBOOK.md §8；判据与角色动作见 roles/lead/ROLE.md §Maintenance
自举（C-2）：检查点 tag → 影子快照 → 冻结区放行 → close-out --change=N 回滚干跑（见 START-HERE.md §五b）
```

每档的判据与预算闸门（回退上限、轮次上限）在 `START-HERE.md` §三。

## 九、单仓说明（决策 D-011）

`agentteam-next/` 是**项目根仓的普通子目录**，随项目一起提交；没有第二个仓库。

- 好处：一次 `git diff` 看全框架与项目的改动；检查点 tag 同时锚住两边。
- 代价：框架升级时项目仓会出现一批框架 diff（sync 工具用 `--dry-run` 预览、`--backup` 备份）。
- 不想提交它？可以 `.gitignore` 整个目录，但**升级前必须备份** `agentteam-next/workspace/` 与
  `agentteam-next/PROJECT.md`——sync 不会覆盖这两处，删了就真没了。

## 十、工具用法附注（#4 快轨）

- `node tools/load-report.mjs --judge --sessions <会话根>`：人读判定表（W1／W2／实读率／J2／J5）。
  - 加 `--sample-label "合成样本-n2"` 时首行标样本与性质（含「合成」→ **不得据此宣称真实收益**，D-084）；缺省不标＝按真实样本读；**样本不完整时**该行打印 `sample=incomplete` 及原因（见下）。
  - 形态自动识别：派单正文带 `[[MODE:FAST-N1]]`／`[[MODE:FAST-N2]]` 标记时进快轨分栏（`--json` 的 `mode` 字段：`slow`／`fast-n1`／`fast-n2`／`mixed`）。
  - **标记与派单／接收方会话数不匹配 → `sample=incomplete` 并拒判 J2**（不打印 1.5 这类中间数），且**不回落 slow**（D-097）；全无标记＝slow（旧样本零漂移）。
  - J2 分母＝实际参与段数（slow 5／fast-n2 2／fast-n1 1，D-087）；`mixed` 只报「须按 mode 分栏」。
- `node tools/fast-admit.mjs <派单卡.md> --baseline-tools <n> [--declare-micro] [--json]`：快轨准入判定（C1–C5＋红线四件＋tier，rc 0/1/2/3）。
  - A-2 须同时满足：声明不改变行为 **且** 预计行数 <100 **且** 显式 `--declare-micro`（D-096）；`tier/mode` 分字段输出。
  - 缺 `--baseline-tools` → rc3（拒判，不猜）；卡格式错 → rc2；C1–C5 任一假或升 A-4 → rc1。
  - `--json` 输出 `rc/ok/tier/tierReason/mode/criteria/redLinesChecked/redLinesMissing`；A-2/A-3/A-4 的 `mode` 为 null。
