// RSS 2.0 静态端点：字段顺序与转义全部可读可测（AD-012：不引 RSS 库，手写 XML 字符串）
// 谁会调它：浏览器/订阅器 GET /my_web/rss.xml（产物 dist/rss.xml）；smoke S12 逐字段断言
import type { APIRoute } from 'astro';
import type { Post } from '../lib/posts.ts';
import { getSortedPosts, postTitle, formatRfc822 } from '../lib/posts.ts';
import { homePath, postPath, absoluteUrl } from '../lib/urls.ts';
import { toPreviewText, escapeXml } from '../lib/text.ts';
import { SITE_TITLE, SITE_DESCRIPTION, SITE_LANG } from '../consts.ts';

/** 静态端点在构建期生成（不是 SSR），与其余页面同一趟产物 */
export const prerender = true;

/**
 * 单条 <item>：title/link/guid/pubDate/description 五要素（不带 <category>：详设 v1.3 明确不要）。
 * 注意 description 刻意只取「正文前 120 字纯文本」，不用 frontmatter 的 description——后者只在详情页展示，
 * 这是详细设计 §5.4 写死的取舍，别改成复用摘要字段。
 */
function buildItem(post: Post, site: URL | undefined): string {
  const link = absoluteUrl(site, postPath(post.id));
  const lines = [
    '    <item>',
    `      <title>${escapeXml(postTitle(post))}</title>`,
    `      <link>${escapeXml(link)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
    `      <pubDate>${escapeXml(formatRfc822(post.data.date))}</pubDate>`,
    `      <description>${escapeXml(toPreviewText(post.body ?? '', 120))}</description>`,
    '    </item>',
  ];
  return lines.join('\n');
}

/**
 * 端点入口：条目按 getSortedPosts 的日期倒序输出，不做分页。
 * site 为 undefined 时 absoluteUrl 抛 E-NO-SITE（astro.config.mjs 漏写 site 会在这里构建失败）。
 */
export const GET: APIRoute = async ({ site }) => {
  const posts = await getSortedPosts();
  const items = posts.map((post) => buildItem(post, site)).join('\n');
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${escapeXml(SITE_TITLE)}</title>`,
    `    <link>${escapeXml(absoluteUrl(site, homePath()))}</link>`,
    `    <description>${escapeXml(SITE_DESCRIPTION)}</description>`,
    `    <language>${SITE_LANG}</language>`,
    items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');

  return new Response(xml, {
    headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
  });
};
