// 标签 slug 的零依赖叶子模块（详设 v1.3 §12 第 11 行）：不 import astro:content，Node 能直接加载，smoke 的 S16 才测得到
// 谁会调它：src/lib/tags.ts（getAllTags/postTags）、scripts/lib/checks.mjs（S16 纯函数断言）
// 边界：只做字符串归一化与冲突判定，不读文章、不排序、不碰文件

/** 冲突三元组：slug＝撞车的归一段，a/b＝两个不同的原文（展示用，保持原始写法） */
export type SlugConflict = { slug: string; a: string; b: string };

/** slug 长度上限：超过说明标签写得异常（多半粘了长句），构建期直接报错而不是生成怪 URL */
const SLUG_MAX_LENGTH = 64;

/** 越界字符：只允许 a-z、0-9、中文与连字符，其余（标点/emoji/加号）一律**映射为连字符**，不是删除 */
const UNSAFE_CHARS = /[^a-z0-9\u4e00-\u9fff-]/g;

/**
 * 标签 → URL slug（六步流水线，逐字照详细设计 §3.3 v1.3）：
 * NFKC 归一 → 空白与下划线换 '-' → 转小写 → 越界字符映射为 '-' → 折叠连续 '-' → 去首尾 '-'。
 * 第 4 步是「映射」不是「删除」：React.js → react-js、C++ → c；删字符会把不同标签压成同一个 slug。
 */
export function toTagSlug(tag: string): string {
  const source = String(tag);
  const slug = source
    .normalize('NFKC')
    .replace(/[\s_]+/g, '-')
    .toLowerCase()
    .replace(UNSAFE_CHARS, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  if (slug === '') {
    throw new Error(`标签「${source}」归一化后为空：slug 只保留中文、字母、数字与连字符，请改写这个标签。`);
  }
  if (slug.length > SLUG_MAX_LENGTH) {
    throw new Error(`标签「${source}」归一化后过长（${slug.length} 字符 > ${SLUG_MAX_LENGTH}），请缩短。`);
  }
  return slug;
}

/**
 * 找出「原文不同、归一化后同 slug」的标签对（§3.3 冲突规则）：
 * 原文 trim 后相同＝同一个标签，不算冲突；原文不同＝真冲突，必须让构建失败而不是静默合并。
 * getAllTags 与 smoke 的 S16 共用这一份实现——两侧各写一套迟早分叉。
 */
export function detectSlugConflicts(tags: string[]): SlugConflict[] {
  const firstSeen = new Map<string, string>();
  const conflicts: SlugConflict[] = [];
  for (const raw of tags) {
    const name = String(raw).trim();
    const slug = toTagSlug(raw);
    const previous = firstSeen.get(slug);
    if (previous === undefined) {
      firstSeen.set(slug, name);
    } else if (previous !== name) {
      conflicts.push({ slug, a: previous, b: name });
    }
  }
  return conflicts;
}

/** 冲突即抛（E-TAG-SLUG-CONFLICT，错误码表 §12 第 384 行）：文案必须带两个原文与共同 slug，否则用户不知道改哪个 */
export function assertNoSlugConflicts(tags: string[]): void {
  const [conflict] = detectSlugConflicts(tags);
  if (conflict) {
    const { slug, a, b } = conflict;
    throw new Error(`[E-TAG-SLUG-CONFLICT] 标签「${a}」与「${b}」归一化后都是「${slug}」，请改写其中一个。`);
  }
}
