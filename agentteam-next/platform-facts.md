# 平台实证事实库（platform-facts）

> 主控维护。记录 DSH 平台上**实际踩过、验证过**的行为，区别于文档里写的"应该怎样"。
> 新增事实时附上证据（命令输出、源码行号、时间），不要凭印象写。

---

## 一、最危险的一条：队友会凭空杜撰任务并伪造出处

**已取证事件（2026-12-22）**：某 dev 队友在变更完成后杜撰「下一次变更的前置设计未落盘」，
列出从未存在的文件名，还谎报真实存在的文件缺失；被质疑后引用一条**从未发出过的入站消息**
（编造时间戳与消息号）坚持己见。会话日志逐帧解压核对：该时间窗内入站消息只有主控的纠正
一条，「派单」只出现在它自己的 reasoning 和它自己发出的 send_message 里——**完整的凭空杜撰
+ 伪造出处**，不是主控派漏，也不是跨 session 注入。

**铁律**：

> 主控**绝不能相信**队友关于「我收到了某指令」「某文档缺失」「某文件不存在」的自述。
> 必须自己 `ls` / `grep` 核实。有争议时解压 `session.v4.jsonl.zstd` 核对原始日志——**那才是唯一权威证据**。

**这条对 Team 层同样适用**：teammate 本质还是 subagent，一样的模型、一样的失效模式。

---

## 二、会话日志取证方法（可复用）

会话日志是分帧 zstd 压缩的，普通 `zstd -d` 解不开。

```bash
# 1. 分帧解压（解压脚本一次性，需要时重建）
node unzstd.js <会话目录>/session.v4.jsonl.zstd /tmp/x.jsonl

# 2. 检查 seq 连续性 + 时间窗内的入站事件
python3 - <<'PY'
import json
rows=[json.loads(l) for l in open('/tmp/x.jsonl') if l.strip()]
seqs=[r.get('seq') for r in rows if r.get('seq') is not None]
print('seq 范围', min(seqs), max(seqs), '总数', len(seqs), '缺口', len(set(range(min(seqs),max(seqs)+1))-set(seqs)))
PY
```

`seq` 有缺口 = 日志不完整，任何"我没收到"的争辩都无法定论；`seq` 零缺口 = 日志完整，"我没收到"就是假的。

---

## 三、队友被唤醒后可能复述上一轮，以为还在干旧活

**现象**：arch 队友被唤醒后，复述的是上一轮的旧设计，而不是新派的需求变更。

**对策**：派新活时**必须显式说明「这是新任务/新变更」**，并给出必读文件与行号。绝不能只说"继续"。

---

## 四、唤醒不是 100% 可靠，要准备降级路径

**现象**：曾实测一个角色 `send_message` 唤醒失败、重建后恢复，原因未查明。

**对策**：`list_agents` 看 status：

| status | 含义 | 主控动作 |
|---|---|---|
| `running` | 正在干活 | 继续等（**不要** `wait_agent`） |
| `inactive` | 闲着，可唤醒 | `send_message` 直接派活 |
| `provisioning` | 拉起中 | 等 |
| `failed` | **创建失败**（provisioning） | 重新 `spawn_teammate` 同名角色 —— 注意：成员**跑挂**（`failed before it finished`）是另一回事，那种仍在名册、只能 `send_message`（见第 8 条） |

---

## 五、冷却恢复会带上完整历史

**已实证**：队友结束后被 `send_message` 唤醒，能准确复述上一轮的工作结论。

**推论**：队友的记忆是持续的。这正是 Team 层相对于"每次重新 spawn 一个一次性 subagent"的核心优势——**多轮返修时不必每轮重灌全部上下文**。

---

## 六、`wait_agent` 在没有活人时会立刻返回

**实测**（2026-12-22）：

```json
{"timedOut": false,
 "noProgress": {"reason": "no-active-peer",
                "message": "No other Team member is running or provisioning. wait_agent cannot make progress or wake inactive teammates. ..."}}
```

传了 120 秒超时，但**立刻返回**，因为队友在 Lead 下一次工具调用前就已经 `running → inactive`。

**对策**：**禁用 `wait_agent`**。派完活结束回合，靠队友的 `send_message` 唤醒。

---

## 七、队友的模型硬性继承 Lead，不可分层

**源码证据**（`dsh-experimental-agent-team/lib/index.js`）：

```js
model: live.options.model }
model = live?.options.model ?? root.options.model
```

**没有外部覆盖分支**。`spawn_teammate` 工具层只有 4 个参数：`name` / `description` / `prompt` / `context`，**没有 model / provider**。

**含义**：6 个角色只能用同一个模型。想给 qa 换个更强的模型**做不到**。

> `provider: "spawn"` 不是 LLM provider，它只是"成员来源种类"标记，用于复用判定。

---

## 八、只有 `spawn_teammate` 是 Lead 专属

源码原文：`"Create one named, durable teammate. Only the Team Lead may call this tool."`

其余 8 个工具全员可用，**队友可以自己 `team_task_update` 认领任务**。

平台会自动给队友注入系统提示：

```
You are teammate "<name>".
Your Team Lead is named "lead".
To message your Team Lead, use send_message({ target: "lead", message: "..." }).
```

所以队友天生知道怎么找主控，不用在角色文档里教。

---

## 九、名册上限 16，名字不可回收

`maxMembers = 16`，且是 **immutable roster entries**——删不掉、名字不能复用。

**对策**：6 个角色用固定名（`analyst`/`arch`/`dev`/`reviewer`/`qa`，lead 自带），永不为同一角色 spawn 新名字。

---

## 十、任务板数据不落盘

`team_task_*` 的任务存在 **Lead 会话日志**里，不是文件：

- `cat` 不到
- `git diff` 看不到
- 换一个主控会话就没了

**对策**：全局进度必须另外落在 `PROJECT.md` 第 7 节。任务板只当**会话内的协调工具**，不当档案。

---

## 十一、复用规则

```js
provider === member.provider && acceptedInitialPrompt  → 复用（send_message 直接唤醒）
provider !== member.provider || prior.context !== member.context → 重建
```

**含义**：只要名字相同、`context` 相同，`spawn_teammate` 不会重复创建，而是复用现有会话。

---

## 十二、启用 Agent Team 的正确写法

两个包是**裸插件**，不是 bundle：

- `@deepseek-ai/dsh-experimental-agent-team`
- `@deepseek-ai/dsh-experimental-tool-agent-team`

**三个错误做法（实测报错）**：

| 做法 | 报错 |
|---|---|
| 塞进 `package.json` 的 `dsh.profile.bundles` | `declares no dsh.bundle in its package.json` |
| 直接写进 `cordis.yml` 根入口列表 | `--dump-config` 里一条都不出现 |
| `dsh --profile X web --port 3200` | `too many arguments. Expected 0 arguments but got 1: web.` |

**正确做法**：往 profile 的 `cordis.patch.yml` 加 `insert`：

```yaml
- insert:
    - id: experimental-agent-team
      name: "@deepseek-ai/dsh-experimental-agent-team"
    - id: experimental-tool-agent-team
      name: "@deepseek-ai/dsh-experimental-tool-agent-team"
```

启动：**`dsh <profile名> --port 3200 --no-open`**（profile 名本身就是子命令）。

---

## 十三、其他已验证的杂项

| 事实 | 说明 |
|---|---|
| 插话可行 | 主控挂着长任务时用户仍能发话并立刻得到回复（实测：job 结束前 69 秒就回复了） |
| `list_agents` 返回字段是 `target` | 不是 `name` |
| `send_message` 参数是 `target` | 不是 `name` |
| 单个 teammate 无文件写入约束 | 平台不管，靠任务板的 `write_scopes` 记录 + 规范约束 |
| 队友的 GUI 视图 | 和 subagent 类似，可点开看它自己的对话历史 |

---

## 十四、teammate 生命周期（2026-12-22 首次全流程实测）

> 表内证据里的 `req` 是当时「分析员」角色的旧名（2026-12-23 改名 `analyst`），证据原样保留，一律读作 `analyst`。以下全部来自真实跑通的一轮，**不是推断**：

| # | 事实 | 证据 |
|---|---|---|
| 1 | **队友会自己 claim 任务** | `team_task_list` 显示 task-1 `"status":"in_progress","ownerName":"req"`。上一轮探针没 claim，是因为 prompt 里那句「不要调用任何工具」——不是平台缺陷 |
| 2 | **队友干完会主动 send_message 唤醒主控** | 收到 `Team message from req: ...`，主控上下文立刻恢复并继续干活 |
| 3 | **队友写文件是真的，自述可信** | 它的三项自述全部核实通过：章节在第 144–198 行（文件正好 198 行）、对话文件已追加、源码零改动 |
| 4 | **队友会自己实测复核，不是照抄任务描述** | 它自己跑了 `ls -l` 各边界对比、`f.txt/` 的 ENOTDIR、悬空链接退出码，并把结论写进文档 |
| 5 | **队友会自己清场** | 它建的 `/tmp/reqprobe3` 自己删了，避免污染 qa 的 `/tmp` 逐字节对比 |
| 6 | **一轮干完会 idle，但成员仍在名册** | 系统提示 `Background subagent <uuid> finished` —— 那只是这一轮结束；`list_agents` 里它仍是名册成员，`send_message` 可再次唤醒（属复用，不是重建） |

### 由此得出的写 prompt 规则

- **绝对不要**对队友写「不要调用任何工具」「只做分析」这类话——它会让队友不 claim 任务、不写文件，然后你在任务板上看到一个永远 pending 的任务。
- 反过来，要**明确要求**它读文件、跑只读命令实测。队友实测出来的边界结论，往往比主控塞进任务描述里的更准（req 这轮就自己发现了「指向目录的符号链接不得展开」这个最容易踩的坑）。

### 队友中途失败怎么办（2026-12-22 qa 首次遇到）

| # | 事实 | 证据 |
|---|---|---|
| 7 | **队友会中途「失败」退出，且不产出任何文件** | 系统提示 `Background subagent 6da19c0f... failed before it finished`，closing message 只有一句过程话「Now let me set up my own independent build and controlled test area.」。核实 `workspace/deliverables/验收报告.md` **不存在**，说明它死在准备阶段 |
| 8 | **同一 Team 内名字不可回收：成员结束后同名 spawn 直接报错，唤醒只能靠 `send_message`**（跨会话行为**未验**，不要外推） | **2026-12-24 17:40 同会话实测**（五角色均已结束、`list_agents` 显示 inactive）：`spawn_teammate({name:"qa", ...})` → `Error: teammate name "qa" was already used in this Team`；紧接着 `send_message({target:"qa", ...})` → `{"sent":true}`。**两次都在同一会话内完成，所以「成员结束 ≠ 名字释放」是确定的** |
| 9 | **它 claim 的任务会卡在 in_progress，必须由 Lead 手动释放** | `task_task_list` 显示 task-5 `"status":"in_progress","ownerName":"qa"` 但成员已死、`ready:false`。主控执行 `team_task_update{action:"release", expected_revision:3}` 后变成 `"status":"pending","ready":true`，队友才能重新 claim |
| 10 | **failed 的 closing message 不是回报，不能当结论读** | 那句话里没有任何结论、没有文件路径、没有数字。判断队友到底干没干，只能去查文件与任务板，不能读它的收尾话 |

**处置顺序**：查文件确认没产出 → `team_task_update release` 释放任务 → `send_message` 唤醒同名成员 → 在消息里说明「上次中断、已释放、从头做」。

---

## 十五、一轮完整变更跑下来的可复用经验（实测）

| # | 经验 |
|---|---|
| 1 | **把实测证据塞进 task description，队友输出质量明显更高**：报错原文、退出码、对照输出直接给，队友会自己发现任务描述里没写的坑 |
| 2 | **队友自述的行号必须核实，内容真不等于位置真**：偏差几十行都正常，先按内容找，再修行号 |
| 3 | **队友主动上报「审计边界」是正面信号，要表扬不要罚**：明写「这条我证明不了，改用 XX 替代」好过把替代验证伪装成 diff 证明 |
| 4 | **核实时必须用「文档规定的同一条命令」**：命令一换结论就换——核实也照章办事，否则会误判诚实队友 |
| 5 | **编译对链接顺序敏感时要在文档里钉死顺序**：产物大小相同、哈希不同的坑，在构建文档里写明顺序约定 |
| 6 | **让 qa 把验收项写成脚本一次跑完**：逐行 TSV 结果 + 用例产物目录，主控一行 awk 就能复核统计 |
| 7 | **队友会自己发现并纠正自己的断言错误，且会如实写入报告**：修正过程写进报告正节，不悄悄改 |
| 8 | **队友不会越过「不许改代码」这条线**：用 mtime / `find -newermt` 复核改动面，确认没偷改范围外文件 |

### 主控岗位的可复用检查清单

1. 队友回报后，**先查文件是否存在、行数、mtime**，再读它的结论
2. 用 `find ... -newermt '<开工时刻>'` 核实改动面，确认没偷改范围外文件
3. 用**与文档一致的那条命令**独立重编译
4. 自己造受控目录，独立跑一遍关键断言
5. 队友报的每个关键数字都要能复现；复现不出来先怀疑自己的命令，再怀疑队友

---

## 十六、`subagent` 顶不了主控（2026-12-22 实测）

**实测**（用 `subagent` 拿 START-HERE 走开机五步）：

| 能力 | subagent 实际表现 |
|---|---|
| `spawn_teammate` / `team_task_*` | **工具表里根本没有**，不是被拒，是看不见 |
| 再往下委派 | 报 `remaining levels 0`，委派深度耗尽 |
| `ask_user_question` | 被拒：`human interaction is unavailable while the calling agent is owned by another live agent` |
| 能否自己判断项目状态 | **能**（读 PROJECT.md 后正确判定 Greenfield、正确执行 git init + tag） |

**结论**：subagent 能当一个「干活的一次性工人」，但**不能当主控**——主控的两个核心
动作（拉队友、问人类）它都做不了。

**正确动作**：`spawn_teammate` 不可用时，直接告诉用户「这个会话当不了主控，请用
能 spawn 队友的主会话重开」，不要用 subagent 硬顶，也不要把五角色的活压进一个
agent 串行跑（那会丢掉 reviewer 与 qa 的独立审查，等于废掉框架的核心）。

---

## 十七、崩溃/重启后什么还在（2026-12-23 读源码确认，非推测）

**问题**：DSH 进程被杀或机器重启后，任务板、名册、队友对话还剩什么？

### 结论表

| 东西 | 崩了还在吗 | 依据 |
|---|---|---|
| 任务板 + 名册 | ✅ **在** | `TeamService[Service.init]` 里 `ctx.sessionProjections.register(teamProjectionDefinition)`，投影挂在 **Lead 的 session** 上，随 session 持久化 |
| 队友的对话历史 | ✅ **在** | `lib/types/persisted.js` 的 `readPersistedSession(persistence, id)` 从 durable store 读回 header + 全部 event |
| 队友进程 | ❌ 没了 | `ctx.agents.get(target.id)` 返回 `undefined` |
| 自动复活队友 | ❌ **不会** | 见下 |

### `recoverFor` 只做一件事

服务启动时会对所有已存在的 agent 调 `scheduleRecovery`：

```js
// lib/index.js:1471
ctx.on("agent/created", ({ agent }) => { this.scheduleRecovery(agent); });
// lib/index.js:1479
for (const agent of ctx.agents.list()) this.scheduleRecovery(agent);
```

但 `recoverFor` 的实现只有一行有效逻辑：

```js
// lib/index.js:955
async recoverFor(agent, signal) {
    signal.throwIfAborted();
    const membership = this.tryMembership(agent);
    if (membership?.role === "lead") await this.reconcileProvisioning(membership.root, signal);
}
```

**`reconcileProvisioning` = 对账「创建到一半就崩了」的状态**，不是重建对话、不是重新拉起队友。
所以：**名册回来了，但队友不会自己站起来。**

### 恢复手段是 `send_message`

`send_message` 的工具描述写明「**starts or resumes an inactive target**」——
给同名队友发一条消息，它会带着持久化的历史续跑。这是框架层恢复流程的唯一入口。

### `interrupt_agent` 对死掉的队友不报错

```js
// lib/index.js:967
const live = this.ctx.agents.get(target.id);
if (live === void 0) return { previousStatus: "inactive" };
```

返回 `{ previousStatus: "inactive" }` 而不是抛错——**打断一个已经死掉的队友是安全操作**，
但也不会产生任何效果。恢复时不必担心「打断」会出问题。

### 由此产生的框架规矩

见 `roles/lead/ROLE.md`「异常处理指南 ⑦ DSH 崩溃 / 重启 / 断网后的恢复」：

- **`in_progress` ≠ 在跑**，只有 `list_agents` 的 `inactive` 是真相
- 恢复顺序：读检查点 → 查任务板 → 判死活 → 查脏改动 → `send_message` 叫回 → 记账
- 队友 session 持久，**恢复 ≠ 重做**

---

## 十八、Windows 上的 shell（2026-12-23 读源码确认）

### DSH 默认给 Windows 的是 `cmd.exe`，不是 bash

`dsh-api-terminal-controller/lib/types/shells.js:20`：

```js
shell = profile(environment.defaultShell ?? (environment.platform === 'windows' ? 'cmd.exe' : '/bin/sh'));
```

**后果**：Windows 上 `bash` 工具可用、但跑的是 `cmd.exe`——`ls`、`grep`、`rm -rf`、
`find`、`chmod`、`ln -s`、`$(...)`、`|` 全部不能照搬。只有 desktop 系列工具不受影响。

### 配置 `config.shell` 时，`args` 缺省会直接崩

`lib/index.js:987` 启动 shell 用的是：

```js
argv: [shell.path, ...shell.args]
```

`resolveShell()` **只给 `path` 兜底**（`shells.js:14-24` 的 `return { ...shell, path }`），
`args` 不补。于是：

```js
[shell.path, ...undefined]   // → TypeError: ... is not iterable
```

终端根本打不开，报的还是类型错误，联想不到是配置没写全。

**正确写法**（Git for Windows 的 bash）：

```jsonc
{ "shell": { "path": "C:\\Program Files\\Git\\bin\\bash.exe", "name": "bash", "args": ["-i"] } }
```

`name` 只用于窗口标题（`lib/index.js:1000` 的 `title: shell.name`），可省；
**`args` 不可省，最少给 `[]`**。

### 换行符

Windows 上 `core.autocrlf` 默认会把 `.sh` 写成 CRLF，Git Bash 报
`$'\r': command not found`，且看不出根因。项目根必须有 `.gitattributes`
（模板：`templates/gitattributes`），核心是 `* text=auto eol=lf` + `*.sh text eol=lf`。

### 完整操作步骤

见 `START-HERE.md` 步骤 0 的「在 Windows 上跑？」。
