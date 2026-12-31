// HTTP 断言基元：只做 GET/HEAD + 超时，不做重试（重试会掩盖偶发失败）
// 谁会调它：scripts/lib/checks.mjs 的全部断言
// 边界：redirect: 'manual' —— 默认跟随会把 301 吞成 200，尾斜杠写错就测不出来（AD 依据见架构设计 §2）

/** 单次 GET：返回 { status, headers, body }；超时/网络错误统一 status=0，由调用方报 E-TIMEOUT */
export async function fetchPage(url, { timeoutMs = 10000 } = {}) {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
      error: null,
    };
  } catch (error) {
    return { status: 0, headers: {}, body: '', error };
  }
}

/** 只要状态码：status=0 表示超时或连接失败（调用方按 E-TIMEOUT 处理） */
export async function fetchStatus(url, options = {}) {
  const page = await fetchPage(url, options);
  return page.status;
}
