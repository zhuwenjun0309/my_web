#!/usr/bin/env node
/**
 * gate-check.mjs —— 交付门检查（agentteam-next v2，单仓形态）
 * 用法：node agentteam-next/tools/gate-check.mjs <项目根> [--json] [--summary]
 * 退出码：0 可交付 / 1 有 FAIL / 2 仅有 WARN 或参数错
 * 查什么（详设 §4.3，回答「这个变更能不能收口交付」）：G0 已开机、G1 变更收口、
 *   G2 占位残留、G3 检查点自洽(降 W)、G4 交付物齐全、G5 记录索引、G6 工作区固化、
 *   G7 selfcheck 联检、G8 验收证据、G9 tmp 残留。
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { stripFencesAndQuotes, summarize, printHuman } from "./selfcheck.mjs";

const TOOL = "gate-check", VERSION = "1.0.0";
/** 根文档 7 件（G2 范围；START-HERE.md 是指南不是门禁件，不计入） */
const ROOT_DOC_SEVEN = ["README.md", "PROJECT.md", "CODING_STYLE.md", "DOC_CONVENTIONS.md",
  "RELEASE_CHECKLIST.md", "PITFALLS.md", "platform-facts.md"];
/** G4 交付物清单：需求侧三选一 + 固定三件 */
const DEMAND_DOCS = ["需求规格书.md", "需求变更说明.md", "问题分析报告.md"];
const FIXED_DOCS = ["架构设计.md", "详细设计.md", "测试报告.md"];
/** G1 未收口状态词：命中即 F */
const OPEN_STATE_RE = /待确认|待用户|进行中|未完成/;
/** G 项设计级别（详设 §4.3 表格列）；G6/G7 为 F/W 混合，按最高设计级别记 F */
const SEVERITY = {
  G0: "F", G1: "F", G2: "F", G3: "W", G4: "F", G5: "W", G6: "F", G7: "F", G8: "F", G9: "W",
};

/** 参数错误：缺 root、未知参数 —— 一律 exit 2 */
class UsageError extends Error {}

/** 解析命令行参数 -> {root, json, summaryOnly}；不合法抛 UsageError */
function parseArgs(argv) {
  const positional = argv.filter((a) => !a.startsWith("--"));
  if (positional.length !== 1 || !positional[0]) throw new UsageError("缺少必需参数 <项目根>（且只接受一个）");
  const unknown = argv.filter((a) => a.startsWith("--") && a !== "--json" && a !== "--summary");
  if (unknown.length) throw new UsageError(`不认识的参数：${unknown.join(" ")}`);
  const json = argv.includes("--json"), summaryOnly = argv.includes("--summary");
  return { root: positional[0], json, summaryOnly };
}

/** 布局解析：root -> {root, fw, hasFw}；fw = <root>/agentteam-next */
function resolveLayout(root) {
  const absRoot = resolve(root);
  const fw = join(absRoot, "agentteam-next");
  return { root: absRoot, fw, hasFw: existsSync(fw) };
}

/** 读 fw 下指定文档（根文档层），读不到返回 null */
function readRootDoc(fw, name) {
  const p = join(fw, name);
  if (!existsSync(p)) return null;
  try { return readFileSync(p, "utf8"); } catch { return null; }
}

/** 从 PROJECT §7 抽全部变更条目 -> [{n, line, block}]（block 到下一条变更头或文末） */
function listChangeEntries(projText) {
  const out = [];
  const heads = [...projText.matchAll(/^### 变更 #(\d+)：(.*)$/gm)];
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index;
    const end = i + 1 < heads.length ? heads[i + 1].index : projText.length;
    out.push({ n: Number(heads[i][1]), line: heads[i][0], block: projText.slice(start, end) });
  }
  return out;
}

/** 检查点矛盾核心（S7/G3 同判据）：「正在做:变更 #N」与该条变更状态矛盾则返回描述，否则 null */
function checkpointConflict(projText) {
  const cp = projText.match(/正在做[:：]\s*变更\s*#\s*(\d+)/);
  if (!cp) return null;
  const entry = listChangeEntries(projText).find((e) => e.n === Number(cp[1]));
  if (!entry) return `检查点「正在做:变更 #${cp[1]}」，但 §7 里没有这条`;
  if (/已交付|已验收|已收口|已完成|验收通过/.test(entry.block)) {
    return `变更 #${cp[1]} 已交付/收口，但检查点仍写「正在做」`;
  }
  return null;
}

const results = [];
/** 登记一条门检查结果 */
function add(status, id, name, note) {
  results.push({ id, name, severity: SEVERITY[id] || "F", status, note: note || "" });
}

/** G0 已开机：PROJECT.md 无 {{TODO}} 且 §7 ≥1 变更（未开机/未安装 → F） */
function checkG0(ctx, projText) {
  if (!ctx.hasFw) { add("FAIL", "G0", "已开机", "agentteam-next/ 不存在 —— 未安装，先走 START-HERE §一"); return; }
  const unbooted = !projText || /\{\{TODO:[a-z0-9-]+\}\}/.test(projText) || !/^### 变更 #\d+：.+/m.test(projText);
  if (unbooted) {
    add("FAIL", "G0", "已开机", "未开机（PROJECT.md 有 {{TODO}} 或 §7 无变更）—— 先走 START-HERE 开机五步");
  } else {
    add("PASS", "G0", "已开机", "PROJECT.md 已开机且 §7 有变更记录");
  }
}

/** G1 变更收口：最新变更行格式 `### 变更 #N：<标题>（<日期>）` 且状态字段不含未收口词 */
function checkG1(ctx, projText) {
  const entries = projText ? listChangeEntries(projText) : [];
  if (!entries.length) { add("SKIP", "G1", "变更收口", "无变更记录可核（未开机，G0 已另判）"); return; }
  const latest = entries[entries.length - 1];
  // ① 行格式：标题非空 + （YYYY-MM-DD）日期括号
  if (!/^### 变更 #\d+：\S.*（\d{4}-\d{2}-\d{2}）\s*$/.test(latest.line)) {
    add("FAIL", "G1", "变更收口", `最新变更行格式不符：应为 \`### 变更 #N：<标题>（<日期>）\`，实为「${latest.line}」`);
    return;
  }
  // ② 状态字段：块内「状态：xxx」含未收口词 → F（设计字面判据；缺状态行不算违规）
  const state = latest.block.match(/状态[:：]\s*(.+)/);
  if (state && OPEN_STATE_RE.test(state[1])) {
    add("FAIL", "G1", "变更收口", `变更 #${latest.n} 状态为「${state[1].trim().slice(0, 20)}」—— 未收口不得交付`);
    return;
  }
  add("PASS", "G1", "变更收口", `变更 #${latest.n} 行格式与收口状态合规`);
}

/** G2 占位残留：根文档 7 件无 {{TODO:}}（围栏/引用块豁免，同 S1） */
function checkG2(ctx) {
  const hits = [];
  for (const name of ROOT_DOC_SEVEN) {
    const t = readRootDoc(ctx.fw, name);
    if (!t) continue; // 文档层未落地时跳过该件（文档齐备性归 G4/B2 范围）
    for (const m of stripFencesAndQuotes(t).matchAll(/\{\{TODO:[a-z0-9-]+\}\}/g)) hits.push(`${name}: ${m[0]}`);
  }
  if (hits.length) add("FAIL", "G2", "占位残留", `${hits.length} 处 {{TODO:}} 残留：${hits.slice(0, 6).join("；")}`);
  else add("PASS", "G2", "占位残留", `根文档 ${ROOT_DOC_SEVEN.length} 件无占位残留`);
}

/** G3 检查点自洽：同 S7 判据，降为 W */
function checkG3(ctx, projText) {
  if (!projText) { add("SKIP", "G3", "检查点自洽", "无 PROJECT.md（未开机，G0 已另判）"); return; }
  const bad = checkpointConflict(projText);
  if (bad) add("WARN", "G3", "检查点自洽", `${bad} —— 交付前修正 §3 检查点`);
  else add("PASS", "G3", "检查点自洽", "检查点与 §7 状态一致");
}

/** G4 交付物齐全：deliverables/ 需求侧三选一 + 架构/详设/测试报告，均存在且 >0 字节 */
function checkG4(ctx) {
  const dir = join(ctx.fw, "workspace", "deliverables");
  const sizeOk = (name) => {
    const p = join(dir, name);
    if (!existsSync(p)) return false;
    try { return statSync(p).size > 0; } catch { return false; }
  };
  const missing = [];
  // 需求侧三选一：一件都没有才算缺（任一存在即满足）
  if (!DEMAND_DOCS.some(sizeOk)) missing.push(`需求侧三选一全缺（${DEMAND_DOCS.join(" / ")}）`);
  for (const name of FIXED_DOCS) if (!sizeOk(name)) missing.push(name);
  if (missing.length) add("FAIL", "G4", "交付物齐全", `workspace/deliverables/ 缺：${missing.join("；")}`);
  else add("PASS", "G4", "交付物齐全", "需求侧三选一 + 架构/详设/测试报告齐备且非空");
}

/** G5 记录索引：记录索引.md 存在且登记了最新变更 #N（缺文件/缺登记 → W） */
function checkG5(ctx, projText) {
  const entries = projText ? listChangeEntries(projText) : [];
  if (!entries.length) { add("SKIP", "G5", "记录索引", "无变更记录可登记（未开机）"); return; }
  const latestN = entries[entries.length - 1].n;
  const p = join(ctx.fw, "workspace", "deliverables", "记录索引.md");
  if (!existsSync(p)) {
    add("WARN", "G5", "记录索引", `workspace/deliverables/记录索引.md 缺失 —— 未登记变更 #${latestN}（DOC_CONVENTIONS §2.4）`);
    return;
  }
  let idxText = null;
  try {
    idxText = readFileSync(p, "utf8");
  } catch { /* 读失败不崩工具：按 G5 现有 W 级口径记条目（同缺文件/缺登记的处理惯例） */ }
  if (idxText === null) {
    add("WARN", "G5", "记录索引", "记录索引.md 存在但读取失败（权限/IO）—— 登记状态无法核验，请人工确认");
    return;
  }
  if (!new RegExp(`变更\\s*#${latestN}\\b`).test(idxText)) {
    add("WARN", "G5", "记录索引", `记录索引存在但未登记最新变更 #${latestN}`);
    return;
  }
  add("PASS", "G5", "记录索引", `记录索引已登记变更 #${latestN}`);
}

/** G6 工作区固化：非 git 仓 F；porcelain 非空且无 baseline/*.patch F，有 patch W */
function checkG6(ctx) {
  if (!existsSync(join(ctx.root, ".git"))) {
    add("FAIL", "G6", "工作区固化", `<${ctx.root}>/.git 不存在 —— 未建仓，变更无法以 commit 固化`);
    return;
  }
  const r = spawnSync("git", ["status", "--porcelain"], { cwd: ctx.root, encoding: "utf8" });
  if (r.error || r.status !== 0) {
    add("FAIL", "G6", "工作区固化", `git status 执行失败：${String(r.stderr || (r.error && r.error.message) || "").slice(0, 120)}`);
    return;
  }
  const lines = (r.stdout || "").trim().split("\n").filter(Boolean);
  if (!lines.length) { add("PASS", "G6", "工作区固化", "工作区干净，变更已固化"); return; }
  const hasPatch = lines.some((l) => /baseline\/.*\.patch/.test(l));
  if (hasPatch) {
    add("WARN", "G6", "工作区固化", `工作区有改动但已固化 baseline/*.patch（${lines.length} 行）—— 交付前确认补齐 commit`);
  } else {
    add("FAIL", "G6", "工作区固化", `工作区不干净且无 baseline/*.patch 固化（${lines.length} 行）：${lines.slice(0, 3).join(" / ")}`);
  }
}

/** G7 selfcheck 联检：child 跑 selfcheck --json，rc1→F / rc2→W / rc0→PASS */
function checkG7(ctx) {
  const sc = join(ctx.fw, "tools", "selfcheck.mjs");
  if (!existsSync(sc)) { add("FAIL", "G7", "selfcheck 联检", "tools/selfcheck.mjs 不存在 —— 工具层缺失"); return; }
  const r = spawnSync(process.execPath, [sc, ctx.root, "--json"], { encoding: "utf8", timeout: 120000 });
  if (r.error) { add("FAIL", "G7", "selfcheck 联检", `selfcheck 起不来：${r.error.message}`); return; }
  let counts = "";
  try {
    const j = JSON.parse(r.stdout);
    counts = `（fail=${j.summary.fail} warn=${j.summary.warn} pass=${j.summary.pass}）`;
  } catch { /* 人工模式输出，不解析 */ }
  if (r.status === 1) add("FAIL", "G7", "selfcheck 联检", `selfcheck rc=1 有 FAIL ${counts}`);
  else if (r.status === 2) add("WARN", "G7", "selfcheck 联检", `selfcheck rc=2 有 WARN ${counts}`);
  else if (r.status === 0) add("PASS", "G7", "selfcheck 联检", `selfcheck rc=0 通过 ${counts}`);
  else add("FAIL", "G7", "selfcheck 联检", `selfcheck 异常退出 rc=${r.status}：${String(r.stderr || "").slice(0, 120)}`);
}

/** G8 验收证据：每条变更的「验收证据」非空且非 待/无/我确认 开头 */
function checkG8(ctx, projText) {
  const entries = projText ? listChangeEntries(projText) : [];
  if (!entries.length) { add("SKIP", "G8", "验收证据", "无变更记录可核（未开机，G0 已另判）"); return; }
  const bad = [];
  for (const e of entries) {
    const m = e.block.match(/验收证据[:：]\s*(.*)/);
    if (!m || !m[1].trim()) { bad.push(`#${e.n} 验收证据缺失/为空`); continue; }
    if (/^(待|无|我确认)/.test(m[1].trim())) bad.push(`#${e.n} 验收证据=「${m[1].trim().slice(0, 16)}」`);
  }
  if (bad.length) add("FAIL", "G8", "验收证据", `${bad.length} 条不合格：${bad.slice(0, 5).join("；")}`);
  else add("PASS", "G8", "验收证据", `${entries.length} 条变更均有合格验收证据`);
}

/** G9 tmp 残留：/tmp/agentteam-<slug>/ 存在 → W（slug 与 cleanup-tmp.sh 同一规范化） */
function checkG9(ctx) {
  const slug = basename(ctx.root).replace(/[^A-Za-z0-9._-]/g, "_") || "_";
  const dir = `/tmp/agentteam-${slug}`;
  if (existsSync(dir)) add("WARN", "G9", "tmp 残留", `${dir} 存在 —— 可用 tools/cleanup-tmp.sh <slug> 清理`);
  else add("PASS", "G9", "tmp 残留", "无 /tmp/agentteam-* 残留");
}

/** 组装并输出结果 JSON（形状同 selfcheck，详设 §4.1） */
function buildJson(ctx) {
  return {
    tool: TOOL, version: VERSION, root: ctx.root, checks: results,
    summary: summarize(results), totalChecks: results.length,
  };
}

/** 主流程：解析 → 布局 → G0–G9 → 输出 → 退出码 */
export async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`✗ ${(e && e.message) || e}`);
    console.error("  合法用法：node gate-check.mjs <项目根> [--json] [--summary]");
    process.exit(2);
  }
  if (!existsSync(args.root) || !statSync(args.root).isDirectory()) {
    console.error(`✗ 项目根不存在或不是目录：${args.root}`);
    process.exit(2);
  }
  const ctx = resolveLayout(args.root);
  const projText = ctx.hasFw ? readRootDoc(ctx.fw, "PROJECT.md") : null;
  checkG0(ctx, projText);
  checkG1(ctx, projText);
  checkG2(ctx);
  checkG3(ctx, projText);
  checkG4(ctx);
  checkG5(ctx, projText);
  checkG6(ctx);
  checkG7(ctx);
  checkG8(ctx, projText);
  checkG9(ctx);
  // fw 缺失时后续门无从谈起：G1–G5/G7/G8 补 SKIP，避免假 PASS
  if (!ctx.hasFw) {
    for (const [id, name] of [["G1", "变更收口"], ["G2", "占位残留"], ["G3", "检查点自洽"],
      ["G4", "交付物齐全"], ["G5", "记录索引"], ["G7", "selfcheck 联检"], ["G8", "验收证据"]]) {
      if (!results.some((r) => r.id === id)) add("SKIP", id, name, "fw 不存在，该项无从检查");
    }
  }
  const data = buildJson(ctx);
  if (args.json) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  } else if (args.summaryOnly) {
    const s = data.summary;
    process.stdout.write(`${s.pass} PASS / ${s.warn} WARN / ${s.fail} FAIL / ${s.skip} SKIP\n`);
  } else {
    printHuman(results, data.summary.fail ? "交付门未过 —— 照提示逐条修，改完重跑。" : null);
  }
  process.exit(data.summary.fail ? 1 : data.summary.warn ? 2 : 0);
}

// 作为 CLI 直跑时执行 main；被 import 时不自动跑（可测性）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`✗ gate-check 内部错误：${(e && e.stack) || e}`);
    process.exit(1);
  });
}
