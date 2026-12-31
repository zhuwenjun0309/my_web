#!/usr/bin/env node
// 本地预览 dist/：npm run preview -- [--port 4321]（与 GitHub Pages 同口径：base 前缀 + 目录尾斜杠 + 404.html）
// 谁会调它：人（联调/截图/临时看效果），deploy.yml 不用
// 边界：只读 dist/，不触发构建；缺 dist 直接报 E-NO-DIST 让人先 npm run build
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSiteBase } from './lib/config.mjs';
import { startStaticServer } from './lib/static-server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');
const DEFAULT_PORT = 4321;
const USAGE = '用法：npm run preview -- [--port 4321]';

/** 解析 --port（只认 1–65535 的整数）；非法参数返回 null，由调用方按 E-BAD-ARG 收场 */
function parsePort(argv) {
  let port = DEFAULT_PORT;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    const value = arg === '--port' ? argv[index + 1] : arg.startsWith('--port=') ? arg.slice('--port='.length) : null;
    if (value === null) return { error: `未知参数：${arg}` };
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return { error: `端口必须是 1–65535 的整数，收到：${value}` };
    }
    port = parsed;
    index += arg === '--port' ? 1 : 0;
  }
  return { port };
}

async function main() {
  const parsed = parsePort(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (parsed.error) {
    console.error(`[E-BAD-ARG] ${parsed.error}\n${USAGE}`);
    process.exit(2);
  }
  if (!existsSync(path.join(DIST, 'index.html'))) {
    console.error('[E-NO-DIST] 没有 dist/index.html，先跑 npm run build。');
    process.exit(1);
  }

  let server;
  try {
    server = await startStaticServer({
      root: DIST,
      basePath: readSiteBase(path.join(ROOT, 'astro.config.mjs')),
      port: parsed.port,
    });
  } catch (error) {
    console.error(`[${error.code ?? 'E-SERVER-START'}] ${error.message}`);
    process.exit(1);
  }

  // 只打印一行 URL：好让人直接复制；Ctrl-C 退出（SIGINT/SIGTERM 都关服务，不留僵尸端口）
  console.log(`预览地址：${server.url}`);
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(`[E-UNKNOWN] 预览脚本异常退出：${error.stack ?? error.message}`);
  process.exit(1);
});
