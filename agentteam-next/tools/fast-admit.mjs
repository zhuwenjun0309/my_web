#!/usr/bin/env node
/**
 * tools/fast-admit.mjs — 快轨准入判据 C1–C5 的可执行版本（变更 #4 施工）
 *
 * 真源：`详细设计.md`「## 变更 #4 详细设计」#4-D2（接口／伪代码／阈值），#4-D1.4（n1/n2 切分）。
 *
 * 用法：
 *   node tools/fast-admit.mjs <派单卡.md> [--baseline-tools <n>] [--declare-micro] [--json]
 *
 * 退出码（#4-D2.1，语义钉死）：
 *   0  准入（C1–C5 全真；再按 #4-D1.4 分 n1/n2）
 *   1  不准入（任一假：逐条打印假项＋实测值＋阈值）
 *   2  卡格式错（缺「本次允许新建/修改的文件名清单」节，或缺「预计改动行数」字段）
 *   3  无法判定（C4 需 tools/ 计数基线而调用方未给；不许猜 —— #4-D2.2）
 *
 * 五条判据（阈值一律照详设，不许改数字；均标注「未标定」＝保守初值，D-079）：
 *   C1  清单文件数 ≤ 3
 *   C2  清单内不得出现 roles/ tools/ START-HERE PLAYBOOK PROJECT.md DECISIONS.md DOC_CONVENTIONS docs/
 *   C3  需求节不得引用任何判据编号（J/S/G/AD-）
 *   C4  清单与 C2 同源 + tools/ 文件计数与基线一致（无基线 = UNDECIDED，不许默认通过）
 *   C5  预计改动行数 ≤ 400
 *
 * 说明：本工具只判「卡」，不判流程本身；也不是闸门（G/S 门另有 gate-check/selfcheck）。
 * 不改任何现有判据常量，不新增测量工具（#4-D5）；本文件即详设 #4-D2 指定的唯一新工具。
 *
 * 档位档（D-092/D-093，task-32 补丁；判定顺序与详设 #4-D10.3 逐条对齐）：
 *   --json 增 `tier`／`tierReason`，逐级短路判定
 *   A-2（微改动：不改变行为，主控自改）→ 快轨禁区（C2 命中／改接口／并发／资源／权限）
 *   → 行数分层（<100→A-3｜100<L≤150 且 lead→fast-n1｜150<L≤400→fast-n2｜>400→A-4；
 *     ≤100 归 A-3 不抢，见 #4-D10.3；详设 #4-D10.7 的「未含 100 边界」为陈旧记录）
 *   → C1–C5 任一假即升 A-4（退出只许升 A-4：A-4 不给 rc=0）。
 *   `tier` 与 `mode` 是两个字段，永不合并（A-3 走首派单 ≠ 快轨-n1）。阈值一律沿用：
 *   A-3 <100｜n1 ≤150｜C5 ≤400 —— 一个数不改（D-093）。
 *
 * A-2 三重设限（D-096）：A-2 只在「①需求节显式声明不改变行为 ②预计行数 <100 ③主控显式
 *   传 --declare-micro」三条全中时成立；正则**单独不许判 A-2**——「不改变行为」是声明，
 *   不是可机械验证的事实。缺任一条即降级（<100 降 A-3，≥100 降 A-4）。
 *
 * C3 拒判（D-098）：卡上「需求」节缺失/改名时 C3 记 UNDECIDED（rc=3，打印缺的节名），
 *   不许给恒真信号；红线四件（D-099）逐件查（含「S 判据」），只报实际查到的件数。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const C1_MAX_FILES = 3;                 // #4-D2.3：未标定
const C5_MAX_LINES = 400;               // #4-D2.3：未标定
const N1_SPLIT_LINES = 150;             // #4-D1.4：准入者内部的执笔切分线（不是 C5 的替代）
const A3_MAX_LINES = 100;               // D-093：A-3 判据 <100 行（照 START-HERE §三 原样，不改）
const C2_PATTERN = /roles\/|tools\/|START-HERE|PLAYBOOK|PROJECT\.md|DECISIONS\.md|DOC_CONVENTIONS|docs\//g;
const TIER_MICRO_RE = /微改动|不改变行为|仅改(?:文档|注释|文案|字符串)|常量数值/;      // A-2 声明面（D-092）
const TIER_FORBID_RE = /改接口|接口变更|函数签名|对外接口|并发|线程|资源竞争|权限位/;   // 快轨禁区（D-092）
const CRITERION_PATTERN = /(J|S|G|AD-)\d+/g;

/** 取以 headingRe 命中的那节正文（到下一个标题行为止；#4-D2.2「到下一个空行/标题为止」的标题版）。 */
function section(text, headingRe) {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => headingRe.test(l));
  if (i < 0) return null;
  const out = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (/^#{1,6}\s/.test(lines[j])) break;
    out.push(lines[j]);
  }
  return out.join("\n");
}

/** tools/ 下条目计数（C4 基线判定用）。 */
function lsToolsCount() {
  const dir = path.join(ROOT, "tools");
  try { return fs.readdirSync(dir).length; } catch { return -1; }
}

function parseArgs(argv) {
  const o = { card: null, baseline: null, json: false, help: false, declareMicro: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { o.json = true; continue; }
    if (a === "--declare-micro") { o.declareMicro = true; continue; }   // D-096：A-2 第三重设限，主控显式声明
    if (a === "--help" || a === "-h") { o.help = true; continue; }
    if (a === "--baseline-tools") { const v = argv[++i]; o.baseline = v === undefined ? null : Number(v); continue; }
    if (a.startsWith("--baseline-tools=")) { o.baseline = Number(a.slice("--baseline-tools=".length)); continue; }
    if (!o.card) { o.card = a; continue; }
    throw new Error(`未知参数：${a}`);
  }
  return o;
}

const USAGE = `用法：node tools/fast-admit.mjs <派单卡.md> [--baseline-tools <n>] [--declare-micro] [--json]

退出码：0 准入｜1 不准入｜2 卡格式错｜3 无法判定（C4 缺基线 / C3 需求节缺失，不许猜）
判据：C1 ≤3 文件｜C2 清单无框架面路径｜C3 需求节无判据编号｜C4 tools/ 计数=基线｜C5 ≤400 行（均「未标定」）
A-2 需三重：需求节声明不改变行为 ＋ 预计行数<100 ＋ --declare-micro（D-096）`;

/** 档位判定（D-092/D-093）：逐级短路，返回 { tier, tierReason }；不改任何阈值常量。 */
function tierOf(预算, implementer, 命中, 需求, ok, undecided, criteria, declareMicro) {
  // ① A-2：微改动（不改变行为）→ 主控自改，不派单。三重设限（D-096）：
  //   声明 ＋ 行数<100 ＋ --declare-micro，缺一即降级；正则单独不许判 A-2
  const micro = 需求.match(TIER_MICRO_RE);
  if (micro) {
    if (预算 <= A3_MAX_LINES && declareMicro) return { tier: "A-2", tierReason: `声明微改动（${micro[0]}）＋预计 ${预算} 行 ≤${A3_MAX_LINES} ＋ --declare-micro → A-2 主控自改不派单` };
    if (预算 <= A3_MAX_LINES) return { tier: "A-3", tierReason: `声明微改动但缺 --declare-micro（A-2 须三重设限，D-096）→ 降 A-3（预计 ${预算} 行 ≤${A3_MAX_LINES}）` };
    return { tier: "A-4", tierReason: `声明微改动但预计 ${预算} 行 >${A3_MAX_LINES}（声明与行数自相矛盾）→ 降 A-4（D-096）` };
  }
  // ② 快轨禁区：C2 命中 / 改接口 / 并发 / 资源 / 权限
  if (命中.length) return { tier: "A-4", tierReason: `快轨禁区：清单命中框架面 ${命中.join("、")}（C2 假）→ A-4` };
  const forbid = 需求.match(TIER_FORBID_RE);
  if (forbid) return { tier: "A-4", tierReason: `快轨禁区：需求触及「${forbid[0]}」（改接口/并发/资源/权限）→ A-4` };
  // ③ 行数分层（逐级短路；边界值一律照 D-093）
  let t;
  if (预算 <= A3_MAX_LINES) t = { tier: "A-3", tierReason: `预计 ${预算} 行 ≤${A3_MAX_LINES} → A-3 轻量（#4-D10.3：≤100 归 A-3，我不抢；快轨-n1 只在 100<L≤150）` };
  else if (预算 <= N1_SPLIT_LINES && implementer === "lead") t = { tier: "fast-n1", tierReason: `预计 ${预算} 行（100<L≤150）且 implementer=lead → 快轨-n1（③④ 合并 1 派单）` };
  else if (预算 <= N1_SPLIT_LINES) t = { tier: "A-4", tierReason: `预计 ${预算} 行（100<L≤150）但 implementer=${implementer ?? "未声明"}≠lead → A-4（快轨-n1 要求 lead 亲写）` };
  else if (预算 <= C5_MAX_LINES) t = { tier: "fast-n2", tierReason: `预计 ${预算} 行（150<L≤400）→ 快轨-n2（4 段 2 派单）` };
  else t = { tier: "A-4", tierReason: `预计 ${预算} 行 >${C5_MAX_LINES} → A-4 慢轨` };
  // ④ 退出只许升 A-4：C1–C5 任一假 → A-4（不让「档位 A-3」带着假判据落地）
  if (!undecided && !ok && t.tier !== "A-4") {
    const bad = criteria.filter((c) => c.pass !== true).map((c) => c.id).join("／");
    return { tier: "A-4", tierReason: `C1–C5 假项（${bad}）→ 升 A-4（档位判定不作数，按不准入处理）` };
  }
  return t;
}

export function admit(card, baseline, declareMicro = false) {
  const 清单 = section(card, /本次允许新建\/修改的文件名清单/);
  const 预算m = card.match(/预计改动行数[：:]\s*(\d+)/);
  const implementerM = card.match(/implementer[：:]\s*([A-Za-z_-]+)/);
  const fmt = [];
  if (清单 === null) fmt.push("缺「本次允许新建/修改的文件名清单」节");
  if (!预算m) fmt.push("缺「预计改动行数：N」字段");
  if (fmt.length) return { rc: 2, errors: fmt };

  const files = 清单.split("\n").filter((l) => /^[-*]\s+/.test(l.trim()));
  const 命中 = 清单.match(C2_PATTERN) || [];
  const 需求 = section(card, /^#{1,6}\s*需求/);   // D-098：null 与空节要分清——null＝节缺失/改名
  const 判据 = (需求 || "").match(CRITERION_PATTERN) || [];
  const 预算 = Number(预算m[1]);
  const implementer = implementerM ? implementerM[1] : null;
  const toolsNow = lsToolsCount();

  const C1 = { id: "C1", name: "文件数 ≤3", threshold: `≤${C1_MAX_FILES}`, actual: files.length, pass: files.length <= C1_MAX_FILES, note: "未标定" };
  const C2 = { id: "C2", name: "清单无框架面路径", threshold: "命中 0 处", actual: 命中.length, hits: 命中, pass: 命中.length === 0, note: "红线：roles//tools//START-HERE/PLAYBOOK/PROJECT.md/DECISIONS.md/DOC_CONVENTIONS/docs/" };
  const C3 = 需求 === null
    ? { id: "C3", name: "需求节无判据编号", threshold: "命中 0 处", actual: "-", pass: "UNDECIDED", note: "缺「需求」节（或节名被改）→ C3 无法判定（rc=3，D-098）" }
    : { id: "C3", name: "需求节无判据编号", threshold: "命中 0 处", actual: new Set(判据).size, hits: [...new Set(判据)], pass: new Set(判据).size === 0, note: "夹具/卡片不得引用 J/S/G/AD- 编号，否则自破 C3" };
  let C4;
  if (!C2.pass) C4 = { id: "C4", name: "tools/ 计数=基线", threshold: "计数=基线", actual: toolsNow, pass: false, note: "C2 已假（C4 与 C2 同源单列，用于指名破口）" };
  else if (baseline === null || Number.isNaN(baseline)) C4 = { id: "C4", name: "tools/ 计数=基线", threshold: "计数=基线", actual: toolsNow, pass: "UNDECIDED", note: "缺 --baseline-tools，不许猜" };
  else C4 = { id: "C4", name: "tools/ 计数=基线", threshold: `= ${baseline}`, actual: toolsNow, pass: toolsNow === baseline, note: "" };
  const C5 = { id: "C5", name: "改动行数 ≤400", threshold: `≤${C5_MAX_LINES}`, actual: 预算, pass: 预算 <= C5_MAX_LINES, note: "未标定" };

  const all = [C1, C2, C3, C4, C5];
  const undecided = all.some((c) => c.pass === "UNDECIDED");
  const ok = all.every((c) => c.pass === true);
  const t = tierOf(预算, implementer, 命中, 需求 || "", ok, undecided, all, declareMicro);
  let rc = undecided ? 3 : ok ? 0 : 1;
  if (rc === 0 && t.tier === "A-4") rc = 1;  // 退出只许升 A-4（D-092）
  // #4-D1.4 切分：准入后按「预计改动行数」与 implementer 分 n1/n2；150 与 C5=400 串联，不放宽准入
  const mode = !ok || undecided ? null : t.tier === "fast-n1" ? "fast-n1" : t.tier === "fast-n2" ? "fast-n2" : null;
  // 红线四件逐件查（D-099）：一件不查就不许写「逐字」
  const redChecks = [
    ["禁删禁令", card.includes("禁删禁令")],
    ["白名单边界", card.includes("白名单边界")],
    ["S 判据", /S\s*判据|S0[–-]S12/.test(card)],
    ["roles 零改动", /roles\/[\s`]*零改动|roles\/ 零改动/.test(card)],
  ];
  const redMissing = redChecks.filter(([, hit]) => !hit).map(([k]) => k);
  return { rc, ok, tier: t.tier, tierReason: t.tierReason, mode, implementer, files, hits: 命中, criteria: all, budget: 预算, baseline, toolsNow, redLinesPresent: redMissing.length === 0, redLinesChecked: redChecks.length - redMissing.length, redLinesMissing: redMissing, split: { a3: A3_MAX_LINES, n1Line: N1_SPLIT_LINES, c5: C5_MAX_LINES } };
}

function render(r) {
  if (r.rc === 2) return `卡格式错：\n  - ${r.errors.join("\n  - ")}`;
  const rows = r.criteria.map((c) => {
    const mark = c.pass === true ? "真" : c.pass === "UNDECIDED" ? "无法判定" : "假";
    const extra = c.hits && c.hits.length ? `（命中：${c.hits.join("、")}）` : "";
    return `  ${c.id} ${mark}｜${c.name}：实测 ${c.actual} ／阈值 ${c.threshold}${c.note ? `｜${c.note}` : ""}${extra}`;
  });
  // D-101 P2-a：判不了必须说对原因——C3 缺节与 C4 缺基线各打各的
  const undecidedIds = r.criteria.filter((c) => c.pass === "UNDECIDED").map((c) => c.id);
  const undecidedWhy = undecidedIds.map((id) => id === "C3" ? "C3 需求节缺失" : id === "C4" ? "C4 缺基线" : `${id} 无法判定`).join("／");
  const head = r.rc === 0 ? (r.tier === "A-2" ? "A-2 属微改动档，不走快轨准入" : "准入（C1–C5 全真）") : r.rc === 3 ? `无法判定（${undecidedWhy}）` : "不准入";
  return [
    `快轨准入判定：${head}（rc=${r.rc}）`,
    ...rows,
    `档位：${r.tier}（${r.tierReason}）`,
    r.mode ? `形态切分：${r.mode}（预算 ${r.budget} 行｜implementer=${r.implementer}；A-3≤${r.split.a3}｜n1 ${r.split.a3}<L≤${r.split.n1Line} 且 lead｜n2 <L≤${r.split.c5}；三数不改，D-093）` : "形态切分：不适用（非快轨档）",
    `红线四件：${r.redLinesPresent ? "已在卡内（逐字，4/4）" : `已查 ${r.redLinesChecked}/4（缺：${r.redLinesMissing.join("、")}；四件须逐字保留）`}`,
  ].join("\n");
}

function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); return 2; }
  if (o.help || !o.card) { process.stdout.write(`${USAGE}\n`); return o.help ? 0 : 2; }
  if (!fs.existsSync(o.card)) { process.stderr.write(`卡不存在：${o.card}\n`); return 2; }
  const card = fs.readFileSync(o.card, "utf8");
  let r;
  try { r = admit(card, o.baseline, o.declareMicro); } catch (e) { process.stderr.write(`内部错误：${e && e.stack ? e.stack : e}\n`); return 1; }
  if (o.json) process.stdout.write(JSON.stringify({ card: o.card, ...r }, null, 2) + "\n");
  else process.stdout.write(render(r) + "\n");
  return r.rc;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`内部错误：${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; }
}
