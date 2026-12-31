// 浏览器基元：Playwright 只在这里被 import 一次（其它文件一律经本模块，AD-007）
// 谁会调它：scripts/smoke.mjs 的探活、scripts/lib/checks.mjs 的 S7（两档宽度）与 S13（三态切换）

/** 缺浏览器时统一抛这句：用户照抄就能修好，而不是一个 ERR_MODULE_NOT_FOUND */
const MISSING_HINT = '未安装 Playwright 的 chromium，请运行：npx playwright install chromium';

/** 起浏览器跑 fn(browser)，无论成败都关掉；缺 playwright 或没装 chromium 都转成同一句提示 */
export async function withBrowser(fn) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error(MISSING_HINT);
  }
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    throw new Error(MISSING_HINT);
  }
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

/** 横向溢出测量：文档宽度 vs 视口宽度，附 3 个溢出元素标签名（报错时直接指路，不用猜） */
export async function measureWidth(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflowing = Array.from(document.body.querySelectorAll('*'))
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 3)
      .map((element) => element.tagName.toLowerCase());
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      innerWidth: window.innerWidth,
      overflowing,
    };
  });
}

/** 收集页面错误：未捕获异常进 pageerror，console.error 进 console；同一页面可重复调用 */
export function collectErrors(page, sink = { pageerror: [], console: [] }) {
  page.on('pageerror', (error) => sink.pageerror.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') sink.console.push(message.text());
  });
  return sink;
}
