// 只读 DOM 基元：全部是纯函数（输入 HTML 字符串，输出结构化事实），不联网、不写盘
// 谁会调它：scripts/lib/checks.mjs 的 S1–S4／S6／S8／S10–S13
// 边界：不做 DOM 树构建（不引第三方解析库，AD-007），全部基于正则 + 一个朴素去标签流程；
//       本项目的 HTML 由 Astro 生成、结构可预测，够用即可

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
};

/** 解码实体：具名表覆盖常用项，数字实体（&#39; / &#x27;）按码点还原 */
function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, entity) => {
    try {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        return String.fromCodePoint(parseInt(entity.slice(2), 16));
      }
      if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    } catch {
      return whole; // 非法码点：原样保留，别让断言炸在奇怪的地方
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

/** <title> 文本（去标签、解码、折叠空白）；没有 <title> 返回 null */
export function extractTitle(html) {
  const matched = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!matched) return null;
  return decodeEntities(matched[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 是否有 name="viewport" 且含 width=device-width 的 meta */
export function hasViewportMeta(html) {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  return metaTags.some(
    (tag) => /name\s*=\s*["']viewport["']/i.test(tag) && /width\s*=\s*device-width/i.test(tag),
  );
}

/** link[href] / img[src] / script[src] 的原值（S6 的死链扫描面，F-05） */
export function extractResourceUrls(html) {
  const refs = [];
  const pattern = /<(?:link|img|script)\b[^>]*?\b(?:href|src)\s*=\s*("([^"]*)"|'([^']*)')/gi;
  for (const matched of html.matchAll(pattern)) {
    const value = matched[2] ?? matched[3] ?? '';
    if (value) refs.push(value);
  }
  return refs;
}

/** 所有 <a href> 的原始值（按出现顺序，含重复） */
export function extractAnchors(html) {
  const anchors = [];
  const pattern = /<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  for (const matched of html.matchAll(pattern)) {
    const value = matched[2] ?? matched[3] ?? '';
    if (value) anchors.push(value);
  }
  return anchors;
}

/** 把单条 URL 解析成站内路径；站外／hash／畸形一律返回 null（S6 的死链扫描共用这一处口径） */
function toInternalPath(raw, pageUrl, basePath) {
  const value = String(raw).trim();
  if (!value || value.startsWith('#') || /^(mailto:|tel:|javascript:|data:)/i.test(value)) return null;
  let resolved;
  try {
    resolved = new URL(value, pageUrl);
  } catch {
    return null; // 畸形 URL 不是本站链接，跳过
  }
  const { pathname } = resolved;
  if (!(pathname === basePath || pathname.startsWith(`${basePath}/`))) return null;
  return pathname;
}

/** 去重保留首次出现顺序 */
function uniquePaths(paths) {
  const seen = new Set();
  const out = [];
  for (const item of paths) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * <a href> 里的站内路径（去重，顺序＝首次出现顺序）。
 * 相对链接按 pageUrl 解析；站外、hash、mailto 等一律丢弃。
 */
export function resolveInternalLinks(html, pageUrl, basePath) {
  const paths = [];
  for (const href of extractAnchors(html)) {
    const pathname = toInternalPath(href, pageUrl, basePath);
    if (pathname) paths.push(pathname);
  }
  return uniquePaths(paths);
}

/**
 * link[href] / img[src] / script[src] 里的站内路径（S6 的死链扫描面）。
 * 「base 漏写导致 CSS/JS 全 404」这类坑只看 <a> 是测不出来的，必须带上静态资源。
 */
export function resolveInternalRefs(html, pageUrl, basePath) {
  const paths = [];
  for (const ref of extractResourceUrls(html)) {
    const pathname = toInternalPath(ref, pageUrl, basePath);
    if (pathname) paths.push(pathname);
  }
  return uniquePaths(paths);
}

/** 可见文本：删 script/style/注释、去标签、解码实体、空白折叠（判断「页面上真有这句话」用） */
export function extractVisibleText(html) {
  const stripped = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  return decodeEntities(stripped.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 去掉行内 Markdown 标记（** __ ` ~~ [文字](url) 与残余方括号圆括号），用于和渲染结果比对 */
export function stripInlineMarkdown(text) {
  return String(text)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/[[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 首段落里可供比对的前缀：跳过标题/引用/列表/代码块行，截到第一个标点前，最多 12 字 */
const SKIP_LINE = /^(?:#{1,6}\s|>|[-*+]\s|\d+\.\s|```)/;
const PUNCTUATION = /[，。；：！？、,.!?;:]/;

export function firstParagraph(markdownBody) {
  for (const line of String(markdownBody).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || SKIP_LINE.test(trimmed)) continue;
    const stripped = stripInlineMarkdown(trimmed);
    if (stripped.length < 2) continue;
    const cut = stripped.search(PUNCTUATION);
    const snippet = (cut === -1 ? stripped : stripped.slice(0, cut)).slice(0, 12);
    // 含 < 或 & 说明这行是原始 HTML/实体，不适合当前缀比对，换下一行
    if (snippet.length < 2 || /[<&]/.test(snippet)) continue;
    return snippet;
  }
  return '';
}
