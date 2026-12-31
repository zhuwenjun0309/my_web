// 标签归并与反查：页面一律经此拿标签数据，不得自行转写 slug（AD-015 / AD-016）
// 谁会调它：tags/index.astro、tags/[tag].astro、posts/[slug].astro（详情页标签列表）
// 边界：入参 posts 一律假定已按日期倒序（由 getSortedPosts 给出）；本文件不改顺序，只做归并
import type { Post } from './posts.ts';
import { assertNoSlugConflicts, toTagSlug } from './tag-slug.ts';

/** 标签摘要：tag＝展示名（原始写法 trim 后），slug＝URL 段，count＝文章数（同文重复标签只计 1） */
export type TagSummary = { tag: string; slug: string; count: number };

/** 单篇文章的标签 slug 集合（同文重复标签去重，内部工具函数） */
function slugsOfPost(post: Post): Set<string> {
  const slugs = new Set<string>();
  for (const raw of post.data.tags) {
    slugs.add(toTagSlug(raw));
  }
  return slugs;
}

/** 按标签 slug 取文章：保序（入参已是日期倒序，输出即日期倒序），不做排序 */
export function postsOfTag(posts: Post[], tagSlug: string): Post[] {
  return posts.filter((post) => slugsOfPost(post).has(tagSlug));
}

/**
 * 全站标签清单：按 slug 归并，展示名取「入参顺序里首次出现」的原文，count 为文章数；count 降序 → slug 升序。
 * 归一化撞车时由 assertNoSlugConflicts 直接 throw：静默合并会让两个标签挤进同一个 URL。
 */
export function getAllTags(posts: Post[]): TagSummary[] {
  assertNoSlugConflicts(posts.flatMap((post) => post.data.tags));

  const bySlug = new Map<string, TagSummary>();
  for (const post of posts) {
    const seenInPost = new Set<string>();
    for (const raw of post.data.tags) {
      const slug = toTagSlug(raw);
      // 同一篇文章里重复写同一标签只计 1 次（按 slug 去重，不看原始写法）
      if (seenInPost.has(slug)) {
        continue;
      }
      seenInPost.add(slug);

      const found = bySlug.get(slug);
      if (found) {
        found.count += 1;
      } else {
        bySlug.set(slug, { tag: raw.trim(), slug, count: 1 });
      }
    }
  }

  return [...bySlug.values()].sort((a, b) =>
    a.count !== b.count ? b.count - a.count : a.slug.localeCompare(b.slug),
  );
}

/** 单篇的标签（展示名 + slug），按 frontmatter 顺序、同 slug 去重；只用于展示 */
export function postTags(post: Post): TagSummary[] {
  const bySlug = new Map<string, TagSummary>();
  for (const raw of post.data.tags) {
    const slug = toTagSlug(raw);
    if (!bySlug.has(slug)) {
      bySlug.set(slug, { tag: raw.trim(), slug, count: 1 });
    }
  }
  return [...bySlug.values()];
}
