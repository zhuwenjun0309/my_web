// 全站文案常量（需求 §8 P-01/P-02 的实际取值 = D-005）。模板只引用这里，全站不得出现第二处文案字面量。
// 谁会调它：BaseLayout.astro、所有页面、rss.xml.ts；scripts/lib/config.mjs 按【文本】读取其中三个值（AD-005）。
// 格式硬约束：下面三行必须是「export const NAME = '<单引号字符串>';」的同一行形态——工具链用正则抽取，
// 换行、双引号、模板字符串、as const 都会让 smoke S10 抽取失败（详见详细设计 §1.2）。

export const SITE_TITLE = '未命名小站';
export const SITE_TAGLINE = '内容待定，先把房子搭起来';
export const SAMPLE_POST_TITLE = '本站搭建说明';
export const SITE_LANG = 'zh-CN';
export const SITE_DESCRIPTION = SITE_TAGLINE;
export const THEME_STORAGE_KEY = 'theme';
