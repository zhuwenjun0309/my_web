# PROJECT

> 项目唯一档案：主控维护，开机时按 `agentteam-next/START-HERE.md` §二.1–§二.2 填写，
> 之后每轮变更更新 §3 / §6 / §7。占位符形如双花括号 TODO，填档时全部替换为真实答案；
> 用户没说的留占位，**不许填默认值**。

## 1. 项目信息

| 键 | 值 |
|---|---|
| 项目名 | my_web · 个人网站 |
| 一句话定位 | 用户本人的个人网站，首期只交**能跑起来的骨架**：首页＋文章列表＋单篇文章页＋404，写文章＝在 `src/content/posts/` 放一个 `.md`。内容主题用户明确「还没想好」，留空位（D-001） |
| 技术栈 | Astro（默认零 JS，输出纯静态 HTML/CSS）＋ Markdown 内容集合；Node 24.15.0 / npm；无后端、无数据库、无外部服务 |
| 构建/测试命令 | `npm run build`（构建，产物 `dist/`）／`npm run dev`（本地 `http://localhost:4321/my_web/`）／`npm run preview`（预览构建产物）／`npm run smoke`（冒烟，见 §2） |

## 2. 工具链严格档

| 键 | 值 |
|---|---|
| 零告警标准 | `npm run build` 退出码 0 且**零 error**；`astro check` 零 error（类型与语法）；页面不得有运行时控制台报错；Astro `base` 必须与部署路径一致——线上 `https://zhuwenjun0309.github.io/my_web/` 是**项目页**，`base` 少写 `/my_web` 会让线上 CSS/JS 全 404（本项目最高频翻车点） |
| 测试口径 | `npm run smoke` 一条命令完成：构建 → 起本地预览 → 断言 ①首页 200 ②文章列表页 200 ③至少一篇示例文章 200 ④不存在的路径返回 404 页面（非裸 500/连接失败）⑤首页 HTML 含 `<meta name="viewport"` ⑥抓 `dist/` 内全部站内链接逐个请求、无 4xx/5xx。另加移动端检查：320 px 与 430 px 视口下无横向溢出（`document.documentElement.scrollWidth <= clientWidth`）。**本地全绿且 GitHub Actions 首跑绿，才算测过** |

## 3. 当前状态

| 键 | 值 |
|---|---|
| 状态 | 开发中 |
| 正在做 | 变更 #1（个人网站骨架） |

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
| 环境约定 | 开发机＝WSL2 Ubuntu 24.04（用户自述「开发在这台 Linux（wsl）」，终端/命令行熟练）；项目根 `/work/my_web`；Node 24.15.0 已装于 `~/.nvm/versions/node/v24.15.0`。本地端口 **4321**（dev 与 preview 共用）；所有 URL 带 `/my_web/` 前缀，本地也走这个前缀以便与线上同构。`node_modules/`、`dist/`、`.astro/` **不入库**（体积与可重建）。仓库 `https://github.com/zhuwenjun0309/my_web.git`，发布靠 `.github/workflows/deploy.yml`（Actions 构建后发 GitHub Pages）。不依赖任何付费服务、外部 API、数据库 |

> 框架自身的平台注意事项在 `platform-facts.md`，不在这里重复。

> **出厂缺失件（D-009）**：`standards/` 全目录、`docs/PROJECT.md`、`docs/REPO_CONVENTIONS.md`、`TEST_STANDARDS.md`、`ARCHITECTURE.md`、`SECURITY.md`、`OPS.md` 在本仓库**不存在**（qa 全盘核实，selfcheck 不查这几件）。作业真源＝`PROJECT.md §2`＋`DOC_CONVENTIONS.md`＋`templates/测试报告.md`，**不补写、不虚构**。
## 6. 回退记录

- 回退计数：0 / 5（同一问题回退上限 5 次，到顶停下问用户；每次回退加一行：日期、原因、教训）

## 7. 变更记录

> 格式固定（三级标题、全角冒号、括号内日期）；状态取值：进行中 / 已交付 / 已否决 / 搁置。
> 验收证据写产物路径与结论一行。新条目追加在文件末尾。

### 变更 #1：个人网站骨架（2026-12-31）
状态：已上线（https://zhuwenjun0309.github.io/my_web/，Pages 已启用、Actions 自动发布，`master`=fa827db，run 52934723665 双 job 全 success）
变更内容：交付可运行的个人网站静态骨架——首页、文章列表页、单篇文章页、404 页、Markdown 内容集合、响应式布局、`npm run smoke` 冒烟脚本、GitHub Actions 自动发布到 GitHub Pages；按用户拍板追加**暗色模式＋标签分类＋RSS 订阅**（D-007/D-008，FR-013～FR-015 全部升 M）；站名/说明/示例文章已拍板（D-005/D-006）；首期不含评论、搜索、后台、统计。
验收证据：`agentteam-next/workspace/deliverables/测试报告.md`（**17 条 AC 全部通过 / 0 失败 / 0 阻塞**；正文为 qa 独立验收 15/0/2 阻塞，附录取主控线上复核解除 AC-12/AC-13）＋ `workspace/review/代码审查.md`（critical 0 / major 2 / minor 7，major 两条属预算数字，已按 D-012 改契约）＋ `workspace/deliverables/deploy/上线检查单.md`（221 行）。复跑口径：`npm run build` rc=0、`npm run check` 0 errors、`npm run smoke` PASS=16；CI 同口径在 GitHub 托管机器上再跑一遍亦全 green。
