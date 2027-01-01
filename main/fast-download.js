'use strict';
// ============================================================
// 资源下载唯一入口（主进程）
// ------------------------------------------------------------
// 【规范 · 不可绕过】FuFumidi 里所有「从网络取文件」的代码都必须走这个模块，
// 不允许在别处再写 fetch / 流式写盘的下载循环。规范正文见 docs/DOWNLOADS.md，
// 门禁见 scripts/test-fast-download.mjs —— 新增下载点必须同时补用例。
//
// 为什么收敛成一个入口：历史上每个模块各写一份下载器，每份只解决了自己踩到的
// 那个坑 —— models.js 有测速没低速轮换、diffsinger.js 有分段没完整性、
// soundfonts.js 有看门狗没测速、wallpaper.js 连续传都没有。结果就是
// 「有时 50MB/s、有时几百 KB」「下一半就断」「下完打不开」反复出现。
// 这一份把九件事一次性做全，调用方只管给 URL 列表和目标路径：
//
//   ① 多源并发测速   各候选源先取一小段计时，永远从实测最快的源开始
//   ② 分段并发       源支持 Range（206）时切 N 段并行；对象存储/Release 单连接普遍被限速
//   ③ 多文件并发     downloadMany：几十个分卷/文件并行拉（实测 4 路 13.8MB/s → 12 路 25MB/s）
//   ④ 断点续传       单连接路径保留 .part 用 Range 续；分段路径每段独立落盘，天然可续
//   ⑤ 停滞看门狗     按「实际收到字节」计时，N 秒无字节即中止当前连接并换源
//   ⑥ 低速轮换       已过热身仍低于 LOW_BPS 的源被主动放弃 —— 「有时飞快有时龟速」的解法
//   ⑦ 完整性         期望长度 expectSize / 远端声明长度 / 最小体积 三重校验，
//                    不符即抛错并丢弃，绝不把半成品当成功
//   ⑧ 取消 / 暂停    统一 (isUserAbort, ctrl) 契约，中止时抛 err.cancelled = true
//   ⑨ 磁盘预检       checkDiskSpace：空间不够在动手前就报，不等到 90% 才失败
//
// 两条实测得到的事实（写死在常量里，改之前先跑 scripts/bench-download.mjs）：
//   · CNB 的 git raw 端点**不支持 Range、不返回 content-length**（chunked），
//     所以走它的单文件只能单连接（~6.7MB/s），提速只能靠「多文件并发」；
//   · Models 仓库的分卷是**固定 25 MiB 切片**（最后一卷为余数），
//     因此每卷的期望字节数可由 manifest 的 size/parts 直接推导，见 expectedPartSize()。
// ============================================================

const policy = require('./download-policy');
const { createWindow, batchJobs } = require('./download-window');
const networkWindow = createWindow();
const UA_DEFAULT = 'FuFumidi';

const SEG_MAX = 8;                        // 最多分段数
const SEG_MIN_BYTES = 4 * 1024 * 1024;    // 小于 4MB 不值得分段
const SEG_CONCURRENCY = 4;                // 分段并发默认值
const SEG_CONCURRENCY_MAX = 8;            // 分段并发上限
const PROBE_BYTES = 1536 * 1024;          // 测速采样上限
const PROBE_MS = 1800;                    // 测速采样最长耗时（避免慢源拖住整体启动）
const LOW_BPS = 320 * 1024;               // 单连接「低速」阈值：低于它且已过热身 → 换源
const LOW_WARMUP_MS = 12000;              // 低速判定前的热身时间（避开 TCP 慢启动）
const RANK_TTL_MS = 5 * 60 * 1000;        // 测速结果缓存时长（同一批文件复用一次测速）
const PART_CHUNK = 25 * 1024 * 1024;      // 分卷仓库的固定切片（实测）
const FILE_CONCURRENCY = 4;               // 多文件并发默认值
const PARTS_CONCURRENCY = 12;             // 分卷并发默认值（实测 12 路 ≈ 25MB/s）

function hostOf(u) { try { return new URL(u).host; } catch (_) { return ''; } }

/** 从响应头解析文件总长度（优先 content-range，兼容 206 / 无 content-length） */
function totalOfHeaders(headers) {
  // Fetch returns decoded bytes. The wire length (e.g. a Brotli transfer)
  // cannot size the file or define a safe offset in that decoded stream.
  if (policy.encoded(headers)) return 0;
  try {
    const get = (k) => (headers && typeof headers.get === 'function' ? headers.get(k) : (headers || {})[k]);
    const cr = String(get('content-range') || '');
    const m = cr.match(/\/(\d+)\s*$/);
    if (m) return parseInt(m[1], 10) || 0;
    return parseInt(get('content-length') || '0', 10) || 0;
  } catch (_) { return 0; }
}

/**
 * 纯函数：由「实测速度 + 文件大小」决定分段数与并发数。
 * 慢源（<12MB/s）多半是单流被限速 → 多开连接；快源单流已接近上限 → 少开，免得被对端限流。
 */
function planSegments(total, mbps, opts) {
  const o = opts || {};
  const segMax = o.segMax || SEG_MAX;
  const concMax = o.concurrencyMax || SEG_CONCURRENCY_MAX;
  const minBytes = o.segMinBytes || SEG_MIN_BYTES;
  if (!total || total < minBytes) return { segCount: 1, concurrency: 1, reason: '文件过小' };
  const want = (mbps > 0 && mbps >= 12) ? 4 : 8;
  const bySize = Math.floor(total / (1024 * 1024));
  const segCount = Math.max(1, Math.min(segMax, want, bySize));
  return { segCount, concurrency: Math.max(1, Math.min(concMax, segCount)) };
}

/** 纯函数：按已测得的 host 速度顺序重排候选 URL（没测到的排最后，保持原相对顺序） */
function orderByHostRank(urls, hostRank) {
  const list = [...new Set((urls || []).filter(Boolean))];
  if (!hostRank || !hostRank.length) return list;
  const rank = new Map();
  hostRank.forEach((h, i) => {
    const k = typeof h === 'string' ? h : (h && h.host);
    if (k && !rank.has(k)) rank.set(k, i);
  });
  return list
    .map((u, i) => ({ u, i, r: rank.has(hostOf(u)) ? rank.get(hostOf(u)) : 999 }))
    .sort((a, b) => (a.r - b.r) || (a.i - b.i))
    .map((x) => x.u);
}

/**
 * 纯函数：分卷仓库里第 index 卷（1 起）的期望字节数。
 * 固定 25 MiB 切片，最后一卷是余数；推导不出（清单不一致）时返回 0 表示「不校验」。
 */
function expectedPartSize(total, parts, index) {
  if (!total || !parts || index < 1 || index > parts) return 0;
  const remaining = total - (index - 1) * PART_CHUNK;
  if (remaining <= 0) return 0;
  return Math.min(PART_CHUNK, remaining);
}

/** 纯函数：manifest 的 size/parts 是否自洽（自洽才敢用推导值当校验依据） */
function partsLayoutOk(total, parts) {
  return Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(parts) &&
    parts === Math.ceil(total/PART_CHUNK);
}

module.exports = function createFastDownload({ net, fs, path, nodeFetch }) {
  const _rankCache = new Map();   // key: URL 列表 → { at, ranked }

  // ============================================================
  // 传输层：Node(undici, HTTP/1.1) 优先，Chromium(net.fetch) 兜底
  // ------------------------------------------------------------
  // 实测（Electron 33 主进程，同一批 CNB 分卷、同样 12 路并发）：
  //   · cnb.cool 的 ALPN 协商结果是 **h2**；
  //   · Chromium net.fetch 走 HTTP/2 → **0.28 MB/s**（连接零字节、频繁被中止）；
  //   · Node fetch 走 HTTP/1.1   → **26.01 MB/s**（约 93 倍）。
  // 这正是「资源中心下载龟速 / 下一半就断」的真身：以前所有下载都走 net.fetch。
  // 反过来，Node 的 fetch 不读 Windows 系统代理，所以企业代理环境里它可能连不通 ——
  // 因此保留 Chromium 作为兜底：某条通道连续失败 3 次就把顺序换过来（会话内记住）。
  // ============================================================
  const transports = [];
  const nf = nodeFetch || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (nf) transports.push({ id: 'node', fetch: nf });
  // Electron net.fetch rejects manual redirects instead of returning the
  // Location header. Recover one hop only. download-policy still checks
  // protocol, credentials, header scope and the total redirect limit.
  async function chromiumFetch(url, options) {
    try { return await net.fetch(url,options); }
    catch (error) {
      if (!/redirect was cancel+ed/i.test(error.message) || !net.request ||
          options.redirect!=='manual' || options.signal.aborted) throw error;
      return new Promise((resolve,reject)=>{
        const req=net.request({url,method:'GET',redirect:'manual',credentials:'omit',useSessionCookies:false});
        for (const [k,v] of Object.entries(options.headers||{})) req.setHeader(k,v);
        let ended=false;
        const stop=(err,redirect)=>{
          if(ended)return;
          ended=true;
          options.signal.removeEventListener('abort',abort);
          if(err)reject(err);else resolve(redirect);
          req.abort();
        };
        const abort=()=>stop(cancelledError());
        req.on('error',err=>stop(err));
        req.once('redirect',(status,_method,location)=>{
          if(!location)return stop(error);
          stop(null,{status,headers:new Headers({location})});
        });
        req.once('response',()=>stop(error));
        // Electron may close the request writable before delivering the redirect.
        options.signal.addEventListener('abort',abort,{once:true});
        if(options.signal.aborted)abort();else req.end();
      });
    }
  }
  if (net && typeof net.fetch === 'function') transports.push({ id: 'chromium', fetch: chromiumFetch });
  if (!transports.length) throw new Error('fast-download 需要至少一个 fetch 实现（Node 或 Chromium）');
  // Keep measured preferences local to each host. Node uses the direct
  // route, Chromium follows the system network configuration.
  const routes = new Map();
  function rememberRoute(url, id) {
    if (routes.size >= 128) routes.delete(routes.keys().next().value);
    routes.set(hostOf(url), {id, until:Date.now()+90000});
  }
  const _fails = {};
  let _prefer = transports[0].id;
  const pickTransports = () => (transports.length < 2 ? transports.slice() : (transports[0].id === _prefer ? transports.slice() : transports.slice().reverse()));
  const recordOk = (id) => { _fails[id] = 0; if (_prefer !== id) _prefer = id; };
  const recordFail = (id) => { _fails[id] = (_fails[id] || 0) + 1; if (_fails[id] >= 3) { const other = transports.find((t) => t.id !== id); if (other) _prefer = other.id; } };

  function cancelledError() {
    const e = new Error('已取消下载');
    e.cancelled = true;
    return e;
  }

  function short(e) {
    const s = String((e && e.message) || e || '').replace(/https?:\/\/[^\s'"]+/gi,'[source]').replace(/Bearer\s+\S+/gi,'[authorization]');
    return s.length > 140 ? s.slice(0, 140) + '…' : s;
  }

  function wrapError(prefix,error) {
    const e = policy.diagnostic(error);
    return Object.assign(Error(prefix+short(e)), {
      code:e.code,status:e.status,permanent:e.permanent,retryMs:e.retryMs,
    });
  }
  function localFailure(e) { return ['ENOSPC','EACCES','EROFS','EBUSY','EPERM','FILE_BUSY','EDQUOT','EISDIR','EEXIST','LOCAL_CACHE'].includes(e?.code); }
  function checkFile(file) {
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(st && (!st.isFile() || st.nlink !== 1))throw Object.assign(Error('下载缓存文件冲突，请检查模型目录'),{code:'LOCAL_CACHE'});
    return st?.size || 0;
  }
  async function closeWriter(ws,flush=false) {
    if(flush && ws?.closed && ws.errored)throw ws.errored;
    if(!ws || ws.closed)return;
    await new Promise((resolve,reject)=>{
      let error=ws.errored;
      ws.once('error',err=>{error=err;});
      ws.once('close',()=>flush && error ? reject(error) : resolve());
      if(flush)ws.end();else ws.destroy();
    });
  }

  const isDigest = digest => /^[0-9a-f]{64}$/i.test(digest);
  function segmentIdentity(dest,key,total,span,expect) {
    if(!isDigest(key))return null;
    const marker=dest+'.segments.meta';
    const identity=JSON.stringify({v:1,key:key.toLowerCase(),total,span,expect:expect.toLowerCase()});
    const match=checkFile(marker)===identity.length && fs.readFileSync(marker,'utf8')===identity;
    return {match,marker,identity};
  }
  const mismatch = (permanent=false) => Object.assign(Error('SHA256 校验失败，请刷新资源或更换下载源后重试'),{code:'DIGEST_MISMATCH',permanent});
  async function digestPrefix(hash, file, stop) {
    for await(const chunk of fs.createReadStream(file,{highWaterMark:256*1024})) {
      stop();
      hash.update(chunk);
    }
  }

  // 小型、需整体校验后才能落盘的文件。仅发出一次业务请求，不对计数接口做 Range 探测。
  async function downloadBuffer({ url, headers, ctrl, maxBytes, onProgress, connectMs, stallMs, transport }) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('Invalid byte limit');
    if (ctrl?.signal.aborted) throw cancelledError();
    const stream = await fetchGuarded(url, { headers, ctrl, connectMs, stallMs, readErrorBody: true, transport });
    const { res, reader, srcCtrl } = stream;
    const abort = () => { srcCtrl.abort(); void reader.cancel().catch(() => {}); };
    ctrl?.signal.addEventListener('abort', abort, { once: true });
    let finished = false;
    try {
      if (ctrl?.signal.aborted) throw cancelledError();
      const limit = res.ok ? maxBytes : Math.min(65536, maxBytes);
      const declared = Number(res.headers.get('content-length')) || 0;
      const tooLarge = () => Object.assign(new Error('Download exceeds byte limit'), { code: 'TOO_LARGE' });
      if (declared > limit) throw tooLarge();
      const total = res.headers.get('content-encoding') ? 0 : declared;
      let data = Buffer.allocUnsafe(Math.min(limit, total || 65536));
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (ctrl?.signal.aborted) throw cancelledError();
        if (done) break;
        const next = size + value.byteLength;
        if (next > limit) throw tooLarge();
        if (next > data.length) {
          const grown = Buffer.allocUnsafe(Math.min(limit, Math.max(next, data.length * 2)));
          data.copy(grown, 0, 0, size);
          data = grown;
        }
        data.set(value, size);
        size = next;
        if (res.ok) onProgress?.(size, total);
      }
      if (total && size !== total) throw new Error('Incomplete response');
      finished = true;
      return { ok: res.ok, status: res.status, headers: res.headers, bytes: data.subarray(0, size) };
    } finally {
      ctrl?.signal.removeEventListener('abort', abort);
      stream.cleanup();
      if (!finished && !srcCtrl.signal.aborted) abort();
    }
  }

  /**
   * 带防护的 fetch。
   *   · connectMs：只约束「响应头到达」，正文流不受总时长限制（大文件不会被砍断）
   *   · stallMs：停滞看门狗 —— 按**实际收到字节**判定，收到数据就刷新计时
   */
  async function fetchOnce(transport, url, { headers, ctrl, connectMs, readErrorBody }) {
    const srcCtrl = new AbortController();
    const onUser = () => { try { srcCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };
    if (ctrl) { if (ctrl.signal.aborted) onUser(); else ctrl.signal.addEventListener('abort', onUser); }
    let timedOut=false;
    const timer = setTimeout(() => { timedOut=true; try { srcCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }, connectMs);
    let r;
    try {
      r = await policy.request(transport.fetch,url,headers,srcCtrl.signal);
    } catch (error) {
      throw timedOut ? policy.diagnostic({code:'ETIMEDOUT'}) : policy.diagnostic(error);
    } finally {
      clearTimeout(timer);
      try { if (ctrl) ctrl.signal.removeEventListener('abort', onUser); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
    if (!r || (!r.ok && !readErrorBody) || !r.body) {
      srcCtrl.abort();
      throw policy.statusError(r);
    }
    return { res: r, srcCtrl };
  }

  async function fetchGuarded(url, { headers, ctrl, connectMs = 30000, stallMs = 30000, readErrorBody = false, transport } = {}) {
    const hint=routes.get(hostOf(url));
    const list=transport ? transports.filter(t=>t.id===transport) : pickTransports();
    if (!transport && hint?.until>Date.now() && list[1]?.id===hint.id) list.reverse();
    let lastErr = null;
    for (const t of list) {
      try {
        const { res, srcCtrl } = await fetchOnce(t, url, { headers, ctrl, connectMs, readErrorBody });
        if (!transport) recordOk(t.id);
        const raw = res.body.getReader();
        let lastData = Date.now(), stalled=false;
        const watchdog = setInterval(() => {
          if (Date.now() - lastData > stallMs) { stalled=true; try { srcCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
        }, 2000);
        // 包装 reader：每读到数据就刷新停滞计时。
        const reader = {
          read: async () => {
            try {
              const o=await raw.read();
              if(stalled)throw policy.diagnostic({code:'ETIMEDOUT'});
              if(!o.done)lastData=Date.now();
              return o;
            } catch(error) {
              if(ctrl?.signal.aborted)throw cancelledError();
              if (!transport && list.length>1) rememberRoute(url,list.find(x=>x!==t).id);
              throw stalled ? policy.diagnostic({code:'ETIMEDOUT'}) : policy.diagnostic(error);
            }
          },
          cancel: (reason) => raw.cancel(reason),
        };
        // Keep cancellation wired up after the headers, including a stalled first byte.
        const abort = () => srcCtrl.abort();
        if (ctrl?.signal.aborted) abort();
        else ctrl?.signal.addEventListener('abort', abort, { once: true });
        const cleanup = () => {
          clearInterval(watchdog);
          ctrl?.signal.removeEventListener('abort', abort);
        };
        return { res, reader, srcCtrl, cleanup, transport: t.id };
      } catch (e) {
        lastErr = e;
        // 用户取消：不再换传输层，直接抛给上层（上层据此判 cancelled）
        if (ctrl?.signal.aborted) throw cancelledError();
        if (e.status && e.status!==407 && e.status<500) throw e;
        if (!transport) {
          recordFail(t.id);
          if (list.length>1) rememberRoute(url,list.find(x=>x!==t).id);
        }
      }
    }
    throw lastErr || new Error('HTTP 请求失败（所有传输通道均不可用）');
  }

  // A named route takes precedence over both cached and measured speeds. Only
  // probe the chosen endpoint. Keep unused candidates for real transfer errors.
  async function preferredRoute(candidates, preferredUrl, head, ctrl, expectSize, minSize, report) {
    const list = [preferredUrl, ...candidates.filter(u => u !== preferredUrl)];
    const failed = [], refused = new Map();
    let retryAt=Infinity;
    const untested = url => ({ url, mbps: 0, total: 0, ranged: false });
    for (let i = 0; i < list.length; i++) {
      const url = list[i];
      if (ctrl.signal.aborted) throw cancelledError();
      report({ phase: 'probe', host: hostOf(url) });
      const started = Date.now();
      let gd;
      try {
        gd = await fetchGuarded(url, {
          headers: { ...head, Range: 'bytes=0-0' }, ctrl, connectMs: 3500, stallMs: 4000,
        });
        const { status, headers } = gd.res;
        const total = totalOfHeaders(headers);
        const ranged = status === 206 && !policy.encoded(headers);
        if (ranged && !/^bytes 0-0\/\d+$/i.test(headers.get('content-range') || '')) throw new Error('Invalid probe range');
        if (total) verifySize(total, { expectSize, minSize });
        const { done, value } = await gd.reader.read();
        if (done || !value?.length) throw new Error('Empty response');
        return [{ url, mbps: 0, total: total || expectSize, ranged, firstByteMs:Date.now()-started,
          etag:headers.get('etag') || '' },
          ...list.slice(i + 1).map(untested), ...failed.map(untested)];
      } catch (err) {
        if (ctrl.signal.aborted) throw cancelledError();
        if(err.permanent)refused.set(url,err);
        else {
          failed.push(url);
          if(err.status===429 || err.status>=500) {
            networkWindow.observe(hostOf(url),{error:err});
            retryAt=Math.min(retryAt,Date.now()+(err.retryMs || 250));
          } else retryAt=0;
        }
        report({ phase: 'retry', host: hostOf(url), error: short(err) });
      } finally {
        if (gd) {
          gd.cleanup();
          void gd.reader.cancel().catch(() => {});
        }
      }
    }
    // Some servers reject Range probes but allow a normal GET. The single
    // stream path still validates the full length and honors cancellation.
    if (!failed.length)throw [...refused.values()].at(-1);
    if(Number.isFinite(retryAt) && retryAt>Date.now())await policy.backoff(retryAt-Date.now(),ctrl.signal);
    return failed.map(untested);
  }

  /** 多源并发测速：各源读一小段计时 → 按实测速度降序返回（同批文件默认复用缓存） */
  async function rankMirrors(urls, ctrl, opts) {
    const o = opts || {};
    const list = [...new Set((urls || []).filter(Boolean))];
    if (!list.length) return [];
    const fast = !!o.fastStart && list.length > 1;
    const key = (o.measureRoutes?'dual|':'') + (fast ? 'quick|' + (o.expectSize || 0) + '|' : '') + list.join('|');
    const hit = _rankCache.get(key);
    if (o.useCache !== false && hit && Date.now() - hit.at < RANK_TTL_MS) return hit.ranked;
    const probeBytes = fast && o.expectSize ? Math.min(384 * 1024, o.expectSize) : PROBE_BYTES;
    const probeCtrl = fast ? new AbortController() : ctrl;
    const stopProbes = () => probeCtrl.abort();
    if (ctrl?.signal.aborted) return [];
    if (fast) ctrl?.signal.addEventListener('abort', stopProbes, { once: true });
    const probe = async (u,transport) => {
      const t0 = Date.now();
      const gd = await fetchGuarded(u, {
        headers: { 'user-agent': UA_DEFAULT, Range: 'bytes=0-' + (probeBytes - 1) },
        ctrl: probeCtrl, transport, connectMs: 8000, stallMs: 10000,
      });
      try {
        let got = 0;
        const total = totalOfHeaders(gd.res.headers);
        const ranged = gd.res.status === 206 && !policy.encoded(gd.res.headers);
        if (fast && o.expectSize && ((total && total !== o.expectSize) ||
            (ranged && gd.res.headers.get('content-range') !==
              'bytes 0-' + (probeBytes - 1) + '/' + o.expectSize))) {
          gd.srcCtrl.abort();
          throw new Error('Mirror returned a different file or byte range');
        }
        for (;;) {
          const { done, value } = await gd.reader.read();
          if (done) break;
          got += value.length;
          if (got >= probeBytes || Date.now() - t0 >= PROBE_MS) {
            try { await gd.reader.cancel(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
            break;
          }
        }
        const ms = Math.max(1, Date.now() - t0);
        return { url: u, transport:gd.transport, mbps: (got / ms) * 1000 / 1048576, total, ranged, firstByteMs:ms, etag:gd.res.headers.get('etag') || '' };
      } finally { try { gd.cleanup(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
    };
    // Stop a stalled runner-up only after a complete, usable sample. Retain
    // interrupted URLs for real retries, without ranking them as measured.
    let grace = null, shortCircuit = false, settled;
    try {
      const probes = o.measureRoutes && transports.length>1
        ? list.flatMap(u=>transports.map(t=>[u,t.id])) : list.map(u=>[u]);
      settled = await Promise.all(probes.map(async ([u,transport]) => {
        try {
          const r = await probe(u,transport);
          if (fast && !grace && (r.mbps >= (o.expectSize ? 0.075 : 1) || (o.measureRoutes && o.expectSize <= probeBytes && r.total===o.expectSize && r.mbps>0)) && r.total >= (o.minSize || 1) &&
              (!o.expectSize || r.total === o.expectSize) && (!o.maxSize || r.total <= o.maxSize)) {
            grace = setTimeout(() => { shortCircuit = true; stopProbes(); }, r.mbps >= 1 ? 450 : 900);
          }
          return r;
        } catch (_) {
          return { url: u, mbps: 0, total: 0, ranged: false, interrupted: shortCircuit };
        }
      }));
    } finally {
      clearTimeout(grace);
      if (fast) ctrl?.signal.removeEventListener('abort', stopProbes);
    }
    if (ctrl?.signal.aborted) return [];
    const ranked = settled.filter((r) => r.mbps > 0).sort((a, b) => b.mbps - a.mbps);
    if (shortCircuit) ranked.push(...settled.filter(r => r.interrupted));
    if (o.measureRoutes) {
      const seen=new Set(), hosts=new Set();
      for(let i=0;i<ranked.length;){
        const r=ranked[i], host=hostOf(r.url);
        if(seen.has(r.url)){ranked.splice(i,1);continue;}
        if(r.mbps>0 && !hosts.has(host)){rememberRoute(r.url,r.transport);hosts.add(host);}
        seen.add(r.url);i++;
      }
    }
    if (ranked.length) _rankCache.set(key, { at: Date.now(), ranked });
    return ranked;
  }

  /** 只取远端文件总长度（HEAD 语义，用 1 字节 Range 代替 HEAD） */
  async function remoteSize(u, ctrl) {
    const gd = await fetchGuarded(u, {
      headers: { 'user-agent': UA_DEFAULT, Range: 'bytes=0-0' }, ctrl, connectMs: 8000, stallMs: 8000,
    });
    try { return totalOfHeaders(gd.res.headers); }
    finally { try { await gd.reader.cancel(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } try { gd.cleanup(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
  }

  /** 测速结果 → host 速度表，供同批其它文件直接复用（省掉每个文件一次测速） */
  function hostRankOf(ranked) {
    return (ranked || []).map((r) => ({ host: hostOf(r.url), mbps: r.mbps }));
  }

  /** 磁盘空间预检：不够就在动手前抛错（含所需/可用，便于用户自己腾地方） */
  function checkDiskSpace(dest, needBytes) {
    if (!needBytes || needBytes <= 0) return { ok: true, free: 0 };
    let free = 0;
    try {
      let dir = path.resolve(path.dirname(dest));
      for(;;) {
        try {
          const st=fs.statfsSync(dir);
          free=Number(st.bavail)*Number(st.bsize);
          break;
        } catch(error) {
          const parent=path.dirname(dir);
          if(error.code!=='ENOENT'||parent===dir)throw error;
          dir=parent;
        }
      }
    } catch (_) { return { ok: true, free: 0, unknown: true }; }
    const need = Math.ceil(needBytes * 1.05);
    if (free < need) {
      const gb = (n) => (n / 1073741824).toFixed(2) + ' GB';
      throw Object.assign(new Error('磁盘空间不足：需要约 ' + gb(need) + '，可用 ' + gb(free) + '（' + path.dirname(dest) + '），请清理空间或更改目录后重试'),{code:'ENOSPC',required:need,free});
    }
    return { ok: true, free };
  }

  /** 完整性校验：期望长度 / 远端声明长度 / 最小体积 */
  function verifySize(size, o) {
    const opt = o || {};
    const what = opt.label ? '（' + opt.label + '）' : '';
    if (opt.expectSize && size !== opt.expectSize) {
      throw new Error('大小不符' + what + '：' + size + '/' + opt.expectSize + '（传输被截断，已丢弃，可重试）');
    }
    if (opt.total && size !== opt.total) throw new Error('大小不符' + what + '：' + size + '/' + opt.total);
    if (opt.minSize && size < opt.minSize) throw new Error('文件过小' + what + '：' + size + ' B（可能被代理拦截）');
    return true;
  }

  // Never trim a whole directory. Even if a filename starts with the same
  // string as the target, it must match one of our exact scratch formats.
  function clearParts(dest, level) {
    if (!dest || typeof dest !== 'string') return;
    const dir = path.dirname(dest), prefix = path.basename(dest) + '.';
    let files;
    try { files = fs.readdirSync(dir); } catch { return; }
    for (const name of files) {
      if (!name.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      const owned = /^fs\d+\.[a-z0-9]{6,14}\.tmp$/.test(suffix) ||
        (level >= 1 && (/^fs\d+(?:\.[a-f0-9]{16}\.\d+\.part)?$/i.test(suffix) || suffix==='segments.meta')) ||
        (level >= 2 && (suffix === 'part' || suffix === 'part.meta'));
      if (!owned) continue;
      const file = path.join(dir, name);
      try {
        const st = fs.lstatSync(file);
        if (st.isFile() && st.nlink === 1) fs.unlinkSync(file);
      } catch { /* A busy file can be retried by the next maintenance pass. */ }
    }
  }
  const cleanSegTmp = dest => clearParts(dest, 0);
  const cleanSegments = dest => clearParts(dest, 1);
  const cleanDownloadParts = dest => clearParts(dest, 2);

  /**
   * 高速下载单个文件。
   * @returns {Promise<{size:number,total:number,host:string,segments:number}>}
   *          取消时抛出的 Error 带 `.cancelled = true`
   */
  async function downloadFast(opts) {
    const {
      urls, dest, headers, minSize = 200000, onProgress,
      isUserAbort, ctrl: outerCtrl, segMax = SEG_MAX, concurrency = SEG_CONCURRENCY,
      singleStream = false, hostRank = null, expectSize = 0, label = '', noProbe = false, preferredUrl = '', maxSize = 0, resumeKey = '',
      adaptiveStreams = false, expectedSha256 = '',
    } = opts || {};
    if(expectedSha256 && !/^[0-9a-f]{64}$/i.test(expectedSha256))throw Error('下载清单的 SHA256 无效');
    const abortObj = isUserAbort || {};
    const head = { 'user-agent': UA_DEFAULT, ...(headers || {}) };
    let lastBytes = 0;
    const report = (p) => {
      if (Number.isFinite(p.received)) lastBytes = p.received;
      if (p.phase === 'retry' && p.received == null && expectSize) {
        p = {...p, received:lastBytes, total:expectSize, speed:0};
      }
      try { onProgress && onProgress({ host: '', label, ...p }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };

    const candidates = [...new Set((urls || []).filter(Boolean))];
    if (!candidates.length) throw new Error('没有可用的下载源');
    try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }

    // ---- 统一的取消信号 ----
    const ctrl = new AbortController();
    const kill = () => { try { ctrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };
    if (outerCtrl) { if (outerCtrl.signal.aborted) kill(); else outerCtrl.signal.addEventListener('abort', kill); }
    const userAborted = () => !!(abortObj.aborted || abortObj.isUserAbort);
    const stopped = () => ctrl.signal.aborted || userAborted();
    const checkStop = () => { if (stopped()) throw cancelledError(); };

    try {
      // A sole pinned source needs no throughput race. Fetch small files and
      // resume a sequential download directly, otherwise probe just one byte.
      checkStop();
      const sole = candidates.length === 1;
      const bytesAt = checkFile;
      const sequential = expectSize ? bytesAt(dest + '.part') : 0;
      if (sequential && sequential <= expectSize && resumeKey) lastBytes = sequential;
      // Prefer the most complete compatible cache. A failed probe on a
      // previous launch can leave a short sequential fallback alongside
      // completed segments. Never downgrade to that smaller prefix.
      let rangedBytes = 0;
      if (!singleStream && expectSize && /^[0-9a-f]{64}$/i.test(resumeKey)) {
        const n = planSegments(expectSize, 0, { segMax, concurrencyMax: concurrency }).segCount;
        const span = Math.ceil(expectSize / n);
        const identity=n>1 && segmentIdentity(dest,resumeKey,expectSize,span,expectedSha256);
        for (let i = 0; i < n && identity?.match; i++) {
          const file = dest + '.fs' + i;
          const length = Math.min(span, expectSize - span * i);
          const have = bytesAt(file + '.' + resumeKey.slice(0, 16) + '.' + span + '.part');
          rangedBytes += bytesAt(file) === length ? length : have < length ? have : 0;
        }
      }
      const knownRanges = rangedBytes > sequential;
      const resume = sequential > 0 && !knownRanges;
      // ---- ① 用户选定线路优先，未指定时复用同批测速或重新测速 ----
      let ranked;
      const explicit = !!preferredUrl && candidates.includes(preferredUrl);
      const preferred = explicit || sole;
      const direct = noProbe && singleStream && expectSize && /^[0-9a-f]{64}$/i.test(resumeKey);
      if (direct || (knownRanges && (sole || explicit)) || (!explicit && sole && expectSize && (resume || singleStream || expectSize < SEG_MIN_BYTES))) {
        // A pinned small file costs less to download than sampling a full
        // copy from every mirror first. Preserve the exact URL preference.
        const directOrder=explicit ? [preferredUrl,...candidates.filter(u=>u!==preferredUrl)] : orderByHostRank(candidates,hostRank);
        ranked = directOrder.map(url =>
          ({ url, mbps: 0, total: expectSize, ranged: !!knownRanges }));
        report({ phase: 'ranked', host: hostOf(ranked[0].url), sources: ranked.length, ranged: !!knownRanges });
      } else if (preferred) {
        ranked = await preferredRoute(candidates, explicit ? preferredUrl : candidates[0], head, ctrl, expectSize, minSize, report);
        checkStop();
        report({ phase: 'ranked', host: hostOf(ranked[0].url), sources: ranked.length, ranged: ranked[0].ranged });
      } else if (hostRank && hostRank.length) {
        ranked = orderByHostRank(candidates, hostRank).map((u) => ({ url: u, mbps: 0, total: 0, ranged: false }));
        report({ phase: 'ranked', host: hostOf(ranked[0].url), sources: ranked.length, text: '沿用已测速的源顺序' });
      } else {
        report({ phase: 'probe', text: '正在测速选择最快的下载源…' });
        ranked = await rankMirrors(candidates, ctrl, { useCache: !noProbe, fastStart: true, measureRoutes:opts.measureRoutes, expectSize, minSize, maxSize }).catch(() => []);
        checkStop();
        if (!ranked.length) ranked = candidates.map((u) => ({ url: u, mbps: 0, total: 0, ranged: knownRanges }));
        else if (resumeKey) {
          // A route interrupted during sampling may recover mid-download.
          for (const url of candidates) if (!ranked.some(r => r.url === url)) {
            ranked.push({ url, mbps: 0, total: 0, ranged: false });
          }
        }
        report({ phase: 'ranked', host: hostOf(ranked[0].url), speed: ranked[0].mbps, sources: ranked.length, ranged: ranked[0].ranged });
      }
      const order = ranked.map((r) => r.url);
      checkStop();

      // ---- ② 定长度 + 定分段计划 ----
      let total = ranked[0].total || expectSize || 0;
      if (!total && ranked[0].ranged) { try { total = await remoteSize(order[0], ctrl); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
      checkStop();
      if (maxSize) {
        const size = total || expectSize;
        if (!Number.isSafeInteger(size) || size < minSize || size > maxSize) {
          throw Object.assign(new Error('Invalid remote file size'), { code: 'SIZE' });
        }

      }
      let plan = { segCount: 1, concurrency: 1 };
      if (!singleStream && !resume && ranked[0].ranged && total) {
        plan = planSegments(total, resumeKey ? 0 : ranked[0].mbps, { segMax, concurrencyMax: concurrency });
      }

      if(total && (maxSize || expectSize)) {
        const held = plan.segCount>1 ? rangedBytes : sequential;
        const goal = total*(plan.segCount>1?2:1);
        checkDiskSpace(dest, goal-Math.min(held,total));
      }
      if (plan.segCount > 1) {
        if(adaptiveStreams)plan.concurrency=networkWindow.lanes(hostOf(order[0]),plan.concurrency,ranked[0].firstByteMs,plan.segCount);
        try {
          return await runSegmented({
            order, dest, total, segCount: plan.segCount, concurrency: plan.concurrency, preferred, resumeKey,
            head, minSize, expectSize, label, report, checkStop, stopped, ctrl, adaptiveStreams, expectedSha256, etag:ranked[0].etag,
          });
        } catch (e) {
          if (e && (e.cancelled || e.permanent || localFailure(e))) throw e;
          report({ phase: 'retry', host: hostOf(order[0]), error: '分段下载失败，改用单连接续传：' + short(e) });
          cleanSegTmp(dest);
        }
      }

      // ---- ③ 单连接 + 断点续传（兜底 / 小文件 / 源不支持 Range）----
      const result = await runSingle({ order, measured: opts.measureRoutes ? ranked : null, dest, total, resumeKey, expectedSha256, expectSize: expectSize || (maxSize ? total : 0), label, head, minSize, report, checkStop, stopped, ctrl });
      if (resumeKey || !singleStream) cleanDownloadParts(dest);
      return result;
    } catch(error) {
      if(stopped())throw cancelledError();
      throw policy.diagnostic(error);
    } finally {
      outerCtrl?.signal.removeEventListener('abort', kill);
    }
  }

  // ============================================================
  // 分段并发下载（源支持 Range 时）
  // ============================================================
  async function runSegmented({ order, dest, total, segCount, concurrency, preferred, resumeKey, head, minSize, expectSize, label, report, checkStop, stopped, ctrl, adaptiveStreams, expectedSha256, etag }) {
    const segSize = Math.ceil(total / segCount);
    const segPath = (i) => dest + '.fs' + i;
    const segBytes = (i) => Math.max(0, Math.min(total, (i + 1) * segSize) - i * segSize);

    // Only manifests that pin the entire file by SHA-256 may keep a
    // partially written range. A changed revision or segment layout must
    // never append at an offset from the previous file.
    const identity=segmentIdentity(dest,resumeKey,total,segSize,expectedSha256);
    const resumable = !!identity;
    if(!identity?.match) {
      // A complete old .fsN has no identity of its own. Never use it
      // just because its length happens to fit this revision.
      cleanSegments(dest);
      if(identity)fs.writeFileSync(identity.marker,identity.identity,{flag:'wx'});
    }
    const strong=/^"[^"\r\n]{1,384}"$/.test(etag||'')?etag:'';
    const complete = new Set();
    const partial = i => segPath(i) + '.' + resumeKey.slice(0, 16) + '.' + segSize + '.part';
    const offset = i => {
      if (!resumable) return 0;
      const st = fs.lstatSync(partial(i), { throwIfNoEntry: false });
      if (!st) return 0;
      if (!st.isFile() || st.nlink > 1) throw new Error('无效的分段缓存');
      if (st.size > 0 && st.size < segBytes(i)) return st.size;
      fs.unlinkSync(partial(i));
      return 0;
    };

    let segCtrl = new AbortController();
    const onOuterAbort = () => { try { segCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };
    if (ctrl.signal.aborted) onOuterAbort(); else ctrl.signal.addEventListener('abort', onOuterAbort);
    const releaseOuter = () => { try { ctrl.signal.removeEventListener('abort', onOuterAbort); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };

    // 续传：已完成且长度正确的分段直接跳过
    let downloaded = 0;
    const todo = [];
    for (let i = 0; i < segCount; i++) {
      const size=checkFile(segPath(i));
      if (identity?.match && size === segBytes(i)) {
        downloaded+=size;
        complete.add(i);
      }
      else { downloaded += offset(i); todo.push(i); }
    }

    let lastSend = 0, lastT = 0, lastR = 0, speed = 0;
    let lastHost = hostOf(order[0]), lastTransport = '';
    const sendP = (done) => {
      const now = Date.now();
      if (!done && now - lastSend < 250) return;
      lastSend = now;
      if (!done) {
        if (!lastT) { lastT = now; lastR = downloaded; }
        else if (now - lastT >= 400) { speed = ((downloaded - lastR) / (now - lastT)) * 1000; lastT = now; lastR = downloaded; }
      }
      const pct = total ? Math.min(99, Math.round(downloaded / total * 100)) : 0;
      report({ received: downloaded, total, percent: pct, speed, host: lastHost, transport:lastTransport, segmented: segCount, label, done: !!done });
    };
    sendP(false);

    const switched = new Set();
    const fetchSeg = async (i, url, meter) => {
      const have = offset(i);
      const canSwitch = resumable && !preferred && order.length > 1 && !switched.has(i);
      let windowStart = Date.now(), windowBytes = 0;
      const start = i * segSize + have;
      const end = Math.min(total, (i + 1) * segSize) - 1;
      const gd = await fetchGuarded(url, {
        headers: { ...head, Range: 'bytes=' + start + '-' + end,
          ...(strong && url===order[0] ? {'If-Range':strong} : {}) },
        ctrl: segCtrl, connectMs: resumable && order.length > 1 ? 9000 : 20000,
        stallMs: resumable && order.length > 1 ? 15000 : 60000,
      });
      // 每次尝试都用唯一临时名：重试同一分段时不会与上一轮残留的文件句柄打架
      //（Windows 上「先 rm 再同名 open」经常拿到 EPERM）
      const fn = resumable ? partial(i) : segPath(i) + '.' + Date.now().toString(36) + '.tmp';
      let got = 0;
      let ws = null;
      try {
        if (gd.res.status !== 206 || (strong && url===order[0] && gd.res.headers.get('etag')!==strong)) {
          throw Object.assign(Error('来源版本变更或不支持分段（Range），改用整文件'),{code:'INVALID_RANGE'});
        }
        if (!policy.rangeInfo(gd.res, start, end, total)) {
          throw Object.assign(Error('分段范围不符'),{code:'INVALID_RANGE'});
        }
        ws = fs.createWriteStream(fn, { flags: have ? 'a' : 'wx' });
        const errP = new Promise((_res, rej) => ws.on('error', rej));
        errP.catch(() => {});
        const reader = gd.reader;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (stopped()) { try { reader.cancel(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } throw cancelledError(); }
          got += value.length;
          if (got + have > segBytes(i)) {
            got -= value.length;
            throw new Error('分段长度超限');
          }
          downloaded += value.length;
          lastHost = hostOf(url); lastTransport=gd.transport;
          sendP(false);
          const writeStart = Date.now();
          await Promise.race([errP, new Promise((res2, rej2) => ws.write(value, (err) => (err ? rej2(err) : res2())))]);
          meter.written(value.byteLength, writeStart);
          // A trickling connection never reaches the no-data timeout. Switch at
          // most once per segment, only after persisting the received bytes.
          if (canSwitch) {
            const now = Date.now();
            if (slowSegment(now - windowStart, got - windowBytes, segBytes(i) - have - got)) {
              switched.add(i);
              throw new Error('下载速度过低，换源续传');
            }
            if (now - windowStart >= 12000) { windowStart = now; windowBytes = got; }
          }
        }
        await closeWriter(ws,true);
        ws = null;
        if (got + have !== segBytes(i)) throw new Error('分段长度不符：' + (got + have) + '/' + segBytes(i));
        fs.renameSync(fn, segPath(i));
        complete.add(i);
      } catch (e) {
        gd.srcCtrl.abort();
        await closeWriter(ws);
        ws = null;
        // Count only bytes retained on disk. A failed first write must not
        // move the next request's range forward.
        downloaded = Math.max(0, downloaded - got - have + offset(i));
        throw e;
      } finally {
        // 先关写入流再删文件：Windows 下文件被占用时删除会静默失败
        if (!resumable) try { fs.rmSync(fn, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
        try { gd.cleanup(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      }
    };

    // 分段优先走选定线路，未指定才用测速结果。仅失败的分段换源。
    //
    // 这里刻意**不**做「分段均衡分摊到各镜像」：当镜像之间速度差距大时（实测同一
    // 文件在 CNB 可到 50MB/s、某加速站只有 200KB/s），分摊会让最慢的那一段成为
    // 整个下载的瓶颈 —— 总耗时不取决于最快源，而取决于最慢源。
    const sourceOrder = order.slice();
    const pickUrl = (i, attempt) => {
      if (preferred) return sourceOrder[attempt % sourceOrder.length];
      if (attempt === 0) return sourceOrder[0];
      const rest = sourceOrder.slice(1);
      if (!rest.length) return sourceOrder[0];
      return rest[(i + attempt) % rest.length];
    };
    const runOne = async (i) => {
      let lastErr = null;
      const maxAttempt = Math.max(3, sourceOrder.length);
      for (let attempt = 0; attempt < maxAttempt; attempt++) {
        const url = pickUrl(i, attempt);
        checkStop();
        const release=adaptiveStreams ? await networkWindow.acquire(hostOf(url),segCtrl.signal) : null;
        const meter = networkWindow.measure(hostOf(url));
        try { checkStop(); await fetchSeg(i, url, meter); meter.finish(); return; }
        catch (e) {
          meter.finish(e);
          lastErr = e;
          if (e && e.cancelled) throw e;
          if (segCtrl.signal.aborted || localFailure(e)) throw e;
          if ((e.permanent || e.code==='INVALID_RANGE' || e.status===416) && sourceOrder.length===1) throw e;
          const retry=attempt+1<maxAttempt;
          if (retry)report({phase:'retry',retry:attempt+1,host:hostOf(url),error:short(e),label});
          if(release)release();
          if(retry && sourceOrder.length===1) {
            await policy.backoff(e.retryMs || Math.min(400 * Math.pow(2, attempt), 4000),segCtrl.signal);
          }
        } finally { if(release)release(); }
      }
      throw wrapError('分段 ' + i + ' 下载失败：',lastErr);
    };

    let cursor = 0;
    const runRound = async () => {
      cursor = 0;
      const workers = Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, async (_, slot) => {
        for (;;) {
          checkStop();
          if (segCtrl.signal.aborted) throw cancelledError();
          if (slot >= networkWindow.limit(hostOf(sourceOrder[0]), concurrency)) return;
          const idx = cursor++;
          if (idx >= todo.length) return;
          if(!complete.has(todo[idx]))await runOne(todo[idx]);
        }
      });
      // 用 allSettled 而非 all：一个镜像抽风时让其余分段自然收尾，错误信息才不失真
      const settled = await Promise.allSettled(workers);
      const errs = settled.filter((r) => r.status === 'rejected').map((r) => r.reason);
      if (!errs.length) return null;
      return errs.find((e) => !/aborted/i.test(String((e && e.message) || e))) || errs[0];
    };
    const stopRound = () => { try { segCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } };
    const startRound = () => {
      segCtrl = new AbortController();
      if (ctrl.signal.aborted) { try { segCtrl.abort(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
    };

    let fail = await runRound();
    if (fail && stopped()) fail = cancelledError();
    if (fail && !fail.cancelled && !fail.permanent && !localFailure(fail) && fail.code!=='INVALID_RANGE' && fail.status!==416) {
      // 整体再试一轮：重新测速排序（网络状况可能已变），已完成分段自动跳过
      stopRound();
      await policy.backoff(800,ctrl.signal);
      cleanSegTmp(dest);
      if (stopped()) { releaseOuter(); throw cancelledError(); }
      try {
        const reranked = preferred ? [] : await rankMirrors(sourceOrder, ctrl, { useCache: false, fastStart: true, expectSize, minSize });
        if (reranked.length) { sourceOrder.length = 0; sourceOrder.push(...reranked.map((r) => r.url)); }
      } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      startRound();
      fail = await runRound();
    }
    if (fail) {
      stopRound();
      cleanSegTmp(dest);
      releaseOuter();
      if (fail.cancelled || fail.permanent || localFailure(fail)) throw fail;
      throw wrapError('分段下载失败：',fail);
    }
    releaseOuter();
    checkStop();
    const part = dest+'.part';
    checkFile(part);
    fs.rmSync(part,{force:true});
    const hash=expectedSha256 && require('node:crypto').createHash('sha256');
    const pieces=async function*(){
      for(let i=0;i<segCount;i++){
        checkStop();
        if(checkFile(segPath(i))!==segBytes(i))throw Error('分段缓存大小不符');
        for await(const chunk of fs.createReadStream(segPath(i),{highWaterMark:256*1024})) {
          checkStop();
          if(hash)hash.update(chunk);
          yield chunk;
        }
      }
    };
    let created=false;
    const output=fs.createWriteStream(part,{flags:'wx'});
    output.once('open',()=>{created=true;});
    try {
      await require('node:stream/promises').pipeline(pieces(),output,{signal:ctrl.signal});
      if(hash && hash.digest('hex')!==expectedSha256.toLowerCase()) {
        cleanSegments(dest);
        throw mismatch();
      }
    } catch(error) {
      if(created)try{fs.unlinkSync(part);}catch{/* Keep the original failure. */}
      if(stopped())throw cancelledError();
      throw error;
    }
    const size = fs.statSync(part).size;
    if (size !== total) {
      try { fs.rmSync(part, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      throw new Error('合并后大小不符：' + size + '/' + total + '（可能被代理拦截）');
    }
    verifySize(size, { expectSize, total, minSize, label });
    checkStop();
    fs.renameSync(part, dest);
    cleanDownloadParts(dest);
    sendP(true);
    return { size, total, host: lastHost, segments: segCount };
  }

  // ============================================================
  // 单连接 + 断点续传（兜底路径）
  // ============================================================
  async function runSingle({ order, measured, dest, total, resumeKey, expectedSha256, expectSize, label, head, minSize, report, checkStop, stopped, ctrl }) {
    const part = dest + '.part';
    const meta = part+'.meta';
    const blocked = new Set();
    const key = /^[0-9a-f]{64}$/i.test(resumeKey) ? resumeKey.toLowerCase() : '';
    const checkedSize = checkFile;
    const discard = () => {
      for (const file of [part,meta]) { checkedSize(file); fs.rmSync(file,{force:true}); }
    };
    const cooldown = new Map();
    const MAX_ROUNDS = Math.max(4, order.length * 2);
    let lastErr = null;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      checkStop();
      const urls = order.slice(round%order.length).concat(order.slice(0,round%order.length)).filter(url=>!blocked.has(url));
      if (!urls.length)break;
      const remaining = url => Math.max(0,(cooldown.get(url)||0)-Date.now());
      const url = urls.reduce((best,candidate)=>remaining(candidate)<remaining(best)?candidate:best);
      if(remaining(url))await policy.backoff(remaining(url),ctrl.signal);
      checkStop();
      const meter = networkWindow.measure(hostOf(url));
      let ws = null;
      try {
        let have=checkedSize(part);
        const metaBytes=checkedSize(meta);
        const address=new URL(url);
        const source=require('node:crypto').createHash('sha256').update(address.origin+address.pathname).digest('hex');
        let previous=null;
        if (have && metaBytes && metaBytes < 2048) {
          try { previous=JSON.parse(fs.readFileSync(meta,'utf8')); } catch { /* rebuild */ }
        }
        let hash=expectedSha256 && require('node:crypto').createHash('sha256');
        if(have && total===have && hash) {
          await digestPrefix(hash,part,checkStop);
          if(hash.digest('hex')===expectedSha256.toLowerCase()) {
            verifySize(have,{expectSize,total,minSize,label});
            checkStop();
            fs.renameSync(part,dest);
            try{fs.unlinkSync(meta);}catch{/* Missing or busy metadata is not a payload failure. */}
            return {size:have,total,host:hostOf(url),segments:1};
          }
          discard();
          throw mismatch();
        }
        if (have && ((total && have >= total) || (metaBytes && (!previous || previous.key !== key ||
            (!key && (source !== previous.source || !previous.etag)) ||
            (total && previous.size && previous.size !== total))))) {
          discard();have=0;previous=null;
        }
        const headers={...head};
        if (have>0) {
          headers.Range='bytes='+have+'-';
          if(previous?.etag && source===previous.source)headers['If-Range']=previous.etag;
        }
        if(have && hash)await digestPrefix(hash,part,checkStop);
        checkStop();
        const gd = await fetchGuarded(url, { headers, ctrl, connectMs: 20000, stallMs: 25000 });
        try {
          const range = policy.rangeInfo(gd.res,have,null,total || expectSize);
          const etag=gd.res.headers.get('etag') || '';
          const strong=/^"[^"\r\n]{1,384}"$/.test(etag)?etag:'';
          // A legacy .part without a key/validator cannot be trusted by
          // size. A pinned SHA can still prove the entire resumed file.
          if (gd.res.status===206 && (!range || (have && !previous && !hash) || (have && previous?.etag &&
              previous.source===source && previous.etag!==strong))) {
            gd.srcCtrl.abort();discard();throw Error('续传范围或版本不符');
          }
          const resumable = !!range && have>0;
          if (!resumable) {
            if(have && hash)hash=require('node:crypto').createHash('sha256');
            have=0;
          }
          const clen = policy.encoded(gd.res.headers) ? 0 : Number(gd.res.headers.get('content-length')||0);
          const totalSize=range?.total || (clen ? have+clen : (total || expectSize || 0));
          if (gd.res.status!==200 && gd.res.status!==206) throw Error('无效的文件响应');
          if (expectSize && clen && totalSize !== expectSize) {
            gd.srcCtrl.abort();
            throw new Error('大小不符：' + totalSize + '/' + expectSize);
          }

          if (!resumable) discard();
          if(resumable) {
            if(checkedSize(part)!==have)throw Object.assign(Error('下载断点已被更改'),{code:'LOCAL_CACHE'});
            checkedSize(meta);
          }
          fs.writeFileSync(meta,JSON.stringify({key,source,size:totalSize,etag:strong}));
          ws = fs.createWriteStream(part, { flags: resumable ? 'a' : 'wx' });
          ws.on('error', () => {});

          // 低速轮换：连续低于 LOW_BPS 且已过热身 → 主动放弃当前源，换下一个（保留 .part 续传）。
          // 这是「有时几百 KB」的直接解法：慢源不再被一路走完。
          const t0 = Date.now();
          let winT = Date.now(), winB = have, lowSince = 0;
          let sampleAt = t0, sampleBytes = have, lastSend = 0, speed = 0;
          const reader = gd.reader;
          let got = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (stopped()) { try { reader.cancel(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } throw cancelledError(); }
            got += value.length;
            const received = have + got;
            if ((expectSize || total) && received > (expectSize || total)) {
              gd.srcCtrl.abort();
              throw new Error('下载长度超限');
            }
            const now = Date.now();
            if (now - sampleAt >= 400) {
              speed = (received - sampleBytes) * 1000 / (now - sampleAt);
              sampleAt = now; sampleBytes = received;
            }
            if (now - lastSend >= 250 || received === totalSize) {
              report({ received, total: totalSize, percent: totalSize ? 100 * received / totalSize : undefined, speed, host: hostOf(url), transport:gd.transport, segmented: 1, label });
              lastSend = now;
            }

            if (now - winT >= 3000) {
              const bps = ((received - winB) / (now - winT)) * 1000;
              winT = now; winB = received;
              if (now - t0 > LOW_WARMUP_MS && order.length > 1 && bps > 0 && bps < LOW_BPS &&
                  (!measured || measured.some(r => r.url !== url && urls.includes(r.url) && r.mbps * 1048576 > bps * 1.3))) {
                if (!lowSince) lowSince = now;
                else if (now - lowSince >= 6000) {
                  try { reader.cancel('slow'); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
                  throw new Error('当前源速度过低（' + Math.round(bps / 1024) + ' KB/s），换个源');
                }
              } else { lowSince = 0; }
            }
            const writeStart = Date.now();
            if(hash)hash.update(value);
            await new Promise((res2, rej2) => ws.write(value, (err) => (err ? rej2(err) : res2())));
            meter.written(value.byteLength, writeStart);
          }
          await closeWriter(ws,true);
          ws = null;
          checkStop();
          if(totalSize && have+got<totalSize)throw Error('下载长度不足，保留断点后继续重试');
          if(hash && hash.digest('hex')!==expectedSha256.toLowerCase()) {
            discard();
            throw mismatch(have===0);
          }
        } catch(error) {
          gd.srcCtrl.abort();
          throw error;
        } finally { try { gd.cleanup(); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }

        const st = fs.statSync(part);
        // 完整性优先级：期望长度（调用方给的权威值）> 远端声明长度 > 最小体积
        try {
          verifySize(st.size, { expectSize, total, minSize, label });
        } catch (e) {
          lastErr = e;
          // 比期望还大 = 残片已被污染（错误页/串流），必须丢弃；偏小则保留，下一轮用 Range 续传补齐
          if (expectSize && st.size > expectSize) { try { fs.rmSync(part, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
          continue;
        }
        checkStop();
        fs.renameSync(part,dest);
        try { fs.unlinkSync(meta); } catch { /* cleanup can be retried */ }
        meter.finish();
        return { size: st.size, total: total || st.size, host: hostOf(url), segments: 1 };
      } catch (e) {
        meter.finish(e);
        lastErr = e;
        await closeWriter(ws);
        if (e && e.cancelled) throw e;
        if (stopped()) throw cancelledError();
        if(localFailure(e))throw e;
        if (e.status===416) discard();
        if (e.permanent) {
          blocked.add(url);
          if (blocked.size===order.length)throw e;
        } else if (e.status===429 || e.status>=500) {
          cooldown.set(url,Date.now()+(e.retryMs || Math.min(3000,250*2**round)));
        }
        if (round+1<MAX_ROUNDS) report({ phase:'retry', retry: round + 1, host: hostOf(url), label, error: short(e) });
      }
    }
    if (stopped()) throw cancelledError();
    throw wrapError('下载失败（已轮换 ' + MAX_ROUNDS + ' 轮）：',lastErr);
  }

  /**
   * 多文件 / 多分卷并发下载（同一批复用一次测速结果）。
   * items: [{ urls, dest, expectSize, minSize, label, singleStream, segMax, concurrency, headers }]
   * 失败默认「快速停止」：已完成的文件/分卷保留在磁盘上，重试从断点继续。
   */
  async function downloadMany(items, opts) {
    const o = opts || {};
    const list = (items || []).filter(Boolean);
    if (!list.length) return [];
    const concurrency = Math.max(1, o.concurrency || FILE_CONCURRENCY);
    const totalBytes = list.reduce((s, it) => s + (it.expectSize || 0), 0);
    const prog = new Array(list.length).fill(0);
    const finished = new Array(list.length).fill(false);
    const results = new Array(list.length).fill(null);
    const emit = (i, p, isDone) => {
      if (isDone) {
        finished[i] = true;
        prog[i] = list[i].expectSize || p.size || p.received || prog[i];
      } else {
        prog[i] = Math.max(prog[i], p.received || 0);
      }
      const sum = prog.reduce((a, b) => a + b, 0);
      const doneCount = finished.filter(Boolean).length;
      try {
        o.onProgress && o.onProgress({
          index: i, count: list.length, doneCount,
          bytesDone: sum, bytesTotal: totalBytes,
          overallPercent: totalBytes ? Math.min(99, Math.round((sum / totalBytes) * 100)) : 0,
          label: list[i].label || '', done: !!isDone, ...p,
        });
      } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    };
    let cursor = 0, firstErr = null, stop = false;
    const jobs = batchJobs(list, concurrency);
    const worker = async (_, slot) => {
      for (;;) {
        if (stop) return;
        if (cursor >= jobs.length) return;
        const { index: i, indices } = jobs[cursor];
        const host = hostOf(list[i].preferredUrl || list[i].urls?.[0]);
        if (slot >= networkWindow.limit(host, concurrency)) return;
        cursor++;
        const it = list[i];
        try {
          const r = await downloadFast({
            headers: o.headers, hostRank: o.hostRank, ctrl: o.ctrl, isUserAbort: o.isUserAbort,
            ...it,
            onProgress: (p) => indices.forEach(j => emit(j, p, false)),
          });
          for (const j of indices) {
            results[j] = r;
            emit(j, { received: r.size, total: r.size, percent: 100, speed: 0, host: r.host }, true);
          }
        } catch (e) {
          for (const j of indices) results[j] = { error: e };
          if (e && e.cancelled) { if (!firstErr) firstErr = e; stop = true; return; }
          if (!firstErr) {
            firstErr = wrapError(it.label ? it.label + '：' : '', e);
          }
          if (o.stopOnError !== false) { stop = true; return; }
        }
      }
    };
    await Promise.allSettled(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    if (firstErr) throw firstErr;
    return results;
  }

  return {
    fetchGuarded, rankMirrors, remoteSize, hostRankOf,
    downloadFast, downloadMany, downloadBuffer,
    cleanSegTmp, cleanSegments, cleanDownloadParts,
    hostOf, cancelledError, verifySize, checkDiskSpace, planSegments,
    expectedPartSize, partsLayoutOk,
    PART_CHUNK, PARTS_CONCURRENCY, SEG_MAX,
  };
};

// Verified, size-pinned resources. Start with two or three connections,
// adapting only within a bounded pool without changing the resume layout.
function pinnedPlan(bytes, primary, sha256) {
  const streams = bytes >= 96 * 1024 * 1024 ? 3 : bytes >= 16 * 1024 * 1024 ? 2 : 1;
  const identity = /^[0-9a-f]{64}$/i.test(sha256) ? {resumeKey:sha256,expectedSha256:sha256} : {};
  if (streams === 1) return { singleStream:true,...identity };
  return { singleStream: false, preferredUrl: primary, segMax: 2 * streams, concurrency: streams, adaptiveStreams:true,
    ...identity };
}

function slowSegment(elapsed, received, remaining) {
  return elapsed >= 12000 && remaining >= 2 * 1024 * 1024 &&
    received * 1000 < 96 * 1024 * elapsed;
}

module.exports.pure = { slowSegment, pinnedPlan, planSegments, orderByHostRank, expectedPartSize, partsLayoutOk, totalOfHeaders, hostOf };
module.exports.PART_CHUNK = PART_CHUNK;
module.exports.PARTS_CONCURRENCY = PARTS_CONCURRENCY;
module.exports.SEG_MAX = SEG_MAX;
module.exports.FILE_CONCURRENCY = FILE_CONCURRENCY;
