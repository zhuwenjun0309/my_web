#!/usr/bin/env node
// fin-report.mjs —— 会话财报：把端到端墙钟拆成「AI 运行／交接等待／用户确认等待」三段，
// 并给出交接间隙统计（n／均值／中位／p90 ＋ 逐条起止时间戳），供 qa 对 session.v4.jsonl.zstd 逐条复算。
// 用法: fin-report.mjs <会话目录|会话根|session*.jsonl[.zstd]> [--json] [--since=<ISO>] [--until=<ISO>]
// 口径（需求变更说明 §4 验收主判据；详设 §一「基线锚」同一口径）：
//   AI 运行   ＝ turn/start → turn/end 的累计时长；
//   交接等待  ＝ 上一轮 turn/end → 非 user 来源的下一轮 turn/start；
//   用户确认  ＝ 上一轮 turn/end → 真人 user 来源的下一轮 turn/start。
//   统计样本沿用主控基线口径：非 user 来源且 0 < 间隙 < 6h（即 n=224 那一版）。
//   --since/--until 只按 turn/start 过滤轮次（日期形同当日 00:00），跨窗口的轮不切分；
//   三段之和与墙钟严格相等；差额字段设计上恒为 0（三段＋用户确认已全量切分），保留只为对账时显式显示 0。
// 退出码: 0=成功  1=数据源/解压/解析失败（含空目录、全帧坏、全会话无配对轮）  2=参数错误
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const TOOL = "fin-report";
const VERSION = "1.0.0";
/** 多帧 zstd 帧头 magic（0x28 0xB5 0x2F 0xFD）；逐帧切分是防「只解首帧静默截断」的唯一手段 */
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const HOUR_MS = 3600 * 1000;
/** 交接统计的离群/负值过滤上界：≥6h 视为会话挂起或跨天残留，不计入交接样本（基线口径） */
const MAX_HANDOFF_MS = 6 * HOUR_MS;
/** 判定「本轮由谁触发」的回看/前瞻窗口（毫秒），与主控基线脚本一致 */
const KIND_WINDOW_BEFORE_MS = 5000;
const KIND_WINDOW_AFTER_MS = 30000;
/** 会话日志文件名：session*.jsonl 或 session*.jsonl.zstd */
const SESSION_FILE_RE = /^session.*\.jsonl(\.zstd)?$/;
/** 递归找会话目录的最大深度：会话根→项目目录→会话目录 共 3 层够用，防误扫整盘 */
const MAX_SCAN_DEPTH = 3;

/** 参数错误：由 main 统一捕获后 exit 2，避免把用法错当成数据处理失败 */
class UsageError extends Error {}

/** 把分钟数收敛到 3 位小数，防浮点尾数污染 JSON 与逐条对拍 */
function roundMin(ms) {
  return Math.round((ms / 60000) * 1000) / 1000;
}

/** 把毫秒时间戳格式化成 UTC ISO 串（财报要给人看，qa 要对 zstd 里的原始 time） */
function toIso(ms) {
  return new Date(ms).toISOString();
}

/** 校验 <ISO>：接受 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM[:SS[.sss]][Z|+08:00]；形状合法但 Date 解析为 NaN 的一律拒收 */
function parseIsoArg(flag, value) {
  if (!value) throw new UsageError(`${flag} 需要一个 ISO 时间（如 2026-12-01 或 2026-12-01T09:30:00）`);
  const shape = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  if (!shape.test(value)) throw new UsageError(`${flag} 不是合法 ISO 时间: ${value}`);
  // Q2：V8 会把 2026-02-30 归一成 3/2，须先做月日范围校验再交给 Date
  const [, y, mo, d] = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const month = Number(mo), day = Number(d);
  const daysIn = new Date(Number(y), month, 0).getDate();
  if (month < 1 || month > 12 || day < 1 || day > daysIn) throw new UsageError(`${flag} 月/日超范围: ${value}`);
  const ms = new Date(value.length === 10 ? `${value}T00:00:00` : value).getTime();
  if (!Number.isFinite(ms)) throw new UsageError(`${flag} 不是合法 ISO 时间: ${value}`);
  return ms;
}

/** 解析命令行：一个位置参数（数据源）＋ --json／--since／--until；未知参数与缺参一律 UsageError（exit 2） */
function parseArgs(argv) {
  const out = { target: "", json: false, since: null, until: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      out.json = true;
      continue;
    }
    if (/^--(since|until)(=|$)/.test(arg)) {
      const eq = arg.indexOf("=");
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      const ms = parseIsoArg(flag, value);
      if (flag === "--since") out.since = ms;
      else out.until = ms;
      continue;
    }
    if (arg.startsWith("--")) throw new UsageError(`未知参数: ${arg}`);
    positional.push(arg);
  }
  if (positional.length !== 1 || !positional[0]) {
    throw new UsageError("需要且只接受一个数据源参数：<会话目录|会话根|session*.jsonl[.zstd]>");
  }
  out.target = positional[0];
  if (Number.isFinite(out.since) && Number.isFinite(out.until) && out.since > out.until) throw new UsageError("--since 晚于 --until，时间窗为空");
  return out;
}

/** 读 zstd 帧头声明的解压后长度（Content_Size）；帧头字段缺失/越界返回 null（此时退回空串判定） */
function frameContentSize(slice) {
  if (slice.length < 6) return null;
  const fhd = slice[4];
  const fcsFlag = fhd >> 6;
  const single = (fhd >> 5) & 1;
  const pos = 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3];
  try {
    if (fcsFlag === 0) return single ? slice.readUInt8(pos) : null;
    if (fcsFlag === 1) return slice.readUInt16LE(pos) + 256;
    if (fcsFlag === 2) return slice.readUInt32LE(pos);
    const big = slice.readBigUInt64LE(pos);
    return big > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(big);
  } catch {
    return null; // 帧头被截断：交给下面的长度比对判坏帧
  }
}

/** 解压多帧 zstd：按 magic 逐帧切分再逐帧解；坏帧只计数不外抛（截断帧必须留下痕迹，不许静默返回半截文本） */
function zstdDecompressAll(buf) {
  if (typeof zlib.zstdDecompressSync !== "function") {
    throw new Error("当前 node 缺少 zlib.zstdDecompressSync（需 node ≥ 23.10），无法解 zstd 会话日志");
  }
  const cuts = [];
  let at = buf.indexOf(MAGIC);
  while (at !== -1) {
    cuts.push(at);
    at = buf.indexOf(MAGIC, at + MAGIC.length);
  }
  if (cuts.length === 0) throw new Error("找不到 zstd 帧（magic 28 B5 2F FD 缺失）——不是 zstd 文件或首帧已损坏");
  const parts = [];
  let badFrames = 0;
  for (let k = 0; k < cuts.length; k++) {
    const slice = buf.subarray(cuts[k], cuts[k + 1] ?? buf.length);
    const declared = frameContentSize(slice);
    let out = null;
    try {
      out = zlib.zstdDecompressSync(slice);
    } catch {
      out = null; // 解压器直接抛错：坏帧
    }
    // node 的 zstd 对截断帧会「返回空 buffer 且不抛错」，故必须与帧头声明的 Content_Size 比对，
    // 否则半截日志会被当成完整日志静默吃下（多帧场景下这是最隐蔽的失真来源）。
    const truncated = (declared !== null && out !== null && out.length !== declared)
      || (out === null)
      || (out.length === 0 && declared !== 0);
    if (truncated) {
      badFrames += 1;
      continue;
    }
    parts.push(out.toString("utf8"));
  }
  return { text: parts.join(""), frames: cuts.length, badFrames };
}

/** 递归收集「含会话日志的目录」；命中即停，避免同一会话的多层目录被重复计数 */
function walkForGroups(dir, depth, groups) {
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return; // 无权限/已消失的子目录：跳过，不中断整体扫描
  }
  const files = names.filter((n) => SESSION_FILE_RE.test(n)).map((n) => path.join(dir, n));
  if (files.length > 0) {
    groups.push({ dir, files });
    return;
  }
  if (depth >= MAX_SCAN_DEPTH) return;
  for (const name of names) {
    const child = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(child);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walkForGroups(child, depth + 1, groups);
  }
}

/** 解析数据源为会话分组：文件→单组；目录→自身或下层命中；一个目录＝一个会话（同目录多文件按名序拼接） */
function resolveGroups(target) {
  const abs = path.resolve(target);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`数据源不存在: ${abs}`);
  }
  if (stat.isFile()) {
    if (!/\.jsonl(\.zstd)?$/.test(abs)) throw new Error(`文件不是会话日志（需 *.jsonl 或 *.jsonl.zstd）: ${abs}`);
    return { root: abs, groups: [{ dir: path.dirname(abs), files: [abs] }] };
  }
  if (!stat.isDirectory()) throw new Error(`数据源既不是文件也不是目录: ${abs}`);
  const groups = [];
  walkForGroups(abs, 0, groups);
  if (groups.length === 0) throw new Error(`数据源为空: ${abs} 下没有 session*.jsonl[.zstd] 会话日志`);
  return { root: abs, groups };
}

/** 读并解析一个会话目录：多帧解压→逐行 JSON；坏帧/坏行只计数并返回，由上层决定 rc */
function readSessionRecords(group) {
  const records = [];
  let frames = 0;
  let badFrames = 0;
  let badLines = 0;
  let bytes = 0;
  for (const file of group.files) {
    const buf = fs.readFileSync(file);
    bytes += buf.length;
    let text = "";
    if (file.endsWith(".zstd")) {
      const unpacked = zstdDecompressAll(buf);
      text = unpacked.text;
      frames += unpacked.frames;
      badFrames += unpacked.badFrames;
    } else {
      text = buf.toString("utf8");
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        badLines += 1; // 非法 JSON 行：跳过并计数（财报不能因为一行坏数据整体失真）
      }
    }
  }
  return { records, frames, badFrames, badLines, bytes };
}

/** 复刻基线口径：取该轮开始时刻附近的首条 user/message 判定来源（无则 unknown）；窗口固定，不做启发式猜测 */
function detectTurnKind(records, startMs) {
  for (const rec of records) {
    if (rec.type !== "user/message" || !Number.isFinite(rec.time)) continue;
    if (rec.time < startMs - KIND_WINDOW_BEFORE_MS || rec.time > startMs + KIND_WINDOW_AFTER_MS) continue;
    return rec.data?.source?.kind ?? "unknown";
  }
  return "unknown";
}

/** 按文件顺序配对 turn/start 与 turn/end，产出轮表；配对不上的轮直接丢弃（半截轮不能算进任何一段） */
function buildTurns(records) {
  const endByTurn = new Map();
  for (const rec of records) {
    if (rec.type === "turn/end" && rec.data && Number.isFinite(rec.time)) endByTurn.set(rec.data.turn, rec.time);
  }
  const turns = [];
  for (const rec of records) {
    if (rec.type !== "turn/start" || !rec.data || !Number.isFinite(rec.time)) continue;
    const end = endByTurn.get(rec.data.turn);
    if (!Number.isFinite(end)) continue;
    turns.push({ turn: rec.data.turn, start: rec.time, end, kind: detectTurnKind(records, rec.time) });
  }
  return turns;
}

/** 把相邻轮之间的空档一分为二：真人数 last 轮后到本轮开始＝用户确认等待；其余＝交接等待（含主控自身轮次） */
function splitGaps(turns) {
  const handoff = [];
  const userWait = [];
  for (let i = 1; i < turns.length; i++) {
    const prev = turns[i - 1];
    const cur = turns[i];
    const ms = cur.start - prev.end;
    const item = {
      fromTurn: prev.turn,
      toTurn: cur.turn,
      fromMs: prev.end,
      toMs: cur.start,
      from: toIso(prev.end),
      to: toIso(cur.start),
      min: roundMin(ms),
    };
    if (cur.kind === "user") userWait.push({ ...item, ms });
    else handoff.push({ ...item, ms });
  }
  return { handoff, userWait };
}

/** 分位数取「下位」定义 sorted[floor((n-1)p)]，与基线脚本逐位对齐（p90 不再插值） */
function quantileMin(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return roundMin(sorted[Math.floor((sorted.length - 1) * p)]);
}

/** 交接统计：只用基线样本（非 user 且 0<g<6h）；n=0 时四格置空而不是伪造成 0′ */
function summarizeHandoff(items) {
  const sample = items.filter((it) => it.ms > 0 && it.ms < MAX_HANDOFF_MS);
  if (sample.length === 0) return { n: 0, mean: null, median: null, p90: null, items: [] };
  const msList = sample.map((it) => it.ms);
  const meanMs = msList.reduce((a, b) => a + b, 0) / msList.length;
  return {
    n: sample.length,
    mean: roundMin(meanMs),
    median: quantileMin(msList, 0.5),
    p90: quantileMin(msList, 0.9),
    items: sample.map((it) => ({
      session: it.session, fromTurn: it.fromTurn, toTurn: it.toTurn,
      from: it.from, to: it.to,
      fromMs: it.fromMs, toMs: it.toMs, min: it.min,
    })),
  };
}

/** 单会话分析：轮表→三段时长＋空档清单；坏帧/坏行在此转成人可读告警（不吞、不静默） */
function analyzeGroup(group, args) {
  const loaded = readSessionRecords(group);
  const session = path.basename(group.dir);
  const warnings = [];
  if (loaded.badFrames > 0) {
    warnings.push(`${session}: ${loaded.badFrames}/${loaded.frames} 个 zstd 帧解压失败（截断或损坏），该帧内容已跳过`);
  }
  if (loaded.badLines > 0) warnings.push(`${session}: ${loaded.badLines} 行非法 JSON，已跳过`);
  const allTurns = buildTurns(loaded.records);
  const hasSince = Number.isFinite(args.since);   // N4：ms=0（1970-01-01）也是合法窗口起点，不能用真值判定
  const hasUntil = Number.isFinite(args.until);
  const turns = allTurns.filter((t) => (!hasSince || t.start >= args.since) && (!hasUntil || t.start <= args.until));
  const firstUser = loaded.records.find((r) => r.type === "user/message" && r.data?.source?.kind === "user");
  if (turns.length === 0) {
    return {
      session, dir: group.dir, turns: 0, aiMin: 0, handoffMin: 0, userWaitMin: 0, wallMin: 0,
      aiMs: 0, handoffMs: 0, userWaitMs: 0, wallMs: 0,
      startedAt: null, endedAt: null, firstUserAt: firstUser ? toIso(firstUser.time) : null,
      handoffItems: [], userWaitItems: [], frames: loaded.frames, badFrames: loaded.badFrames,
      badLines: loaded.badLines, bytes: loaded.bytes, warnings,
    };
  }
  const aiMs = turns.reduce((sum, t) => sum + (t.end - t.start), 0);
  const gaps = splitGaps(turns);
  const handoffMs = gaps.handoff.reduce((sum, g) => sum + g.ms, 0);
  const userWaitMs = gaps.userWait.reduce((sum, g) => sum + g.ms, 0);
  const first = turns[0];
  const last = turns[turns.length - 1];
  return {
    session, dir: group.dir, turns: turns.length,
    aiMin: roundMin(aiMs), handoffMin: roundMin(handoffMs), userWaitMin: roundMin(userWaitMs),
    wallMin: roundMin(last.end - first.start),
    aiMs, handoffMs, userWaitMs, wallMs: last.end - first.start,
    startedAt: toIso(first.start), endedAt: toIso(last.end),
    firstUserAt: firstUser ? toIso(firstUser.time) : null,
    handoffItems: gaps.handoff.map((g) => ({ ...g, session })),
    userWaitItems: gaps.userWait.map((g) => ({ ...g, session })),
    frames: loaded.frames, badFrames: loaded.badFrames, badLines: loaded.badLines, bytes: loaded.bytes,
    warnings,
  };
}

/** 汇总：逐会话三段相加，交接样本跨会话合并统计；差额一并算出（正常应≈0，非 0 说明有轮重叠） */
function aggregate(rows) {
  const ms = { ai: 0, handoff: 0, userWait: 0, wall: 0 };
  const handoffAll = [];
  const userWaitAll = [];
  let turns = 0;
  for (const row of rows) {
    turns += row.turns;
    ms.ai += row.aiMs;
    ms.handoff += row.handoffMs;
    ms.userWait += row.userWaitMs;
    ms.wall += row.wallMs;
    handoffAll.push(...row.handoffItems);
    userWaitAll.push(...row.userWaitItems);
  }
  // 三段与墙钟都在原始毫秒上求差，最后才各自收敛到 3 位小数：差额只反映真实重叠，不掺入逐会话取整误差
  const totals = {
    sessions: rows.length, turns,
    aiMin: roundMin(ms.ai), handoffMin: roundMin(ms.handoff), userWaitMin: roundMin(ms.userWait), wallMin: roundMin(ms.wall),
    unattributedMin: roundMin(ms.wall - ms.ai - ms.handoff - ms.userWait),
  };
  return { totals, handoff: summarizeHandoff(handoffAll), userWaitItems: userWaitAll };
}

/** 人读输出：三段表＋交接统计一行（与主控基线同格式，便于直接目视对拍）＋最长的几条明细 */
function printHuman(result) {
  const pct = (v) => (result.totals.wallMin > 0 ? ((v / result.totals.wallMin) * 100).toFixed(1) : "0.0");
  const f = (v) => `${v.toFixed(1)}′`;
  console.log(`数据源: ${result.source}`);
  console.log(`会话 ${result.totals.sessions} 个 ｜ 完成轮 ${result.totals.turns} 个 ｜ 帧 ${result.meta.frames}（坏帧 ${result.meta.badFrames}）｜ 非法行 ${result.meta.badLines} ｜ ${(result.meta.bytes / 1048576).toFixed(1)} MiB`);
  for (const w of result.warnings) console.log(`⚠ WARN ${w}`);
  console.log("端到端财报（三段＋差额＝墙钟）:");
  console.log(`  墙钟合计   ${f(result.totals.wallMin)}`);
  console.log(`  AI 运行    ${f(result.totals.aiMin)}  (${pct(result.totals.aiMin)}%)`);
  console.log(`  交接等待   ${f(result.totals.handoffMin)}  (${pct(result.totals.handoffMin)}%)`);
  console.log(`  用户确认   ${f(result.totals.userWaitMin)}  (${pct(result.totals.userWaitMin)}%)`);
  console.log(`  未归类差额 ${f(result.totals.unattributedMin)}`);
  const h = result.handoff;
  if (h.n === 0) console.log("交接统计: 样本 0 个（无符合口径的交接间隙）");
  else console.log(`交接统计: 样本 ${h.n} 个 ｜ 均值 ${f(h.mean)} ｜ 中位 ${f(h.median)} ｜ p90 ${f(h.p90)}`);
  const longest = [...h.items].sort((a, b) => b.min - a.min).slice(0, 10);
  if (longest.length > 0) {
    console.log("最长 10 条交接（起 → 止，分钟）:");
    for (const it of longest) console.log(`  ${it.session}  ${it.from} → ${it.to}  ${it.min.toFixed(1)}′`);
  }
  console.log("逐会话明细:");
  for (const row of result.sessions) {
    console.log(`  ${row.session}  轮=${row.turns}  墙钟=${f(row.wallMin)}  AI=${f(row.aiMin)}  交接=${f(row.handoffMin)}  用户=${f(row.userWaitMin)}`);
  }
}

/** 组装最终结果对象：三段合计＋交接统计＋逐会话明细＋meta（坏帧/坏行/字节/跳过会话计入 meta 供 qa 核验数据完整性） */
function buildResult(resolved, rows, args) {
  const usable = rows.filter((row) => row.turns > 0);
  const summary = aggregate(usable);
  const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
  return {
    tool: TOOL, version: VERSION, source: resolved.root,
    since: Number.isFinite(args.since) ? toIso(args.since) : "all", until: Number.isFinite(args.until) ? toIso(args.until) : "all",
    totals: summary.totals,
    handoff: summary.handoff,
    userWait: { items: summary.userWaitItems },
    sessions: usable,
    meta: {
      frames: sum("frames"), badFrames: sum("badFrames"), badLines: sum("badLines"),
      bytes: sum("bytes"), skippedSessions: rows.length - usable.length,
    },
    warnings: rows.flatMap((row) => row.warnings),
  };
}

/** 入口：参数错 exit 2；数据源/解压/解析错 exit 1；坏帧/坏行照常出数但退 1；纯净数据退 0（告警必打 stderr） */
function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n用法: fin-report.mjs <会话目录|会话根|session*.jsonl[.zstd]> [--json] [--since=<ISO>] [--until=<ISO>]\n`);
    process.exit(2);
  }
  let resolved;
  let rows;
  try {
    resolved = resolveGroups(args.target);
    rows = resolved.groups.map((group) => analyzeGroup(group, args));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  const result = buildResult(resolved, rows, args);
  const badFrames = result.meta.badFrames;
  const badLines = result.meta.badLines;
  if (result.sessions.length === 0) {
    process.stderr.write(`没有可用的 turn/start→turn/end 配对轮（数据源 ${resolved.root}，会话 ${rows.length} 个）；` +
      `坏帧 ${badFrames} 个、非法行 ${badLines} 行\n`);
    process.exit(1);
  }
  // N3：人类模式已由 printHuman 打到 stdout，此处只为 --json 模式补一份 stderr（避免同一批 warning 打两遍）
  if (args.json) for (const w of result.warnings) process.stderr.write(`⚠ WARN ${w}\n`);
  if (args.json) console.log(JSON.stringify(result));
  else printHuman(result);
  if (badFrames > 0 || badLines > 0) {
    process.stderr.write(`数据不完整（坏帧 ${badFrames} 个、非法行 ${badLines} 行），已给出部分结果，退出码 1\n`);
    process.exit(1);
  }
}

main();
