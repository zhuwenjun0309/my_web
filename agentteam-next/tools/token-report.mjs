#!/usr/bin/env node
// token-report.mjs —— 从 ~/.dsh/sessions 会话日志聚合 token 用量：按会话聚合表 + 按角色 label 前缀小计
// 用法: token-report.mjs [--since YYYY-MM-DD] [--json]
// 数据形状（实测 v4 日志）：assistant/message 行带 data.usage{inputTokens,cacheReadTokens,cacheWriteTokens,outputTokens}；
// label 由 subagent/catalog 行的 data.label 承载（自由文本，无则视为 lead 主会话）；行级 time 为毫秒时间戳。
// 退出码: 0=成功  1=数据源读不到  2=参数错误
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";

const VERSION = "2.0.0";

/** 参数错误：携带用法说明，main 捕获后 exit 2 */
class UsageError extends Error {}

// 角色关键词映射（顺序敏感：实现判 dev 必须排在测试判 qa 之前，防「实现+测试」复合标签误归 qa）
const ROLE_RULES = [
  [/(主控|总控|lead)/, "lead"], [/(访谈|需求|分析|analyst)/, "analyst"],
  [/(架构|详设|详细设计|arch)/, "arch"], [/(实现|编码|源码|dev)/, "dev"],
  [/(审查|评审|review)/, "reviewer"], [/(测试|验收|qa)/, "qa"],
];

/** 把自由文本 label 归一到角色名：依序匹配 ROLE_RULES，全不中归 other，无 label 归 lead */
function mapRole(label) {
  if (!label) return "lead";
  for (const [re, role] of ROLE_RULES) if (re.test(label)) return role;
  return "other";
}

/** 解析命令行参数；--since 须为真实存在的 YYYY-MM-DD（防 2026-13-99 这类形状合法但 Date 解析为 NaN 的输入），未知参数一律 UsageError */
function parseArgs(argv) {
  const out = { since: "", json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") { out.json = true; continue; }
    if (argv[i] === "--since") {
      const v = argv[++i];
      const ms = v ? new Date(`${v}T00:00:00`).getTime() : NaN;
      if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(ms)) {
        throw new UsageError("--since 需要真实存在的 YYYY-MM-DD 日期");
      }
      out.since = v;
      continue;
    }
    throw new UsageError(`未知参数: ${argv[i]}`);
  }
  return out;
}

/** 解压 zstd 缓冲（多帧按 magic 28B52FFD 切帧逐帧解压后拼接）；node 过旧无 zstd API 时抛错 */
function zstdDecompressAll(buf) {
  if (typeof zlib.zstdDecompressSync !== "function") {
    throw new Error("当前 node 缺少 zlib.zstdDecompressSync（需 node ≥ 23.10）");
  }
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const chunks = [];
  let pos = 0;
  while (pos < buf.length) {
    const next = buf.indexOf(MAGIC, pos + 1);
    chunks.push(zlib.zstdDecompressSync(next < 0 ? buf.subarray(pos) : buf.subarray(pos, next)));
    if (next < 0) break;
    pos = next;
  }
  return chunks.map((c) => c.toString("utf8")).join("");
}

/** 枚举所有会话日志文件：~/.dsh/sessions/<cwd目录>/session-<uuid>/ 下的 session*.jsonl[.zstd] */
function listSessionFiles(root) {
  const out = [];
  for (const cwdDir of fs.readdirSync(root)) {
    const cwdPath = path.join(root, cwdDir);
    if (!fs.statSync(cwdPath).isDirectory()) continue;
    for (const sess of fs.readdirSync(cwdPath).filter((d) => d.startsWith("session-"))) {
      const sessPath = path.join(cwdPath, sess);
      if (!fs.statSync(sessPath).isDirectory()) continue;
      const files = fs.readdirSync(sessPath)
        .filter((f) => /^session.*\.jsonl(\.zstd)?$/.test(f))
        .map((f) => path.join(sessPath, f));
      if (files.length > 0) out.push({ cwdDir, session: sess, files });
    }
  }
  return out;
}

/** 聚合一个会话：累加 assistant/message 的 usage 四键，收集 subagent/catalog 的 label，记录最新条目时间（毫秒） */
function extractSessionRecord(item) {
  const rec = { session: item.session, cwd: item.cwdDir, labels: [],
    inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, lastTime: 0 };
  for (const file of item.files) {
    rec.lastTime = Math.max(rec.lastTime, fs.statSync(file).mtimeMs); // 无时间戳条目时的兜底口径
    const buf = fs.readFileSync(file);
    const text = file.endsWith(".zstd") ? zstdDecompressAll(buf) : buf.toString("utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; } // 坏行跳过，不做半解析
      if (o.type === "assistant/message" && o.data && o.data.usage) {
        const u = o.data.usage;
        for (const k of ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"]) {
          rec[k] += Number(u[k]) || 0;
        }
      }
      if (o.type === "subagent/catalog" && o.data && o.data.label && !rec.labels.includes(o.data.label)) {
        rec.labels.push(o.data.label);
      }
      rec.lastTime = Math.max(rec.lastTime, Number(o.time) || 0);
    }
  }
  return rec;
}

/** 汇总：会话列表 + 按角色小计（主标签 = 第一个 catalog label，每会话归入唯一角色避免重复计数；--since 按条目时间或文件 mtime 过滤） */
function aggregate(records, sinceMs) {
  const sessions = [];
  const roleSubtotals = {};
  for (const rec of records) {
    if (sinceMs && rec.lastTime < sinceMs) continue;
    const label = rec.labels[0] || ""; // 没有子代理的会话 → lead 主会话
    const role = mapRole(label);
    sessions.push({ ...rec, label, role });
    const sub = roleSubtotals[role] || (roleSubtotals[role] =
      { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 });
    for (const k of ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"]) sub[k] += rec[k];
  }
  return { sessions, roleSubtotals };
}

/** 人读输出：会话聚合表 + 按角色小计，共用同一格式化函数保证两表可对账 */
function printHuman(result) {
  const fmt = (u) => `in=${u.inputTokens.toLocaleString()} cacheRead=${u.cacheReadTokens.toLocaleString()} ` +
    `cacheWrite=${u.cacheWriteTokens.toLocaleString()} out=${u.outputTokens.toLocaleString()}`;
  console.log(`会话聚合（${result.sessions.length} 个会话）:`);
  for (const s of result.sessions) console.log(`  ${s.session}  label=${s.label || "（主会话）"}  role=${s.role}  ${fmt(s)}`);
  console.log("按角色小计:");
  for (const role of Object.keys(result.roleSubtotals).sort()) console.log(`  ${role}:  ${fmt(result.roleSubtotals[role])}`);
}

/** 入口：无数据源 exit 1（带说明），参数错 exit 2，正常 0 */
function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n用法: token-report.mjs [--since YYYY-MM-DD] [--json]\n`);
    process.exit(2);
  }
  const root = path.join(os.homedir(), ".dsh", "sessions");
  let items;
  try {
    if (!fs.existsSync(root)) throw new Error(`数据源不存在: ${root}（本机未生成会话日志，无法统计）`);
    items = listSessionFiles(root);
    if (items.length === 0) throw new Error(`数据源为空: ${root} 下没有 session-* 会话日志`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
  const sinceMs = args.since ? new Date(`${args.since}T00:00:00`).getTime() : 0;
  const result = { ...aggregate(items.map(extractSessionRecord), sinceMs),
    tool: "token-report", version: VERSION, since: args.since || "all" };
  if (args.json) console.log(JSON.stringify(result));
  else printHuman(result);
}

main();
