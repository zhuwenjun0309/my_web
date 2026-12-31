// 站点构建配置：部署前缀只在这里声明一次（AD-002），模板与工具链都从这里间接取值
// 谁会调它：Astro 构建/dev 期自动加载；scripts/lib/config.mjs 按文本抽 base 做交叉校验
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zhuwenjun0309.github.io',
  base: '/my_web',
  trailingSlash: 'always',
  build: { format: 'directory' },
  server: { port: 4321, host: true },
  devToolbar: { enabled: false },
  // 关掉 CSS 压缩：压缩会把 #ffffff 改写成 #fff，而 AC-15 的色板核对要在产物里 grep 到 `--bg: ?#ffffff`；
  // 本项目 CSS 只有十几 KB，压不压没有实际差别，可核验性优先
  vite: { build: { cssMinify: false } },
});
