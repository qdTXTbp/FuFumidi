'use strict';

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const SENSITIVE = /^(?:authorization|proxy-authorization|cookie2?|(?:x-)?api-key|x-auth-token|private-token|x-access-token|x-goog-api-key|x-amz-security-token|set-cookie|referer)$/i;
function scopedHeaders(url, input, original) {
  const out = {};
  for (const [raw,value] of Object.entries(input || {})) {
    const name = raw.trim();
    if (!SENSITIVE.test(name) || (/^authorization$/i.test(name) &&
        url.origin === 'https://huggingface.co' && original.origin === url.origin)) out[name]=value;
  }
  return out;
}

async function request(fetch, address, headers, signal) {
  const first = new URL(address);
  let url = first, allowAuth = true;
  for (let hops=0; hops<=8; hops++) {
    signal?.throwIfAborted?.();
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol) ||
        (url.protocol==='http:' && first.protocol==='https:')) throw Error('下载源跳转不安全');
    const h = scopedHeaders(url,headers,allowAuth ? first : {});
    const r = await fetch(url.href,{headers:h,signal,credentials:'omit',redirect:'manual'});
    if (!REDIRECT.has(r?.status)) return r;
    const next = r.headers.get('location');
    await r.body?.cancel?.().catch(()=>{});
    if (!next) throw Error('下载源跳转缺少目标');
    url = new URL(next,url);
    if (url.origin!==first.origin) allowAuth=false;
  }
  throw Error('下载源跳转过多');
}

function statusError(r) {
  const status = Number(r?.status)||0;
  const hints = {401:'请检查来源授权或登录后重试',403:'授权不足或链接已过期，请刷新来源或重新授权',404:'文件或版本不存在，请刷新资源清单或更换来源',
    407:'代理需要认证，请检查系统代理设置',
    416:'断点已失效',429:'下载源限流，请稍后重试'};
  const raw = r?.headers?.get?.('retry-after');
  const delay = !raw ? 0 : /^\d+$/.test(raw) ? Number(raw)*1000 : Date.parse(raw)-Date.now();
  return Object.assign(Error('HTTP '+status+' · '+(hints[status] || (status>=500?'下载源暂时不可用':'请求失败'))),
    { status, retryMs:Math.min(60000,Math.max(0,delay||0)), permanent:[401,403,404,407].includes(status) });
}

function encoded(headers) {
  const coding = typeof headers?.get === 'function' ? headers.get('content-encoding') : headers?.['content-encoding'];
  return !!coding && String(coding).trim().toLowerCase() !== 'identity';
}
function rangeInfo(r, start, end, size) {
  if (r.status!==206 || encoded(r.headers)) return null;
  const match=/^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get('content-range')||'');
  if(!match) return null;
  const [a,b,total] = match.slice(1).map(Number);
  const length = r.headers.get('content-length');
  if (![a,b,total].every(Number.isSafeInteger) || a!==start || b<a || b>=total ||
      b!==(end ?? total-1) || (size && total!==size) || (length!=null && Number(length)!==b-a+1)) return null;
  return {start:a,end:b,total};
}

function backoff(ms, signal) {
  if (!ms || signal?.aborted) return Promise.resolve();
  return new Promise(resolve=>{
    const done = () => {clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();};
    const timer = setTimeout(done,ms);
    signal?.addEventListener('abort',done,{once:true});
  });
}
// Distinguish a failed connection (including undici's nested AggregateError)
// from user cancellation. Keep URLs, tokens and proxy credentials out of the UI.
function diagnostic(error) {
  const e = error || Error('下载失败');
  if (e.cancelled || e.status || e.downloadDiagnostic) return e;
  const causes = [e,e.cause,...(Array.isArray(e.cause?.errors) ? e.cause.errors : [])].filter(Boolean);
  const detail = causes.map(c=>[c.code,c.message].join(' ')).join(' ');
  const entries = [
    [/PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|PROXY_AUTH|PROXY_FAILED/i,'PROXY_UNREACHABLE','代理不可达，请检查系统代理地址、端口与授权后重试'],
    [/ECONNREFUSED|ERR_CONNECTION_REFUSED/i,'ECONNREFUSED','连接被拒绝，请检查网络与代理端口，或更换下载源'],
    [/EAI_AGAIN|ENOTFOUND|NAME_NOT_RESOLVED/i,'ENOTFOUND','域名解析失败，请检查网络和 DNS，或更换下载源'],
    [/ECONNRESET|EPIPE|CONNECTION_RESET|UND_ERR_SOCKET/i,'ECONNRESET','连接中断，请检查网络后继续下载'],
    [/ETIMEDOUT|TIMEOUT|TIMED_OUT/i,'ETIMEDOUT','下载超时，请检查网络和代理，或更换下载源'],
    [/CERT_|ERR_SSL_|SELF_SIGNED|UNABLE_TO_VERIFY/i,'TLS_ERROR','证书验证失败，请检查系统时间和网络代理'],
    [/ENOSPC|EDQUOT/i,'ENOSPC','磁盘空间不足，请清理空间或更改模型目录后重试'],
    [/EBUSY|EPERM|EACCES|EROFS/i,'FILE_BUSY','文件被占用或无法写入，请关闭占用程序并检查目录权限'],
  ];
  for (const [match, code, hint] of entries) {
    if (match.test(detail)) return Object.assign(Error(hint+' ('+code+')'),{code,downloadDiagnostic:true});
  }
  if (e.message === 'fetch failed') return Object.assign(Error('网络请求失败，请检查网络和系统代理，或更换下载源'),{code:'FETCH_FAILED',downloadDiagnostic:true});
  return e;
}
module.exports = {request, statusError, encoded, rangeInfo, backoff, diagnostic};
