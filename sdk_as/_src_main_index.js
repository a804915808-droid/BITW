// Electron 主进程 - 集成已验证的内核管理 + 订阅拉取 + API 客户端
const { app, BrowserWindow, clipboard, dialog, ipcMain, shell, Tray, Menu, powerMonitor, safeStorage } = require('electron');
const { exec, execFileSync, execSync } = require('child_process');
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto'); // 更新包 SHA-256 完整性校验
const { GeoSiteError, ensureGeoSite, installGeoSite } = require('./geosite-store');
const operationTrace = require('./operation-trace');
const { normalizeSubscription, parseSubscription, dumpSubscription } = require('./subscription-format');
const { prepareSubscriptionSections } = require('./subscription-sections');
const { createOrderLedgerStore } = require('./order-ledger-store');
const { createOrderWriteLedger } = require('./order-write-ledger');
const { createOrderRequestGuard } = require('./order-request-guard');
// Observation must never alter the connection/login outcome.
function observe(method, ...args) { try { return operationTrace[method](...args); } catch { return null; } }
function operationCategory(err, fallback = 'unknown') {
  const text = String(err && (err.code || err.name) || '') + ' ' + String(err && err.message || '');
  if (/cancel|abort|1223|取消/i.test(text)) return 'cancelled';
  if (/CERT|TLS|SSL|证书/i.test(text)) return 'tls';
  if (/timeout|timedout|超时/i.test(text)) return 'timeout';
  if (/EACCES|EPERM|denied|授权|权限/i.test(text)) return 'permission';
  if (/ECONN|ENOTFOUND|EAI_|network|fetch failed|网络/i.test(text)) return 'network';
  return fallback;
}
let pendingConnectTrace = null;
const geoFailure = e => ({ ok: false, code: e.code, error: e.message });
function ensureRuntimeGeoSite() { ensureGeoSite(path.join(RUNTIME, 'GeoSite.dat'), path.join(BIN, 'GeoSite.dat')); }

// 开发隔离：指定 SDKDNS_DEV_NAME 环境变量时改名实例（独立 userData + 单实例锁），便于与安装版并行冒烟测试
if (process.env.SDKDNS_DEV_NAME) app.setName(process.env.SDKDNS_DEV_NAME);

// 用户数据目录固定为 %AppData%\SDKDNS（与产品名一致、便于用户定位）；自动迁移历史包名遗留的旧目录
// 迁移整体 rename（含 runtime/服务 wrapper/Local Storage），失败（旧目录被运行实例占用）时回退旧目录保证数据不丢
if (!process.env.SDKDNS_DEV_NAME) {
  const udNew = path.join(app.getPath('appData'), 'SDKDNS');
  const udOld = path.join(app.getPath('appData'), 'sdkdns-selfbuilt-client');
  try {
    if (!fs.existsSync(udNew) && fs.existsSync(udOld)) fs.renameSync(udOld, udNew);
  } catch (e) { console.warn('[userData] 旧目录迁移失败，沿用旧目录:', e.message); }
  app.setPath('userData', fs.existsSync(udNew) ? udNew : udOld);
}

// 打包后源码在 app.asar 归档内：bin 已配 asarUnpack 解包到 app.asar.unpacked（core.exe 供 WinSW
// 服务直接执行、winsw.exe/geo 库被复制，都必须是磁盘真实文件），asar 路径无法被外部进程访问
const BIN = path.join(__dirname, '..', '..', 'bin').replace(path.sep + 'app.asar' + path.sep, path.sep + 'app.asar.unpacked' + path.sep);
// 平台分支单一定义点：Windows 走 WinSW 服务 + 注册表系统代理 + .ico 图标；
// macOS/Linux 目前只落地"与系统机制无关"的能力（云配置/内建代理内核/登录前检测/safeStorage 密钥），
// 内核托管、TUN、系统代理属 macOS移植说明.md 阶段 2，未实现处一律明确报错而不是崩进程
const IS_WIN = process.platform === 'win32';
const coreExe = path.join(BIN, IS_WIN ? 'core.exe' : 'core');
// 窗口/托盘图标：Windows 用 WIN.ico；其他平台 .ico 不被原生图像栈支持，改用同目录 logo.png
const APP_ICON = path.join(__dirname, '..', 'renderer', IS_WIN ? 'WIN.ico' : 'logo.png');
// 运行时可写文件（config.yaml/服务定义/日志）统一放用户数据目录：
// 安装目录可能在 Program Files 等受保护位置，普通权限不可写，写 config.yaml 失败会导致订阅“拉取失败”
const RUNTIME = path.join(app.getPath('userData'), 'runtime');
try { fs.mkdirSync(RUNTIME, { recursive: true }); } catch {}
// ── 主进程日志落盘：控制台输出同步写入滚动文件，用户报障时可直接取回 ──
// 脱敏规则：URL 只留域名（query 里的订阅 token 等全去）+ URL 末段凭据打码 + 长 token/哈希串打码；单行截断 500 字符
// 滚动策略：超 512KB 改存一份 client.old.log 后重开（磁盘占用上限约 1MB）
const LOG_DIR = path.join(app.getPath('userData'), 'log');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}
const CLIENT_LOG = path.join(LOG_DIR, 'client.log');
function logSanitize(s) {
  return String(s)
    // 订阅 token 在 URL【路径】末段（Xboard: /{subscribe_path}/{token}，token=md5 32 位十六进制），
    // 只靠下面那条 32 位长度规则是巧合而非设计——面板换 token 形态或签发短 token 就会静默失效。
    // 故对 URL 末段单独判定：长度 ≥16 且同时含字母和数字（hex/base64 特征）才打码，
    // 这样 getSubscribe / comm/config 这类纯字母的接口名保持可读，不影响排障。
    .replace(/(https?:\/\/[^\s'"?]+\/)([A-Za-z0-9_-]{16,})(?=[\s'"?]|$)/g,
      (m, pre, seg) => (/\d/.test(seg) && /[A-Za-z]/.test(seg) ? pre + '***' : m))
    .replace(/(https?:\/\/[^\s'"]+?)\?[^\s'"]*/g, '$1?***')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***')
    .slice(0, 500);
}
function logWrite(level, args) {
  try {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const text = args.map(a => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return a.stack || a.message;
      try { return JSON.stringify(a); } catch { return String(a); }
    }).map(logSanitize).join(' ');
    if (fs.existsSync(CLIENT_LOG) && fs.statSync(CLIENT_LOG).size > 512 * 1024) {
      try { fs.renameSync(CLIENT_LOG, path.join(LOG_DIR, 'client.old.log')); } catch {}
    }
    fs.appendFileSync(CLIENT_LOG, '[' + ts + '][' + level + '] ' + text + '\r\n');
  } catch {}
}
for (const lvl of ['log', 'warn', 'error']) {
  const orig = console[lvl];
  console[lvl] = (...args) => { logWrite(lvl, args); orig.apply(console, args); };
}
// ── 崩溃安全网（大厂基线）：主进程异常只落日志不裸死，避免用户看到白屏/静默退出无从排查 ──
process.on('uncaughtException', err => {
  console.error('[fatal] uncaughtException:', (err && err.stack) || String(err));
});
process.on('unhandledRejection', reason => {
  console.error('[fatal] unhandledRejection:', (reason && reason.stack) || String(reason));
});
// 内核配置的两个落盘文件（结构见 readConfigYaml/writeConfigYaml 上方注释）：
//   config.yaml —— 「引导壳」，只含端口/API/空 proxies，是 WinSW `-f` 唯一读到的文件，不含任何节点凭据
//   config.enc  —— safeStorage 密封的完整配置（含全部节点），仅主进程内存解密后经 API 注入内核
const configFile = path.join(RUNTIME, 'config.yaml');
const cfgEncFile = path.join(RUNTIME, 'config.enc');
const subEncFile = path.join(RUNTIME, 'sub-raw.enc'); // 订阅原文加密落盘（DPAPI CurrentUser：仅主进程读，作用域更强）
// 控制器 API 基址。端口不再写死 9090（那是 mihomo/Clash 全家的默认值，见 initCtrlPort 注释）：
// 由 initCtrlPort() 在 app ready 时按「每装机随机 + 持久化」定下来并改写本变量，
// 所有 apiGet/apiPut/apiPatch/apiDelete/getMemoryOnce/proxyDelayOnce 都在那之后才会被调用
let CTRL = 'http://127.0.0.1:9090';
// ── 控制器归属（详见 controllerOwnership / ctrlState）──
// 9090 是 mihomo / Clash 全家的默认控制端口，应答方未必是本客户端的内核。两类调用都必须先验归属：
//   写入类（PUT/PATCH/DELETE）—— 已证的事故路径：壳状态补推的判据是「9090 上有没有真实节点」，
//     本机另开 clash 家族客户端时会把别人那份订阅误判成「我们的壳还没注入」，于是 PUT /configs
//     把用户另一个代理软件的配置整个覆盖掉（赔偿级事故），所以写入统一走 ctrlWriteGate 闸门；
//   读数类（代理表 / 连接数 / 内存 / 切节点 / 流量曲线）—— 不验就会把别人客户端的组名、
//     连接数、上下行速度当成自己的画进界面，还会「切了节点并报成功」而流量根本没变。
// 缓存 4s：定时轮询与批量测速会密集调用，避免每次多打一发 /proxies；归属会随内核起停、配置注入、
// 模式热重载而变，所以那些动作完成后必须调 ctrlOwnInvalidate() 让缓存立刻失效（否则刚注入完就被
// 上一次的 shell/foreign 结论拦住，表现为「连上了但节点列表空」）。
const CTRL_OWN_TTL = 4000;
let ctrlOwnCache = { state: null, count: 0, at: 0 };
function ctrlOwnInvalidate() { ctrlOwnCache = { state: null, count: 0, at: 0 }; }
// 归属异常时写入闸门抛的哨兵错误：调用方靠 code 区分「内核明确拒绝这份配置」（要降级/报错）
// 与「压根不该写」（既不能降级明文落盘，也不能拿"内核里有节点"当成功），两者处置完全不同
class CtrlForeignError extends Error {
  constructor() { super('控制器归属异常(foreign)：应答方不是本客户端的内核，已拒绝写入'); this.code = 'CTRL_FOREIGN'; }
}
// 写入闸门：只在 foreign 时拦（ours / shell / down 一律放行）。
// shell 是我们自己的空壳内核，注入正是恢复它的手段；down 放行是为了不改变原有报错语义
// （连接被拒 → 调用方按失败处理），闸门只负责「不往别人家里写东西」这一件事。
async function ctrlWriteGate(p) {
  const st = await ctrlState(null);
  if (st.state === 'foreign') {
    console.error('[控制器] 归属异常(foreign)，拒绝写入:', p);
    throw new CtrlForeignError();
  }
}
const cloud = require('./cloud'); // OSS 云配置 + 内建代理 + API 路由

let win = null;
let tray = null; // 系统托盘（需持有引用，否则被 GC 回收后图标消失）
let isQuitting = false; // 真退出标志（托盘菜单/系统关机触发）；false 时点 X 只隐藏到托盘
let shutdownFlight = null;
const coreContext = new (require('async_hooks').AsyncLocalStorage)();
const coreLifecycle = require('./core-lifecycle').createCoreLifecycle({ isQuitting: () => isQuitting });
function coreCancelled(err) { return /^CORE_(STALE|CANCELLED|STOPPING|QUITTING)$/.test(err?.code || ''); }
function assertNotQuitting() {
  coreContext.getStore()?.assertCurrent();
  coreContext.getStore()?.assertConnection?.();
  if (IS_WIN && isQuitting) throw new Error('客户端正在退出，请稍后重新打开');
}
function coreMutation(fn, lease) { return coreLifecycle.mutate(ctx => coreContext.run(ctx, fn), lease); }
let rendererConnection = null;
function assertConnection(e, id) {
  const c = rendererConnection;
  if (!c || !id || c.id !== id || c.sender !== e.sender || c.frame !== e.senderFrame ||
      c.epoch !== coreLifecycle.epoch || e.sender.isDestroyed() || e.senderFrame?.isDestroyed?.()) {
    throw Object.assign(new Error('连接操作已失效，请重新连接'), { code: 'CORE_STALE' });
  }
}
function connectionMutation(e, id, fn) {
  assertConnection(e, id);
  return coreMutation(() => {
    const ctx = coreContext.getStore();
    return coreContext.run({ ...ctx, assertConnection: () => assertConnection(e, id) }, async () => {
      assertNotQuitting();
      const result = await fn();
      assertNotQuitting();
      return result;
    });
  });
}

// Settings may be saved offline, but never carried across a lifecycle/frame change.
function settingMutation(e, id, fn) {
  const owner = { sender: e.sender, senderFrame: e.senderFrame };
  const epoch = coreLifecycle.epoch;
  const check = () => {
    if (epoch !== coreLifecycle.epoch || owner.sender.isDestroyed() ||
        owner.sender.mainFrame !== owner.senderFrame || owner.senderFrame?.isDestroyed?.()) {
      throw Object.assign(new Error('设置操作已失效，请重试'), { code: 'CORE_STALE' });
    }
    if (id || rendererConnection || serviceState() === 'RUNNING') assertConnection(owner, id);
  };
  return coreMutation(() => {
    const ctx = coreContext.getStore();
    return coreContext.run({ ...ctx, assertConnection: check }, async () => {
      assertNotQuitting();
      const result = await fn();
      assertNotQuitting();
      return result;
    });
  });
}

// === mihomo external-controller API ===
function apiGet(p) {
  return new Promise((res, rej) => {
    const r = http.get(CTRL + p, x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', () => res({ status: x.statusCode, body: d }));
    });
    r.on('error', rej);
    r.setTimeout(3000, () => r.destroy(new Error('timeout ' + p)));
  });
}

// 写入类调用统一先过 ctrlWriteGate（见文件头注释）：应答方不是本客户端内核时抛 CtrlForeignError，
// 请求根本不发出去，绝不改动别的代理软件的配置
async function apiPut(p, body) {
  assertNotQuitting();
  await ctrlWriteGate(p);
  assertNotQuitting();
  return new Promise((res, rej) => {
    const data = JSON.stringify(body);
    const req = http.request(CTRL + p, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', () => res({ status: x.statusCode, body: d }));
    });
    req.on('error', rej);
    req.setTimeout(3000, () => req.destroy(new Error('timeout ' + p)));
    req.write(data);
    req.end();
  });
}

// DELETE：切节点后主动断开旧连接用（mihomo DELETE /connections）
async function apiDelete(p) {
  assertNotQuitting();
  await ctrlWriteGate(p);
  assertNotQuitting();
  return new Promise((res, rej) => {
    const req = http.request(CTRL + p, { method: 'DELETE' }, x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', () => res({ status: x.statusCode, body: d }));
    });
    req.on('error', rej);
    req.setTimeout(3000, () => req.destroy(new Error('timeout ' + p)));
    req.end();
  });
}

async function apiPatch(p, body) {
  assertNotQuitting();
  await ctrlWriteGate(p);
  assertNotQuitting();
  return new Promise((res, rej) => {
    const data = JSON.stringify(body);
    const req = http.request(CTRL + p, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', () => res({ status: x.statusCode, body: d }));
    });
    req.on('error', rej);
    req.setTimeout(3000, () => req.destroy(new Error('timeout ' + p)));
    req.write(data);
    req.end();
  });
}

function waitReady(max = 40) {
  return new Promise((res, rej) => {
    let n = 0;
    const t = async () => {
      try { const r = await apiGet('/version'); if (r.status === 200) return res(); } catch {}
      if (++n >= max) {
        // 光报「内核未就绪」等于没报：真因一直写在 WinSW / mihomo 的服务日志里却从没被读过。
        // 这里判读成人话给界面（coreStartFailureReason 定义在服务诊断那批函数旁，声明已提升），
        // 原始证据脱敏后落 client.log，用户报障时一份日志就够定位
        const f = coreStartFailureReason();
        console.error('[内核] 20s 内未就绪，服务日志判读:', f.detail || '(无可用日志)');
        return rej(new Error(f.reason));
      }
      setTimeout(t, 500);
    };
    t();
  });
}

// 拉取真实订阅（flag=meta 返回 mihomo Meta 格式 Clash YAML）
// auto 双路：面板公开探测择路；外部订阅独立验证目标，不携带 token 探测。
async function fetchSubscribe(url, depth = 0) {
  const u = new URL(url);
  const sep = u.search ? '&' : '?';
  let r;
  try {
    r = await cloud.apiRequest(u.origin + u.pathname + u.search + sep + 'flag=meta', {
      // auto 验证实际目标后择路；不等待云配置，探测不携带订阅 token。
      route: 'auto',
      headers: { 'User-Agent': 'clash.meta' }, timeout: 15000
    });
  } catch (e) {
    throw /超时/.test((e && e.message) || '') ? new Error('订阅拉取超时') : e;
  }
  if (r.status >= 300 && r.status < 400 && r.headers.location) {
    if (depth >= 3) throw new Error('订阅重定向过多');
    return fetchSubscribe(new URL(r.headers.location, url).toString(), depth + 1);
  }
  if (r.status !== 200) throw new Error('订阅拉取失败 ' + r.status);
  return { yaml: r.body, userinfo: r.headers['subscription-userinfo'] || '' };
}

// === TUN 配置 ===
// 向 config.yaml 写入/移除顶层 tun 配置段（TUN 需要管理员权限创建 wintun 虚拟网卡）
// config.yaml 明文落盘（RUNTIME 目录），服务直接以 -f 读取
let cfgCache = null;
function shredFile(f) {
  try { fs.writeFileSync(f, Buffer.alloc(fs.statSync(f).size)); fs.unlinkSync(f); } catch {}
}
function dpapiCrypt(mode, inFile, outFile, scope = 'LocalMachine') {
  const ps = path.join(app.getPath('temp'), 'sdkdns-dpapi.ps1');
  fs.writeFileSync(ps, '\ufeff' + "param($Mode,$In,$Out,$Scope)\nAdd-Type -AssemblyName System.Security\n$b=[IO.File]::ReadAllBytes($In)\nif($Mode -eq 'enc'){$o=[Security.Cryptography.ProtectedData]::Protect($b,$null,$Scope)}else{$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,$Scope)}\n[IO.File]::WriteAllBytes($Out,$o)", 'utf-8');
  return new Promise((res, rej) => exec(`powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${ps}" -Mode ${mode} -In "${inFile}" -Out "${outFile}" -Scope ${scope}`, { windowsHide: true }, e => e ? rej(new Error('DPAPI ' + mode + ' 失败: ' + e.message)) : res()));
}
// ── safeStorage 统一密钥封装（跨平台：Win=DPAPI / mac=Keychain / Linux=libsecret，全程进程内、零子进程）──
// 取代直接 exec('powershell') 跑 DPAPI：未签名程序拉子进程会被部分杀软/Defender ASR/AppLocker 拦成 spawn EPERM，
// 导致 set-token 等写盘失败。落盘文件带 SAFE_MAGIC 头以区分「新格式(safeStorage)」与「旧格式(裸 DPAPI blob)」，
// 旧文件读取时自动走 dpapiCrypt 迁移；dpapiCrypt 仅保留给「旧格式迁移」与「safeStorage 不可用回退」两种情况。
const SAFE_MAGIC = Buffer.from('SDKDNS-SAFE1');
function safeAvailable() { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } }
// 加密为「带 magic 头的 Buffer」；safeStorage 不可用/失败返回 null（调用方回退旧 DPAPI）
function safeSeal(plain) {
  if (!safeAvailable()) return null;
  try { return Buffer.concat([SAFE_MAGIC, safeStorage.encryptString(plain)]); } catch { return null; }
}
// 读盘 Buffer → 明文。返回语义：string=新格式解密成功；null=是新格式但解密失败(当作无效→重登，不再走 legacy)；
// undefined=非新格式(无 magic 头，即旧裸 DPAPI)，调用方转 dpapiCrypt 迁移
function safeOpen(buf) {
  if (!buf || buf.length <= SAFE_MAGIC.length || !buf.subarray(0, SAFE_MAGIC.length).equals(SAFE_MAGIC)) return undefined;
  if (!safeAvailable()) return null;
  try { return safeStorage.decryptString(buf.subarray(SAFE_MAGIC.length)); } catch { return null; }
}
// ── 内核配置的「加密落盘 + 引导壳注入」结构 ──────────────────────────────────────────
// 目标：磁盘上永不出现含节点凭据（server/port/password/uuid/sni/reality 公私钥）的明文 YAML。
//   config.enc  = safeStorage(Win DPAPI CurrentUser / mac Keychain) 密封的完整配置，只在主进程内存解密
//   config.yaml = 「引导壳」：只有端口/API/空 proxies，是 WinSW `-f` 唯一能读到的文件
// 真实配置在内核就绪后经 `PUT /configs?force=true {payload}` 注入内核内存。
// 本地实测（mihomo v1.19.31 + 67 节点/18KB 合成配置）：payload 注入首次 118ms、后续 11~15ms，
// 与既有 path 重载同量级，远低于 apiPut 的 3s 超时；引导壳（proxies: []）能正常起内核并暴露控制端口。
//
// 为什么不能简单「把 config.yaml 换成密文」：内核 -f 只认明文，而内核由 SCM 托管、
// `onfailure restart` 自重启时 Electron 不在场，任何「启动前先解密成明文」的方案都要求解密器
// 独立于 Electron 常驻；历史上试过 svc-run.ps1 解密启动脚本与 stopexecutable 停止脚本，
// 后者因 powershell 冷启动超过 SCM 等待窗口而触发 onfailure 死循环，已弃用（见 writeServiceXml 注释）。
//
// 代价（已知且可接受）：内核崩溃被 SCM 单独拉起时只读到引导壳 → 服务在跑但无节点、
// 且壳内 MATCH,REJECT 会拒绝所有流量（宁断不漏，见 bootstrapYaml 注释），
// 由 resyncRunningCore() 在客户端启动时检测到「壳状态」后补推真实配置恢复。
// 边界：这只防「文件级泄漏」（记事本直接打开、打包整个目录发人、OneDrive/备份同步、社工索取配置），
// 不防「本机主动提取」——用户自己的账户本就能让本应用解密 config.enc，也可 dump 内核进程内存。
let cfgEncrypted = true; // safeStorage 不可用时降级为旧行为（明文 config.yaml + -f 直读），此时不注入 payload
// 引导壳必须「fail-closed」：rules 留空时 mihomo 的兜底策略是 DIRECT，
// 于是「内核被 SCM 单独拉起 / 补推尚未完成」这段窗口里所有流量会静默走本机真实出口
// （TUN 开启时更是整机直连），用户却以为自己还在代理里 —— 实测已复现（本地 HTTP 204 走 DIRECT）。
// 因此壳里放一条 MATCH,REJECT：无节点时拒绝而非泄漏，等 injectRuntimeConfig 注入真实规则后整体被覆盖。
function bootstrapYaml() {
  return baseCfg().join('\n') + '\n' + 'proxies: []\nproxy-groups: []\nrules:\n  - MATCH,REJECT\n';
}
function isBootstrapShell(txt) {
  return /^proxies:\s*\[\s*\]\s*$/m.test(String(txt || ''));
}
function writeBootstrapYaml() {
  try { fs.writeFileSync(configFile, bootstrapYaml(), 'utf-8'); } catch (e) { console.error('[配置] 写引导壳失败:', e.message); }
}
async function readConfigYaml() {
  const epoch = accountEpoch;
  if (fs.existsSync(path.join(RUNTIME, '.account-clear-pending'))) return null;
  if (cfgCache != null) return cfgCache;
  // ① 新格式：config.enc（safeStorage）。解密失败（换 Windows 用户 / DPAPI 失效）→ 不当作配置，继续走迁移分支
  if (fs.existsSync(cfgEncFile)) {
    const opened = safeOpen(fs.readFileSync(cfgEncFile));
    if (typeof opened === 'string') { cfgCache = opened; cfgEncrypted = true; return cfgCache; }
  }
  // ② 一次性迁移：旧版明文 config.yaml（必须是「含真实 proxies 且不是引导壳」才迁移，避免把壳当配置存进去）
  if (fs.existsSync(configFile)) {
    const txt = fs.readFileSync(configFile, 'utf-8');
    if (/^proxies:/m.test(txt) && !isBootstrapShell(txt)) {
      writeConfigYaml(txt); // 同步提交，不在已有账号事务中再次排队
      assertAccount(epoch);
      return cfgCache;
    }
  }
  // ③ 更旧版：config.yaml.enc（裸 DPAPI LocalMachine）→ 解密后走同一迁移
  const enc = path.join(RUNTIME, 'config.yaml.enc');
  if (fs.existsSync(enc)) {
    const tmp = path.join(RUNTIME, '.cfg-dec-' + require('crypto').randomUUID() + '.tmp');
    try {
      await dpapiCrypt('dec', enc, tmp);
      assertAccount(epoch);
      const txt = fs.readFileSync(tmp, 'utf-8');
      // 校验与同步提交之间没有 await：可在账号事务内调用，不嵌套排队。
      writeConfigYaml(txt);
      shredFile(enc);
      assertAccount(epoch);
      return txt;
    } finally { shredFile(tmp); }
  }
  return null;
}
function writeConfigYaml(yaml) {
  cfgCache = yaml;
  const sealed = safeSeal(yaml);
  if (sealed) {
    cfgEncrypted = true;
    fs.writeFileSync(cfgEncFile, sealed);
    writeBootstrapYaml(); // config.yaml 降级为不含节点信息的引导壳（内核 -f 读它）
    return;
  }
  // 回退：safeStorage 不可用（极少数 Linux 无 keyring / DPAPI 被策略禁用）→ 保功能优先，退回明文直读旧行为，
  // 并清掉半成品密文，避免下次启动读到解不开的 config.enc 而丢失配置
  cfgEncrypted = false;
  try { if (fs.existsSync(cfgEncFile)) shredFile(cfgEncFile); } catch {}
  fs.writeFileSync(configFile, yaml, 'utf-8');
}
// mihomo 无论配置如何都会暴露的 7 个内建伪代理；除此以外还有别的名字＝内核手里已有真实节点
const CORE_BUILTIN_PROXIES = ['COMPATIBLE', 'DIRECT', 'GLOBAL', 'PASS', 'PASS-RULE', 'REJECT', 'REJECT-DROP'];
async function coreHasRealProxies() {
  try {
    const p = await apiGet('/proxies');
    if (p.status !== 200) return false;
    return Object.keys((JSON.parse(p.body) || {}).proxies || {}).some(n => !CORE_BUILTIN_PROXIES.includes(n));
  } catch { return false; }
}
// 把内存里的完整配置注入正在运行的内核（零明文落盘）。
// 加密模式走 payload；失败才降级为「临时明文 + path 重载」——宁可短暂暴露也不让用户「连上却无节点」。
// 降级模式（cfgEncrypted=false）下 config.yaml 本就是完整明文，直接沿用既有 path 重载。
let lastCfgInjectErr = ''; // 最近一次注入失败的可读原因（供 startCore 抛给渲染层，避免只显示笼统的"注入失败"）
// fromShell=true 表示「内核此刻是引导壳状态」（startCore 刚起、resync 补推）——此时内核里出现任何真实节点
// 都只可能来自本次注入，可以拿它当成功判据；配置热重载（内核里本就有旧节点）必须传 false，
// 否则一次失败的注入会被"内核里有旧节点"误判成成功，导致进阶设置改了却没生效还不报错
async function injectRuntimeConfig(cfg, fromShell = false, persist = false) {
  assertNotQuitting();
  ensureRuntimeGeoSite(); // 必须在明文降级 try 之外：库坏不是传输失败
  // 模式切换在第二次 Geo 检查通过后才提交 cache/盘；失败时 set-mode 只需恢复设置。
  // 仍在传输前写入：safeStorage 不可用时 path 重载必须读到新配置，其他注入失败语义不变。
  if (persist) await writeConfigYaml(cfg);
  assertNotQuitting();
  lastCfgInjectErr = '';
  if (cfgEncrypted) {
    let transportErr = false;
    try {
      const r = await apiPut('/configs?force=true', { payload: cfg });
      assertNotQuitting();
      if (r.status >= 200 && r.status < 300) { ctrlOwnInvalidate(); return true; }
      // 拿到 HTTP 4xx/5xx ＝ 内核明确拒绝了这份配置，绝不能当成功，直接走降级
      lastCfgInjectErr = 'HTTP ' + r.status + ' ' + String(r.body).slice(0, 160);
      console.error('[配置] payload 注入失败，降级明文重载:', lastCfgInjectErr);
    } catch (e) {
      // 归属闸门拦下（控制端口上应答的不是本客户端内核）：既不能降级成明文落盘再 path 重载
      // （那等于把我们的配置写进别人的 clash），也不能走下面的 coreHasRealProxies 复核——
      // foreign 控制器里有的是别人订阅的节点，复核会返回 true，把一次被拦的注入误判成成功
      if (coreCancelled(e)) throw e;
      if (e && e.code === 'CTRL_FOREIGN') {
        lastCfgInjectErr = e.message;
        console.error('[配置] 注入被归属闸门拦下，不做任何降级:', e.message);
        return false;
      }
      transportErr = true;
      lastCfgInjectErr = e.message;
      console.error('[配置] payload 注入异常，降级明文重载:', e.message);
    }
    // 仅「传输层异常」（3s 超时/连接被重置）才复核内核状态：本地实测重载仅 ~120ms，超时属慢机长尾，
    // 此时内核往往其实已应用成功，复核可避免白白往磁盘写一份明文
    if (transportErr && fromShell && await coreHasRealProxies()) {
      console.warn('[配置] 注入响应超时但内核已加载节点，按成功处理');
      lastCfgInjectErr = '';
      ctrlOwnInvalidate();
      return true;
    }
    assertNotQuitting();
    try { fs.writeFileSync(configFile, cfg, 'utf-8'); } catch (e) { console.error('[配置] 降级明文落盘失败:', e.message); }
  }
  try {
    const r2 = await apiPut('/configs?force=true', { path: configFile });
    assertNotQuitting();
    if (r2.status >= 200 && r2.status < 300) { ctrlOwnInvalidate(); return true; }
    lastCfgInjectErr = 'HTTP ' + r2.status + ' ' + String(r2.body).slice(0, 160);
    console.error('[配置] path 重载失败:', lastCfgInjectErr);
    return false;
  } catch (e2) {
    if (coreCancelled(e2)) throw e2;
    lastCfgInjectErr = e2.message;
    console.error('[配置] 配置重载失败:', e2.message);
    return false;
  }
}
// 引导壳兜底：内核被 SCM 单独拉起（崩溃自重启、Windows 重启后服务自启、上次退出客户端时服务仍在跑）
// 时只读到空 proxies，壳里那条 MATCH,REJECT 会把所有流量拒掉 ⇒ 表现为「服务在跑、界面显示已连接，
// 但就是上不了网」。发现是壳就补推一次真实配置。
// 返回 'ok'（补推成功）| 'skip'（无需补推）| 'fail'（该推但推失败，看门狗据此退避）
// reason 只进日志：'startup' = 客户端启动后的一次性检查；'watchdog' = 运行期看门狗巡检发现
function repushIfShell(reason) {
  return coreMutation(() => repushIfShellOperation(reason));
}
async function repushIfShellOperation(reason) {
  try {
    if (!IS_WIN || isQuitting || serviceState() !== 'RUNNING') return 'skip';
    // 先验归属再判壳，这一步不能省：
    //   foreign ⇒ 绝不能 PUT（会把用户另一个代理软件的配置整个覆盖掉，赔偿级事故），直接跳过；
    //   ours    ⇒ 内核里已经有我们的节点，无需补推（省掉一次 coreHasRealProxies 往返）；
    //   down    ⇒ 内核没在跑，无壳可补（startCore 路径另行处理）；
    //   shell   ⇒ 就是我们自己的空壳，补推正是恢复它的手段
    const own = await ctrlState(null, true);
    assertNotQuitting();
    if (isQuitting) return 'skip';
    if (own.state === 'foreign') {
      console.error('[补推:' + reason + '] 控制端口被别的代理软件占用，跳过（不动别人的配置）; count=' + own.count);
      return 'skip';
    }
    if (own.state !== 'shell') return 'skip';
    const cfg = await readConfigYaml();
    assertNotQuitting();
    if (!cfg || isQuitting) return 'skip';
    // 重载前先记下当前 TUN 状态：curTun 在客户端刚启动时恒为 false，不能拿它判断，否则会把用户开着的 TUN 冲掉
    let tunWasOn = false;
    try { const c = await apiGet('/configs'); tunWasOn = !!(JSON.parse(c.body) || {}).tun?.enable; } catch {}
    assertNotQuitting();
    console.warn('[补推:' + reason + '] 内核处于引导壳状态（无节点），补推运行时配置; tun=' + tunWasOn);
    if (!await injectRuntimeConfig(cfg, true)) { console.error('[补推:' + reason + '] 失败:', lastCfgInjectErr); return 'fail'; }
    assertNotQuitting();
    if (isQuitting) return 'skip';
    if (tunWasOn) {
      try { await apiPatch('/configs', { tun: TUN_CFG }); } catch {}
      curTun = true; // 与内核实际状态对齐，后续模式切换热重载才能保留 tun 段
    }
    console.log('[补推:' + reason + '] 成功，内核已加载节点');
    return 'ok';
  } catch (e) { console.warn('[补推:' + reason + '] 异常:', e instanceof GeoSiteError ? e.code : e.message); return 'fail'; }
}
async function resyncRunningCore() { return repushIfShell('startup'); }
// ── 壳状态看门狗 ──
// 补推原来只有「客户端启动后 4 秒」这一次机会。客户端一直开着时内核崩溃被 WinSW 自重启 ⇒ 重生在壳里 ⇒
// 没人补推 ⇒ 用户断网一直到他自己想到重启客户端（TUN 模式下是整机断网，且界面还显示已连接）。
// 看门狗只补这一个缺口，三条硬约束（都是踩过或已证的坑）：
//   ① 绝不碰服务生命周期、绝不碰停止路径（停止路径历史上极易触发 onfailure 死循环）；
//      只做「读 /proxies 判归属 → 需要时 PUT 配置」，且 stopCore / 退出客户端时立刻停表；
//   ② 归属非 shell 一律不动手（foreign 时 PUT 会覆盖别人客户端的配置，见 repushIfShell）；
//   ③ 连续失败必须停手：如果内核正是因为这份配置才崩的，无退避的补推会变成「崩 → 推 → 崩」死循环，
//      把用户机器变成反复重启内核的机器，比断网更糟。停手后要等下一次 startCore 重新武装。
const SHELL_WATCH_IDLE = 45000;    // 巡检间隔（只读一发本地 /proxies，不烧流量）
const SHELL_WATCH_MAX_FAIL = 3;    // 连续失败几次后彻底停手
let shellWatchTimer = null;
let shellWatchFails = 0;
let shellWatchEpoch = 0;
function stopShellWatch() {
  ++shellWatchEpoch;
  if (shellWatchTimer) { clearTimeout(shellWatchTimer); shellWatchTimer = null; }
}
// 武装看门狗（幂等：重复调用会重置计时与失败计数）。调用点：客户端启动、每次 startCore 成功之后
function startShellWatch() {
  if (!IS_WIN || isQuitting) return;
  stopShellWatch();
  shellWatchFails = 0;
  const epoch = shellWatchEpoch;
  const tick = async () => {
    shellWatchTimer = null;
    if (isQuitting) return; // 退出中不再巡检，更不能在我们自己停内核的瞬间把它推回来
    try {
      if (epoch !== shellWatchEpoch) return;
      const r = await repushIfShell('watchdog');
      if (epoch !== shellWatchEpoch) return;
      if (r === 'fail') {
        shellWatchFails++;
        if (shellWatchFails >= SHELL_WATCH_MAX_FAIL) {
          console.error('[看门狗] 连续 ' + shellWatchFails + ' 次补推失败，停止巡检（可能是这份配置本身让内核崩，'
            + '再推会变成崩→推→崩）；下次点连接会重新武装');
          return; // 不再排下一次，彻底停手
        }
      } else {
        shellWatchFails = 0; // ok 与 skip 都算健康，清零
      }
    } catch (e) { console.warn('[看门狗] 巡检异常:', e.message); }
    if (!isQuitting && epoch === shellWatchEpoch) shellWatchTimer = setTimeout(tick, SHELL_WATCH_IDLE);
  };
  shellWatchTimer = setTimeout(tick, SHELL_WATCH_IDLE);
}
// ── 订阅原文静态加密读写（safeStorage：Win DPAPI / mac Keychain，进程内无子进程；仅主进程读，本机其他账户无法解密）──
async function readSubRaw() {
  const epoch = accountEpoch;
  if (fs.existsSync(path.join(RUNTIME, '.account-clear-pending'))) return null;
  if (!fs.existsSync(subEncFile)) {
    // 迁移：旧版明文 sub-raw.yaml → 用新 writeSubRaw(safeStorage 优先)加密落盘（其内部会 shred subRawFile）
    if (!fs.existsSync(subRawFile)) return null;
    const raw = fs.readFileSync(subRawFile, 'utf-8');
    await writeSubRaw(raw);
    assertAccount(epoch);
    return raw;
  }
  if (fs.existsSync(subRawFile)) shredFile(subRawFile); // 明文残留视为过期
  const opened = safeOpen(fs.readFileSync(subEncFile));
  if (opened !== undefined) return opened; // 新格式：string=明文，null=解密失败(当作无缓存,触发重取)
  // 旧格式(裸 DPAPI)：PowerShell 解密（Windows 老用户历史文件；mac 上 dpapiCrypt 会抛，由上层 try/catch 兜住）
  const tmp = path.join(RUNTIME, '.sub-dec-' + require('crypto').randomUUID() + '.tmp');
  try {
    await dpapiCrypt('dec', subEncFile, tmp, 'CurrentUser');
    assertAccount(epoch);
    const raw = fs.readFileSync(tmp, 'utf-8');
    return raw;
  } finally { shredFile(tmp); }
}
async function writeSubRaw(yaml) {
  const epoch = accountEpoch;
  const sealed = safeSeal(yaml);
  if (sealed) {
    fs.writeFileSync(subEncFile, sealed);
  } else {
    // 回退：safeStorage 不可用（极少数 Linux 无 keyring）才走旧 PowerShell DPAPI
    const tmp = path.join(RUNTIME, '.sub-enc-' + require('crypto').randomUUID() + '.tmp');
    const out = tmp + '.sealed.tmp';
    try {
      fs.writeFileSync(tmp, yaml, 'utf-8');
      await dpapiCrypt('enc', tmp, out, 'CurrentUser');
      assertAccount(epoch);
      fs.writeFileSync(subEncFile, fs.readFileSync(out));
    } finally { shredFile(tmp); shredFile(out); }
  }
  if (fs.existsSync(subRawFile)) shredFile(subRawFile);
}
/**
 * 登出时清掉本机残留的【上一个账号】的节点数据：订阅原文缓存 + 运行配置。
 *
 * 为什么两个都得清：订阅原文和 config.enc 里装的都是该用户的节点凭据，而它们的读取方
 * 全都不校验「当前是否还登录着」——
 *   · index.js:735  进阶设置「重新连接后生效」的重建路径
 *   · rebuildAndReloadConfig  代理模式热重载路径
 * 两处都是「有缓存就用缓存」。原来 logout 只清 token/subscribeUrl，于是同一台机器上
 * A 退出、B 登录后，只要 B 自己的订阅还没成功写回，一次「重新连接」或切一次代理模式
 * 就会把 A 的节点灌进内核 —— B 的流量全记到 A 头上（串号 + 计费错乱）。
 * 只清订阅原文不够：那条路径接着会退回 readConfigYaml()，而它读的正是 config.enc。
 *
 * 清完之后的状态就是「刚装好还没登录」：config.enc 里密封的是引导壳，config.yaml 也是壳，
 * rules 只有 MATCH,REJECT —— 与 AGENTS.md 记录的 fail-closed 口径一致：宁可断，
 * 也不拿别人的凭据加速。下次登录 fetch-subscribe 会重新 writeConfigYaml + writeSubRaw 覆盖回来。
 *
 * 不动正在跑的隧道：内核配置在其进程内存里，本函数只清磁盘与内存缓存，
 * 已建立的连接由用户自己断开（掐断涉及连接状态机，属于另一件事）。
 */
function removeAccountFile(file) {
  try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // existsSync 会吞权限错误；lstat 只有 ENOENT 才能证明文件确实不存在。
  try { fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  throw new Error('账号缓存清理失败，请重试');
}
async function clearAccountData() {
  const pending = path.join(RUNTIME, '.account-clear-pending');
  try {
    // 先持久化墓碑再动缓存。中途失败/进程退出，重启后的读取也必须 fail-closed。
    fs.writeFileSync(pending, '1', 'utf-8');
    cfgCache = null;
    for (const file of [path.join(RUNTIME, 'config.yaml.enc'), subEncFile, subRawFile, cfgEncFile, configFile]) {
      removeAccountFile(file);
    }
    const shell = bootstrapYaml();
    const sealed = safeSeal(shell);
    if (sealed) fs.writeFileSync(cfgEncFile, sealed);
    fs.writeFileSync(configFile, shell, 'utf-8'); // 不走吞错的 writeBootstrapYaml
    removeAccountFile(pending); // 仅所有磁盘清理/写壳成功才解除阻断
    cfgCache = shell;
    cfgEncrypted = !!sealed;
  } catch { throw new Error('账号缓存清理失败，请重试'); }
}
// ── 登录凭据/订阅地址主进程加密存储（CurrentUser）：渲染层 leveldb 不再持有任何敏感明文 ──
const secretsFile = path.join(app.getPath('userData'), 'secrets.enc');
let secretsCache = null;
let secretsRead = null;
let secretsWrites = Promise.resolve();
function readSecrets() {
  if (!secretsRead) secretsRead = loadSecrets().finally(() => { secretsRead = null; });
  return secretsRead;
}
async function loadSecrets() {
  if (secretsCache) return secretsCache;
  if (!fs.existsSync(secretsFile)) return {};
  const opened = safeOpen(fs.readFileSync(secretsFile));
  if (opened !== undefined) { // 新格式(safeStorage)
    if (opened === null) secretsCache = {}; // 是新格式但解密失败(异机/损坏)：视为未登录
    else { try { secretsCache = JSON.parse(opened); } catch { secretsCache = {}; } }
    return secretsCache;
  }
  // 旧格式(裸 DPAPI)：PowerShell 解密迁移（Windows 老用户历史 secrets.enc）；
  // 被拦/mac 上 dpapiCrypt 会失败 → {} 重新登录，下次 writeSecrets 自动升级为 safeStorage 新格式
  const tmp = path.join(app.getPath('userData'), '.sec-dec.tmp');
  try {
    await dpapiCrypt('dec', secretsFile, tmp, 'CurrentUser');
    try { secretsCache = JSON.parse(fs.readFileSync(tmp, 'utf-8')); } catch { secretsCache = {}; }
  } catch { secretsCache = {}; }
  shredFile(tmp);
  return secretsCache;
}
function writeSecrets(patch) {
  const task = secretsWrites.then(() => saveSecrets(patch));
  secretsWrites = task.catch(() => {});
  return task;
}
async function saveSecrets(patch) {
  const tmp = path.join(app.getPath('userData'), '.sec-enc-' + require('crypto').randomUUID() + '.tmp');
  const out = tmp + '.sealed.tmp';
  try {
    // 同账号重登也要完成上次中断的清理，不能靠绕过换号分支解除墓碑。
    if (patch.token && fs.existsSync(path.join(RUNTIME, '.account-clear-pending'))) await clearAccountData();
    const next = { ...(secretsCache || (await readSecrets())), ...patch };
    const text = JSON.stringify(next);
    const sealed = safeSeal(text);
    if (sealed) fs.writeFileSync(out, sealed);
    else {
      // DPAPI 只能写独立临时密文；失败/部分输出不能碰正式旧密文。
      try {
        fs.writeFileSync(tmp, text, 'utf-8');
        await dpapiCrypt('enc', tmp, out, 'CurrentUser');
      } finally {
        shredFile(tmp);
        removeAccountFile(tmp); // shredFile 吞错，清理未完成时禁止提交
      }
    }
    fs.renameSync(out, secretsFile); // 同目录原子替换；失败保留旧磁文与旧 cache
    secretsCache = next;
  } catch { throw new Error('登录凭据保存失败，请重试'); }
  finally { shredFile(out); }
}
// TUN 块重建（纯字符串变换；enable=false 时仅剥离旧 tun 段）
function applyTunCfg(raw, enable) {
  const lines = raw.split('\n');
  const out = [];
  let skip = false;
  for (const line of lines) {
    if (/^tun:/.test(line)) { skip = true; continue; }
    if (skip && /^\S/.test(line)) skip = false;
    if (!skip) out.push(line);
  }
  if (enable) {
    out.push(
      'tun:',
      '  enable: true',
      '  stack: gvisor',
      '  device: mihomo',
      '  auto-route: true',
      '  auto-detect-interface: true',
      // mtu 必须显式写：不写时 mihomo 传给 sing-tun 的是 0，而内核实际 pin 的 metacubex/sing-tun v0.4.24（mihomo v1.19.31 go.mod:42）tun_windows.go:157/176 那句
      // `inetIf.NLMTU = t.options.MTU` 写 0 等于没写，虚拟网卡就停在 wintun 的默认 9000（jumbo）。
      // 本机实测（2026-10-31，TUN 开启下用 PATCH /configs 做 A/B）：不写 mtu ⇒ `mihomo` 网卡 NlMtu=9000
      // （v4/v6 都是），而真实出口（以太网）只有 1500；写 1500 ⇒ NlMtu 立刻变 1500，
      // 三次 204 探针 0.38s、62 条活动连接里 14 条 UDP 照常，未见副作用。
      // 9000 的坏处是「本地协议栈以为端到端能跑巨帧」：TCP 由 gvisor 终结后重新发起，看不出来；
      // UDP 类（QUIC/HTTP3、游戏、EDNS0 大包 DNS）会发出必须再分片甚至被丢的大数据报。
      // 安卓端本来就写 1500，而且是【双写】：TunVpnService.kt:51 的 Builder().setMtu(1500) 定系统 VpnService 接口，
      // core/clash.go:119 的 tun 块定内核侧。安卓的 TUN 不是可选模式而是唯一路径（系统建网卡、内核只收 fd，
      // 所以那边写 auto-route: false）；Windows 只需写内核这一处 —— wintun 网卡的 NLMTU 就是 sing-tun 从同一个值设的。
      // ⚠️ PATCH /configs 的 tun 是【合并】语义（省略 mtu 不会清掉旧值，实测必须显式写 0 才回 9000），
      // PUT /configs?force=true 则是整体替换 ⇒ 本函数（YAML 路径）与 TUN_CFG（PATCH 路径）两处都要写，
      // 只写一处的话，切一次代理模式就会把另一条路径的值冲掉
      '  mtu: 1500',
      '  dns-hijack:',
      '    - any:53',
      ''
    );
  }
  return out.join('\n');
}

// === 进阶设置（链式转发/路由规则/规则资源，与安卓端语义对齐）===
const advFile = path.join(app.getPath('userData'), 'adv.json');
let advCache = null;
function loadAdv() {
  if (advCache) return advCache;
  try { advCache = JSON.parse(fs.readFileSync(advFile, 'utf-8')); } catch { advCache = {}; }
  return advCache;
}
function saveAdv(a) { advCache = a; try { fs.writeFileSync(advFile, JSON.stringify(a, null, 2), 'utf-8'); } catch (e) { console.error('[进阶] 保存失败:', e.message); } }

const HOP_NAME = '落地代理'; // 链式转发跳名（与安卓一致，仅作 dialer-proxy 目标，不进代理组）
const yq = s => JSON.stringify(String(s)); // YAML/JSON 双引号标量，保留反斜杠与换行
// 取生效落地跳：on 且 list 中按 active 取（未命中取首个有效）
function activeHop(chain) {
  if (!chain || !chain.on) return null;
  const valid = o => o && String(o.server || '').trim() && (o.port | 0) > 0;
  const list = Array.isArray(chain.list) ? chain.list.filter(valid) : [];
  if (!list.length) return null;
  return list.find(o => o.id === chain.active) || list[0];
}
// 规则集条目校验 + 唯一 key（与安卓 validProviders 同语义）
function validProviders(rc) {
  const out = [];
  if (!rc || !Array.isArray(rc.providers)) return out;
  const keys = new Set();
  rc.providers.forEach((o, i) => {
    if (!o) return;
    const src = o.src === 'file' ? 'file' : 'url';
    if (src === 'url') { if (!/^http/.test(o.url || '')) return; }
    else { const f = String(o.file || '').trim(); if (!f || f.includes('..') || f.includes('/')) return; }
    const behavior = o.behavior === 'ipcidr' ? 'ipcidr' : 'domain';
    let format = o.format === 'text' || o.format === 'mrs' ? o.format : 'yaml';
    if (src === 'file' && format === 'text') format = 'yaml';
    let key = String(o.name || '').trim().replace(/[^A-Za-z0-9_\-]/g, '_') || ('rp' + (i + 1));
    let u = key, n = 2;
    while (keys.has(u)) u = key + '_' + (n++);
    keys.add(u);
    out.push({ ...o, key: u, src, behavior, format, interval: (o.interval | 0) > 0 ? (o.interval | 0) : 86400 });
  });
  return out;
}
// 自定义规则行（DOMAIN/DOMAIN-SUFFIX，值去逗号空白；policy 非 DIRECT/REJECT 一律走主组）
function customRuleLines(rc, mainGroup) {
  const out = [];
  if (!rc || !Array.isArray(rc.rules)) return out;
  for (const o of rc.rules) {
    if (!o) continue;
    if (o.type !== 'DOMAIN' && o.type !== 'DOMAIN-SUFFIX') continue;
    const value = String(o.value || '').trim().replace(/[,\s]/g, '');
    if (!value) continue;
    let p = o.policy === 'DIRECT' || o.policy === 'REJECT' ? o.policy : mainGroup;
    out.push('  - ' + o.type + ',' + value + ',' + p);
  }
  return out;
}
const policyOf = (p, mainGroup) => (p === 'DIRECT' || p === 'REJECT' ? p : mainGroup);

// geo 库自复制：内核 -d 改指 RUNTIME 后，首次把安装目录 bin 的地理库拷过去（只补缺，不覆盖已更新的）
function ensureGeo() {
  ensureRuntimeGeoSite();
  for (const f of ['Country.mmdb', 'ASN.mmdb', 'GeoIP.dat']) {
    const dst = path.join(RUNTIME, f);
    if (!fs.existsSync(dst)) {
      try { fs.copyFileSync(path.join(BIN, f), dst); } catch (e) { console.warn('[geo] 复制', f, '失败:', e.message); }
    }
  }
}

// GEOIP 规则要用的 geo IP 库（GeoIP.dat）在不在。
// 为什么要有这道闸门：mihomo 缺库时不是降级，而是**去 GitHub 下载**，国内下不动就是
// 「整份配置加载失败」（本机实测 core.exe v1.19.31：`rules[1] [GEOIP,CN,DIRECT,no-resolve]
// error: can't download MMDB: ... dial tcp 20.205.243.166:443: connectex: ...` → test failed）。
// 所以 baseCfg() 的 `geodata-mode: true` 与 rules 里的 `GEOIP,CN` 必须同生同灭，都由这里把关；
// 库不可用就两条都不出，退回「只有 GEOSITE 按域名直连」的现状，绝不让用户连不上。
// 查 RUNTIME 也查 BIN：startCore 里配置重建（:998）早于 ensureGeo 复制（:1017），
// 首次安装那一刻 RUNTIME 里还没有，但 BIN 有就意味着内核启动前一定会被复制过去。
// 附带 size 下限：拦「下载/复制被截断的半份文件」——那种文件内核判 invalid 会**先删再下**，
// 同样掉进上面的下载失败路径。
const GEOIP_DB_MIN_BYTES = 1024 * 1024;
function geoIpDbReady() {
  for (const dir of [RUNTIME, BIN]) {
    try {
      const st = fs.statSync(path.join(dir, 'GeoIP.dat'));
      if (st.isFile() && st.size >= GEOIP_DB_MIN_BYTES) return true;
    } catch {}
  }
  return false;
}

// === CoreManager（Windows 系统服务方案）===
// 内核由 WinSW 包装的 Windows 服务托管（LocalSystem 权限，天然可创建 TUN 虚拟网卡）：
//   首次连接弹一次 UAC 安装服务并 sdset 授权当前用户启停；之后连接/断开用 sc start/stop 免 UAC
const SVC_ID = 'sdkdns-core3'; // -d 改指 RUNTIME（geo 库可更新/cache 可写），换 ID 强制刷新旧服务定义
const winswExe = path.join(BIN, 'winsw.exe');
// WinSW 只认“exe 同目录、与 exe 同名”的配置文件（install 命令的位置参数会被忽略），
// 故把 winsw.exe 复制为 runtime\<SVC_ID>.exe，配置同名同目录；避免回退读到 bin 里的旧残留 xml
const wrapperExe = path.join(RUNTIME, SVC_ID + '.exe');
const svcXml = path.join(RUNTIME, SVC_ID + '.xml');
const SVC_LOGDIR = path.join(RUNTIME, 'log');
// 清理厂商内核写入的 host_scan 日志（明文记录真实面板地址/云配置源/择优结果，属落盘暴露点）：
// 写入者是厂商改造内核 core.exe 本身（配置含 external-controller 即启动时触发云检查写入），无法从配置侧关闭。
// 内核运行期以共享写句柄持有文件：unlink/rename 均 EBUSY，但可截断清空内容。
// 策略：能删则删（内核未运行/刚停）；删不掉则截断内容置零 + attrib 置隐藏属性（资源管理器默认不显示）
const hsAttrDone = new Set(); // 已置过隐藏属性的路径（避免每轮重复 spawn attrib）
function cleanHostScanLogs() {
  if (IS_WIN && isQuitting) return;
  const seen = new Set();
  for (const dir of [SVC_LOGDIR, path.join(app.getPath('userData'), 'builtin-proxy', 'log')]) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; } // 目录不存在跳过
    for (const f of names) {
      if (!f.startsWith('host_scan_') || !f.endsWith('.log')) continue;
      const p = path.join(dir, f);
      seen.add(p);
      try { fs.unlinkSync(p); hsAttrDone.delete(p); continue; } catch {}
      try { // 被内核句柄占用：截断内容清零（>0 才写，避免空文件每轮重复 IO）
        if (fs.statSync(p).size > 0) {
          const fd = fs.openSync(p, 'r+');
          try { fs.ftruncateSync(fd, 0); } finally { fs.closeSync(fd); }
        }
        if (!hsAttrDone.has(p)) { // Windows 隐藏属性无法经 chmod 设置，用 attrib +h（路径为程序自己拼的绝对路径，无注入面）
          try { execFileSync('attrib', ['+h', p], { windowsHide: true, timeout: 1000 }); hsAttrDone.add(p); } catch {}
        }
      } catch {}
    }
  }
  for (const p of hsAttrDone) if (!seen.has(p)) hsAttrDone.delete(p); // 文件已不在（被删/换日），清缓存
  // 厂商内核云检查状态文件（-d 目录根，记录面板/云配置源 URL）一并清除
  try {
    for (const f of fs.readdirSync(RUNTIME)) {
      if (f === '.store.json' || (f.startsWith('.cloud_cache') && f.endsWith('.store.json')) || f.startsWith('host_scan_')) {
        try { fs.unlinkSync(path.join(RUNTIME, f)); } catch {}
      }
    }
  } catch {}
}
let hostScanWatch = null, hostScanTimer = null, startupResyncTimer = null;
function stopHostScanLogs() {
  clearInterval(hostScanTimer); hostScanTimer = null;
  clearTimeout(startupResyncTimer); startupResyncTimer = null;
  try { if (hostScanWatch) hostScanWatch.close(); } catch {}
  hostScanWatch = null;
}
function watchHostScanLogs() {
  if ((IS_WIN && isQuitting) || hostScanWatch) return;
  try {
    hostScanWatch = fs.watch(SVC_LOGDIR, (evt, name) => {
      if (name && String(name).startsWith('host_scan_')) cleanHostScanLogs();
    });
    hostScanWatch.on('error', () => { try { hostScanWatch.close(); } catch {} hostScanWatch = null; }); // 异常关闭后由轮询重建
  } catch {}
}

// SYSTEM 兜底修复脚本（repair 用）：个别安装器把服务 DACL 锁成无管理员/SYSTEM ACE 并加 SACL，
// 管理员令牌连 OpenService 都被拒（实测管理员 TakeOwnership 也失败），只有 SYSTEM 的
// SeTakeOwnershipPrivilege 能强夺所有者 → 重写 DACL → 删除服务。
// 内容全 ASCII，由提权脚本运行时以 UTF-8 BOM 落盘（PS 5.1 无 BOM 按 ANSI 解析）并注册 SYSTEM 计划任务执行
const SYSFIX_LINES = [
  "param([string]$Svc)",
  "try {",
  "  Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class SvcOwn{[StructLayout(LayoutKind.Sequential)]public struct TP{public int Count;public long Luid;public int Attr;}[DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode)]public static extern int SetNamedSecurityInfo(string n,int t,int si,IntPtr o,IntPtr g,IntPtr d,IntPtr s);[DllImport(\"kernel32.dll\")]public static extern IntPtr GetCurrentProcess();[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool OpenProcessToken(IntPtr p,uint d,out IntPtr t);[DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]public static extern bool LookupPrivilegeValue(string sys,string name,out long luid);[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool AdjustTokenPrivileges(IntPtr tok,bool all,ref TP np,uint len,IntPtr prev,IntPtr ret);public static bool EnablePriv(string name){IntPtr tok;if(!OpenProcessToken(GetCurrentProcess(),0x28,out tok))return false;long luid;if(!LookupPrivilegeValue(null,name,out luid))return false;TP tp=new TP();tp.Count=1;tp.Luid=luid;tp.Attr=2;return AdjustTokenPrivileges(tok,false,ref tp,0,IntPtr.Zero,IntPtr.Zero);}public static int TakeOwn(string svc,IntPtr owner){EnablePriv(\"SeTakeOwnershipPrivilege\");EnablePriv(\"SeRestorePrivilege\");return SetNamedSecurityInfo(svc,6,1,owner,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);}}'",
  "  $sidBA = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')",
  "  $ob = New-Object byte[] $sidBA.BinaryLength; $sidBA.GetBinaryForm($ob,0)",
  "  $ho = [Runtime.InteropServices.GCHandle]::Alloc($ob,'Pinned')",
  "  $null = [SvcOwn]::TakeOwn($Svc,$ho.AddrOfPinnedObject())",
  "  $ho.Free()",
  "  & sc.exe sdset $Svc \"D:(A;;GA;;;BA)(A;;GA;;;SY)(A;;CCLCSWRPWPDTLO;;;IU)\" *> $null",
  "  & sc.exe delete $Svc *> $null",
  "} catch {}",
  "exit 0"
];

// SCM stop 通道损坏的绕行方案：部分环境（Win11 25H2 + WinSW 实测）sc stop 永远 1061
// （事件日志 7009/7000 停止超时、wrapper.log 零 stop 记录），停止/重连每次白等 10~20s 还停不掉。
// 安装时注册两个常驻 SYSTEM 计划任务（SD 放开 AU 执行位，普通用户 schtasks /Run 免 UAC）：
//   sdkdnsCoreStop — 按路径 taskkill /T 杀 wrapper 进程树（含被 WinSW 漏杀的孤儿 core.exe，
//                    它占着控制端口会让 waitCoreDown 白等 5s）；sc stop 正常时也触发，作孤儿清扫
//   sdkdnsCoreArm  — 写回 FailureActions，恢复崩溃自重启策略（仅 install 时执行）
// FailureActions 原值取自 WinSW 安装后的注册表（restart/2000ms、失败计数 1 天清零）；
// 停止路径不再删 FailureActions：sc stop 干净停止不会触发 onfailure，删除反而削弱崩溃自愈
const SVC_FAILACT_BYTES = '128,81,1,0,1,0,0,0,1,0,0,0,1,0,0,0,20,0,0,0,1,0,0,0,208,7,0,0';
// 杀残留进程统一按“命令行含 RUNTIME 目录”过滤：wrapper/core 的 exe 都不在 RUNTIME 下
// （wrapper=RUNTIME\sdkdns-core3.exe 但内核 core.exe 在 BIN 目录，装机版是 Program Files 下），
// 旧的 ExecutablePath like 'RUNTIME\*' 永远匹配不到孤儿 core.exe → 它占着 mixed-port/控制端口导致
// waitCoreDown 白等 5s（断开卡顿元凶）；按命令行过滤既命中内核又绝不误杀内建代理（-d builtin-proxy）
function ownedProcessPrelude() {
  return require('./owned-process').buildOwnedProcessPs({ wrapperExe, coreExe, runtime: RUNTIME, configFile, mainPid: process.pid, scmBinaryPath: serviceBinPath(true) });
}
function stopTaskLines() {
  return [
    ownedProcessPrelude(),
    "Get-CimInstance Win32_Process | Where-Object { Test-OwnedProcess $_ } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
  ];
}
function armTaskLines() {
  return [
    "Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\" + SVC_ID + "' -Name FailureActions -Value ([byte[]](" + SVC_FAILACT_BYTES + ")) -Type Binary"
  ];
}
const STOP_TASK_FILE = path.join(RUNTIME, 'svc-stop-task.ps1');
const ARM_TASK_FILE = path.join(RUNTIME, 'svc-arm-task.ps1');

// 内核基础配置头：订阅内容只带 proxies/groups/rules，必须补上这些才有 API 端口和混合代理端口
// mixed-port / allow-lan 均支持用户在设置里自定义；external-controller 端口每装机随机（见 initCtrlPort）
// geodata-mode: 决定 GEOIP 规则读哪份库 —— true 走 GeoIP.dat（v2ray geodata 格式），
// 默认（false）走 MMDB 那一路。必须显式写 true：本机实测 mihomo v1.19.31 下
// `bin/Country.mmdb`（GeoIP2-Country）在 `-t` 里压根没触发 GEOIP 加载、未证可用，
// 而 `geodata-mode: true` + `bin/GeoIP.dat` 实测通过并真的命中：
//   Finished initial GeoIP rule cn => DIRECT, records: 19046
//   [TCP] --> 106.11.226.85:80 match GeoIP(cn) using DIRECT
//   [TCP] --> 1.1.1.1:80 match Match using REJECT   ← 境外对照，没被误判成国内
// 开启后 GEOSITE 仍读 GeoSite.dat（同一次实测 records: 117155 正常加载），不影响既有国内域名直连。
// 与 rules 里的 GEOIP,CN 同生同灭：库不可用时两个都不出（见 geoIpDbReady）
function baseCfg() {
  const head = ['mixed-port: ' + getMixPort(), 'allow-lan: ' + (getAllowLan() ? 'true' : 'false'), 'mode: rule', 'external-controller: 127.0.0.1:' + getCtrlPort(), 'log-level: silent'];
  if (geoIpDbReady()) head.splice(3, 0, 'geodata-mode: true');
  return head;
}

// === 用户设置持久化（settings.json，存 userData 目录） ===
const settingsFile = path.join(app.getPath('userData'), 'settings.json');
let mixPortCache = null;
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile, 'utf-8')); } catch { return {}; }
}
function saveSettings(s) {
  fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2), 'utf-8');
}
// 当前混合代理端口（SOCKS5/HTTP 共用）：读缓存 → settings.json → 默认 7890
function getMixPort() {
  if (mixPortCache != null) return mixPortCache;
  const p = parseInt(loadSettings().mixPort, 10);
  mixPortCache = (Number.isInteger(p) && p >= 1 && p <= 65535) ? p : 7890;
  return mixPortCache;
}
// 启动内核前把 config.yaml 里的 mixed-port 同步为当前设置值：
// 否则改了端口后只要 config.yaml 已存在（订阅刷过），重连仍会用旧端口
function syncMixPortToConfig(raw) {
  const want = 'mixed-port: ' + getMixPort();
  if (new RegExp('^' + want + '\\s*$', 'm').test(raw)) return raw;
  return /^mixed-port:\s*\d+\s*$/m.test(raw)
    ? raw.replace(/^mixed-port:\s*\d+\s*$/m, want)
    : want + '\n' + raw;
}

// === 控制器端口（external-controller）：每装机随机 + 持久化 ===
// 为什么不能写死 9090：那是 mihomo / Clash 全家（Clash Verge、Clash for Windows、mihomo-party）
// 以及 sing-box clash_api 的默认控制端口。本机另有其中任一个在跑时对方先绑上 9090，
// 而实测 mihomo 在控制端口被占时【不退出】：core.exe 照常跑、mixed-port 照常代理，只是控制通道全废
// ⇒ 用户看到「流量正常但节点全超时、切节点没反应、流量曲线是别人客户端的」。
// 写死端口还有第二类碰撞：我们自己撞自己——同机跑测试实例 + 正式安装版时两个实例都写 9090。
// 随机化后这两类从结构上消失；本地进程想读 /connections（= 用户访问过的所有域名）也得先猜中端口
// （只挡"顺手扫一把"的，挡不住有针对性的本地恶意软件：扫端口 + 读 /version 指纹仍能认出来，别高估）。
// 与 mixed-port 的区别：mixed-port 是用户可见可改的数据面端口（浏览器、局域网共享都要用它），
// 必须稳定可预期；控制器端口纯内部，随机化没有任何用户可见代价。
const CTRL_PORT_MIN = 20000, CTRL_PORT_MAX = 60000;
// 旧默认端口：mihomo / Clash 全家与 sing-box clash_api 的默认 external-controller 值。
// 首次迁移的探测、以及"存量装机还留在旧端口"的自愈判据都以它为基准
const CTRL_PORT_LEGACY = 9090;
let ctrlPortCache = null;
function getCtrlPort() {
  if (ctrlPortCache != null) return ctrlPortCache;
  const p = parseInt(loadSettings().ctrlPort, 10);
  ctrlPortCache = (Number.isInteger(p) && p >= 1 && p <= 65535) ? p : CTRL_PORT_LEGACY;
  return ctrlPortCache;
}
// 端口能不能绑：真的 listen 一次才算数（解析 netstat 输出既慢又会漏掉其他用户的进程）。
// 只在 listening 分支 close：listen 失败时没有句柄可关，多调一次 close 只会制造无用错误
function portFree(port) {
  return new Promise(res => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => { try { srv.close(() => res(true)); } catch { res(true); } });
    try { srv.listen(port, '127.0.0.1'); } catch { res(false); }
  });
}
async function pickFreeCtrlPort() {
  const avoid = [getMixPort(), 7999]; // 自己的数据面端口与内建代理端口
  for (let i = 0; i < 40; i++) {
    const p = CTRL_PORT_MIN + Math.floor(Math.random() * (CTRL_PORT_MAX - CTRL_PORT_MIN + 1));
    if (avoid.includes(p)) continue;
    if (await portFree(p)) return p;
  }
  return CTRL_PORT_LEGACY; // 连挑 40 次都没空闲口（几乎不可能）：退回旧默认值，保功能优先
}
// 定下本次运行的控制器端口并改写 CTRL。必须在任何内核交互之前 await 完成（app ready 里第一件事）。
// 首次迁移（settings 里还没有 ctrlPort）的取舍：
//   本机此刻正跑着我们自己的内核（服务 RUNNING 且旧默认端口上应答的是 ours/shell）⇒ 沿用 9090，
//     升级那一下不打断用户正在用的连接；
//   否则（全新安装 / 服务没跑 / 9090 被别的代理软件占着）⇒ 挑一个随机空闲端口并持久化。
// 迁移后若 9090 上还躺着一个我们够不着的内核（那种情况下它的控制通道本来就是废的），不主动去停它：
// 数据面还在正常代理，停了反而让用户立刻断网；下次「断开 → 连接」自然换到新端口上。
// 已持久化端口的两条自愈，都只在【Windows 且服务未 RUNNING】时执行 —— 服务在跑就是我们自己的内核
// 正绑着这个端口，此时 portFree 必然为假，改端口还会打断用户在用的连接：
//   ① 值仍等于旧默认 9090 ⇒ 这台机器是「在连接状态下升级」的（那一次为不打断连接沿用了 9090）。
//      不趁没连接时换掉，端口随机化对存量装机就永远不生效；
//   ② 端口已被别的程序占着 ⇒ 换掉。不换的后果是客户端一直连不上自己的内核，而界面只会提示
//      「请先关闭其他代理软件」——用户在一个随机端口上根本不知道该关谁。
async function initCtrlPort() {
  const s = loadSettings();
  const saved = parseInt(s.ctrlPort, 10);
  let changed = false;
  if (Number.isInteger(saved) && saved >= 1 && saved <= 65535) {
    ctrlPortCache = saved;
    if (IS_WIN && serviceState() !== 'RUNNING') {
      let why = '';
      if (saved === CTRL_PORT_LEGACY) why = '仍是旧默认端口';
      else if (!await portFree(saved)) why = '已被别的程序占用';
      if (why) {
        const np = await pickFreeCtrlPort();
        if (np !== saved) {
          console.warn('[控制器] 端口自愈（' + why + '）：' + saved + ' -> ' + np);
          ctrlPortCache = np;
          s.ctrlPort = np;
          changed = true;
        }
      }
    }
  } else {
    let port = 0;
    try {
      if (IS_WIN && serviceState() === 'RUNNING') {
        const legacy = await probeOwnershipAt(CTRL_PORT_LEGACY);
        // 沿用旧端口还要避开用户自己设过的混合代理端口（有人把 mixed-port 填成 9090 的话，
        // 两个监听会互相踩，宁可这种情况直接换随机端口）
        if ((legacy === 'ours' || legacy === 'shell') && getMixPort() !== CTRL_PORT_LEGACY) port = CTRL_PORT_LEGACY;
      }
    } catch {}
    if (!port) port = await pickFreeCtrlPort();
    ctrlPortCache = port;
    s.ctrlPort = port;
    changed = true;
    console.log('[控制器] 首次分配控制端口并写入 settings.json:', port);
  }
  if (changed) {
    try { saveSettings(s); } catch (e) { console.error('[控制器] 端口持久化失败:', e.message); }
    // 端口变了，磁盘上那份「引导壳」里的 external-controller 还是旧值。WinSW 的 -f 只读它：
    // 内核被 SCM 单独拉起时会绑到旧端口，而客户端在新端口上探 ⇒ 判 down，看门狗也救不了
    // （repushIfShell 只在归属为 shell 时动手，down 直接跳过）⇒ 用户断网到自己重启客户端为止。
    // ⚠️ 只在确认磁盘上就是引导壳时才重写：safeStorage 降级模式下 config.yaml 是含真实节点的完整明文，
    // 把它覆写成壳等于毁掉用户配置
    try {
      if (fs.existsSync(configFile)) {
        const txt = fs.readFileSync(configFile, 'utf-8');
        if (isBootstrapShell(txt)) { writeBootstrapYaml(); console.log('[控制器] 引导壳 external-controller 已同步为新端口'); }
      }
    } catch (e) { console.error('[控制器] 引导壳端口同步失败:', e.message); }
  }
  CTRL = 'http://127.0.0.1:' + ctrlPortCache;
  return ctrlPortCache;
}
// 启动内核前把配置里的 external-controller 同步为当前端口。这一步不能省：
// config.enc 里存的是【完整配置】，其中带着老版本写死的 127.0.0.1:9090，而"缺基础配置头才补回"的
// 修复判据只检查【有没有这个键】、不看端口值 ⇒ 老用户升级后仍会用 9090，新老车队分裂，随机化等于没做
function syncCtrlPortToConfig(raw) {
  const want = 'external-controller: 127.0.0.1:' + getCtrlPort();
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp('^' + esc(want) + '\\s*$', 'm').test(raw)) return raw;
  return /^external-controller:\s*\S+\s*$/m.test(raw)
    ? raw.replace(/^external-controller:\s*\S+\s*$/m, want)
    : want + '\n' + raw;
}

// === 局域网共享代理（allow-lan） ===
function getAllowLan() { return loadSettings().allowLan === true; }
// 把 config.yaml 里的 allow-lan 同步为当前设置值（与 mixed-port 同样的兜底逻辑）
function syncAllowLanToConfig(raw) {
  const want = 'allow-lan: ' + (getAllowLan() ? 'true' : 'false');
  if (new RegExp('^' + want + '\\s*$', 'm').test(raw)) return raw;
  return /^allow-lan:\s*(true|false)\s*$/m.test(raw)
    ? raw.replace(/^allow-lan:\s*(true|false)\s*$/m, want)
    : want + '\n' + raw;
}
// 取本机局域网 IPv4 地址（给其他设备填代理用）；取不到时回环兜底
function lanIp() {
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const it of ifs[name] || []) {
        if (it.family === 'IPv4' && !it.internal) return it.address;
      }
    }
  } catch {}
  return '127.0.0.1';
}

let delayTest = null; // 正在进行的批量测速控制对象 { cancelled }；测速会临时占用内核
let userCore = false; // 用户连接持有的内核标记：测速收尾时据此避免误停用户内核
let curTun = false;   // 当前内核 TUN 状态：模式切换热重载配置时据此保留 tun 段
function startCore(tun, opts = {}) {
  return coreLifecycle.start(ctx => coreContext.run(opts.assertConnection ? { ...ctx, assertConnection: opts.assertConnection } : ctx, async () => {
    if (opts.captureLease) opts.captureLease(ctx.lease);
    await startCoreOperation(tun, opts);
    ctx.assertCurrent();
    return ctx.lease;
  }), { temporary: !!opts.temp });
}
async function startCoreOperation(tun, opts = {}) {
  const id = opts.temp ? null : observe('begin', 'connect');
  if (!opts.temp) pendingConnectTrace = null;
  let phase = 'prepare';
  const mark = value => { phase = value; if (id) observe('stage', id, value); };
  try {
    await startCoreObserved(tun, opts, mark);
    // The renderer sets/clears the system proxy immediately after start-core.
    // Keep only this unfinished generation eligible for that final step.
    if (id && observe('snapshot')?.latest?.id === id) pendingConnectTrace = id;
  } catch (err) {
    const fallback = { geosite: 'config', service_check: 'service', config_build: 'config', service_install: 'service', core_start: 'service', controller_ready: 'controller', config_inject: 'config', tun: 'tun' }[phase] || 'unknown';
    if (id) observe('finish', id, 'failed', operationCategory(err, fallback));
    throw err;
  }
}
async function startCoreObserved(tun, opts, mark) {
  assertNotQuitting();
  // 非 Windows：主内核托管（WinSW 服务 / TUN / 系统代理）属移植说明阶段 2，尚未实现。
  // 明确抛错让渲染层看到人话，而不是走到 sc.exe/winsw.exe 缺失后报"缺少服务组件"
  if (!IS_WIN) throw new Error('当前平台的主内核托管尚未实现（macOS 阶段 2）');
  await waitExternalTasks();
  assertNotQuitting();
  mark('geosite');
  ensureRuntimeGeoSite(); // 预检失败不停止现有服务、不安装、不启动
  if (delayTest) {
    // 已选节点直接连接：只通知中止后台测速、不等待其收尾——连接无需等测速完成；
    // 临时内核由下方 sc stop 直接回收，测速收尾见 userCore 标记会跳过停内核
    delayTest.cancelled = true;
  }
  if (!opts.temp) userCore = true;
  if (!opts.temp) curTun = !!tun; // 记录用户连接的 TUN 状态（测速临时内核不改变它）
  // 测速专用调用（allowInstall=false）：服务未安装时不弹 UAC，直接抛错让上层降级为 TCP 估算
  mark('service_check');
  if (!serviceState() && opts.allowInstall === false) throw new Error('内核服务未安装');
  // 服务非 STOPPED 一律先停：包括正常运行（重载 config）和“假死”（wrapper 在跑但内核已崩溃，
  // 此时直接 sc start 会报 1056 已运行）。必须阻塞等到真停下：后续 ensureServiceInstalled 可能要
  // 覆盖 wrapper exe，wrapper 进程还在跑会 EBUSY（测速临时内核走 fast 路径，不碰 wrapper）
  const st0 = serviceState();
  if (st0 && st0 !== 'STOPPED') {
    if (opts.temp) await stopServiceFast();
    else { await stopServiceFast(); await waitServiceStopped(); }
  }
  assertNotQuitting();
  // 进阶设置"重新连接后生效"：用本地缓存的订阅原文重建 config（落地跳/dialer-proxy/规则集/自定义规则），无需重拉订阅
  // 配置静态加密：全部重建/修复/同步在内存完成，最后一次性加密落盘（明文不落盘）
  mark('config_build');
  let cfg = null;
  try {
    const subRaw = await readSubRaw(); // 解密订阅原文缓存（首次自动迁移旧版明文）
    assertNotQuitting();
    if (subRaw) cfg = buildConfigFromSub(subRaw);
  } catch (e) { if (coreCancelled(e)) throw e; console.warn('[配置] 进阶重建失败，沿用现有配置:', e.message); }
  if (cfg == null) cfg = await readConfigYaml(); // 无订阅缓存时沿用现有配置（首次自动把旧版 enc 迁移为明文）
  assertNotQuitting();
  if (cfg == null) cfg = baseCfg().join('\n') + '\n';
  if (!/external-controller:/.test(cfg)) {
    // 兼容修复：旧版订阅写入丢失了基础配置头（内核会因没有 API 端口而无法就绪），自动补回
    console.warn('[配置] 检测到配置缺基础配置头，自动补回');
    cfg = baseCfg().join('\n') + '\n' + cfg;
  }
  cfg = syncMixPortToConfig(cfg); // 把 mixed-port 同步为用户设置的端口（订阅刷新会重写回旧值，这里每次启动兜底）
  cfg = syncAllowLanToConfig(cfg); // allow-lan 同理
  cfg = syncCtrlPortToConfig(cfg); // 控制器端口同理：老版本缓存里写死的 9090 必须改成本机持久化的随机端口
  cfg = applyTunCfg(cfg, !!tun);
  await writeConfigYaml(cfg);
  assertNotQuitting();
  // 服务定义 + 解密启动脚本每次启动前刷新（wrapper 在服务启动时读 xml，变更无需重装服务）
  writeServiceXml();
  // SYSTEM 计划任务脚本同步刷新（任务本体指向固定文件路径，改文件即生效，无需重建任务）
  try { fs.writeFileSync(STOP_TASK_FILE, '\ufeff' + taskDispatcher('sdkdnsCoreStop').join('\r\n'), 'utf-8'); } catch {}
  try { fs.writeFileSync(ARM_TASK_FILE, '\ufeff' + taskDispatcher('sdkdnsCoreArm').join('\r\n'), 'utf-8'); } catch {}
  ensureGeo(); // 内核 -d 改指 RUNTIME，地理库首次自复制
  assertNotQuitting();
  mark('service_install');
  await ensureServiceInstalled(); // 首次弹 UAC，已装则静默通过
  assertNotQuitting();
  mark('core_start');
  try {
    execFileSync('sc.exe', ['start', SVC_ID], { windowsHide: true }); // sdset 已授权当前用户，免 UAC
  } catch (e) {
    // sc.exe 的错误信息输出在 stdout，只读 stderr 会得到空消息
    const detail = [e.stdout, e.stderr].map(b => b && b.toString().trim()).filter(Boolean).join(' ').trim();
    console.error('[服务] sc start 失败:', detail || e.message, '当前状态:', serviceState());
    if (/1056|1061/.test(detail)) {
      if (/1056/.test(detail)) {
        // 1056 服务还在跑（install 自启实例未停净/上次残留）：先快速停止（sc stop 坏了自动走计划任务），
        // 全程免 UAC；重启仍失败才降级提权强杀
        console.warn('[服务] 服务仍在运行，停止后重启');
        await stopServiceFast();
      } else {
        // 1061 挂死不接受控制：只能提权一次强杀 wrapper/内核进程树
        console.warn('[服务] 检测到挂死服务，提权强杀后重试');
        await forceKillStuckService();
        await waitExternalTasks();
        assertNotQuitting();
        await waitServiceStopped();
      }
      // 杀 wrapper/停服务后 SCM 的 onfailure restart 可能已把服务自动拉起：
      // 已回到 RUNNING 就直接复用，再 sc start 只会撞 1056 形成"停止→拉起→再停"死循环
      assertNotQuitting();
      if (serviceState() === 'RUNNING') {
        console.warn('[服务] 服务已自动恢复运行，跳过 sc start 直接复用');
      } else {
        try {
          execFileSync('sc.exe', ['start', SVC_ID], { windowsHide: true });
        } catch (e2) {
          // 兜底：普通停止没生效（进程握句柄）时提权强杀一次再试
          await forceKillStuckService();
          await waitExternalTasks();
          assertNotQuitting();
          await waitServiceStopped();
          assertNotQuitting();
          if (serviceState() !== 'RUNNING') {
            try {
              execFileSync('sc.exe', ['start', SVC_ID], { windowsHide: true });
            } catch (e3) {
              const d3 = [e3.stdout, e3.stderr].map(b => b && b.toString().trim()).filter(Boolean).join(' ').trim();
              throw new Error(scStartMissingBinMsg(d3) || '启动内核服务失败（重试后仍失败）: ' + (d3 || e3.message));
            }
          }
        }
      }
    } else {
      throw new Error(scStartMissingBinMsg(detail) || '启动内核服务失败: ' + (detail || e.message));
    }
  }
  try {
    mark('controller_ready');
    await waitReady();
    assertNotQuitting();
    // 内核是从「引导壳」起来的（proxies 为空）：把内存里的完整配置注入进去，磁盘上始终不出现节点凭据。
    // 必须排在 TUN 处理之前——force 重载会重建监听与 tun 段，顺序反了会把刚建好的虚拟网卡冲掉。
    // 注入失败＝内核拿到的是空壳（表现为「已连接但上不了网」），必须报错并停服务，不能让用户带病使用；
    // 真正的失败原因（HTTP 状态 + mihomo 原始报错）已由 injectRuntimeConfig 落进 client.log
    mark('config_inject');
    if (!await injectRuntimeConfig(cfg, true)) {
      throw new Error('内核配置注入失败' + (lastCfgInjectErr ? '：' + lastCfgInjectErr : '，详情见客户端日志'));
    }
    assertNotQuitting();
    // 兜底停止会清掉 FailureActions（防杀进程后被 onfailure 复活）；服务就绪后恢复 restart 自重启策略
    await runCoreTask('sdkdnsCoreArm', ARM_TASK_FILE, armTaskLines());
    assertNotQuitting();
    if (tun) {
      mark('tun');
      // 双保险：core 就绪后用 PATCH 强制启用 TUN（防止 config.yaml 的 tun 块被订阅刷新等覆盖而未加载）
      const pr = await apiPatch('/configs', { tun: TUN_CFG });
      console.log('[TUN] PATCH 启用请求状态:', pr.status, pr.body || '');
      // 等虚拟网卡创建，随后验证 TUN 是否真的生效
      await new Promise(r => setTimeout(r, 1500));
      assertNotQuitting();
      const c = await apiGet('/configs');
      assertNotQuitting();
      const cj = JSON.parse(c.body);
      const tunOn = !!(cj.tun && cj.tun.enable);
      console.log('[TUN] 当前 tun.enable =', tunOn);
      // 日志真名是 <SVC_ID>.out.log（mihomo stdout，wintun 相关报错在这里）与 .wrapper.log（WinSW）。
      // 旧提示写的 winsw.err.log 这个文件根本不存在，用户按它去找永远扑空
      if (!tunOn) throw new Error('TUN 虚拟网卡创建失败，请查看服务日志 ' + path.join(SVC_LOGDIR, SVC_ID + '.out.log'));
    }
  } catch (e) {
    if (coreCancelled(e)) throw e;
    assertNotQuitting();
    try { await stopServiceFast(); } catch (stopErr) { if (coreCancelled(stopErr)) throw stopErr; }
    throw e;
  }
  // 内核已就绪、配置已注入：武装壳状态看门狗。此后内核若崩溃被 WinSW onfailure 自重启
  // （重生时只会读到引导壳 ⇒ 全流量被 MATCH,REJECT 拒掉），由看门狗补推恢复，
  // 不再依赖用户自己想到重启客户端
  assertNotQuitting();
  startShellWatch();
}

// 运行时 PATCH 启用 TUN 的配置（与 config.yaml 的 tun 块一致）
const TUN_CFG = {
  enable: true,
  stack: 'gvisor',
  device: 'mihomo',
  'auto-route': true,
  'auto-detect-interface': true,
  // mtu 与 applyTunCfg 同一口径：不写则 sing-tun 把 NLMTU 设成 0（等于没设），wintun 网卡停在默认 9000，
  // 而真实出口只有 1500。实测写 1500 ⇒ NlMtu 立刻变 1500，连通性与 UDP 均无副作用。详见 applyTunCfg 处注释
  mtu: 1500,
  'dns-hijack': ['any:53']
};

// 生成服务定义：WinSW 直接托管 core.exe，`-f` 读的是不含节点信息的「引导壳」config.yaml，
// 真实配置由客户端在内核就绪后经 PUT /configs {payload} 注入（见 injectRuntimeConfig）；
// 崩溃自重启由 WinSW onfailure restart 负责——此时内核只会拿到引导壳，由 resyncRunningCore 补推。
// 手动启动不随开机自启
function writeServiceXml() {
  try { fs.unlinkSync(path.join(RUNTIME, 'svc-run.ps1')); } catch {} // 旧版解密启动脚本残留，清理
  try { fs.unlinkSync(path.join(RUNTIME, 'svc-stop.ps1')); } catch {} // 实验方案残留：stopexecutable 会触发 onfailure restart 死循环，已弃用
  // 停止机制说明：WinSW 默认 ProcessKill（TerminateProcess）实测有效（wrapper.log "Process xxx canceled"）。
  // 切勿配置 stopexecutable：powershell 冷启动 ~3s 会让停止超过 SCM 等待窗口，wrapper 被杀后
  // onfailure=restart 把服务立刻拉起，形成"停不掉"死循环。stoptimeout 保持短值即可
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<service>',
    '  <id>' + SVC_ID + '</id>',
    '  <name>sdkdns Core Service</name>',
    '  <description>sdkdns 代理内核服务（WinSW 托管）</description>',
    '  <executable>' + coreExe + '</executable>',
    '  <arguments>-d "' + RUNTIME + '" -f "' + configFile + '"</arguments>',
    '  <workingdirectory>' + RUNTIME + '</workingdirectory>',
    '  <startmode>Manual</startmode>',
    '  <stoptimeout>1sec</stoptimeout>',
    '  <log mode="append"><logpath>' + SVC_LOGDIR + '</logpath></log>',
    '  <onfailure action="restart" delay="2 sec" />',
    '</service>'
  ].join('\r\n');
  fs.writeFileSync(svcXml, xml, 'utf-8');
}

// 查询服务状态：返回 STOPPED/START_PENDING/RUNNING 等；未安装返回 null
function serviceState() {
  if (IS_WIN && isQuitting) return 'UNKNOWN';
  try {
    const out = execFileSync('sc.exe', ['query', SVC_ID], { windowsHide: true, timeout: 1500 }).toString();
    const m = out.match(/STATE\s+:\s+\d+\s+(\w+)/);
    return m ? m[1] : 'UNKNOWN';
  } catch (err) {
    const detail = [err.stdout, err.stderr].filter(Boolean).join(' ');
    return /\b1060\b/.test(detail) ? null : 'UNKNOWN';
  }
}

// 查询服务注册的 wrapper 路径（sc qc）：数据目录迁移后旧注册路径失效，需比对触发重装。
// sc qc 输出行尾带 \r 且路径含引号：必须先 trim 再剔引号（顺序不能反，否则尾引号剔不掉致误判 repair）
function serviceBinPath(raw = false) {
  if (IS_WIN && isQuitting) return '';
  try {
    const out = execFileSync('sc.exe', ['qc', SVC_ID], { windowsHide: true, timeout: 1500 }).toString();
    const m = out.match(/BINARY_PATH_NAME\s*:\s*(.+)$/m);
    return m ? (raw ? m[1].trim() : m[1].trim().replace(/^"|"$/g, '')) : '';
  } catch { return ''; }
}

// 从服务安装结果文件内容中提炼可读真因，避免把整段 log 塞进弹窗、也避免只报笼统的“服务安装失败”。
// 结果文件结构：第 1 行 token、第 2 行 OK/FAIL、其后为提权脚本累积的 $log（elevated=、winsw install
// 原始输出、install attempt rc、sc sdset 结果、异常信息等）。这里只挑诊断价值高的行拼接并截断。
function svcInstallReason(raw) {
  try {
    const lines = String(raw).split(/\r?\n/).slice(2).map(s => s.trim()).filter(Boolean);
    if (!lines.length) return '';
    // elevated=False 最能解释后续一切权限失败，单独置顶并加注解
    const notAdmin = lines.find(l => /^elevated=False/i.test(l));
    // 高信号行：权限/拒绝访问、winsw 退出码与原始报错、install 重试、sdset、异常、服务已存在/删除挂起、错误码
    const KEY = /(elevated=|install attempt|rc=|sdset|拒绝访问|访问被拒绝|Access is denied|Access denied|already exists|已存在|标记为删除|marked for deletion|挂起|Exception|错误|error|fail|失败|0x[0-9a-fA-F]{6,})/i;
    let picked = lines.filter(l => l !== notAdmin && KEY.test(l));
    if (!picked.length) picked = lines.slice(-3).filter(l => l !== notAdmin); // 无关键行则取末尾 3 行兜底
    if (notAdmin) picked.unshift('提权脚本未以管理员身份运行(elevated=False)，后续权限操作必然失败');
    let reason = picked.join(' | ');
    if (reason.length > 320) reason = reason.slice(0, 320) + '…';
    return reason;
  } catch { return ''; }
}

// 内核起不来时从服务日志提炼可读真因（waitReady 超时用）。
// ⚠️ 文件名是 <SVC_ID>.wrapper.log（WinSW 启动器）/ .out.log（mihomo stdout）/ .err.log。
//    旧代码提示用户去看 winsw.err.log —— 本机 runtime/log 下实证不存在该文件，按它找永远扑空。
// ⚠️ mihomo 是 logrus 文本格式（time="…" level=… msg="…"）。out.log 里 level=error 的常规条目
//    会带节点名，而节点名内嵌流媒体账号凭据、client.log 又是报障时用户会被要求上传的文件，
//    故这里只采信 level=fatal / panic（内核启动即退，早于任何代理行为，不含节点名），
//    且只回传"类别 + 短摘要"，绝不整行原样搬进日志。
const CORE_LOG_TAIL_BYTES = 16 * 1024;

// 只读尾部：日志是 append 模式且可能上百 KB，整读没必要
function readLogTail(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const sz = fs.fstatSync(fd).size;
      if (!sz) return '';
      const len = Math.min(sz, CORE_LOG_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, sz - len);
      return buf.toString('utf8');
    } finally { try { fs.closeSync(fd); } catch {} }
  } catch { return ''; }
}

// 压空白 + 截断（wrapper 日志只有路径与 WinSW 自身文案，无凭据，可原样保留）
function brief(s, max = 140) {
  return String(s).replace(/\s+/g, ' ').trim().slice(0, max);
}

// 从 logrus 行里取 msg="…" 的值；再抹掉 name 的取值（节点名的主要载体）
function coreMsgOf(line) {
  const m = String(line).match(/\bmsg="([\s\S]*?)"\s*$/);
  const s = m ? m[1] : String(line);
  return brief(s.replace(/(\bname\s*[:=]\s*)\S+/gi, '$1…'), 140);
}

function coreStartFailureReason() {
  const wtxt = readLogTail(path.join(SVC_LOGDIR, SVC_ID + '.wrapper.log'));
  const otxt = readLogTail(path.join(SVC_LOGDIR, SVC_ID + '.out.log')) + '\n' +
               readLogTail(path.join(SVC_LOGDIR, SVC_ID + '.err.log'));
  // WinSW 追加写：只认最后一个 "Starting" 之后的段落 = 本次启动尝试，避免读到上一轮的历史
  const wi = wtxt.lastIndexOf('- Starting ');
  const wseg = wi >= 0 ? wtxt.slice(wi) : wtxt;

  // ① 内核程序压根没被拉起来（杀软拦截/隔离最常见）：wrapper 侧证据
  const wfail = wseg.match(/.*(Win32Exception|拒绝访问|Access is denied|Access denied|cannot find the file|系统找不到|由于找不到指定的文件|marked for deletion|标记为删除).*/i);
  if (wfail) {
    return {
      reason: '内核程序被安全软件拦截或删除，请把安装目录和 %AppData%\\SDKDNS 加入信任后重装客户端',
      detail: 'wrapper: ' + brief(wfail[0])
    };
  }
  if (/- Starting /.test(wseg) && !/Started process/.test(wseg)) {
    return { reason: '内核服务未能拉起内核程序，请检查安全软件后重装客户端', detail: 'wrapper: Starting 之后没有 Started process' };
  }

  // ② 内核自己启动即退：只取 fatal / panic
  const flines = otxt.split(/\r?\n/).filter(l => /level=fatal/i.test(l) || /^\s*panic:/i.test(l) || /goroutine \d+ \[running\]/.test(l));
  const fl = flines[flines.length - 1] || '';
  if (fl) {
    const CLASSES = [
      { re: /(address already in use|Only one usage of each socket address|bind:|wsabind)/i,
        reason: '端口被本机其他代理软件占用，请先退出 Clash / v2rayN 等同类程序再连接' },
      { re: /(Can'?t find MMDB|GeoIP|GeoSite|ASN\.mmdb|Country\.mmdb|\.mmdb)/i,
        reason: '加速规则数据库缺失或损坏，请重新安装客户端' },
      { re: /(Parse config error|yaml:|unmarshal|invalid configuration|field \S+ not found)/i,
        reason: '内核配置有误，请在设置里重新拉取订阅后再连接' }
    ];
    for (const c of CLASSES) {
      if (c.re.test(fl)) return { reason: c.reason, detail: 'core fatal: ' + coreMsgOf(fl) };
    }
    return { reason: '内核启动后立即退出，请重新连接；若仍失败请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者', detail: 'core fatal: ' + coreMsgOf(fl) };
  }

  if (!wtxt && !otxt.trim()) {
    return { reason: '内核未就绪，且没有留下任何服务日志（服务可能没有真正启动）', detail: 'no logs under ' + SVC_LOGDIR };
  }
  return { reason: '内核未就绪，请重新连接；若仍失败请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者', detail: 'unclassified' };
}

// ── W4：repair 无限 UAC 循环断路 ────────────────────────────────────────────
// ensureServiceInstalled 的 repair 判据里有一条 !fs.existsSync(wrapperExe)。安全软件把
// runtime\<SVC_ID>.exe 当可疑程序隔离掉时，这一条在「每次安装成功之后」都会重新为真，于是形成
//   点连接 → UAC 弹窗 → 装好 → 又被隔离 → 再点连接 → 又弹 UAC → …
// 的死循环，且每轮都以「启动失败」收场。用户报障原话「每次打开点连接都跳出安装 Windows PowerShell
// 然后显示启动失败」正是这个。对被反复隔离的文件重装毫无意义，必须断路并直接点名真因。
//
// 判据：记下「最近一次安装成功」的时间戳；若服务已注册、wrapper 却又不在了，且成功记录仍在判定
// 窗口内 → 说明是装好之后被删的，不是从没装过。本次运行内累计命中 SVC_REDELETE_MAX 次即断路。
//
// 计数【只存内存】：进程重启自然归零，正好是「在杀软里加完信任」的用户明确的重试入口，不会把人
// 永久锁死在断路状态；也避免状态文件只读时计数推不动反而卡死。成功时间戳则两处都记（内存 + 落盘），
// 落盘那份让用户「反复重启客户端硬试」时每次少弹一次 UAC。
// 状态文件放 userData 根目录而不是 RUNTIME——杀软盯的正是 RUNTIME，放里面会跟着一起被清掉。
// 内容只有一个时间戳，无任何凭据。
const SVC_STATE_FILE = path.join(app.getPath('userData'), 'svc-install-state.json');
const SVC_REDELETE_WINDOW_MS = 30 * 60 * 1000; // 「装好后又消失」的判定窗口
const SVC_REDELETE_MAX = 2;                    // 本次运行内命中这么多次就断路，不再弹 UAC
let memLastInstallOk = 0;                      // 落盘失败时的兜底（userData 只读/被占用）
let memRedelete = 0;                           // 只存内存，重启归零

function svcStateRead() {
  try {
    const o = JSON.parse(fs.readFileSync(SVC_STATE_FILE, 'utf-8'));
    return (o && typeof o === 'object') ? o : {};
  } catch { return {}; } // 文件不存在/损坏：当作没有历史记录，走原有的宽松路径
}

function svcStateWrite(patch) {
  try {
    const next = Object.assign(svcStateRead(), patch);
    fs.writeFileSync(SVC_STATE_FILE, JSON.stringify(next), 'utf-8');
    return next;
  } catch (e) { console.warn('[服务] 安装状态记录失败（不影响功能，内存态兜底）:', e.message); return null; }
}

// 安装成功后调用：内存 + 落盘各记一份时间戳
function svcMarkInstallOk() {
  memLastInstallOk = Date.now();
  svcStateWrite({ lastInstallOk: memLastInstallOk });
}

// 判定被安全软件反复删除时给用户的话：点名真因 + 可执行动作（加信任 → 重启客户端重试 → 反馈日志）
function svcRedeleteError(n, agoSec) {
  return new Error('内核服务组件被安全软件反复删除（安装成功后约 ' + agoSec + ' 秒即消失，本次运行已累计 ' + n + ' 次）：' +
    '请把客户端安装目录和 %AppData%\\SDKDNS 加入杀毒软件/安全管家的信任区，然后【重启客户端】再点连接。' +
    '若确认没有安装任何安全软件，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者');
}

// 断路闸门：服务已注册但 wrapper 又消失时，判断是否属于「装好之后被反复删除」。
// 达到上限返回 Error（调用方直接 rej，一次 UAC 都不弹）；未达上限或判据不成立返回 null 放行本次修复。
function svcRedeleteGate() {
  // 取内存与落盘里较新的成功记录：落盘写不进去时内存态仍能保证「单次运行内 UAC 有上限」
  const lastOk = Math.max(Number(svcStateRead().lastInstallOk) || 0, memLastInstallOk);
  if (!lastOk) return null; // 没有成功记录 = 属于「从没装过」，正常安装/修复
  const ago = Date.now() - lastOk; // 时钟回拨时为负，展示取绝对值，判定上仍算「窗口内」
  if (ago >= SVC_REDELETE_WINDOW_MS) return null; // 成功记录太久远（用户自己清过目录/换过机器），正常修复
  const n = ++memRedelete;
  const agoSec = Math.max(1, Math.round(Math.abs(ago) / 1000));
  console.error('[服务] 安装成功 ' + agoSec + 's 后 wrapper 再次消失（本次运行第 ' + n + ' 次，上限 ' + SVC_REDELETE_MAX + '），判定为安全软件反复隔离');
  // 达上限：不再弹 UAC 重装（装了必然又被删，只是白骚扰用户），直接报真因和处置动作
  return n >= SVC_REDELETE_MAX ? svcRedeleteError(n, agoSec) : null;
}

// sc start 失败里「服务二进制不存在」的专用判读：命中就返回可直接给用户看的话，否则返回 null
// 让调用方沿用自己的通用文案。startCore 里两处 sc start 抛错共用（函数声明已提升，可在定义处之前调用）。
// 错误 2 = 服务注册指向的可执行文件不在了：能走到 sc start 说明 install 报过成功，
// 之后文件又被删，绝大多数是安全软件在安装完成后补了一次隔离扫描
function scStartMissingBinMsg(detail) {
  const d = String(detail || '');
  if (!/系统找不到指定的文件|cannot find the file|StartService\s*(失败|FAILED)\s*2\b/i.test(d)) return null;
  console.error('[服务] sc start 报服务程序不存在，疑似被安全软件删除:', d.slice(0, 200));
  return '内核服务程序已不存在（很可能被安全软件删除）：请把客户端安装目录和 %AppData%\\SDKDNS 加入杀毒软件信任区后重新点连接；' +
    '若确认没有安装任何安全软件，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者';
}

// 提权安装失败的分类（2026-11-02 用户报障「启动失败：需要管理员授权才能安装内核服务」后补）。
// 原来 5 种成因共用一句笼统文案，而真正能定性的原始错误只进了 client.log ⇒ 每次报障都要来回要日志。
// 现在按原始错误归类后各给一句「用户自己能走下一步」的话；归类结果同时进诊断的 elev_err（只回枚举，
// 不回原始报文与路径）。**只改文案与诊断字段，不碰安装流程、不碰停止路径**（停止路径历史上极易触发
// WinSW onfailure 死循环）。判据按命中优先级排：取消串里也可能带 elevation 字样，故 cancelled 优先。
let lastElevErr = 'none'; // 本次运行内最近一次提权失败的归类（重启即清；不落盘、不含路径与凭据）
let elevTries = 0;        // 本次运行内弹过几次 UAC（与 W4 的 memRedelete 各管一件事：那个只管"装好后又被删"）
// 只做归类（安装与强杀两条提权路径共用）：判据按命中优先级排 —— 取消串里也可能带 elevation 字样，故 cancelled 优先
function elevFailCat(err) {
  const m = String((err && (err.message || err)) || '');
  if (/canceled by the user|cancelled by the user|操作已被用户取消|操作被用户取消|用户已拒绝|1223|0x800704c7/i.test(m)) return 'cancelled';
  if (/cannot find the (file|path)|找不到.{0,6}(文件|路径)|路径不存在/i.test(m)) return 'script_missing';
  if (/access is denied|access denied|拒绝访问/i.test(m)) return 'access_denied';
  if (/requires elevation|需要提升|提升权限|elevat/i.test(m)) return 'policy_no_prompt';
  return 'other';
}
function elevFailOf(err) {
  const cat = elevFailCat(err);
  lastElevErr = cat;
  console.error('[服务] 提权安装失败 cat=' + cat + ': ' + String((err && err.message) || err).slice(0, 300));
  const COPY = {
    // 最常见：UAC 弹窗点了「否」或直接关掉（Windows 抛 1223，PowerShell 非零退出）
    cancelled: '刚才的「用户账户控制」授权被取消了（点了「否」或关掉了窗口）：请重新点连接，并在弹窗里点「是」。' +
      '那个窗口标题是「Windows PowerShell」，但是本软件在安装内核服务，不是在装 PowerShell',
    // 提权前脚本就没了：%TEMP% 下的 sdkdns-svc-launch/install.ps1 被隔离
    script_missing: '安装脚本在提权之前就被删掉了，基本可以确定是杀毒软件/安全管家拦的：' +
      '请把客户端安装目录和 %AppData%\\SDKDNS 加入信任区后重新点连接；' +
      '若确认没有安装任何安全软件，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者',
    access_denied: '系统拒绝了提权请求（权限不足或被安全软件拦下）：请右键程序图标选「以管理员身份运行」后再点连接，' +
      '并把客户端安装目录与 %AppData%\\SDKDNS 加入安全软件信任区',
    // 组策略把 UAC 设成「不提示，直接拒绝」：用户会坚称"从来没弹过窗"
    policy_no_prompt: '这台机器的系统策略不允许弹出提权窗口（常见于公司电脑/域策略）：' +
      '请右键程序图标选「以管理员身份运行」后再点连接；若仍不行，需要请 IT 放开 UAC 提权，或由管理员执行一次',
    other: '需要管理员授权才能安装内核服务：请在弹出的「用户账户控制 - Windows PowerShell」窗口点「是」，然后重新点连接。' +
      '若没看到弹窗，请右键程序图标选「以管理员身份运行」',
  };
  return new Error(COPY[cat]);
}

// 确保服务已安装（首次弹 UAC；已装则直接返回）。
// 提权脚本：winsw install → sc sdset 授予当前用户启停权限（之后普通权限即可 sc start/stop）→ 停掉 install 自动启动的实例
let serviceInstallFlight = null;
function installFlightRecord() { return path.join(RUNTIME, 'service-install-flight.json'); }
function retireInstallFlight() {
  fs.unlinkSync(installFlightRecord());
  serviceInstallFlight = null;
}
// Reload on every check: a process restart must not forget an elevated installer.
// Invalid records fail closed; only a matching terminal marker permits new work.
function installStillRunning() {
  if (!serviceInstallFlight && fs.existsSync(installFlightRecord())) {
    serviceInstallFlight = JSON.parse(fs.readFileSync(installFlightRecord(), 'utf8'));
    if (!serviceInstallFlight?.file || !serviceInstallFlight?.token) throw new Error('内核安装记录无效，无法确认安装结束');
  }
  if (!serviceInstallFlight) return false;
  try {
    const lines = fs.readFileSync(serviceInstallFlight.file, 'utf-8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    if (lines[0] === serviceInstallFlight.token && /^(OK|FAIL)$/.test(lines[1])) retireInstallFlight();
  } catch {}
  return !!serviceInstallFlight;
}
function ensureServiceInstalled() {
  assertNotQuitting();
  if (installStillRunning()) return Promise.reject(new Error('内核服务安装仍在进行，请稍后重试'));
  return new Promise(async (res, rej) => {
    const st = serviceState();
    // 服务已注册但 wrapper exe 丢失（杀毒隔离/误删）、或仍注册在旧数据目录（目录迁移后）时
    // sc start 会报错误 2 / 指向失效路径，需先卸载再重装
    // repair 必须保持布尔：下面会被字符串插值进提权脚本的 if ('…' -eq 'True')
    const wrapperGone = !fs.existsSync(wrapperExe);
    const repair = !!(st && (wrapperGone || serviceBinPath() !== wrapperExe));
    if (st && !repair) return res(); // 已安装
    // W4 断路：只针对「wrapper 文件消失」这一支。另一支（注册路径 ≠ 当前 RUNTIME）是目录迁移，
    // repair 成功后条件自清、不会成环，不该被断路挡住。
    if (repair && wrapperGone) {
      const blocked = svcRedeleteGate();
      if (blocked) return rej(blocked);
    }
    // repair 杀残留须覆盖两处：当前 RUNTIME + 旧服务注册路径所在目录（迁移/换目录前的旧 runtime，
    // 旧 wrapper/core 握着服务句柄会让 sc delete 卡删除挂起，只清新目录永远杀不到它们）。
    // 过滤维度同 killFilterPs：命令行含目录即命中（内核 core.exe 在 BIN 目录，按 exe 路径永远匹配不到）
    const ownedPrelude = ownedProcessPrelude();
    const killLine = pad => [pad + "Get-CimInstance Win32_Process | Where-Object { Test-OwnedProcess $_ } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"];
    if (!fs.existsSync(winswExe)) return rej(new Error('缺少服务组件 winsw.exe'));
    try {
      if (!fs.existsSync(SVC_LOGDIR)) fs.mkdirSync(SVC_LOGDIR);
      // 与 <SVC_ID>.xml 同名同目录，WinSW 才能正确加载配置。大小一致视为同一版 winsw 跳过复制，
      // 避免 wrapper 进程残留占用目标文件时覆盖报 EBUSY；真需覆盖时撞 EBUSY 则停服务后重试一次
      let needCopy = !fs.existsSync(wrapperExe) || fs.statSync(wrapperExe).size !== fs.statSync(winswExe).size;
      if (needCopy) {
        try { fs.copyFileSync(winswExe, wrapperExe); }
        catch (ce) {
          if (ce && ce.code === 'EBUSY') {
            console.warn('[服务] wrapper 文件被占用，停止服务后重试复制');
            await stopServiceFast(); await waitServiceStopped();
            assertNotQuitting();
            fs.copyFileSync(winswExe, wrapperExe);
          } else throw ce;
        }
      }
      writeServiceXml();
      const installToken = crypto.randomUUID();
      const resultFile = path.join(RUNTIME, 'install-' + installToken + '-result.txt');
      // 会话 token：结果文件首行必须携带本次启动的 token，轮询读到旧尝试的陈旧 FAIL/OK 一律视为未就绪，
      // 根治覆盖升级时"第一次尝试的 FAIL 被第二次尝试的轮询读到"的误报（表现为升级后首连必报服务安装失败）
      // All installer artifacts are immutable and unique to this flight.
      // SYSTEM 兜底脚本落盘（repair 的删除挂起/权限死锁兜底用，BOM 保证 PS 5.1 按 UTF-8 解析）
      const sysfixFile = path.join(app.getPath('temp'), 'sdkdns-svc-sysfix-' + installToken + '.ps1');
      const sysfixDone = path.join(app.getPath('temp'), 'sdkdns-svc-sysfix-' + installToken + '-done.txt');
      const psQuote = s => "'" + s.replace(/'/g, "''") + "'";
      try { fs.writeFileSync(sysfixFile, '\ufeff' + SYSFIX_LINES.filter(line => line !== 'exit 0').join('\r\n') + '\r\nSet-Content -LiteralPath ' + psQuote(sysfixDone) + ' -Value ' + psQuote(installToken) + ' -Encoding UTF8', 'utf-8'); } catch {}
      // SCM stop 通道损坏绕行任务脚本落盘（提权脚本随后注册为 SYSTEM 计划任务）
      try { fs.writeFileSync(STOP_TASK_FILE, '\ufeff' + taskDispatcher('sdkdnsCoreStop').join('\r\n'), 'utf-8'); } catch {}
      try { fs.writeFileSync(ARM_TASK_FILE, '\ufeff' + taskDispatcher('sdkdnsCoreArm').join('\r\n'), 'utf-8'); } catch {}
      const script = [
        ownedPrelude,
        "Remove-Item '" + resultFile + "' -ErrorAction SilentlyContinue",
        "$log = @()",
        // 诊断：确认脚本确实以管理员身份运行（若 elevated=False，后续所有权限操作必然失败）
        "$log += ('elevated=' + (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))",
        "if ('" + repair + "' -eq 'True') {",
        "  & sc.exe stop " + SVC_ID + " *> $null",
        // 旧服务的残留进程树（wrapper/派生的 core.exe 等）会让 sc delete 后服务卡在删除挂起：
        // 先按路径精确杀掉新/旧数据目录下的内核与 wrapper（Program Files 安装版直启的 core.exe 路径不同，绝不误伤）",
        ...killLine('  '),
        "  Start-Sleep -Milliseconds 1500",
        // 旧版 sdset 的 DACL 未含管理员（连提权都删不掉服务，报拒绝访问 5）：
        // 先用所有者隐式 WRITE_DAC 补上 BA 全控；不行则用 SeTakeOwnershipPrivilege 接管所有者再补，确保 delete 能执行
        "  & sc.exe sdset " + SVC_ID + " \"D:(A;;GA;;;BA)(A;;CCLCSWRPWPDTLO;;;IU)\" *>&1 | ForEach-Object { $log += ('sdset: ' + $_) }",
        "  & sc.exe delete " + SVC_ID + " *>&1 | Out-String | ForEach-Object { $log += $_ }",
        "  if (($log -join ' ') -match '拒绝访问|Access') {",
        "    try {",
        // 接管所有者前必须启用 SeTakeOwnershipPrivilege：该特权在管理员令牌里默认禁用，裸 P/Invoke 不会自动启用（.NET 托管 API 才会），不启用则静默失败
        "      Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class SvcOwn{[StructLayout(LayoutKind.Sequential)]public struct TP{public int Count;public long Luid;public int Attr;}[DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode)]public static extern int SetNamedSecurityInfo(string n,int t,int si,IntPtr o,IntPtr g,IntPtr d,IntPtr s);[DllImport(\"kernel32.dll\")]public static extern IntPtr GetCurrentProcess();[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool OpenProcessToken(IntPtr p,uint d,out IntPtr t);[DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]public static extern bool LookupPrivilegeValue(string sys,string name,out long luid);[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool AdjustTokenPrivileges(IntPtr tok,bool all,ref TP np,uint len,IntPtr prev,IntPtr ret);public static bool EnablePriv(string name){IntPtr tok;if(!OpenProcessToken(GetCurrentProcess(),0x28,out tok))return false;long luid;if(!LookupPrivilegeValue(null,name,out luid))return false;TP tp=new TP();tp.Count=1;tp.Luid=luid;tp.Attr=2;return AdjustTokenPrivileges(tok,false,ref tp,0,IntPtr.Zero,IntPtr.Zero);}public static int TakeOwn(string svc,IntPtr owner){EnablePriv(\"SeTakeOwnershipPrivilege\");return SetNamedSecurityInfo(svc,6,1,owner,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);}}'",
        "      $sidBA = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')",
        // 接管所有者（SE_SERVICE=6, OWNER=1），返回码入日志：0=成功，5=拒绝，1307=无效所有者
        "      $ob = New-Object byte[] $sidBA.BinaryLength; $sidBA.GetBinaryForm($ob,0)",
        "      $ho = [Runtime.InteropServices.GCHandle]::Alloc($ob,'Pinned')",
        "      $r1 = [SvcOwn]::TakeOwn('" + SVC_ID + "',$ho.AddrOfPinnedObject())",
        "      $ho.Free()",
        "      $log += ('takeowner rc=' + $r1)",
        // 所有者隐式 WRITE_DAC 已到手：用 sc sdset 写回完整 DACL（含当前用户启停权限）后重删
        "      $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        "      & sc.exe sdset " + SVC_ID + " \"D:(A;;GA;;;BA)(A;;CCLCSWRPWPDTLO;;;IU)(A;;CCLCSWRPWPDTLO;;;$sid)\" *>&1 | ForEach-Object { $log += ('sdset2: ' + $_) }",
        "      & sc.exe delete " + SVC_ID + " *>&1 | ForEach-Object { $log += $_ }",
        "    } catch { $log += ('接管所有者修复失败: ' + $_.Exception.Message) }",
        "  }",
        // 删除挂起兜底：sc delete 成功但服务未真正消失（句柄未释放）时，OpenService 会一直报 5、重装报\"已存在\"。
        // 补杀残留进程后重试删除并轮询，最长等 25 秒；仍挂起则明确报\"需重启\"，不再带病继续 install
        "  $gone = $false",
        "  for ($i = 0; $i -lt 10; $i++) {",
        "    & sc.exe query " + SVC_ID + " *> $null",
        "    if ($LASTEXITCODE -ne 0) { $gone = $true; break }",
        ...killLine('    '),
        "    & sc.exe delete " + SVC_ID + " *> $null",
        "    Start-Sleep -Seconds 2",
        "  }",
        // SYSTEM 兜底：服务 DACL 被第三方安装器锁死（无管理员/SYSTEM ACE + SACL）时管理员连 OpenService 都被拒，
        // 注册 SYSTEM 计划任务强夺所有者、重写 DACL 后删除（实测有效；普通提权到此为止必失败）
        "  if (-not $gone) {",
        "    $log += 'admin delete blocked, trying SYSTEM fallback'",
        "    schtasks /Create /TN sdkdnsSysFix /TR \"powershell -NoProfile -ExecutionPolicy Bypass -File '" + sysfixFile + "' -Svc " + SVC_ID + "\" /SC ONCE /ST 00:00 /RU SYSTEM /F *> $null",
        "    schtasks /Run /TN sdkdnsSysFix *> $null",
        "    $sysDone = $false",
        "    for ($s = 0; $s -lt 120; $s++) {",
        "      if ((Get-Content -LiteralPath " + psQuote(sysfixDone) + " -ErrorAction SilentlyContinue | Out-String).Trim() -eq '" + installToken + "') { $sysDone = $true; break }",
        "      Start-Sleep -Milliseconds 500",
        "    }",
        "    if (-not $sysDone) { exit 1 }", // No terminal install marker while SYSTEM work remains unconfirmed.
        "    schtasks /Delete /TN sdkdnsSysFix /F *> $null",
        "    for ($j = 0; $j -lt 10; $j++) {",
        "      & sc.exe query " + SVC_ID + " *> $null",
        "      if ($LASTEXITCODE -ne 0) { $gone = $true; break }",
        "      & sc.exe delete " + SVC_ID + " *> $null",
        "      Start-Sleep -Seconds 2",
        "    }",
        "  }",
        "  if (-not $gone) {",
        "    $log += '服务处于删除挂起状态（有进程/句柄未释放），需重启 Windows 后重试'",
        "    Set-Content -Path '" + resultFile + "' -Value (('" + installToken + "' + \"`nFAIL`n需重启 Windows`n\" + ($log -join \"`n\"))) -Encoding UTF8",
        "    exit",
        "  }",
        "}",
        // 保险：旧版 xml 无 stopexecutable，停止超时后 core.exe 会变孤儿占着 mixed-port/控制端口；
        // install 自启的新服务会因端口冲突崩进 onfailure restart 死循环（表现为服务永远 RUNNING、sc start 报 1056）。
        // 按路径过滤（同 killDirs），绝不误杀 Program Files 安装版直启的 core.exe
        ...killLine(''),
// install 防竞态重试：覆盖升级时 sc delete 返回成功但服务可能仍处删除挂起（句柄未释放），
// 立即 install 会撞"已存在/删除挂起"；补杀残留 + 短轮询确认消失后重试，最多三次
        "$installed = $false",
        "for ($try = 0; $try -lt 3; $try++) {",
        "  & '" + wrapperExe + "' install *>&1 | ForEach-Object { $log += $_ }",
        "  if ($LASTEXITCODE -eq 0) { $installed = $true; break }",
        "  $log += ('install attempt ' + ($try+1) + ' failed rc=' + $LASTEXITCODE + ', retrying')",
        ...killLine('  '),
        "  & sc.exe delete " + SVC_ID + " *> $null",
        "  for ($w = 0; $w -lt 10; $w++) {",
        "    & sc.exe query " + SVC_ID + " *> $null",
        "    if ($LASTEXITCODE -ne 0) { break }",
        "    Start-Sleep -Seconds 1",
        "  }",
        "}",
        "$ok = $installed",
        "if ($ok) {",
        "  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        // GA;;;BA：管理员全控（含删除），保证后续迁移/修复能正常卸载重装；当前用户保留启停权限免 UAC
        "  & sc.exe sdset " + SVC_ID + " \"D:(A;;GA;;;BA)(A;;CCLCSWRPWPDTLO;;;IU)(A;;CCLCSWRPWPDTLO;;;$sid)\" *>&1 | ForEach-Object { $log += $_ }",
        "  $ok = ($LASTEXITCODE -eq 0)",
        "}",
        // 停掉 install 自动启动的实例并轮询等它真正 STOPPED 再回报 OK：
        // ① 先等进入 RUNNING（wrapper 完全就绪）——START_PENDING 期间的 sc stop 会被 wrapper 吞掉，白等 10s 也停不下来；
        // ② 不等停就返回会让客户端 sc start 撞上 1056，白白多触发一次提权强杀（第二次 UAC）
        "if ($ok) {",
        // 全新安装缺当前用户启停授权（WinSW 默认 DACL 仅 BA/SYSTEM）：免 UAC 的 sc start/stop 会报 5/1061，
        // 连接/断开每次白等 waitServiceStopped 全超时（~20s）。repair 分支有 sdset，全新路径必须同样补上
        "  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        "  & sc.exe sdset " + SVC_ID + " \"D:(A;;GA;;;BA)(A;;CCLCSWRPWPDTLO;;;IU)(A;;CCLCSWRPWPDTLO;;;$sid)\" *>&1 | ForEach-Object { $log += ('sdset: ' + $_) }",
        "  for ($k = 0; $k -lt 20; $k++) {",
        "    $q = (& sc.exe query " + SVC_ID + " 2>$null | Out-String)",
        "    if ($q -match 'RUNNING') { break }",
        "    Start-Sleep -Milliseconds 500",
        "  }",
        "  & sc.exe stop " + SVC_ID + " *> $null",
        "  for ($k = 0; $k -lt 20; $k++) {",
        "    $q = (& sc.exe query " + SVC_ID + " 2>$null | Out-String)",
        "    if ($q -match 'STOPPED') { break }",
        "    Start-Sleep -Milliseconds 500",
        "  }",
        "}",
        // SCM stop 通道损坏（sc stop 永远 1061）的免 UAC 绕行：注册两个常驻 SYSTEM 计划任务，
        // 客户端以普通用户 schtasks /Run 触发（SD 放开 AU 执行位，已实测）；
        // Stop 先删 FailureActions 再杀 wrapper 进程树，Arm 恢复 restart 恢复策略
        "if ($ok) {",
        "  schtasks /Create /TN sdkdnsCoreStop /TR \"powershell.exe -NoProfile -ExecutionPolicy Bypass -File '" + STOP_TASK_FILE + "'\" /SC ONCE /ST 23:59 /RU SYSTEM /F *> $null",
        "  schtasks /Create /TN sdkdnsCoreArm /TR \"powershell.exe -NoProfile -ExecutionPolicy Bypass -File '" + ARM_TASK_FILE + "'\" /SC ONCE /ST 23:59 /RU SYSTEM /F *> $null",
        "  try {",
        "    $ts = New-Object -ComObject Schedule.Service",
        "    $ts.Connect()",
        "    $f = $ts.GetFolder('\\')",
        "    foreach ($n in @('sdkdnsCoreStop','sdkdnsCoreArm')) { try { $f.GetTask($n).SetSecurityDescriptor('D:(A;;FX;;;BA)(A;;FX;;;SY)(A;;0x1200a9;;;AU)', 0) } catch {} }",
        "  } catch { $log += ('tasks sd err: ' + $_.Exception.Message) }",
        "}",
        "Set-Content -Path '" + resultFile + "' -Value (('" + installToken + "' + \"`n\" + $(if ($ok) { 'OK' } else { 'FAIL' }) + \"`n\" + ($log -join \"`n\"))) -Encoding UTF8"
      ].join('\r\n');
      // 注意：必须加 UTF-8 BOM（\ufeff），否则 PowerShell 5.1 按 ANSI(GBK) 解码导致中文路径乱码
      const ps = path.join(app.getPath('temp'), 'sdkdns-svc-install-' + installToken + '.ps1');
      fs.writeFileSync(ps, '\ufeff' + script, 'utf-8');
      const launcher = path.join(app.getPath('temp'), 'sdkdns-svc-launch-' + installToken + '.ps1');
      fs.writeFileSync(launcher, '\ufeff' + "Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','" + ps + "' -Verb RunAs -WindowStyle Hidden", 'utf-8');
      elevTries++; // 本次运行内第几次弹 UAC（诊断 elev_err=…_tries_N 用）
      assertNotQuitting();
      const flight = { file: resultFile, token: installToken };
      fs.writeFileSync(installFlightRecord(), JSON.stringify(flight), { encoding: 'utf8', flag: 'wx' });
      serviceInstallFlight = flight; // durable fence BEFORE submitting elevated work
      exec(`powershell -NoProfile -ExecutionPolicy Bypass -File "${launcher}"`, err => {
        if (err) {
          // Only an explicit UAC cancellation proves Start-Process did not launch a child.
          if (elevFailCat(err) === 'cancelled') retireInstallFlight();
          else installStillRunning();
          // 原文案「管理员授权被取消或提权失败」用户看不懂：那个 UAC 弹窗标题是「Windows PowerShell」，
          // 没人知道是本软件在装内核服务，报障原话就是「跳出安装 Windows powershell 然后启动失败」。
          // 现在按原始错误分类给各自的下一步（见 elevFailOf）：取消授权 / 脚本被安全软件删 / 策略禁止弹窗 / 拒绝访问
          return rej(elevFailOf(err));
        }
        // 轮询安装结果（等待用户在 UAC 弹窗确认）
        let n = 0;
        const poll = () => {
          if (IS_WIN && isQuitting) return rej(new Error('客户端正在退出'));
          try {
            // 去 BOM：Set-Content -Encoding UTF8 写入带 BOM，不去掉则 startsWith 永远匹配不上
            const r = fs.readFileSync(resultFile, 'utf-8').replace(/^\uFEFF/, '').trim();
            // 首行必须是本次尝试的 token：不匹配说明是上一次尝试的陈旧结果，继续等
            const lines = r.split(/\r?\n/);
            if (lines[0] !== installToken || !/^(OK|FAIL)$/.test(lines[1])) throw new Error('stale');
            installStillRunning();
            if (lines[1] === 'OK') {
              // 记下这次成功：下一轮若发现 wrapper 又没了，W4 据此判定「装好之后被删」
              svcMarkInstallOk();
              // 装完立刻复查文件还在不在。提权脚本刚刚成功执行过 '& <wrapperExe>' install，
              // 说明几十毫秒前它必然存在；此刻消失只可能是被安全软件隔离/删除。
              // 不复查的话：服务已注册但二进制没了，后面 sc start 只甩一句「系统找不到指定的文件」，
              // 用户根本看不出是杀软干的，只会反复点连接反复弹 UAC
              if (!fs.existsSync(wrapperExe)) {
                console.error('[服务] 安装报 OK 但 wrapper 已消失，判定为安装后即被隔离:', wrapperExe);
                return rej(new Error('内核服务组件在安装完成后立即被删除，基本可以确定是杀毒软件/安全管家在隔离它：' +
                  '请把客户端安装目录和 %AppData%\\SDKDNS 加入信任区后重新点连接。' +
                  '若确认没有安装任何安全软件，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者'));
              }
              return res();
            }
            console.error('[服务] 安装失败:', r);
            if (r.indexOf('重启 Windows') >= 0) return rej(new Error('旧服务处于删除挂起状态，请重启 Windows 后再点连接'));
            const reason = svcInstallReason(r);
            return rej(new Error('服务安装失败' + (reason ? '：' + reason : '')));
          } catch {}
          // 60s 内没等到带本轮 token 的结果文件：serviceState() 有值说明服务其实注册上了（只是脚本没收尾），
          // 没值则多半是用户在 UAC 里点了「否」或提权进程被安全软件拦掉
          if (++n > 120) {
            return rej(new Error(serviceState()
              ? '内核服务已注册但安装流程超时，请重新点连接；若仍失败请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者'
              : '内核服务未能安装：可能是在「用户账户控制」窗口点了「否」，或被安全软件拦截。请重新点连接，并在弹窗中点「是」'));
          }
          setTimeout(poll, 500);
        };
        poll();
      });
    } catch (e) { rej(e); }
  });
}

// 快速停止服务：sc stop 正常时 ~0.5s 停下；SCM stop 通道损坏（1061 秒拒）时 1.5s 内切换
// SYSTEM 计划任务兜底（免 UAC）。无论哪条路径停下，都再触发一次 sdkdnsCoreStop 清扫
// WinSW 漏杀的孤儿 core.exe（SYSTEM 权限，普通用户杀不了；占着控制端口会让 waitCoreDown 白等 5s）
const externalTaskFlights = new Map();
const taskQuote = s => "'" + s.replace(/'/g, "''") + "'";
function taskRecord(name) { return path.join(RUNTIME, name + '-flight.json'); }
function loadExternalTasks() {
  for (const name of ['sdkdnsCoreStop', 'sdkdnsCoreArm', 'kill']) {
    const record = taskRecord(name);
    if (!fs.existsSync(record)) continue;
    // Corruption is not evidence of completion: fail closed before service writes.
    externalTaskFlights.set(name, JSON.parse(fs.readFileSync(record, 'utf8')));
  }
}
function saveExternalTask(name, flight) {
  fs.writeFileSync(taskRecord(name), JSON.stringify(flight), 'utf8');
  externalTaskFlights.set(name, flight);
}
function retireExternalTask(name) {
  fs.unlinkSync(taskRecord(name));
  externalTaskFlights.delete(name);
}
// Fixed task entrypoints only claim an immutable per-request script. A second or
// late scheduler launch cannot replay it or execute a later token's rewritten body.
function taskDispatcher(name) {
  const request = taskQuote(path.join(RUNTIME, name + '-request.txt'));
  return ["$ErrorActionPreference = 'Stop'", '$request = ' + request,
    "$claim = $request + '.' + [guid]::NewGuid().ToString()",
    'try { Move-Item -LiteralPath $request -Destination $claim -ErrorAction Stop } catch { exit 0 }',
    '$script = (Get-Content -LiteralPath $claim -Raw -Encoding UTF8).Trim()',
    '& $script'];
}
function externalTaskDone(flight) {
  try { return fs.readFileSync(flight.file, 'utf8').replace(/^\uFEFF/, '').trim() === flight.token; } catch { return false; }
}
async function waitExternalTasks(options = {}) {
  const deadline = options.deadline || Date.now() + 30000;
  loadExternalTasks();
  while (installStillRunning() || externalTaskFlights.size) {
    for (const [name, flight] of externalTaskFlights) if (externalTaskDone(flight)) retireExternalTask(name);
    if (!installStillRunning() && !externalTaskFlights.size) return;
    if (Date.now() >= deadline) throw new Error('外部内核任务尚未确认完成，请稍后重试停止');
    await new Promise(r => setTimeout(r, Math.min(250, deadline - Date.now())));
    if (!options.shutdown) assertNotQuitting();
  }
}
function taskSubmissionRejected(err) {
  if (err.killed || err.signal || err.code === 'ETIMEDOUT') return false;
  return /cannot find|does not exist|disabled|access is denied|not exist|找不到|不存在|禁用|拒绝访问/i.test(
    [err.message, err.stdout, err.stderr].filter(Boolean).join(' '));
}
async function runCoreTask(name, file, lines, options = {}) {
  const deadline = options.deadline || Date.now() + 30000;
  await waitExternalTasks({ ...options, deadline });
  if (!options.shutdown) assertNotQuitting();
  if (Date.now() >= deadline) throw new Error('外部任务等待超时');
  const token = crypto.randomUUID();
  const result = path.join(RUNTIME, name + '-' + token + '-done.txt');
  const script = path.join(RUNTIME, name + '-' + token + '.ps1');
  const request = path.join(RUNTIME, name + '-request.txt');
  fs.writeFileSync(script, '\ufeff' + lines.join('\r\n') + '\r\nSet-Content -LiteralPath ' + taskQuote(result) + ' -Value ' + taskQuote(token) + ' -Encoding UTF8', 'utf8');
  fs.writeFileSync(file, '\ufeff' + taskDispatcher(name).join('\r\n'), 'utf8');
  saveExternalTask(name, { file: result, token });
  fs.writeFileSync(request, script, 'utf8');
  try {
    execFileSync('schtasks.exe', ['/Run', '/TN', name], { windowsHide: true, timeout: Math.max(1, Math.min(5000, deadline - Date.now())) });
  } catch (err) {
    if (taskSubmissionRejected(err)) {
      // Remove the unclaimed request before unblocking future generations.
      if (fs.existsSync(request)) { fs.unlinkSync(request); retireExternalTask(name); }
      err.code = 'CORE_TASK_REJECTED';
    }
    throw err;
  }
  await waitExternalTasks({ ...options, deadline });
  return true;
}
async function stopServiceFast() {
  if (IS_WIN && isQuitting) return;
  assertNotQuitting(); // 退出由唯一的有界协调器接管，晚到正常停止不得再发命令
  try { execFileSync('sc.exe', ['stop', SVC_ID], { windowsHide: true }); } catch {}
  let stoppedClean = false;
  for (let n = 0; n < 6; n++) {
    if (IS_WIN && isQuitting) return;
    const st = serviceState();
    if (!st || st === 'STOPPED') { stoppedClean = true; break; }
    await new Promise(r => setTimeout(r, 250));
  }
  if (IS_WIN && isQuitting) return;
  if (!stoppedClean) {
    try { await runCoreTask('sdkdnsCoreStop', STOP_TASK_FILE, stopTaskLines()); }
    catch (err) { if (err.code !== 'CORE_TASK_REJECTED' || externalTaskFlights.size) throw err; }
    for (let n = 0; n < 32; n++) {
      if (IS_WIN && isQuitting) return;
      const st = serviceState();
      if (!st || st === 'STOPPED') break;
      await new Promise(r => setTimeout(r, 250));
    }
  } else {
    // 干净停止后的孤儿清扫：等本 token 终态；仅明确拒绝且未被领取时允许旧安装降级。
    // 孤儿若真存在，紧随其后的 waitCoreDown 仍必须确认端口释放。
    try { await runCoreTask('sdkdnsCoreStop', STOP_TASK_FILE, stopTaskLines()); }
    catch (err) { if (err.code !== 'CORE_TASK_REJECTED' || externalTaskFlights.size) throw err; }
  }
}

function stopCore(opts = {}) {
  rendererConnection = null; // invalidate synchronously, before the queued stop
  stopShellWatch();
  pendingConnectTrace = null;
  if (delayTest) delayTest.cancelled = true;
  return coreLifecycle.stop(ctx => coreContext.run(ctx, () => stopCoreOperation(opts)));
}
async function stopCoreOperation(opts = {}) {
  if (IS_WIN && isQuitting) return;
  assertNotQuitting();
  const proxyCleared = setSystemProxy(false);
  const checkProxyCleared = () => { if (!proxyCleared) throw new Error('内核已停止，但系统代理关闭失败，请在 Windows 设置中关闭代理后重试'); };
  for (let n = 0; installStillRunning(); n++) {
    if (n >= 120) throw new Error('内核安装尚未确认结束，停止未完成');
    await new Promise(r => setTimeout(r, 500));
    assertNotQuitting();
  }
  stopShellWatch(); // 用户主动断开：停表，别在我们自己停内核的瞬间又把配置推回去
  userCore = false;
  curTun = false;
  await waitExternalTasks();
  assertNotQuitting();
  if (!serviceState()) { checkProxyCleared(); return; }
  await stopServiceFast();
  if (IS_WIN && isQuitting) return;
  if (opts.forceKill !== false && serviceState() && serviceState() !== 'STOPPED') {
    // 计划任务也失败（旧版安装未建任务等）：最后兜底提权强杀一次
    await forceKillStuckService();
    await waitExternalTasks();
    assertNotQuitting();
    await waitServiceStopped();
  }
  // 等内核真正退出，避免随后启动的新实例端口冲突（mixed-port/控制端口被旧 core 占用）
  await waitCoreDown();
  if (IS_WIN && isQuitting) return;
  ctrlOwnInvalidate(); // 内核已退，归属缓存里的 ours/shell 结论作废（否则 4s 内读数类 IPC 会拿旧结论）
  // 复位引导壳：injectRuntimeConfig 的降级分支可能临时把完整明文写进 config.yaml，停止后必须抹回空壳。
  // 严格以「服务确认已停」为前提——服务还在跑就不能动它的 -f 文件，否则 SCM 自重启只会读到空壳
  if (cfgEncrypted) {
    const st = serviceState();
    if (!st || st === 'STOPPED') writeBootstrapYaml();
  }
  cleanHostScanLogs(); // 句柄已释放，此时才能真正删除 host_scan 日志
  checkProxyCleared();
}
// 轮询 /version 直到连接失败（core 已退出）或超时，保证端口释放
function waitCoreDown(max = 20) {
  return new Promise((res, rej) => {
    let n = 0;
    const t = async () => {
      if (IS_WIN && isQuitting) return res();
      try { await apiGet('/version'); } catch { return res(); }
      if (++n >= max) return rej(new Error('内核退出未确认，请重试停止'));
      setTimeout(t, 250);
    };
    t();
  });
}

// 轮询服务状态直到 STOPPED（sc stop 是异步的，必须等真停下再 start，否则报 1056）
async function waitServiceStopped(max = 40) {
  for (let n = 0; n < max; n++) {
    if (IS_WIN && isQuitting) return;
    const st = serviceState();
    if (!st || st === 'STOPPED') return;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('等待内核服务停止超时，请重试停止');
}

// 服务挂死（sc stop 报 1061、wrapper 不响应控制）：提权一次强杀 wrapper 进程树。
// 必须按路径过滤杀 wrapper（RUNTIME + 旧注册目录），严禁 /IM core.exe 全局杀：
// ① 会误杀客户端自己的内建代理 core.exe（API 路由直接断）；
// ② wrapper 进程名是 SVC_ID.exe（sdkdns-core3.exe）而非 winsw.exe，/IM winsw.exe 根本匹配不到；
// ③ 杀 wrapper 后 SCM onfailure restart 会把服务拉起，调用方已按"自动恢复 RUNNING 则直接复用"处理
function forceKillStuckService() {
  assertNotQuitting();
  return new Promise((res, rej) => {
    const killLines = stopTaskLines();
    const token = crypto.randomUUID();
    const result = path.join(RUNTIME, 'kill-' + token + '-done.txt');
    const quote = s => "'" + s.replace(/'/g, "''") + "'";
    killLines.push('Set-Content -LiteralPath ' + quote(result) + ' -Value ' + quote(token) + ' -Encoding UTF8');
    const ps = path.join(app.getPath('temp'), 'sdkdns-svc-kill-' + token + '.ps1');
    fs.writeFileSync(ps, '\ufeff' + "Stop-Service -Name '" + SVC_ID + "' -Force -ErrorAction SilentlyContinue; Stop-Service -Name 'sdkdns-core2' -Force -ErrorAction SilentlyContinue; Stop-Service -Name 'sdkdns-core-tun' -Force -ErrorAction SilentlyContinue; " + "\r\n" + killLines.join('\r\n') + "\r\nexit 0", 'utf8');
    const launcher = path.join(app.getPath('temp'), 'sdkdns-svc-kill-launch-' + token + '.ps1');
    fs.writeFileSync(launcher, '\ufeff' + "Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','" + ps + "' -Verb RunAs -WindowStyle Hidden", 'utf8');
    saveExternalTask('kill', { file: result, token });
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${launcher}"`, err => {
      if (err) {
        // 原来是 '提权强杀失败：' + err.message —— 把 PowerShell 英文原文直接甩给用户（与安装路径同一类毛病）。
        // 这里**只换文案**，强杀流程与调用方的收尾逻辑一律不动
        const cat = elevFailCat(err);
        if (cat === 'cancelled') retireExternalTask('kill');
        lastElevErr = 'kill_' + cat; // 诊断里与安装路径的失败区分开
        console.error('[服务] 提权强杀失败 cat=' + cat + ': ' + String((err && err.message) || err).slice(0, 300));
        return rej(new Error(cat === 'cancelled'
          ? '刚才的「用户账户控制」授权被取消了：内核服务卡死时需要管理员权限才能强制结束它。请重新点连接并在弹窗里点「是」；' +
            '若反复卡死，请重启一次 Windows'
          : '强制结束卡死的内核服务需要管理员授权，但提权没成功：请右键程序图标选「以管理员身份运行」后再试，' +
            '并把客户端安装目录与 %AppData%\\SDKDNS 加入安全软件信任区；' +
            '若仍不行，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者'));
      }
      waitExternalTasks().then(res, rej);
    });
  });
}

// === 系统代理（Windows 注册表） ===
// 端口跟随用户设置的混合代理端口（getMixPort），不再写死
function setSystemProxy(enable) {
  if (enable && ['stopping', 'blocked', 'stopped', 'quit'].includes(coreLifecycle.desired)) throw new Error('内核未连接或正在停止，请重新连接');
  if (IS_WIN && isQuitting) return false; // 包括晚到的 disable；退出由有界协调器独占注册表
  // 非 Windows：注册表 + wininet 广播这套写法不适用；macOS 要用 networksetup -setwebproxy
  // 且需枚举网络服务名（移植说明阶段 2）。这里直接跳过，避免每次调用都打一条 reg.exe ENOENT 错误
  if (!IS_WIN) { console.warn('[系统代理] 当前平台未实现（macOS 阶段 2：networksetup）'); return false; }
  const traceId = pendingConnectTrace;
  pendingConnectTrace = null; // consume once; never revive an already successful connection
  if (traceId) observe('stage', traceId, 'system_proxy');
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  try {
    if (enable) {
      execSync(`reg add "${key}" /v ProxyServer /d "127.0.0.1:${getMixPort()}" /f`, { windowsHide: true });
      execSync(`reg add "${key}" /v ProxyEnable /t REG_DWORD /d 1 /f`, { windowsHide: true });
    } else {
      execSync(`reg add "${key}" /v ProxyEnable /t REG_DWORD /d 0 /f`, { windowsHide: true });
    }
    console.log('[系统代理]', enable ? '已开启 127.0.0.1:' + getMixPort() : '已关闭');
    if (traceId) observe('finish', traceId, 'succeeded');
  } catch (e) {
    if (traceId) observe('finish', traceId, 'failed', 'proxy');
    console.error('[系统代理] 设置失败:', e.message);
    return false;
  }
  broadcastProxyChange();
  return true;
}
// 调 InternetSetOption 广播代理变更，让已运行的程序立即生效（异步不阻塞）
function broadcastProxyChange() {
  try {
    const ps = path.join(app.getPath('temp'), 'sdkdns-proxy-refresh.ps1');
    fs.writeFileSync(ps, "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class P{[DllImport(\"wininet.dll\")]public static extern bool InternetSetOption(IntPtr a,int b,IntPtr c,int d);}';[P]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)|Out-Null;[P]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)|Out-Null", 'utf-8');
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${ps}"`, () => {});
  } catch {}
}

// Account mutations are linearized, including DPAPI waits. Invalidation is synchronous;
// cleanup is queued behind any already-started commit, never ahead of a late writer.
let accountEpoch = 0;
const { createPanelScopes } = require('./panel-scope');
const panelScopes = createPanelScopes({ getEpoch: () => accountEpoch, getToken: async () => (await readSecrets()).token });
function advanceAccountEpoch() {
  ++accountEpoch;
  panelScopes.revokeStale();
  return accountEpoch;
}
let accountQueue = Promise.resolve();
let loginAttempt = null;
let accountSession = null;
function accountTransaction(fn) {
  const task = accountQueue.then(fn);
  accountQueue = task.catch(() => {});
  return task;
}
function assertAccount(epoch) {
  if (epoch !== accountEpoch) throw new Error('账号状态已变化，请重新登录');
}
const accountDocuments = new WeakMap();
function accountDocument(e) {
  const sender = e.sender;
  if (!sender || sender.isDestroyed?.() || !e.senderFrame || e.senderFrame !== sender.mainFrame) throw new Error('账号页面已失效');
  let doc = accountDocuments.get(sender);
  if (!doc) {
    doc = { version: 0 };
    accountDocuments.set(sender, doc);
    const revoke = () => {
      ++doc.version;
      if (loginAttempt?.sender === sender) {
        loginAttempt = null;
        advanceAccountEpoch(); // 排队中的 set-token 也必须立刻失效
      }
      if (accountSession?.sender === sender) accountSession = null;
    };
    sender.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (!inPlace && mainFrame !== false) revoke();
    });
    sender.on('destroyed', revoke);
  }
  return { sender, frame: e.senderFrame, document: doc, version: doc.version };
}
function assertAccountDocument(e, binding) {
  if (!binding || binding.sender !== e.sender || binding.frame !== e.senderFrame ||
      binding.version !== binding.document.version || e.sender.isDestroyed?.() || e.senderFrame !== e.sender.mainFrame) throw new Error('账号页面已失效');
}
function assertAttempt(e, id) {
  if (!loginAttempt || loginAttempt.id !== id || loginAttempt.epoch !== accountEpoch) throw new Error('登录已失效，请重试');
  assertAccountDocument(e, loginAttempt);
}
function assertSession(e, owner) {
  if (!accountSession || owner !== accountSession.id || accountSession.epoch !== accountEpoch) throw new Error('账号状态已变化，请重新登录');
  assertAccountDocument(e, accountSession);
}
// 所有入口共用结构化校验与规范化，拒绝无内联节点的订阅。
function validateSubscription(yaml) {
  return normalizeSubscription(yaml);
}

// === IPC（preload contextBridge 暴露给渲染层）===
ipcMain.handle('begin-login', e => {
  const id = require('crypto').randomUUID();
  const binding = accountDocument(e);
  loginAttempt = { id, epoch: advanceAccountEpoch(), ...binding };
  accountSession = null;
  return id;
});
ipcMain.handle('end-login-attempt', (e, id) => {
  // 精确、幂等、同步收尾；不等待卡在 DPAPI 的账号队列。
  if (!loginAttempt || loginAttempt.id !== id) return false;
  try { assertAttempt(e, id); } catch { return false; }
  loginAttempt = null;
  advanceAccountEpoch();
  accountSession = null;
  return true;
});
ipcMain.handle('get-account-owner', e => {
  const binding = accountDocument(e);
  const epoch = accountEpoch;
  return accountTransaction(async () => {
    assertAccount(epoch);
    assertAccountDocument(e, binding);
    if (loginAttempt && !accountSession) return null;
    const s = await readSecrets();
    assertAccount(epoch);
    assertAccountDocument(e, binding);
    if (!s.token) return null;
    if (!accountSession) accountSession = { id: require('crypto').randomUUID(), epoch, ...binding };
    assertSession(e, accountSession.id);
    return accountSession.id;
  });
});
ipcMain.handle('operation-event', (e, p) => {
  try {
    if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== e.sender.mainFrame) return null;
    const { fileURLToPath } = require('url');
    const url = new URL(e.senderFrame.url);
    if (url.protocol !== 'file:' || url.hash || (url.search && !(url.pathname.endsWith('/login.html') && url.search === '?expired=1'))) return null;
    url.search = '';
    const page = path.resolve(fileURLToPath(url));
    if (!['login.html', 'index.html'].some(name => page === path.resolve(__dirname, '../renderer', name))) return null;
    if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !['kind', 'action', 'id', 'stage', 'status', 'category', 'account'].includes(k))) return null;
    // Renderer may observe login only; connect is exclusively main-process evidence.
    if (p.kind !== 'login' || !['begin', 'stage', 'finish'].includes(p.action)) return null;
    const allowed = { begin: ['kind', 'action', 'account'], stage: ['kind', 'action', 'id', 'stage'], finish: ['kind', 'action', 'id', 'status', 'category'] }[p.action];
    if (Object.keys(p).some(k => !allowed.includes(k))) return null;
    if (p.action === 'begin') return observe('begin', 'login', p.account);
    if (typeof p.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(p.id)) return null;
    const current = observe('snapshot')?.latest;
    if (!current || current.kind !== 'login' || current.id !== p.id) return null;
    if (p.action === 'stage') {
      if (!['prepare', 'request', 'parse', 'save', 'session', 'complete'].includes(p.stage)) return null;
      return observe('stage', p.id, p.stage);
    }
    if (!['succeeded', 'failed'].includes(p.status) || !['none', 'network', 'tls', 'timeout', 'http', 'auth', 'response', 'storage', 'cancelled', 'permission', 'config', 'service', 'controller', 'tun', 'proxy', 'unknown'].includes(p.category)) return null;
    return observe('finish', p.id, p.status, p.category);
  } catch { return null; }
});
ipcMain.handle('start-core', async (e, tun) => {
  const connection = { id: crypto.randomUUID(), sender: e.sender, frame: e.senderFrame, epoch: coreLifecycle.epoch };
  rendererConnection = connection;
  try {
    await startCore(tun, { assertConnection: () => assertConnection(e, connection.id) });
    assertConnection(e, connection.id);
    return { ok: true, connectionId: connection.id };
  } catch (err) {
    if (rendererConnection === connection) rendererConnection = null;
    if (err instanceof GeoSiteError) return geoFailure(err);
    throw err;
  }
});
ipcMain.handle('stop-core', async () => {
  if (pendingConnectTrace) observe('finish', pendingConnectTrace, 'failed', 'cancelled');
  pendingConnectTrace = null;
  // 与 startCore 同口径：停内核前先中止后台批量测速。内核一停控制器就没了，
  // 继续探测只会拿到 ECONNREFUSED → -1，把剩下整批节点假报成「超时」且永久粘住
  if (delayTest) delayTest.cancelled = true;
  await stopCore();
  return true;
});
ipcMain.handle('fetch-subscribe', async (e, url, owner) => {
  const epoch = accountEpoch;
  await accountTransaction(async () => {
    assertAccount(epoch);
    if (owner != null) assertSession(e, owner);
    const s = await readSecrets();
    assertAccount(epoch);
    if (owner != null) assertSession(e, owner);
    if (!s.token || s.subscribeUrl !== url) throw new Error('订阅归属已变化，请刷新账户');
  });
  // 仅允许 https 订阅地址：http 明文可被中间人窥探/篡改订阅内容（token 在 URL 里）
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('订阅地址非法（仅允许 https）');
  let yaml, userinfo;
  try {
    ({ yaml, userinfo } = await fetchSubscribe(url));
  } catch (err) {
    console.error('[订阅] 拉取失败'); // URL、异常原文都可能含 token/节点凭据
    throw new Error('订阅获取失败，请稍后重试');
  }
  // 解析订阅里的顶层段：proxies / proxy-groups 保留重建；rules 重建；
  // 客户端托管的键（mixed-port/allow-lan/mode/log-level/external-controller/tun）丢弃由 baseCfg/运行时接管；
  // 其余顶层段（如后台模板里的 dns / unified-delay / tcp-concurrent）原样透传保留。
  // 组内引用的成员若不存在则剔除，避免内核加载失败
  yaml = validateSubscription(yaml);
  const config = buildConfigFromSub(yaml);
  return accountTransaction(async () => {
    assertAccount(epoch);
    const s = await readSecrets();
    assertAccount(epoch);
    if (owner != null) assertSession(e, owner);
    if (s.subscribeUrl !== url || !s.token) throw new Error('订阅归属已变化，请刷新账户');
    // No cleanup can run between these writes (including asynchronous DPAPI).
    // If invalidated during a write, the queued switch/logout cleans after us.
    await writeConfigYaml(config);
    assertAccount(epoch);
    try { await writeSubRaw(yaml); } catch { console.warn('[订阅] 缓存原文失败'); }
    assertAccount(epoch);
    return { size: yaml.length, userinfo };
  });
});
// 订阅配置重建抽为独立函数：订阅拉取成功与每次启动内核前都会执行（进阶设置"重新连接后生效"的真正落点）
function buildConfigFromSub(yaml) {
  const MANAGED = /^(mixed-port|allow-lan|mode|geodata-mode|log-level|external-controller|bind-address|tun|rules)$/;
  const adv = loadAdv();
  const hop = activeHop(adv.chain);
  let hopNode = null;
  if (hop) {
    const type = hop.type === 'socks5' ? 'socks' : hop.type === 'http' ? 'http' : 'ssh';
    hopNode = { name: HOP_NAME, type, server: String(hop.server).trim(), port: hop.port | 0 };
    if (type === 'ssh') {
      hopNode.username = String(hop.user || 'root');
      hopNode.password = String(hop.pass || '');
    } else {
      if (hop.user) hopNode.username = String(hop.user);
      if (hop.pass) hopNode.password = String(hop.pass);
      if (type === 'socks') hopNode.udp = true;
    }
  }
  const sections = prepareSubscriptionSections(yaml, { hopNode });
  const { names, groups, alive } = sections;
  const out = [...sections.proxyLines];
  const extra = sections.extraSections.filter(s => !MANAGED.test(s.key) && s.key !== 'rule-providers').flatMap(s => s.lines);
  const groupOut = [...sections.groupLines];
  // 订阅通常不带 proxy-groups：本地补建三个标准组（参考 Vortex 的做法），
  // 让 UI 可以整体切换“自动选择/故障转移”，成员取全部真实节点（含订阅附带的信息节点）
  const present = new Set(groups.filter(x => alive.has(x.name)).map(x => x.name));
  const allMemberNames = [...names].map(n => yq(n));
  if (allMemberNames.length) {
    for (const name of ['自动选择', '故障转移', 'SDK DNS']) {
      if (!present.has(name) && names.has(name)) throw new Error('订阅节点与默认组名称冲突，原配置已保留');
    }
    if (!present.has('自动选择')) {
      groupOut.push('  - name: 自动选择', '    type: url-test', '    proxies:');
      allMemberNames.forEach(n => groupOut.push('      - ' + n));
      // 测速/健康检查 URL：2026-10-31 用户指定 https://www.gstatic.com/generate_204（此前用过 cp.cloudflare.com）。
      // 这些 URL 一律由内核解析（自有 DNS/fake-ip，或经节点出口解析），不吃系统 DNS；
      // 实测事实备查：本机系统 DNS 曾把 www.gstatic.com 解析到劫持 IP（58.63.233.34），那只影响「本地解析」
      // 的路径 —— 故直连档诊断 canary（cloud.js DIAG_CANARY）仍用 cp.cloudflare.com，别把两处口径混改。
      // 另：gstatic↔cp.cloudflare 不是「节点全超时」的根因（A/B 实测经节点探测延迟一致 197/208、308/317，
      // 死节点两者都 504）；全超时已证根因见 controllerOwnership 注释（控制端口被冒名应答）
      groupOut.push('    url: https://www.gstatic.com/generate_204', '    interval: 300', '    tolerance: 50');
    }
    if (!present.has('故障转移')) {
      groupOut.push('  - name: 故障转移', '    type: fallback', '    proxies:');
      allMemberNames.forEach(n => groupOut.push('      - ' + n));
      groupOut.push('    url: https://www.gstatic.com/generate_204', '    interval: 300');
    }
    if (!present.has('SDK DNS')) {
      groupOut.push('  - name: SDK DNS', '    type: select', '    proxies:');
      ['自动选择', '故障转移', 'DIRECT', ...allMemberNames].forEach(n => groupOut.push('      - ' + n));
    }
  }
  if (groupOut.length) out.push('proxy-groups:', ...groupOut);
  // 未命中流量指向主 select 组（UI 通过 PUT /proxies/<组> 切换节点才生效）；无组时用 GLOBAL 兜底
  // 注意：present 是补建前的集合，有节点时 SDK DNS 必被补建，两者取或才是最终状态
  const hasSdkDns = present.has('SDK DNS') || allMemberNames.length > 0;
  const mainSel = hasSdkDns ? { name: 'SDK DNS' }
    : groups.filter(x => alive.has(x.name)).find(x => x.type === 'select');
  const mainGroup = mainSel ? mainSel.name : 'GLOBAL';
  // 进阶设置：规则集（rule-providers）+ 自定义规则优先于 GEOIP/MATCH（与安卓同语义）
  const provs = validProviders(adv.rules);
  const providers = { ...(parseSubscription(yaml)['rule-providers'] || {}) };
  for (const pv of provs) {
    if (Object.prototype.hasOwnProperty.call(providers, pv.key)) throw new Error('规则集名称冲突，原配置已保留');
    providers[pv.key] = {
      ...(pv.src === 'file' ? { type: 'file', path: path.join(RUNTIME, 'rules', pv.file) }
        : { type: 'http', url: pv.url, interval: pv.interval }),
      behavior: pv.behavior, format: pv.format
    };
  }
  if (Object.keys(providers).length) out.push(dumpSubscription({ 'rule-providers': providers }).trimEnd());
  // AI 站点直连：即便 TUN 开启也走真实 IP，避免代理机房 IP 触发 AI 风控（主进程 https 请求被内核接管前命中此规则）
  const ruleOut = ['rules:', '  - DOMAIN-SUFFIX,dmitai.com,DIRECT', ...customRuleLines(adv.rules, mainGroup)];
  provs.forEach(pv => ruleOut.push('  - RULE-SET,' + pv.key + ',' + policyOf(pv.policy, mainGroup)));
  // 国内直连两条一组：GEOSITE 按域名匹配（无需解析）+ GEOIP 带 no-resolve 只接裸 IP 连接。
  // 历史上这里只有 GEOSITE，理由是「fake-ip 下 GEOIP 会强制真实解析域名 → 国内 DNS 递归查海外权威 → DNS 泄漏」；
  // 那个理由只对【不带 no-resolve】的 GEOIP 成立，带了 no-resolve 就不解析域名，顾虑消失（详见下方实测）
  // 全局代理（adv.globalMode）：省略 CN 直连，让除 dmitai/自定义规则外的一切流量经 MATCH 走主组——
  // 与安卓同语义。恒用 rule 模式而非 mihomo 原生 global，否则原生 global 会绕过全部 rules 使 dmitai 直连失效
  if (!adv.globalMode) {
    ruleOut.push('  - GEOSITE,CN,DIRECT');
    // 但 GEOSITE 只按域名匹配，接不住「App 拿到裸 IP 直接连」的国内流量 —— 淘宝系用 AMDC（自研 httpdns），
    // 服务端直接回一串 IP，App 连 IP 时根本不发 DNS 查询。真机实证（2026-10-31 logcat，SM-F9660）：
    // 域名类国内流量本来就正常（311 条命中 GeoSite(CN) using DIRECT，含 taobao/alicdn/tbcdn.cn/aliyuncs），
    // 但另有 346 条裸 IP 连接全部命中 Match 走节点，其中 72 个 IP / 206 次连接（59.5%）目标是大陆 IP：
    // 106.11.x、59.82.x（杭州阿里）、118.112/182.140/220.167/222.211/110.185（四川电信 IDC）、
    // 119.0.x（电信）、203.119.238.x（阿里）、54.223.202.62（AWS 北京）。这就是「手机开淘宝走了代理」的形状。
    // 补一条 GEOIP 兜底，且**必须带 no-resolve**：只匹配「本来就是真实 IP」的连接，fake-ip 的域名连接会被跳过
    // ⇒ 不触发真实解析，上面那条 DNS 泄漏顾虑不成立（GEOSITE 已先把域名类国内流量吃掉，轮不到 GEOIP 解析）。
    // 本机实测（core.exe v1.19.31 + bin/GeoIP.dat + geodata-mode:true，GeoIP records: 19046 / GeoSite records: 117155）：
    //   106.11.226.85 / 59.82.99.43 / 119.0.101.218 / 203.119.238.25 → match GeoIP(cn) using DIRECT
    //   境外对照 1.1.1.1 / 8.8.8.8 / www.google.com → match Match 走主组（没被误判成国内）
    //   已知残留：cdn.ynuf.aliapp.org（阿里风控，不在 geosite:cn 里）带 no-resolve 时仍走主组，
    //   要接住它就得去掉 no-resolve（= 让所有未命中域名都真实解析，DNS 泄漏回来），权衡后不去
    // 与 baseCfg() 的 geodata-mode: true 同生同灭：库不可用时两条都不出（见 geoIpDbReady），
    // 否则内核会去 GitHub 下 GeoIP.dat（国内下不动）⇒ 整份配置加载失败，用户直接连不上
    if (geoIpDbReady()) ruleOut.push('  - GEOIP,CN,DIRECT,no-resolve');
  }
  ruleOut.push('  - MATCH,' + mainGroup, '');
  out.push(...ruleOut);
  // 基础配置头（mixed-port/external-controller 等）由客户端控制，模板透传段夹在中间，节点/组/规则在后
  // 返回最终配置字符串，由调用方统一加密落盘（明文不落盘）
  return [...baseCfg(), '', ...(extra.length ? [...extra, ''] : []), ...out].join('\n');
}
const subRawFile = path.join(RUNTIME, 'sub-raw.yaml'); // 旧版订阅原文明文路径：仅用于首次自动迁移到 sub-raw.enc，平时不再读写
// 只向当前账号文档返回节点白名单元数据，不外送协议凭据。
ipcMain.handle('get-config-nodes', async (e, owner) => {
  const epoch = accountEpoch;
  const binding = accountDocument(e);
  const check = () => {
    assertAccount(epoch);
    assertAccountDocument(e, binding);
    assertSession(e, owner);
  };
  check();
  const yaml = await readConfigYaml();
  check();
  if (!yaml || isBootstrapShell(yaml)) return { proxies: [], groups: [] };
  const doc = parseSubscription(yaml);
  const nodes = {
    proxies: doc.proxies.map(({ name, type, server, port }) => ({ name, type, server, port })),
    groups: (doc['proxy-groups'] || []).map(({ name, type }) => ({ name, type }))
  };
  check();
  return nodes;
});
// ── 登录凭据/订阅地址：主进程加密存储，渲染层 leveldb 不再持有敏感明文 ──
ipcMain.handle('get-token', async () => (await readSecrets()).token || '');
// set-token：写入登录凭证；渲染层带上登录邮箱时，顺带做「换号防线」。
// 账号确实变了 → 清掉上一个账号的节点数据（订阅原文 + 运行配置回到引导壳）。
// 只在【真的换号】时清：同一账号重登不动缓存，保留断网也能用缓存连上的能力。
// 为什么必须堵在这里：logout 只是其中一条路径。token 失效/401 时渲染层会直接回到登录页，
// 用户可以在【从不登出】的情况下登成另一个账号，此时 config.enc / sub-raw.enc 里还是 A 的节点，
// 而 rebuildAndReloadConfig 这类读取方用缓存时不看登录态 ⇒ B 会拿 A 的节点连出去，
// 流量全部记到 A 头上，B 的界面却一切正常，谁都看不出异常。
ipcMain.handle('set-token', (e, v, email, attempt) => {
  assertAttempt(e, attempt);
  const epoch = accountEpoch;
  return accountTransaction(async () => {
  assertAccount(epoch);
  const em = String(email || '');
  const prev = String((await readSecrets()).email || '');
  assertAccount(epoch);
  const patch = { token: String(v || ''), email: em };
  if (!em || prev !== em) {
    patch.subscribeUrl = '';
    resetFeedbackAccount();
    await clearAccountData();
    assertAccount(epoch);
  }
  await writeSecrets(patch);
  assertAccount(epoch);
  // prev 为空 = 本机从没记录过账号归属（老版本升级上来，或 migrate-legacy-secrets 只迁了 token
  // 没迁 email）。此时磁盘上可能正躺着上一个账号的 config.enc / sub-raw.enc，而它无法自证归属，
  // 所以一律按「外来」清掉：代价只是多拉一次订阅，换来的是不留任何串号口子。
  // 无邮箱不能证明缓存归属，按换号清理；本仓登录/注册均传邮箱与 attempt。
  // begin(login) already cleared the old account; preserve this account's in-flight attempt.
  // Also discard another account's failed attempt when reusing the already-saved account.
  if (em && observe('loginAccount') !== em && (prev !== em || observe('loginAccount'))) {
    observe('reset'); pendingConnectTrace = null;
  }
  assertAttempt(e, attempt);
  accountSession = { ...loginAttempt, id: attempt, epoch };
  return attempt;
  });
});
ipcMain.handle('get-sub-url', async () => (await readSecrets()).subscribeUrl || '');
ipcMain.handle('set-sub-url', (e, v, owner) => {
  assertSession(e, owner);
  const epoch = accountEpoch;
  return accountTransaction(async () => {
    assertAccount(epoch);
    assertSession(e, owner);
    await writeSecrets({ subscribeUrl: String(v || '') });
    assertAccount(epoch);
    assertSession(e, owner);
    return true;
  });
});
// 退出登录：清空加密存储里的凭据 + 上一个账号的节点数据（渲染层另行清理自己的 localStorage 残留）
ipcMain.handle('logout', (e, expectedToken) => {
  const epoch = accountEpoch;
  const invalidate = () => {
    advanceAccountEpoch();
    loginAttempt = null;
    accountSession = null;
    observe('reset');
    pendingConnectTrace = null;
    resetFeedbackAccount();
  };
  // 主动退出立即撤销；401 只能在串行队列里复核后撤销。
  if (expectedToken === undefined) invalidate();
  return accountTransaction(async () => {
    if (expectedToken !== undefined) {
      if (epoch !== accountEpoch) return false;
      const s = await readSecrets();
      if (epoch !== accountEpoch || !expectedToken || s.token !== expectedToken) return false;
      invalidate();
    }
    try { await writeSecrets({ token: '', subscribeUrl: '', email: '' }); }
    finally { await clearAccountData(); }
    return true;
  });
});
// 旧版 localStorage 凭据一次性迁入加密存储（已有值不覆盖，避免旧值盖新值）；渲染层收到返回后自行清除明文
ipcMain.handle('migrate-legacy-secrets', (e, s) => {
  const epoch = accountEpoch;
  return accountTransaction(async () => {
  assertAccount(epoch);
  const patch = {};
  const cur = await readSecrets();
  assertAccount(epoch);
  if (s && s.token && !cur.token) patch.token = String(s.token);
  if (s && s.subscribeUrl && !cur.subscribeUrl) patch.subscribeUrl = String(s.subscribeUrl);
  if (Object.keys(patch).length) await writeSecrets(patch);
  assertAccount(epoch);
  return true;
  });
});
// === 进阶设置 IPC（链式转发/路由规则/规则资源）===
ipcMain.handle('get-adv', () => loadAdv());
ipcMain.handle('set-adv', (e, a) => { saveAdv(a || {}); return true; });
ipcMain.handle('res-info', () => (loadAdv().resState || {}));
// 设置页版本号：实时取 app.getVersion()（= package.json version），保证显示与真实包版本同步
ipcMain.handle('get-version', () => app.getVersion());

// 复制诊断信息（与安卓版同构）：主进程状态快照，渲染层拼进结构化文本
function feedbackDiagSnapshot() {
  let svc = null;
  if (!(IS_WIN && isQuitting)) { try { svc = serviceState(); } catch {} }
  return {
    schemaVersion: 2,
    capturedAt: Date.now(),
    controller: { state: ctrlOwnCache.state || 'unknown', count: ctrlOwnCache.count, checkedAt: ctrlOwnCache.at },
    delayStats: { ...feedbackDelayStats },
    preloginCheckedAt: feedbackPreloginCheckedAt,
    version: app.getVersion(),
    // 平台名统一成复制文本口径（windows/macos/...），渲染层沙箱里拿不到 process.platform
    platform: process.platform === 'win32' ? 'windows' : (process.platform === 'darwin' ? 'macos' : process.platform),
    osName: os.type(), // Windows_NT / Darwin / Linux，沿用旧复制文本的 os= 前缀
    os: os.release(),
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    service: svc || 'unknown',
    // 提权失败归类（cancelled/script_missing/access_denied/policy_no_prompt/other，前缀 kill_ = 强杀那条路径；
    // none = 本次运行没失败过）+ 本次运行弹过几次 UAC + 服务 wrapper 是否还在（1 在 / 0 不在 / -1 读不到）。
    // 三项都只回枚举与计数，不回原始报文与路径：用户报「启动失败-需要管理员授权」时，
    // 光这三项就能定性，不用再等 client.log
    elevErr: lastElevErr,
    elevTries: elevTries,
    svcWrapper: IS_WIN ? (() => { try { return fs.existsSync(wrapperExe) ? 1 : 0; } catch { return -1; } })() : 'na',
    mixPort: getMixPort(),
    appUptime: Math.floor(process.uptime()),
  };
}
ipcMain.handle('diag-info', feedbackDiagSnapshot);
let feedbackPreloginRows = [];
let feedbackPreloginCheckedAt = 0;
let feedbackDelayStats = { total: 0, reachable: 0, slow: 0, timeout: 0, unloaded: 0, pending: 0, checkedAt: 0 };
// Only completed batches replace this snapshot; cancelled/failed/skipped rounds retain the last complete result.
// Counts refer to unique requested names, never serialize the names or individual timings.
let feedbackAccountEpoch = 0;
function resetFeedbackAccount() {
  feedbackAccountEpoch++;
  feedbackDelayStats = { total: 0, reachable: 0, slow: 0, timeout: 0, unloaded: 0, pending: 0, checkedAt: 0 };
}
function cacheFeedbackDelays(names, out) {
  const unique = new Set(names);
  if (unique.size > 1000000) return;
  const stats = { total: unique.size, reachable: 0, slow: 0, timeout: 0, unloaded: 0, pending: 0, checkedAt: Date.now() };
  for (const name of unique) {
    const v = Object.hasOwn(out, name) ? out[name] : null;
    if (Number.isFinite(v) && v >= 0) { stats.reachable++; if (v > 400) stats.slow++; }
    else if (v === -1) stats.timeout++;
    else if (v === -2) stats.unloaded++;
    else stats.pending++;
  }
  feedbackDelayStats = stats;
}
require('./feedback').registerFeedback({
  ipcMain, nativeImage: require('electron').nativeImage, app, getWindow: () => win,
  getDiag: feedbackDiagSnapshot, getPrelogin: () => feedbackPreloginRows,
  getIdentity: async () => {
    const s = await readSecrets();
    // Only an opaque local comparison key is retained; it never enters the payload.
    return { email: s.token ? String(s.email || '') : '', key: s.token ? require('crypto').createHash('sha256').update(String(s.token)).digest('hex') : '' };
  },
  getOperations: () => require('./operation-trace').snapshot(),
  getLoginAccount: () => require('./operation-trace').loginAccount(),
  runDiagnose: signal => cloud.runPreloginDiagnose(signal),
  rendererDir: path.join(__dirname, '..', 'renderer'),
});
// 剪贴板写入：file:// 页面 navigator.clipboard 不可靠，统一走主进程 clipboard 模块
ipcMain.handle('clipboard-write', (e, text) => { try { clipboard.writeText(String(text == null ? '' : text)); return true; } catch { return false; } });

// === OSS 远程更新（与安卓版同语义：remote>local 弹更新窗；txt 置 OSS 直连，不走内建代理）===
// 地址列表可经环境变量 SDKDNS_UPDATE_URL（逗号分隔）启动期覆盖，便于测试与换域
// 更新源仅留正确下发当前版本线的 appjposs OSS + R2 镜像。usermanual.infralinkplus.com / dash.dmitai.com 是自有 API
// 域名（经 sdkconfig.json 的 RemoteHosts 下发，与此处独立无关），但其 /sdkdns.txt 非当前版本线（usermanual 返 1.6.4 >
// 本地会误弹更新、dmitai 未部署该文件超时），故不作更新源；如需加回须先在两者部署与本地一致的 windows_version 清单
const UPDATE_URLS = (process.env.SDKDNS_UPDATE_URL || 'https://appjposs.oss-ap-northeast-1.aliyuncs.com/sdkdns.txt,https://pub-03e3004739aa46d1af411ff0f602320a.r2.dev/sdkdns.txt').split(',').map(s => s.trim()).filter(u => /^https:\/\//i.test(u)); // 只保留 https 地址（含环境变量注入的）
const UPDATE_TTL = 12 * 3600 * 1000; // 自动检查 TTL 12h → 一天最多提醒 2 次；手动检查绕过
const updStateFile = path.join(app.getPath('userData'), 'upd.json');
let updLastOk = 0;
const { loadUpdateTimestamp, firstValidUpdate, assertInstallerOpened } = require('./update-policy');
try { updLastOk = loadUpdateTimestamp(JSON.parse(fs.readFileSync(updStateFile, 'utf8')).lastOk, Date.now()); } catch (e) {}
function httpGetText(url) {
  return new Promise((res, rej) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': '(https://sdkdns.com)' }, timeout: 8000 }, r => {
      if (r.statusCode !== 200) { r.resume(); return rej(new Error('http ' + r.statusCode)); }
      let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); r.on('error', rej);
    });
    req.on('timeout', () => { req.destroy(); rej(new Error('timeout')); });
    req.on('error', rej);
  });
}
ipcMain.handle('check-update', async (e, force) => {
  const out = { hasUpdate: false, local: app.getVersion() };
  try {
    if (!force && updLastOk && Date.now() - updLastOk < UPDATE_TTL) { out.skipped = true; return out; } // TTL 内不发请求
    const update = await firstValidUpdate(UPDATE_URLS, httpGetText, out.local);
    updLastOk = Date.now(); // 仅成功才起 TTL；失败下次启动仍会重试
    try { fs.writeFileSync(updStateFile, JSON.stringify({ lastOk: updLastOk })); } catch (e2) {}
    Object.assign(out, update);
  } catch (err) { out.error = String((err && err.message) || err); }
  return out;
});
// 更新包下载（进度经 update-progress 推送）→ SHA-256 完整性校验 → 调起 NSIS 安装器
let updDownloading = false;
ipcMain.handle('start-update', async (e, url, sha256) => {
  // 仅允许 https：http 明文下载可被中间人换包，直接拒绝
  if (updDownloading || typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
  const wantHash = /^[0-9a-f]{64}$/.test(String(sha256 || '').trim().toLowerCase()) ? String(sha256).trim().toLowerCase() : '';
  updDownloading = true;
  const push = (pct, msg) => { try { win && win.webContents.send('update-progress', pct, msg || ''); } catch (e2) {} };
  try {
    const r = await new Promise((res, rej) => {
      const mod = url.startsWith('https:') ? https : http;
      const req = mod.get(url, { headers: { 'User-Agent': '(https://sdkdns.com)' }, timeout: 15000 }, x => res(x));
      req.on('timeout', () => { req.destroy(); rej(new Error('timeout')); });
      req.on('error', rej);
    });
    if (r.statusCode !== 200) throw new Error('http ' + r.statusCode);
    const total = parseInt(r.headers['content-length'] || '0', 10) || 0;
    const file = path.join(app.getPath('temp'), 'sdkdns-update-setup.exe');
    let got = 0, lastPct = -1;
    await new Promise((res, rej) => {
      const ws = fs.createWriteStream(file);
      const fail = er => { ws.destroy(); rej(er); };
      r.on('data', c => {
        got += c.length;
        if (total > 0) { const pct = Math.floor(got * 100 / total); if (pct !== lastPct) { lastPct = pct; push(pct); } }
      });
      r.on('error', fail);
      ws.on('error', fail);
      ws.on('finish', () => res());
      r.pipe(ws);
    });
    push(100, 'done');
    // 完整性校验：提供了 sha256 就强校验，不一致=可能传输损坏或被掉包，删包拒装
    if (wantHash) {
      const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (got !== wantHash) {
        try { fs.unlinkSync(file); } catch {}
        console.error('[update] SHA-256 校验失败: want=' + wantHash + ' got=' + got + '，已删除更新包并中止安装');
        push(-1, '更新包完整性校验失败（SHA-256 不一致），已中止安装，请重试');
        return false;
      }
      console.log('[update] SHA-256 校验通过');
    } else {
      console.warn('[update] 远端未提供 windows_sha256，跳过完整性校验（建议尽快在 OSS 更新配置中补充）');
    }
    assertInstallerOpened(await shell.openPath(file)); // 仅空字符串表示安装器确已调起
    setTimeout(() => app.quit(), 1500); // 安装器已调起：退出旧实例，避免新旧进程冲突（用户取消安装可从菜单重新打开）
    return true;
  } catch (err) {
    push(-1, String((err && err.message) || err));
    return false;
  } finally { updDownloading = false; }
});
// 规则资源下载：按镜像列表逐个尝试，写入 RUNTIME\rules（mrs）或 RUNTIME（geo 库）
ipcMain.handle('res-fetch', async (e, file, urlsJson, dest) => {
  // 文件名净化：只取最后一段，防 ../ 路径穿越写到规则目录之外
  const safeName = path.basename(String(file || ''));
  if (!safeName || safeName === '.' || safeName === '..') return { ok: false, file, err: '文件名非法' };
  let urls;
  try { urls = JSON.parse(urlsJson); } catch { return { ok: false, file: safeName, err: 'urls 解析失败' }; }
  const dir = dest === 'home' ? RUNTIME : path.join(RUNTIME, 'rules');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  let geoError = null;
  for (const url of urls) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 20000);
      const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SDKDNS-Client' } });
      clearTimeout(t);
      if (!r.ok) throw new Error('http ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      if (dest === 'home' && safeName.toLowerCase() === 'geosite.dat') {
        installGeoSite(path.join(RUNTIME, 'GeoSite.dat'), buf);
      } else {
        if (!buf.length) throw new Error('空文件');
        fs.writeFileSync(path.join(dir, safeName), buf);
      }
      const a = loadAdv();
      a.resState = a.resState || {};
      a.resState[safeName] = { size: buf.length, ts: Date.now() };
      saveAdv(a);
      console.log('[res] 下载成功:', safeName, buf.length, '字节');
      return { ok: true, file: safeName, size: buf.length, ts: Date.now() };
    } catch (err) {
      if (err instanceof GeoSiteError) { geoError = err; console.warn('[res] GeoSite:', err.code); continue; }
      console.warn('[res]', safeName, url, '->', err.message);
    }
  }
  if (geoError) return { ...geoFailure(geoError), file: safeName, err: geoError.message };
  return { ok: false, file: safeName, err: '所有镜像均失败' };
});
// 规则集本地文件：选择后复制到 RUNTIME\rules（rule-providers file 型从该目录读取，与安卓 pickProvFile 同语义）
ipcMain.handle('pick-prov-file', async () => {
  try {
    const r = await dialog.showOpenDialog({ title: '选择规则集文件', properties: ['openFile'] });
    if (r.canceled || !r.filePaths.length) return { ok: false };
    const base = path.basename(r.filePaths[0]);
    if (!base || base.includes('..') || base.includes('/')) return { ok: false, err: '文件名不合法' };
    const dir = path.join(RUNTIME, 'rules');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(r.filePaths[0], path.join(dir, base));
    console.log('[进阶] 规则集文件已复制:', base);
    return { ok: true, file: base };
  } catch (e) { return { ok: false, err: e.message }; }
});
// 混合代理端口（SOCKS5/HTTP 共用）读取/修改；修改持久化到 settings.json，重连内核后生效
ipcMain.handle('get-mix-port', () => getMixPort());
// 渲染层连 /traffic WebSocket 要用控制器端口（每装机随机，不能再写死 9090）
ipcMain.handle('get-ctrl-port', () => getCtrlPort());
ipcMain.handle('set-mix-port', (e, port, id) => settingMutation(e, id, async () => {
  const p = parseInt(port, 10);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, error: '端口必须是 1-65535 的整数' };
  if (p === getMixPort()) return { ok: true, changed: false };
  // 别撞自己的另外两个本地端口：控制器端口（每装机随机，用户不知道具体值）与内建代理 7999。
  // 撞上的后果是内核起不来或控制通道失效，而用户只会看到"连不上"，查不出是自己填的端口造成的
  if (p === getCtrlPort() || p === 7999) return { ok: false, error: '这个端口本客户端自己在用，请换一个' };
  const s = loadSettings();
  s.mixPort = p;
  saveSettings(s);
  mixPortCache = p;
  // config.yaml / config.enc 立即同步，下次启动内核即用新端口。
  // ⚠️ 原来这里写的是 syncMixPortToConfig()——不传参数：函数只是拼了个没人接收的字符串返回，
  // 实际一个字节都没同步（注释却写着"立即同步"）。必须读出来、改完再写回才真的生效
  try {
    const cfg = await readConfigYaml();
    assertNotQuitting();
    if (cfg) writeConfigYaml(syncMixPortToConfig(cfg));
  } catch (e2) { console.error('[端口] 配置同步失败:', e2.message); }
  assertNotQuitting();
  const running = serviceState() === 'RUNNING';
  if (running) {
    // 内核运行中：正在跑的实例不会热切换监听端口，但系统代理注册表先切到新端口，
    // 用户重连后无缝衔接；不重连则系统代理暂时失效，渲染层会提示
    try {
      const out = execFileSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyEnable'], { windowsHide: true }).toString();
      if (/ProxyEnable\s+REG_DWORD\s+0x1/i.test(out) && !setSystemProxy(true)) return { ok: false, error: '系统代理更新失败，请检查 Windows 代理设置' };
    } catch { return { ok: false, error: '无法读取系统代理设置，请检查 Windows 代理设置' }; }
  }
  return { ok: true, changed: true, running };
}));
// === 开机启动（Windows 登录项） ===
ipcMain.handle('get-launch-at-startup', () => app.getLoginItemSettings().openAtLogin === true);
ipcMain.handle('set-launch-at-startup', (e, on) => {
  app.setLoginItemSettings({ openAtLogin: !!on });
  return app.getLoginItemSettings().openAtLogin === true;
});
// === 局域网共享代理 ===
ipcMain.handle('get-allow-lan', () => getAllowLan());
ipcMain.handle('get-lan-info', () => ({ ip: lanIp(), port: getMixPort() }));
ipcMain.handle('set-allow-lan', (e, on, id) => settingMutation(e, id, async () => {
  const s = loadSettings();
  if (s.allowLan === !!on) return { ok: true, changed: false };
  s.allowLan = !!on;
  saveSettings(s);
  // ⚠️ 原来这里写的是 syncAllowLanToConfig()——不传参数：函数只拼了个没人接收的字符串返回，
  // 实际一个字节都没同步（注释却写着"立即同步"），与 set-mix-port 是同一个既有 bug。
  // 实际无害是因为每条消费路径（startCore / rebuildAndReloadConfig）都会重新 sync，但留着就是下一个人的坑
  try {
    const cfg = await readConfigYaml();
    assertNotQuitting();
    if (cfg) writeConfigYaml(syncAllowLanToConfig(cfg));
  } catch (e2) { console.error('[局域网] 配置同步失败:', e2.message); }
  assertNotQuitting();
  const running = serviceState() === 'RUNNING';
  if (running) {
    // 内核运行中热应用：mihomo 支持 PATCH /configs 运行时切换 allow-lan（自动重建监听）
    try {
      const r = await apiPatch('/configs', { 'allow-lan': !!on });
      if (r.status >= 400) return { ok: false, error: '内核应用失败（HTTP ' + r.status + '）' };
    } catch (err) {
      return { ok: false, error: '内核应用失败：' + (err.message || err) };
    }
  }
  return { ok: true, changed: true, running };
}));
// 读数类 IPC 统一先验归属：foreign 时回空值而不是别人客户端的数据。
// 不验的后果是把别人那份订阅的组名/节点数、别人的连接数与内存占用当成自己的画进界面，
// 渲染层还会拿着别人的组名去切节点（见 switch-proxy 的闸门）
ipcMain.handle('get-proxies', async () => {
  const own = await ctrlState(null);
  if (own.state === 'foreign') {
    console.error('[控制器] 归属异常(foreign)，拒绝读取代理表; count=' + own.count);
    return null; // 渲染层 findMainGroup 收到 null 时把 mainGroup 置空，不再尝试切换
  }
  const r = await apiGet('/proxies');
  return JSON.parse(r.body);
});
// /memory 是流式推送端点（持续输出一行行 JSON），不能像普通 API 那样等 end，
// 读到首个 inuse>0 的有效值就立即断开返回
function getMemoryOnce() {
  return new Promise((res, rej) => {
    let done = false, r, buf = '', lastValid = null;
    const finish = (err, val) => { if (done) return; done = true; try { r.destroy(); } catch {} err ? rej(err) : res(val); };
    r = http.get(CTRL + '/memory', x => {
      x.on('data', c => {
        buf += c;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const j = JSON.parse(line);
            if (j && j.inuse > 0) return finish(null, j);
            lastValid = j;
          } catch {}
        }
      });
      x.on('end', () => finish(null, lastValid || { inuse: 0 }));
    });
    r.on('error', e => finish(e));
    r.setTimeout(2000, () => finish(null, lastValid || { inuse: 0 }));
  });
}
ipcMain.handle('get-memory', async () => {
  try {
    if ((await ctrlState(null)).state === 'foreign') return null; // 别人内核的内存占用不是我们的
    return await getMemoryOnce();
  } catch { return null; }
});
// 活跃连接数：mihomo GET /connections 返回当前连接列表，只回传数量
ipcMain.handle('get-connections', async () => {
  try {
    if ((await ctrlState(null)).state === 'foreign') return 0;
    const r = await apiGet('/connections');
    const j = JSON.parse(r.body);
    return (j.connections || []).length;
  } catch { return 0; }
});
// 切节点。返回值：HTTP 状态码（2xx = 成功）；-2 = 控制端口被别的代理软件占用（没动手，绝不去改别人的节点）；
// -3 = 我们自己的内核处于引导壳（还没加载节点，切不了）。两种都由渲染层换成人话提示，
// 不再出现「界面显示切换成功、流量其实没变」这种静默失败
ipcMain.handle('switch-proxy', (e, group, name, id) => connectionMutation(e, id, async () => {
  const own = await ctrlState([name, group], true); // force：切换是用户主动动作，不能吃 4s 前的归属结论
  if (own.state === 'foreign') {
    console.error('[切换] 控制端口被别的代理软件占用，拒绝切换（不去动别人的节点）; count=' + own.count);
    return -2;
  }
  if (own.state === 'shell') {
    console.error('[切换] 内核处于引导壳（无节点），拒绝切换; count=' + own.count);
    return -3;
  }
  const r = await apiPut('/proxies/' + encodeURIComponent(group), { name });
  // 切换成功后主动断开旧连接：mihomo 切节点只影响新建连接，浏览器 keep-alive/HTTP2
  // 等已建立的长连接仍走旧节点（表现为"切了 IP 不变"）；DELETE /connections 强制重连走新节点
  assertNotQuitting();
  if (r.status >= 200 && r.status < 300) {
    try { await apiDelete('/connections'); } catch (err) { if (coreCancelled(err)) throw err; }
  }
  return r.status;
}));
// 节点延迟测试：TCP 连接握手计时（无需内核运行）
ipcMain.handle('test-node-delay', (e, host, port, timeout) => {
  return new Promise(resolve => {
    if (!host || !port) return resolve(-1);
    const t = timeout || 2000;
    const start = Date.now();
    const sock = new net.Socket();
    let done = false;
    const finish = ms => { if (!done) { done = true; try { sock.destroy(); } catch {} resolve(ms); } };
    sock.setTimeout(t);
    sock.once('connect', () => finish(Date.now() - start));
    sock.once('timeout', () => finish(-1));
    sock.once('error', () => finish(-1));
    try { sock.connect(port, host); } catch { finish(-1); }
  });
});
// 节点真实测速：走 mihomo 完整代理链路（TCP + 协议握手 + 认证 + 真实 HTTP 请求），
// 能真实反映节点是否可用。纯 TCP 握手只能证明端口可达，不代表代理能用（节点失效/被干扰时 TCP 依然快）
// 返回值：>=0 真实延迟 ms；-1 探测超时（504，节点确实不通）；-2 控制器不认识这个节点名（404）
// -2 必须与 -1 分开：404 说明「问的人不对」（内核处于引导壳 / 控制端口被别的 clash 客户端占着），
// 节点本身可能是好的，渲染成红色「超时」是假信息（详见 controllerOwnership 注释）
function proxyDelayOnce(name, timeout) {
  const t = timeout || 5000;
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (!done) { done = true; resolve(v); } };
    const p = CTRL + '/proxies/' + encodeURIComponent(name) + '/delay?url=' +
      // 测试 URL 与自动选择/故障转移组同口径（2026-10-31 用户指定 gstatic），由内核解析、不吃系统 DNS。
      // 历史实测备查：gstatic↔cp.cloudflare 经节点探测延迟一致（197/208、308/317，死节点都 504），
      // 两者互换都不是「全超时」的根因；本地解析路径的劫持隐患只影响直连档 canary（仍 cp.cloudflare）
      encodeURIComponent('https://www.gstatic.com/generate_204') + '&timeout=' + t;
    const req = http.get(p, x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', () => {
        try {
          const j = JSON.parse(d);
          if (x.statusCode === 200 && typeof j.delay === 'number') { fin(j.delay); return; }
          fin(x.statusCode === 404 ? -2 : -1);
        } catch { fin(-1); }
      });
    });
    req.on('error', () => fin(-1));
    req.setTimeout(t + 2000, () => { try { req.destroy(); } catch {} fin(-1); });
  });
}
// 验明控制器端口上应答的到底是不是本客户端的内核。
// 端口现在每装机随机（见 initCtrlPort），但归属校验必须保留：随机只把碰撞概率压低，不能保证为零；
// 而「引导壳」这一类（内核被 SCM 单独拉起时手里只有空 proxies）与端口无关，同样要靠它区分。
// 历史上写死 9090（mihomo / Clash 全家的默认 external-controller 端口）时，本机另有 clash 家族客户端在跑就会冒名应答：
// 只看 /version 有没有 200 就判「内核在跑」→ 批量测速跳过起内核 → 每个节点的
// /proxies/<name>/delay 都吃 404 → proxyDelayOnce 一律 -1 → 全表刷红「超时」。
// 本机实证（用一个只回 /version + 对任何 delay 请求返 404 的冒名控制器）：73 行里 65 行在 3 秒内变「超时」，
// 而这些节点在真内核上实测有 49 个是好的。真实测速不可能 3 秒跑完 73 个节点——这就是识别特征。
// 判据用「认不认识我们的东西」而不是版本号：主组名可能被订阅模板改名，所以节点名也当证据。
// names 只用于计数比对，不回传、不落盘（节点名内嵌真实凭据）。
const MAIN_GROUP = 'SDK DNS';
// 我方配置的「身份证据」：从主进程自己的配置里取全部 `- name:` 值（节点名 + 组名）。
// 只认 MAIN_GROUP 是不够的：订阅模板改了主组名时，我们自己那个装着真实节点的内核会被判成 foreign，
// 于是所有写入被闸门拦死，表现为「连上了但什么都改不了」。节点名内嵌真实凭据、几乎不可能与别的
// 客户端重合，拿它当证据比组名可靠。只在内存比对，不回传、不落盘、不进日志。
// 缓存为空时主动读一次配置：客户端刚启动、还没走过任何读配置路径时 cfgCache 是空的，
// 此时若不读就会拿不到证据 ⇒ 把我们自己的内核误判成 foreign ⇒ 闸门拦掉本该放行的写入
let ownNameCache = { cfg: null, set: null };
const yamlNameOf = v => String(v == null ? '' : v).trim().replace(/^["']|["']$/g, '');
async function ownNames() {
  let cfg = cfgCache;
  if (!cfg) { try { cfg = await readConfigYaml(); } catch { cfg = null; } }
  if (!cfg) return null;
  if (ownNameCache.cfg === cfg && ownNameCache.set) return ownNameCache.set;
  const set = new Set();
  for (const line of String(cfg).split('\n')) {
    // 两种写法都要认，与 buildConfigFromSub 收节点名的口径一致：
    //   块式  - name: xxx
    //   流式  - { name: "xxx", type: ss, server: … }   ← 本机真实订阅（面板模板）就是流式，
    // 只认块式的话 74 个节点名一个都收不到，身份证据只剩 3 个组名（实测踩过）
    const nm = line.match(/^\s*-\s*name:\s*(.+)/) || line.match(/^\s*-\s*\{.*?\bname:\s*([^,}]+)/);
    if (nm) { const n = yamlNameOf(nm[1]); if (n) set.add(n); }
  }
  ownNameCache = { cfg, set };
  return set.size ? set : null;
}
// 归属判据（纯逻辑，不发请求）：给定 /proxies 返回的 proxies 映射，判 ours / foreign / shell
async function classifyProxies(ps, names) {
  const keys = Object.keys(ps || {});
  if (ps && ps[MAIN_GROUP]) return 'ours';
  const own = await ownNames();
  const asked = Array.isArray(names) ? new Set(names) : null;
  if (keys.some(k => (own && own.has(k)) || (asked && asked.has(k)))) return 'ours';
  // 引导壳 vs 陌生客户端：壳是 proxies: [] 起的，/proxies 只剩 mihomo 内建项；
  // 陌生客户端带着自己那份订阅，会有我们不认识的组与节点。按"有没有非内建项"判，比按条目数判准。
  // 内建项清单用 CORE_BUILTIN_PROXIES（本机实证：bin/core.exe v1.19.31 以引导壳起、GET /proxies
  // 恰好返回这 7 个：COMPATIBLE | DIRECT | GLOBAL | PASS | PASS-RULE | REJECT | REJECT-DROP）。
  // ⚠️ 旧实现写的是 /^(DIRECT|REJECT|COMPAT|GLOBAL|PASS|全球直连)$/ —— 带尾锚点，
  // COMPATIBLE / PASS-RULE / REJECT-DROP 这三个都匹配不上，于是真·引导壳会被判成 foreign，
  // 用户看到的是「请关闭其他代理软件」而不是「请重连一次」（两种都不是超时，但指引反了）。
  const nonBuiltin = keys.filter(k => !CORE_BUILTIN_PROXIES.includes(k) && k !== '全球直连');
  return nonBuiltin.length ? 'foreign' : 'shell';
}
async function controllerOwnership(names) {
  let ps = null;
  try {
    const r = await apiGet('/proxies');
    if (r.status !== 200) return { state: 'down', count: 0 };
    ps = (JSON.parse(r.body) || {}).proxies || {};
  } catch { return { state: 'down', count: 0 }; }
  return { state: await classifyProxies(ps, names), count: Object.keys(ps).length };
}
// 一次性探测【任意端口】上的归属。只用于 initCtrlPort 的首次迁移：判断旧默认端口 9090 上
// 此刻跑着的是不是我们自己的内核（是就沿用该端口，升级瞬间不打断用户正在用的连接）。
// 不走 apiGet（那用的是 CTRL，此刻还没定下来）
function probeOwnershipAt(port) {
  return new Promise(res => {
    let done = false;
    const fin = v => { if (!done) { done = true; res(v); } };
    const r = http.get('http://127.0.0.1:' + port + '/proxies', x => {
      let d = '';
      x.on('data', c => d += c);
      x.on('end', async () => {
        try {
          if (x.statusCode !== 200) return fin('down');
          fin(await classifyProxies((JSON.parse(d) || {}).proxies || {}, null));
        } catch { fin('down'); }
      });
    });
    r.on('error', () => fin('down'));
    r.setTimeout(2000, () => { try { r.destroy(); } catch {} fin('down'); });
  });
}
// 归属查询（带 4s 缓存，见文件头 CTRL_OWN_TTL 注释）。force=true 用于「归属刚可能变过」的场合：
// 批量测速每轮开头、补推前的检查、起停内核之后——这些地方吃缓存会拿上一轮的结论做本轮的决定
async function ctrlState(names, force = false) {
  const now = Date.now();
  if (!force && ctrlOwnCache.state && now - ctrlOwnCache.at < CTRL_OWN_TTL) return ctrlOwnCache;
  let s;
  try { s = await controllerOwnership(names); } catch { s = { state: 'down', count: 0 }; }
  ctrlOwnCache = { state: s.state, count: s.count, at: Date.now() };
  return ctrlOwnCache;
}
ipcMain.handle('controller-status', async (e, names) => {
  try { return await controllerOwnership(Array.isArray(names) ? names : null); }
  catch { return { state: 'down', count: 0 }; }
});
// 批量真实测速：内核未运行时临时以普通模式启动（不影响连接状态），测完释放；
// 若用户在此期间发起连接（startCore），通过 cancelled 标志提前中止并释放临时内核
ipcMain.handle('test-proxy-delays', async (e, names) => {
  const accountEpoch = feedbackAccountEpoch;
  const out = {};
  if (!Array.isArray(names) || !names.length) return out;
  // 归属先行：foreign 时一个节点都不探（探了也全是 404 → 假超时），也不去临时起内核——
  // 起得来的内核同样绑不上被占的控制端口，白折腾一轮启停还把服务状态搅乱。
  // 这里同时顶掉了原来的 coreAlive()：只看 /version 有没有应答，冒名控制器一样骗得过去
  const own = await ctrlState(names, true);
  if (own.state === 'foreign') {
    console.error('[测速] 控制端口被别的代理软件占用，跳过整轮; count=' + own.count);
    return out;
  }
  const wasAlive = own.state !== 'down'; // shell 也算"内核在跑"：它就是我们自己的空壳，探出来的 404 由渲染层显示为灰点
  let benchLease = null;
  if (!wasAlive) { try { await startCore(false, { allowInstall: false, temp: true, captureLease: lease => { benchLease = lease; } }); } catch (err) {
    if (benchLease) { try { await coreLifecycle.releaseTemporary(benchLease, ctx => coreContext.run(ctx, () => stopCoreOperation())); } catch {} }
    return err instanceof GeoSiteError ? geoFailure(err) : out;
  } }
  const ctl = { cancelled: false };
  delayTest = ctl;
  try {
    let idx = 0;
    async function worker() {
      while (idx < names.length && !ctl.cancelled && !isQuitting) {
        const name = names[idx++];
        // 已中止时把探测超时压到 1s：worker 只在这一发返回后才看得到 cancelled，
        // 用 5s 的话点「连接」要白等最多 5s 才释放临时内核（这条口径是原有的，A+B 改造时保留）
        const v = await proxyDelayOnce(name, ctl.cancelled ? 1000 : 5000);
        // 中止后拿到的结果一律丢弃（此刻内核可能正在被停或已停）：不进 out、也不推渲染层
        if (ctl.cancelled) break;
        out[name] = v;
        // 流式点亮（参照 Clash Verge Rev 的 DelayManager.scheduleItemFlush）：测完一个推一个，
        // 渲染层立刻换该行色点。旧实现整轮结束才一次性返回，第一个节点 0.x 秒就有结果，
        // 用户却要盯着整表灰点呼吸等最后一个死节点吃满 5s 超时（报障「等很久延迟才出来」的体感主因）。
        // 整轮返回值保留做对账：事件丢失（渲染层中途重载等）的键由收尾循环补齐
        try { e.sender.send('delay-one', { name, v }); } catch {}
      }
    }
    // 并发 8→10（2026-11-01 用户批准 A+B，参照 Verge Rev checkListDelay 的 worker 池上限 10）：
    // 整轮墙钟下限 = 死节点数 × 5s ÷ 并发，24 个死节点 15s→12s。204 探针载荷极小，10 并发的
    // ms 失真可接受（改后真机复测核对 delay_stats）；不做全并发——那会同时打满节点出口与内核调度，
    // 把红绿灯「量级 + 可达性」的 ms 口径弄脏
    await Promise.all(Array.from({ length: Math.min(10, names.length) }, worker));
    if (!ctl.cancelled && !isQuitting && accountEpoch === feedbackAccountEpoch) cacheFeedbackDelays(names, out);
  } finally {
    if (!isQuitting && benchLease) { try { await coreLifecycle.releaseTemporary(benchLease, ctx => coreContext.run(ctx, () => stopCoreOperation())); } catch {} }
    if (delayTest === ctl) delayTest = null;
  }
  return out;
});
// 登录前网络检测（L0-L4，零用户凭据）：编排与凭据隔离均在 cloud.js，主进程只做 IPC 透传 + 兜底
ipcMain.handle('prelogin-diagnose', async () => {
  try {
    const rows = await cloud.runPreloginDiagnose();
    // Cache only allowlisted primitives; feedback never initiates these network probes.
    feedbackPreloginRows = JSON.parse(require('./feedback').diagnostics({}, rows)).prelogin;
    feedbackPreloginCheckedAt = Date.now();
    return rows;
  } catch (e) {
    feedbackPreloginRows = [{ layer: 'L0', ok: false, ms: null, code: 'diag_error' }];
    feedbackPreloginCheckedAt = Date.now();
    return [{ layer: 'L0', name: '检测异常', ok: false, ms: null, code: 'diag_error', detail: String((e && e.message) || e).slice(0, 80) }];
  }
});
ipcMain.handle('win-minimize', () => { win?.minimize(); });
ipcMain.handle('win-close', () => { win?.close(); });
// 打开外部链接：沙箱 preload 里 shell 模块不可用，必须走主进程；只放行 http(s) 协议
ipcMain.handle('open-external', async (e, url) => {
  try {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  } catch (err) {
    console.error('[外链] 打开失败:', url, err.message);
    return false;
  }
});
// 模式切换热重载：用缓存订阅原文按当前 globalMode 标志重建 config.yaml 并让内核 force 重载，
// 保留 TUN 段与端口/局域网设置。仅在生效标志变化时调用（增删国内直连那两条：GEOSITE,CN + GEOIP,CN,no-resolve）
function rebuildAndReloadConfig() {
  return coreMutation(rebuildAndReloadConfigOperation);
}
async function rebuildAndReloadConfigOperation() {
  try {
    const subRaw = await readSubRaw();
    assertNotQuitting();
    let cfg = subRaw ? buildConfigFromSub(subRaw) : await readConfigYaml();
    assertNotQuitting();
    if (cfg == null) return false;
    if (!/external-controller:/.test(cfg)) cfg = baseCfg().join('\n') + '\n' + cfg;
    cfg = syncMixPortToConfig(cfg);
    cfg = syncAllowLanToConfig(cfg);
    cfg = syncCtrlPortToConfig(cfg); // 控制器端口：与 startCore 同口径，热重载后内核仍监听本机持久化的那个端口
    cfg = applyTunCfg(cfg, curTun);
    const ok = await injectRuntimeConfig(cfg, false, true); // Geo 复检后再提交；兼容密文 payload 与明文 path
    assertNotQuitting();
    if (curTun) { try { await apiPatch('/configs', { tun: TUN_CFG }); } catch (err) { if (coreCancelled(err)) throw err; } } // 重载后兜底恢复 TUN
    return ok;
  } catch (e) { if (e instanceof GeoSiteError || coreCancelled(e)) throw e; console.error('[mode] 配置热重载失败:', e.message); return false; }
}
// 恒用 mihomo rule 模式：“全局代理”通过重建配置时省略国内直连规则（GEOSITE,CN + GEOIP,CN,no-resolve 两条一起）
// 实现（与安卓同语义），而非 mihomo 原生 global——原生 global 会绕过全部 rules，
// 使 dmitai 直连规则失效、AI 流量走代理节点触发风控。
ipcMain.handle('set-mode', (e, mode, id) => connectionMutation(e, id, async () => {
  const global = mode === 'global';
  const a = loadAdv();
  const changed = !!a.globalMode !== global;
  try { if (changed) ensureRuntimeGeoSite(); } catch (err) { if (err instanceof GeoSiteError) return geoFailure(err); throw err; }
  const previous = a.globalMode;
  a.globalMode = global; saveAdv(a); // 持久化：startCore 重建配置时据此决定是否含 CN 直连
  try { await apiPatch('/configs', { mode: 'rule' }); } catch (err) { if (coreCancelled(err)) throw err; }
  assertNotQuitting();
  try { if (changed) await rebuildAndReloadConfigOperation(); }
  catch (err) {
    if (!(err instanceof GeoSiteError)) throw err;
    assertNotQuitting();
    a.globalMode = previous; saveAdv(a);
    return geoFailure(err);
  }
  return 200;
}));
ipcMain.handle('set-system-proxy', (e, enable, id) => connectionMutation(e, id, () => { if (!setSystemProxy(enable)) throw new Error('系统代理设置失败，请检查 Windows 代理设置后重试'); return true; }));
// 面板 API 统一分发（渲染层所有面板请求收敛到此）：主进程负责直连⇄内建代理故障转移 + RemoteHosts 轮换
// 业务统一 auto；保留显式 proxy/direct-first 与未迁移调用的 NoDirect 缺省策略。
const orderLedgerStore = createOrderLedgerStore({ file: path.join(app.getPath('userData'), 'order-writes.enc'), seal: safeSeal, open: safeOpen });
const orderLedger = createOrderWriteLedger({ load: orderLedgerStore.load, save: orderLedgerStore.save });
const orderGuard = createOrderRequestGuard({ ledger: orderLedger, getIdentity: async () => {
  const epoch = accountEpoch;
  const s = await readSecrets();
  assertAccount(epoch);
  return { email: s.email, token: s.token, epoch };
} });
ipcMain.handle('panel-request', async (e, p) => {
  try {
    if (!p || typeof p.url !== 'string' || !/^https:\/\//.test(p.url)) return { error: '请求地址非法' };
    const route = ['auto', 'proxy', 'direct-first'].includes(p.route) ? p.route : undefined;
    const r = await panelScopes.run(e, p, (request, signal) => orderGuard(request, signal, (req, sig) => cloud.apiRequest(req.url, {
      route, signal: sig,
      method: req.method || 'GET', headers: req.headers || {}, body: req.body || null, timeout: req.timeout || 15000
    })));
    return { status: r.status, body: r.body };
  } catch (err) {
    if (err?.code === 'SESSION_STALE') return { error: 'SESSION_STALE', category: 'SESSION_STALE' };
    return { error: (err && err.message) || '网络连接失败', category: operationCategory(err, 'network') };
  }
});
// ═══ AI 对话框（BYOK）：主进程独立 https 直连通道 ═══
// AI 站点(new-api/OpenAI 兼容)墙内可直连；若走内建代理(7999)会用节点机房 IP 触发 AI 风控，
// 故 AI 流量独立直连、不复用 NoDirect/内建代理路径。站点未配 CORS，渲染层不能直接 fetch，必须经主进程转发。
const AI_DEFAULT_BASE = 'https://ai.dmitai.com';
let aiAbortCtl = null; // 当前流式请求的 AbortController（停止按钮）
function aiResolveBase(custom) {
  const b = String(custom || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(b) ? b : AI_DEFAULT_BASE;
}
function aiHttpJson(method, baseUrl, apiPath, key, body) {
  return new Promise((res, rej) => {
    const u = new URL(baseUrl + apiPath);
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = https.request({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers }, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => { try { res({ status: r.statusCode, json: JSON.parse(d) }); } catch { res({ status: r.statusCode, json: null, raw: d }); } });
    });
    req.on('error', rej);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}
ipcMain.handle('ai-get-cfg', async () => { const s = await readSecrets(); return { key: s.aiKey || '', baseUrl: s.aiBaseUrl || '' }; });
ipcMain.handle('ai-set-cfg', async (e, cfg) => {
  await writeSecrets({ aiKey: String((cfg && cfg.key) || ''), aiBaseUrl: String((cfg && cfg.baseUrl) || '') });
  return true;
});
ipcMain.handle('ai-models', async () => {
  const sec = await readSecrets();
  const key = String(sec.aiKey || '').trim();
  if (!key) return { error: '未配置 API Key，请先在 AI 设置中填写' };
  try {
    const r = await aiHttpJson('GET', aiResolveBase(sec.aiBaseUrl), '/v1/models', key, null);
    if (r.status !== 200 || !r.json) return { error: '拉取模型失败 HTTP ' + r.status };
    return { models: ((r.json.data) || []).map(m => m && m.id).filter(Boolean) };
  } catch (err) { return { error: err.message }; }
});
ipcMain.handle('ai-chat', async (e, p) => {
  const sec = await readSecrets();
  const key = String(sec.aiKey || '').trim();
  if (!key) return { error: '未配置 API Key，请先在 AI 设置中填写' };
  const base = aiResolveBase(sec.aiBaseUrl);
  const data = JSON.stringify({ model: (p && p.model) || '', messages: (p && p.messages) || [], stream: true });
  return await new Promise(resolve => {
    const u = new URL(base + '/v1/chat/completions');
    const ctl = new AbortController();
    aiAbortCtl = ctl;
    let settled = false;
    const send = (ch, v) => { if (win) win.webContents.send(ch, v); };
    const finish = v => { if (!settled) { settled = true; aiAbortCtl = null; resolve(v); } };
    const req = https.request({
      hostname: u.hostname, port: u.port || 443, path: u.pathname, method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'Authorization': 'Bearer ' + key, 'Content-Length': Buffer.byteLength(data) }
    }, r => {
      if (r.statusCode !== 200) {
        let d = '';
        r.on('data', c => d += c);
        r.on('end', () => { send('ai-error', 'HTTP ' + r.statusCode + ' ' + d.slice(0, 300)); finish({ error: 'HTTP ' + r.statusCode }); });
        return;
      }
      let buf = '';
      r.on('data', chunk => {
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') { send('ai-done', null); finish({ ok: true }); return; }
          try {
            const j = JSON.parse(payload);
            const c0 = j.choices && j.choices[0];
            const delta = c0 && ((c0.delta && c0.delta.content) || c0.text) || '';
            if (delta) send('ai-chunk', delta);
          } catch {}
        }
      });
      r.on('end', () => { send('ai-done', null); finish({ ok: true }); });
      r.on('error', err => { send('ai-error', err.message); finish({ error: err.message }); });
    });
    req.on('error', err => { send('ai-error', err.message); finish({ error: err.message }); });
    req.setTimeout(120000, () => req.destroy(new Error('timeout')));
    req.write(data);
    req.end();
  });
});
ipcMain.handle('ai-stop', async () => { if (aiAbortCtl) { aiAbortCtl.abort(); aiAbortCtl = null; } return true; });
// 会话历史持久化（明文 JSON 存 userData，非凭据；用户可在 UI 手动清理）
const aiHistoryFile = path.join(app.getPath('userData'), 'ai-history.json');
ipcMain.handle('ai-get-history', async () => { try { return JSON.parse(fs.readFileSync(aiHistoryFile, 'utf-8')); } catch { return []; } });
ipcMain.handle('ai-save-history', async (e, list) => { try { fs.writeFileSync(aiHistoryFile, JSON.stringify(Array.isArray(list) ? list : [])); } catch {} return true; });
ipcMain.handle('ai-clear-history', async () => { try { fs.writeFileSync(aiHistoryFile, '[]'); } catch {} return true; });
// 云配置 UI 链接（Telegram 群/首页/当前 API 地址）
ipcMain.handle('cloud-links', () => cloud.getCloudLinks());
// 登录完成 → 切换到主界面
ipcMain.handle('login-complete', (e, operationId, owner) => {
  assertAttempt(e, owner);
  assertSession(e, owner);
  // Finish in main: loadFile destroys the login renderer before a trailing IPC can arrive.
  const current = observe('snapshot')?.latest;
  if (win && e.sender === win.webContents && e.senderFrame === e.sender.mainFrame && current?.kind === 'login' && current.id === operationId && current.stage === 'session') {
    observe('finish', operationId, 'succeeded');
  }
  if (!win || e.sender !== win.webContents || e.senderFrame !== e.sender.mainFrame) return false;
  loginAttempt = null; // 完成一次即消费，旧回调不可再次导航
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return true;
});

// === app lifecycle ===
// 单实例锁：多开会争抢同一个内核服务与系统代理注册表，任一个退出还会停服务/清代理连累其他实例；
// 第二个实例直接退出并把已有窗口唤到前台
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

app.whenReady().then(async () => {
  // 控制器端口必须第一个定下来（每装机随机 + 持久化）：之后所有内核交互（apiGet/startCore/补推/看门狗）
  // 都用它。已持久化的老装机走纯同步分支（只读一次 settings.json），不拖慢启动；
  // 只有首次迁移那一次会去探一下旧端口上跑的是不是我们自己的内核
  try { await initCtrlPort(); } catch (e) { console.error('[控制器] 端口初始化失败，沿用当前值:', e.message); }
  if (IS_WIN && isQuitting) return;
  // 系统关机/注销时放行关窗，避免隐藏窗口阻止关机（'shutdown' 事件并非所有平台都提供，包起来防抛）
  try { powerMonitor.on('shutdown', () => { isQuitting = true; }); } catch {}
  // host_scan 日志即写即删：目录监听（秒删）+ 30 秒轮询兜底（目录后建/监听失效时补位并重建监听）
  cleanHostScanLogs();
  watchHostScanLogs();
  hostScanTimer = setInterval(() => { if (IS_WIN && isQuitting) return; cleanHostScanLogs(); if (!hostScanWatch) watchHostScanLogs(); }, 30000);
  hostScanTimer.unref();
  // ── OSS 云配置初始化（拉取解密→内建代理就绪→API 地址探测，不阻塞窗口）──
  cloud.initCloud().catch(e => console.error('[云配置] 初始化失败:', e.message));

  // 引导壳补推：上次退出客户端时服务仍在跑、或内核崩溃被 SCM 单独拉起 → 内核手里只有空 proxies，
  // 表现为"托盘显示已连接但上不了网"。延后几秒执行，避开窗口首帧与云配置初始化的 CPU 争抢；
  // 全程只读探测 + 幂等注入，失败只落日志，绝不影响启动
  const startupWatchEpoch = shellWatchEpoch;
  startupResyncTimer = setTimeout(() => {
    if (isQuitting || startupWatchEpoch !== shellWatchEpoch) return;
    resyncRunningCore()
      .catch(e => console.warn('[配置] 补推异常:', e.message))
      // 启动这一次之后交给看门狗持续巡检：客户端一直开着时内核崩溃被 WinSW 自重启，
      // 原来没人补推（唯一恢复点是启动后这 4 秒），用户会一直断网到自己重启客户端为止。
      // 只在服务确实在跑时武装：没连过的客户端不该每 45s 白付一次 sc query
      // （连上时 startCore 会自行武装，断开时 stopCore 会停表）
      .finally(() => { if (IS_WIN && !isQuitting && startupWatchEpoch === shellWatchEpoch && serviceState() === 'RUNNING') startShellWatch(); });
  }, 4000);

  // ── 启动时残留系统代理检测与恢复（仅 Windows：读注册表判定，macOS 阶段 2 换 networksetup -getwebproxy）──
  // 场景：上次进程被强杀/崩溃，系统代理未被清除，再次启动时自动清理
  if (IS_WIN) try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const regOut = execFileSync('reg.exe', ['query', key], { windowsHide: true }).toString();
    const enableMatch = regOut.match(/ProxyEnable\s+REG_DWORD\s+0x(\d+)/i);
    const serverMatch = regOut.match(/ProxyServer\s+REG_SZ\s+(\S+)/i);
    if (enableMatch && parseInt(enableMatch[1], 16) === 1 && serverMatch) {
      const proxyServer = serverMatch[1];
      const myPort = String(getMixPort());
      // 仅当代理指向本应用的本地端口时才清除，避免误清用户手动设置的其他代理
      if (proxyServer === '127.0.0.1:' + myPort || proxyServer === 'localhost:' + myPort) {
        if (serviceState() !== 'RUNNING') {
          console.warn('[系统代理] 检测到残留代理指向本应用 (' + proxyServer + ')，内核未运行，自动清除');
          setSystemProxy(false);
        }
      }
    }
  } catch (e) {
    console.error('[系统代理] 启动时残留检测失败:', e.message);
  }

  win = new BrowserWindow({
    width: 960, height: 640, frame: false, resizable: false,
    show: false,                 // 首帧前不显示空壳：消除启动时约 1s 的"透明空框"（ready-to-show 才 show）
    backgroundColor: '#0f1015',  // 与登录页 body 主色一致，兜底防 show 瞬间与导航间隙白闪
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // 首帧渲染完成才显示；3s 兜底防 ready-to-show 异常丢失导致窗口永久不可见
  let shownOnce = false;
  win.once('ready-to-show', () => { shownOnce = true; console.log('[win] ready-to-show，显示窗口'); win.show(); });
  setTimeout(() => { if (!shownOnce && win) win.show(); }, 3000);

  // ── 系统托盘：Windows 用 WIN.ico，其他平台用 logo.png（.ico 不被 mac 原生图像栈支持）──
  // 右键菜单（显示主界面/退出），双击还原窗口。托盘建不起来（图标缺失/平台限制）不能连累主窗口，
  // 因此整段包 try/catch：失败只丢托盘，窗口照常加载
  try {
    tray = new Tray(APP_ICON);
    tray.setToolTip('SDKDNS');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: () => { if (win) { win.show(); win.focus(); } } },
      { type: 'separator' },
      { label: '退出', click: () => { isQuitting = true; app.quit(); } } // 唯一退出入口：点 X 只隐藏到托盘
    ]));
    tray.on('double-click', () => { if (win) { win.show(); win.focus(); } });
  } catch (e) {
    tray = null;
    console.error('[托盘] 初始化失败（不影响主窗口）:', e.message);
  }

  // 关闭按钮 = 隐藏到托盘后台保持连接（经典代理软件行为），退出须走托盘菜单；
  // before-quit 里 win.destroy() 会再次触发 close，用 isQuitting 区分避免死循环
  let balloonShown = false;
  win.on('close', e => {
    if (isQuitting) return;
    e.preventDefault();
    win.hide();
    // displayBalloon 是 Windows 独有 API，其他平台调用会抛错
    if (tray && IS_WIN && !balloonShown) { balloonShown = true; tray.displayBalloon({ title: 'SDKDNS', content: '已最小化到托盘，连接保持中；右键托盘图标可退出' }); }
  });
  win.setMenuBarVisibility(false);
  // F12 开关开发者工具（调试用）
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  // 渲染层错误收敛进主进程日志（含 CSP 违规），用户报障一份 client.log 全覆盖
  win.webContents.on('console-message', (e, level, message) => {
    if (level >= 2) console.error('[renderer]', message);
  });
  // 渲染进程崩溃自愈：闪退/OOM 自动重载（限 60s 内 3 次防循环），其余情况记录等待用户操作
  let crashReloads = [];
  win.webContents.on('render-process-gone', (e, details) => {
    console.error('[fatal] render-process-gone reason=' + details.reason + ' code=' + details.exitCode);
    if (['crashed', 'oom', 'killed'].includes(details.reason)) {
      const now = Date.now();
      crashReloads = crashReloads.filter(t => now - t < 60000);
      if (crashReloads.length < 3) {
        crashReloads.push(now);
        win.reload();
      } else {
        console.error('[fatal] 渲染进程反复崩溃，停止自动重载');
        dialog.showErrorBox('SDKDNS 异常', '界面进程反复崩溃，请从托盘退出后重新打开程序；若仍复现，请将 %AppData%\\SDKDNS\\log\\client.log 反馈给开发者。');
      }
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'login.html'));
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// 退出前停掉内核服务并清系统代理；preventDefault + 异步收尾，避免进程已退出而服务还在跑
app.on('before-quit', (e) => {
  e.preventDefault();
  isQuitting = true;
  coreLifecycle.invalidateForQuit();
  if (shutdownFlight) return shutdownFlight;
  stopShellWatch();
  stopHostScanLogs();
  if (delayTest) delayTest.cancelled = true;
  // Promise 微任务内开始，先发布 flight，抵挡同步重入；不 race 正常 stopCore。
  shutdownFlight = Promise.resolve().then(async () => {
    let builtinStopped = true;
    try { cloud.stopBuiltinProxy(); } catch { builtinStopped = false; console.error('[退出] builtin=unconfirmed'); }
    if (!IS_WIN) {
      try { await stopCore({ forceKill: false }); } catch {}
      app.exit(0);
      return;
    }
    let ok = false;
    try {
      const result = await require('./shutdown').cleanupWindows({
        now: Date.now, execFileSync, serviceId: SVC_ID,
        runStopTask: remaining => runCoreTask('sdkdnsCoreStop', STOP_TASK_FILE, stopTaskLines(), { shutdown: true, deadline: Date.now() + remaining }),
        installPending: () => {
          loadExternalTasks();
          for (const [name, flight] of externalTaskFlights) if (externalTaskDone(flight)) retireExternalTask(name);
          return installStillRunning() || externalTaskFlights.size > 0;
        },
        sleep: ms => new Promise(r => setTimeout(r, ms)),
        probeDown: ms => new Promise(resolve => {
          let done = false, req;
          const finish = down => { if (done) return; done = true; clearTimeout(timer); if (req) req.destroy(); resolve(down); };
          const timer = setTimeout(() => finish(false), ms);
          req = http.get(CTRL + '/version', res => { res.resume(); finish(false); });
          req.on('error', err => finish(err.code === 'ECONNREFUSED'));
        }),
        resetShell: () => { if (cfgEncrypted) writeBootstrapYaml(); ctrlOwnInvalidate(); },
        log: message => console.log(message)
      });
      ok = result.ok && builtinStopped;
    } catch { console.error('[退出] cleanup=unconfirmed'); }
    if (!ok) {
      // 不无限挂住 UI，也不谎称已停。非模态提示最多留 8 秒，然后按失败退出。
      const message = '安装可能仍在继续，内核停止未确认。未能确认内核和系统代理已完全关闭。请在 Windows 设置 → 网络和 Internet → 代理中关闭“使用代理服务器”；若网络仍异常，请重启 Windows。客户端将在 8 秒后退出。';
      console.warn('[退出] ' + message);
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 8000);
        require('electron').dialog.showMessageBox({ type: 'warning', title: '退出清理未完成', message, buttons: ['退出客户端'] })
          .then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); });
      });
    }
    app.exit(ok ? 0 : 1);
  }).catch(() => { console.error('[退出] cleanup=failed'); app.exit(1); });
  return shutdownFlight;
});
} // ← 单实例锁 else 块结束（拿到锁的实例才注册以上生命周期）
