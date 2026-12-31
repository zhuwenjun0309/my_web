// URL 拼接：全站唯一的前缀来源是 astro.config.mjs 的 base（经 BASE_URL 注入），模板里禁止手写 '/my_web'
// 谁会调它：所有页面与组件（拼 href）、rss.xml.ts（拼绝对 URL）
// 边界：本文件只做字符串拼接，不做 URL 编码——中文 slug 交给浏览器自动编码，自行编码会二次编码

/** 构建期注入的 base，形如 '/my_web/'；去掉尾斜杠得到前缀主体（根部署时为 ''） */
const BASE_PATH = import.meta.env.BASE_URL.replace(/\/+$/, '');

/** 去掉入参首尾斜杠，把 '/posts//x/' 这类脏输入收敛成 'posts/x'（内部工具函数，不导出） */
function trimSlashes(path: string): string {
  return path.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** 目录/页面型站内路径：强制尾斜杠。空串＝站点根 → '/my_web/' */
export function sitePath(path: string): string {
  const clean = trimSlashes(path);
  return clean === '' ? `${BASE_PATH}/` : `${BASE_PATH}/${clean}/`;
}

/** 文件型站内路径（如 rss.xml）：不加尾斜杠，否则会多一次 301 跳转；空串仍返回带斜杠的站点根 */
export function siteFilePath(path: string): string {
  const clean = trimSlashes(path);
  return clean === '' ? `${BASE_PATH}/` : `${BASE_PATH}/${clean}`;
}

/** 首页路径 → '/my_web/' */
export function homePath(): string {
  return sitePath('');
}

/** 文章列表页路径 → '/my_web/posts/' */
export function postsIndexPath(): string {
  return sitePath('posts');
}

/** 单篇文章路径 → '/my_web/posts/<slug>/'；slug 即 .md 文件名（不含扩展名） */
export function postPath(slug: string): string {
  return sitePath(`posts/${slug}`);
}

/** 标签索引页路径 → '/my_web/tags/' */
export function tagsIndexPath(): string {
  return sitePath('tags');
}

/** 单个标签页路径 → '/my_web/tags/<tagSlug>/' */
export function tagPath(tagSlug: string): string {
  return sitePath(`tags/${tagSlug}`);
}

/** RSS 端点路径 → '/my_web/rss.xml'（文件型，无尾斜杠） */
export function rssPath(): string {
  return siteFilePath('rss.xml');
}

/** 站内路径 → 绝对 URL（RSS 的 <link>/<guid> 用）；site 缺失时抛 E-NO-SITE，构建期直接失败 */
export function absoluteUrl(site: URL | undefined, path: string): string {
  if (!site) {
    throw new Error('astro.config.mjs 缺少 site 配置，无法生成 RSS 的绝对 URL。');
  }
  return new URL(path, site).href;
}
