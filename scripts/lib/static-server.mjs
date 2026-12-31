// preview 与 smoke 共用的只读静态服务器：只服务 dist/，只读不写（AD-003 否决第三方服务器）
// 谁会调它：scripts/preview.mjs、scripts/smoke.mjs
// 边界：路由规则对齐 GitHub Pages —— 目录必须带尾斜杠（否则 301）、缺文件回落 404.html、不补 .html 后缀
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

/** 扩展名 → Content-Type；登录页/字体不在项目范围，留最小集即可 */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.xml': 'application/rss+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** 带错误码的 Error：调用方（preview.mjs）按 code 决定提示话术 */
function serverError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** 在 root 内解析相对路径；越界或解码失败返回 null（调用方统一按 404 处理） */
function resolveInside(rootDir, relativePath) {
  const target = path.resolve(rootDir, `.${relativePath}`);
  if (target !== rootDir && !target.startsWith(`${rootDir}${path.sep}`)) return null;
  return target;
}

/** 404 页：取 dist/404.html，缺失则退回纯文本（嘴上说 404，别让服务器自己 500） */
function notFoundResponse(rootDir, res, isHead) {
  const pagePath = path.join(rootDir, '404.html');
  sendHeaders(res, 404, 'text/html; charset=utf-8');
  if (isHead) return res.end();
  if (!existsSync(pagePath)) return res.end('Not Found');
  return res.end(readFileSync(pagePath));
}

function sendHeaders(res, status, contentType, extra = {}) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', ...extra });
}

/** 文件命中：200 + 流式输出；目录命中时只允许 index.html */
function fileResponse(filePath, res, isHead) {
  const extension = path.extname(filePath).toLowerCase();
  sendHeaders(res, 200, MIME_TYPES[extension] ?? 'application/octet-stream');
  if (isHead) return res.end();
  return createReadStream(filePath).pipe(res);
}

/**
 * 起服务：basePath 必须与实际部署前缀一致（从 astro.config.mjs 读出），
 * 端口占用抛 E-PORT-TAKEN，其它失败抛 E-SERVER-START。
 */
export async function startStaticServer({ root, basePath, port, host = '127.0.0.1' }) {
  const rootDir = path.resolve(root);
  const prefix = basePath.replace(/\/+$/, ''); // '' 表示部署在站点根
  let closed = false;

  const server = createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const isHead = method === 'HEAD';
    if (method !== 'GET' && !isHead) {
      sendHeaders(res, 405, 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
      return res.end('Method Not Allowed');
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      return notFoundResponse(rootDir, res, isHead); // 畸形百分号编码按 404，不给 400（GitHub Pages 也是 404）
    }

    // ① 前缀必须匹配：少了 base 的链接在这里统一 404，S6 才能抓到「手写路径漏 /my_web」
    if (prefix && !(pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      return notFoundResponse(rootDir, res, isHead);
    }
    const relPath = prefix ? pathname.slice(prefix.length) : pathname;

    // ② 目录必须带尾斜杠：补 301（与 GitHub Pages 行为一致，也保证相对链接解析正确）
    const wantsDirectory = relPath === '' || relPath.endsWith('/');
    if (!wantsDirectory) {
      const candidate = resolveInside(rootDir, relPath);
      if (candidate && existsSync(candidate) && statSync(candidate).isDirectory()) {
        sendHeaders(res, 301, 'text/plain; charset=utf-8', { Location: `${pathname}/` });
        return res.end();
      }
    }

    // ③ 目录请求 → <dir>/index.html
    const filePath = resolveInside(rootDir, wantsDirectory ? `${relPath}index.html` : relPath);
    if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
      return notFoundResponse(rootDir, res, isHead);
    }
    return fileResponse(filePath, res, isHead);
  });

  await new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(
          serverError(
            'E-PORT-TAKEN',
            `端口 ${port} 已被占用（很可能是 npm run dev 没关），请先关掉它，或用 --port 换一个。`,
          ),
        );
        return;
      }
      reject(serverError('E-SERVER-START', `本地服务器启动失败：${error.message}`));
    });
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    port: actualPort,
    url: `http://${host}:${actualPort}${prefix}/`,
    /** 关闭服务：幂等（重复调用不抛）—— smoke 的 finally 与 preview 的 SIGINT 都会调 */
    close: () =>
      new Promise((resolve) => {
        if (closed) return resolve();
        closed = true;
        server.close(() => resolve());
      }),
  };
}
