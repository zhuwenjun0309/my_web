#!/usr/bin/env node
// close-out-check.mjs —— 收口件四件套互洽对拍（变更 #9，RC #11/#12/#13 机械真源）；C10 台账同步（变更 #13）
// 用法：node agentteam-next/tools/close-out-check.mjs <项目根> [--json] [--only=<ID>] [--change=<N>]
// 退出码：0 过（含 SKIP）／1 有 FAIL／2 WARN 或参数错（C10 起引入 WARN 判据，与参数错共享 2——selfcheck :665 同款先例）
// ⚠ 时点语义：唯一合法执行时点＝收口 commit 前（HEAD＝上一次入库 commit）；收口 commit 之后跑 C4 必假红——
//   这不是工具坏了，是时点不对。十项：C1 格式｜C2 互洽｜C3 登记｜C4 时点锚｜C5 commit 形态｜C6 README｜C7 树对拍｜C8 弱对拍｜C9 回滚干跑｜C10 台账同步
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { printHuman, summarize } from "./selfcheck.mjs";

const TOOL = "close-out-check";
const CHECK_IDS = ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"];   // 未知 --only 拒绝的合法集
// 版本段 1-3 位（R4-1 勘误：详设 \d{3} 与真源 v1.005.000 主段 1 位形态冲突，V-1 自举不可达，按实态放宽）
const VER_RE = /^agentteam-next v(\d{1,3})\.(\d{1,3})\.(\d{1,3}) (\d{4}-\d{2}-\d{2}) ([0-9a-f]{7,8})$/, VER_SUB = /v\d{1,3}\.\d{1,3}\.\d{1,3}/;

const USAGE = `close-out-check.mjs —— 收口件四件套互洽对拍（变更 #9，RC #11/#12/#13 机械真源）

用法：
  node agentteam-next/tools/close-out-check.mjs <项目根> [--json] [--only=<ID>] [--change=<N>]

参数：
  <项目根>      项目根目录（装机/混居态＝agentteam-next/ 的上级；框架源仓形态＝clone 仓根本身，agentteam-next/ 上级约束不适用）
  --json        机器可读输出（summary 四格 + checks 逐项 expect/actual）
  --only=<ID>   只跑一项；ID ∈ C1..C10；未知 ID 显式拒绝
  --change=<N>  声明本次变更编号，启用 C3 履历登记对拍与 C9 回滚干跑；不给则 C3/C9 跳过

对拍项（判据真源＝RELEASE_CHECKLIST #11/#12/#13，D-024 Q4 指针化）：
  C1  VERSION 单行格式    agentteam-next v<主 1-3 位>.<次三位>.<补三位> <YYYY-MM-DD> <短hash>
  C2  版本互洽            VERSION 语义版 ≡ CHANGELOG 履历最新行版本列
  C3  履历登记            履历最新行内容列含「变更 #N」（需 --change=<N>）
  C4  hash 时点锚         VERSION 尾短 hash ≡ 收口 commit 前的 git rev-parse --short HEAD
  C5  commit 列形态       履历最新行 commit 列为「—」或 7-8 位 hex（只验格式不验指向，D-024 Q6-A）
  C6  README 版本行       README 头部「当前版本」≡ VERSION 语义版
  C7  目录树对拍          实存文件归属 ≡ README §三 登记；README 对 START-HERE 的 §引用实存＋同源防漂移（双形态锚点）
  C8  PROJECT 编号弱对拍  履历最新行「变更 #N」≡ agentteam/PROJECT.md 有「### 变更 #N」段标题
  C9  回滚干跑            三对拍：HEAD 可检出/status 非空/简则命令弱对拍（需 --change=<N>，变更 #11）
  C10 台账同步          收口面零未决：台账/框架面 untracked＋未 staged=FAIL；根级临时=WARN；staged=PASS 计数（变更 #13）；框架源仓：tracked 未 staged=FAIL／untracked=WARN

退出码：0 过（含 SKIP）／1 有 FAIL／2 WARN 或参数错

⚠ 时点语义：唯一合法执行时点＝收口 commit 前（HEAD＝上一次入库 commit）。
  收口 commit 之后跑 C4 必假红——这不是工具坏了，是时点不对。`;

class UsageError extends Error {}

// 参数解析沿 selfcheck.mjs:38-52 模式；--help 输出＝行为唯一真源（sync-agentteam.sh 先例）
function parseArgs(argv) {
  const args = { json: false, only: null, change: null, positional: [] };
  for (const a of argv) {
    if (a === "--help" || a === "-h") return { help: true };
    else if (a === "--json") args.json = true;
    else if (a.startsWith("--only=")) args.only = a.slice(7).toUpperCase();
    else if (a.startsWith("--change=")) args.change = a.slice(9);
    else if (a.startsWith("--")) throw new UsageError(`未知参数：${a}`);
    else args.positional.push(a);
  }
  if (args.only !== null && !CHECK_IDS.includes(args.only))
    throw new UsageError(`--only 未知 ID：${args.only}（合法集 C1..C10）`);
  if (args.change !== null && !/^\d+$/.test(args.change))
    throw new UsageError(`--change 须为正整数，收到：${args.change}`);
  if (args.positional.length !== 1)
    throw new UsageError(`positional 参数须恰好 1 个（项目根），收到 ${args.positional.length} 个`);
  return args;
}

function add(list, status, id, name, note, expect = null, actual = null) {
  list.push({ status, id, name, note, expect, actual });   // FAIL 必带 expect/actual；PASS/SKIP 传 null
}
const readTrim = (p) => readFileSync(p, "utf8").trim();

// 履历最新行：CHANGELOG「## 履历」节内首个版本数据行（最新在上）；cols[1]=版本 [3]=commit [5]=内容
function latestEntry(changelog) {
  const sec = changelog.slice(changelog.indexOf("## 履历"));
  return (sec.match(/^\| (v\d{1,3}\.\d{1,3}\.\d{1,3}) \|.*$/m) || [null])[0];
}
const cols = (entry) => entry.split("|").map((s) => s.trim());

// C1：VERSION 单行 VER_RE 全行锚定（trim 后含换行即多行 FAIL）；返回 {text, sem} 供 C4/C6 复用
function checkC1(FW, list) {
  const text = readTrim(join(FW, "VERSION"));
  if (!VER_RE.test(text)) {
    add(list, "FAIL", "C1", "VERSION 单行格式", "VERSION 不匹配格式 agentteam-next v<主 1-3 位>.<次三位>.<补三位> <YYYY-MM-DD> <短hash>" +
      (text.includes("\n") ? "（多行）" : ""), "agentteam-next vNNN.NNN.NNN YYYY-MM-DD hash", (text.split("\n")[0] || "(空)").slice(0, 80));
  } else add(list, "PASS", "C1", "VERSION 单行格式", `语义版 ${text.replace(VER_RE, "v$1.$2.$3")}`);
  return { text, sem: VER_RE.test(text) ? text.replace(VER_RE, "v$1.$2.$3") : null };
}

// C2：VERSION 语义版 ≡ 履历最新行版本列；返回最新行供 C3/C5/C8 复用
function checkC2(FW, list, sem) {
  const entry = latestEntry(readTrim(join(FW, "CHANGELOG.md")));
  if (!entry) { add(list, "FAIL", "C2", "版本互洽", "CHANGELOG 履历节未找到版本数据行", "履历最新行存在", "未找到"); return null; }
  const got = cols(entry)[1];
  if (got !== sem) add(list, "FAIL", "C2", "版本互洽", "履历最新行版本列 ≠ VERSION 语义版", sem, got);
  else add(list, "PASS", "C2", "版本互洽", `履历最新行 = ${got}`);
  return entry;
}

// C3：履历最新行内容列含字面「变更 #N」（需 --change=N；未给 SKIP——沿 selfcheck 未声明降级先例）
function checkC3(list, entry, change) {
  if (change === null) { add(list, "SKIP", "C3", "履历登记", "未声明 --change=<N>，跳过"); return; }
  const content = cols(entry)[5] || "";
  if (!content.includes(`变更 #${change}`)) add(list, "FAIL", "C3", "履历登记", `履历最新行内容列未含「变更 #${change}」`,
    `内容列含「变更 #${change}」`, content.slice(0, 60));
  else add(list, "PASS", "C3", "履历登记", `已登记 变更 #${change}`);
}

// C4：VERSION 尾短 hash ≡ 收口 commit 前的 HEAD（git 只读；非 git 仓/格式异常 SKIP）
function checkC4(FW, root, list, ver) {
  const m = ver.text.match(VER_RE);
  if (!m) { add(list, "SKIP", "C4", "hash 时点锚", "VERSION 格式异常，无从取 hash（C1 已 FAIL）"); return; }
  const git = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
  if (git.status !== 0) { add(list, "SKIP", "C4", "hash 时点锚", "非 git 仓，C4 跳过"); return; }
  const head = (git.stdout || "").trim();
  if (m[5] !== head) add(list, "FAIL", "C4", "hash 时点锚",
    "VERSION 尾 hash ≠ HEAD（C4 仅在收口 commit 前成立；若已收口提交，请在下一次变更收口时点重跑）",
    "尾 hash ≡ 收口 commit 前的 HEAD", `VERSION 尾=${m[5]}，HEAD=${head}`);
  else add(list, "PASS", "C4", "hash 时点锚", `尾 hash = ${head} ≡ HEAD`);
}

// C5：履历最新行 commit 列 ∈ {「—」, 7-8 位 hex}——只验格式不验指向（D-024 Q6 口径 A）
function checkC5(list, entry) {
  const c = (cols(entry)[3] || "").trim();
  if (c !== "—" && !/^[0-9a-f]{7,8}$/.test(c)) add(list, "FAIL", "C5", "commit 列形态",
    "commit 列既非「—」也非 7-8 位 hex", "「—」或 7-8 位 hex", c);
  else add(list, "PASS", "C5", "commit 列形态", `commit 列 = ${c}`);
}

// C6：README 头部 10 行内「当前版本」语义版 ≡ VERSION（不锁死行号，容前部漂移）
function checkC6(FW, list, sem) {
  const head = readFileSync(join(FW, "README.md"), "utf8").split("\n").slice(0, 10);
  const line = head.find((l) => /当前版本/.test(l) && VER_SUB.test(l));
  if (!line) { add(list, "FAIL", "C6", "README 版本行", "README 头部 10 行无「当前版本」行", "当前版本行存在", "(缺失)"); return; }
  const got = (line.match(VER_SUB) || ["(解析失败)"])[0];
  if (got !== sem) add(list, "FAIL", "C6", "README 版本行", "README「当前版本」≠ VERSION 语义版", sem, got);
  else add(list, "PASS", "C6", "README 版本行", `README = ${got}`);
}

// C7：实存文件归属 ≡ README §三 登记（根级/tools 清单/templates 计数/roles 六 ROLE/两目录）＋§引用实存
function checkC7(FW, list, srcRepo) {
  const readme = readFileSync(join(FW, "README.md"), "utf8");
  const diffs = [];
  const real = new Set();
  (function walk(p, rel) {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(join(p, e.name), r); else real.add(r);
    }
  })(FW, "");
  const rootReal = new Set([...real].filter((r) => !r.includes("/")));
  // §三 节内含 ├──/└── 行的首个 text 块＝目录树块（详设「首个」按语义落位：引导块无树行）
  const sec3 = readme.slice(readme.indexOf("## 三、"));
  const block = (sec3.split("```text").slice(1).map((b) => b.split("```")[0]).find((b) => /[├└]── /.test(b)) || "");
  const dirNote = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^[├└]── (\S+)(?:\s+#\s*(.*))?$/);
    if (!m) continue;
    if (m[1].endsWith("/")) dirNote[m[1]] = m[2] || "";
    else if (!rootReal.has(m[1]) && !(srcRepo && m[1] === ".gitattributes")) diffs.push(`根级登记不存在：${m[1]}`);   // 框架源仓：仓根 .gitattributes 树内实存但 README §三树不登记（README 单份双形态通用），由 C7 同源判据专管
  }
  for (const f of rootReal) if (!(f in dirNote) && !block.includes(f) && !(srcRepo && f === ".gitattributes")) diffs.push(`根级实存未登记：${f}`);   // 框架源仓：仓根 .gitattributes 不进 §三树（README 单份双形态通用），由 C7 同源判据专管——详设 §3.3-#4 意图锚（原锚点行贴在「登记不存在」方向，该方向树未登记此件不触发）
  const inDir = (d) => [...real].filter((r) => r.startsWith(d));
  for (const t of inDir("tools/").map((r) => r.slice(6))) if (!(dirNote["tools/"] || "").split(" / ").map((s) => s.trim()).includes(t)) diffs.push(`tools 实存未登记：${t}`);
  for (const t of (dirNote["tools/"] || "").split(" / ").map((s) => s.trim()).filter(Boolean)) if (!inDir("tools/").map((r) => r.slice(6)).includes(t)) diffs.push(`tools 登记不存在：${t}`);
  const tplCnt = (dirNote["templates/"] || "").match(/(\d+) 份/);
  if (tplCnt && inDir("templates/").filter((r) => r.endsWith(".md")).length !== +tplCnt[1])
    diffs.push(`templates 计数：登记 ${tplCnt[1]} 份 vs 实存 ${inDir("templates/").filter((r) => r.endsWith(".md")).length}`);
  if (!real.has("templates/gitattributes")) diffs.push("templates/gitattributes 实存缺失（登记含 + gitattributes）");
  // C7 同源防漂移（变更 #14，变更 #15 双形态锚点）：框架源仓比 FW/.gitattributes（仓根件）；装机/混居态比 FW/../.gitattributes（被检项目根＝dirname(FW)）；两件都在才比——装机态 dst 无根件不误报，模板缺失由上行拦；不读 git 输出面，无 quotepath 关联
  const gaRoot = srcRepo ? join(FW, ".gitattributes") : join(FW, "..", ".gitattributes"), gaTpl = join(FW, "templates", "gitattributes");
  if (existsSync(gaRoot) && existsSync(gaTpl) && !readFileSync(gaRoot).equals(readFileSync(gaTpl)))
    diffs.push(srcRepo ? "仓根 .gitattributes 与 templates/gitattributes 不同源（防漂移对拍失败）" : "根 .gitattributes 与 templates/gitattributes 不同源（防漂移对拍失败）");
  for (const d of ["lead", "analyst", "arch", "dev", "reviewer", "qa"]) if (!real.has(`roles/${d}/ROLE.md`)) diffs.push(`roles/${d}/ROLE.md 实存缺失`);
  for (const f of ["roles/PLAYBOOK.md", "roles/spawn-prompts.md"]) if (!real.has(f)) diffs.push(`${f} 实存缺失`);
  for (const d of ["profiles/", "workspace/"]) if (!inDir(d).length) diffs.push(`${d} 目录实存缺失`);
  // §引用核：README 全文 START-HERE.md §X 引用逐一核标题行实存（空集 PASS）
  const startHere = readFileSync(join(FW, "START-HERE.md"), "utf8");
  for (const m of readme.matchAll(/START-HERE\.md §([一二三四五六七八九十]+)/g))
    if (!new RegExp(`^## ${m[1]}、`, "m").test(startHere)) diffs.push(`§引用实存缺失：START-HERE.md §${m[1]}`);
  if (diffs.length) add(list, "FAIL", "C7", "目录树对拍", "实存与 README §三 登记不一致（差异清单见 actual）",
    "实存文件归属 ≡ README §三 登记", `差异 ${diffs.length} 处：${diffs.slice(0, 5).join("；")}`);
  else add(list, "PASS", "C7", "目录树对拍", `实存 ${real.size} 件全部与登记互洽`);
}

// C8：履历最新行「变更 #N」≡ agentteam/PROJECT.md 有「### 变更 #N」段标题（弱对拍只查段存在）
function checkC8(root, list, entry) {
  const n = ((cols(entry)[5] || "").match(/变更 #(\d+)/) || [null, null])[1];
  if (!n) { add(list, "SKIP", "C8", "PROJECT 编号弱对拍", "履历最新行无变更编号，跳过"); return; }
  const projPath = join(root, "agentteam", "PROJECT.md");
  if (!existsSync(projPath)) { add(list, "SKIP", "C8", "PROJECT 编号弱对拍", "非开发仓形态（装机态），C8 跳过"); return; }
  if (!new RegExp(`^\\s*### 变更 #${n}\\b`, "m").test(readFileSync(projPath, "utf8")))
    add(list, "FAIL", "C8", "PROJECT 编号弱对拍", "PROJECT.md 无对应变更段标题", `存在「### 变更 #${n}」段标题`, `N=#${n}，未命中段标题`);
  else add(list, "PASS", "C8", "PROJECT 编号弱对拍", `PROJECT.md 有「变更 #${n}」段`);
}

// C9：回滚干跑三对拍（变更 #11；scope＝需求文档 §3 清单，不真回滚）
// ①HEAD 可检出 ②scope 有实际改动（T-3：status --porcelain 口径，diff 漏未跟踪新文件） ③简则命令弱对拍（C8 同型 v1）
function checkC9(root, list, entry, change, srcRepo) {
  if (change === null) { add(list, "SKIP", "C9", "回滚干跑", "未声明 --change=<N>，跳过"); return; }   // 沿 C3 :98 先例
  let doc;
  try { doc = readFileSync(join(root, "agentteam", "workspace", "deliverables", `需求变更说明-变更${change}.md`), "utf8"); }
  catch { add(list, "SKIP", "C9", "回滚干跑", "需求文档缺失，回滚干跑跳过"); return; }   // v1 运行区真身 agentteam/workspace/，D-035
  const m = doc.match(/## 3\. 变更内容与影响面([\s\S]*?)(?=\n## |$)/);
  // scope 收全反引号 token 再 filter（D-036：含 / 的路径，或以 . 开头的仓根散件如 .gitignore）
  const toks = m ? [...new Set([...m[1].matchAll(/`([^\s`]+)`/g)].map((x) => x[1])
    .filter((p) => p.includes("/") || p.startsWith(".")))] : [];
  if (!m || toks.length === 0) { add(list, "SKIP", "C9", "回滚干跑", "§3 未解析到路径 token，回滚干跑跳过"); return; }
  const fwToks = srcRepo ? toks.filter((t) => !t.startsWith("agentteam/")) : toks.filter((t) => t.startsWith("agentteam-next/"));   // 框架源仓：需求文档 token 为仓根相对路径，台账前缀排除即框架面（T-4 口径）
  // ①HEAD 可检出：框架面 scope 每件 git show HEAD:<path> rc0 且输出非空（workspace/** 不核——运行区非框架回退对象）
  let headFail = 0;
  for (const p of fwToks) {
    const r = spawnSync("git", ["-C", root, "show", `HEAD:${p}`], { encoding: "utf8" });
    if (r.status !== 0 || !(r.stdout || "").trim()) { headFail += 1; add(list, "FAIL", "C9", "回滚干跑", `HEAD 不可检出：${p}`, "git show HEAD:<path> 可检出", "不可检出或空"); }
  }
  if (fwToks.length && !headFail) add(list, "PASS", "C9", "回滚干跑", `HEAD 可检出：${fwToks.length} 件框架面 scope 全绿`);
  // ②有东西可回滚：scope 内 status --porcelain --untracked-files=all 非空（空＝假自举）
  const st = spawnSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=all", "--", ...toks], { encoding: "utf8" });
  if ((st.stdout || "").trim()) add(list, "PASS", "C9", "回滚干跑", "有东西可回滚：scope 内 git status 非空");
  else add(list, "FAIL", "C9", "回滚干跑", "§3 清单写了但 git 无实际改动（假自举）", "status --porcelain 非空", "(空)");
  // ③命令语义一致（弱对拍 v1）：START-HERE §五b 行内 code 回滚命令 ≥1 且首 token ∈ {reset,checkout,restore,switch}、含 --hard 或检查点 ref
  const s5b = (readFileSync(join(srcRepo ? root : join(root, "agentteam-next"), "START-HERE.md"), "utf8").match(/## 五b、[\s\S]*?(?=\n## |$)/) || [""])[0];   // hardcode 勘正（变更 #15）：SRC_REPO 自动适配——框架源仓 START-HERE 在仓根
  const cmd = [...s5b.matchAll(/`git\s+(\S+)[^`]*`/g)].map((x) => x[1]);
  const okCmd = cmd.find((c) => ["reset", "checkout", "restore", "switch"].includes(c));
  if (okCmd && /(--hard|检查点|tag)/.test(s5b)) add(list, "PASS", "C9", "回滚干跑", "简则回滚命令形态对拍通过（弱对拍）");
  else add(list, "FAIL", "C9", "回滚干跑", "简则无可用回滚命令", "首 token ∈ {reset,checkout,restore,switch} 且含 --hard 或检查点 ref", cmd.length ? cmd.join(",") : "(无)");
}

// C10：台账同步——收口面入库完整性盘点（变更 #13；与 C4 同窗＝收口 commit 前，D-046 Q1）
// 三分制（D-046 Q2-a）：staged=PASS 计数｜台账/框架面 untracked＋未 staged=FAIL｜根级临时 untracked=WARN
// 正交性：只判「未决件」（untracked＋未 staged），staged 一律 PASS 计数——与 C9②「scope 内非空=有东西可回滚」正交不冲突
function checkC10(root, list, srcRepo) {
  const git = spawnSync("git", ["-c", "core.quotepath=off", "-C", root, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });   // 结构同款 C9② :213（spawnSync 单命令）；quotepath=off 为 C10 单点新增——CJK 路径原生输出，防引号包裹致 slice(3) 前缀判定失真（D-048①；O1 措辞勘正 D-049）
  if (git.status !== 0) { add(list, "SKIP", "C10", "台账同步", "非 git 仓，C10 跳过"); return; }   // 沿 C4 :112 先例
  const failLines = [], warnLines = [];
  let staged = 0;
  for (const line of (git.stdout || "").split("\n")) {
    if (!line.trim()) continue;
    const x = line[0], y = line[1], path = line.slice(3);   // porcelain v1 双列态 `XY <path>`
    if (srcRepo) {   // 框架源仓（变更 #15）：git tracked 集即框架面真源——untracked=WARN（根级临时件）；改动未 staged=FAIL；staged=PASS 计数（前缀域分级不适用）
      if (x === "?") { warnLines.push(line); continue; }
      if (y !== " ") { failLines.push(line); continue; }
      staged += 1; continue;
    }
    if (x === "?") {   // untracked（XY=??）——按路径域分级；两前缀互斥（"agentteam-next/x" 不 startsWith "agentteam/"）
      (path.startsWith("agentteam-next/") || path.startsWith("agentteam/")) ? failLines.push(line) : warnLines.push(line);
      continue;
    }
    if (y !== " ") { failLines.push(line); continue; }   // Y 列非空格＝改动未 staged（含 MM/AM）——add 进收口 commit 或还原
    if (x !== " ") { staged += 1; continue; }            // X 非空格且 Y=空格＝已 staged＝C9② 要的正常态
  }
  if (failLines.length) add(list, "FAIL", "C10", "台账同步",
    "收口面存在未决件——add 进本笔收口 commit 或还原" + (staged ? `（另有 ${staged} 件已 staged）` : ""),
    "收口面零未决（untracked=0／未 staged=0）", failLines.slice(0, 5).join("\n"));   // FAIL 必带 expect/actual（add() :67 惯例）
  else if (staged) add(list, "PASS", "C10", "台账同步", `${staged} 件待入库（收口 commit 内容）`);
  else add(list, "PASS", "C10", "台账同步", "收口面零未决，工作区干净");
  if (warnLines.length) add(list, "WARN", "C10", "台账同步",
    "根级临时件（untracked）——清理或登记入台账", "根级零临时件", warnLines.slice(0, 5).join("\n"));
}

// 主流程：FW 不存在→全部八项 FAIL（S0 同款，装机必备）；--only 过滤后计数/退出码只反映实跑集合
export async function main(argv) {
  let args;
  try { args = parseArgs(argv); } catch (e) { console.error(String(e.message)); process.exit(2); }
  if (args.help) { console.log(USAGE); process.exit(0); }
  const root = args.positional[0];
  if (!existsSync(root) || !statSync(root).isDirectory()) { console.error(`项目根不存在或非目录：${root}`); process.exit(2); }
  const SRC_REPO = existsSync(join(root, "START-HERE.md")) && !existsSync(join(root, "agentteam-next"));   // 仓根 START-HERE 且无 agentteam-next/＝框架源仓（clone 本体仓）；与 selfcheck srcRepo 判据同源（同一文件位置事实）
  const FW = SRC_REPO ? root : join(root, "agentteam-next");
  const list = [];
  if (!existsSync(FW) || !statSync(FW).isDirectory()) {
    for (const id of CHECK_IDS) add(list, "FAIL", id, `${id} 对拍`, "agentteam-next/ 不存在（装机必备件缺失；装机态判据——框架源仓形态 FW=root 恒存在，不会进入此分支）");
  } else {
    const ver = checkC1(FW, list);
    const entry = checkC2(FW, list, ver.sem);
    if (entry) { checkC3(list, entry, args.change); checkC5(list, entry); checkC8(root, list, entry); checkC9(root, list, entry, args.change, SRC_REPO); }
    checkC4(FW, root, list, ver);
    checkC6(FW, list, ver.sem);
    checkC7(FW, list, SRC_REPO);
    checkC10(root, list, SRC_REPO);
  }
  const shown = args.only ? list.filter((c) => c.id === args.only) : list;
  if (!shown.length) { console.error(`--only=${args.only} 无对应条目`); process.exit(2); }
  const summary = summarize(shown);
  if (args.json) console.log(JSON.stringify({ tool: TOOL, version: "1.0.0", root, checks: shown, summary, totalChecks: shown.length }, null, 2));
  else printHuman(shown, summary.fail ? "有 FAIL —— 照提示逐条修，改完重跑。" : null);
  process.exit(summary.fail ? 1 : summary.warn ? 2 : 0);
}

// 直跑判定（沿 selfcheck :586-591：被 import 不执行 main，printHuman/summarize 复用无副作用）
if (!process.env.COC_IMPORTED && process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()))
  main(process.argv.slice(2));
