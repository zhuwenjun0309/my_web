// 文本处理：Markdown → 纯文本、截断、XML 转义。纯函数，无 I/O
// 谁会调它：rss.xml.ts（正文摘要与所有字段转义）、页面（如需纯文本摘要）
// 边界：只处理本仓库会出现的 Markdown 子集（标题/列表/引用/代码块/图片/链接/行内强调），不做完整解析

/** Markdown → 纯文本：删代码块/注释/图片，链接保文字，去行首与行内标记，空白折叠（详细设计 §3.4 六步） */
export function toPlainText(markdown: string): string {
  return String(markdown)
    .replace(/```[\s\S]*?```/g, ' ') // ① fenced code block 整段丢（代码不进 RSS 摘要）
    .replace(/<!--[\s\S]*?-->/g, ' ') // ② HTML 注释
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // ③ 图片整体删除
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // ④ 链接保留可见文字
    .replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, '$1') // ⑤ 标题标记
    .replace(/(^|\n)[ \t]*>[ \t]?/g, '$1') // ⑥ 引用标记
    .replace(/(^|\n)[ \t]*[-*+][ \t]+/g, '$1') // ⑦ 无序列表标记
    .replace(/(^|\n)[ \t]*\d+\.[ \t]+/g, '$1') // ⑧ 有序列表标记
    .replace(/\*\*|__|`|~~/g, '') // ⑨ 行内标记
    .replace(/\s+/g, ' ') // ⑩ 空白折叠
    .trim();
}

/** 截取纯文本前 maxChars 个字符（按码点切，不劈开代理对）；被截断时末尾补省略号 U+2026 */
export function toPreviewText(markdown: string, maxChars: number): string {
  if (maxChars <= 0) {
    return '';
  }
  const chars = Array.from(toPlainText(markdown));
  if (chars.length <= maxChars) {
    return chars.join('');
  }
  return `${chars.slice(0, maxChars).join('')}…`;
}

/** XML 转义：必须先替换 & 再替换其余四个，否则 '&lt;' 会被二次转义成 '&amp;lt;' */
export function escapeXml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
