# PROJECT

> 项目唯一档案：主控维护，开机时按 `agentteam-next/START-HERE.md` §二.1–§二.2 填写，
> 之后每轮变更更新 §3 / §6 / §7。占位符形如双花括号 TODO，填档时全部替换为真实答案；
> 用户没说的留占位，**不许填默认值**。

## 1. 项目信息

| 键 | 值 |
|---|---|
| 项目名 | {{TODO:project-name}} |
| 一句话定位 | {{TODO:one-liner}} |
| 技术栈 | {{TODO:tech-stack}} |
| 构建/测试命令 | {{TODO:build-command}} |

## 2. 工具链严格档

| 键 | 值 |
|---|---|
| 零告警标准 | {{TODO:strict-lint}}（例：C/C++ `-Werror`；JS/TS `eslint --max-warnings 0`；Python `ruff check`；Go `go vet`——按访谈轮 4 的答案写死，dev 每次交付的依据） |
| 测试口径 | {{TODO:test-commands}} |

## 3. 当前状态

| 键 | 值 |
|---|---|
| 状态 | {{TODO:status}}（取值：未开工 / 开发中 / 维护中） |
| 正在做 | {{TODO:change-number}}（当前变更编号；无则在变更收口时写「无——全部已交付」） |

> 主控每轮派单前看这一节；qa 验收时核对「正在做」与任务卡是否一致。

## 4. 角色分工

| 角色 | 职责一句话 | 详规 |
|---|---|---|
| lead（主控） | 派单、验收、阶段收口、用户对话 | roles/lead/ROLE.md |
| analyst（分析） | 需求变更说明 / 问题分析报告 | roles/analyst/ROLE.md |
| arch（架构） | 架构设计 / 详细设计 | roles/arch/ROLE.md |
| dev（实现） | 按详细设计写码，构建零告警 | roles/dev/ROLE.md |
| reviewer（审查） | 独立对照详设审实现 | roles/reviewer/ROLE.md |
| qa（验收） | 按验收标准跑真实验收 | roles/qa/ROLE.md |

## 5. 环境注意

| 键 | 值 |
|---|---|
| 环境约定 | {{TODO:env-notes}}（跑在哪、依赖什么服务、有无特殊端口/路径约定） |

> 框架自身的平台注意事项在 `platform-facts.md`，不在这里重复。

## 6. 回退记录

- 回退计数：0 / 5（同一问题回退上限 5 次，到顶停下问用户；每次回退加一行：日期、原因、教训）

## 7. 变更记录

> 格式固定（三级标题、全角冒号、括号内日期）；状态取值：进行中 / 已交付 / 已否决 / 搁置。
> 验收证据写产物路径与结论一行。新条目追加在文件末尾。

```text
### 变更 #N：<标题>（YYYY-MM-DD）
状态：<进行中|已交付|已否决|搁置>
变更内容：<一句话>
验收证据：<产物路径 + 一行结论>
```
