// 从「配置文本」里抽值：工具链不 import src/**.ts（AD-005），只按正则读稳定形状
// 谁会调它：scripts/smoke.mjs 的 prepareContext（文案与 base 的唯一来源）
import { readFileSync } from 'node:fs';

/** 文案常量名；与 src/consts.ts 的导出名一一对应（顺序即报错提示里的顺序） */
const CONST_NAMES = ['SITE_TITLE', 'SITE_TAGLINE', 'SAMPLE_POST_TITLE'];

/**
 * 读 src/consts.ts，抽出三个文案常量。
 * 抽取失败（换行/双引号/模板字符串/as const）直接抛 E-CONSTS-PARSE —— 静默兜底会让 S10 失去意义。
 */
export function readConstsText(file) {
  const text = readFileSync(file, 'utf8');
  const values = {};
  for (const name of CONST_NAMES) {
    const pattern = new RegExp(`export const ${name}\\s*=\\s*'([^']*)'`);
    const matched = pattern.exec(text);
    if (!matched) {
      throw new Error(
        '无法从 src/consts.ts 抽取文案常量（NAME = \'<单引号字符串>\'; 逐行写法）。',
      );
    }
    values[name] = matched[1];
  }
  return values;
}

/** 读 astro.config.mjs 的 base（正则抽 base: '…'）；抽不到抛 E-BASE-UNREADABLE */
export function readSiteBase(astroConfig) {
  const text = readFileSync(astroConfig, 'utf8');
  const matched = /base\s*:\s*'([^']*)'/.exec(text);
  if (!matched) {
    throw new Error("无法从 astro.config.mjs 读出 base（期望 base: '/my_web' 的单引号写法）。");
  }
  return matched[1].replace(/\/+$/, '');
}
