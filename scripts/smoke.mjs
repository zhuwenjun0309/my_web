#!/usr/bin/env node
// 一条命令跑完全部本地验收：类型检查 → 构建 → 起静态服务 → S1–S13 → 汇总
// 谁会调它：人、deploy.yml 的 verify-and-build job
// 边界：不改源码（S9 临时造一个 .md，跑完必删）；dist/ 由 npm run build 生成；退出码 0=全绿 / 1=有 FAIL 或 SKIP
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConstsText, readSiteBase } from './lib/config.mjs';
import { firstParagraph } from './lib/html.mjs';
import { startStaticServer } from './lib/static-server.mjs';
import { withBrowser } from './lib/browser.mjs';
import { CHECKS } from './lib/checks.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');
const POSTS_DIR = path.join(ROOT, 'src', 'content', 'posts');
const PORT = 4321;
/** 上一轮被打断时可能残留的夹具（P0 清掉并记 WARN） */
const LEFTOVER_FIXTURE = 'smoke-ac07.md';

/** 带错误码的 Error：main 里统一打印 [E-XXX] 前缀，与详设 §6.7 的错误码表对齐 */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** 中日韩字符按 2 列宽计算，让「标题 + 点线」在不同标题下仍然对齐 */
function displayWidth(text) {
  let width = 0;
  for (const char of text) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(char) ? 2 : 1;
  }
  return width;
}

/** 对齐输出一行：[S1] 标题 ....... PASS  (补充) */
function printLine(label, status, detail = '') {
  const dots = '.'.repeat(Math.max(2, 58 - displayWidth(label)));
  const tail = detail ? `  (${detail})` : '';
  console.log(`${label} ${dots} ${status}${tail}`);
}

/** 极简 frontmatter 解析：只取 S1–S13 需要的四个字段（不引 YAML 库，AD-007） */
function parsePost(fileName) {
  const raw = readFileSync(path.join(POSTS_DIR, fileName), 'utf8');
  const matched = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!matched) throw codedError('E-MD-FRONTMATTER', `${fileName} 缺少 --- 包裹的 frontmatter`);
  const meta = {};
  for (const line of matched[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (pair) meta[pair[1]] = pair[2].trim();
  }
  const title = (meta.title ?? '').replace(/^['"]|['"]$/g, '');
  const tags = (meta.tags ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  const body = matched[2];
  return { id: fileName.replace(/\.md$/, ''), title, tags, body, firstParagraph: firstParagraph(body) };
}

/** P0 预检：base / 文案常量 / 文章清单 / 浏览器可用性；任何一条不满足都别急着构建 */
async function prepareContext() {
  const basePath = readSiteBase(path.join(ROOT, 'astro.config.mjs'));
  if (basePath !== '/my_web') {
    throw codedError('E-BASE-MISMATCH', `astro.config.mjs 的 base 是「${basePath}」，期望 /my_web（GitHub Pages 子路径）`);
  }
  let consts;
  try {
    consts = readConstsText(path.join(ROOT, 'src', 'consts.ts'));
  } catch (error) {
    throw codedError('E-CONSTS-PARSE', error.message);
  }
  if (!existsSync(POSTS_DIR)) throw codedError('E-NO-POSTS', `找不到内容目录 ${POSTS_DIR}`);
  const posts = readdirSync(POSTS_DIR)
    .filter((name) => name.endsWith('.md'))
    .map(parsePost);
  if (!posts.length) throw codedError('E-NO-POSTS', 'src/content/posts/ 里一篇文章都没有');
  const warnings = [];
  const leftover = path.join(POSTS_DIR, LEFTOVER_FIXTURE);
  if (existsSync(leftover)) {
    rmSync(leftover, { force: true });
    warnings.push(`清掉了上轮残留的 ${LEFTOVER_FIXTURE}`);
  }
  let browser = true;
  try {
    await withBrowser(async () => null);
  } catch {
    browser = false; // 缺浏览器：S7/S13 记 SKIP，不算 FAIL（但最终 rc 仍是 1，见 P6）
  }
  return {
    rootDir: ROOT,
    distDir: DIST,
    postsDir: POSTS_DIR,
    url: `http://127.0.0.1:${PORT}`,
    basePath,
    consts,
    posts,
    browser,
    dirtyBuild: false,
    warnings,
  };
}

/** 跑一条 npm script / npx 命令，返回 rc（不抛，由调用方判） */
// ASTRO_TELEMETRY_DISABLED：本机沙箱写不了 ~/.config/astro（astro 会因 mkdir 失败而中断），
// 同时 CI 里也少一次无意义外联；这是环境适配，不影响构建结果
const CHILD_ENV = { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' };

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', env: CHILD_ENV });
  return { rc: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

/** P1：构建一次；rc≠0 或 dist/index.html 缺失都直接终止（类型检查在 S14，不再重复跑一遍） */
function buildStage(ctx) {
  const built = run('npm', ['run', 'build']);
  printLine('[P1] 构建 npm run build', built.rc === 0 ? 'PASS' : 'FAIL', `rc=${built.rc}`);
  if (built.rc !== 0) {
    console.log(built.output.trim().split('\n').slice(-15).map((line) => `      ${line}`).join('\n'));
    throw codedError('E-BUILD-FAIL', 'npm run build 失败');
  }
  if (!existsSync(path.join(ctx.distDir, 'index.html'))) {
    throw codedError('E-NO-DIST', '构建成功但 dist/index.html 不存在');
  }
}

/** P3–P5：跑检查项，边跑边打印；任何一项抛异常都按 FAIL 记（不中断，一次看全） */
async function runChecks(ctx, items) {
  const tally = { pass: 0, fail: 0, skip: 0 };
  const failures = [];
  for (const item of items) {
    const label = `[${item.id}] ${item.title}`;
    let result;
    try {
      result = await item.run(ctx);
    } catch (error) {
      result = { ok: false, reason: `检查自身抛异常：${error.message}` };
    }
    if (result.ok === true) {
      tally.pass += 1;
      printLine(label, 'PASS ', result.detail ?? '');
    } else if (result.ok === null) {
      tally.skip += 1;
      printLine(label, 'SKIP ', result.skip ?? '');
    } else {
      tally.fail += 1;
      failures.push(`${item.id} ${item.title}`);
      printLine(label, 'FAIL ', String(result.reason ?? '').slice(0, 120));
      console.log(`      原因：${result.reason}`);
    }
  }
  return { tally, failures };
}

async function main() {
  const startedAt = Date.now();
  let ctx;
  try {
    ctx = await prepareContext();
  } catch (error) {
    console.error(`\n[${error.code ?? 'E-UNKNOWN'}] ${error.message}`);
    process.exit(1);
  }
  if (ctx.browser === false) printLine('[P0] 浏览器', 'WARN ', '未安装 chromium，S7/S13 将 SKIP');

  printLine('[P0] 预检', 'PASS', `base=${ctx.basePath}，文章 ${ctx.posts.length} 篇`);
  buildStage(ctx);

  let server;
  try {
    server = await startStaticServer({ root: ctx.distDir, basePath: ctx.basePath, port: PORT });
  } catch (error) {
    console.error(`\n[${error.code ?? 'E-SERVER-START'}] ${error.message}`);
    process.exit(1);
  }

  const tally = { pass: 0, fail: 0, skip: 0 };
  const failures = [];
  try {
    // P3＝S1–S8（只读）；P4＝S9（会重建 dist）；P5＝S10–S15（在 S9 重建后的干净产物上跑）
    for (const group of [CHECKS.slice(0, 8), CHECKS.slice(8, 9), CHECKS.slice(9)]) {
      const result = await runChecks(ctx, group);
      tally.pass += result.tally.pass;
      tally.fail += result.tally.fail;
      tally.skip += result.tally.skip;
      failures.push(...result.failures);
    }
  } finally {
    await server.close();
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  const warn = ctx.warnings.length + (ctx.browser ? 0 : 1);
  console.log(
    `总计 PASS=${tally.pass} FAIL=${tally.fail} SKIP=${tally.skip} WARN=${warn}（耗时 ${seconds}s）`,
  );
  for (const warning of ctx.warnings) console.log(`      WARN：${warning}`);
  if (ctx.dirtyBuild) console.log('      WARN：S9 收尾重建失败，dist/ 可能不干净');
  if (failures.length) console.log(`      失败项：${failures.join('、')}`);
  process.exit(tally.fail === 0 && tally.skip === 0 && !ctx.dirtyBuild ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n[E-UNKNOWN] 冒烟脚本异常退出：${error.stack ?? error.message}`);
  process.exit(1);
});
