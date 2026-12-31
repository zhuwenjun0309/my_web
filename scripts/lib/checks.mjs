// S1–S16 断言实现：每个 check(ctx) 返回 { ok:true, detail } | { ok:false, reason } | { ok:null, skip }
// 谁会调它：scripts/smoke.mjs 的 P3/P4/P5 阶段
// 边界：只读 dist/ 与本地服务；唯一例外是 S9 临时造一个 .md 再删（夹具必须真进内容目录才算数）；S16 纯内存
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fetchPage } from './http.mjs';
import { extractTitle, hasViewportMeta, resolveInternalLinks, resolveInternalRefs, extractVisibleText } from './html.mjs';
import { measureWidth, collectErrors, withBrowser } from './browser.mjs';

/** 期望的部署地址前缀：GitHub Pages + base=/my_web（FR-012）；RSS 绝对 URL 与 S13 都按它判 */
const EXPECTED_ORIGIN = 'https://zhuwenjun0309.github.io';
/** S9 夹具标记：标题与正文**都**带它（只写正文的话详情页才 1 个 HTML，判据永远不达标） */
const MARKER = 'SMOKE-20261231';
const FIXTURE_FILE = 'smoke-ac07.md';
const SKIP_HINT = '未安装 Playwright 的 chromium（npx playwright install chromium），本条记 SKIP';

const ok = (detail) => ({ ok: true, detail });
const fail = (reason) => ({ ok: false, reason });
const skip = (reason) => ({ ok: null, skip: reason });

const homeUrl = (ctx) => `${ctx.url}${ctx.basePath}/`;
const urlOfPath = (ctx, pathname) => `${ctx.url}${pathname}`;
const postPathOf = (ctx, id) => `${ctx.basePath}/posts/${id}/`;
const postsIndexPathOf = (ctx) => `${ctx.basePath}/posts/`;
const tagsIndexPathOf = (ctx) => `${ctx.basePath}/tags/`;

/** dist 内相对路径 → 它被访问时的 URL（S6 用它解析相对链接） */
function pageUrlOfFile(ctx, relPath) {
  const posix = relPath.split(path.sep).join('/');
  if (posix === 'index.html') return homeUrl(ctx);
  if (posix.endsWith('/index.html')) return `${ctx.url}${ctx.basePath}/${posix.slice(0, -'index.html'.length)}`;
  return `${ctx.url}${ctx.basePath}/${posix}`;
}

/** 递归列出目录下指定后缀的文件（相对路径，稳定排序＝输出可复现） */
function walkFiles(dir, suffix) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((rel) => rel.endsWith(suffix)).sort();
}

const readDist = (ctx, rel) => readFileSync(path.join(ctx.distDir, rel), 'utf8');

/** 首页 → 列表页：返回列表页路径与响应；找不到列表入口说明导航断了 */
async function fetchListPage(ctx) {
  const home = await fetchPage(homeUrl(ctx));
  const listPath = resolveInternalLinks(home.body, homeUrl(ctx), ctx.basePath).find((p) => p.endsWith('/posts/'));
  if (!listPath) return { listPath: null, page: null };
  return { listPath, page: await fetchPage(urlOfPath(ctx, listPath)) };
}

/** 从某页 HTML 里取第一个文章详情路径（列表页用例） */
function firstPostPath(ctx, html, pageUrl) {
  return resolveInternalLinks(html, pageUrl, ctx.basePath)
    .find((p) => p.startsWith(`${ctx.basePath}/posts/`) && p !== postsIndexPathOf(ctx)) ?? null;
}

/** S1 首页：200 + 标题全等站名 + viewport + 页面文本含站名与说明 */
async function checkHome(ctx) {
  const page = await fetchPage(homeUrl(ctx));
  if (page.status !== 200) return fail(`首页状态 ${page.status}（期望 200）`);
  const title = extractTitle(page.body);
  if (title !== ctx.consts.SITE_TITLE) return fail(`首页 <title>「${title}」≠ 站名「${ctx.consts.SITE_TITLE}」`);
  if (!hasViewportMeta(page.body)) return fail('首页缺少 <meta name="viewport" content="width=device-width…">');
  const text = extractVisibleText(page.body);
  if (!text.includes(ctx.consts.SITE_TITLE)) return fail('首页可见文本里没有站名');
  if (!text.includes(ctx.consts.SITE_TAGLINE)) return fail('首页可见文本里没有一句说明');
  return ok(`200，标题「${title}」`);
}

/** S2 列表页：200 + 每篇文章标题可见 + 每篇文章都有详情链接 */
async function checkListPage(ctx) {
  const { listPath, page } = await fetchListPage(ctx);
  if (!listPath) return fail('首页没有指向文章列表的链接（期望以 /posts/ 结尾）');
  if (page.status !== 200) return fail(`列表页 ${listPath} 状态 ${page.status}`);
  const text = extractVisibleText(page.body);
  const noTitle = ctx.posts.filter((post) => !text.includes(post.title));
  if (noTitle.length) return fail(`列表页缺文章标题：${noTitle.map((p) => p.id).join('、')}`);
  const links = resolveInternalLinks(page.body, urlOfPath(ctx, listPath), ctx.basePath);
  const noLink = ctx.posts.filter((post) => !links.includes(postPathOf(ctx, post.id)));
  if (noLink.length) return fail(`列表页缺详情链接：${noLink.map((p) => p.id).join('、')}`);
  return ok(`${ctx.posts.length} 篇，标题与链接齐全`);
}

/** S3 详情页：200 + 标题 + 首段文字 + 返回文章列表的链接 */
async function checkPostPage(ctx) {
  const { listPath, page } = await fetchListPage(ctx);
  const postPath = page && listPath ? firstPostPath(ctx, page.body, urlOfPath(ctx, listPath)) : null;
  if (!postPath) return fail('列表页没有文章详情链接');
  const id = postPath.slice(`${ctx.basePath}/posts/`.length).replace(/\/$/, '');
  const post = ctx.posts.find((item) => item.id === id);
  if (!post) return fail(`详情链接 ${postPath} 对应不到任何 .md（id=${id}）`);
  const detail = await fetchPage(urlOfPath(ctx, postPath));
  if (detail.status !== 200) return fail(`详情页 ${postPath} 状态 ${detail.status}`);
  const text = extractVisibleText(detail.body);
  if (!text.includes(post.title)) return fail(`详情页没有标题「${post.title}」`);
  if (!post.firstParagraph) return fail(`无法从 ${post.id}.md 抽首段（内容是否为空？）`);
  if (!text.includes(post.firstParagraph)) return fail(`详情页没有首段「${post.firstParagraph}」（正文没渲染或被改写）`);
  const back = resolveInternalLinks(detail.body, urlOfPath(ctx, postPath), ctx.basePath);
  if (!back.includes(postsIndexPathOf(ctx)) && !back.includes(`${ctx.basePath}/`)) return fail('详情页没有回到文章列表或首页的链接');
  return ok(`/posts/${id}/，标题与首段都在`);
}

/** S4 404：dist/404.html 真实存在 + 未知路径返回 404 + 页内有返回首页链接与站名 */
async function checkNotFound(ctx) {
  if (!existsSync(path.join(ctx.distDir, '404.html'))) return fail('dist/404.html 不存在（GitHub Pages 的 404 就靠这个文件）');
  const probe = `${ctx.url}${ctx.basePath}/no-such-page-20261231/`;
  const page = await fetchPage(probe);
  if (page.status !== 404) return fail(`未知路径状态 ${page.status}（期望 404）`);
  if (!extractVisibleText(page.body).includes(ctx.consts.SITE_TITLE)) return fail('404 页里没有站名（页头没渲染？）');
  if (!resolveInternalLinks(page.body, probe, ctx.basePath).includes(`${ctx.basePath}/`)) return fail('404 页没有回到首页的链接');
  return ok('404 状态与页面都对');
}

/** S5 导航闭环：首页 → 列表 → 详情 → 首页，每跳都 200 */
async function checkNavChain(ctx) {
  const home = await fetchPage(homeUrl(ctx));
  if (home.status !== 200) return fail(`首页状态 ${home.status}`);
  const listPath = resolveInternalLinks(home.body, homeUrl(ctx), ctx.basePath).find((p) => p.endsWith('/posts/'));
  if (!listPath) return fail('首页 → 列表：没找到列表链接');
  const list = await fetchPage(urlOfPath(ctx, listPath));
  if (list.status !== 200) return fail(`首页 → 列表：${listPath} 状态 ${list.status}`);
  const postPath = firstPostPath(ctx, list.body, urlOfPath(ctx, listPath));
  if (!postPath) return fail('列表 → 详情：没找到详情链接');
  const detail = await fetchPage(urlOfPath(ctx, postPath));
  if (detail.status !== 200) return fail(`列表 → 详情：${postPath} 状态 ${detail.status}`);
  const back = resolveInternalLinks(detail.body, urlOfPath(ctx, postPath), ctx.basePath);
  const backPath = back.includes(`${ctx.basePath}/`) ? `${ctx.basePath}/` : postsIndexPathOf(ctx);
  const backPage = await fetchPage(urlOfPath(ctx, backPath));
  if (backPage.status !== 200) return fail(`详情 → ${backPath}：状态 ${backPage.status}`);
  return ok('4 跳全 200');
}

/** S6 站内死链：扫描全部 HTML 的 <a href>/link/img/script，逐个请求，只接受 2xx */
async function checkDeadLinks(ctx) {
  const targets = new Map();
  for (const rel of walkFiles(ctx.distDir, '.html')) {
    const html = readDist(ctx, rel);
    const pageUrl = pageUrlOfFile(ctx, rel);
    for (const pathname of [...resolveInternalLinks(html, pageUrl, ctx.basePath), ...resolveInternalRefs(html, pageUrl, ctx.basePath)]) {
      if (!targets.has(pathname)) targets.set(pathname, rel);
    }
  }
  const problems = [];
  for (const [pathname, from] of targets) {
    const status = (await fetchPage(urlOfPath(ctx, pathname))).status;
    if (status >= 200 && status < 300) continue;
    // 3xx 几乎总是「相对链接少了结尾斜杠」，直接给出人话提示
    problems.push(status >= 300 && status < 400 ? `${pathname}（${from}）→ ${status}，多半是相对链接少了结尾斜杠` : `${pathname}（${from}）→ ${status}`);
    if (problems.length >= 5) break; // 只报前 5 条：再多的信息量边际为零
  }
  return problems.length ? fail(`${problems.length} 处死链：${problems.join('；')}`) : ok(`扫了 ${targets.size} 个站内目标`);
}

/** S7 两档宽度（320/430）无横向溢出、且无控制台报错 */
async function checkOverflow(ctx) {
  if (!ctx.browser) return skip(SKIP_HINT);
  const { listPath, page: listPage } = await fetchListPage(ctx);
  const postsUrl = urlOfPath(ctx, postsIndexPathOf(ctx));
  const tagsUrl = urlOfPath(ctx, tagsIndexPathOf(ctx));
  const tagPath = resolveInternalLinks((await fetchPage(tagsUrl)).body, tagsUrl, ctx.basePath)
    .find((p) => p.startsWith(`${ctx.basePath}/tags/`) && p !== tagsIndexPathOf(ctx));
  const probe = `${ctx.url}${ctx.basePath}/no-such-page-20261231/`; // 故意访问的 404 页：它自己会往控制台打一条 404，必须撇开
  const paths = [homeUrl(ctx), postsUrl,
    urlOfPath(ctx, (listPage && firstPostPath(ctx, listPage.body, urlOfPath(ctx, listPath))) ?? postsIndexPathOf(ctx)),
    tagsUrl, probe];
  if (tagPath) paths.push(urlOfPath(ctx, tagPath));
  const problems = [];
  await withBrowser(async (browser) => {
    for (const width of [320, 430]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'light' });
      const errors = collectErrors(page);
      for (const target of paths) {
        const pageErrors = errors.pageerror.length;
        const consoleErrors = errors.console.length;
        await page.goto(target, { waitUntil: 'load' });
        const measured = await measureWidth(page);
        if (measured.scrollWidth > measured.clientWidth + 1) {
          problems.push(`${width}px ${target.replace(ctx.url, '')} 横向溢出 ${measured.scrollWidth}>${measured.clientWidth}（${measured.overflowing.join(',')}）`);
        }
        // 只算这一跳新产生的报错；访问 404 页时浏览器自己打的「资源 404」不算页面出错（那是本条的测试输入）
        const fresh = [...errors.pageerror.slice(pageErrors), ...errors.console.slice(consoleErrors)]
          .filter((message) => !(target === probe && /Failed to load resource.*404/.test(message)));
        if (fresh.length) problems.push(`${width}px ${target.replace(ctx.url, '')} 控制台报错：${fresh.slice(0, 2).join(' / ')}`);
      }
      await page.close();
    }
  });
  return problems.length ? fail(problems.slice(0, 4).join('；')) : ok(`${paths.length} 页 × 2 档均无溢出、无报错`);
}

/** S8 禁 JS 也能读：纯 HTML 文本里必须有站名/全部标题/详情首段（= curl 可见） */
async function checkNoJsReadable(ctx) {
  if (!extractVisibleText((await fetchPage(homeUrl(ctx))).body).includes(ctx.consts.SITE_TITLE)) {
    return fail('首页文本里没有站名（内容靠 JS 渲染？）');
  }
  const { listPath, page } = await fetchListPage(ctx);
  if (!listPath || page.status !== 200) return fail('取不到文章列表页');
  const listText = extractVisibleText(page.body);
  const missing = ctx.posts.filter((post) => !listText.includes(post.title));
  if (missing.length) return fail(`列表页文本缺标题：${missing.map((p) => p.id).join('、')}`);
  const postPath = firstPostPath(ctx, page.body, urlOfPath(ctx, listPath));
  const post = ctx.posts.find((item) => postPathOf(ctx, item.id) === postPath);
  if (!post) return fail('列表页第一个详情链接对应不到 .md');
  const detailText = extractVisibleText((await fetchPage(urlOfPath(ctx, postPath))).body);
  if (!detailText.includes(post.title) || !detailText.includes(post.firstParagraph)) return fail(`详情页文本缺标题或首段（${post.id}）`);
  return ok('首页/列表/详情文本齐全');
}

/** 跑一次构建，返回 rc（S9 要跑两趟：造夹具、删夹具） */
function runBuild(ctx) {
  const built = spawnSync('npm', ['run', 'build'], { cwd: ctx.rootDir, encoding: 'utf8', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  return built.status ?? 1;
}

/** 含标记的产物文件数：html 与 xml 都算（标记写进了标题，所以列表页/首页/rss 也会命中） */
const MARKER_SUFFIXES = ['.html', '.xml'];
function countMarkerFiles(ctx) {
  let count = 0;
  for (const suffix of MARKER_SUFFIXES) {
    for (const rel of walkFiles(ctx.distDir, suffix)) if (readDist(ctx, rel).includes(MARKER)) count += 1;
  }
  return count;
}

/** S9 内容流水线：造 1 个 .md（标题＋正文都带标记）→ 构建 → 标记出现在 ≥2 个产物 → 删 → 重建 → 0 */
async function checkPipeline(ctx) {
  const fixturePath = path.join(ctx.postsDir, FIXTURE_FILE);
  writeFileSync(fixturePath, ['---', `title: '${MARKER} 冒烟夹具'`, 'date: 1999-01-01', `tags: ['${MARKER}']`, '---', '', `${MARKER} 正文标记：本文件由 npm run smoke 临时创建，跑完即删。`, ''].join('\n'), 'utf8');
  let reason = '';
  let withFixture = 0;
  try {
    if (runBuild(ctx) !== 0) reason = '造夹具后 npm run build 失败';
    else {
      withFixture = countMarkerFiles(ctx);
      if (withFixture < 2) reason = `标记只出现在 ${withFixture} 个产物（期望 ≥2：列表页＋详情页）`;
    }
  } finally {
    rmSync(fixturePath, { force: true }); // 无论成败都删掉夹具，别把临时文章留在仓库里
  }
  const rebuilt = runBuild(ctx);
  ctx.dirtyBuild = rebuilt !== 0;
  const leftover = countMarkerFiles(ctx);
  if (leftover !== 0) return fail(`删除夹具后仍有 ${leftover} 个产物含标记（构建没重跑？）`);
  if (reason) return fail(reason);
  return ok(`夹具命中 ${withFixture} 个产物，删除后 0，重建 rc=${rebuilt}`);
}

/** S10 文案一致性：三个常量各就各位，示例文标题与常量逐字相等 */
async function checkCopy(ctx) {
  const homeText = extractVisibleText((await fetchPage(homeUrl(ctx))).body);
  if (!homeText.includes(ctx.consts.SITE_TITLE)) return fail('首页文本里没有 SITE_TITLE');
  if (!homeText.includes(ctx.consts.SITE_TAGLINE)) return fail('首页文本里没有 SITE_TAGLINE');
  const sample = ctx.posts.find((post) => post.title === ctx.consts.SAMPLE_POST_TITLE);
  if (!sample) return fail(`没有标题等于 SAMPLE_POST_TITLE（「${ctx.consts.SAMPLE_POST_TITLE}」）的文章`);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec((await fetchPage(urlOfPath(ctx, postPathOf(ctx, sample.id)))).body);
  if (!h1) return fail('详情页没有 <h1>');
  const h1Text = extractVisibleText(h1[1]);
  if (h1Text !== ctx.consts.SAMPLE_POST_TITLE) return fail(`详情页 <h1>「${h1Text}」≠ 常量「${ctx.consts.SAMPLE_POST_TITLE}」`);
  for (const rel of ['', 'posts/', `posts/${sample.id}/`, 'tags/']) {
    if (!extractVisibleText((await fetchPage(`${ctx.url}${ctx.basePath}/${rel}`)).body).includes(ctx.consts.SITE_TITLE)) return fail(`/${rel} 页头缺站名`);
  }
  return ok('站名/说明/示例标题三处一致');
}

/** S11 标签：索引页展示名齐全、每个标签页 200、只含本标签文章、且按日期倒序 */
async function checkTags(ctx) {
  const { toTagSlug } = await import('../../src/lib/tag-slug.ts'); // 与页面同源，避免两侧规则分叉
  const index = await fetchPage(urlOfPath(ctx, tagsIndexPathOf(ctx)));
  if (index.status !== 200) return fail(`标签索引状态 ${index.status}`);
  const indexText = extractVisibleText(index.body);
  const bySlug = new Map();
  for (const post of ctx.posts) {
    for (const raw of post.tags) {
      const slug = toTagSlug(raw);
      if (!slug) return fail(`标签「${raw}」归一化后为空（slug 只保留中文/字母/数字/连字符）`);
      if (!bySlug.has(slug)) bySlug.set(slug, { name: String(raw).trim(), posts: [] });
      const entry = bySlug.get(slug);
      if (!entry.posts.includes(post)) entry.posts.push(post);
    }
  }
  const noName = [...bySlug.values()].filter((entry) => !indexText.includes(entry.name));
  if (noName.length) return fail(`标签索引缺标签：${noName.map((e) => e.name).join('、')}`);
  const problems = [];
  for (const [slug, entry] of bySlug) {
    const page = await fetchPage(urlOfPath(ctx, `${ctx.basePath}/tags/${encodeURIComponent(slug)}/`));
    if (page.status !== 200) { problems.push(`/tags/${slug}/ 状态 ${page.status}`); continue; }
    const text = extractVisibleText(page.body);
    const own = new Set(entry.posts.map((post) => post.title));
    for (const title of own) if (!text.includes(title)) problems.push(`/tags/${slug}/ 缺文章「${title}」`);
    for (const post of ctx.posts) if (!own.has(post.title) && text.includes(post.title)) problems.push(`/tags/${slug}/ 混入「${post.title}」`);
    const positions = [...own].map((title) => text.indexOf(title));
    if (positions.some((value, index2) => index2 > 0 && value < positions[index2 - 1])) problems.push(`/tags/${slug}/ 文章顺序不是按日期倒序`);
  }
  return problems.length ? fail(problems.slice(0, 4).join('；')) : ok(`${bySlug.size} 个标签页全通`);
}

/** S12 RSS：合法 XML 头、频道四字段、item 数与字段齐全、item link 带部署绝对前缀、首页有 alternate */
async function checkRss(ctx) {
  const page = await fetchPage(urlOfPath(ctx, `${ctx.basePath}/rss.xml`));
  if (page.status !== 200) return fail(`rss.xml 状态 ${page.status}`);
  const problems = [];
  if (!page.body.startsWith('<?xml')) problems.push('首字符不是 <?xml（前面不能有空白/BOM）');
  for (const needle of ['<rss version="2.0">', '<channel>', `<title>${ctx.consts.SITE_TITLE}</title>`,
    `<link>${EXPECTED_ORIGIN}${ctx.basePath}/</link>`, '<language>zh-CN</language>']) {
    if (!page.body.includes(needle)) problems.push(`缺 ${needle}`);
  }
  const items = page.body.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  if (items.length !== ctx.posts.length) problems.push(`item 数 ${items.length} ≠ 文章数 ${ctx.posts.length}`);
  for (const item of items) {
    for (const tag of ['title', 'link', 'pubDate', 'guid']) {
      if (!new RegExp(`<${tag}\\b`).test(item)) problems.push(`item 缺 <${tag}>`);
    }
    const link = /<link>([^<]*)<\/link>/.exec(item)?.[1] ?? '';
    if (!link.startsWith(`${EXPECTED_ORIGIN}${ctx.basePath}/posts/`)) problems.push(`item link 前缀不对：${link}`);
    const description = /<description>([\s\S]*?)<\/description>/.exec(item)?.[1] ?? '';
    if (!description) problems.push(`item description 为空：${link}`);
    if (/[#`]/.test(description)) problems.push(`item description 残留 Markdown 标记：${description.slice(0, 24)}`);
  }
  const alternate = ((await fetchPage(homeUrl(ctx))).body.match(/<link\b[^>]*type="application\/rss\+xml"[^>]*>/i) ?? [''])[0];
  if (!alternate.includes(`${ctx.basePath}/rss.xml`)) problems.push('首页 <head> 里没有指向 /my_web/rss.xml 的 alternate');
  return problems.length ? fail(problems.slice(0, 4).join('；')) : ok(`${items.length} 条 item，字段齐全`);
}

/** S13 暗色：CSS 两处暗色块都有下发变量 + 三态循环 + 刷新持久化 + 无 console 报错 */
async function checkTheme(ctx) {
  if (!ctx.browser) return skip(SKIP_HINT);
  const cssDir = path.join(ctx.distDir, '_astro');
  const css = walkFiles(cssDir, '.css').map((rel) => readFileSync(path.join(cssDir, rel), 'utf8')).join('\n');
  const problems = [];
  const expectHex = (variable, hex, min) => {
    const count = (css.match(new RegExp(`${variable}\\s*:\\s*${hex}\\b`, 'g')) ?? []).length;
    if (count < min) problems.push(`CSS 里 ${variable}: ${hex} 出现 ${count} 次（期望 ≥${min}）`);
  };
  expectHex('--bg', '#ffffff', 1);
  expectHex('--bg', '#0f1216', 2); // 两处暗色块（媒体查询 + [data-theme='dark']），见 AD-014
  expectHex('--fg', '#e6e8eb', 2);
  await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, colorScheme: 'light' });
    const errors = collectErrors(page);
    const readState = () => page.evaluate(() => {
      const button = document.getElementById('theme-toggle');
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        label: button ? (button.textContent ?? '').trim() : null,
        hidden: button ? button.hidden : null,
        stored: window.localStorage.getItem('theme'),
        background: getComputedStyle(document.body).backgroundColor,
      };
    });
    await page.goto(homeUrl(ctx), { waitUntil: 'load' });
    const light = await readState();
    if (light.theme !== null) problems.push('初始 data-theme 不是 null（跟随系统）');
    if (!(light.label ?? '').includes('跟随系统')) problems.push(`初始按钮文案「${light.label}」里没有「跟随系统」`);
    if (light.hidden !== false) problems.push('按钮没被内联脚本解隐藏');
    if (light.background !== 'rgb(255, 255, 255)') problems.push(`浅色底不是 #ffffff：${light.background}`);
    await page.click('#theme-toggle');
    const dark = await readState();
    if (dark.theme !== 'dark') problems.push('第一次点击没进 data-theme=dark');
    if (dark.stored !== 'dark') problems.push(`点击后 localStorage.theme=${dark.stored}`);
    if (dark.background !== 'rgb(15, 18, 22)') problems.push(`暗色底不是 #0f1216：${dark.background}`);
    await page.reload({ waitUntil: 'load' });
    const reloaded = await readState();
    if (reloaded.theme !== 'dark' || reloaded.background !== 'rgb(15, 18, 22)') problems.push('刷新后暗色没持久化');
    await page.click('#theme-toggle');
    const light2 = await readState();
    if (light2.theme !== 'light' || light2.background !== 'rgb(255, 255, 255)') problems.push('第二次点击没回亮色');
    await page.click('#theme-toggle');
    const system = await readState();
    if (system.theme !== null || system.stored !== null) problems.push('第三次点击没回到跟随系统');
    if (system.label !== '主题：跟随系统') problems.push(`末态按钮文案「${system.label}」不对`);
    if (errors.pageerror.length || errors.console.length) problems.push(`控制台报错：${[...errors.pageerror, ...errors.console].slice(0, 2).join(' / ')}`);
    await page.close();
  });
  return problems.length ? fail(problems.slice(0, 4).join('；')) : ok('两处暗色块 + 三态切换 + 持久化');
}

/** S14 类型检查：npm run check 退出码 0 且输出含「0 errors」（warning 只计 WARN，不判红） */
function checkTypes(ctx) {
  const result = spawnSync('npm', ['run', 'check'], { cwd: ctx.rootDir, encoding: 'utf8', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  const lines = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split('\n').map((line) => line.trim()).filter(Boolean);
  const warnings = lines.filter((line) => /\bwarning\b/i.test(line));
  if (warnings.length) ctx.warnings.push(`astro check 报了 ${warnings.length} 条 warning`);
  const firstError = lines.find((line) => /\berror\b/i.test(line) && !/0 errors?/i.test(line));
  if (firstError) return fail(`类型检查未通过：${firstError.slice(0, 120)}`);
  if (result.status !== 0) return fail('类型检查未通过：npm run check 退出码非 0');
  if (!/0 errors?/i.test(lines.join('\n'))) return fail('类型检查输出里找不到「0 errors」，无法确认零错误');
  return ok('0 errors');
}

/** S15 防闪烁结构：dist/index.html 的 <head> 里必须有「无 src 的内联 script」，体内含 localStorage/data-theme */
async function checkInlineScriptInHead(ctx) {
  const html = readDist(ctx, 'index.html');
  const headTag = /<head\b[^>]*>/i.exec(html);
  const headStart = headTag ? headTag.index : -1;
  const headEnd = html.indexOf('</head>');
  const bodyStart = html.indexOf('<body');
  if (headStart === -1 || headEnd === -1) return fail('首页没有完整的 <head>…</head>');
  if (bodyStart === -1 || headEnd > bodyStart) return fail('</head> 不在 <body 之前（结构异常）');
  const inlines = [...html.slice(headStart, headEnd).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((matched) => !/\bsrc\s*=/i.test(matched[1]));
  if (!inlines.length) return fail('首页 <head> 里找不到内联主题脚本（防闪烁失效）');
  if (!inlines.some((matched) => /localStorage|data-theme/.test(matched[2]))) return fail('内联脚本里既没有 localStorage 也没有 data-theme（脚本被换掉了？）');
  return ok(`${inlines.length} 段内联脚本，位置正确`);
}

/**
 * S16 slug 冲突纯函数（详设 v1.3）：原文不同却归一成同一 slug 必须判出冲突；不跑构建、不动内容、<1s。
 * 动态 import .ts 而不是顶层静态引入：Node 22 起默认剥类型；环境不认 .ts 时记 SKIP（不是 FAIL），不拖垮整套冒烟。
 */
async function checkSlugConflicts() {
  let mod;
  try {
    mod = await import('../../src/lib/tag-slug.ts');
  } catch (error) {
    if (error.code === 'ERR_UNKNOWN_FILE_EXTENSION' || /Unknown file extension/.test(error.message)) {
      return skip(`当前 Node 不认类型剥离（${process.version}）：请用 Node 24.x 再跑，S16 记 SKIP`);
    }
    return fail(`加载 src/lib/tag-slug.ts 失败：${error.message.split('\n')[0]}`);
  }

  const { toTagSlug, detectSlugConflicts, assertNoSlugConflicts } = mod;
  const problems = [];
  const pair = (tags) => detectSlugConflicts(tags);
  const react = pair(['React', 'react']);
  if (react.length !== 1) problems.push(`['React','react'] 判出 ${react.length} 条（期望 1）`);
  else if (react[0].slug !== 'react' || react[0].a !== 'React' || react[0].b !== 'react') {
    problems.push(`冲突三元组不对：${JSON.stringify(react[0])}（期望 slug=react，a=React，b=react）`);
  }
  if (pair(['Astro', 'astro']).length !== 1) problems.push(`['Astro','astro'] 没判出 1 条冲突`);
  if (pair(['Astro', 'Vue']).length !== 0) problems.push(`['Astro','Vue'] 被误判成冲突（期望空数组）`);
  if (toTagSlug('React.js') !== 'react-js') problems.push(`React.js → 「${toTagSlug('React.js')}」（期望 react-js：第 4 步映射不是删除）`);
  try {
    assertNoSlugConflicts(['React', 'react']);
    problems.push('assertNoSlugConflicts 没抛错（冲突必须让构建失败）');
  } catch (error) {
    if (!error.message.includes('E-TAG-SLUG-CONFLICT') || !error.message.includes('React') || !error.message.includes('react')) {
      problems.push(`抛错文案缺要素：${error.message}`);
    }
  }
  return problems.length ? fail(problems.join('；')) : ok('4 组冲突断言 + slug 映射 + 抛错文案全过');
}

/** 检查清单：顺序即输出顺序（S9 会重跑构建，故单独一个阶段；S14/S15 只读不写） */
export const CHECKS = [
  { id: 'S1', ac: 'AC-01', title: '首页 200 + 标题 + viewport', run: checkHome },
  { id: 'S2', ac: 'AC-03', title: '文章列表 200 + 全部标题 + 链接', run: checkListPage },
  { id: 'S3', ac: 'AC-04', title: '详情页 200 + 标题 + 首段', run: checkPostPage },
  { id: 'S4', ac: 'AC-05', title: '404 页面真实返回 404', run: checkNotFound },
  { id: 'S5', ac: 'AC-06', title: '导航闭环 首页→列表→详情→首页', run: checkNavChain },
  { id: 'S6', ac: 'AC-08', title: '站内死链扫描（含尾斜杠）', run: checkDeadLinks },
  { id: 'S7', ac: 'AC-09', title: '320/430 两档无横向溢出', run: checkOverflow },
  { id: 'S8', ac: 'AC-10', title: '禁 JS 可读全文', run: checkNoJsReadable },
  { id: 'S9', ac: 'AC-07', title: '内容流水线 .md → HTML', run: checkPipeline },
  { id: 'S10', ac: 'AC-14', title: '文案一致性（consts 三常量）', run: checkCopy },
  { id: 'S11', ac: 'AC-16', title: '标签索引与标签页', run: checkTags },
  { id: 'S12', ac: 'AC-17', title: 'RSS 合法 XML + 字段齐全', run: checkRss },
  { id: 'S13', ac: 'AC-15', title: '暗色三态与持久化', run: checkTheme },
  { id: 'S14', ac: 'AC-02', title: '类型检查零错误', run: checkTypes },
  { id: 'S15', ac: 'AC-15(+结构)', title: '暗色内联脚本在 head 内（防闪烁）', run: checkInlineScriptInHead },
  { id: 'S16', ac: 'AC-16(补充二)', title: 'slug 冲突纯函数（不跑构建）', run: checkSlugConflicts },
];
