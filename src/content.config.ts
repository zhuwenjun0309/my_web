// 内容集合契约：只做「形式校验」。标签的 URL 归一化故意不在这里（否则 L2 反依赖 L3，成环）
// 谁会调它：Astro 构建与 dev 期自动加载；src/lib/posts.ts 只消费它的导出类型
// 字段边界：title 必填（trim 后 1–80 字）；date 必填（只写 YYYY-MM-DD）；description 可选（trim 后 1–200 字）；
// tags 可选，默认 []，每项 trim 后非空。见详细设计 §2.1。
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const posts = defineCollection({
  loader: glob({ base: './src/content/posts', pattern: '**/*.md' }),
  schema: z.object({
    title: z.string().trim().min(1, 'title 不能为空').max(80, 'title 最多 80 字'),
    date: z.coerce.date(),
    description: z.string().trim().min(1).max(200).optional(),
    tags: z.array(z.string().trim().min(1, '标签不能是空字符串')).default([]),
  }),
});

export const collections = { posts };
