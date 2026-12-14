// OSS 云端配置运行时：拉取解密 / 内建代理内核实例 / API 请求路由（直连⇄代理故障转移）
// 设计（对齐 Vortex）：
//   BuiltInProxy  内建代理节点数组（mihomo 格式），专用内核实例托管，不碰系统代理/TUN
//   NoDirect      仅约束未标注 route 的旧调用；显式 auto 允许真实 IP 直连
//   RemoteHosts   API 地址列表，启动健康探测择优 + 请求失败自动轮换
//   TelegramGroup / HomePage  UI 链接下发
const { app } = require('electron');
const { spawn } = require('child_process');
const https = require('https');
const tls = require('tls');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { OSS_CONFIG_URLS, DEFAULT_CONFIG, decryptConfig, normalizeConfig } = require('../lib/cloud-config');
// 引导占位域名与渲染层共用单一定义点（config.js）：所有面板请求经 apiRequest 重写为
// 云配置 RemoteHosts 优选地址，占位只在云配置未就绪时作为兜底目标
const APP_CONFIG = require('../renderer/config.js');

// 与 index.js 的 BIN 同理：asar 内的 exe 无法被 spawn，必须指向 asarUnpack 解包目录
const BIN = path.join(__dirname, '..', '..', 'bin').replace(path.sep + 'app.asar' + path.sep, path.sep + 'app.asar.unpacked' + path.sep);
// 内核可执行名跨平台：Windows = core.exe；macOS/Linux = core（darwin-arm64 mihomo，需 chmod +x，
// 未签名阶段还要 ad-hoc codesign，否则 Apple Silicon 直接 SIGKILL —— 见 macOS移植说明.md 阶段 1）
const IS_WIN = process.platform === 'win32';
const coreExe = path.join(BIN, IS_WIN ? 'core.exe' : 'core');
const BUILTIN_DIR = path.join(app.getPath('userData'), 'builtin-proxy');
let BUILTIN_PORT = 0;
const crypto = require('crypto');
const http = require('http');
let quitting = false, ensureFlight = null, initialized = false, failedUntil = 0;
let recoveries = [], active = null;
const endpoints = new Set();
const operations = new Set();
const ROUND_MS = 30000;
let configFlight = null;
function configReady() {
  if (cloudFromOss) return Promise.resolve();
  if (!configFlight) {
    const task = scope(10000);
    configFlight = bounded(loadCloudConfig(task.signal), task.signal)
      .finally(() => { task.cancel(); task.close(); configFlight = null; });
  }
  return configFlight;
}
function scope(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  operations.add(controller);
  if (quitting) controller.abort();
  return { signal: controller.signal, close() { clearTimeout(timer); operations.delete(controller); }, cancel() { controller.abort(); } };
}
function check(signal) { if (quitting || signal?.aborted) throw new Error('连接操作已取消或超时'); }
function bounded(promise, signal, cleanup = () => {}) {
  if (!signal) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(new Error('连接操作已取消或超时')); };
    if (signal.aborted) { Promise.resolve(promise).catch(() => {}); return abort(); }
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

let cloudCfg = { ...DEFAULT_CONFIG };
let apiBase = DEFAULT_CONFIG.RemoteHosts[0];
let builtinProc = null;
let builtinUp = false;
let cloudFromOss = false; // OSS 竞速是否成功（false=降级内置默认配置），供登录前检测 L0 判定
let directBrokenUntil = 0; // 直连失败后的"优先走代理"窗口（10 分钟，避免每次请求都先耗直连超时）
// 直连单次尝试的超时上限（ms）。直连被黑洞的网络（SYN 丢包）上，不限帽的直连会挂到调用方默认
// 15s 才失败，direct-first 请求按候选域名逐个转圈；3s 足够正常直连完成 TCP+TLS+首包，
// 更慢的直连对本类低敏请求没有价值，交给代理兜底更符合"别让用户转圈"的口径
const DIRECT_TIMEOUT_CAP = 3000;

// ─── OSS 拉取 / 缓存 ───
function httpGetText(url, timeout, signal) {
  return new Promise((res, rej) => {
    const req = https.get(url, { signal }, r => {
      if (r.statusCode !== 200) { r.resume(); return rej(new Error('HTTP ' + r.statusCode)); }
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => res(d));
    });
    req.on('error', rej);
    req.setTimeout(timeout, () => req.destroy(new Error('拉取超时')));
  });
}
// 覆写后删除：清掉旧版落盘的云配置缓存（加密/明文），一次性迁移后本地零记录
function shredFileCache(f) {
  try { fs.writeFileSync(f, Buffer.alloc(fs.statSync(f).size)); fs.unlinkSync(f); } catch {}
}
function purgeLegacyCache() {
  shredFileCache(path.join(app.getPath('userData'), 'cloud_config.json.enc'));
  shredFileCache(path.join(app.getPath('userData'), 'cloud_config.json'));
  shredFileCache(path.join(app.getPath('userData'), '.cloud-cache.tmp'));
}
// 云配置不落盘：仅 OSS 多地址并行竞速（第一个拉取且解密成功的生效），失败降级内置默认配置
async function loadCloudConfig(signal) {
  try {
    const win = await Promise.any(OSS_CONFIG_URLS.map(async u => {
      const c = normalizeConfig(decryptConfig(await httpGetText(u, 10000, signal)));
      return { u, c };
    }));
    check(signal);
    cloudCfg = win.c;
    cloudFromOss = true;
    console.log('[云配置] OSS 竞速胜出:', new URL(win.u).host, '｜API×' + cloudCfg.RemoteHosts.length + '，内建代理×' + cloudCfg.BuiltInProxy.length + '，NoDirect=' + cloudCfg.NoDirect);
  } catch (e) {
    check(signal);
    // 成功配置只驻留内存；刷新失败不得抹掉仍可用的节点。
    console.warn('[云配置] OSS 暂不可用，保留已有内存配置');
  }
  apiBase = cloudCfg.RemoteHosts[0];
  return cloudCfg;
}

// ─── 内建代理专用内核实例（独立工作目录/端口，不影响用户订阅内核）───
// 配置零落盘：yaml 在内存拼装，经命名管道（-f \\.\pipe\名）供内核读取；
// 内核启动期会打开配置路径 3 次（2 次 stat 探测即连即断 + 1 次真读），
// Node net.Server 管道对每次连接自动开新实例，逐连接写完整配置即可（探测连接的 EPIPE 忽略）
function buildBuiltinYaml(proxies, endpoint) {
  // JSON flow values are YAML 1.2: preserve nested transport options without a
  // new runtime dependency (package.json has no YAML library).
  const nodes = proxies.map((p, i) => ({ ...p, name: 'NODE-' + i }));
  return JSON.stringify({ 'mixed-port': endpoint.port, 'allow-lan': false,
    'bind-address': '127.0.0.1', mode: 'rule', 'log-level': 'silent', ipv6: false,
    authentication: [endpoint.auth], 'skip-auth-prefixes': [],
    'external-controller': '127.0.0.1:' + endpoint.control, secret: endpoint.secret,
    proxies: nodes, 'proxy-groups': [{ name: 'BUILTIN', type: 'select', proxies: nodes.map(p => p.name) }],
    rules: ['AND,((IP-CIDR,127.0.0.1/32),(DST-PORT,' + endpoint.probePort + ')),DIRECT', 'MATCH,BUILTIN'] });
}
// 覆写后删除：清掉旧版落盘的明文 config.yaml（一次性迁移）
function shredFile(f) {
  try { fs.writeFileSync(f, Buffer.alloc(fs.statSync(f).size)); fs.unlinkSync(f); } catch {}
}
let pipeSeq = 0;
// ─── 内核配置投喂通道（跨平台）───
// Windows：命名管道，mihomo `-f \\.\pipe\...` 即连即读，配置零落盘（既有已验证行为，逐字保留）。
// macOS/Linux：无命名管道语义 → 退化为内核工作目录下的 0600 临时文件，内核冷启动读完即由
//   onReady()/close() 覆写删除（shred）。凭据落盘窗口 = 一次内核读取，仍然满足
//   "BuiltInProxy / DiagNode 的 password、uuid 永不长期落盘、不进日志"红线。
// 返回 { target, open(), onReady(), close() }：target 直接作 mihomo 的 -f 参数。
function makeConfigFeed(dir, tag, yaml, id) {
  const uid = id || String(++pipeSeq);
  if (IS_WIN) {
    const target = '\\\\.\\pipe\\sdkdns-' + tag + '-' + process.pid + '-' + uid;
    let server = null;
    return {
      target,
      open: () => new Promise((res, rej) => {
        server = net.createServer(c => {
          c.on('error', () => {}); // stat 探测即连即断，写入/关闭报 EPIPE 属正常
          c.end(yaml);
        });
        server.on('error', e => rej(e));
        server.listen(target, () => res());
      }),
      onReady: () => {}, // 管道监听保持到 stop（内核可能重连读取），与既有 Windows 行为一致
      close: () => { try { if (server) server.close(); } catch {} server = null; }
    };
  }
  const target = path.join(dir, 'config-' + tag + '-' + process.pid + '-' + uid + '.yaml');
  return {
    target,
    open: () => new Promise((res, rej) => fs.writeFile(target, yaml, { mode: 0o600 }, e => e ? rej(e) : res())),
    onReady: () => shredFile(target), // 内核已完成启动读取 → 立即覆写删除，不留整个会话
    close: () => shredFile(target)    // 幂等：stop/异常路径兜底再删一次
  };
}
function dispose(endpoint) {
  if (!endpoint || endpoint.dead) return;
  endpoint.dead = true;
  clearTimeout(endpoint.drainTimer);
  endpoints.delete(endpoint);
  for (const cancel of endpoint.leases || []) cancel();
  try { endpoint.proc?.kill(); } catch {}
  try { endpoint.feed?.close(); } catch {}
  if (active === endpoint) { active = null; builtinProc = null; builtinUp = false; BUILTIN_PORT = 0; }
}
function retire(endpoint) {
  if (!endpoint || endpoint.dead) return;
  endpoint.retired = true;
  if (!endpoint.leases?.size) return dispose(endpoint);
  endpoint.drainTimer = setTimeout(() => dispose(endpoint), ROUND_MS);
}
// Only local process/listener evidence permits global recovery; a target's TLS,
// HTTP or network failure says nothing about other destinations on this exit.
function exitFailed(endpoint, error) {
  return endpoint.dead || (error?.code === 'ECONNREFUSED' &&
    error.address === '127.0.0.1' && Number(error.port) === endpoint.port);
}
async function freePort(signal) {
  check(signal);
  const server = net.createServer();
  try {
    return await bounded(new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
    }), signal, () => { try { server.close(); } catch {} });
  } finally { try { server.close(); } catch {} }
}
async function mixedOwnership(endpoint, signal) {
  // Positive and negative authentication challenges use the SAME loopback target.
  // The exact temporary destination is routed DIRECT; no public/credential traffic.
  const sink = net.createServer(c => { c.on('error', () => {}); c.end(); });
  try {
    await bounded(new Promise((resolve, reject) => {
      sink.once('error', reject); sink.listen(endpoint.probePort, '127.0.0.1', resolve);
    }), signal, () => sink.close());
    const challenge = auth => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: endpoint.port, method: 'CONNECT',
        path: '127.0.0.1:' + endpoint.probePort, signal,
        headers: { 'Proxy-Authorization': 'Basic ' + Buffer.from(auth).toString('base64') } });
      req.once('connect', (r, sock) => { sock.destroy(); resolve(r.statusCode); });
      req.once('response', r => { r.resume(); resolve(r.statusCode); });
      req.once('error', reject); req.end();
    });
    if (await challenge(endpoint.auth) !== 200 || await challenge('invalid:' + crypto.randomBytes(24).toString('hex')) !== 403)
      throw new Error('代理归属验证失败');
  } finally { sink.close(); }
}
function controlReady(endpoint, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: endpoint.control, path: '/configs',
      headers: { Authorization: 'Bearer ' + endpoint.secret }, signal }, r => {
      collect(r).then(v => { try {
        const c = JSON.parse(v.body);
        if (v.status !== 200 || c['mixed-port'] !== endpoint.port || c.mode !== 'rule' ||
            !Array.isArray(c.authentication) || c.authentication.length !== 1 || c.authentication[0] !== endpoint.auth.split(':')[0]) throw Error();
        resolve();
      } catch { reject(new Error('内核未就绪')); } }, reject);
    });
    req.on('error', reject);
  });
}
function guestValid(r) {
  try {
    const j = JSON.parse(r.body), d = j && j.data;
    if (r.status !== 200 || !d || typeof d !== 'object' || Array.isArray(d) ||
        (j.status != null && j.status !== 'success')) return false;
    // V1/Guest/CommController returns these flags, not app_name. Accept legacy names too.
    return ['is_email_verify', 'is_invite_force', 'is_recaptcha', 'is_captcha'].some(k =>
      Object.prototype.hasOwnProperty.call(d, k) && [0, 1, false, true, '0', '1'].includes(d[k]));
  } catch { return false; }
}
async function bootCandidate(node, signal, dir = BUILTIN_DIR, tag = 'builtin') {
  const endpoint = { port: await freePort(signal), control: await freePort(signal),
    probePort: await freePort(signal),
    auth: 'sdk:' + crypto.randomBytes(24).toString('hex'), secret: crypto.randomBytes(24).toString('hex') };
  while (endpoint.control === endpoint.port) endpoint.control = await freePort(signal);
  while ([endpoint.port, endpoint.control].includes(endpoint.probePort)) endpoint.probePort = await freePort(signal);
  check(signal);
  endpoint.feed = makeConfigFeed(dir, tag, buildBuiltinYaml([node], endpoint));
  try {
    await bounded(endpoint.feed.open(), signal, () => endpoint.feed.close());
    check(signal);
    endpoint.proc = spawn(coreExe, ['-d', dir, '-f', endpoint.feed.target], { windowsHide: true, stdio: 'ignore' });
    const gone = () => dispose(endpoint);
    endpoint.proc.once('error', gone); endpoint.proc.once('exit', gone);
    const until = Date.now() + 3000;
    while (!endpoint.dead) {
      check(signal);
      try { await bounded(controlReady(endpoint, signal), signal); break; } catch {
        check(signal); if (Date.now() >= until) throw new Error('内核未就绪');
        await bounded(new Promise(r => setTimeout(r, 100)), signal);
      }
    }
    if (endpoint.dead) throw new Error('内核已退出');
    await bounded(mixedOwnership(endpoint, signal), signal);
    endpoint.feed.onReady();
    return endpoint;
  } catch (e) { dispose(endpoint); throw e; }
}
// One immutable single-node process per candidate: no global selector mutation
// while business requests are in flight. A new pair is published only after HTTPS.
function ensureBuiltin(failedEndpoint) {
  if (quitting) return Promise.reject(new Error('客户端正在退出'));
  if (ensureFlight) return ensureFlight;
  if (builtinUp && active && !active.invalid && active !== failedEndpoint) return Promise.resolve(active);
  failedEndpoint = failedEndpoint || (active?.invalid ? active : null);
  const now = Date.now();
  recoveries = recoveries.filter(t => now - t < 300000);
  if (now < failedUntil || (initialized && recoveries.length >= 3)) return Promise.reject(new Error('连接恢复暂缓，请稍后重试'));
  if (initialized) recoveries.push(now);
  initialized = true;
  const round = scope(ROUND_MS);
  ensureFlight = (async () => {
    const previous = active;
    if (previous) {
      active = null; builtinProc = null; builtinUp = false; BUILTIN_PORT = 0;
      retire(previous);
    }
    try {
      if (!cloudFromOss) {
        try { await bounded(configReady(), round.signal); }
        catch { check(round.signal); }
      }
      check(round.signal);
      if (!fs.existsSync(coreExe)) throw new Error('内核文件缺失');
      if (!fs.existsSync(BUILTIN_DIR)) fs.mkdirSync(BUILTIN_DIR, { recursive: true });
      shredFile(path.join(BUILTIN_DIR, 'config.yaml'));
      const nodes = cloudCfg.BuiltInProxy;
      // Rotate away from a failed pair first; an independent backup gets priority.
      const ordered = failedEndpoint ? nodes.filter(n => n !== failedEndpoint.node).concat(nodes.filter(n => n === failedEndpoint.node)) : nodes;
      for (const node of ordered) {
        check(round.signal);
        let endpoint;
        try {
          const boot = scope(4000);
          const cancelBoot = () => boot.cancel();
          round.signal.addEventListener('abort', cancelBoot, { once: true });
          try { endpoint = await bootCandidate(node, boot.signal); }
          finally { boot.cancel(); boot.close(); round.signal.removeEventListener('abort', cancelBoot); }
          endpoint.node = node;
          for (const host of cloudCfg.RemoteHosts) {
            check(round.signal);
            const u = new URL('/api/v1/guest/comm/config', host);
            if (u.protocol !== 'https:') continue;
            try {
              const r = await requestViaBuiltin(u, { timeout: 4000, signal: round.signal }, endpoint);
              if (!guestValid(r)) continue;
              check(round.signal); if (endpoint.dead) break;
              endpoint.host = host; active = endpoint; builtinProc = endpoint.proc;
              endpoints.add(endpoint);
              BUILTIN_PORT = endpoint.port; builtinUp = true; apiBase = host; failedUntil = 0;
              return endpoint;
            } catch { check(round.signal); }
          }
        } catch { check(round.signal); }
        finally { if (endpoint !== active) dispose(endpoint); }
      }
      throw new Error('内建代理没有可用连接路径');
    } catch (e) { failedUntil = Date.now() + 15000; throw e; }
    finally { round.cancel(); round.close(); }
  })().finally(() => { ensureFlight = null; });
  return ensureFlight;
}
function stopBuiltinProxy() {
  quitting = true;
  for (const op of operations) op.abort();
  for (const endpoint of endpoints) dispose(endpoint);
  dispose(active);
}

// ─── HTTP(S) 请求原语 ───
// 面板 CDN 防火墙拦截空 UA（403），补默认 UA；调用方自带 UA（如订阅 clash.meta）时不覆盖
const DEF_UA = { 'User-Agent': '(https://sdkdns.com)' };
function withUA(headers) { return { ...DEF_UA, ...(headers || {}) }; }
function collect(r) {
  return new Promise((res, rej) => {
    let d = '';
    r.on('error', rej);
    r.on('aborted', () => rej(new Error('响应中断')));
    r.on('data', c => { d += c; if (d.length > 16 * 1024 * 1024) r.destroy(new Error('响应过大')); });
    r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: d }));
  });
}
// 直连
function requestDirect(u, opts) { return sendHttps(u, opts); }
async function sendHttps(u, opts, endpoint) {
  check(opts.signal);
  if (u.protocol !== 'https:') throw new Error('仅支持 HTTPS');
  const task = scope(opts.timeout || 15000);
  const abort = () => task.cancel();
  opts.signal?.addEventListener('abort', abort, { once: true });
  let socket;
  const agent = new https.Agent({ keepAlive: false });
  if (endpoint) agent.createConnection = (_o, cb) => {
          authenticatedTunnel(endpoint, u.hostname, u.port || 443, task.signal).then(sock => {
            socket = tls.connect({ socket: sock, servername: u.hostname });
            let called = false;
            const done = (err) => { if (!called) { called = true; cb(err, err ? undefined : socket); } };
            socket.once('secureConnect', () => done(null)); socket.once('error', done);
            if (task.signal.aborted) socket.destroy();
          }, cb);
  };
  try {
    return await bounded(new Promise((resolve, reject) => {
      const req = https.request({ hostname: u.hostname, port: u.port || 443,
        path: u.pathname + u.search, method: opts.method || 'GET', headers: withUA(opts.headers),
        agent, signal: task.signal
      }, r => collect(r).then(resolve, reject));
      req.once('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    }), task.signal, () => socket?.destroy());
  } finally {
    socket?.destroy(); agent.destroy(); task.cancel(); task.close(); opts.signal?.removeEventListener('abort', abort);
  }
}
function authenticatedTunnel(endpoint, host, port, signal) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(endpoint.port, '127.0.0.1');
    let buf = '', done = false;
    const abort = () => { sock.destroy(); finish(new Error('隧道超时')); };
    const finish = (err) => {
      if (done) return; done = true;
      sock.removeListener('data', data);
      if (err) { signal.removeEventListener('abort', abort); sock.destroy(); reject(err); }
      else { sock.once('close', () => signal.removeEventListener('abort', abort)); resolve(sock); }
    };
    const data = d => {
      buf += d.toString('latin1');
      if (buf.length > 8192) return finish(new Error('隧道响应无效'));
      if (!buf.includes('\r\n\r\n')) return;
      finish(/^HTTP\/1\.[01] 200\b/.test(buf) ? null : new Error('隧道被拒绝'));
    };
    sock.on('data', data); sock.once('error', finish);
    sock.once('close', () => { if (!done) finish(new Error('隧道关闭')); });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) return abort();
    sock.once('connect', () => sock.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\nProxy-Authorization: Basic ' + Buffer.from(endpoint.auth).toString('base64') + '\r\n\r\n'));
  });
}
async function requestViaBuiltin(u, opts, endpoint = active) {
  check(opts.signal);
  if (!endpoint || endpoint.dead || endpoint.retired) throw new Error('内建代理未就绪');
  const task = scope(opts.timeout || 15000), cancel = () => task.cancel();
  opts.signal?.addEventListener('abort', cancel, { once: true });
  if (!endpoint.leases) endpoint.leases = new Set();
  endpoint.leases.add(cancel);
  endpoints.add(endpoint);
  try { return await sendHttps(u, { ...opts, signal: task.signal }, endpoint); }
  finally {
    endpoint.leases.delete(cancel);
    task.cancel(); task.close(); opts.signal?.removeEventListener('abort', cancel);
    if (endpoint.retired && !endpoint.leases.size) dispose(endpoint);
  }
}

// ─── API 路由：面板地址轮换 × 直连/代理故障转移 ───
function isPanelHost(host) {
  try {
    if (new URL(APP_CONFIG.API_URL).hostname === host) return true;
  } catch {}
  return cloudCfg.RemoteHosts.some(h => { try { return new URL(h).hostname === host; } catch { return false; } });
}
function rewriteHost(url, base) {
  try { const u = new URL(url), b = new URL(base); u.protocol = b.protocol; u.host = b.host; return u.toString(); } catch { return url; }
}
// auto 在 apiRequest 单独处理：无凭据双路探测，忽略 NoDirect。
// 以下为旧策略兼容（opts.route）：
//   'proxy'        强制只走内建代理 —— 登录 / 注册 / 拉订阅：请求体带账号凭据、响应带节点凭据，
//                  必须隐藏真实出口 IP 与 SNI，不给直连留缝（即使云配置 NoDirect=false）
//   'direct-first' 直连优先、失败回落内建代理 —— 订单 / 公告 / 流量轮询：低敏且量大，
//                  直连可省下内建代理（vtx 单账号）的带宽与并发，且被墙时仍有代理兜底；
//                  无视 NoDirect，因为 NoDirect 的语义是"敏感请求不许直连"，这类请求不属于敏感面
//   缺省           按云配置 NoDirect 决定（保持旧行为，未标注的调用点一律不受影响）
function routeModes(route) {
  const broken = Date.now() < directBrokenUntil;
  if (route === 'proxy') return ['proxy'];
  if (route === 'direct-first') return broken ? ['proxy', 'direct'] : ['direct', 'proxy'];
  return cloudCfg.NoDirect ? ['proxy'] : (broken ? ['proxy', 'direct'] : ['direct', 'proxy']);
}
// auto 只竞速无凭据探测，不竞速业务。缓存键为精确 origin + 出口，绝不存 URL/token。
const AUTO_TTL = 30000, AUTO_COOLDOWN = 15000;
const autoCache = new Map();
function autoEntry(origin, mode) {
  const key = mode + ':' + origin;
  if (!autoCache.has(key)) autoCache.set(key, { until: 0, failed: 0, flight: null });
  return autoCache.get(key);
}
function autoGood(entry) {
  return entry.until > Date.now() && (!entry.choice.endpoint || (!entry.choice.endpoint.dead && !entry.choice.endpoint.invalid && !entry.choice.endpoint.retired));
}
function autoFail(choice) {
  const entry = autoEntry(choice.origin, choice.mode);
  entry.until = 0; entry.failed = Date.now() + AUTO_COOLDOWN;
}
// 外部目标没有 guest 契约：只做目标 TLS 握手，保持证书验证，不发送 HTTP/path/query/header。
async function probeTLS(origin, endpoint, signal) {
  const u = new URL(origin);
  let socket, tunnel;
  try {
    tunnel = endpoint ? await authenticatedTunnel(endpoint, u.hostname, u.port || 443, signal) : null;
    check(signal);
    await bounded(new Promise((resolve, reject) => {
      socket = tls.connect({ ...(tunnel ? { socket: tunnel } : { host: u.hostname, port: u.port || 443 }), servername: u.hostname });
      socket.once('secureConnect', resolve); socket.once('error', reject);
    }), signal, () => socket?.destroy());
  } finally { socket?.destroy(); tunnel?.destroy(); }
}
function autoProbe(origin, mode, panel, fresh = false) {
  check();
  const entry = autoEntry(origin, mode);
  if (!fresh && autoGood(entry)) return Promise.resolve(entry.choice);
  if (entry.flight) return entry.flight;
  if (!fresh && entry.failed > Date.now()) return Promise.reject(new Error('连接探测冷却中'));
  const task = scope(ROUND_MS + DIRECT_TIMEOUT_CAP);
  entry.flight = (async () => {
    let endpoint;
    try {
      if (mode === 'proxy') endpoint = await bounded(ensureBuiltin(), task.signal);
      check(task.signal);
      const probe = scope(DIRECT_TIMEOUT_CAP), cancel = () => probe.cancel();
      task.signal.addEventListener('abort', cancel, { once: true });
      try {
        if (panel) {
          const u = new URL('/api/v1/guest/comm/config', origin);
          const opts = { timeout: DIRECT_TIMEOUT_CAP, signal: probe.signal };
          const r = await bounded(mode === 'direct' ? requestDirect(u, opts) : requestViaBuiltin(u, opts, endpoint), probe.signal);
          if (!guestValid(r)) throw new Error('公开接口验证失败');
        } else await probeTLS(origin, endpoint, probe.signal);
        check(probe.signal);
      } finally { probe.cancel(); probe.close(); task.signal.removeEventListener('abort', cancel); }
      entry.choice = Object.freeze({ mode, origin, endpoint });
      entry.until = Date.now() + AUTO_TTL; entry.failed = 0;
      return entry.choice;
    } catch (e) {
      if (!quitting) { entry.until = 0; entry.failed = Date.now() + AUTO_COOLDOWN; }
      throw e;
    } finally { task.cancel(); task.close(); }
  })().finally(() => { entry.flight = null; });
  return entry.flight;
}
function autoOrigins(u) {
  const known = [APP_CONFIG.API_URL, ...cloudCfg.RemoteHosts].map(h => new URL(h).origin);
  const panel = known.includes(u.origin);
  return { panel, origins: panel ? [...new Set([u.origin, ...known])].slice(0, 6) : [u.origin] };
}
// 每条路最多两个 host 并发；记录真正通过验证的 origin，不受 apiBase 后续改写影响。
async function autoLane(origins, mode, panel, signal, fresh = false) {
  check(signal);
  const task = scope(ROUND_MS + DIRECT_TIMEOUT_CAP), cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  origins = [...origins];
  let next = 0, refreshed = false;
  // Config completion is independent of proxy readiness. Start old hosts now;
  // once exhausted, append at most six fresh hosts exactly once, even if all
  // proxy candidates fail. A successful direct probe never waits for OSS.
  const refresh = panel ? configReady().catch(() => {}) : Promise.resolve();
  const append = async () => {
    await bounded(refresh, task.signal);
    check(task.signal);
    if (refreshed) return;
    refreshed = true;
    if (panel) origins.push(...[...new Set(cloudCfg.RemoteHosts.map(h => new URL(h).origin))]
      .filter(h => !origins.includes(h)).slice(0, 6));
  };
  const worker = async () => {
    while (true) {
      check(task.signal);
      if (next >= origins.length) {
        await append();
        if (next >= origins.length) throw new Error('暂无可用连接');
      }
      try { return await bounded(autoProbe(origins[next++], mode, panel, fresh), task.signal); }
      catch { check(task.signal); }
    }
  };
  try { return await Promise.any(Array.from({ length: Math.min(2, origins.length) }, worker)); }
  finally { task.cancel(); task.close(); signal?.removeEventListener('abort', cancel); }
}
async function autoSelect(u, signal, excluded) {
  const { panel, origins } = autoOrigins(u);
  // 已证直连优先；无直连缓存时并发启动探测，代理先通就立即返回。
  for (const mode of ['direct', 'proxy']) {
    if (mode === excluded) continue;
    for (const origin of origins) {
      const entry = autoEntry(origin, mode);
      if (autoGood(entry)) {
        if (mode === 'proxy' && excluded !== 'direct') autoLane(origins, 'direct', panel).catch(() => {});
        return entry.choice;
      }
    }
  }
  return bounded(Promise.any(['direct', 'proxy'].filter(m => m !== excluded).map(m => autoLane(origins, m, panel))), signal);
}
async function autoRequest(url, opts) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('仅支持无用户信息的 HTTPS 地址');
  const task = scope(ROUND_MS + (opts.timeout || 15000) * 2), cancel = () => task.cancel();
  opts.signal?.addEventListener('abort', cancel, { once: true });
  const safe = ['GET', 'HEAD'].includes((opts.method || 'GET').toUpperCase());
  let excluded;
  try {
    check(opts.signal);
    for (let attempt = 0; attempt < (safe ? 2 : 1); attempt++) {
      const choice = await autoSelect(u, task.signal, excluded);
      check(task.signal);
      const target = new URL(rewriteHost(url, choice.origin));
      try {
        const args = { ...opts, signal: task.signal }; // 3s 仅探测；业务保持调用方响应限时。
        const r = await bounded(choice.mode === 'direct' ? requestDirect(target, args) : requestViaBuiltin(target, args, choice.endpoint), task.signal);
        // HTTP 401/403/WAF/5xx 原样交业务处理；不切线路、不重放 POST。
        if (r.status >= 500) autoFail(choice);
        return r;
      } catch (e) {
        check(task.signal); autoFail(choice);
        if (choice.endpoint && exitFailed(choice.endpoint, e)) choice.endpoint.invalid = true;
        if (!safe || attempt === 1) throw e;
        excluded = choice.mode;
      }
    }
  } finally { task.cancel(); task.close(); opts.signal?.removeEventListener('abort', cancel); }
}
async function apiRequest(url, opts = {}) {
  check(opts.signal);
  if (opts.route === 'auto') return autoRequest(url, opts);
  const safe = ['GET', 'HEAD'].includes((opts.method || 'GET').toUpperCase());
  const panel = isPanelHost(new URL(url).hostname);
  const target = () => new URL(panel ? rewriteHost(url, apiBase) : url);
  // Snapshot policy: each legal route is tried at most once (proxy has one safe recovery).
  const modes = routeModes(opts.route);
  let lastErr;
  for (const mode of modes) {
    let sent = false;
    try {
      if (mode === 'direct') {
        sent = true;
        const r = await requestDirect(target(), { ...opts, timeout: Math.min(opts.timeout || 15000, DIRECT_TIMEOUT_CAP) });
        check(opts.signal); directBrokenUntil = 0; return r;
      }
      // Only the waiter is cancellable: never abort another caller's shared ensure.
      check(opts.signal);
      let endpoint = await bounded(ensureBuiltin(), opts.signal);
      for (let attempt = 0; attempt < 2; attempt++) {
        check(opts.signal);
        try {
          sent = true; // Conservatively treat any transport failure as possibly sent.
          return await requestViaBuiltin(target(), opts, endpoint);
        } catch (e) {
          check(opts.signal); // cancellation is NOT evidence that the endpoint failed
          const failed = exitFailed(endpoint, e);
          if (failed) endpoint.invalid = true;
          if (!safe || attempt === 1) throw e;
          if (failed) endpoint = await bounded(ensureBuiltin(endpoint), opts.signal);
        }
      }
    } catch (e) {
      check(opts.signal);
      if (mode === 'direct') directBrokenUntil = Date.now() + 600000;
      if (sent && !safe) throw e; // Never replay a mutation, even across routes.
      lastErr = e; // An ensure failure sent nothing; only an explicitly legal next route may run.
    }
  }
  throw lastErr;
}

// 启动直连探针：直连被黑洞的网络上，第一个 direct-first 请求否则要按候选域名逐个撞满直连超时
// （4 个地址 ≈ 20s 转圈）才回落代理。启动时探一次（限帽内），失败就把"优先走代理"窗口直接置好，
// 让用户第一次点购物车/订单就走代理；成功则清掉残留窗口（直连恢复了就该省代理带宽）。
// 只影响出口偏好：guest 公开端点、不带任何凭据、不落盘、不额外轮询
function probeDirectOnce() {
  const { origins } = autoOrigins(new URL(APP_CONFIG.API_URL));
  return autoLane(origins, 'direct', true).then(() => { directBrokenUntil = 0; }, () => {
    if (!quitting) directBrokenUntil = Date.now() + 600000; // 仅供旧 direct-first 策略
  });
}

// ─── 启动入口（app ready 后调用，不阻塞窗口）───
// routesReady：首次连接轮结束信号（包括失败）；业务请求仍须 ensure 验证可用出口。
let routesResolve = null;
const routesReady = new Promise(r => { routesResolve = r; });
let initDone = null;
async function initCloud() {
  if (!initDone) {
    initDone = (async () => {
      purgeLegacyCache(); // 一次性清掉旧版落盘的云配置缓存（加密/明文），本地从此零记录
      probeDirectOnce(); // 与 OSS/代理准备并发，直连可先服务业务
      try {
        try { await ensureBuiltin(); } catch { console.warn('[内建代理] 暂无可用连接，后续按需恢复'); }
      } finally { routesResolve(); } // 无论成败都放行等待方，由请求层自行容错重试
      // 探测仅启动/请求时触发，没有后台无限轮询。
    })();
    initDone.catch(() => {}); // 避免未捕获 rejection；失败由后续请求容错
  }
  return initDone;
}

// ─── 登录前网络检测（L0-L4，零用户凭据输入）───
// 目标：用户未登录即可判断"能否正常使用客户端"。全程不接收任何用户输入的 token/uuid/密码；
// L4 专用测试节点 DiagNode 由运营方经 OSS 密文下发（与 BuiltInProxy 同通道、可服务端轮换）。
// 安全红线：DiagNode 的 password/uuid 只进 throwaway 内核的配置投喂通道（Windows 命名管道零落盘；
// mac/Linux 为 0600 临时文件且内核读完即 shred），永不长期写盘、不进日志/诊断/复制文本。
const DIAG_DIR = path.join(app.getPath('userData'), 'diag-proxy');
const DIAG_CANARY = 'https://cp.cloudflare.com/generate_204';
// 注意：canary 与测速/健康检查 URL（2026-10-31 用户指定 https://www.gstatic.com/generate_204）**有意不同口径** ——
// canary 的直连档由本机解析，系统 DNS 实测把 www.gstatic.com 解析到劫持 IP（58.63.233.34），https 证书/SNI
// 对不上会把「DNS 被污染」误报成「网络不通」；测速 URL 由内核解析（自有 DNS/fake-ip 或经节点出口）无此隐患。别混改
// 网络错误 → 固定短标签：诊断 detail 只允许出现白名单文案，
// 避免把底层报错里可能夹带的主机/节点/凭据片段透到 UI 与复制文本
function netErrLabel(e) {
  const m = String((e && e.message) || e || '');
  const code = String((e && e.code) || '');
  if (/超时|timeout/i.test(m) || code === 'ETIMEDOUT') return '超时';
  if (/隧道被拒绝/.test(m)) return '代理拒绝隧道';
  if (/隧道/.test(m)) return '代理隧道失败';
  if (/TLS|secure|certificate|SSL/i.test(m)) return 'TLS 失败';
  if (/ECONNRESET|hang up|other side closed|terminated|EPIPE/i.test(m + code)) return '连接被重置';
  if (/ECONNREFUSED/.test(code)) return '连接被拒绝';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|DNS/i.test(m + code)) return 'DNS 解析失败';
  if (/^HTTP \d{3}$/.test(m)) return m;
  return '请求失败';
}
// L4：用 OSS 下发的 DiagNode 起 throwaway 内核（Windows 走命名管道零落盘；mac/Linux 走 0600 临时文件、读完即 shred）测真实连通，测完即杀
async function diagNodeTest(signal) {
  check(signal);
  const node = cloudCfg.DiagNode;
  if (!node || !node.server || !node.port || !node.type) return { skipped: true, code: 'diag_node_absent' };
  if (!fs.existsSync(coreExe)) return { skipped: true, code: 'diag_node_core_missing' };
  const task = scope(20000), cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let endpoint;
  const t0 = Date.now();
  try {
    if (!fs.existsSync(DIAG_DIR)) fs.mkdirSync(DIAG_DIR, { recursive: true });
    endpoint = await bootCandidate(node, task.signal, DIAG_DIR, 'diag');
    check(task.signal);
    const bootMs = Date.now() - t0, t1 = Date.now();
    const r = await requestViaBuiltin(new URL(DIAG_CANARY), { timeout: 15000, signal: task.signal }, endpoint);
    const reqMs = Date.now() - t1, ok = r.status === 204 || r.status === 200;
    return { ok, ms: Date.now() - t0, bootMs, reqMs, code: ok ? 'ok' : 'diag_node_unreachable', status: r.status };
  } catch (e) {
    check(signal);
    return { ok: false, ms: Date.now() - t0, code: 'diag_node_unreachable', err: netErrLabel(e) };
  } finally {
    dispose(endpoint); task.cancel(); task.close(); signal?.removeEventListener('abort', cancel);
  }
}
// 组装 L0-L4 分层结果：[{layer,name,ok,ms,code,detail}]；detail 只含 host/port/status/ms，绝不含凭据
// 成功仍返回 rows；调用方取消 / 全轮 60s 到期分别抛 DIAG_CANCELLED / DIAG_TIMEOUT。
// 共享 init/ensure/autoProbe 只取消等待，原 flight 仍受各自 30s/33s 等限时约束；
// 本轮 lane 停止调度，L3 请求与 L4 临时内核通过 signal 真正取消并走原有 finally 清理。
async function runPreloginDiagnose(signal) {
  const controller = new AbortController();
  let stopError;
  const stop = code => {
    if (stopError) return;
    stopError = Object.assign(new Error(code === 'DIAG_TIMEOUT' ? '检测总时长超时' : '检测已取消'), { code });
    controller.abort();
  };
  const cancel = () => stop('DIAG_CANCELLED');
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => stop('DIAG_TIMEOUT'), 60000);
  const guard = () => {
    if (quitting) cancel();
    if (stopError) throw stopError;
  };
  // factory 防止预取消仍启动工作；每次结束即卸载监听/计时器，包括共享任务尚未结束时。
  const wait = (start, maxMs) => {
    guard();
    return new Promise((resolve, reject) => {
      let done = false, waitTimer;
      const finish = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(waitTimer);
        controller.signal.removeEventListener('abort', aborted);
        err ? reject(err) : resolve(value);
      };
      const aborted = () => finish(stopError);
      controller.signal.addEventListener('abort', aborted, { once: true });
      if (maxMs) waitTimer = setTimeout(() => finish(), maxMs);
      try { Promise.resolve(start()).then(v => finish(null, v), e => finish(e)); }
      catch (e) { finish(e); }
    });
  };
  try {
  guard();
  const out = [];
  // hidden=true 的行只进"Shift 详细版复制文本/本地日志"，渲染层不展示（L4 交叉对照行专用）
  const push = (layer, name, ok, ms, code, detail, hidden) => out.push({ layer, name, ok, ms: ms == null ? null : ms, code, detail: detail || '', hidden: !!hidden });
  // 云配置初始化不阻塞窗口（OSS 竞速 + 内建代理启动可能仍在进行）：最多等 12s，
  // 否则用户刚进登录页就点检测，会把"尚未就绪"误报成 L0 云配置失败 / L1 内核未运行
  try { await wait(() => initCloud(), 12000); } catch { guard(); }
  guard();
  // L0 云配置
  push('L0', '云配置(OSS)', cloudFromOss, null, cloudFromOss ? 'ok' : 'cloud_config_failed',
    'API×' + cloudCfg.RemoteHosts.length + ' 内建×' + cloudCfg.BuiltInProxy.length + (cloudCfg.DiagNode ? ' 检测节点×1' : ' 检测节点×0'));
  // L1 内建内核
  // 内核二进制缺失（mac 未完成移植说明阶段 1 / Windows 被安全软件隔离删除）单独出码：
  // 这种状态重试多少次都起不来，报 builtin_core_down 只会让用户白重启客户端
  const coreMissing = !fs.existsSync(coreExe);
  let up = false;
  try { await wait(() => ensureBuiltin()); guard(); up = builtinUp; } catch { guard(); }
  if (!cloudCfg.BuiltInProxy.length) push('L1', '内建代理内核', false, null, 'builtin_no_nodes', '云配置无内建节点');
  else if (coreMissing) push('L1', '内建代理内核', false, null, 'builtin_core_missing', '内核文件缺失(' + (IS_WIN ? 'bin/core.exe' : 'bin/core') + ')');
  else push('L1', '内建代理内核', up, null, up ? 'ok' : 'builtin_core_down', '127.0.0.1:' + BUILTIN_PORT);
  // L2 API 入口（代理/直连双路）
  // Same candidates, guest contract, TTL and 3s probe cap as actual auto.
  // No business URL, token, headers or body enter these public probes.
  const { origins } = autoOrigins(new URL(APP_CONFIG.API_URL));
  const lane = async mode => {
    const t = Date.now();
    try {
      const choice = await autoLane(origins, mode, true, controller.signal, true);
      guard();
      return { ok: true, ms: Date.now() - t, host: new URL(choice.origin).host };
    } catch (e) { guard(); return { ok: false, ms: Date.now() - t, err: netErrLabel(e) }; }
  };
  guard();
  const [p, d] = await Promise.all([up ? lane('proxy') : Promise.resolve(null), lane('direct')]);
  guard();
  const pOk = p?.ok ?? null, pMs = p?.ms, pErr = p?.err;
  const dOk = d.ok, dMs = d.ms, dErr = d.err;
  let l2code = 'ok';
  // pOk === null 必须先判：内建内核不可用时代理路整条跳过（不是"代理坏"），
  // 否则 !pOk 会把 null 当成失败，报成 api_ok_proxy_broken 误导排障（mac 未完成阶段 1 时必然踩到）
  if (pOk === null) l2code = dOk ? 'ok_direct_only' : 'api_entry_unreachable';
  else if (pOk && !dOk) l2code = 'proxy_ok_direct_blocked';
  else if (!pOk && dOk) l2code = 'api_ok_proxy_broken';
  else if (!pOk && !dOk) l2code = 'api_entry_unreachable';
  push('L2', 'API 入口', (pOk === true || dOk === true), null, l2code,
    '代理=' + (pOk === null ? '跳过' : (pOk ? '通' + pMs + 'ms ' + p.host : '败(' + pErr + ')'))
    + ' 直连=' + (dOk ? '通' + dMs + 'ms ' + d.host : '败(' + dErr + ')'));
  // L3 入口→落地（经内建组真实请求 canary）；15s：canary 本身极小，耗时几乎全在代理节点握手
  let l3ok = false;
  if (up) {
    let t = Date.now(), ok = false, ms = 0, err = '';
    try {
      guard();
      const r = await requestViaBuiltin(new URL(DIAG_CANARY), { timeout: 15000, signal: controller.signal });
      guard();
      ok = r.status === 204 || r.status === 200; ms = Date.now() - t;
      if (!ok) err = 'HTTP ' + r.status;
    } catch (e) { guard(); ok = false; ms = Date.now() - t; err = netErrLabel(e); }
    l3ok = ok;
    push('L3', '入口→落地', ok, ms, ok ? 'ok' : 'entry_landing_broken', 'canary ' + (ok ? ms + 'ms' : '败(' + err + ')'));
  } else push('L3', '入口→落地', false, null, 'entry_landing_broken', '内建内核不可用');
  // L4 专用检测节点：只在 L3 失败时作交叉对照执行，且永远是 hidden 行（不进用户界面）
  // L3 检测当前业务出口，L4 是独立单节点对照。单次失败不证明整条链路损坏，
  // 因此结果仅供隐藏诊断，不把对照节点的抖动显示成用户故障。
  if (l3ok) {
    push('L4', '专用检测节点', true, null, 'diag_node_skipped', 'L3 已通过，未执行', true);
  } else {
    guard();
    const l4 = await diagNodeTest(controller.signal);
    guard();
    if (l4.skipped) push('L4', '专用检测节点', false, null, l4.code || 'diag_node_absent',
      l4.code === 'diag_node_core_missing' ? '内核文件缺失(bin/core)' : '云配置未下发 DiagNode', true);
    else push('L4', '专用检测节点', !!l4.ok, l4.ms, l4.code,
      l4.ok ? ('内核 ' + (l4.bootMs == null ? '?' : l4.bootMs) + 'ms + 连通 ' + (l4.reqMs == null ? '?' : l4.reqMs) + 'ms')
        : (l4.err ? netErrLabel(new Error(l4.err)) : ('status=' + (l4.status || '?'))), true);
  }
  guard();
  return out;
  } catch (e) {
    guard();
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

module.exports = {
  initCloud, apiRequest, stopBuiltinProxy,
  whenReady: () => routesReady,
  getCloudLinks: () => ({ telegramGroup: cloudCfg.TelegramGroup, homePage: cloudCfg.HomePage, apiBase }),
  runPreloginDiagnose,
};
