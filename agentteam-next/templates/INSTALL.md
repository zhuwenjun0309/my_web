# INSTALL —— 拷贝即用

本目录已是可用的框架本体（`agentteam-next/`）。装机**不需要任何手工 `cp` 框架件**。

## 第 1 步 · 放进项目根
把整个 `agentteam-next/` 目录放到项目根下（等价于 `cp -r agentteam-next <项目根>/`）：

```bash
cp -r agentteam-next <项目根>/
```

## 第 2 步 · 建仓（唯一前置）
```bash
cd <项目根> && git init
```

> **本项目含业务代码**（`.c`/`.py`/`.js`/`.sh` 等）时，把 `agentteam-next/.gitattributes`
> **再拷一份到项目根**：`cp agentteam-next/.gitattributes .gitattributes`。
> 不拷也能跑，但项目根的业务代码换行符不受保护（Windows 上 `.sh` 会报 `$'\r': command not found`）；
> 框架自身由内部件保护，业务代码不在其作用域内。

## 第 3 步 · 自检（可选但建议）
```bash
node agentteam-next/tools/selfcheck.mjs .
```
关注 **0 FAIL**；未开机时 `S1`/`S2` 降级为 INFO、`S12` 为 SKIP，属正常（期望数以 `--json` 输出为准，本文不写死）。

## 第 4 步 · 开机
对 AI 说这一句：
```text
读 <项目根>/agentteam-next/START-HERE.md，然后开始工作。
```
