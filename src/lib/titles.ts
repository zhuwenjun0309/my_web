// 页面标题拼法：全站只有一个分隔符常量，页面不得自己拼字符串
// 谁会调它：所有 .astro 页面的 <BaseLayout title={...}>
import { SITE_TITLE } from '../consts.ts';

/** 标题分隔符：空格 + U+00B7（中点） + 空格，全站唯一出处 */
export const TITLE_SEPARATOR = ' · ';

/** 拼页面标题：section 为空/空白 → 只回站名；否则 '<section> · <站名>' */
export function formatPageTitle(section?: string): string {
  const trimmed = (section ?? '').trim();
  return trimmed === '' ? SITE_TITLE : `${trimmed}${TITLE_SEPARATOR}${SITE_TITLE}`;
}
