# START-HERE · 安装与升级（按需参考件）

> 本文件不是必读件，由 `START-HERE.md` §一、§六 的原位索引行指向。
> 触发条件：首次安装 / 换机器 / 框架升级时读；日常派单不要读。
> 移出字节：`START-HERE.md` 原 §一 L31–65（3329 B）、§六 L253–275（2240 B），2026-12-31 实测；变更 #7 起含安装双路径（路径 A 出厂产物／路径 B 手工命令），现文件 6789 B。

## 一、安装

两条路径，按手上有没有出厂产物选：

**路径 A（推荐，新项目首装）**——手上是 `tools/dist.sh` 的出厂产物：产物即装好并清理干净的框架（单仓、无 `.git`、根件齐，自带 `INSTALL.md`），把 `agentteam-next/` 整目录放进项目根即可，零手工 cp：

```bash
mv agentteam-next /path/to/项目根/
```

> `.gitattributes`、`PROJECT.md`、`INSTALL.md` 已在产物里，不用再拷；之后照产物根 `INSTALL.md` 走（git init → selfcheck → 开机五步）。

**路径 B（手工命令，例外路径）**——无出厂产物（旧框架件、只要源码、或 clone 冷启动）时手工两条命令（已有项目升级不在这里，走 §六 的 `tools/sync-agentteam.sh`）：

框架本体复制进项目（M4：手工命令，无安装脚本）：

**冷启动分支（框架不在本地）**：开机自查发现 `<项目根>/agentteam-next/START-HERE.md` 不存在 → 框架不在本地，AI 主动向用户要仓库地址（示例：`https://github.com/zhuwenjun0309/agentteam-next.git`），执行 `git clone <url> <目标目录>`、`cd <目标目录>` 作为项目根——clone 即得框架本体（**框架源仓**）：自举时仓即工作场（改框架本身，判据见判定表位置判据）；开发其他项目时再从 clone 仓装机（一条 rsync，见下）。

```bash
rsync -a --exclude=.git --exclude=.gitattributes <框架树根>/ <项目根>/agentteam-next/
cp <项目根>/agentteam-next/templates/gitattributes <项目根>/.gitattributes
```

> `<框架树根>` 双形态映射：混居开发场＝`<框架路径>/agentteam-next`；纯框架 clone＝`<clone 目录>` 本身。cp 第二条不变。

> 纯框架 clone 源装机同样两条命令：rsync 源＝clone 根（`--exclude=.gitattributes` 防仓根件错位进框架内），cp 第二条源＝装好的 `agentteam-next/templates/gitattributes`（免找框架路径）；混居开发场源维持两条不变——第二条是 Windows 防 CRLF 防线（`platform-facts.md` §十八），不可省。

- 两条命令都在**项目根目录**执行；`<框架路径>` 是 agentteam-next 开发仓库所在目录。
- `--exclude=.git` 从源头就不复制框架开发仓的历史——不要换 `cp -r`；机器没有 `rsync` 时先装，装不了再向用户说明降级方案。
- 第二条把 `templates/gitattributes` 复制为项目根 `.gitattributes`（Windows 防 CRLF 必用，见 `platform-facts.md` §十八）。
- 复制完自查：`ls <项目根>/agentteam-next/START-HERE.md` 存在，且 `ls -d <项目根>/agentteam-next/.git` 不存在（开发仓历史被带进来 = 安装失败，重来）。
- clone 冷启动形态：项目根 `.git` 是框架开发仓历史本体，属正常（仓根形态）；判「安装失败」的对象仅限 `agentteam-next/` 目录**内**的 `.git`。纯框架源仓形态：仓根 START-HERE 在位＋仓根 .git 属正常（clone 即得）。

> **路径基准双形态声明**：本文路径以装机态书写（`agentteam-next/` 前缀）；纯框架源仓形态下同层级＝仓根——同一份文档两种形态通用，指针按『文件位置』理解，不逐处改写。

**依赖分级**（换机器前先看这张表，细项由 `tools/env-check.sh` 逐项探测）：

| 级别 | 项 | 缺了会怎样 |
|---|---|---|
| ★必需 | agent-teams 插件（2 个包）+ `spawn_teammate` / `send_message` / `team_task_*` / `list_agents` | 六个角色一个也拉不起来，**拒绝工作** |
| ★必需 | `bash`、`git`、`node ≥18`、`/tmp` 可写 | 操作地基；基线 / diff / 回退；自检与交付门；临时文件约定 |
| 存在但**禁用** | `wait_agent` | 不禁用流程也能跑，用了反而白烧 token（`platform-facts.md` §六） |
| ☆建议 | `rsync`、`tar`、队友模型与主控一致 | 分别降级为 cp 逐项复制、无手工备份、代码质量可能打折 |
| 项目级 | 语言工具链（编译器 / 测试框架） | 框架不管语言；由 `PROJECT.md` §2 写死，dev 开工前确认 |

---


## 六、框架升级

适用：已装机项目把 `agentteam-next/` 刷新到新版框架。保护面＝`PROJECT.md`、`workspace/`、`.git` 永不覆盖（语义真源 `tools/sync-agentteam.sh`）；主回退＝git 检查点；覆盖坑与发版检查见 `PITFALLS.md`、`RELEASE_CHECKLIST.md` §七。

| 步 | 做什么 | 要点 |
|---|---|---|
| 0 | `cat agentteam-next/VERSION` | 无 VERSION＝旧版装机（正常，不是损坏），直接升级；有则记下当前版次 |
| 1 | 升级前 git 检查点 | `git status` 确认干净，然后 `git add -A && git commit -m "checkpoint: 框架升级前"`——主回退点（若 status 已干净无可提交，当前 HEAD 即主回退点，属正常分支） |
| 2 | 预览 | 命令①加 `--dry-run`：只列不写，确认列出的都是框架文件 |
| 3 | 正式同步 | 命令①去掉 `--dry-run`（建议加 `--backup`） |
| 4 | 核对 `.gitattributes` | `diff agentteam-next/templates/gitattributes .gitattributes`，有差异就 `cp agentteam-next/templates/gitattributes .gitattributes`（项目根副本不在 rsync 路径内，模板更新不会自动到达） |
| 5 | 升级后收口 | `git add -A && git commit -m "upgrade: 框架升级至 <版本>"`；`PROJECT.md` §7 登记「变更 #N：框架升级至 <版本>」 |
| 6 | 自检 | `node <项目根>/agentteam-next/tools/selfcheck.mjs <项目根>`——与升级前输出比对，基准漂了＝停 |
| 7 | 远端同步提示 | 人工执行 `git subtree push --prefix=agentteam-next origin master`（未同步则远端滞后） |

```bash
# ① 从「新版框架源」的 tools/ 跑（跑装机目录里的旧副本刷不出新版）：
bash <新版框架源>/agentteam-next/tools/sync-agentteam.sh <项目根> --dry-run   # 步骤 2 预览
bash <新版框架源>/agentteam-next/tools/sync-agentteam.sh <项目根> --backup    # 步骤 3 正式
```

**一键模式（日常升级）**：`bash <新版框架源>/agentteam-next/tools/sync-agentteam.sh <项目根> --easy`
—— ≡上表八步机械串联：内置强制 backup、逐步输出与手工一致、失败 `[easy:step-N]` 即停并指路对应步；手工八步仍是第一公民（教学与故障排查）。完整说明＝`sync-agentteam.sh --help`。
