#!/usr/bin/env node
// load-report.mjs —— 装载段与实读率测量（变更 #2 / AD-6 新起工具）
//
// 为什么新起而不是改 fin-report.mjs：fin-report 只做 turn/start→turn/end 配对，
// 不解析 tool/call、不做「会话→角色」映射；改它会动已验证 224 样本的主循环（R-6）。
//
// 口径（详细设计 §#2-D5，钉死防第二种读法）：
//   装载段 = 派单注入 → 该会话首个 edit/write；性质是**上界**（含读工具调用与首推理轮）。
//   实读率 = 首报（派单后首条 assistant 消息）里出现的必读文件名字节 ÷ 该角色必读合计。
//   两者分开算、分开报，不许互相代入（AD-9）。
//
// 用法：node tools/load-report.mjs [--since ISO] [--until ISO] [--role <name>]
//                                  [--sessions <dir>] [--must-read <json>] [--json] [--deduct=on|off]（默认 on＝扣离机；对拍 load2.mjs 用 off）
// rc：0 成功／2 参数错／3 无数据或坏帧／4 会话目录不存在／1 内部错

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const SESSION_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]); // zstd 帧头
const ROLES = ["analyst", "arch", "dev", "reviewer", "qa", "lead"];
const WRITE_TOOLS = /^(edit|write|office_|patch)/;          // 写调用（与 fin-report 口径一致）
const READ_TOOLS = /^(read|grep|glob|bash|search|token-report)/; // 读调用（与 load2 对拍口径一致）
const WINDOW_MS = 8 * 3600 * 1000;                                // 派单后多少毫秒内的写调用才算这段装载的终点（8h，D-047 上界）
// 变更 #3 预注册常量（D-057；改动须走主控复议，见详细设计 #3-D1.1）
const W1_STEP_MEDIAN_S = 9.66;                                    // 全库单步时延中位（n=4289；p90 33.81）
const W1_TOOL_P90_S = 0.96;                                       // 单次工具时延 p90（n=4577；中位 0.08）
const W1_ROUNDS_PER_FILE = 2;                                     // 每件 2 轮：读 + 确认
const OFFLINE_GAP_MIN = 10;                                       // 空档 >10′ 整段扣除（R1，沿用 #1 §2.5 现状实现）
const SESSION_CAP_MS = 8 * 3600 * 1000;                           // 会话窗 8h 封顶 → noWrite（#3-2.2 R1）
const W2_TARGET_MIN = 3;                                      // W2 会话窗靶：derived 中位 ≤3′（#3-3.3；D-070 靶判定与回归判定分离）
const READ_RATE_OK = 0.8;                                         // 会话级实读率「读齐」阈值（#3-4.4）
// 口径①「此前有过活动」只认真正干活的三类事件；subagent/descriptor（spawn 元事件）、
// agent/inbox/spliced（派单注入）、sandbox/mode、approval/* 都不算「已开工」（P0-1 修复）
const WORK_EVENTS = /^(turn\/start|tool\/call|assistant\/message)$/;

/** 工具根：本文件所在 tools/ 的上一级（即 agentteam-next/），用于算必读字节 */
const TOOL_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** 参数错（rc2） */
class UsageError extends Error {}
/** 数据坏（rc3） */
class BadDataError extends Error {}
/** 会话目录不存在（rc4） */
class MissingDirError extends Error {}

/** 默认必读集合（角色 → 文件相对路径数组），与详细设计 §#2-D7 的 B1 集合一致 */
const DEFAULT_MUST_READ = {
  analyst: ["roles/analyst/ROLE.md", "PROJECT.md"],
  arch: ["roles/arch/ROLE.md", "PROJECT.md", "CODING_STYLE.md"],
  dev: ["roles/dev/ROLE.md", "PROJECT.md", "CODING_STYLE.md"],
  reviewer: ["roles/reviewer/ROLE.md", "CODING_STYLE.md"],
  qa: ["roles/qa/ROLE.md"],
  lead: ["roles/lead/ROLE.md", "roles/PLAYBOOK.md", "START-HERE.md"],
};

/** 角色名 → 会话 descriptor label 前缀（label 形如「实现角色（编码）」） */
const LABEL_PREFIX = {
  analyst: "分析员",
  arch: "架构角色",
  dev: "实现角色",
  reviewer: "审查角色",
  qa: "验收角色",
};

/**
 * 解析命令行参数。
 * @param {string[]} argv 不含 node 与脚本名的参数表
 * @returns {{since:number|null,until:number|null,role:string|null,sessionsDir:string,mustRead:object,json:boolean,deduct:boolean}}
 */
export function parseArgs(argv) {
  const opts = { since: null, until: null, role: null, sessionsDir: null, mustRead: DEFAULT_MUST_READ, json: false, deduct: true, judge: false, leadHandsOn: null, sampleLabel: null };  // D-050：判据口径＝扣离机，故默认 on
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const key = eq === -1 ? a : a.slice(0, eq);
    const inline = eq === -1 ? null : a.slice(eq + 1);
    const take = () => {
      if (inline !== null) return inline;
      if (i + 1 >= argv.length) throw new UsageError(`参数 ${key} 缺少取值`);
      return argv[++i];
    };
    if (key === "--json") { opts.json = true; continue; }
    if (key === "--judge") { opts.judge = true; continue; }   // #3：渲染人读判定表（判据器不是闸门，exit 恒 0）
    if (key === "--lead-hands-on") { const v = take(); opts.leadHandsOn = Number(v); if (Number.isNaN(opts.leadHandsOn)) throw new UsageError(`参数 ${key} 须为数字`); continue; }  // #4：主控亲办工时（D-076／D-089，只报数）
    if (key === "--sample-label") { opts.sampleLabel = take(); continue; }   // #4：样本标识（D-084，报告首行标「合成样本」）
    if (key === "--deduct") {      // 支持 --deduct / --deduct=on / --deduct=off（D-050）
      const v = (inline || "").toLowerCase();
      opts.deduct = !(v === "off" || v === "0" || v === "false");
      continue;
    }
    if (key === "--no-deduct") { opts.deduct = false; continue; }
    if (key === "--since" || key === "--until") {
      const raw = take();
      // 用 Number.isFinite 判定：--since=1970-01-01 的 ms 为 0，真值判定会误当未设置（N4 教训）
      const ms = Date.parse(raw);
      if (!Number.isFinite(ms)) throw new UsageError(`${key} 不是合法日期：${raw}（例：2026-01-31 或 2026-01-31T08:00:00+08:00）`);
      opts[key.slice(2)] = ms;
      continue;
    }
    if (key === "--role") {
      const v = take();
      if (!ROLES.includes(v)) throw new UsageError(`--role 取值须为 ${ROLES.join("/")}，收到 ${v}`);
      opts.role = v;
      continue;
    }
    if (key === "--sessions") { opts.sessionsDir = take(); continue; }
    if (key === "--must-read") {
      const v = take();
      try { opts.mustRead = JSON.parse(v); } catch { throw new UsageError("--must-read 须为 JSON 对象：{\"dev\":[\"roles/dev/ROLE.md\"]}"); }
      continue;
    }
    if (key === "-h" || key === "--help") throw new UsageError("用法：node tools/load-report.mjs [--since ISO] [--until ISO] [--role <name>] [--sessions <dir>] [--must-read <json>] [--json] [--judge] [--deduct=on|off]（默认 on＝扣离机，对拍用 --deduct=off）");
    throw new UsageError(`未知参数：${a}`);
  }
  if (opts.sessionsDir === null) opts.sessionsDir = path.join(process.env.DSH_HOME || path.join(process.env.HOME || "", ".dsh"), "sessions");
  return opts;
}

/** 解压 zstd 多帧（DSH 会话按帧追加写，一帧一条记录） */
function decompressFrames(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const next = buf.indexOf(SESSION_MAGIC, pos + 1);
    const end = next === -1 ? buf.length : next;
    try { out.push(zlib.zstdDecompressSync(buf.subarray(pos, end))); } catch { /* 坏帧跳过 */ }
    pos = end;
  }
  return Buffer.concat(out);
}

/** 判目录下是否直接放着会话子目录（<sessionId>/session*.zstd） */
function hasSessionDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((d) => d.isDirectory() && fs.readdirSync(path.join(dir, d.name)).some((f) => f.startsWith("session") && f.includes(".jsonl")));
  } catch { return false; }
}

/**
 * 把项目根路径转成 DSH 会话目录名（"<根>" → "--" + 各级目录名以 - 连接 + "--"）。
 * @param {string} root 项目根绝对路径
 * @returns {string} 会话目录名
 */
export function projectSlug(root) {
  return "--" + root.split("/").filter(Boolean).join("-") + "--";
}

/**
 * 收敛到「本项目会话目录」：总根下按项目路径取同名子目录；找不到再退回最近修改的含会话子目录。
 * @param {string} dir 用户给的路径
 * @returns {string} 实际扫描目录
 */
export function resolveSessionsDir(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new MissingDirError(`会话目录不存在：${dir}`);
  if (hasSessionDirs(dir)) return dir;
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)).filter(hasSessionDirs);
  if (!subs.length) throw new BadDataError(`no dispatches：目录下没有任何会话日志（${dir}）`);
  const root = path.dirname(TOOL_ROOT);
  const guess = subs.find((p) => path.basename(p) === projectSlug(fs.realpathSync(root)) || path.basename(p) === projectSlug(root));
  if (guess) return guess;
  subs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return subs[0];
}

/**
 * 列出会话日志文件（每个会话子目录的 session*.jsonl.zstd）。
 * @param {string} dir 会话项目目录
 * @returns {{sessionId:string,file:string}[]}
 */
export function listSessionFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new MissingDirError(`会话目录不存在：${dir}`);
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const sub = path.join(dir, ent.name);
    for (const f of fs.readdirSync(sub)) {
      if (f.startsWith("session") && f.includes(".jsonl")) out.push({ sessionId: ent.name, file: path.join(sub, f) });
    }
  }
  if (!out.length) throw new BadDataError(`目录下没有会话日志文件：${dir}`);
  return out;
}

/**
 * 读一个会话日志为事件数组（坏行跳过计数，不抛）；按 time 升序。
 * @param {string} file 日志路径
 * @returns {{events:object[],bad:number}}
 */
export function readEvents(file) {
  const raw = fs.readFileSync(file);
  const text = (file.endsWith(".zstd") ? decompressFrames(raw) : raw).toString("utf8");
  const events = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { bad++; }
  }
  return { events: events.filter((e) => e && typeof e.time === "number"), bad };
}

/**
 * 从会话事件里判角色：subagent/descriptor.label 前缀映射；主会话（无 descriptor）记为 lead。
 * @param {object[]} events 会话事件
 * @param {boolean} isLead 是否主会话
 * @returns {string|null} 角色名或 null（映射不上）
 */
export function attributeRole(events, isLead = false) {
  if (isLead) return "lead";
  const d = events.find((e) => e.type === "subagent/descriptor");
  const label = d && d.data && typeof d.data.label === "string" ? d.data.label : "";
  for (const [role, prefix] of Object.entries(LABEL_PREFIX)) if (label.startsWith(prefix.slice(0, 4))) return role;
  return null;
}

/**
 * 为一个派单挑选归属会话：该角色多个会话时，取「派单后最近事件」所在的那个（与 load2.mjs 对拍口径）。
 * @param {{sessionId:string,events:object[]}[]} list 该角色的候选会话
 * @param {number} t 派单时刻（ms）
 * @returns {{sessionId:string,events:object[],isFirst:boolean}|null}
 */
export function pickSession(list, t) {
  let best = null;
  let bestGap = Infinity;
  for (const s of list) {
    const next = s.events.find((e) => e.time > t);
    if (!next) continue;
    const gap = next.time - t;
    if (gap < bestGap) { bestGap = gap; best = s; }
  }
  if (!best) return null;
  // 口径①「会话首派单」：派单时刻早于该会话**首个干活事件**（descriptor/spliced 等元事件不算，P0-1）
  const isFirst = !best.events.some((e) => e.time <= t && WORK_EVENTS.test(String(e.type)));
  return { sessionId: best.sessionId, events: best.events, isFirst };
}

/**
 * 找出派单：主会话里 target 命中六角色的 send_message 调用，每条一次派单。
 * @param {object[]} leadEvents 主会话事件
 * @returns {{role:string,tDispatch:number}[]}
 */
export function findDispatches(leadEvents) {
  const out = [];
  for (const ev of leadEvents) {
    if (ev.type !== "tool/call" || !ev.data || ev.data.name !== "send_message") continue;
    let args;
    try { args = JSON.parse(ev.data.arguments); } catch { continue; }
    const target = args && typeof args.target === "string" ? args.target : null;
    if (!target || !ROLES.includes(target)) continue;
    const item = { role: target, tDispatch: ev.time };
    // 变更 #4（#4-D1.3／#4-D5.1）：派单正文里的 [[MODE:FAST-N1|N2]] 是机读真源；无标记＝slow（不写字段，旧库 JSON 零漂移）
    const msg = args && typeof args.message === "string" ? args.message : "";
    const mm = msg.match(/\[\[MODE:FAST-(N1|N2)\]\]/);
    if (mm) item.mode = mm[1] === "N1" ? "fast-n1" : "fast-n2";
    out.push(item);
  }
  return out;
}

/**
 * 派单后首个写调用及其之前的读调用/轮次数。
 * @param {object[]} events 该角色会话事件（已按时间升序）
 * @param {number} t 派单时刻（ms）
 * @returns {{ts:number,readsBefore:number,turnsBefore:number}|null} 无写调用返回 null
 */
export function firstWriteAfter(events, t) {
  const after = events.filter((e) => e.time > t && e.time - t < WINDOW_MS);
  const w = after.find((e) => e.type === "tool/call" && WRITE_TOOLS.test((e.data && e.data.name) || ""));
  if (!w) return null;
  const readsBefore = after.filter((e) => e.time < w.time && e.type === "tool/call" && READ_TOOLS.test((e.data && e.data.name) || "")).length;
  const turnsBefore = after.filter((e) => e.time < w.time && e.type === "turn/start").length;
  return { ts: w.time, readsBefore, turnsBefore };
}

/**
 * 主控的 `spawn_teammate` 调用清单（开机窗口的派单真源，D-051①）。
 * 只认 spawn_teammate（一次性 `subagent` 不算团队开机），从其 arguments 取 name/description。
 * @param {object[]} leadEvents 主会话事件
 * @returns {{name:string,desc:string,time:number}[]} 按时间升序
 */
export function spawnCalls(leadEvents) {
  const out = [];
  for (const e of leadEvents) {
    if (e.type !== "tool/call" || !e.data || e.data.name !== "spawn_teammate") continue;
    let args = {};
    try { args = JSON.parse(e.data.arguments || "{}"); } catch { args = {}; }
    out.push({ name: String(args.name || "unknown"), desc: String(args.description || ""), time: e.time });
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * 开机窗口（D-051①）：会话首条 `agent/inbox/spliced`（＝角色 prompt 原文，派单真源）
 * → 该会话首个写调用。与「派单窗口」（send_message→首个写）**分开报，不合并 n**。
 * @param {object[]} events 会话事件（时间升序）
 * @returns {{spawnAt:number,ts:number,loadMin:number}|null}
 */
export function spawnWindow(events) {
  const t0 = events.find((e) => e.type === "agent/inbox/spliced") || events[0];
  if (!t0) return null;
  const w = events.find((e) => e.time > t0.time && e.type === "tool/call" && WRITE_TOOLS.test((e.data && e.data.name) || ""));
  if (!w) return null;
  return { spawnAt: t0.time, ts: w.time, loadMin: +((w.time - t0.time) / 60000).toFixed(2) };
}

/**
 * 开机窗口（按派单时刻起算）：fork 会话会带上父会话历史，故从 `since` 起找该会话首条 spliced。
 * @param {object[]} events 会话事件
 * @param {number} since 派单时刻（毫秒）
 * @returns {{spawnAt:number,ts:number,loadMin:number}|null}
 */
export function spawnWindowFrom(events, since) {
  const t0 = events.find((e) => e.type === "agent/inbox/spliced" && e.time >= since - 60000) || events.find((e) => e.time >= since);
  if (!t0) return null;
  const w = events.find((e) => e.time > t0.time && e.type === "tool/call" && WRITE_TOOLS.test((e.data && e.data.name) || ""));
  if (!w) return null;
  return { spawnAt: t0.time, ts: w.time, loadMin: +((w.time - t0.time) / 60000).toFixed(2) };
}

/**
 * 口径②（详设 #2-D5 正源）：`agent/inbox/spliced`（派单注入）→ 该会话首个写调用。
 * @param {object[]} events 会话事件（时间升序）
 * @returns {{splicedAt:number,ts:number,loadMin:number}|null} 缺 splice 或缺写调用返回 null
 */
export function splicedLoad(events) {
  const sp = events.find((e) => e.type === "agent/inbox/spliced");
  if (!sp) return null;
  const w = events.find((e) => e.time > sp.time && e.type === "tool/call" && WRITE_TOOLS.test((e.data && e.data.name) || ""));
  if (!w) return null;
  return { splicedAt: sp.time, ts: w.time, loadMin: +((w.time - sp.time) / 60000).toFixed(2) };
}

/**
 * 离机扣除：把装载段内相邻事件间隔 >10′ 的空档从时长里减掉（#1 §2.5 口径）。
 * @param {number} loadMin 原始装载段（分钟）
 * @param {number[]} gaps 区间内相邻事件间隔（分钟）
 * @returns {{loadMin:number,deductedMin:number}}
 */
export function applyOffline(loadMin, gaps) {
  if (!Array.isArray(gaps)) throw new Error("applyOffline: gaps required (min)");   // 静默坑修复：缺参会静默当「无空档」，扣离机失效
  let deducted = 0;
  for (const g of gaps) if (g > 10) deducted += g;
  const load = Math.max(0, loadMin - deducted);
  return { loadMin: load, deductedMin: +deducted.toFixed(2) };
}

/**
 * 分位数（线性插值，与详细设计 §#2-D4 一致）。
 * @param {number[]} sorted 已升序数组
 * @param {number} p 0..1
 * @returns {number}
 */
export function percentile(sorted, p) {
  if (!Array.isArray(sorted)) throw new Error("percentile: sorted must be array");   // 静默坑修复：缺参算出 NaN 不报
  if (!(p >= 0 && p <= 1)) throw new Error("percentile: p must be 0..1");           // 静默坑修复：p 缺省/越界算出 NaN 不报
  if (!sorted.length) return NaN;
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo);
}

/**
 * #3 预注册靶函数（D-057，详细设计 #3-D1.1）：n 件必读 → 预算秒数。
 * 靶_W1(n) = ⌈ n × 2 × (9.66 + 0.96) / 10 ⌉ × 10  →  30 / 50 / 70
 * 取整方式是有信息量的：不取整 22/43/64、四舍五入 20/40/60 都对不上 D-057 认的三档。
 * @param {number} n 该角色必读件数
 * @returns {number} 靶秒数
 */
export function w1TargetS(n) {
  return Math.ceil((n * W1_ROUNDS_PER_FILE * (W1_STEP_MEDIAN_S + W1_TOOL_P90_S)) / 10) * 10;
}

/**
 * W1／W2 窗口测量（详细设计 #3-D2.5；一个会话一行，起点恒为 spliced）。
 *   W1 装载窗 = spliced → **最后一个必读件首次被读**（max(firstHit)），单位秒
 *   W2 会话窗 = spliced → 首个写工具（R1：>10′ 扣离机 ＋ 8h 封顶），单位分
 * 判定顺序不可交换（#3-D1.4）：先看覆盖（读不齐直接未达成，不拿时间救），再看时间。
 * 注意：R1 是预注册判据规则（D-058），**不受 --deduct 开关影响**；--deduct 只切冻结旧列。
 * @param {object[]} events 会话事件（时间升序）
 * @param {number} t0 起点（首条 agent/inbox/spliced 的时刻，ms）
 * @param {string[]} mustFiles 该角色必读件相对路径
 * @returns {{n:number,covered:number,firstHit:Map<string,number>,missing:string[],w1S:number|null,lastHitS:number|null,w2RawMin:number,w2LoadMin:number|null,capped:boolean,noWrite:boolean}}
 */
export function readWindow(events, t0, mustFiles) {
  const files = Array.isArray(mustFiles) ? mustFiles : [];
  const calls = events.filter((e) => e.type === "tool/call" && e.time > t0);
  const firstHit = new Map();
  for (const c of calls) for (const rel of hitMustRead(c.data, files)) if (!firstHit.has(rel)) firstHit.set(rel, c.time);
  const n = files.length;
  const covered = firstHit.size;
  const missing = files.filter((r) => !firstHit.has(r));
  const lastHitS = covered ? +((Math.max(...firstHit.values()) - t0) / 1000).toFixed(1) : null;
  const w1S = covered === n && n > 0 ? lastHitS : null;   // 没读齐不给装载窗
  const tw = calls.find((c) => WRITE_TOOLS.test(String((c.data && c.data.name) || "")));
  const lastAt = events.length ? events[events.length - 1].time : t0;
  const spanMin = +(((tw ? tw.time : lastAt) - t0) / 60000).toFixed(2);
  // 8h 封顶：跨度超 8h 且 8h 内没有任何写工具 → 不是装载税，判 noWrite 剔除（#3-D1.5）
  const capped = spanMin > SESSION_CAP_MS / 60000 && (!tw || tw.time - t0 > SESSION_CAP_MS);
  const noWrite = !tw || capped;
  let w2LoadMin = null;
  if (tw && !capped) {
    const inWin = [t0, ...events.filter((e) => e.time > t0 && e.time < tw.time).map((e) => e.time), tw.time];
    const r = applyOffline(spanMin, inWin.slice(1).map((t, i) => (t - inWin[i]) / 60000));
    w2LoadMin = +r.loadMin.toFixed(2);
  }
  return { n, covered, firstHit, missing, w1S, lastHitS, w2RawMin: spanMin, w2LoadMin, capped, noWrite };
}

/**
 * 会话级实读率（#3-D1.6 主口径＝件数；字节口径并列参考）。
 * 分母是**会话数**不是派单数：ROLE.md 每会话只读一次，派单有 102 段（#3-4.2）。
 * @param {object[]} events 会话事件（时间升序）
 * @param {number} t0 起点（spliced 时刻，ms）
 * @param {string[]} mustFiles 该角色必读件相对路径
 * @param {(rel:string)=>number} bytesOf 注入文件大小（便于测试，不许缺省吞成 0）
 * @returns {{filesHit:number,total:number,bytesHit:number,totalBytes:number,ratioFiles:number|null,ratioBytes:number|null}}
 */
export function sessionReadRate(events, t0, mustFiles, bytesOf) {
  if (typeof bytesOf !== "function") throw new Error("sessionReadRate: bytesOf required");
  const files = Array.isArray(mustFiles) ? mustFiles : [];
  const hitSet = new Set();
  for (const c of events.filter((e) => e.type === "tool/call" && e.time > t0)) {
    for (const rel of hitMustRead(c.data, files)) hitSet.add(rel);
  }
  let bytesHit = 0;
  let totalBytes = 0;
  for (const rel of files) {
    const b = Number(bytesOf(rel)) || 0;
    totalBytes += b;
    if (hitSet.has(rel)) bytesHit += b;
  }
  return {
    filesHit: hitSet.size,
    total: files.length,
    bytesHit,
    totalBytes,
    ratioFiles: files.length ? +(hitSet.size / files.length).toFixed(3) : null,
    ratioBytes: totalBytes ? +(bytesHit / totalBytes).toFixed(3) : null,
  };
}

/**
 * W1 命中判定（D-059 唯一实现处，一字不差照详细设计 #3-D2.4）：
 *   read／grep／glob → 参数里任一字符串（反斜杠归一）等于 rel 或以 "/rel" 结尾
 *   bash            → 首词（不是子串）∈ {cat,sed,head,tail} 且命令行含 rel
 *   其它（compress／send_message／write／edit／token-report／search／wc／git show／stat…）一律不算
 * @param {{name:string,arguments:string}} call 一条 tool/call 的 data
 * @param {string[]} files 必读件相对路径数组
 * @returns {string[]} 命中的相对路径（按 files 顺序，去重）
 */
export function hitMustRead(call, files) {
  const name = String((call && call.name) || "");
  let a = {};
  try { a = JSON.parse((call && call.arguments) || "{}"); } catch { a = {}; }
  const out = [];
  if (/^(read|grep|glob)$/.test(name)) {
    const vals = Object.values(a).filter((v) => typeof v === "string").map((v) => v.replace(/\\/g, "/"));
    for (const rel of files) if (vals.some((v) => v === rel || v.endsWith("/" + rel))) out.push(rel);
  } else if (name === "bash") {
    const cmd = String(a.command || "");
    const head = cmd.trim().split(/[\s;|&]+/)[0];   // 首词，不是子串
    if (/^(cat|sed|head|tail)$/.test(head)) for (const rel of files) if (cmd.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * 实读率：两条口径分开报（AD-9 不允许互相代入）。
 *   ratio（设计口径 #2-D4）：派单后**首条 assistant 消息**里出现的必读文件名 → 字节 ÷ 必读合计。
 *   actualRatio（补口径，dev 追加）：首个写调用前**真实 read/grep/glob 调用**命中的必读文件名 → 字节 ÷ 必读合计。
 *     设计口径会系统性低估（首报多为推理、不写文件名），是否改用 actualRatio 由主控裁定（已在回报中说明）。
 * @param {{tDispatch:number}} d 派单记录
 * @param {number} mustReadBytes 该角色必读合计字节
 * @param {object[]} events 该角色会话事件
 * @param {object} mustReadFiles 该角色必读文件相对路径数组
 * @param {number} tFirstWrite 首个写调用时刻（ms），无写调用传 0
 * @returns {{ratio:number|null,files:string[],actualRatio:number|null,actualFiles:string[]}}
 */
export function measureReadRate(d, mustReadBytes, events, mustReadFiles, tFirstWrite = 0) {
  if (!Array.isArray(mustReadFiles)) throw new Error("measureReadRate: mustReadFiles required");   // 静默坑修复：缺参会静默算出 0 命中
  const sizeOf = (rel) => { try { return fs.statSync(path.join(TOOL_ROOT, rel)).size; } catch { return 0; } };
  const first = events.find((e) => e.time > d.tDispatch && e.type === "assistant/message");
  const hit = [];
  let bytes = 0;
  if (first) {
    const text = JSON.stringify(first.data || {});
    for (const rel of mustReadFiles || []) {
      // N4：按完整相对路径（roles/<role>/ROLE.md）命中，避免 6 份 ROLE.md 互相误配
      if (text.includes(rel)) { hit.push(rel); bytes += sizeOf(rel); }
    }
  }
  const ratio = !first ? null : mustReadBytes ? +(Math.min(1, bytes / mustReadBytes)).toFixed(3) : hit.length ? 1 : 0;

  // 真实读取：首个写调用之前的 read/grep/glob 调用参数里出现过该文件
  const end = tFirstWrite || d.tDispatch + WINDOW_MS;
  const calls = events.filter((e) => e.type === "tool/call" && e.time > d.tDispatch && e.time < end).map((e) => String((e.data && e.data.arguments) || ""));
  const actualFiles = [];
  let actualBytes = 0;
  for (const rel of mustReadFiles || []) {
    // N4：同样按完整相对路径匹配（read 调用参数里通常带 agentteam-next/roles/<role>/ROLE.md 前缀）
    if (calls.some((a) => a.includes(rel))) { actualFiles.push(rel); actualBytes += sizeOf(rel); }
  }
  const actualRatio = mustReadBytes ? +(Math.min(1, actualBytes / mustReadBytes)).toFixed(3) : actualFiles.length ? 1 : 0;
  return { ratio, files: hit, actualRatio, actualFiles };
}

/**
 * 子集统计：给一个派单子集，算 n／均值／中位／p75／p90（无值的不进统计）。
 * @param {object[]} ds 子集
 * @param {string} key 取值字段名（默认 loadMin）
 * @returns {{n:number,mean:number,median:number,p75:number,p90:number}}
 */
export function subsetStat(ds, key = "loadMin") {
  const v = ds.filter((x) => typeof x[key] === "number").map((x) => x[key]).sort((a, b) => a - b);
  const mean = v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  return {
    n: v.length,
    mean: v.length ? +mean.toFixed(2) : null,
    median: v.length ? +percentile(v, 0.5).toFixed(2) : null,
    p75: v.length ? +percentile(v, 0.75).toFixed(2) : null,
    p90: v.length ? +percentile(v, 0.9).toFixed(2) : null,
  };
}

/**
 * 聚合：分角色 + 全队；无写调用的派单不进中位但进 n。
 * @param {object[]} dispatches 派单记录数组
 * @returns {{byRole:object[],overall:object,excluded:object}}
 */
export function summarize(dispatches) {
  const val = (arr) => arr.filter((x) => typeof x.loadMin === "number").map((x) => x.loadMin).sort((a, b) => a - b);
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN);
  const rows = [];
  for (const role of ROLES) {
    const ds = dispatches.filter((d) => d.role === role);
    if (!ds.length) continue;
    const v = val(ds);
    const rates = ds.map((d) => d.readRate).filter((r) => typeof r === "number").sort((a, b) => a - b);
    const ratesA = ds.map((d) => d.readRateActual).filter((r) => typeof r === "number").sort((a, b) => a - b);
    rows.push({
      role,
      n: ds.length,
      mean: +mean(v).toFixed(2),
      median: +percentile(v, 0.5).toFixed(2),
      p75: +percentile(v, 0.75).toFixed(2),
      p90: +percentile(v, 0.9).toFixed(2),
      noWrite: ds.filter((d) => d.noWrite).length,
      readRateMedian: rates.length ? +percentile(rates, 0.5).toFixed(3) : null,
      readRateActualMedian: ratesA.length ? +percentile(ratesA, 0.5).toFixed(3) : null,
    });
  }
  const all = val(dispatches);
  const allRates = dispatches.map((d) => d.readRate).filter((r) => typeof r === "number").sort((a, b) => a - b);
  const allRatesA = dispatches.map((d) => d.readRateActual).filter((r) => typeof r === "number").sort((a, b) => a - b);
  return {
    byRole: rows,
    overall: {
      n: dispatches.length,
      mean: +mean(all).toFixed(2),
      median: +percentile(all, 0.5).toFixed(2),
      p75: +percentile(all, 0.75).toFixed(2),
      p90: +percentile(all, 0.9).toFixed(2),
      readRateMedian: allRates.length ? +percentile(allRates, 0.5).toFixed(3) : null,
      readRateActualMedian: allRatesA.length ? +percentile(allRatesA, 0.5).toFixed(3) : null,
      // 口径①子集（D-047 主判据口径）：只统计「会话首个干活事件之前」的派单
      firstSubset: subsetStat(dispatches.filter((d) => d.isSessionFirst)),
      // 口径②子集（详设 #2-D5 正源，spliced→首个写）：一会话一条，去重后统计
      splicedSubset: subsetStat(dispatches.filter((d) => d.isSplicedFirst), "loadMinSpliced"),
    },
    excluded: {
      offlineGaps: dispatches.filter((d) => d.deductedMin > 0).length,
      deductedMinutes: +dispatches.reduce((a, b) => a + (b.deductedMin || 0), 0).toFixed(2),
      unattributed: dispatches.filter((d) => !d.role).length,
      noWrite: dispatches.filter((d) => d.noWrite).length,
    },
  };
}

/**
 * 人类可读表（默认输出）。
 * @param {object} summary summarize 结果
 * @param {object[]} dispatches 派单记录
 * @returns {string}
 */
export function renderTable(summary, dispatches) {
  const lines = [];
  lines.push(`派单 ${summary.overall.n} 条（无写调用 ${summary.excluded.noWrite} 条不进中位）`);
  const f = summary.overall.firstSubset;
  const sp2 = summary.overall.splicedSubset;
  lines.push(`口径① isSessionFirst    n=${f.n} 中位 ${f.median ?? "-"}` + (f.n === 0 ? "（口径①在 spawn 架构下恒 0：开机派单走 spawn_teammate prompt，不产生 send_message；保留仅为未来兼容）" : ""));
  lines.push(`口径② isSplicedFirst    n=${sp2.n} 中位 ${sp2.median ?? "-"}` + (sp2.n > 0 && sp2.n < 6 ? "（口径①在 spawn 架构下恒 0，此栏保留仅为未来兼容）" : ""));
  const sw = summary.spawnWindows;
  if (sw) {
    lines.push(`开机窗口（spawn_teammate→首个写，扣离机）  n=${sw.n}/${sw.calls ?? sw.n} 均值 ${sw.mean ?? "-"} 中位 ${sw.median ?? "-"} p75 ${sw.p75 ?? "-"} p90 ${sw.p90 ?? "-"}` + (sw.noWrite ? `（${sw.noWrite} 条无写调用，不进中位）` : ""));
    lines.push(`派单窗口（send_message→首个写）          n=${summary.overall.n} 均值 ${summary.overall.mean} 中位 ${summary.overall.median} p75 ${summary.overall.p75} p90 ${summary.overall.p90}`);
  }
  lines.push("角色        n   均值   中位    p75    p90   实读率  无写");
  for (const r of summary.byRole) {
    lines.push(`${r.role.padEnd(10)} ${String(r.n).padStart(3)} ${String(r.mean).padStart(6)} ${String(r.median).padStart(6)} ${String(r.p75).padStart(6)} ${String(r.p90).padStart(6)} ${String(r.readRateMedian ?? "-").padStart(7)} ${String(r.noWrite).padStart(4)}`);
  }
  const o = summary.overall;
  lines.push(`全队       ${String(o.n).padStart(3)} ${String(o.mean).padStart(6)} ${String(o.median).padStart(6)} ${String(o.p75).padStart(6)} ${String(o.p90).padStart(6)} ${String(o.readRateMedian ?? "-").padStart(7)}`);
  lines.push(`离机扣除 ${summary.excluded.deductedMinutes}′（${summary.excluded.offlineGaps} 段）`);
  lines.push("");
  lines.push("明细（前 10 条）：派单角色 / 装载段′ / 无写 / 读次数 / 轮次 / 实读率");
  for (const d of dispatches.slice(0, 10)) {
    lines.push(`  ${d.role.padEnd(9)} ${String(d.loadMin ?? "-").padStart(7)} ${String(d.noWrite).padStart(6)} ${String(d.readsBefore).padStart(4)} ${String(d.turnsBefore).padStart(4)} ${String(d.readRate ?? "-").padStart(7)}`);
  }
  return lines.join("\n");
}

/**
 * 判定聚合（#3-D1.7 三态规则）：w1／w2R1／readRate 各自打分再看 overall。
 * 每条规则都写进代码：w1 要求 pass+fail 覆盖 5 角色且 fail==0；w2R1 要求 n≥5 且 5 角色各≥1 且中位 ≤ 旧列；
 * readRate 要求会话级件数比 ≥ READ_RATE_OK。样本不够一律「样本不足·不判」，不当通过。
 */
function buildCriterion(w1, w2All, w2Derived, readRateSession, oldSpawn) {
  const usable1 = w1.filter((x) => !x.noWrite);
  const passRows = usable1.filter((x) => x.verdict === "pass");
  const failRows = usable1.filter((x) => x.verdict === "fail");
  const roles1 = new Set(usable1.map((x) => x.role)).size;
  const w1v = passRows.map((x) => x.w1S).sort((a, b) => a - b);
  const targets = {};
  for (const x of passRows) targets[x.targetS] = (targets[x.targetS] || 0) + 1;
  const targetTop = Object.keys(targets).sort((a, b) => targets[b] - targets[a] || a - b)[0];
  const w1c = {
    n: w1.length,                                   // 该批会话行数（含 noWrite）
    pass: passRows.length,
    fail: failRows.length,
    noWrite: w1.length - usable1.length,
    medianS: w1v.length ? +percentile(w1v, 0.5).toFixed(1) : null,   // pass 行 w1S 中位
    targetS: targetTop === undefined ? null : Number(targetTop),     // pass 行靶值众数（同 n 时即唯一靶）
    roles: roles1,
    verdict: failRows.length > 0 ? "未达成" : (roles1 >= 5 ? "达标" : "样本不足·不判"),
    failSessions: failRows.map((x) => `${x.role}:${x.sessionId}:${x.w1S === null ? `未读齐(缺 ${x.missing.join(",")})` : `${x.w1S}s>${x.targetS}s`}`),
  };
  // D-066：两列并列 —— all（含 lead 留痕，不入判）与 derived（仅 spawn 派生角色，判定口径）。
  const usableAll = w2All.filter((x) => !x.noWrite && typeof x.w2LoadMin === "number");
  const usableDerived = w2Derived.filter((x) => !x.noWrite && typeof x.w2LoadMin === "number");
  const valsAll = usableAll.map((x) => x.w2LoadMin).sort((a, b) => a - b);
  const valsDerived = usableDerived.map((x) => x.w2LoadMin).sort((a, b) => a - b);
  const oldMedian = typeof oldSpawn.median === "number" ? +oldSpawn.median.toFixed(2) : null;
  const roles2 = new Set(usableDerived.map((x) => x.role)).size;
  const w2c = {
    all: {
      n: usableAll.length,
      medianMin: valsAll.length ? +percentile(valsAll, 0.5).toFixed(2) : null,
      p90Min: valsAll.length ? +percentile(valsAll, 0.9).toFixed(2) : null,
    },
    derived: {
      n: usableDerived.length,
      medianMin: valsDerived.length ? +percentile(valsDerived, 0.5).toFixed(2) : null,
      p90Min: valsDerived.length ? +percentile(valsDerived, 0.9).toFixed(2) : null,
      oldMedian,                                     // 旧列 spawnWindows 中位（回归判定基线，便于复核）
      roles: roles2,
      // verdict＝回归判定（中位 ≤ 旧基线 ⇒ 未回归），**不是**靶判定（D-070：标签必须说清判的是什么）
      verdict: usableDerived.length >= 5 && roles2 >= 5 ? (oldMedian !== null && valsDerived.length && percentile(valsDerived, 0.5) <= oldMedian ? "达标" : "未达成") : "样本不足·不判",
      targetMin: W2_TARGET_MIN,                      // #3-3.3 的 W2 靶
      targetVerdict: usableDerived.length >= 5 && roles2 >= 5 ? (valsDerived.length && +percentile(valsDerived, 0.5).toFixed(2) <= W2_TARGET_MIN ? "达标" : "未达成") : "样本不足·不判",
    },
  };
  const okCount = readRateSession.filter((x) => (x.ratioFiles ?? 0) >= READ_RATE_OK).length;
  const bytesOk = readRateSession.filter((x) => (x.ratioBytes ?? 0) >= READ_RATE_OK).length;
  const ratioFiles = readRateSession.length ? +(okCount / readRateSession.length).toFixed(3) : null;
  const ratioBytes = readRateSession.length ? +(bytesOk / readRateSession.length).toFixed(3) : null;
  const rrc = {
    n: readRateSession.length,
    ratio: ratioFiles,                               // 主口径：会话级件数比 ≥0.8 的会话占比
    ratioBytes,                                      // 并列参考：字节口径
    threshold: READ_RATE_OK,
    verdict: ratioFiles === null ? "样本不足·不判" : (ratioFiles >= READ_RATE_OK ? "读齐" : "未读齐"),
  };
  // D-070：overall 合读取 W2 的靶判定，不读回归判定（否则「未回归」会被当成「靶达标」）
  const verdicts = [w1c.verdict, w2c.derived.targetVerdict, rrc.verdict];
  const good = (v) => v === "达标" || v === "读齐";
  const overall = verdicts.includes("未达成") || verdicts.includes("未读齐") ? "未达成" : (verdicts.every(good) ? "达标" : "样本不足·不判");
  return { w1: w1c, w2R1: w2c, readRate: rrc, overall };
}

/** --judge：人读判定表（判据器不是闸门，不改 exit code） */
function renderJudge(criterion, w1, meta = {}) {
  const { w1: c1, w2R1: c2, readRate: c3 } = criterion;
  const L2 = [];
  L2.push("");
  // 变更 #4：样本标识（D-084）与 mode（D-081）——分栏报，不跨模式比中位
  if (meta.sample) {
    const tag = meta.sample.kind === "synthetic" ? "合成样本，不得据此宣称真实收益" : "真实样本";
    L2.push(`样本            ${meta.sample.label}（${meta.sample.status === "incomplete" ? `样本不完整：${meta.sample.reason}，J2 拒判（D-097）` : tag}）`);
  }
  L2.push(`模式            ${meta.mode ?? "slow"}${criterion.j2 ? `（J2 分母＝${criterion.j2.j2Denominator ?? "-"} 参与段${criterion.j2.incomplete ? "·样本不完整" : ""}）` : ""}`);
  L2.push("判据（预注册：D-057 靶／D-058 R1／D-059 命中规则；一个会话一行）");
  L2.push(`  W1 装载窗       ${c1.verdict}  pass=${c1.pass} fail=${c1.fail} noWrite=${c1.noWrite} 角色=${c1.roles}/5 中位 ${c1.medianS ?? "-"}s 靶 ${c1.targetS ?? "-"}s`);
  for (const f of c1.failSessions) L2.push(`    ✗ ${f}`);
  const tgtMsg = c2.derived.medianMin === null ? "（中位 -）"
    : (c2.derived.targetVerdict === "达标" ? `（${c2.derived.medianMin}′ ≤ ${c2.derived.targetMin}′）`
      : (c2.derived.targetVerdict === "未达成" ? `（${c2.derived.medianMin}′ > ${c2.derived.targetMin}′）`
        : `（${c2.derived.medianMin}′，样本不足·不判）`));
  L2.push(`  W2 会话窗 w2R1  回归判定 ${c2.derived.verdict}（中位 ${c2.derived.medianMin ?? "-"}′ vs 旧列 ${c2.derived.oldMedian ?? "-"}′）  derived: n=${c2.derived.n} 中位 ${c2.derived.medianMin ?? "-"}′ p90 ${c2.derived.p90Min ?? "-"}′ 角色=${c2.derived.roles}/5 ｜${c2.derived.targetMin}′ 靶：${c2.derived.targetVerdict}${tgtMsg}｜all: n=${c2.all.n} 中位 ${c2.all.medianMin ?? "-"}′ p90 ${c2.all.p90Min ?? "-"}′（含 lead，留痕不入判）`);
  L2.push(`  会话级实读率    ${c3.verdict}  ${c3.ratio ?? "-"} ≥ ${c3.threshold}（n=${c3.n}，件数口径；字节口径 ${c3.ratioBytes ?? "-"}）`);
  if (criterion.j2) L2.push(`  J2 往返          ${criterion.j2.verdict}  n=${criterion.j2.n} ÷ ${criterion.j2.j2Denominator ?? "-"} = ${criterion.j2.value ?? "-"}（跨模式只比是否 ≤1.0，不比中位，D-081）`);
  if (criterion.j5) L2.push(`  J5 协调税       ${criterion.j5.verdict}  主控亲办 leadHandsOn=${criterion.j5.leadHandsOn ?? "未报"}′（${criterion.j5.note}）`);
  L2.push(`  总体            ${criterion.overall}`);
  L2.push("");
  L2.push("逐会话（role sessionId covered/n w1S target lastHitS rawMin w2LoadMin verdict）");
  for (const x of w1) L2.push(`  ${x.role.padEnd(8)} ${x.sessionId} ${x.covered}/${x.n} ${String(x.w1S ?? "-").padStart(7)} ${String(x.targetS).padStart(4)} ${String(x.lastHitS ?? "-").padStart(9)} ${String(x.rawMin).padStart(8)} ${String(x.w2LoadMin ?? "-").padStart(9)} ${x.verdict}`);
  return L2.join("\n");
}

/**
 * 主流程：解析 → 读会话 → 找派单 → 逐条测量 → 聚合 → 输出。
 * 注意：装载段与实读率分开报，不许互相代入（AD-9）。
 * @param {string[]} argv 命令行参数
 * @returns {number} rc：0/1/2/3/4
 */
export function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`用法错误：${e.message}\n`);
    return 2;
  }
  let files;
  try {
    files = listSessionFiles(resolveSessionsDir(opts.sessionsDir));
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return e instanceof MissingDirError ? 4 : 3;
  }
  let badFrames = 0;
  let totalFrames = 0;
  const sessions = [];
  for (const f of files) {
    try {
      const { events, bad } = readEvents(f.file);
      if (!events.length) continue;
      badFrames += bad;
      totalFrames += events.length + bad;
      sessions.push({ sessionId: f.sessionId, events: events.sort((a, b) => a.time - b.time) });
    } catch { badFrames++; }
  }
  if (!sessions.length) {
    process.stderr.write("no dispatches：没有任何可解析的会话日志\n");
    return 3;
  }
  if (totalFrames && badFrames / totalFrames > 0.5) {
    process.stderr.write(`坏帧率 ${(badFrames / totalFrames * 100).toFixed(0)}% > 50%，日志不可用\n`);
    return 3;
  }
  const byRole = {};
  let leadEvents = null;
  for (const s of sessions) {
    const role = attributeRole(s.events, !s.events.some((e) => e.type === "subagent/descriptor"));
    if (role === "lead" && !leadEvents) leadEvents = s.events;
    else if (role) (byRole[role] = byRole[role] || []).push(s);
  }
  if (!leadEvents) {
    process.stderr.write("no dispatches：找不到主会话（无 lead 会话）\n");
    return 3;
  }
  const all = findDispatches(leadEvents);
  const dispatches = [];
  const splicedCache = new Map();    // sessionId → 口径②测量（一会话只量一次）
  const seenSession = new Set();     // 已出现过派单的会话（用来判 isSplicedFirst）
  for (let di = 0; di < all.length; di++) {
    const d = all[di];
    if (opts.since !== null && d.tDispatch < opts.since) continue;
    if (opts.until !== null && d.tDispatch > opts.until) continue;
    if (opts.role && d.role !== opts.role) continue;
    const picked = pickSession(byRole[d.role] || [], d.tDispatch);
    if (!picked) { dispatches.push({ ...(d.mode ? { mode: d.mode } : {}),   // D-097：早退分支同带标记（否则三派单两标记会算出 3÷2 假红）
      role: d.role, sessionId: "", tDispatch: new Date(d.tDispatch).toISOString(), tFirstWrite: null, loadMin: null, loadMinRaw: null, isSessionFirst: false, isSplicedFirst: false, loadMinSpliced: null, readsBefore: 0, turnsBefore: 0, noWrite: true, readRate: null, readRateFiles: [], mustReadBytes: 0, deductedMin: 0 }); continue; }
    const events = picked.events;
    const w = firstWriteAfter(events, d.tDispatch);
    const mustFiles = opts.mustRead[d.role] || [];
    let mustBytes = 0;
    for (const rel of mustFiles) { try { mustBytes += fs.statSync(path.join(TOOL_ROOT, rel)).size; } catch { /* 缺文件按 0 */ } }
    let loadMin = null;
    let loadMinRaw = null;
    let deductedMin = 0;
    if (w) {
      const raw = (w.ts - d.tDispatch) / 60000;
      if (opts.deduct) {
        const inWin = [d.tDispatch, ...events.filter((e) => e.time > d.tDispatch && e.time < w.ts).map((e) => e.time), w.ts];
        const gaps = inWin.slice(1).map((t, i) => (t - inWin[i]) / 60000);
        const r = applyOffline(raw, gaps);
        loadMin = +r.loadMin.toFixed(2);
        deductedMin = r.deductedMin;
      } else {
        loadMin = +raw.toFixed(2);
      }
      loadMinRaw = +raw.toFixed(2);   // N2：原始装载段另存，不被离机扣除覆盖
    }
    // 口径②（详设 #2-D5 正源）：spliced→首个写，按会话去重，只挂在「该会话第一个派单」上
    if (!splicedCache.has(picked.sessionId)) splicedCache.set(picked.sessionId, splicedLoad(events));
    const sp = splicedCache.get(picked.sessionId);
    const isSplicedFirst = !seenSession.has(picked.sessionId);
    seenSession.add(picked.sessionId);
    const rr = measureReadRate(d, mustBytes, events, mustFiles, w ? w.ts : 0);
    dispatches.push({
      ...(d.mode ? { mode: d.mode } : {}),   // #4：仅带标记的派单写 mode（无标记样本 JSON 零漂移）
      role: d.role,
      sessionId: picked.sessionId,
      tDispatch: new Date(d.tDispatch).toISOString(),
      tFirstWrite: w ? new Date(w.ts).toISOString() : null,
      loadMin,
      loadMinRaw: loadMinRaw,          // N2：原始装载段（未扣离机），与 loadMin 区分
      deductedMin,
      readsBefore: w ? w.readsBefore : 0,
      turnsBefore: w ? w.turnsBefore : 0,
      noWrite: !w,
      isSessionFirst: !!picked.isFirst,          // 口径①：此前无 turn/start｜tool/call｜assistant/message
      isSplicedFirst: isSplicedFirst,            // 口径②：该会话首个派单（挂 spliced 测量）
      loadMinSpliced: isSplicedFirst && sp ? sp.loadMin : null,
      readRate: rr.ratio,
      readRateFiles: rr.files,
      readRateActual: rr.actualRatio,
      readRateActualFiles: rr.actualFiles,
      mustReadBytes: mustBytes,
    });
  }
  if (!dispatches.length) {
    process.stderr.write("no dispatches：窗口内没有可归因的派单\n");
    return 0;
  }
  // D-051①：开机窗口栏＝主控每次 spawn_teammate 派生的那个会话（首条 spliced → 首个写），
  // 与派单窗口（send_message→首个写）**分开报，不合并 n**
  const spawnWindows = [];
  const spawns = spawnCalls(leadEvents);
  const children = sessions
    .filter((s) => !s.events.some((e) => e.type === "tool/call" && /spawn_teammate/.test((e.data && e.data.name) || "")) && s.events !== leadEvents)
    .map((s) => ({ ...s, firstAt: s.events[0].time }))
    .filter((s) => !s.events.some((e) => e.type === "tool/call" && (e.data && e.data.name) === "spawn_teammate"));
  for (const sp of spawns) {
    // 就近配对：spawn 之后最早开始的子会话（10′ 内），一会话只配一次
    let best = null;
    let bestGap = Infinity;
    for (const c of children) {
      if (c.used) continue;
      // 配对分数：该会话里「离派单时刻最近的 spliced」的时差；无 spliced 则退回首事件时差
      let score = Math.abs(c.firstAt - sp.time);
      for (const e of c.events) {
        if (e.type !== "agent/inbox/spliced") continue;
        const g = Math.abs(e.time - sp.time);
        if (g < score) score = g;
      }
      if (score > 10 * 60000) continue;
      if (score < bestGap) { bestGap = score; best = c; }
    }
    const role = sp.name;
    if (opts.role && role !== opts.role) continue;
    if (!best) { spawnWindows.push({ role, sessionId: "", loadMin: null, loadMinRaw: null, deductedMin: 0, noWrite: true }); continue; }
    best.used = true;
    { const s = best;
      const sw = spawnWindowFrom(s.events, sp.time);
      if (!sw) { spawnWindows.push({ role, sessionId: s.sessionId, loadMin: null, loadMinRaw: null, deductedMin: 0, noWrite: true }); continue; }
      let m = sw.loadMin;
      let ded = 0;
      if (opts.deduct) {
        const gaps = [];
        for (let i = 1; i < s.events.length; i++) {
          const a = s.events[i - 1].time; const b = s.events[i].time;
          if (a >= sw.spawnAt && b <= sw.ts) gaps.push((b - a) / 60000);
        }
        const r2 = applyOffline(sw.loadMin, gaps);
        m = r2.loadMin; ded = r2.deductedMin;
      }
      spawnWindows.push({ role, sessionId: s.sessionId, loadMin: +m.toFixed(2), loadMinRaw: sw.loadMin, deductedMin: ded, noWrite: false });
    }
  }
  // 变更 #3（#3-D2.5/#3-D2.7）：W1 装载窗 / W2 会话窗（新列 w2R1）/ 会话级实读率 + 判定。
  // 口径恒定：起点＝该会话 spliced 时刻；无 spliced 的会话整行跳过（不是 0，也不是 8h）。
  const roleOfSession = new Map(sessions.map((s) => [s.sessionId, attributeRole(s.events, !s.events.some((e) => e.type === "subagent/descriptor"))]));
  const bytesOf = (rel) => { try { return fs.statSync(path.join(TOOL_ROOT, rel)).size; } catch { return 0; } };
  const DERIVED_ROLES = new Set(Object.keys(LABEL_PREFIX));   // D-066：spawn 派生角色＝五个队友，lead 不入 derived 判定列
  const w1 = [];
  const w2R1 = [];
  const readRateSession = [];
  for (const s of sessions) {
    const role = roleOfSession.get(s.sessionId);
    if (!role) continue;
    if (opts.role && role !== opts.role) continue;
    const mustFiles = opts.mustRead[role] || [];
    if (!mustFiles.length) continue;                       // 无必读集（未知角色）不进任何分母
    const sp = s.events.find((e) => e.type === "agent/inbox/spliced");
    if (!sp) continue;
    const rw = readWindow(s.events, sp.time, mustFiles);
    const targetS = w1TargetS(rw.n);
    // 判定序不可交换（#3-D1.4）：先覆盖，再时间；noWrite 不进统计
    const verdict = rw.noWrite ? "noWrite" : (rw.covered < rw.n ? "fail" : (rw.w1S <= targetS ? "pass" : "fail"));
    w1.push({ sessionId: s.sessionId, role, n: rw.n, targetS, covered: rw.covered, missing: rw.missing, w1S: rw.w1S, lastHitS: rw.lastHitS, rawMin: rw.w2RawMin, w2LoadMin: rw.w2LoadMin, capped: rw.capped, noWrite: rw.noWrite, verdict });
    w2R1.push({ sessionId: s.sessionId, role, rawMin: rw.w2RawMin, w2LoadMin: rw.w2LoadMin, capped: rw.capped, noWrite: rw.noWrite });
    readRateSession.push({ sessionId: s.sessionId, role, ...sessionReadRate(s.events, sp.time, mustFiles, bytesOf) });
  }
  const summary = summarize(dispatches);
  summary.spawnWindows = { ...subsetStat(spawnWindows, "loadMin"), calls: spawnWindows.length, noWrite: spawnWindows.filter((x) => x.noWrite).length, items: spawnWindows };
  const w2Derived = w2R1.filter((x) => DERIVED_ROLES.has(x.role));   // D-066：全部派生角色行（不含 lead）
  const criterion = buildCriterion(w1, w2R1, w2Derived, readRateSession, summary.spawnWindows);
  // 变更 #4（#4-D5.1／#4-D4.5）：mode 识别 + J2 分母规则 + J5.leadHandsOn（只报数，不参与判定）
  // j2Denominator＝该形态**实际参与段数**：slow→5、fast-n2→2、fast-n1→1（D-087）；混合标记不给分母、不判。
  // D-097：样本完整性一致性——带标记的派单必须与「有接收方会话」的派单一一对应；
  // 不匹配（含全无接收方会话）→ sample=incomplete 且**拒判 J2**，不许回落 slow（假绿比假红危险）。
  const markedDs = dispatches.filter((d) => d.mode);
  const withSession = dispatches.filter((d) => d.sessionId);
  const modes = markedDs.map((d) => d.mode);
  const mode = markedDs.length === 0 ? "slow" : (new Set(modes).size === 1 ? modes[0] : "mixed");
  const j2Mismatch = markedDs.length > 0 && (markedDs.length !== dispatches.length || markedDs.some((d) => !d.sessionId));
  const j2Denominator = j2Mismatch ? null
    : mode === "slow" ? 5 : mode === "fast-n2" ? 2 : mode === "fast-n1" ? 1 : null;
  const j2n = dispatches.length;
  const j2value = j2Denominator === null ? null : +((j2n / j2Denominator).toFixed(2));
  criterion.j2 = {
    n: j2n,
    j2Denominator,
    value: j2value,
    verdict: j2Denominator === null && j2Mismatch
      ? `不判（样本不完整：标记派单 ${markedDs.length} 条／派单 ${j2n} 条／接收方会话 ${withSession.length} 条）`
      : j2value === null ? "不判（混合标记：须按 mode 分栏）" : (j2value <= 1.0 ? "达标" : "未达标"),
    ...(j2Mismatch ? { incomplete: true } : {}),
  };
  criterion.j5 = {
    overheadMin: null,
    leadHandsOn: opts.leadHandsOn,
    verdict: "未标定",
    note: opts.leadHandsOn === null ? "未报" : "只报数·不参与判定（D-089）",
  };
  const sample = opts.sampleLabel === null ? null : {
    kind: /合成/.test(opts.sampleLabel) ? "synthetic" : "real",
    label: opts.sampleLabel,
    ...(j2Mismatch ? { status: "incomplete", reason: `标记派单 ${markedDs.length} 条／派单 ${j2n} 条／接收方会话 ${withSession.length} 条` } : { status: "complete" }),
  };
  if (opts.json) {
    const out = {
      generatedAt: new Date().toISOString(),
      window: { since: opts.since === null ? null : new Date(opts.since).toISOString(), until: opts.until === null ? null : new Date(opts.until).toISOString() },
      dispatches,
      byRole: summary.byRole,
      overall: summary.overall,
      // 两栏分开报（D-051①）：开机窗口 / 派单窗口
      spawnWindows: { ...subsetStat(spawnWindows, "loadMin"), calls: spawnWindows.length, noWrite: spawnWindows.filter((x) => x.noWrite).length, items: spawnWindows },
      dispatchWindows: summary.overall,
      excluded: summary.excluded,
      // 变更 #3 新增块（旧键零变化，只增不改）
      w1,
      w2R1: { all: w2R1, derived: w2Derived },   // D-066：两列并列（判定读 derived）
      readRateSession,
      criterion,
      // 变更 #4 新增块（旧键零变化，只增不改）
      mode,
      sample,
    };
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } else if (opts.judge) {
    process.stdout.write(renderJudge(criterion, w1, { mode, sample }) + "\n");
  } else {
    process.stdout.write(renderTable(summary, dispatches) + "\n");
  }
  return 0;
}

// 直接执行时才跑主流程（被 import 时不执行），便于单测
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`内部错误：${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  }
}
