// 文章取数：所有「取全部/排序/取前 N/标题/日期」都在这里；页面与 RSS 端点只调用，不自行 filter/sort（AD-016）
// 谁会调它：index.astro、posts/index.astro、posts/[slug].astro、tags/[tag].astro、rss.xml.ts
import { getCollection, type CollectionEntry } from 'astro:content';

/** 一篇文章的类型化视图：id＝文件名去扩展名，data＝前台字段，body＝去掉 frontmatter 后的 Markdown 正文 */
export type Post = CollectionEntry<'posts'>;

/** 补零到两位（内部工具函数，只服务日期格式化） */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 全站唯一排序口径：日期倒序；同日按 id 升序 → 任意机器结果完全确定 */
export async function getSortedPosts(): Promise<Post[]> {
  const posts = await getCollection('posts');
  // 先拷贝再排序：getCollection 可能返回内部缓存数组，原地排序会污染其他调用方
  return [...posts].sort((a, b) => {
    const byDate = b.data.date.getTime() - a.data.date.getTime();
    return byDate !== 0 ? byDate : a.id.localeCompare(b.id);
  });
}

/** 文章标题：schema 已保证 trim 后非空，这里不再兜底空串 */
export function postTitle(post: Post): string {
  return post.data.title;
}

/** 展示用日期 'YYYY-MM-DD'：一律按 UTC 取值，禁止 toLocaleDateString（会随 locale/时区漂移） */
export function formatDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** RSS 的 pubDate：toUTCString() 形如 'Thu, 31 Dec 2026 00:00:00 GMT'，符合 RFC 822/1123 */
export function formatRfc822(d: Date): string {
  return d.toUTCString();
}
