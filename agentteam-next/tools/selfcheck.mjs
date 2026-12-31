#!/usr/bin/env node
/**
 * selfcheck.mjs —— 框架自洽检查（agentteam-next v2，单仓形态）
 * 用法：node agentteam-next/tools/selfcheck.mjs <项目根> [--json] [--only=<ID>]
 * 退出码：0 过（含未开机降级）/ 1 有 FAIL / 2 有 WARN 或参数错
 * 查什么（详设 §4.2）：S0 已安装、S1 占位残留、S2 变更记录格式、S3 误装/单仓形态、
 *   S4 拉起参数拼写、S5 指针有效性、S6 锚点对照、S7 检查点自洽、S8 模板 token 规范、
 *   S9 sync 保护实测、S10 散文断裂、S11 期望真源、S12 改动面对拍。每一项对应一次真实踩坑或一次架构决策。
 */
import {
  readFileSync, readdirSync, existsSync, statSync,
  mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, dirname, resolve, relative, basename } from "node:path";
import { fileURLToPath } from "node:url";

const TOOL = "selfcheck";
const VERSION = "1.0.0";
const HERE = dirname(fileURLToPath(import.meta.url));
/** 根文档 8 件（详设 §1 清单 #1–#8）：S1/S11 的扫描范围 */
const ROOT_DOCS = [
  "START-HERE.md", "README.md", "PROJECT.md", "CODING_STYLE.md",
  "DOC_CONVENTIONS.md", "RELEASE_CHECKLIST.md", "PITFALLS.md", "platform-facts.md",
];
/** 产物内件 → 母版（D-108）：混居仓恒无此件属正常，按母版存在性校验 */
/** 产物内件 → 母版（D-108）：混居仓恒无此件属正常，按母版存在性校验；INSTALL.md 为变更 #7 产物件（裸名与安装前缀两形态都收录） */
const PRODUCT_PATHS = {
  "agentteam-next/.gitattributes": "templates/gitattributes",
  "agentteam-next/PROJECT.md": "templates/PROJECT.md",
  "INSTALL.md": "templates/INSTALL.md",
  "agentteam-next/INSTALL.md": "templates/INSTALL.md",
};
/** 检查项设计级别（详设 §4.2 表格列：F=FAIL/W=WARN/I=INFO；S3/S5/S9 混合级按最高记 F） */
const SEVERITY = {
  S0: "F", S1: "F", S2: "F", S3: "F", S4: "F", S5: "F",
  S6: "F", S7: "F", S8: "F", S9: "F", S10: "W", S11: "F", S12: "F",
};
const CHECK_IDS = Object.keys(SEVERITY);

/** 参数错误：缺 root、未知参数、未知 --only —— 一律 exit 2 */
class UsageError extends Error {}

/** 解析命令行参数 -> {root, json, only, change}；不合法抛 UsageError */
function parseArgs(argv) {
  const json = argv.includes("--json");
  const onlyArg = argv.find((a) => a.startsWith("--only=")) || "";
  const only = onlyArg ? onlyArg.slice(7).toUpperCase() : null;
  const changeArg = argv.find((a) => a.startsWith("--change=")) || "";
  // root = 第一个不以 -- 开头的参数；缺了就是参数错（禁止缺参默认值，缺陷 #2 教训）
  const positional = argv.filter((a) => !a.startsWith("--"));
  if (positional.length !== 1 || !positional[0]) throw new UsageError("缺少必需参数 <项目根>（且只接受一个）");
  // 未知长选项显式拒绝：拼错的开关若被静默忽略，会「什么都没跑却像通过了」
  const unknown = argv.filter((a) => a.startsWith("--") && a !== "--json" && a !== onlyArg && a !== changeArg);
  if (unknown.length) throw new UsageError(`不认识的参数：${unknown.join(" ")}`);
  if (only && !CHECK_IDS.includes(only)) {
    throw new UsageError(`--only=${only} 不存在。合法值：${CHECK_IDS.join(", ")}`);
  }
  // --change=<N>：声明当前变更编号，启用 S12 改动面对拍；须为正整数（S12 git 面防注入闸门）
  if (changeArg && !/^\d+$/.test(changeArg.slice(9))) throw new UsageError("--change=<N> 须为正整数");
  return { root: positional[0], json, only, change: changeArg ? Number(changeArg.slice(9)) : null };
}

/** 布局解析：root -> {root, fw, hasFw, srcRepo}；fw = <root>/agentteam-next（装机/混居态）；srcRepo=仓根 START-HERE 且无 agentteam-next/（框架源仓，与 close-out SRC_REPO 判据同源） */
function resolveLayout(root) {
  const absRoot = resolve(root);
  const srcRepo = existsSync(join(absRoot, "START-HERE.md")) && !existsSync(join(absRoot, "agentteam-next"));
  const fw = srcRepo ? absRoot : join(absRoot, "agentteam-next");
  return { root: absRoot, fw, hasFw: true, srcRepo };
}

/** 递归收集目录下的 .md 文件；跳过隐藏目录与 node_modules */
function collectMdFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      out.push(...collectMdFiles(p));
    } else if (name.endsWith(".md")) out.push(p);
  }
  return out;
}

/** 读文档文本表 -> Map<相对 fw 路径, 原文>；scope=相对路径数组则只收这些；恒跳过 workspace/** 与 dialogs/** */
function readDocTexts(fw, scope) {
  const map = new Map();
  if (!existsSync(fw)) return map;
  const wanted = scope ? new Set(scope) : null;
  for (const p of collectMdFiles(fw)) {
    const rel = relative(fw, p).replace(/\\/g, "/");
    // workspace/ 是运行时产物区（deliverables/dialogs），未建/多建都属正常，不参与自洽检查
    if (rel.startsWith("workspace/") || rel.includes("/dialogs/")) continue;
    if (wanted && !wanted.has(rel)) continue;
    try { map.set(rel, readFileSync(p, "utf8")); } catch { /* 读不到的跳过 */ }
  }
  return map;
}

/** 逐行标注围栏状态 -> [{line, no, inFence}]；``` 行自身算边界（其所在行按围栏内处理） */
function annotateFences(lines) {
  let inFence = false;
  return lines.map((line, idx) => {
    const isFenceLine = line.trimStart().startsWith("```");
    const wasIn = inFence;
    if (isFenceLine) inFence = !inFence;
    return { line, no: idx + 1, inFence: wasIn || isFenceLine, isFenceLine };
  });
}

/** 去 ``` 围栏与 > 引用块（S1/S8/S11 共用；gate-check G2 亦复用），返回纯正文文本 */
export function stripFencesAndQuotes(text) {
  return annotateFences(text.split("\n"))
    .filter((r) => !r.inFence && !r.line.trimStart().startsWith(">"))
    .map((r) => r.line)
    .join("\n");
}

/** 未开机判定：PROJECT.md 仍带模板占位 且 §7 尚无变更条目（详设 §4.2 写「或」，但 smoke §4.4 步骤 7
 *  注入「变更 #1 + {{TODO:probe}}」要求 rc==1 且 S1 命中 —— 只有「且」语义能同时满足两处，以冒烟为准） */
function isNotBooted(projectText) {
  if (!projectText) return true; // 连 PROJECT.md 都没有，必然未开机
  const hasTodo = /\{\{TODO:[a-z0-9-]+\}\}/.test(projectText);
  const hasChange = /^### 变更 #\d+：.+/m.test(projectText);
  return hasTodo && !hasChange;
}

const results = [];
/** 登记一条检查结果；--only 模式下由调用方过滤（此处只收全量） */
function add(status, id, name, note) {
  results.push({ id, name, severity: SEVERITY[id], status, note: note || "" });
}

/** S0 已安装：fw 存在且含 START-HERE.md */
function checkS0(ctx) {
  if (ctx.srcRepo) {   // 框架源仓形态（变更 #15）：不走装机态三判
    add("PASS", "S0", "已安装", "框架源仓形态（仓根 START-HERE 在位）");
    return;
  }
  const startHere = join(ctx.fw, "START-HERE.md");
  if (!ctx.hasFw) {
    add("FAIL", "S0", "已安装", `<${ctx.root}/agentteam-next/> 不存在 —— 未安装，先按 START-HERE §一 复制框架`);
  } else if (!existsSync(startHere)) {
    add("FAIL", "S0", "已安装", "agentteam-next/ 存在但缺 START-HERE.md —— 安装不完整");
  } else {
    add("PASS", "S0", "已安装", "agentteam-next/ 与 START-HERE.md 齐备");
  }
}

/** S1 占位残留：根文档 8 件无 {{TODO:}}（未开机降级 INFO） */
function checkS1(ctx, texts) {
  if (isNotBooted(texts.get("PROJECT.md") || null)) {
    add("INFO", "S1", "占位残留", "未开机，S1/S2 降级（PROJECT.md 未填写或 §7 无变更记录）");
    return;
  }
  const hits = [];
  for (const name of ROOT_DOCS) {
    const t = texts.get(name);
    if (!t) continue; // 文档层未落地时跳过该件（S0 只保证 START-HERE）
    const body = stripFencesAndQuotes(t);
    for (const m of body.matchAll(/\{\{TODO:[a-z0-9-]+\}\}/g)) hits.push(`${name}: ${m[0]}`);
  }
  if (hits.length) {
    add("FAIL", "S1", "占位残留", `${hits.length} 处 {{TODO:}} 未开机残留：${hits.slice(0, 6).join("；")}`);
  } else {
    add("PASS", "S1", "占位残留", `根文档 ${ROOT_DOCS.length} 件无占位残留（围栏/引用块已豁免）`);
  }
}

/** S2 变更记录格式：已开机时 §7 编号连续无复用 */
function checkS2(ctx, texts) {
  const projText = texts.get("PROJECT.md") || null;
  if (isNotBooted(projText)) {
    add("INFO", "S2", "变更记录格式", "未开机，S1/S2 降级");
    return;
  }
  const entries = [...projText.matchAll(/^### 变更 #(\d+)：.+/gm)].map((m) => Number(m[1]));
  if (entries.length === 0) {
    add("FAIL", "S2", "变更记录格式", "已开机但 §7 无一条「### 变更 #N：<标题>」格式的变更记录");
    return;
  }
  const dup = entries.filter((n, i) => entries.indexOf(n) !== i);
  if (dup.length) {
    add("FAIL", "S2", "变更记录格式", `变更编号复用：${[...new Set(dup)].join(", ")}`);
    return;
  }
  const max = Math.max(...entries);
  const missing = [];
  for (let n = 1; n <= max; n++) if (!entries.includes(n)) missing.push(n);
  if (missing.length) {
    add("FAIL", "S2", "变更记录格式", `编号断档：缺 ${missing.join(", ")}（如 #3 出现而 #2 缺）`);
  } else {
    add("PASS", "S2", "变更记录格式", `共 ${entries.length} 条变更，编号 1–${max} 连续无复用`);
  }
}

/** S3 误装/单仓形态：agentteam/ 误装(F)、fw/.git 双仓(F)、未建仓(W)、无 .gitattributes 两种位置(W)；D-105③ 放宽双位置，D-107① 分级 detail */
function checkS3(ctx) {
  const problems = []; // F 级
  const suggests = []; // W 级
  if (existsSync(join(ctx.root, "agentteam"))) {
    problems.push("<root>/agentteam/ 目录存在 —— 开发档案误装（v2 单仓，框架只住 agentteam-next/）");
  }
  if (!ctx.srcRepo && existsSync(join(ctx.fw, ".git"))) problems.push("agentteam-next/.git 存在 —— D-011 禁双仓（框架并入项目根仓）");   // 框架源仓：仓根 .git 是 clone 正常态，跳过
  if (!existsSync(join(ctx.root, ".git"))) suggests.push("<root>/.git 不存在 —— 未建仓（START-HERE 步骤 3）");
  const rootAttr = existsSync(join(ctx.root, ".gitattributes"));
  const fwAttr = existsSync(join(ctx.fw, ".gitattributes"));
  if (!rootAttr && !fwAttr) {
    suggests.push("<root>/.gitattributes 与 agentteam-next/.gitattributes 均不存在 —— 建议复制 templates/gitattributes（换行符跨平台保障）");
  }
  const attrNote = rootAttr
    ? "项目根已带 .gitattributes（保护全项目）"
    : fwAttr
      ? "保护面限 <root>/agentteam-next/ 子树：根件缺失，业务代码换行符未受保护 —— 项目含代码请再拷一份到项目根（见 agentteam-next/INSTALL.md 第 2 步）"
      : "";
  if (problems.length) add("FAIL", "S3", "误装/单仓形态", problems.join("；") + (attrNote ? `；${attrNote}` : ""));
  else if (suggests.length) add("WARN", "S3", "误装/单仓形态", suggests.join("；") + (attrNote ? `；${attrNote}` : ""));
  else add("PASS", "S3", "误装/单仓形态", `无误装；单仓形态合规；已建仓；${attrNote}`);
}

/** S4 的 DSH 工具名（代码块里出现这些名字的行才参与参数拼写核对） */
const DSH_CALL_RE = /\b(?:spawn_teammate|team_task_(?:create|update|get|list)|send_message)\b/;
/** 旧拼写规则表：wrong 正则命中即 FAIL，fix 是应写成的正确参数名 */
const WRONG_PARAM_RULES = [
  { re: /\bwriteScopes\b/, fix: "write_scopes" },
  // 比设计字面 revision(?!_) 更严：再带左侧断言，避免把正确拼写 expected_revision 误判进去
  { re: /(?<![A-Za-z0-9_])revision(?![A-Za-z0-9_])/, fix: "expected_revision" },
  { re: /(?<![A-Za-z0-9_])(?<!task_)id(?=\s*:)/, fix: "task_id" },
];

/** 单行参数拼写核对（F2 提取）：返回该行命中的规则 `fix` 名数组，无命中返回空数组 */
function matchWrongParams(line) {
  const fixes = [];
  for (const rule of WRONG_PARAM_RULES) {
    if (rule.re.test(line)) fixes.push(rule.fix);
  }
  return fixes;
}

/** S4 拉起参数拼写：roles 文档代码块内 DSH 调用的参数名与真实 schema 一致 */
function checkS4(ctx, texts) {
  const hits = [];
  const scopeFiles = [...texts.keys()].filter(
    (rel) => rel === "roles/spawn-prompts.md" || /^roles\/[^/]+\/ROLE\.md$/.test(rel),
  );
  for (const rel of scopeFiles) {
    const rows = annotateFences(texts.get(rel).split("\n"));
    for (const r of rows) {
      if (!r.inFence || r.isFenceLine) continue; // 只核代码块内的调用行
      if (!DSH_CALL_RE.test(r.line)) continue;
      for (const fix of matchWrongParams(r.line)) hits.push(`${rel}:${r.no} 参数应为 \`${fix}\``);
    }
  }
  if (hits.length) {
    add("FAIL", "S4", "拉起参数拼写", `DSH 调用参数与真实 schema 不符（${hits.length} 处）：${hits.slice(0, 6).join("；")}`);
  } else {
    add("PASS", "S4", "拉起参数拼写", `已核 ${scopeFiles.length} 份 roles 文档的代码块，参数拼写与 schema 一致`);
  }
}

/** S5 认得的框架顶层名（相对 fw 的路径，第一段必须是它们之一，防把外来路径误判成框架指针） */
const KNOWN_TOP = new Set([
  "START-HERE.md", "README.md", "PROJECT.md", "CODING_STYLE.md", "DOC_CONVENTIONS.md",
  "RELEASE_CHECKLIST.md", "PITFALLS.md", "platform-facts.md", "roles", "tools", "templates",
  "profiles", "workspace", "agentteam-next", "docs",
]);
/** 路径候选的正则：安全字符 + 已知后缀（排除 ~、绝对路径、点开头文件） */
const PATH_SPAN_RE = /^[A-Za-z0-9_\u4e00-\u9fa5][A-Za-z0-9_./\u4e00-\u9fa5-]*\.(md|sh|mjs|gitattributes|gitkeep)$/;
/** `X.md §N` 形态：文件 + 数字（含 N.M 子节）或中文数字章节；§ 两侧空白容忍
 *  （F3：输入先经空白归一化，此处 \s* 为双保险） */
const SECTION_SPAN_RE = /^([A-Za-z0-9_\u4e00-\u9fa5][A-Za-z0-9_./\u4e00-\u9fa5-]*\.md)\s*§\s*(\d+(?:\.\d+)*|[一二三四五六七八九十]+)$/;
/** 中文数字对照（章节头 `## 三、` 形态用） */
const CN_NUM = { "1": "一", "2": "二", "3": "三", "4": "四", "5": "五",
  "6": "六", "7": "七", "8": "八", "9": "九" };

/** 判断目标文件文本里是否有 §N 对应的章节头（## N. / ## N、/ ## 一、 / ### N.M 子节头均算命中） */
function hasSectionHeader(text, sec) {
  if (/^\d/.test(sec)) {
    const top = sec.split(".")[0];
    const pats = [
      new RegExp(`^#{2,6}\\s*${sec.replace(/\./g, "\\.")}[.、\\s]`, "m"),
      new RegExp(`^#{2,6}\\s*${CN_NUM[top] || top}[、.\\s]`, "m"),
    ];
    return pats.some((p) => p.test(text));
  }
  return new RegExp(`^#{2,6}\\s*${sec}[、.\\s]`, "m").test(text);
}

/** 解析一个路径候选的落盘位置；返回绝对路径或 null（不是框架指针则跳过） */
function resolveSpanPath(ctx, span) {
  if (span.startsWith("agentteam-next/"))
    return ctx.srcRepo ? join(ctx.fw, span.slice("agentteam-next/".length)) : join(ctx.root, span); // 带安装前缀：装机态相对项目根；框架源仓按『文件位置』剥前缀落仓根（START-HERE 路径基准声明的指针层落实——单份文档双形态通用，详设 §3.1-#6 与 §3.4 S5 零改动实证两节矛盾，取 #6 哲学侧，R4 报备）
  if (span.includes("/")) {
    const first = span.split("/")[0];
    if (!KNOWN_TOP.has(first)) return null; // 第一段不是框架顶层名，不当成框架指针
    return join(ctx.fw, span); // 相对 fw
  }
  return join(ctx.fw, span); // 裸文件名（如 START-HERE.md）也按 fw 相对
}

/** 处理 `X.md §N` 形态指针（F2 提取）：文件缺失记 F；目标读取失败记 W（无法核验，不崩工具，
 *  口径同 readDocTexts 的容错惯例）；章节头缺失记 W */
function handleSectionSpan(ctx, rel, span, secMatch, missingPaths, missingSections) {
  const target = resolveSpanPath(ctx, secMatch[1]);
  if (!target || !existsSync(target)) {
    missingPaths.push(`${rel} → \`${span}\`（文件不存在）`);
    return;
  }
  let targetText = null;
  try {
    targetText = readFileSync(target, "utf8");
  } catch { /* 读失败不崩工具：按 S5 现有 W 级口径记「无法核验」条目 */ }
  if (targetText === null || !hasSectionHeader(targetText, secMatch[2])) {
    missingSections.push(
      `${rel} → \`${span}\`（${targetText === null ? "目标读取失败，章节头无法核验" : "目标无此章节头"}）`,
    );
  }
}

/** S5 指针有效性：行内代码路径存在（F）；`X.md §N` 章节头存在（W） */
function checkS5(ctx, texts) {
  const missingPaths = [];
  const missingSections = [];
  const productHits = new Set();
  for (const [rel, text] of texts) {
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const span = m[1].trim();
      if (!span || span.includes("\n")) continue;
      // workspace/** 引用一律跳过（运行时才建，可能未建）——路径与 § 形态一体适用
      if (span.startsWith("workspace/") || span.includes("/workspace/")) continue;
      // D-108：产物内件（dist 运行时铺出，混居仓恒无此件）→ 按母版存在性校验，不误判失效
      const productMaster = PRODUCT_PATHS[span];
      if (productMaster) {
        const cand = [join(ctx.root, "agentteam-next", productMaster), join(ctx.root, productMaster)];
        if (cand.some((p) => existsSync(p))) {
          productHits.add(`${span}（母版 templates/${basename(productMaster)}）`);
        } else {
          missingPaths.push(`${rel} → \`${span}\`（产物内件母版缺失：\`${productMaster}\`）`);
        }
        continue;
      }
      // F3（详设 §4.2:176）：「X.md §N」明文形态带空格——先做空白归一化（§ 两侧空白收缩）
      // 再判 § 形态，放行范围仅限 § 两侧空白；其余位置含空格（命令行、散文）仍走下方过滤，不误入
      const norm = span.replace(/\s*§\s*/g, "§");
      const secMatch = norm.match(SECTION_SPAN_RE);
      if (secMatch) {
        handleSectionSpan(ctx, rel, span, secMatch, missingPaths, missingSections);
        continue;
      }
      if (span.includes(" ")) continue; // 含空格的非 § 形态（命令行/句子）不参与路径核对
      if (!PATH_SPAN_RE.test(span)) continue;
      const target = resolveSpanPath(ctx, span);
      if (!target || !existsSync(target)) missingPaths.push(`${rel} → \`${span}\``);
    }
  }
  if (missingPaths.length) {
    add("FAIL", "S5", "指针有效性", `${missingPaths.length} 个路径指针失效：${missingPaths.slice(0, 5).join("；")}`);
  } else if (missingSections.length) {
    add("WARN", "S5", "指针有效性", `${missingSections.length} 个章节锚点落空：${missingSections.slice(0, 5).join("；")}`);
  } else {
    const note = productHits.size
      ? `（workspace/** 已豁免；产物内件 ${[...productHits].join("、")} 母版在框架 templates/，混居仓无此件属正常）`
      : "（workspace/** 已豁免）";
    add("PASS", "S5", "指针有效性", `行内代码路径与 §N 章节锚点全部有效${note}`);
  }
}

/** S6 锚点对照：从 START-HERE 编号表（表格判据行）收集已知锚点，对照全文「见 A-1」类引用 */
function checkS6(ctx, texts) {
  const startHere = texts.get("START-HERE.md");
  if (!startHere) {
    add("SKIP", "S6", "锚点对照", "START-HERE.md 不存在，无从对照（S0 已另判）");
    return;
  }
  // 编号表以表格判据形式分布在 START-HERE（§二.0 状态表＋§三 三档表），无单一标题区可截取；
  // 主路径按「分支编号列」解析＝只从表格行收集（散文提及的 A-x 不算已登记），全篇空表再降级
  const lines = startHere.split("\n");
  const region = lines.filter((l) => /^\s*\|/.test(l)).join("\n");
  const known = new Set([...region.matchAll(/\b[A-C]-\d+\b/g)].map((m) => m[0]));
  if (!known.size) {
    // 编号表解析不出来时降级为全篇收集；再不行就 WARN（不许把全部锚点误判成未知）
    const all = new Set([...startHere.matchAll(/\b[A-C]-\d+\b/g)].map((m) => m[0]));
    if (!all.size) {
      add("WARN", "S6", "锚点对照", "START-HERE 编号表未解析到任何锚点，S6 无法对照（文档层问题）");
      return;
    }
    all.forEach((a) => known.add(a));
  }
  const unknownRefs = [];
  for (const [rel, text] of texts) {
    for (const m of text.matchAll(/(?:见|参见|详见)\s*\*{0,2}([A-C]-\d+)\b/g)) {
      if (!known.has(m[1])) unknownRefs.push(`${rel}: ${m[0]}`);
    }
  }
  if (unknownRefs.length) {
    add("FAIL", "S6", "锚点对照", `${unknownRefs.length} 个未知锚点（不在 START-HERE 编号表）：${unknownRefs.slice(0, 6).join("；")}`);
  } else {
    add("PASS", "S6", "锚点对照", `引用锚点全部登记在案（编号表 ${known.size} 项）`);
  }
}

/** S7 检查点自洽：「正在做:变更 #N」与 §7 该条变更的状态不矛盾（gate-check G3 复用判据） */
function checkS7(ctx, texts) {
  const projText = texts.get("PROJECT.md");
  if (!projText) {
    add("PASS", "S7", "检查点自洽", "无 PROJECT.md，无检查点可核（未开机）");
    return;
  }
  const cp = projText.match(/正在做[:：]\s*变更\s*#\s*(\d+)/);
  if (!cp) {
    add("PASS", "S7", "检查点自洽", "检查点未指向具体变更");
    return;
  }
  const n = cp[1];
  const headRe = new RegExp(`^### 变更 #${n}：`, "m");
  const startIdx = projText.search(headRe);
  if (startIdx < 0) {
    add("FAIL", "S7", "检查点自洽", `检查点写着「正在做:变更 #${n}」，但 §7 里没有这条`);
    return;
  }
  // 截取该条变更的整块文本（到下一条变更头或文末），从中读状态词
  const nextHead = projText.slice(startIdx + 1).search(/^### 变更 #\d+：/m);
  const block = projText.slice(startIdx, nextHead >= 0 ? startIdx + 1 + nextHead : projText.length);
  if (/已交付|已验收|已收口|已完成|验收通过/.test(block)) {
    add("FAIL", "S7", "检查点自洽", `变更 #${n} 已交付/收口，但检查点仍写「正在做」—— 崩溃恢复会被误导`);
  } else {
    add("PASS", "S7", "检查点自洽", `检查点「正在做:变更 #${n}」与 §7 状态一致`);
  }
}

/** S8 模板 token 规范：templates/*.md 的 {{TODO:}} 只许出现在表格数据位或围栏内 */
function checkS8(ctx, texts) {
  const hits = [];
  for (const [rel, text] of texts) {
    if (!rel.startsWith("templates/") || !rel.endsWith(".md")) continue;
    // spawn-prompts.md 豁免由范围天然保证（它在 roles/ 下，不在 templates/）
    for (const r of annotateFences(text.split("\n"))) {
      if (r.inFence) continue; // 围栏内是讲解示例，允许
      if (r.line.trimStart().startsWith(">")) continue; // 引用块与 S1/S11 同口径豁免
      if (!/{{TODO:[a-z0-9-]+\}\}/.test(r.line)) continue;
      if (r.line.trimStart().startsWith("|")) continue; // 表格数据位，允许
      hits.push(`${rel}:${r.no} 说明行裸出现 {{TODO:}}`);
    }
  }
  if (hits.length) add("FAIL", "S8", "模板 token 规范", `${hits.length} 处违规：${hits.slice(0, 6).join("；")}`);
  else add("PASS", "S8", "模板 token 规范", "templates/*.md 的 {{TODO:}} 均在表格数据位或围栏内");
}

/** S9 sync 保护实测：mkdtemp 假项目实测 sync-agentteam.sh 不覆盖 PROJECT.md 与 workspace/ */
function checkS9(ctx) {
  let tmp;
  try {
    tmp = mkdtempSync(join(tmpdir(), "s9-sync-probe-"));
  } catch {
    add("SKIP", "S9", "sync 保护实测", "/tmp 不可写，跳过实测（环境限制，非缺陷）");
    return;
  }
  try {
    const syncSh = join(HERE, "sync-agentteam.sh");
    if (!existsSync(syncSh)) {
      add("FAIL", "S9", "sync 保护实测", "tools/sync-agentteam.sh 不存在，保护无从验证");
      return;
    }
    // 假项目：装好框架目录形态 + 两处「项目实档」标记串
    const proj = join(tmp, "proj");
    mkdirSync(join(proj, "agentteam-next", "workspace", "deliverables"), { recursive: true });
    const markProj = "【S9 项目真实档案-不许覆盖】";
    const markWs = "【S9 工作区标记-不许覆盖】";
    writeFileSync(join(proj, "agentteam-next", "PROJECT.md"), markProj);
    writeFileSync(join(proj, "agentteam-next", "workspace", "deliverables", "mark.md"), markWs);
    const r = spawnSync("bash", [syncSh, proj], { encoding: "utf8", timeout: 60000 });
    if (r.error) {
      add("FAIL", "S9", "sync 保护实测", `sync 起不来：${r.error.message}`);
      return;
    }
    if (r.status !== 0) {
      add("FAIL", "S9", "sync 保护实测", `sync-agentteam.sh rc=${r.status}：${String(r.stderr || "").slice(0, 160)}`);
      return;
    }
    const afterProj = readFileSync(join(proj, "agentteam-next", "PROJECT.md"), "utf8");
    const afterWs = readFileSync(join(proj, "agentteam-next", "workspace", "deliverables", "mark.md"), "utf8");
    const broken = [];
    if (afterProj !== markProj) broken.push("PROJECT.md 被覆盖");
    if (afterWs !== markWs) broken.push("workspace/ 被覆盖");
    if (broken.length) add("FAIL", "S9", "sync 保护实测", broken.join("；") + " —— sync 保护清单失效");
    else add("PASS", "S9", "sync 保护实测", "假项目实测：PROJECT.md 与 workspace/ 标记原样保留");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** S10 散文断裂：段首句中标点或行内孤立右括号（> 引用块外；2026-12-25 腰斩事故同款） */
function checkS10(ctx, texts) {
  const bad = [];
  for (const [rel, text] of texts) {
    const rows = annotateFences(text.split("\n"));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.inFence) continue; // 围栏内是代码/示例，不按散文要求
      const cur = r.line.trim();
      if (cur.startsWith(">")) continue; // 引用块外（设计括注）
      const prev = i > 0 ? rows[i - 1].line.trim() : "";
      if (prev !== "" || cur === "") continue; // 只看段首行
      if (cur.length < 4) continue;
      if (cur.startsWith("|") || cur.startsWith("-") || cur.startsWith("*")) continue;
      // ① 段首就是句中标点 = 前半句被删了
      if (/^[）」』，、；：]/.test(cur)) {
        bad.push(`${rel}:${r.no} 段首是句中标点：「${cur.slice(0, 16)}」`);
        continue;
      }
      // ② 行内孤立右括号 = 上一句被腰斩（2026-12-25 实测事故形态）
      const open = (cur.match(/（/g) || []).length;
      const close = (cur.match(/）/g) || []).length;
      if (close > open && /^[^>|*\-\d]/.test(cur)) {
        bad.push(`${rel}:${r.no} 孤立右括号（前半句丢失？）：「${cur.slice(0, 24)}」`);
      }
    }
  }
  if (bad.length) add("WARN", "S10", "散文断裂", `${bad.length} 处疑似断裂：${bad.slice(0, 5).join("；")}`);
  else add("PASS", "S10", "散文断裂", "无段首句中标点、无孤立右括号");
}

/** S11 期望真源：根文档非围栏文本不得写死「N 项 PASS」类期望数字 */
function checkS11(ctx, texts) {
  const hits = [];
  for (const name of ROOT_DOCS) {
    const t = texts.get(name);
    if (!t) continue;
    const body = stripFencesAndQuotes(t);
    for (const m of body.matchAll(/\b\d+\s*(?:项\s*)?PASS\b|共\s*\d+\s*项通过/g)) {
      const idx = body.indexOf(m[0]);
      hits.push(`${name}: 「${body.slice(Math.max(0, idx - 10), idx + m[0].length + 10).replace(/\s+/g, " ")}」`);
    }
  }
  if (hits.length) {
    add("FAIL", "S11", "期望真源", `${hits.length} 处写死期望数字（必须出自 --json）：${hits.slice(0, 4).join("；")}`);
  } else {
    add("PASS", "S11", "期望真源", "根文档无写死的期望 PASS 数字");
  }
}

/** 只读 git 干跑：cwd=root、10s 超时、失败返回 null（调用方决定 SKIP/FAIL 语义） */
function runGit(root, args) {
  const r = spawnSync("git", args, { cwd: root, timeout: 10000, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

/** 需求文档定位：分件优先、主文件抽取式回退；覆盖三布局（D-104）
 *  v2 装机/源仓 → agentteam-next/workspace/deliverables/、workspace/deliverables/；v1 运行区 → agentteam/workspace/deliverables/
 *  返回 { text, kind: "file"|"section", path } 或 null */
const REQ_DOC_DIRS = ["agentteam-next/workspace/deliverables", "agentteam/workspace/deliverables", "workspace/deliverables"];
function resolveReqDoc(root, n) {
  for (const dir of REQ_DOC_DIRS) {
    const p = join(root, dir, `需求变更说明-变更${n}.md`);
    try { return { text: readFileSync(p, "utf8"), kind: "file", path: `${dir}/需求变更说明-变更${n}.md` }; } catch {}
  }
  let foundMain = null;
  for (const dir of REQ_DOC_DIRS) {
    let text;
    try { text = readFileSync(join(root, dir, "需求变更说明.md"), "utf8"); } catch { continue; }
    foundMain = foundMain || `${dir}/需求变更说明.md`;
    const hit = text.match(new RegExp(`^##\\s*变更\\s*#${n}\\b[^\\n]*$`, "m"));   // 主文件内「## 变更 #N」整节
    if (!hit) continue;
    const rest = text.slice(hit.index);
    const end = rest.slice(1).search(/\n##\s/);          // 到下一个二级标题或文末为止
    return { text: end === -1 ? rest : rest.slice(0, end + 1), kind: "section", path: `${dir}/需求变更说明.md（§变更 #${n}）` };
  }
  return foundMain ? { text: "", kind: "no-section", path: foundMain } : null;   // 主文件在但缺该变更节
}

/** 影响面小节抽取：v1「## 3. 变更内容与影响面」或 v2「### #N-3 影响范围（§3）」式小节 */
function extractScopeBlock(text) {
  const v1 = text.match(/##\s*3\.\s*变更内容与影响面([\s\S]*?)(?=\n##\s|$)/);
  if (v1) return { block: v1[1], heading: "§3 变更内容与影响面" };
  const v2 = text.match(/^#{2,4}[^\n]*影响范围[^\n]*$/m);
  if (v2) {
    const lines = text.slice(v2.index).split("\n");
    const level = (lines[0].match(/^#+/) || [""])[0].length;
    const body = [];
    for (let i = 1; i < lines.length; i++) {
      const lv = (lines[i].match(/^#+/) || [""])[0].length;
      if (lv && lv <= level) break;                       // 同级或更高级标题 = 小节结束
      body.push(lines[i]);
    }
    return { block: body.join("\n"), heading: lines[0].replace(/^#+\s*/, "").trim() };
  }
  return null;
}

/** 解析需求文档影响面列：反引号路径 token 去重，并记每 token 所在行是否带〔冻结区〕标注（D-033 口径：§3 才是清单）
 *  返回 { ok:true, items, doc } 或 { ok:false, reason:"missing"|"no-scope"|"no-token", doc }（D-104：三态可区分，S12 据此判 FAIL） */
function parseChangeScope(root, n) {
  const doc = resolveReqDoc(root, n);
  if (!doc) return { ok: false, reason: "missing", doc: null };
  if (doc.kind === "no-section") return { ok: false, reason: "no-section", doc };
  const sec = extractScopeBlock(doc.text);
  if (!sec) return { ok: false, reason: "no-scope", doc };
  const out = [];
  for (const line of sec.block.split("\n")) {
    // 收全反引号 token 再 filter（D-036：含 / 的路径，或以 . 开头的仓根散件如 .gitignore；其余非路径 token 排除）
    for (const tok of line.matchAll(/`([^\s`]+)`/g)) {
      const p = tok[1];
      if (!(p.includes("/") || p.startsWith("."))) continue;
      if (!out.some((x) => x.path === p)) out.push({ path: p, frozen: /〔冻结区〕/.test(line) });
    }
  }
  if (!out.length) return { ok: false, reason: "no-token", doc };
  return { ok: true, items: out, doc, heading: sec.heading };
}

/** 冻结区（D-033 Q3 全冻；前缀 agentteam-next/ 拼接后与仓根相对路径比对） */
const FROZEN = [
  "START-HERE.md", "DOC_CONVENTIONS.md", "RELEASE_CHECKLIST.md", "PITFALLS.md",
  "README.md", "CHANGELOG.md", "VERSION",
  "roles/PLAYBOOK.md", "roles/spawn-prompts.md",
  "roles/lead/ROLE.md", "roles/analyst/ROLE.md", "roles/arch/ROLE.md",
  "roles/dev/ROLE.md", "roles/reviewer/ROLE.md", "roles/qa/ROLE.md",
];   // 判定：f => FROZEN.includes(f.replace(/^agentteam-next\//, ""))

/** S12 改动面对拍：磁盘改动集 vs 需求文档 §3 清单，五分支判定（详设 §2.5；冻结区机制 D-033） */
function checkS12(ctx) {
  // 入口 SKIP 序（沿 C3 未声明降级先例）：仅「未声明 --change」降级 SKIP；声明了变更却取不到影响面 → FAIL（D-104：护栏静默失效不可接受）
  if (ctx.change === null) { add("SKIP", "S12", "改动面对拍", "未声明 --change=<N>，改动面对拍跳过"); return; }
  const parsed = parseChangeScope(ctx.root, ctx.change);
  if (!parsed.ok) {
    const where = REQ_DOC_DIRS.map((d) => `${d}/需求变更说明{,-变更${ctx.change}}.md`).join("｜");
    const msg = parsed.reason === "missing"
      ? `已声明 --change=${ctx.change} 但找不到需求文档：${where}`
      : parsed.reason === "no-section"
        ? `需求文档 ${parsed.doc.path} 内无「## 变更 #${ctx.change}」节`
      : parsed.reason === "no-scope"
        ? `需求文档 ${parsed.doc.path} 内无影响面小节（须「## 3. 变更内容与影响面」或「### #N-3 影响范围」）`
        : `需求文档影响面小节 ${parsed.doc.path} 内无路径 token（受影响文件须用反引号写出）`;
    add("FAIL", "S12", "改动面对拍", msg);
    return;
  }
  const scope = parsed.items;
  // 改动面来源：status --porcelain（含未跟踪，R 行取 new）∪ diff --name-only，去重
  const changed = new Set();
  // -z + quotePath=false：非 ASCII 路径（本仓全是中文文档名）不被转义成 \351\234\200 这类八进制，否则永远匹配不上清单（D-104 ③）
  const st = runGit(ctx.root, ["-c", "core.quotePath=false", "status", "--porcelain", "-z", "--untracked-files=all"]);
  if (st !== null) {
    const recs = st.split("\0");
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (!r || r.length < 4) continue;
      const xy = r.slice(0, 2);
      changed.add(r.slice(3));                                   // 第 3 字符起即路径（R/C 记录的新名）
      if (/[RC]/.test(xy)) i += 1;                               // 重命名/复制：紧跟一条旧名记录，跳过
    }
  }
  const df = runGit(ctx.root, ["-c", "core.quotePath=false", "diff", "--name-only", "-z"]);
  if (df !== null) for (const p of df.split("\0")) if (p) changed.add(p);
  if (changed.size === 0) { add("PASS", "S12", "改动面对拍", "工作区干净，无改动"); return; }
  // 五分支判定树（每磁盘改动文件，优先序自上而下）
  const scopePaths = new Set(scope.map((x) => x.path));
  const frozenScope = new Set(scope.filter((x) => x.frozen).map((x) => x.path));
  // 数据面/台账面（不判越界，只记容忍级 WARN）：agentteam-next/workspace/** 与 PROJECT.md 等每次变更都必然改写（D-104 ④）
  const DORMANT = /^(workspace\/|PROJECT\.md$|\.gitignore$|\.gitattributes$)/;
  let legal = 0, frozenLegal = 0;
  const tolerated = [];
  for (const f of [...changed].sort()) {
    const rel = f.startsWith("agentteam-next/") ? f.slice("agentteam-next/".length) : null;
    const frozen = rel !== null && FROZEN.includes(rel);
    if (scopePaths.has(f) && !frozen) legal += 1;                                        // ①清单内普通件
    else if (frozen && frozenScope.has(f)) frozenLegal += 1;                             // ②冻结区且行带〔冻结区〕
    else if (frozen) add("FAIL", "S12", "改动面对拍", `冻结区改动未声明：${f}（须在需求文档 §3 影响范围列明列并加〔冻结区〕标注）`);
    else if (rel !== null && !DORMANT.test(rel)) add("FAIL", "S12", "改动面对拍", `框架面越界：${f} 不在当前变更 §3 清单`);
    else tolerated.push(f);                                                              // ③台账/项目工作区：容忍级
  }
  if (tolerated.length) add("WARN", "S12", "改动面对拍", `台账/工作区改动 ${tolerated.length} 件未列入 §3（容忍级）：${tolerated.slice(0, 4).join("；")}${tolerated.length > 4 ? " 等" : ""}`);
  if (legal + frozenLegal > 0) add("PASS", "S12", "改动面对拍", `磁盘改动 ${legal + frozenLegal} 件 ⊆ 变更 §3 清单`);
  if (frozenLegal > 0) {
    const approve = parsed.doc.text.match(/批准依据[^\n]*?(D-\d{3})/);          // 优先「批准依据 D-xxx」（D-104 ①）
    const basis = approve ? approve[1] : (parsed.doc.text.match(/D-\d{3}/) || ["需求文档拍板记录"])[0];
    add("INFO", "S12", "改动面对拍", `冻结区改动 ${frozenLegal} 件，批准依据＝${basis}`);
  }
}

/** 四格计数汇总（selfcheck/gate-check 共用；INFO/SKIP 统计入 skip，JSON 形状只有四格） */
export function summarize(list) {
  const s = { fail: 0, warn: 0, pass: 0, skip: 0 };
  for (const r of list) {
    if (r.status === "FAIL") s.fail += 1;
    else if (r.status === "WARN") s.warn += 1;
    else if (r.status === "PASS") s.pass += 1;
    else s.skip += 1;
  }
  return s;
}

/** 人工可读输出（selfcheck/gate-check 共用）；failMsg 为有 FAIL 时的收尾提示 */
export function printHuman(list, failMsg) {
  for (const r of list) {
    const icon = { PASS: "✅", FAIL: "❌", WARN: "⚠️ " }[r.status] || "⏭️ ";
    process.stdout.write(`${icon} ${r.id} [${r.status}] ${r.name}\n`);
    if (r.note) process.stdout.write(`      ${r.note}\n`);
  }
  const s = summarize(list);
  process.stdout.write(`\n${s.pass} PASS / ${s.warn} WARN / ${s.fail} FAIL / ${s.skip} SKIP\n`);
  if (failMsg) process.stdout.write(`${failMsg}\n`);
}

/** 组装并输出结果 JSON（机器可读形状见详设 §4.1）；list 为 --only 过滤后的实跑集合 */
function buildJson(ctx, list) {
  return {
    tool: TOOL, version: VERSION, root: ctx.root, checks: list,
    summary: summarize(list), totalChecks: list.length,
  };
}

/** 主流程：解析 → 布局 → 逐项检查 → 输出 → 退出码 */
export async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`✗ ${(e && e.message) || e}`);
    console.error(`  合法用法：node selfcheck.mjs <项目根> [--json] [--only=<${CHECK_IDS.join("|")}>]`);
    process.exit(2);
  }
  // 项目根本身必须存在（测试矩阵：root 不存在 → exit 2）
  if (!existsSync(args.root) || !statSync(args.root).isDirectory()) {
    console.error(`✗ 项目根不存在或不是目录：${args.root}`);
    process.exit(2);
  }
  const ctx = resolveLayout(args.root);
  ctx.change = args.change;
  const texts = readDocTexts(ctx.fw, null);
  checkS0(ctx);
  checkS1(ctx, texts);
  checkS2(ctx, texts);
  checkS3(ctx);
  checkS4(ctx, texts);
  checkS5(ctx, texts);
  checkS6(ctx, texts);
  checkS7(ctx, texts);
  checkS8(ctx, texts);
  checkS9(ctx);
  checkS10(ctx, texts);
  checkS11(ctx, texts);
  checkS12(ctx);
  // fw 缺失时文档类检查无从谈起：把 S4–S8/S10/S12 标成 SKIP，避免假 PASS
  if (!ctx.hasFw) {
    for (const [id, name] of [["S4", "拉起参数拼写"], ["S5", "指针有效性"], ["S6", "锚点对照"],
      ["S7", "检查点自洽"], ["S8", "模板 token 规范"], ["S10", "散文断裂"], ["S11", "期望真源"],
      ["S12", "改动面对拍"]]) {
      if (!results.some((r) => r.id === id)) add("SKIP", id, name, "fw 不存在，该项无从检查");
    }
  }
  // F1 --only 过滤（详设 §4.2:184）：收集完成后按 args.only 过滤，
  // totalChecks / 通过失败计数 / 退出码只反映实跑集合
  const shown = args.only ? results.filter((r) => r.id === args.only) : results;
  const data = buildJson(ctx, shown);
  if (args.json) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  } else {
    printHuman(shown, data.summary.fail ? "有 FAIL —— 照提示逐条修，改完重跑。" : null);
  }
  process.exit(data.summary.fail ? 1 : data.summary.warn ? 2 : 0);
}

// 作为 CLI 直跑时执行 main；被 import 时不自动跑（可测性）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`✗ selfcheck 内部错误：${(e && e.stack) || e}`);
    process.exit(1);
  });
}
