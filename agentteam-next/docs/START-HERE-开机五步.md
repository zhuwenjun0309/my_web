> 本文件不是必读件，由 START-HERE.md §二 的原位索引行指向。
> 触发条件：新项目首开／存量首次接入／框架升级后首次开机（维护模式不必读）。
> 移出字节：START-HERE §二 8856 B → 骨架 622 B，2026-12-31 实测。
> 内容来源：v2.000.001 的 START-HERE.md L33–L154，逐字搬入未改写。

## 二、开机五步

> 你（主控）此刻没有任何上文。按顺序做完这五步再派第一个活。

### 二.0 环境自检与状态判断（步骤 0）

**① 机器层**（秒出结论，只读）：

```bash
bash <项目根>/agentteam-next/tools/env-check.sh --project <项目根>
node <项目根>/agentteam-next/tools/selfcheck.mjs <项目根>
```

- `tools/env-check.sh` 查机器与项目安装形态；退出码：0 全过 / 1 必需项缺失（**停工**，把缺项与安装命令逐条告诉用户）/ 2 仅建议项缺失或参数错（开工，但把降级后果告诉用户）。
- `tools/selfcheck.mjs` 查框架自身自洽（安装形态、文档指针、锚点、参数拼写）。**新装未开机是预期形态**：此时它按「未开机模式」降级输出 INFO；未建仓时 S3 判 WARN、退出码为 2，自建仓后（步骤 3）归 0。

**② 平台层**（shell 看不见，只能自己试）：

| 检查项 | 怎么查 | 不通过怎么办 |
|---|---|---|
| Agent Team 插件 | 试调 `list_agents` | 停。让用户按 `platform-facts.md` §十二 的唯一正确写法启用插件 |
| 队友工具齐全 | `team_task_list` / `send_message` / `team_task_create` 都在工具表里 | 停，缺一个流程就断 |
| 自己是不是 Lead | `spawn_teammate` 是 Lead 专属；判断方式是**能调 `list_agents` 看到名册**，不要拿 spawn 当探针（名字不可回收，名册上限 16） | 报 `Only the Team Lead may call this tool` → 告诉用户换主会话重开，`subagent` 顶不了（`platform-facts.md` §十六） |

**③ 判断项目状态**（三个信号一起看：PROJECT.md 填没填、§7 有没有变更记录、项目根有没有源码）：

| 分支编号 | 状态 | 判据 | 走哪条路 |
|---|---|---|---|
| **A-1** | 新项目 | PROJECT.md 全是占位 + 项目根无源码 | 步骤 0 → 1 → 2 → 3 → 4（全套） |
| **B-1** | 存量首次接入 | PROJECT.md 全是占位 + **项目根已有源码**（或有 git 历史） | 步骤 0 → 1（存量口径）→ 2 → 3（只确认仓库，已有仓不 `git init`）→ **派 arch 反推设计**（见 `roles/lead/ROLE.md` §Maintenance）→ 步骤 4 |
| **C-1** | 维护模式 | PROJECT.md §7 能数出真实的「变更 #2 / #3 …」 | 只做步骤 0 和步骤 4（见 §五） |
| **C-2** | 自举模式 | 当前变更清单（需求文档 §3）含 `agentteam-next/` 下将实际修改的框架文件 | 步骤 0 → 4 + 自举简则（§五b） |

判据一句话：**框架是新装的但代码是旧的 → 走 B-1；档案已填且 §7 有变更 → 走 C-1。变更对象就是框架自身 → 走 C-2（先拍快照再动手）。**

**位置判据（先于分支表）**：仓根直接有 `START-HERE.md` 且无 `agentteam-next/` 目录＝**框架源仓形态**（clone 下来的框架本体仓）——改框架走自举（C-2，仓内 `workspace/` 即台账位）；开发其他项目走装机。`<项目根>/agentteam-next/START-HERE.md` 存在＝装机形态，按下表判定（真源＝台账 agentteam/PROJECT.md）。此判据与 `tools/selfcheck.mjs`、`tools/close-out-check.mjs` 的形态分支同源（同一文件位置事实）。

> 纯框架源仓形态（仓根 START-HERE 在位＋无 agentteam-next/ 目录）：改框架走 **C-2** 自举（仓内 workspace/ 即台账位），判定真源＝文件位置（见上位置判据），非台账是否随仓。

> 在 Windows 上跑？→ `platform-facts.md` §十八（装 Git for Windows、shell 配置 `args` 不可省、
> `.gitattributes` 防 CRLF，三件事缺一不可）。

### 二.1 五轮立项访谈（步骤 1）

`PROJECT.md` 里全是占位。**不要自己猜、不要编、不要留空**——用五轮访谈把答案问出来。

| 轮 | 主题 | 要问出来的东西 | 一次最多问 |
|---|---|---|---|
| 1 | 这件事本身 | 一句话是什么、给谁用、现在怎么凑合、不做会怎样 | 1 条 |
| 2 | 成功长什么样 | 什么算成了（要能验证）、什么算白做了、必做与可选边界 | 1 条 |
| 3 | 现实条件 | 跑在哪、谁维护、会什么、硬截止、已有资产 | 1 条 |
| 4 | 技术硬约束 | 语言/工具链、必须沿用什么、部署通道、怎么算跑起来、怎么算测过 | 1 条 |
| 5 | 收口 | 整体复述，问「有没有说错或漏的」，拿到一句「可以开工」 | — |

三条铁律：

1. **提问方式只有一种**：`ask_user_question` 选择框（单选/多选/自定义填写），`questions` 数组里**每次只放 1 条**，用户答完再抛下一条。「一轮」可以问很多条，但一次只弹 1 条。**禁止在正文里罗列问题清单让用户逐条打字回答**——正文只做陈述与汇报，凡是需要用户给答案的地方一律弹框，不许靠用户从一堆文字里挑题作答。
2. **每轮结束必须复述**：「我理解你要的是 X，范围是 Y，不做 Z——对吗？」不复述等于白问。
3. **必须问到能写出这两条**：「怎么算跑起来了」「怎么算测过了」。**这两条空着不许开工**——qa 拿它们当验收标准。

- 核对表的 **11 条是下限**（数字真源与逐条清单在 `templates/立项访谈.md`，本节只引节号不复制内容）：项目名与一句话定位 / 语言工具链版本 / 跑在哪 / 外部依赖 / 部署通道 / 怎么算跑起来 / 怎么算测过 / 参考文档 / 什么算成了 / 什么算白做了 / 必做可选边界。
- **用户没说的填占位，不许填默认值**——部署方式、传输协议、目标路径、端口是用户决策（由 lead 拍板记台账）。
- 访谈全程记进 `workspace/deliverables/立项访谈.md`（从 `templates/立项访谈.md` 复制），**一问一答照抄原话**，不要翻译成需求语言。
- 存量接入（B-1）：不跑五轮，改问四问（这项目现在做什么 / 怎么部署 / 有无现成文档 / 你最怕哪里被改坏）；编码风格 7 项去**代码实测**，不问用户。

### 二.2 写 PROJECT.md（步骤 2）

- 按 `agentteam-next/PROJECT.md` 模板逐节填写，**占位全替换**——模板里双花括号包起来的占位符一个不剩。
- 同时在 **§7 预记第一条变更**，否则开机后、首个真实变更交付前跑 selfcheck / gate-check 时「§7 无变更记录」会触发误报：

```text
### 变更 #1：框架接入（<日期>）
状态：进行中
```

- §3 当前状态写「开发中」；§2 工具链严格档从访谈轮 4 的答案来（dev 零告警依据）。
- 填完自检（占位计数必须为 0）：

```bash
grep -c '{{TODO:' agentteam-next/PROJECT.md
```

### 二.3 建仓（步骤 3，单仓）

单仓语义：`agentteam-next/` 是项目根仓的普通子目录，随项目一起提交；**没有第二个仓库**。

```bash
# 0. git 身份没配过先配（否则首次 commit 直接失败）
git config --get user.email >/dev/null 2>&1 || echo "先跑 git config --global user.name / user.email"

# 1. 项目根建仓（已有仓库跳过 init）
git init -b master

# 2. .gitignore 幂等追加（缺哪行补哪行，重复跑无副作用；不要用覆盖写）
for L in '__pycache__/' '*.pyc' 'node_modules/' 'build/' 'dist/' '.DS_Store' '/tmp/'; do
  grep -qxF "$L" .gitignore 2>/dev/null || echo "$L" >> .gitignore
done

# 3. 校验 .gitattributes 已复制（§一 第二条命令）
ls .gitattributes || echo "回 §一 补复制"

# 4. 决策台账开档（工作区骨架一并建；格式见 templates/决策台账.md）
mkdir -p agentteam-next/workspace/deliverables agentteam-next/workspace/dialogs agentteam-next/workspace/refs
touch agentteam-next/workspace/DECISIONS.md agentteam-next/workspace/refs/.gitkeep

# 5. 首次提交 + 基线 tag
git add -A && git commit -m "init: 项目骨架 + 框架接入"
git tag baseline-c0
```

- 之后的提交规则（三级）：**队友一律不 commit**；主控阶段完成时打检查点提交并回报哈希；push 永远等用户说「推」（`roles/PLAYBOOK.md` §5）。
- 不想把 `agentteam-next/` 提交进项目仓？→ `README.md` §九（代价与备份要求写在那里）。

### 二.4 一次拉齐六角色（步骤 4）

- 按 `roles/spawn-prompts.md` 的五个队友模板（analyst / arch / dev / reviewer / qa）依次 `spawn_teammate`，`context: "fresh"`，prompt 里给全绝对路径。「六角色」= 主控（你自己）+ 这五个队友。
- 每份 prompt 末尾带 B 段追加（已就位握手）：「先读完必读文件，`send_message` 给 lead 报一句已就位，停下等派单——不要自己找活，不要改任何文件」。
- **禁止 spawn 后立即派活**：等五个「已就位」回报齐了再开第一阶段。
- 为什么一次拉齐、为什么 idle 不烧 token：见 `roles/PLAYBOOK.md` §2 与 `platform-facts.md` §十四。

---

