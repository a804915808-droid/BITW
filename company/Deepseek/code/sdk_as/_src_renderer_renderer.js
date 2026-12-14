const $ = id => document.getElementById(id);
let coreRunning = false;
let mainGroup = null;
let allNodes = [];
let selectedNode = null;
let startTime = 0;
let memBusy = false;
let pageEpoch = 0;
const cancelAttempts = new Map();
let ctx2d, cvW, cvH;
const POINTS = 60;
const speedHist = { d: new Array(POINTS).fill(0), u: new Array(POINTS).fill(0) };

// ═══════════════════════════════════
//  初始化
// ═══════════════════════════════════
(async function init() {
  // 凭据去明文化：旧版 localStorage 的 token/subscribeUrl 一次性迁入主进程加密存储；subRaw 副本直接废弃
  if (!localStorage.getItem('secretsMigrated')) {
    try {
      await window.api.migrateLegacySecrets({ token: localStorage.getItem('token'), subscribeUrl: localStorage.getItem('subscribeUrl') });
      localStorage.removeItem('token'); localStorage.removeItem('subscribeUrl');
      localStorage.setItem('secretsMigrated', '1');
    } catch {}
  }
  try { localStorage.removeItem('subRaw'); } catch {} // 订阅原文已加密存主进程，leveldb 副本不再需要
  const token = await window.api.getToken();
  if (!token) { window.location.href = 'login.html'; return; }
  renderUserInfo();
  // 设置页底部版本号：主进程 app.getVersion() 实时取（= package.json version），与真实包版本永远同步
  window.api.getVersion().then(v => { const el = $('setVersion'); if (el) el.textContent = 'Version ' + v; }).catch(() => {});
  // 公告检查已并入订阅拉取成功后搭车执行（避免启动时独立请求与订阅拉取并发齐射源站）
  autoStart(true); // isStartup：拉取失败时自动退避重试（开机自启时网络可能未就绪）
  initCanvas();
})();

// ═══════════════════════════════════
//  自动拉取订阅 → 解析节点
// ═══════════════════════════════════
let startupRetryCount = 0, startupRetryTimer = 0;
let noticesChecked = false; // 公告检查每会话只搭车一次
async function autoStart(isStartup = false, quiet = false) {
  const owner = await window.api.getToken();
  if (!owner) return false;
  const sessionOwner = await window.api.getAccountOwner();
  const subUrl = await window.api.getSubUrl();
  if (!sessionOwner || await window.api.getToken() !== owner) return false;
  if (!subUrl) { updateNsLoad('无订阅，请设置'); return false; }
  updateNsLoad('加载中...');
  // 缓存优先：有本地缓存先渲染节点列表（避免空白窗口期），启动拉取再随机延迟 0~5s 打散开机高峰
  let cachedCfg = null;
  try { cachedCfg = await window.api.getConfigNodes(sessionOwner); } catch { /* 缓存损坏仍允许重新拉取 */ }
  if (await window.api.getToken() !== owner || await window.api.getAccountOwner() !== sessionOwner) return false;
  if (cachedCfg && cachedCfg.proxies.length) {
    applyCachedNodes(cachedCfg, quiet);
    if (isStartup) {
      updateNsLoad('拉取订阅中，请等待...');
      await new Promise(r => setTimeout(r, Math.floor(Math.random() * 5000)));
    }
  }
  try {
    if (await window.api.getToken() !== owner) return false;
    const r = await window.api.fetchSubscribe(subUrl, sessionOwner);
    if (await window.api.getToken() !== owner) return false;
    if (!r || r.error || r.success === false) throw new Error('更新失败，请稍后再试');
    startupRetryCount = 0; clearTimeout(startupRetryTimer); startupRetryTimer = 0;
    $('subTime').textContent = new Date().toLocaleString();
    applySubUserinfo(r.userinfo); // A：拉订阅顺手刷新流量/到期（响应头 subscription-userinfo）
    if (!noticesChecked) { noticesChecked = true; checkUnreadNotices(); } // B：公告未读检查搭车订阅拉取成功后执行
    // 节点列表以主进程生成的最终 config.yaml 为准（含订阅自带/本地补建的智能组）
    const cfg = await window.api.getConfigNodes(sessionOwner);
    if (await window.api.getToken() !== owner || await window.api.getAccountOwner() !== sessionOwner) return false;
    applyCachedNodes(cfg, quiet);
    dlog('sub_fetch', 'sub', 'ok');
    testAllDelays();
    return true;
  } catch (e) {
    if (await window.api.getToken() !== owner) return false;
    console.error('[订阅] 拉取失败:', (e && e.message) || e);
    dlog('sub_fetch', 'sub', 'failed', { err: (e && e.message) || String(e) });
    updateNsLoad(subErrMsg(e));
    // 启动时网络可能尚未就绪（开机自启场景），自动退避重试 3 次；手动刷新不自动重试
    if (isStartup && startupRetryCount < 3) {
      const delay = 4000 * Math.pow(2, startupRetryCount);
      startupRetryCount++;
      clearTimeout(startupRetryTimer);
      startupRetryTimer = setTimeout(() => { updateNsLoad('网络未就绪，重试中...'); autoStart(true); }, delay);
    } else if (!noticesChecked) {
      // 退避重试耗尽也补一次公告检查，避免订阅始终拉取失败时通知铃铛永不亮
      noticesChecked = true; checkUnreadNotices();
    }
    return false;
  }
}

// 解析节点列表并恢复选中态（启动缓存优先渲染 / 拉取成功后刷新 共用）；
// quiet=true（手动刷新订阅）：徽章只显示「订阅已更新」，不展示节点数
function applyCachedNodes(cfg, quiet = false) {
  const nodes = configNodesForDisplay(cfg);
  allNodes = nodes;
  // 恢复上次手动选择的节点（节点名仍在订阅里才有效）：再启动可直接连接，无需等测速
  const saved = localStorage.getItem('selectedNode');
  if (saved) {
    const hit = nodes.find(n => n.name === saved && !n.isGroup && !n.isInfo);
    if (hit) { selectedNode = hit; setNsName(hit); }
  }
  updateNsLoad(quiet ? '订阅已更新' : nodes.filter(n => !n.isGroup && !n.isInfo).length + ' 个节点可用');
}

// 把订阅拉取的具体错误映射成徽章上的短提示
function subErrMsg(e) {
  const m = (e && e.message) || String(e);
  if (/超时|timeout/i.test(m)) return '拉取超时';
  const st = m.match(/订阅拉取失败\s*(\d+)/);
  if (st) return '失败 ' + st[1];
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return 'DNS解析失败';
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE/i.test(m)) return '网络连接失败';
  if (/certificate|ssl|tls/i.test(m)) return '证书错误';
  if (/未就绪/.test(m)) return '代理未就绪';
  return '拉取失败';
}

function updateNsLoad(txt) {
  const el = $('nsDelay');
  if (!el) return;
  el.textContent = txt;
  el.className = 'ns-delay idle';
}

// ═══════════════════════════════════
//  节点延迟测试（TCP 握手计时，无需内核运行）
// ═══════════════════════════════════
const nodeDelays = {};
function displayName(n) {
  return n.name.replace(/[\u{1F1E0}-\u{1F1FF}]{2}/gu, '').trim();
}
// Windows 字体不带国旗字形（🇭🇰 会渲染成 HK 字母），用 twemoji 把 emoji 转成 SVG 图片；库未加载时降级为原文本
function parseEmoji(el) {
  if (window.twemoji && el) {
    twemoji.parse(el, { base: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/', folder: 'svg', ext: '.svg' });
  }
}
// 设置底部节点选择器：国旗 + 完整节点名（胶囊样式，对齐参考应用）并渲染国旗图片
function setNsName(n) {
  const f = $('nsFlag');
  if (f) { f.textContent = n.flag; parseEmoji(f); }
  $('nsName').textContent = displayName(n);
}
// 红绿灯阈值：≤400ms 记绿（通畅），>400ms 但走通记黄（偏慢）。
// 阈值放宽是有意的——测速只是单次 204 探测，ms 是「量级 + 可达性」证据不是 SLA，
// 所以不把具体数字当主要信息展示，只留颜色分级
const DL_GREEN_MAX = 400;
// 每行右侧色点槽里的状态点（定稿形态：只有一个点，ms 不上屏）。
// ms 只放在悬停 title 里（诊断另有 delay_stats 计数）；title 由 t() 逐段翻译，
// 因为 applyI18nTo 只做整串精确匹配，带 ms 的动态串匹配不上
function delayDotFor(name) {
  const d = nodeDelays[name];
  let cls, tip;
  if (d == null) {
    // 未测与测试中都是灰点，区别只在呼吸动画：delayBusy 表示本轮批量测速正在跑
    if (delayBusy) { cls = 'dl-p'; tip = t('测试中'); }
    else { cls = 'dl-x'; tip = t('未测'); }
  }
  // -2 = 控制器不认识这个节点名（内核处于引导壳，或控制端口被别的代理软件占着）。
  // 与 -1（真超时）必须分开渲染：这种情况下节点多半是好的，刷红点是假信息
  else if (d === -2) { cls = 'dl-x'; tip = t('未加载 · 内核不认识该节点名'); }
  else if (d < 0) { cls = 'dl-r'; tip = t('5s 内超时 · 可再次测速'); }
  else if (d > DL_GREEN_MAX) { cls = 'dl-y'; tip = d + 'ms · ' + t('单次测速'); }
  else { cls = 'dl-g'; tip = d + 'ms · ' + t('单次测速'); }
  return '<span class="dl-dot ' + cls + '" title="' + tip + '"></span>';
}
// 底部节点选择器的状态文字：与列表色点同一套口径（通畅/偏慢/超时/未测/未加载），
// 同样不显示 ms——只在 title 里留原始数字，需要精确值时悬停即可
function renderNsDelay() {
  const el = $('nsDelay');
  if (!el) return;
  el.title = '';
  if (!selectedNode) { el.textContent = '请先选择节点'; el.className = 'ns-delay idle'; return; }
  if (selectedNode.isGroup) { el.textContent = '智能组'; el.className = 'ns-delay ok'; return; }
  const d = nodeDelays[selectedNode.name];
  if (d == null) { el.textContent = delayBusy ? t('测试中…') : t('未测'); el.className = 'ns-delay idle'; }
  else if (d === -2) { el.textContent = t('未加载'); el.className = 'ns-delay idle'; el.title = t('未加载 · 内核不认识该节点名'); }
  else if (d < 0) { el.textContent = t('超时'); el.className = 'ns-delay bad'; el.title = t('5s 内超时 · 可再次测速'); }
  else if (d > DL_GREEN_MAX) { el.textContent = t('偏慢'); el.className = 'ns-delay warn'; el.title = d + 'ms · ' + t('单次测速'); }
  else { el.textContent = t('通畅'); el.className = 'ns-delay ok'; el.title = d + 'ms · ' + t('单次测速'); }
}
async function testNodeDelay(n) {
  if (!n.server || !n.port) return -1;
  try { return await window.api.testNodeDelay(n.server, n.port); } catch { return -1; }
}
async function ensureNodeDelay(n) {
  if (n.isGroup) return; // 智能选组由内核自动调度成员，无需测速
  // -2（控制器不认识节点名）不视为已有结果：环境修好后选中该节点会自动补测
  if (nodeDelays[n.name] != null && nodeDelays[n.name] !== -2) { if (selectedNode && selectedNode.name === n.name) renderNsDelay(); return; }
  let w = 0;
  while (delayBusy && w < 15000) { await new Promise(r => setTimeout(r, 200)); w += 200; }
  if (nodeDelays[n.name] == null) await ensureAccurateDelays();
  if (nodeDelays[n.name] == null) nodeDelays[n.name] = await testNodeDelay(n);
  if (selectedNode && selectedNode.name === n.name) renderNsDelay();
  updateModalRowDelay(n.name);
}
function updateModalRowDelay(name) {
  const i = allNodes.findIndex(x => x.name === name);
  if (i < 0) return;
  // 组行/信息行没有色点（组由内核自动调度、信息行不可连接），展示固定文案，不被测速结果覆盖
  if (allNodes[i].isGroup || allNodes[i].isInfo) return;
  // data-di 挂在行右侧的色点槽上：结果回来只换槽里的点，不重绘整行
  const el = document.querySelector('#nodeModalList [data-di="' + i + '"]');
  if (el) el.innerHTML = delayDotFor(name);
}
let delayBusy = false;
// 测速前置检查的失败态：null=正常，'foreign'=控制端口被别的代理软件冒名应答，'shell'=内核是引导壳（没节点）
// 两种都不是「节点超时」，必须给出可执行文案，不能把整张表刷红
let ctrlFault = null;
function ctrlFaultText() {
  // foreign：控制端口上应答的不是我们的内核（多半是本机另开了 clash 家族的代理软件，
  // 也可能是客户端手里的节点清单与内核里的对不上）；两种情况都先让用户关掉别的代理软件再测
  return ctrlFault === 'foreign'
    ? t('没连上本客户端的内核，请先关闭其他代理软件再测速')
    : t('节点还没加载进内核，请断开后重新连接一次');
}
// 未测节点批量真实测速：走 mihomo 完整代理链路（内核未运行时主进程自动临时启动），
// 能区分“端口可达”与“代理可用”；内核无法启动时降级为 TCP 握手估算
async function ensureAccurateDelays() {
  if (delayBusy) return;
  delayBusy = true;
  // 每轮开头清一次：pending 为空时会提前 return，否则上一轮的故障态会残留，
  // 让 benchBtnW 在测速成功后仍报旧的故障文案
  ctrlFault = null;
  try {
    // -2（控制器不认识节点名）算"待重测"：环境修好后（关掉别的代理软件 / 重连一次）
    // 下一轮打开弹窗或点测速会自动补测，不像 -1 那样永久粘住
    // isInfo（剩余流量/到期这类订阅信息行）不测：不可连接、也不再展示结果，白占探测名额拖慢整轮
    const pending = allNodes.filter(n => !n.isGroup && !n.isInfo && (nodeDelays[n.name] == null || nodeDelays[n.name] === -2));
    if (!pending.length) return;
    // 先验明控制端口上应答的是不是我们自己的内核：不是的话后面每个节点都只会吃 404，
    // 全表刷红点是假信息（本机实证 65/73 行 3 秒刷红，节点其实全好），直接给结论并停手
    if (window.api.controllerStatus) {
      let cs = null;
      try { cs = await window.api.controllerStatus(pending.map(n => n.name)); } catch { cs = null; }
      // down 不拦：内核没跑时主进程会临时起一个（此时控制端口无应答属正常）
      if (cs && (cs.state === 'foreign' || cs.state === 'shell')) {
        ctrlFault = cs.state;
        for (const n of pending) nodeDelays[n.name] = -2;
        pending.forEach(n => updateModalRowDelay(n.name));
        if (selectedNode) renderNsDelay();
        dlog('bench', 'ctrl', cs.state, { count: cs.count });
        showToast(ctrlFaultText(), 'error');
        return;
      }
    }
    // 本轮开始：把待测行统一刷成「测试中」（灰点呼吸）。弹窗是在 delayBusy 置位前渲染的，
    // 不刷这一步的话整轮 20 多秒里那些行会一直显示静态灰点「未测」，看不出正在测
    pending.forEach(n => updateModalRowDelay(n.name));
    let delays = {};
    if (window.api.testProxyDelays) {
      try { delays = await window.api.testProxyDelays(pending.map(n => n.name)) || {}; } catch { delays = {}; }
    }
    if (delays && delays.ok === false) { showToast(t(delays.error), 'error'); return false; }
    // accurate=false（主进程一条结果都没返回：临时内核起不来等）才降级为 TCP 握手估算
    const accurate = Object.keys(delays).length > 0;
    for (const n of pending) {
      if (!accurate) { nodeDelays[n.name] = await testNodeDelay(n); continue; }
      const v = delays[n.name];
      // 结果里没这个键 ≠ 测速失败：批量测速会被「连接/断开」中止（主进程 startCore / stop-core
      // 置 delayTest.cancelled），此时只返回已测完的那部分节点。缺键必须留 null——显示灰点
      // 并留在待测队列，下次 ensureNodeDelay / 打开节点弹窗会自动补测；若写成 -1 会被渲染成红点，
      // 而本函数与 ensureNodeDelay 都以 == null 判断待测，-1 从此永久粘住不再重测
      nodeDelays[n.name] = v != null ? v : null;
    }
  } finally { delayBusy = false; }
}
async function testAllDelays() {
  const ok = await ensureAccurateDelays();
  allNodes.forEach(n => updateModalRowDelay(n.name));
  if (selectedNode) renderNsDelay();
  return ok;
}
// 流式点亮：主进程 test-proxy-delays 的 worker 每测完一个节点推一条 delay-one，这里立刻换该行色点，
// 不再等整轮返回（体感等待从「整轮墙钟」降到「第一个节点」）。整轮返回值只用于对账与缺键留 null。
// 只在 delayBusy（本轮进行中）时接受：中止/重载后的 stray 事件不允许覆盖已定稿的结果；
// -1/-2 的语义与整轮收尾完全同一条映射（updateModalRowDelay），不在这里另写一套
if (window.api.onDelayOne) window.api.onDelayOne(p => {
  if (!delayBusy || !p || typeof p.name !== 'string') return;
  nodeDelays[p.name] = p.v;
  updateModalRowDelay(p.name);
  if (selectedNode && selectedNode.name === p.name) renderNsDelay();
});
// ── 节点弹窗双按钮（对齐安卓 manualBench / manualRefresh：限制与文案完全一致）──
const REFRESH_COOLDOWN = 60000; // 弹窗 + 设置页两个更新入口共享冷却，避免频繁拉取给面板造成压力
let refreshLast = 0;
let subRefreshing = false;
function setBtnBusy(btn, on) {
  btn.disabled = on;
  const svg = btn.querySelector('svg');
  if (svg) svg.classList.toggle('animate-spin', on);
}
// 延迟测速：清空旧结果全量重测，期间图标旋转、忽略重复点击
$('benchBtnW').onclick = async () => {
  if (delayBusy) { showToast(t('测速进行中，请等本轮结束')); return; }
  // 已连接也允许重测：主进程 test-proxy-delays 见内核在跑（wasAlive）就复用，全程不启停服务，
  // 只对控制端口发延迟探测；中途断开由 stop-core 置 cancelled 收尾，未测节点留「测试中…」不假报超时
  const real = allNodes.filter(n => !n.isGroup && !n.isInfo);
  if (!real.length) { showToast(t('暂无节点可测，请先更新订阅')); return; }
  real.forEach(n => { delete nodeDelays[n.name]; });
  real.forEach(n => updateModalRowDelay(n.name));
  if (selectedNode) renderNsDelay();
  showToast(t('重测延迟中…'));
  setBtnBusy($('benchBtnW'), true);
  try {
    if (await testAllDelays() === false) return;
    // 前置检查判定控制器不是自己的内核时，报可执行结论，不报「暂无可用节点」（那是假信息）
    if (ctrlFault) { showToast(ctrlFaultText(), 'error'); return; }
    const got = allNodes.filter(n => !n.isGroup && !n.isInfo && nodeDelays[n.name] > 0).length;
    showToast(got ? t('测速完成：{n} 个节点可用').replace('{n}', got) : t('测速完成：暂无可用节点'));
  } finally { setBtnBusy($('benchBtnW'), false); }
};
// 更新订阅：60s 冷却 + 只拉取不重测，与设置页入口共用
$('subBtnW').onclick = doRefreshSub;
async function doRefreshSub() {
  if (subRefreshing) return;
  if (delayBusy) { showToast(t('测速进行中，请等本轮结束')); return; }
  const left = Math.ceil((REFRESH_COOLDOWN - (Date.now() - refreshLast)) / 1000);
  if (left > 0) { showToast(t('订阅冷却中，{n}s 后可更新').replace('{n}', left)); return; }
  subRefreshing = true; // Claim before the first await, shared by both refresh entries.
  try {
  const token = await window.api.getToken();
  if (!token) { showToast(t('登录已过期，请重新登录'), 'error'); return; }
  setBtnBusy($('subBtnW'), true);
  $('refreshSub').disabled = true;
  showToast(t('更新订阅中…'));
  let ok = false;
  try {
    const sessionOwner = await window.api.getAccountOwner();
    if (!sessionOwner || await window.api.getToken() !== token) throw new Error('登录已过期，请重新登录');
    const panelUrl = APP_CONFIG.API_URL.replace(/\/+$/, '');
    // auto 选路；探测不携带这里的授权信息或返回的订阅 token。
    const res = await panelFetch(panelUrl + '/api/v1/user/getSubscribe', { headers: { Authorization: token, Accept: 'application/json' }, route: 'auto' });
    const j = await res.json();
    if (res.ok && j && j.status === 'success' && j.data && j.data.subscribe_url && await window.api.getToken() === token) {
      const saved = await window.api.setSubUrl(j.data.subscribe_url, sessionOwner);
      if (saved === false || await window.api.getToken() !== token) throw new Error('登录已过期，请重新登录');
      saveUserInfoFromApi(j.data);
      ok = await autoStart(false, true) === true;
      if (await window.api.getToken() !== token) ok = false;
      if (ok) showToast(t('已加载 {n} 个节点').replace('{n}', allNodes.filter(n => !n.isGroup && !n.isInfo).length));
    }
  } catch (e) {}
  if (!ok) showToast(t('更新失败，请稍后再试'), 'error');
  refreshLast = Date.now();
  } catch { showToast(t('更新失败，请稍后再试'), 'error'); }
  finally {
    subRefreshing = false;
    setBtnBusy($('subBtnW'), false);
    $('refreshSub').disabled = false;
  }
}

// 自动选择最快节点：直接用已有测速结果，不等待/不触发全量测速；无任何结果则回退第一个真实节点（不选智能组/信息节点）
async function pickFastestNode() {
  const real = allNodes.filter(n => !n.isGroup && !n.isInfo);
  if (!real.length) return null;
  let best = null, bestD = Infinity;
  for (const n of real) {
    const d = nodeDelays[n.name];
    if (d != null && d >= 0 && d < bestD) { bestD = d; best = n; }
  }
  return best || real[0];
}

function configNodesForDisplay(data) {
  if (!data || !Array.isArray(data.proxies) || !Array.isArray(data.groups)) return [];
  const proxies = data.proxies.map(({ name, type, server, port }) => ({
    name, type, server, port, flag: (name.match(/[\u{1F1E0}-\u{1F1FF}]{2}/u) || [String.fromCodePoint(0x1F310)])[0]
  }));
  const groups = data.groups;
  const SMART_TYPES = new Set(['url-test', 'fallback', 'select', 'load-balance']);
  const infoRe = /流量|到期|重置|官网|邮件|Netflix|Disney|HBOMAX|Viu|不推荐|注意|获取|套餐|剩余|距离|以下|发送|最新/;
  const builtin = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'COMPATIBLE', 'PASS', 'GLOBAL']);
  // 订阅信息节点（剩余流量/套餐到期等）：保留展示但标记 isInfo，不可被选中连接
  const realNodes = proxies.filter(n => !builtin.has(n.name) && n.name !== '落地代理').map(n => (infoRe.test(n.name) ? Object.assign(n, { isInfo: true }) : n));
  // 智能选组（自动选择/故障转移等）排在最前，标记 isGroup 供 UI 区分（不参与测速/自动选最快）；
  // SDK DNS 是主切换组（rules 指向它），对用户无选择意义，配置保留但 UI 不展示
  const smartGroups = groups
    .filter(g => SMART_TYPES.has(g.type) && !builtin.has(g.name) && !infoRe.test(g.name) && g.name !== 'SDK DNS')
    .map(g => ({ name: g.name, flag: '🧭', server: null, port: null, isGroup: true }));
  return [...smartGroups, ...realNodes];
}

// ═══════════════════════════════════
//  页面切换
// ═══════════════════════════════════
const pageMap = { home: 'pageHome', profile: 'pageProfile', settings: 'pageSettings' };
const navMap = { home: 'navHome', profile: 'navProfile', settings: 'navSettings' };

function switchPage(page) {
  pageEpoch++;
  closeModals();
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.remove('bg-blue-50', 'text-blue-600');
    btn.classList.add('text-slate-400');
  });
  Object.values(pageMap).forEach(id => $(id).classList.add('hidden'));
  ['pageOrders', 'pageAccount', 'pageShop', 'pageAdv', 'pageAi'].forEach(id => $(id).classList.add('hidden')); // 扩展页不在 pageMap 里，切页时需单独隐藏
  if ($(navMap[page])) {
    $(navMap[page]).classList.add('bg-blue-50', 'text-blue-600');
    $(navMap[page]).classList.remove('text-slate-400');
  }
  $(pageMap[page]).classList.remove('hidden');
  $('rightPanel').classList.toggle('hidden', page !== 'home');
}

$('navHome').onclick = () => switchPage('home');
$('navProfile').onclick = () => { renderUserInfo(); updateWalletBalance(); switchPage('profile'); };
$('navSettings').onclick = () => switchPage('settings');

// ═══════════════════════════════════
//  弹窗通用
// ═══════════════════════════════════
function openModal(id) {
  if (id !== 'shopPlanModal' && id !== 'shopPayModal') invalidateShop();
  $('modalOverlay').classList.remove('hidden');
  $('modalOverlay').classList.add('flex');
  ['advChainModal', 'advRulesModal', 'advResModal', 'lanProxyModal', 'nodeModal', 'notificationModal', 'noticeDetailModal', 'passwordModal', 'shopPlanModal', 'shopPayModal', 'confirmModal', 'updateModal', 'aiCfgModal'].forEach(m => {
    $(m).classList.toggle('hidden', m !== id);
  });
}
let confirmResolver = null; // askConfirm 的待决 Promise（点遮罩/关闭时按“取消”处理）
function closeModals() {
  invalidateShop();
  if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(false); }
  $('modalOverlay').classList.add('hidden');
  $('modalOverlay').classList.remove('flex');
  ['lanProxyModal', 'nodeModal', 'notificationModal', 'noticeDetailModal', 'passwordModal', 'shopPlanModal', 'shopPayModal', 'confirmModal', 'updateModal', 'aiCfgModal'].forEach(m => $(m).classList.add('hidden'));
}
// TunNet 风格确认弹窗（替代原生 confirm）：返回 Promise<boolean>
function askConfirm({ title, text, okText = '确定', cancelText = '取消', danger = false } = {}) {
  $('confirmTitle').textContent = title || '确认操作';
  $('confirmText').textContent = text || '确定执行该操作？';
  $('confirmOkBtn').textContent = okText;
  $('confirmCancelBtn').textContent = cancelText;
  $('confirmIcon').className = 'fas fa-exclamation-triangle ' + (danger ? 'text-red-500' : 'text-blue-600');
  $('confirmIconWrap').className = 'w-12 h-12 rounded-full flex items-center justify-center mb-3 ' + (danger ? 'bg-red-50' : 'bg-blue-50');
  $('confirmOkBtn').className = 'flex-1 py-2.5 rounded-xl text-white text-sm font-medium transition ' + (danger ? 'bg-red-500 hover:bg-red-600' : 'bg-blue-600 hover:bg-blue-700');
  openModal('confirmModal');
  return new Promise(res => { confirmResolver = res; });
}
$('confirmOkBtn').onclick = () => { const r = confirmResolver; confirmResolver = null; closeModals(); r && r(true); };
$('confirmCancelBtn').onclick = () => { const r = confirmResolver; confirmResolver = null; closeModals(); r && r(false); };
$('modalOverlay').onclick = e => { if (e.target === $('modalOverlay')) { noticeDetailAuto = false; closeModals(); } };
$('nodeModalClose').onclick = closeModals;
$('lanModalDone').onclick = closeModals;
// ═══════════════════════════════════
//  通知中心（TunNet 风格：卡片列表 + 点击看详情）
// ═══════════════════════════════════
let noticesCache = [];
// 去 HTML 标签提取纯文本（通知内容可能含富文本）；保留换行符
function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
}
// 依次尝试几个面板常见的公告接口（该站点接口路径可能不同）
// 注意：本站接口每页只返回 5 条（?current=N 翻页），需按 total 自动翻页合并
async function fetchNotices() {
  const paths = ['/api/v1/user/notice/fetch', '/api/v1/user/message/fetch', '/api/v1/user/announcement/fetch'];
  for (const p of paths) {
    try {
      // 裸结构 {"data":[...],"total":n} 或标准外壳都兼容
      // auto 双路选路由主进程统一负责。
      const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + p, {
        headers: { Authorization: await window.api.getToken(), Accept: 'application/json' }, route: 'auto'
      });
      const j = await res.json();
      let first = Array.isArray(j) ? j : j && j.data;
      if (j && j.status === 'success') first = j.data;
      if (!Array.isArray(first)) continue; // data 为 null/对象 → 该路径不对或无数据，试下一个
      const total = Number(j && j.total) || 0;
      if (!total || first.length >= total) return first;
      // 翻页合并（上限 10 页防死循环），本页为空即停
      const all = first.slice();
      for (let cur = 2; cur <= 10 && all.length < total; cur++) {
        try {
          const r2 = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + p + '?current=' + cur, {
            headers: { Authorization: await window.api.getToken(), Accept: 'application/json' }, route: 'auto'
          });
          const j2 = await r2.json();
          const arr = Array.isArray(j2) ? j2 : j2 && j2.data;
          if (!Array.isArray(arr) || !arr.length) break;
          all.push(...arr);
        } catch (e2) { break; }
      }
      // 按 id 去重
      const seen = new Set();
      return all.filter(n => { const k = n.id != null ? n.id : JSON.stringify(n); if (seen.has(k)) return false; seen.add(k); return true; });
    } catch (e) { /* 路径不对就试下一个 */ }
  }
  return [];
}
// 未读追踪：已读通知 id 存 localStorage；存在未读时铃铛亮绿点波纹
function getReadNoticeIds() {
  try { return JSON.parse(localStorage.getItem('readNoticeIds') || '[]'); } catch (e) { return []; }
}
function updateBellDot(hasUnread) {
  $('bellDot').classList.toggle('hidden', !hasUnread);
}
// 启动时静默检查是否有未读通知（失败不影响主界面）；带“弹窗”标签的未读公告自动弹出
let autoPopupQueue = [];
function noticeIsPopup(n) {
  const tags = Array.isArray(n.tags) ? n.tags : [];
  return tags.some(t => /弹窗|popup/i.test(String(t)));
}
function markNoticeRead(ids) {
  const merged = Array.from(new Set([...getReadNoticeIds(), ...ids]));
  localStorage.setItem('readNoticeIds', JSON.stringify(merged));
}
async function checkUnreadNotices() {
  try {
    const arr = await fetchNotices();
    const read = getReadNoticeIds();
    updateBellDot(arr.some(n => n.id != null && !read.includes(n.id)));
    // 未读的弹窗类公告排队自动弹出（等窗口可见后逐条弹出，避免打断操作）
    autoPopupQueue = arr.filter(n => noticeIsPopup(n) && n.id != null && !read.includes(n.id));
    if (autoPopupQueue.length) runAutoPopup();
  } catch (e) { /* 忽略 */ }
}
// 等待窗口可见（真实窗口立即可见立即返回；最小化时等用户切回来再弹）
function waitVisible() {
  return new Promise(res => {
    if (document.visibilityState === 'visible') return res();
    const h = () => {
      if (document.visibilityState === 'visible') {
        document.removeEventListener('visibilitychange', h);
        res();
      }
    };
    document.addEventListener('visibilitychange', h);
  });
}
let autoPopupRunning = false;
// 自动弹出主流程：等窗口可见后依次弹出队列里的弹窗公告
async function runAutoPopup() {
  if (autoPopupRunning) return;
  autoPopupRunning = true;
  try {
    await waitVisible();
    while (autoPopupQueue.length) {
      if (!$('modalOverlay').classList.contains('hidden')) { await new Promise(r => setTimeout(r, 1500)); continue; }
      openNoticeDetailObj(autoPopupQueue.shift(), true);
      // 等用户关掉当前弹窗再弹下一条（关闭处理器会同步清 noticeDetailAuto）
      while (noticeDetailAuto) await new Promise(r => setTimeout(r, 400));
    }
  } finally { autoPopupRunning = false; }
}
$('navNotification').onclick = () => openNotifications();
async function openNotifications() {
  openModal('notificationModal');
  $('notificationList').innerHTML = '<div class="text-center text-slate-400 text-xs py-6">加载中…</div>';
  noticesCache = await fetchNotices();
  // 打开即视为已读：记录全部 id 并熄灭铃铛绿点
  const ids = noticesCache.map(n => n.id).filter(v => v != null);
  if (ids.length) localStorage.setItem('readNoticeIds', JSON.stringify(ids));
  updateBellDot(false);
  const list = $('notificationList');
  if (!noticesCache.length) { list.innerHTML = '<div class="text-center text-slate-400 text-xs py-6">暂无新通知</div>'; return; }
  list.innerHTML = '';
  noticesCache.forEach((n, idx) => {
    const card = document.createElement('div');
    card.className = 'bg-slate-50 hover:bg-slate-100 rounded-xl px-4 py-3 cursor-pointer transition';
    const excerpt = stripHtml(n.content || n.message || n.body || '').replace(/\s+/g, ' ').slice(0, 50);
    card.innerHTML = '<div class="flex items-start gap-3">'
      + '<div class="w-10 h-10 shrink-0 rounded-lg bg-amber-100 flex items-center justify-center text-lg">📢</div>'
      + '<div class="flex-1 min-w-0">'
      +   '<div class="text-sm font-semibold text-slate-800 truncate">' + (n.title || '通知') + '</div>'
      +   '<div class="text-xs text-slate-500 mt-0.5 truncate">' + (excerpt || '点击查看详情') + '</div>'
      + '</div>'
      + '<div class="text-[11px] text-slate-400 whitespace-nowrap">' + tsStr(n.created_at) + '</div>'
      + '</div>';
    card.onclick = () => openNoticeDetail(idx);
    list.appendChild(card);
  });
}
function openNoticeDetail(idx) {
  const n = noticesCache[idx];
  if (!n) return;
  openNoticeDetailObj(n, false);
}
// auto=true 为启动自动弹出模式：弹出即视为已读，关闭直接收起不返回列表
let noticeDetailAuto = false;
function openNoticeDetailObj(n, auto) {
  $('noticeDetailTitle').textContent = n.title || '通知';
  $('noticeDetailDate').textContent = tsStr(n.created_at);
  const body = $('noticeDetailBody');
  body.textContent = stripHtml(n.content || n.message || n.body || '');
  body.style.whiteSpace = 'pre-wrap';
  noticeDetailAuto = !!auto;
  $('noticeDetailClose').textContent = auto ? '我知道了' : '返回';
  if (auto && n.id != null) { markNoticeRead([n.id]); updateBellDot(false); }
  openModal('noticeDetailModal');
}
$('noticeDetailClose').onclick = () => {
  if (noticeDetailAuto) {
    // 自动弹出模式：收起即可，runAutoPopup 循环会自动弹下一条
    noticeDetailAuto = false;
    closeModals();
  } else openModal('notificationModal');
};
$('notificationModalDone').onclick = closeModals;
$('shopPlanModalClose').onclick = closeModals;
$('shopPayModalClose').onclick = closeModals;

// ═══════════════════════════════════
//  修改密码弹窗（样式与局域网共享代理一致，调 XBOARD changePassword）
// ═══════════════════════════════════
function resetPwdForm() {
  ['pwdOld', 'pwdNew', 'pwdRe'].forEach(id => { $(id).value = ''; $(id).type = 'password'; });
  document.querySelectorAll('.pwd-eye').forEach(b => { b.querySelector('i').className = 'far fa-eye'; });
  $('pwdMsg').classList.add('hidden');
}
// 眼睛图标切换密码可见性
document.querySelectorAll('.pwd-eye').forEach(btn => {
  btn.onclick = () => {
    const input = $(btn.dataset.target);
    const icon = btn.querySelector('i');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    icon.className = show ? 'far fa-eye-slash' : 'far fa-eye';
  };
});
$('pwdCancel').onclick = () => { closeModals(); resetPwdForm(); };
// 面板改密失败原因翻成人话：面板原文是英文 __() 串（'The old password is wrong' 等），
// 404 时更是 Lumen 的整句「The route … could not be found.」——按 UI 文案口径一律不上屏，
// 只给可执行结论；未知原因也只说"稍后再试"，不甩原始报文（细节留在诊断里）
function pwdErrMsg(j, res) {
  const raw = String((j && (j.message || j.error)) || '');
  // ⚠ 判序有讲究：面板的空值校验串是 'Old password cannot be empty' / 'New password cannot be empty'，
  // 里面同样含 "old password" —— 先判空值再判"原密码不对"，否则会把"没填"说成"填错了"
  if (/cannot be empty/i.test(raw)) return '请把三项都填完整';
  if (/8 digits|min:8|greater than 8/i.test(raw)) return '新密码至少 8 位';
  if (/old password/i.test(raw)) return '原密码不对';
  if (/save failed/i.test(raw)) return '面板保存失败，请稍后再试';
  const st = res && res.status;
  if (st === 401) return '登录已过期，请重新登录';
  if (st === 404) return '这个面板不支持在客户端里改密码，请到网站账户页修改';
  return '修改失败，请稍后再试';
}
$('pwdSubmit').onclick = async () => {
  const oldP = $('pwdOld').value.trim();
  const newP = $('pwdNew').value;
  const reP = $('pwdRe').value;
  const msg = $('pwdMsg');
  msg.classList.remove('hidden');
  if (!oldP || !newP || !reP) { msg.textContent = '请填写完整'; msg.className = 'text-sm text-amber-600 mb-4'; return; }
  if (newP.length < 8) { msg.textContent = '新密码至少 8 位'; msg.className = 'text-sm text-amber-600 mb-4'; return; }
  if (newP !== reP) { msg.textContent = '两次输入的新密码不一致'; msg.className = 'text-sm text-amber-600 mb-4'; return; }
  try {
    msg.textContent = '提交中…'; msg.className = 'text-sm text-slate-500 mb-4';
    const token = await window.api.getToken();
    if (!token) throw new Error('登录已过期，请重新登录');
    // 路由是 POST /api/v1/user/changePassword（Xboard app/Http/Routes/V1/UserRoute.php:30，中间件 user）——
    // 旧代码写成 passwordUpdate，面板全仓没有这个路由 ⇒ Lumen 回 404「The route api/v1/user/passwordUpdate
    // could not be found.」并被当成 j.message 直接弹给用户（就是这条报障）。安卓与 DK_Theme 一直用的都是
    // changePassword，只有 Windows 端写错，改这一处即可，请求体不用动
    // （{old_password,new_password} 对上面板 UserChangePassword 校验：required / required|min:8）。
    // auto 先无凭据探测，改密 POST 发出后不自动重放。
    const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + '/api/v1/user/changePassword', {
      method: 'POST',
      headers: { Authorization: token, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_password: oldP, new_password: newP }),
      route: 'auto'
    });
    // 非 JSON 响应（WAF 回 HTML、空体）不能让 json() 抛错跳到 catch，否则用户看到「Unexpected token <」
    // 这类技术串；解析不出来一律按失败处理 —— 拿 HTTP 200 当"改成功"会把没改成说成改成了
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    // 成功判据：标准信封 status==='success'（面板 ApiResponse::success → {status,message,data:true}）；
    // 个别接口返回裸结构没有 status 外壳（本客户端 checkout 就有这情况），故无外壳时要求 2xx **且确有 data 字段**，
    // 既免得把"改成功了"报成"修改失败"，也免得把空体/HTML 当成功
    const ok = res.ok && !!j && (j.status === 'success' || j.status === undefined) && j.data === true;
    if (ok) {
      msg.textContent = '密码修改成功'; msg.className = 'text-sm text-emerald-600 mb-4';
      setTimeout(() => { closeModals(); resetPwdForm(); }, 900);
    } else {
      msg.textContent = pwdErrMsg(j, res); msg.className = 'text-sm text-red-500 mb-4';
    }
  } catch (e) {
    // 网络层异常（超时 / 内建代理未就绪 / 登录态失效）：只给固定短句，不拼面板原文、不甩技术细节。
    // 固定串才能被 i18n 的整串精确匹配翻到（拼接串翻不动，见 AGENTS.md 的 i18n 坑）
    const m = String((e && e.message) || e || '');
    msg.textContent = /登录已过期/.test(m) ? '登录已过期，请重新登录' : '修改失败，请检查网络后重试';
    msg.className = 'text-sm text-red-500 mb-4';
  }
};

// ═══════════════════════════════════
//  节点选择弹窗
// ═══════════════════════════════════
$('nodeSel').onclick = () => { renderNodeModal(); openModal('nodeModal'); testAllDelays(); };

function renderNodeModal() {
  const list = $('nodeModalList');
  list.replaceChildren();
  if (!allNodes.length) {
    // 列表已是三列网格：空态提示必须横跨整行，否则会被挤进第一列
    list.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#64748b;padding:24px;">暂无节点，请刷新订阅</div>';
    return;
  }
  allNodes.forEach((n, i) => {
    const row = document.createElement('button');
    // 行布局交给 .region-option 的网格+subgrid（见 index.html）：单选圈 / 节点名 / 胶囊三列共享列宽；
    // 选中态用 .active 描边框，hover 描边也在 CSS 里，这里不再挂 Tailwind 的 flex/border 类
    row.className = 'region-option w-full p-3 rounded-xl text-left transition' + (selectedNode && selectedNode.name === n.name ? ' active' : '');
    // 信息节点（剩余流量/到期等）：不可选中，用 ⓘ 图标替代单选圆圈
    const marker = n.isInfo
      ? '<div class="w-4 h-4 text-center text-xs text-slate-400 select-none">ⓘ</div>'
      : `<div class="w-4 h-4 rounded-full ${selectedNode && selectedNode.name === n.name ? 'border-4 border-blue-600 bg-white' : 'border-2 border-slate-300 bg-white'}"></div>`;
    // 第二行只留给需要解释的行：组行说明自动调度、信息行标注不可连接。
    // 真实节点行只有一行：国旗图（twemoji inline img）+ 节点名同一文本行
    const sub = n.isGroup ? '<span style="color:#2563eb">' + t('智能组 · 自动调度') + '</span>'
      : n.isInfo ? '<span style="color:#94a3b8">' + t('订阅信息') + '</span>'
      : '';
    // 色点槽固定在第三列（.dl-slot 在网格列内居中），整列自然对齐成一条竖带；
    // data-di 挂在槽上，测速结果回来只换槽里的点，不重绘整行。组行/信息行没有槽（第三列留空）
    const dot = (n.isGroup || n.isInfo) ? '' : `<div class="dl-slot" data-di="${i}">${delayDotFor(n.name)}</div>`;
    row.innerHTML = `
      ${marker}
      <div class="min-w-0">
        <p class="nm-name">${esc(n.flag + ' ' + displayName(n))}</p>
        ${sub ? `<p class="text-sm mt-0.5">${sub}</p>` : ''}
      </div>
      ${dot}`;
    if (n.isInfo) { row.style.cursor = 'default'; list.appendChild(row); return; } // 信息节点不可点击
    row.onclick = () => {
      if (connectBusy) return;
      selectedNode = n;
      localStorage.setItem('selectedNode', n.name); // 持久化手动选择：下次启动可直接连接，无需等测速
      setNsName(n);
      ensureNodeDelay(n);
      if (coreRunning && mainGroup) {
        updateNsLoad('切换中…');
        doSwitchProxy(n.name); // 归属异常（-2/-3）由它给人话提示，不再静默"成功"
      } else {
        renderNsDelay();
      }
      renderNodeModal();
      setTimeout(closeModals, 180);
    };
    list.appendChild(row);
  });
  parseEmoji(list);
}

// ═══════════════════════════════════
//  电源按钮
// ═══════════════════════════════════
$('connBtn').onclick = async () => {
  if (coreRunning || connectBusy || stopState !== 'idle') { await doDisconnect(); } else { await doConnect(); }
};

// 当前代理方式是否为 TUN（虚拟网卡）模式
function isTunMode() {
  const el = document.querySelector('#tunModeDD .sel-opt.active');
  return !!(el && el.dataset.tun === 'tun');
}

// UI 代次与主进程 connectionId 分工：前者隔离迟到 UI，后者隔离真正的内核写入。
let attemptEpoch = 0, connectBusy = false, connectionId = null;
let switchEpoch = 0, modeEpoch = 0;
// 停止未确认时只能等候/重试停止；不能恢复已失效的 connectionId 或开启新连接。
let stopState = 'idle'; // idle | pending | failed
function currentAttempt(epoch) { return epoch === attemptEpoch; }
function connectionWriteOk(r) {
  return r === true || (typeof r === 'number' && r >= 200 && r < 300) || !!(r && r.ok === true);
}
function resetConnectionUI() {
  coreRunning = false; mainGroup = null; connectionId = null;
  $('connBtn').classList.remove('running', 'connecting');
  $('pwrText').textContent = '连接';
  if (selectedNode) renderNsDelay(); else updateNsLoad('请先选择节点');
  $('mConn').textContent = '0'; $('mMem').textContent = '--'; $('mTime').textContent = '00:00';
  stopTraffic();
  stopUserInfoPolling();
  $('spDown').textContent = '-'; $('spUp').textContent = '-';
  speedHist.d.fill(0); speedHist.u.fill(0);
  drawGraph();
}
async function doDisconnect() {
  if (stopState === 'pending') return false;
  stopState = 'pending';
  const epoch = ++attemptEpoch; // 必须在第一个 await 前使旧连接尾部失效
  connectBusy = false;
  resetConnectionUI();
  $('pwrText').textContent = '断开中…';
  try {
    const r = await window.api.stopCore(); // 系统代理由主进程停止流程清理，UI 不另发清理 IPC
    if (!currentAttempt(epoch)) return false;
    if (r === false || (r && r.ok === false)) throw new Error('stop failed');
    stopState = 'idle';
    $('pwrText').textContent = '连接';
    dlog('disconnect', 'core', 'ok');
    return true;
  } catch {
    if (currentAttempt(epoch)) {
      stopState = 'failed';
      $('pwrText').textContent = '断开失败，请重试';
      showToast(t('断开失败，请重试'), 'error');
    }
    return false;
  }
}

async function doConnect() {
  if (connectBusy || coreRunning || stopState !== 'idle') return;
  connectBusy = true; // 同步防双击，包括自动选节点的 await
  const epoch = ++attemptEpoch;
  const btn = $('connBtn');
  try {
    if (!selectedNode) {
      btn.classList.add('connecting');
      $('pwrText').textContent = '自动选择节点…';
      const node = await pickFastestNode();
      if (!currentAttempt(epoch)) return;
      if (!node) throw new Error('no nodes');
      selectedNode = node;
      localStorage.setItem('selectedNode', node.name);
      setNsName(node);
      renderNsDelay();
    }
    const tunOn = isTunMode();
    btn.classList.add('connecting');
    $('pwrText').textContent = tunOn ? '启动 TUN…' : '连接中...';
    const started = await window.api.startCore(tunOn);
    if (!currentAttempt(epoch)) return;
    // 不接受旧版 true：没有凭证就绝不能继续写内核。
    if (!started || started.ok !== true || !((typeof started.connectionId === 'string' && started.connectionId.length > 0) || (Number.isSafeInteger(started.connectionId) && started.connectionId > 0))) {
      if (started && started.ok === false && started.error) showToast(t(started.error), 'error');
      throw new Error('start failed');
    }
    connectionId = started.connectionId;
    await findMainGroup(epoch);
    if (!currentAttempt(epoch)) return;
    if (!mainGroup || !selectedNode) throw new Error('group unavailable');
    const switched = await doSwitchProxy(selectedNode.name, epoch);
    if (!currentAttempt(epoch)) return;
    if (!switched) throw new Error('switch failed');
    const proxy = await window.api.setSystemProxy(!tunOn, connectionId);
    if (!currentAttempt(epoch)) return;
    if (!connectionWriteOk(proxy)) throw new Error('proxy failed');
    const modeEl = document.querySelector('#proxyModeDD .sel-opt.active');
    const mode = await window.api.setMode(modeEl ? modeEl.dataset.mode : 'rule', connectionId);
    if (!currentAttempt(epoch)) return;
    if (!connectionWriteOk(mode)) throw new Error('mode failed');
    coreRunning = true; startTime = Date.now();
    dlog('connect', 'core', 'ok', { tun: tunOn });
    btn.classList.remove('connecting'); btn.classList.add('running');
    $('pwrText').textContent = '已连接';
    connectTraffic();
    startUserInfoPolling();
  } catch {
    if (!currentAttempt(epoch)) return;
    showToast(t('连接失败，请重试'), 'error');
    // 当前代次失败才清理；stop IPC 同步发出，后续迟到响应不再碰 UI。
    await doDisconnect();
  } finally {
    if (currentAttempt(epoch)) connectBusy = false;
  }
}

async function findMainGroup(epoch = attemptEpoch) {
  try {
    const data = await window.api.getProxies();
    if (!currentAttempt(epoch)) return;
    // 主进程验归属后拒绝读取（本机另有代理软件占着控制端口）会回 null。
    // 此时绝不能退回 'GLOBAL' 去切：那是往别人的内核上动手，而且切了也不影响我们的流量
    if (!data) { mainGroup = null; return; }
    const sels = Object.entries(data.proxies || {}).filter(([n, p]) => p.type === 'Selector' && n !== 'GLOBAL');
    // 优先 SDK DNS（rules 的 MATCH 指向它，切换才对流量的生效），其次取第一个 Selector
    const hit = sels.find(([n]) => n === 'SDK DNS') || sels[0];
    mainGroup = hit ? hit[0] : 'GLOBAL';
  } catch { if (currentAttempt(epoch)) mainGroup = null; }
}
// 切节点的统一处置：把主进程的归属结论换成人话。
//   -2 = 控制端口被别的代理软件占用（主进程一个字节都没写，不会去改别人的节点）
//   -3 = 我们自己的内核处于引导壳（节点还没加载，切不了）
// 两者都不是「节点坏了」：只显示「切换失败」会让用户以为节点有问题，反复换节点白折腾，
// 最后报障说"你们的节点全都不好用"，而真因是本机另开了一个代理软件
async function doSwitchProxy(name, epoch = attemptEpoch) {
  if (!currentAttempt(epoch) || !mainGroup || connectionId == null) return false;
  const seq = ++switchEpoch, id = connectionId;
  const current = () => currentAttempt(epoch) && id === connectionId && seq === switchEpoch;
  let st;
  try { st = await window.api.switchProxy(mainGroup, name, id); }
  catch {
    if (current()) { updateNsLoad(t('切换失败')); showToast(t('切换失败，请重试'), 'error'); }
    return false;
  }
  if (!current()) return false;
  if (st === -2 || st === -3) {
    dlog('switch', 'ctrl', st === -2 ? 'foreign' : 'shell');
    showToast(st === -2
      ? t('没连上本客户端的内核，请先关闭其他代理软件再重连')
      : t('节点还没加载进内核，请断开后重新连接一次'), 'error');
    renderNsDelay(); // 底部状态条回到延迟口径，不拿「切换失败」覆盖掉节点本身的测速结论
    return false;
  }
  if (!(st >= 200 && st < 300)) {
    updateNsLoad(t('切换失败'));
    showToast(t('切换失败，请重试'), 'error');
    return false;
  }
  renderNsDelay();
  return true;
}

// ═══════════════════════════════════
//  窗口控制
// ═══════════════════════════════════
$('minBtn').onclick = () => window.api.winMinimize();
$('closeBtn').onclick = () => window.api.winClose();
$('maxBtn').onclick = () => {};

// ═══════════════════════════════════
//  下拉选择
// ═══════════════════════════════════
$('proxyModeBox').onclick = (e) => {
  e.stopPropagation();
  $('proxyModeDD').classList.toggle('open');
  $('tunModeDD').classList.remove('open');
};
document.querySelectorAll('#proxyModeDD .sel-opt').forEach(opt => {
  opt.onclick = async (e) => {
    e.stopPropagation();
    if (connectBusy) return;
    const epoch = attemptEpoch, seq = ++modeEpoch, id = connectionId;
    const current = () => currentAttempt(epoch) && seq === modeEpoch && id === connectionId;
    if (coreRunning) {
      try {
        const r = await window.api.setMode(opt.dataset.mode, id);
        if (!current()) return;
        if (!connectionWriteOk(r)) { showToast(t('切换失败，请重试'), 'error'); return; }
      } catch {
        if (current()) showToast(t('切换失败，请重试'), 'error');
        return;
      }
    }
    document.querySelectorAll('#proxyModeDD .sel-opt').forEach(o => o.classList.remove('active'));
    opt.classList.add('active');
    $('proxyModeTxt').textContent = opt.dataset.label;
    localStorage.setItem('proxyMode', opt.dataset.mode);
    $('proxyModeDD').classList.remove('open');
  };
});
// 加载时恢复上次选中的流量模式
(function initProxyMode() {
  const m = localStorage.getItem('proxyMode') || 'rule';
  document.querySelectorAll('#proxyModeDD .sel-opt').forEach(o => {
    const active = o.dataset.mode === m;
    o.classList.toggle('active', active);
    if (active) $('proxyModeTxt').textContent = o.dataset.label;
  });
})();

$('tunModeBox').onclick = (e) => {
  e.stopPropagation();
  $('tunModeDD').classList.toggle('open');
  $('proxyModeDD').classList.remove('open');
};
document.querySelectorAll('#tunModeDD .sel-opt').forEach(opt => {
  opt.onclick = async (e) => {
    e.stopPropagation();
    if (connectBusy) return;
    document.querySelectorAll('#tunModeDD .sel-opt').forEach(o => o.classList.remove('active'));
    opt.classList.add('active');
    $('tunModeTxt').textContent = opt.dataset.label;
    localStorage.setItem('tunMode', opt.dataset.tun);
    $('tunModeDD').classList.remove('open');
    // 已连接时切换代理方式：TUN 需管理员提权重启内核，断开后以新模式重连
    if (coreRunning) {
      const stopping = doDisconnect();
      const epoch = attemptEpoch;
      if (await stopping && currentAttempt(epoch)) await doConnect();
    }
  };
});
// 加载时恢复上次选中的代理方式（系统代理 / TUN）
(function initTunMode() {
  const m = localStorage.getItem('tunMode') || 'sys';
  document.querySelectorAll('#tunModeDD .sel-opt').forEach(o => {
    const active = o.dataset.tun === m;
    o.classList.toggle('active', active);
    if (active) $('tunModeTxt').textContent = o.dataset.label;
  });
})();
document.onclick = () => { $('proxyModeDD').classList.remove('open'); $('tunModeDD').classList.remove('open'); $('themeDD').classList.remove('open'); $('langDD').classList.remove('open'); };

// ═══════════════════════════════════
//  主题切换（跟随系统 / 浅色 / 深色）
// ═══════════════════════════════════
function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.classList.toggle('dark', dark);
  $('themeIcon').className = dark ? 'fas fa-moon' : 'fas fa-sun';
}
function setTheme(t) {
  localStorage.setItem('theme', t);
  applyTheme(t);
  document.querySelectorAll('.theme-opt').forEach(o => o.classList.toggle('active', o.dataset.theme === t));
}
$('themeBtn').onclick = (e) => {
  e.stopPropagation();
  $('themeDD').classList.toggle('open');
  $('proxyModeDD').classList.remove('open');
  $('tunModeDD').classList.remove('open');
};
document.querySelectorAll('.theme-opt').forEach(opt => {
  opt.onclick = (e) => {
    e.stopPropagation();
    setTheme(opt.dataset.theme);
    $('themeDD').classList.remove('open');
  };
});
(function initTheme() {
  const t = localStorage.getItem('theme') || 'light';
  applyTheme(t);
  document.querySelectorAll('.theme-opt').forEach(o => o.classList.toggle('active', o.dataset.theme === t));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((localStorage.getItem('theme') || 'light') === 'system') applyTheme('system');
  });
})();

// ═══════════════════════════════════
//  局域网共享（allow-lan 真实生效：持久化 + config.yaml + 内核运行中热应用）
// ═══════════════════════════════════
// 弹窗里的地址刷新为本机真实局域网 IP + 当前混合代理端口（SOCKS5/HTTP 同端口）
async function fillLanInfo(current = () => true) {
  try {
    const info = await window.api.getLanInfo();
    if (!current()) return;
    $('lanSocks').textContent = info.ip + ':' + info.port;
    $('lanHttp').textContent = info.ip + ':' + info.port;
  } catch {}
}
function setLanUI(on) {
  const btn = $('lanToggle');
  const knob = btn.querySelector('span');
  const infoBtn = $('lanInfoBtn');
  btn.classList.toggle('bg-blue-600', on);
  btn.classList.toggle('bg-slate-300', !on);
  knob.classList.toggle('translate-x-5', on);
  infoBtn.style.display = on ? 'flex' : 'none';
}
let lanSettingEpoch = 0, portSettingEpoch = 0;
async function toggleLan() {
  const epoch = attemptEpoch, id = connectionId, seq = ++lanSettingEpoch;
  const current = () => epoch === attemptEpoch && id === connectionId && seq === lanSettingEpoch;
  const on = !$('lanToggle').classList.contains('bg-blue-600');
  try {
    const r = await window.api.setAllowLan(on, id);
    if (!current()) return;
    if (r && r.ok === false) { showToast(t('局域网共享设置失败') + '：' + (r.error || ''), 'error'); return; }
  } catch (e) { if (!current()) return; showToast(t('局域网共享设置失败') + '：' + (e.message || e), 'error'); return; }
  setLanUI(on);
  if (on) {
    await fillLanInfo(current);
    if (!current()) return;
    showToast(t('已开启局域网共享代理'));
    setTimeout(() => { if (current()) openModal('lanProxyModal'); }, 200);
  } else {
    showToast(t('已关闭局域网共享代理'));
    closeModals();
  }
}
// 启动时恢复开关状态（settings.json 持久化）
(async () => {
  try {
    const on = await window.api.getAllowLan();
    setLanUI(!!on);
    if (on) await fillLanInfo();
  } catch {}
})();
$('lanToggle').onclick = (e) => { e.stopPropagation(); toggleLan(); };
$('lanInfoBtn').onclick = async (e) => { e.stopPropagation(); await fillLanInfo(); openModal('lanProxyModal'); }; // 每次打开刷新地址（换网络后 IP 会变）
$('copySocks').onclick = () => copyLan('lanSocks');
$('copyHttp').onclick = () => copyLan('lanHttp');

function copyLan(id) {
  const txt = $(id).textContent;
  navigator.clipboard.writeText(txt).then(showToast).catch(() => {});
}
let toastTimer = null;
// type: 'info' 深色普通提示 | 'error' 红色错误提示；显示后自动渐变消失
function showToast(msg, type = 'info') {
  const toast = $('toast');
  if (msg) toast.textContent = msg;
  toast.classList.toggle('bg-red-500', type === 'error');
  toast.classList.toggle('bg-slate-800', type !== 'error');
  toast.classList.remove('opacity-0');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('opacity-0'), type === 'error' ? 3500 : 1800);
}

// ═══════════════════════════════════
//  开机启动开关（Windows 登录项，真实生效）
// ═══════════════════════════════════
function setLaunchUI(on) {
  const btn = $('setLaunch');
  const knob = btn.querySelector('span');
  btn.classList.toggle('bg-blue-600', on);
  btn.classList.toggle('bg-slate-300', !on);
  knob.classList.toggle('translate-x-5', on);
}
// 启动时回显系统真实状态
(async () => {
  try { setLaunchUI(await window.api.getLaunchAtStartup()); } catch {}
})();
$('setLaunch').onclick = async () => {
  const next = !$('setLaunch').classList.contains('bg-blue-600');
  try {
    const real = await window.api.setLaunchAtStartup(next);
    setLaunchUI(!!real); // 以系统实际结果为准
  } catch (e) { showToast(e.message || String(e), 'error'); }
};

// ═══════════════════════════════════
//  SOCKS5/HTTP 端口（内核混合代理端口）自定义
// ═══════════════════════════════════
// 初始值读主进程持久化设置（settings.json），默认 7890
(async () => {
  try { $('mixPort').value = await window.api.getMixPort(); } catch {}
})();
async function saveMixPort() {
  const epoch = attemptEpoch, id = connectionId, seq = ++portSettingEpoch;
  const current = () => epoch === attemptEpoch && id === connectionId && seq === portSettingEpoch;
  const input = $('mixPort');
  const v = input.value.trim();
  const p = parseInt(v, 10);
  if (!/^\d{1,5}$/.test(v) || p < 1 || p > 65535) {
    showToast(t('端口必须是 1-65535 的整数'), 'error');
    try {
      const saved = await window.api.getMixPort();
      if (!current()) return;
      input.value = saved;
    } catch { if (!current()) return; input.value = 7890; }
    return;
  }
  try {
    const r = await window.api.setMixPort(p, id);
    if (!current()) return;
    if (r && !r.ok) { showToast(r.error || t('端口设置失败'), 'error'); return; }
    input.value = p;
    if (r && r.changed) {
      showToast(t('端口已改为') + ' ' + p + (r.running ? t('，重新连接后生效') : t('，下次连接生效')));
    }
  } catch (e) { if (!current()) return; showToast(t('端口设置失败') + '：' + (e.message || e), 'error'); }
}
$('mixPort').addEventListener('keydown', e => { if (e.key === 'Enter') { saveMixPort(); e.target.blur(); } });
$('mixPort').addEventListener('change', saveMixPort);

// ═══════════════════════════════════
//  语言切换（简体中文 / 繁體中文 / English）
// ═══════════════════════════════════
// curLang / I18N_LANGS 来自 i18n.js；选择持久化到 localStorage.lang，切换后重载页面整体生效
(function initLangUI() {
  $('langTxt').textContent = I18N_LANGS[curLang] || I18N_LANGS['zh-CN'];
  document.querySelectorAll('#langDD .sel-opt').forEach(o => {
    o.classList.toggle('active', o.dataset.lang === curLang);
    o.onclick = e => {
      e.stopPropagation();
      $('langDD').classList.remove('open');
      const l = o.dataset.lang;
      if (l === curLang) return;
      localStorage.setItem('lang', l);
      location.reload(); // 整页重载，确保所有静态/动态文案按新语言渲染
    };
  });
  $('langBox').onclick = e => { e.stopPropagation(); $('langDD').classList.toggle('open'); };
})();

// ═══════════════════════════════════
//  个人中心菜单
// ═══════════════════════════════════
$('logoutBtn').onclick = async () => {
  const ok = await askConfirm({ title: '退出登录', text: '确定退出登录？', okText: '退出登录', danger: true });
  if (!ok) return;
  try { await window.api.logout(); } catch {} // 清主进程加密存储里的 token/订阅地址
  ['token', 'subscribeUrl', 'userInfo', 'subRaw'].forEach(k => localStorage.removeItem(k));
  window.location.href = 'login.html';
};
// 面板数据弹窗通用工具（带 token 调 XBOARD API；金额单位分，时间戳秒）
// 确认制会话失效（大厂口径）：只有"重试一次仍 401"才清加密 token 并踢回登录页；
// 网络错误/403/5xx 一律不动凭据——避免 WAF 挑战、限流或单接口权限问题的瞬时 403 把有效 token 抹掉，
// 否则用户下次启动就得重输密码（本次反馈的根因之一）
let authDeadNoted = false;
function noteAuthDead(failedToken) {
  if (authDeadNoted) return;
  authDeadNoted = true;
  (async () => {
    try {
      const token = await window.api.getToken();
      if (!token || token !== failedToken) return;
      // 401 确认同样走 auto；授权失败本身不是切换线路的依据。
      const r = await window.api.panelRequest({
        url: APP_CONFIG.API_URL.replace(/\/+$/, '') + '/api/v1/user/info',
        method: 'GET', headers: { Authorization: token, Accept: 'application/json' }, timeout: 8000, route: 'auto'
      });
      if (r && r.status === 401 && await window.api.getToken() === token) {
        const cleared = await window.api.logout(token);
        if (cleared !== false && !await window.api.getToken()) window.location.href = 'login.html?expired=1';
      }
    } catch {} // 确认失败不清凭据，下一次 401 可再次确认
    finally { authDeadNoted = false; }
  })();
}
// 面板请求底层：收敛到主进程分发（直连⇄内建代理故障转移 + RemoteHosts 轮换，防阻断/反诈）；
// 单次 IPC；安全请求的有限恢复由主进程统一负责，渲染层不得重放 POST。
// 业务默认 auto，由 cloud 竞速无凭据探测；允许真实 IP，发出后的 POST 不重放。
// 调用方仍可明确指定 proxy；渲染层不拥有选路缓存或恢复循环。
async function panelFetch(url, opts = {}) {
  try {
    if (opts.headers && opts.headers.Authorization && await window.api.getToken() !== opts.headers.Authorization) throw new Error('登录已过期，请重新登录');
    const r = await window.api.panelRequest({
      url, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body || null, timeout: opts.timeout || 15000,
      route: opts.route || 'auto'
    });
    if (r && r.error) throw new Error(r.error);
    const owner = opts.headers && opts.headers.Authorization;
    if (owner && await window.api.getToken() !== owner) {
      if (shopState && shopState.owner === owner) invalidateShop();
      throw new Error('登录已过期，请重新登录');
    }
    if (r.status === 401) noteAuthDead(owner); // 异步确认，不阻塞本次响应返回
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => JSON.parse(r.body),
      text: async () => r.body,
    };
  } catch (e) {
    throw new Error(/超时|timeout/i.test((e && e.message) || '')
      ? '请求超时，请检查网络后重试'
      : ((e && e.message) || '网络连接失败，请检查网络后重试'));
  }
}
// 面板接口错误提取：message/error/msg 依次兜底，全空时带出返回体原文便于定位
function panelErrFromJson(j, res) {
  const msg = (j && (j.message || j.error || j.msg)) || '';
  if (msg) return new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  return new Error('请求失败（HTTP ' + (res && res.status || '?') + '）：' + JSON.stringify(j).slice(0, 100));
}
async function panelApi(path, route) {
  const token = await window.api.getToken();
  if (!token) throw new Error('登录已过期，请重新登录');
  const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + path, {
    headers: { Authorization: token, Accept: 'application/json' }, route
  });
  const j = await res.json();
  if (!res.ok || !j || j.status !== 'success' || j.data == null) throw panelErrFromJson(j, res);
  return j.data;
}
// POST 版 panelApi（下单/优惠券校验/支付结账用）
async function panelPost(path, body, route) {
  const token = await window.api.getToken();
  if (!token) throw new Error('登录已过期，请重新登录');
  const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + path, {
    method: 'POST',
    headers: { Authorization: token, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}), route
  });
  const j = await res.json();
  if (!res.ok || !j || j.status !== 'success' || j.data == null) throw panelErrFromJson(j, res);
  return j.data;
}
// POST 宽松版：部分面板（如本站 checkout）返回裸结构 {type,data:'url'} 没有 status 外壳
// 有 status 外壳按标准解析；无外壳时把整个返回体当 data 用；明确 fail 才抛错
async function panelPostLoose(path, body, route) {
  const token = await window.api.getToken();
  if (!token) throw new Error('登录已过期，请重新登录');
  const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + path, {
    method: 'POST',
    headers: { Authorization: token, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}), route
  });
  const j = await res.json();
  if (!res.ok || !j || typeof j !== 'object' || (j.status !== undefined && j.status !== 'success') || j.data == null) throw panelErrFromJson(j, res);
  return j && j.status === 'success' ? j.data : j;
}
// GET 宽松版：公告接口返回裸结构 {"data":[...]} 没有 status 外壳
async function panelApiLoose(path, route) {
  const token = await window.api.getToken();
  if (!token) throw new Error('登录已过期，请重新登录');
  const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + path, {
    headers: { Authorization: token, Accept: 'application/json' }, route
  });
  const j = await res.json();
  if (!res.ok || !j || typeof j !== 'object' || (j.status !== undefined && j.status !== 'success') || j.data == null) throw panelErrFromJson(j, res);
  if (j && j.status === 'success') return j.data;
  return j && j.data != null ? j.data : j;
}
const moneyStr = cents => '¥' + ((cents || 0) / 100).toFixed(2);
const tsStr = s => (s ? new Date(s * 1000).toLocaleString('zh', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--');
function copyText(txt, msg) {
  try {
    navigator.clipboard.writeText(txt).then(() => updateNsLoad(msg || '已复制单号')).catch(() => {});
  } catch {}
}

// 我的订单：GET /api/v1/user/order/fetch（套餐名优先取订单自带的 plan.name，旧套餐也不丢）
const ORDER_STATUS = {
  '-1': ['已关闭', 'bg-slate-100', '#94a3b8', 'fa-ban'],
  0: ['待付款', 'bg-amber-50', '#d97706', 'fa-clock'],
  1: ['开通中', 'bg-blue-50', '#2563eb', 'fa-spinner'],
  2: ['已取消', 'bg-slate-100', '#94a3b8', 'fa-ban'],
  3: ['已完成', 'bg-emerald-50', '#059669', 'fa-check-circle'],
  4: ['已折抵', 'bg-violet-50', '#7c3aed', 'fa-undo']
};
const ORDER_CYCLE = { onetime: '一次性', month: '月付', quarter: '季付', half_year: '半年付', year: '年付', two_year: '两年付', three_year: '三年付', reset_price: '重置限速', reset_traffic: '重置流量' };
let planNameMap = null; // 缓存 plan_id → 套餐名
async function getPlanNames() {
  if (planNameMap) return planNameMap;
  planNameMap = {};
  try {
    const plans = await panelApi('/api/v1/guest/plan/fetch', 'auto'); // 订单/商店：公开套餐数据，直连优先
    (Array.isArray(plans) ? plans : []).forEach(p => { planNameMap[p.id] = p.name; });
  } catch {}
  return planNameMap;
}
// 订单页（个人中心 → 我的订单，UI 与参考设计一致：时间/单号+复制/状态徽章/套餐/价格）
async function showOrders() {
  switchPage('profile'); // 保证右侧面板/导航状态回到基础态
  Object.keys(pageMap).forEach(p => $(pageMap[p]).classList.add('hidden'));
  $('pageOrders').classList.remove('hidden');
  const epoch = pageEpoch;
  const list = $('ordersList');
  list.innerHTML = '<div style="text-align:center;color:#64748b;padding:40px;">加载中…</div>';
  try {
    const [orders, planNames] = await Promise.all([panelApi('/api/v1/user/order/fetch', 'auto'), getPlanNames()]);
    if (epoch !== pageEpoch) return;
    if (!Array.isArray(orders) || !orders.length) {
      list.innerHTML = '<div style="text-align:center;color:#64748b;padding:40px;">暂无订单</div>';
      return;
    }
    list.replaceChildren();
    orders.forEach(o => {
      const st = ORDER_STATUS[o.status] || ORDER_STATUS[Number(o.status)] || ['未知', 'bg-slate-100', '#94a3b8', 'fa-question-circle'];
      // 接口实际返回的 period 带 _price 后缀（如 month_price），先精确匹配再去后缀兜底
      const pk = o.period || o.cycle || '';
      const cycle = ORDER_CYCLE[pk] || ORDER_CYCLE[String(pk).replace(/_price$/, '')] || '';
      const planName = (o.plan && o.plan.name) || (o.plan_name)
        || (o.plan_id != null && planNames[o.plan_id])
        || (o.plan_id != null && planNames[Number(o.plan_id)])
        || '套餐';
      // 套餐图标徽章：按 plan_id 奇偶轮换蓝/琥珀，与客户端图标徽章风格一致
      const badge = o.plan_id % 2 === 0
        ? 'bg-blue-50 text-blue-600'
        : 'bg-amber-50 text-amber-600';
      const card = document.createElement('div');
      card.className = 'bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-sm hover:shadow-md transition';
      const pending = Number(o.status) === 0; // 待付款才显示 取消/支付 按钮
      card.innerHTML = `
        <div class="flex items-center justify-between mb-2 gap-3">
          <div class="flex items-center gap-2 min-w-0 text-xs text-slate-400">
            <span class="whitespace-nowrap">${tsStr(o.created_at)}</span>
            <span class="flex items-center gap-1 min-w-0">
              <span class="font-mono truncate">${esc(o.trade_no || '--')}</span>
              <button class="copy-no w-6 h-6 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-blue-600 flex items-center justify-center transition flex-shrink-0" title="复制单号"><i class="far fa-copy text-xs"></i></button>
            </span>
          </div>
          <div class="flex items-center gap-1.5 px-2.5 py-1 ${st[1]} rounded-full text-xs whitespace-nowrap flex-shrink-0" style="color:${st[2]}">
            <i class="fas ${st[3]}"></i>
            <span>${st[0]}</span>
          </div>
        </div>
        <div class="border-t border-slate-100 pt-2 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 min-w-0">
            <div class="w-7 h-7 rounded-lg ${badge} flex items-center justify-center flex-shrink-0"><i class="fas fa-clipboard-list text-xs"></i></div>
            <p class="font-medium text-slate-800 text-sm truncate">${esc(planName)}</p>
            <p class="text-xs text-slate-400 whitespace-nowrap">${moneyStr(o.total_amount)} / ${cycle || '套餐'}</p>
          </div>
          ${pending ? `<div class="flex items-center gap-2 flex-shrink-0">
            <button class="cancel-order px-4 py-1.5 rounded-lg text-sm font-medium bg-blue-50 hover:bg-blue-100 text-blue-600 transition">取消</button>
            <button class="pay-order px-4 py-1.5 rounded-lg text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white transition">支付</button>
          </div>` : ''}
        </div>`;
      card.querySelector('.copy-no').onclick = () => copyText(o.trade_no || '');
      if (pending) {
        let cancelBusy = false;
        card.querySelector('.cancel-order').onclick = async () => {
          if (cancelBusy) return;
          cancelBusy = true;
          const owner = await window.api.getToken();
          if (epoch !== pageEpoch) return;
          const ok = await askConfirm({ title: '取消订单', text: '确定要取消这个订单吗？取消后需重新下单。', okText: '确定取消', danger: true });
          if (!ok || !owner || await window.api.getToken() !== owner) { cancelBusy = false; return; }
          if (epoch !== pageEpoch) return;
          if (!cancelAttempts.has(owner)) cancelAttempts.set(owner, new Set());
          const attempts = cancelAttempts.get(owner);
          if (attempts.has(o.trade_no)) { showToast(t(SHOP_UNCERTAIN), 'error'); return; }
          attempts.add(o.trade_no);
          try {
            updateNsLoad('正在取消订单…');
            // xboard 标准契约按订单 id 取消，部分 fork 用 trade_no，两者都传保证兼容
            const cancelled = await panelPost('/api/v1/user/order/cancel', { trade_no: o.trade_no }, 'auto');
            if (cancelled !== true) throw new Error('取消失败');
            clearShopTrade(owner, o.trade_no);
            attempts.delete(o.trade_no);
            if (await window.api.getToken() !== owner || epoch !== pageEpoch) return;
            showToast('订单已取消');
            updateNsLoad('订单已取消');
            showOrders();
          } catch (e) {
            if (epoch === pageEpoch && await window.api.getToken() === owner) showToast(t(SHOP_UNCERTAIN), 'error');
          }
        };
        card.querySelector('.pay-order').onclick = () => payExistingOrder(o, planName);
      }
      list.appendChild(card);
    });
  } catch (e) {
    list.innerHTML = '<div style="text-align:center;color:#ef4444;padding:40px;">' + esc(e.message || '加载失败') + '</div>';
  }
}

// 待付款订单补支付：用订单数据重建 shopState，复用商店的支付弹窗（金额以订单为准）
async function payExistingOrder(o, planName) {
  const pk = o.period || o.cycle || 'month_price';
  const f = newShopFlow({
    plan: { id: o.plan_id, name: planName || '套餐', [pk]: Number(o.total_amount || 0) + Number(o.discount || 0) },
    period: pk, coupon: null, tradeNo: o.trade_no, order: o, balance: null, methods: [], methodId: null
  });
  try {
    await shopOwner(f);
    if (!shopCurrent(f)) return;
    $('shopPayBtn').disabled = false;
    const prior = ledgerFor(f).checkout.get(f.tradeNo);
    if (prior && prior.state === 'known-success' && prior.url) openShopPayModal();
    else if (prior && prior.state !== 'rejected') await reconcileShop(f, f.tradeNo);
    else await loadShopPayment(f);
  } catch { if (shopCurrent(f)) showToast(t(SHOP_UNCERTAIN), 'error'); }
}
$('ordersBack').onclick = () => switchPage('profile');

// 账户页（个人中心 → 账户：仅一个“修改密码”入口，与 Vortex 对齐）
async function showAccount() {
  switchPage('profile'); // 保证右侧面板/导航状态回到基础态
  Object.keys(pageMap).forEach(p => $(pageMap[p]).classList.add('hidden'));
  $('pageAccount').classList.remove('hidden');
  const body = $('accountBody');
  body.replaceChildren();
  const card = document.createElement('div');
  card.className = 'bg-white border border-slate-200 rounded-2xl p-2 shadow-sm';
  card.innerHTML = `
    <button class="w-full flex items-center justify-between p-4 hover:bg-slate-50 rounded-xl transition">
      <span class="font-medium text-slate-700">修改密码</span>
      <i class="fas fa-chevron-right text-slate-400 text-sm"></i>
    </button>`;
  card.querySelector('button').onclick = () => openModal('passwordModal');
  body.appendChild(card);
}
$('accountBack').onclick = () => switchPage('profile');

// 选购套餐（侧边栏购物车 → TunNet 风格套餐卡片：GET /api/v1/guest/plan/fetch，金额单位分）
// 卡片结构：奖牌徽章（名称里的 🥇🥈🥉 决定配色）+ 套餐名 + 价格行（¥价 / 流量 / 周期）+ 特性列表（content 是 JSON 数组）+ 订阅按钮（跳官网下单页）
const SHOP_MEDALS = [
  { re: /\u{1F947}/u, cls: 'bg-amber-100 text-amber-600', icon: 'fa-medal' },  // 金牌
  { re: /\u{1F948}/u, cls: 'bg-slate-100 text-slate-500', icon: 'fa-medal' },  // 银牌
  { re: /\u{1F949}/u, cls: 'bg-violet-50 text-violet-600', icon: 'fa-medal' }  // 铜牌
];
const shopMedalOf = name => SHOP_MEDALS.find(m => m.re.test(name)) || { cls: 'bg-blue-50 text-blue-600', icon: 'fa-bolt' };
const shopCleanName = name => name.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim();
function shopPickPrice(p) { // 优先月付，其次一次性，再按更长周期兜底
  if (p.month_price) return [p.month_price, '月付'];
  if (p.onetime_price) return [p.onetime_price, '一次性'];
  if (p.quarter_price) return [p.quarter_price, '季付'];
  if (p.half_year_price) return [p.half_year_price, '半年付'];
  if (p.year_price) return [p.year_price, '年付'];
  return [0, ''];
}
const shopPriceStr = cents => { const v = (cents || 0) / 100; return '¥' + (Number.isInteger(v) ? v : v.toFixed(2)); };

async function showShop() {
  switchPage('profile'); // 基础态：隐藏右侧面板
  Object.keys(pageMap).forEach(p => $(pageMap[p]).classList.add('hidden'));
  $('pageShop').classList.remove('hidden');
  // 侧边栏高亮购物车图标（switchPage 默认高亮的是个人中心）
  $('navProfile').classList.remove('bg-blue-50', 'text-blue-600');
  $('navProfile').classList.add('text-slate-400');
  $('navShop').classList.add('bg-blue-50', 'text-blue-600');
  $('navShop').classList.remove('text-slate-400');
  const grid = $('shopGrid');
  grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#64748b;padding:40px;">加载中…</div>';
  try {
    const plans = await panelApi('/api/v1/guest/plan/fetch', 'auto'); // 订单/商店：公开套餐数据，直连优先
    const list = (Array.isArray(plans) ? plans : []).filter(p => p.show !== false);
    if (!list.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#64748b;padding:40px;">暂无可购套餐</div>';
      return;
    }
    grid.replaceChildren();
    list.forEach(p => {
      const medal = shopMedalOf(p.name || '');
      const [price, cycle] = shopPickPrice(p);
      let feats = [];
      try { feats = JSON.parse(p.content); } catch {}
      if (!Array.isArray(feats)) feats = [];
      const card = document.createElement('div');
      card.className = 'bg-white border border-slate-200 rounded-2xl p-5 shadow-sm hover:shadow-md transition flex flex-col';
      card.innerHTML = `
        <div class="flex items-center gap-3 mb-4">
          <div class="w-9 h-9 rounded-full ${medal.cls} flex items-center justify-center flex-shrink-0"><i class="fas ${medal.icon} text-sm"></i></div>
          <h3 class="text-lg font-bold text-slate-800 truncate">${esc(shopCleanName(p.name || '套餐'))}</h3>
        </div>
        <p class="mb-4"><span class="text-2xl font-bold text-blue-600">${shopPriceStr(price)}</span>
          <span class="text-xs text-slate-400"> / ${p.transfer_enable || 0}GB / ${cycle}</span></p>
        <ul class="flex-1 mb-5">
          ${feats.map(f => `<li class="flex items-start gap-2 text-sm ${f.support === false ? 'text-slate-400' : 'text-slate-500'} mb-2">
            <span class="w-1.5 h-1.5 rounded-full bg-slate-300 flex-shrink-0" style="margin-top:7px"></span>
            <span>${esc(f.feature || '')}</span></li>`).join('')}
        </ul>
        <button class="shop-buy w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-medium transition active:scale-95">订阅</button>`;
      card.querySelector('.shop-buy').onclick = () => openShopPlanModal(p);
      grid.appendChild(card);
    });
  } catch (e) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#ef4444;padding:40px;">' + esc(e.message || '加载失败') + '</div>';
  }
}

// ═══════════════════════════════════
//  套餐购买流程（TunNet 风格弹窗：选周期 → 优惠券 → 确认订单 → 选支付方式 → 跳转支付）
//  API：order/save 建单、coupon/check 验券、order/getPaymentMethod 支付方式、order/checkout 结账拿支付链接
// ═══════════════════════════════════
const SHOP_PERIODS = [
  ['month_price', '月付'], ['quarter_price', '季付'], ['half_year_price', '半年付'], ['year_price', '年付'], ['onetime_price', '一次性']
];
const shopAvailPeriods = plan => SHOP_PERIODS.filter(([k]) => plan[k]);
const shopPeriodLabel = key => (SHOP_PERIODS.find(([k]) => k === key) || ['', key])[1];
let shopState = null;
// Renderer-session ledger deliberately outlives dialogs. An ambiguous POST is never replayed.
const shopLedger = new Map();
const SHOP_UNCERTAIN = '订单状态待确认，请到我的订单核对，勿重复提交';
function invalidateShop() { if (shopState) shopState.active = false; }
function shopCurrent(f) { return !!f && f.active && shopState === f; }
function newShopFlow(state) {
  invalidateShop();
  shopState = { ...state, plan: Object.freeze({ ...state.plan }), active: true, busy: false, couponBusy: false, owner: null };
  return shopState;
}
async function shopOwner(f) {
  const token = await window.api.getToken();
  if (!shopCurrent(f) || !token || (f.owner && f.owner !== token)) {
    f.active = false;
    throw new Error('登录已过期，请重新登录');
  }
  f.owner = token;
  return token;
}
async function shopRequest(f, path, body, loose = false) {
  const token = await shopOwner(f);
  const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: token, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body), route: 'auto'
  });
  const j = await res.json();
  if (await window.api.getToken() !== token) throw new Error('登录已过期，请重新登录');
  if (!res.ok || !j || typeof j !== 'object' || j.data == null ||
      (j.status !== 'success' && !(loose && j.status === undefined))) {
    const err = panelErrFromJson(j, res);
    // Only an explicit business failure on a non-server-error response permits retry.
    err.orderOutcome = res.status >= 200 && res.status < 500 && j && j.status === 'fail' ? 'rejected' : 'uncertain';
    throw err;
  }
  // Return to the captured owner even after closure, so known trades are retained in its ledger.
  return loose && j.status === undefined ? j : j.data;
}
// Storage boundary: in-memory only. A future main-process adapter must supply
// durable, atomic owner-scoped begin/settle/clear operations before POST dispatch.
function ledgerFor(f) {
  if (!shopLedger.has(f.owner)) shopLedger.set(f.owner, { save: null, checkout: new Map() });
  return shopLedger.get(f.owner);
}
function beginShopAttempt(f, kind, input, trade = null) {
  const ledger = ledgerFor(f);
  const record = { state: 'uncertain', input, trade, url: null };
  if (kind === 'save') ledger.save = record;
  else ledger.checkout.set(trade, record);
  return record;
}
function settleShopAttempt(record, state, data = {}) {
  Object.assign(record, data, { state });
}
function clearShopTrade(owner, trade) {
  const ledger = shopLedger.get(owner);
  if (!ledger) return;
  ledger.checkout.delete(trade);
  if (ledger.save && ledger.save.trade === trade) ledger.save = null;
}
async function reconcileShop(f, trade) {
  const st = await shopRequest(f, '/api/v1/user/order/check?trade_no=' + encodeURIComponent(trade));
  if (!shopCurrent(f)) return;
  if (st === 3 || st === 2 || st === 4) {
    clearShopTrade(f.owner, trade);
    showToast(t(st === 3 ? '已完成' : st === 2 ? '已取消' : '已折抵'));
    closeModals();
  } else showToast(t(st === 1 ? '开通中' : SHOP_UNCERTAIN));
}
async function loadShopPayment(f) {
  const orders = await shopRequest(f, '/api/v1/user/order/fetch');
  if (!shopCurrent(f)) return;
  f.order = Array.isArray(orders) ? orders.find(o => o.trade_no === f.tradeNo) : null;
  if (!f.order) throw new Error(SHOP_UNCERTAIN);
  if (f.order.status !== 0) { await reconcileShop(f, f.tradeNo); return; }
  const u = await shopRequest(f, '/api/v1/user/info');
  if (!shopCurrent(f)) return;
  f.balance = Number(u.balance) || 0;
  const methods = await shopRequest(f, '/api/v1/user/order/getPaymentMethod');
  if (!shopCurrent(f)) return;
  f.methods = Array.isArray(methods) ? methods.filter(m => m && m.id != null) : [];
  f.methodId = f.methods.length ? 0 : null;
  openShopPayModal();
}

// 面板 CouponService：type 1 固定金额（分），type 2 百分比，封顶不超过价格
function shopDiscount(price) {
  const c = shopState && shopState.coupon;
  if (!c) return 0;
  const d = c.type === 2 ? Math.round(price * (Number(c.value) || 0) / 100) : (Number(c.value) || 0);
  return Math.max(0, Math.min(price, d));
}
const shopTotal = () => (shopState ? Math.max(0, (shopState.plan[shopState.period] || 0) - shopDiscount(shopState.plan[shopState.period] || 0)) : 0);

function renderShopPeriods() {
  const wrap = $('shopPeriods');
  wrap.replaceChildren();
  shopAvailPeriods(shopState.plan).forEach(([key, label]) => {
    const sel = shopState.period === key;
    const b = document.createElement('button');
    b.className = 'px-1 py-2 rounded-xl text-xs font-medium transition whitespace-nowrap overflow-hidden ' +
      (sel ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-600 hover:bg-blue-100');
    b.textContent = label + ' ' + shopPriceStr(shopState.plan[key]);
    const f = shopState;
    b.onclick = () => { if (!shopCurrent(f) || f.busy || f.couponBusy) return; f.period = key; f.coupon = null; renderShopPeriods(); renderShopSummary(); };
    wrap.appendChild(b);
  });
}
function renderShopSummary() {
  const base = shopState.plan[shopState.period] || 0;
  const disc = shopDiscount(base);
  $('shopSumPrice').textContent = shopPriceStr(base);
  $('shopSumCoupon').textContent = '- ' + shopPriceStr(disc);
  $('shopConfirm').textContent = '确认订单 ' + shopPriceStr(shopTotal());
}

function openShopPlanModal(plan) {
  const periods = shopAvailPeriods(plan);
  if (!periods.length) return updateNsLoad('该套餐暂无可购买周期');
  newShopFlow({ plan, period: periods[0][0], coupon: null, tradeNo: null, order: null, balance: null, methods: [], methodId: null });
  $('shopConfirm').disabled = false;
  $('shopPayBtn').disabled = false;
  $('shopPlanTitle').textContent = '订阅 - ' + shopCleanName(plan.name || '套餐');
  $('shopCoupon').value = '';
  renderShopPeriods();
  renderShopSummary();
  openModal('shopPlanModal');
}

// 验证优惠码：POST /api/v1/user/coupon/check
$('shopCouponCheck').onclick = async () => {
  const f = shopState;
  if (!shopCurrent(f) || f.busy || f.couponBusy) return;
  const code = $('shopCoupon').value.trim();
  if (!code) return showToast('请输入优惠码', 'error');
  const period = f.period;
  f.couponBusy = true;
  try {
    const d = await shopRequest(f, '/api/v1/user/coupon/check', { code, plan_id: f.plan.id, period });
    if (!shopCurrent(f) || f.period !== period || $('shopCoupon').value.trim() !== code) return;
    if (!d || ![1, 2].includes(d.type) || typeof d.value !== 'number' || !Number.isFinite(d.value) || d.value < 0 || (d.type === 2 && d.value > 100)) throw new Error('优惠码无效');
    f.coupon = Object.freeze({ code, type: d.type, value: d.value });
    renderShopSummary();
    showToast('优惠码已生效');
  } catch (e) {
    if (!shopCurrent(f)) return;
    f.coupon = null;
    renderShopSummary();
    showToast('优惠码无效：' + (e.message || '请检查后重试'), 'error');
  } finally { if (shopCurrent(f)) f.couponBusy = false; }
};

// 确认订单：POST /api/v1/user/order/save 建单，成功后拉支付方式并打开支付弹窗
$('shopConfirm').onclick = async () => {
  const f = shopState;
  if (!shopCurrent(f) || f.busy || f.couponBusy) return;
  const params = Object.freeze({ plan_id: f.plan.id, period: f.period, ...(f.coupon ? { coupon_code: f.coupon.code } : {}) });
  f.busy = true;
  $('shopConfirm').disabled = true;
  try {
    await shopOwner(f);
    if (!shopCurrent(f)) return;
    const ledger = ledgerFor(f);
    if (ledger.save && ledger.save.state !== 'rejected') {
      if (ledger.save.trade) await reconcileShop(f, ledger.save.trade);
      else showToast(t(SHOP_UNCERTAIN), 'error');
      return;
    }
    const record = beginShopAttempt(f, 'save', params);
    let d;
    try { d = await shopRequest(f, '/api/v1/user/order/save', params); }
    catch (e) {
      settleShopAttempt(record, e.orderOutcome === 'rejected' ? 'rejected' : 'uncertain');
      throw e;
    }
    if (typeof d !== 'string' || !d.trim()) throw new Error(SHOP_UNCERTAIN);
    settleShopAttempt(record, 'known-success', { trade: d });
    if (!shopCurrent(f)) return;
    f.tradeNo = d;
    await loadShopPayment(f);
  } catch (e) {
    if (shopCurrent(f)) showToast(t(SHOP_UNCERTAIN), 'error');
  } finally {
    if (shopCurrent(f)) { f.busy = false; $('shopConfirm').disabled = false; }
  }
};

// 支付弹窗金额（分）：优先用服务端订单数据，拿不到才用本地计算兜底
function shopPayAmounts() {
  const base = shopState.plan[shopState.period] || 0;
  const o = shopState.order;
  const selM = shopState.methods[shopState.methodId];
  let disc, bal, payableNoFee;
  if (o && o.total_amount != null) {
    // 服务端口径：优惠取 discount；余额抵扣 = 原价 - 优惠 - 应付（服务端已抵扣时为正）
    disc = o.discount != null ? Number(o.discount) || 0 : shopDiscount(base);
    bal = o.balance_amount != null
      ? Number(o.balance_amount) || 0
      : Math.max(0, base - disc - (Number(o.total_amount) || 0));
    payableNoFee = Number(o.total_amount) || 0;
  } else {
    disc = shopDiscount(base);
    bal = shopState.balance != null ? Math.max(0, Math.min(shopState.balance, base - disc)) : 0;
    payableNoFee = Math.max(0, base - disc - bal);
  }
  const fee = selM && selM.handling_fee_percent ? Math.round(payableNoFee * selM.handling_fee_percent / 100) : 0;
  return { base, disc, bal, fee, payable: Math.max(0, payableNoFee + fee) };
}

function openShopPayModal() {
  // 默认选中第一个支付方式（任何入口进来未选中时兜底）
  if ((shopState.methodId == null || shopState.methods[shopState.methodId] == null) && shopState.methods.length) {
    shopState.methodId = 0;
  }
  const a = shopPayAmounts();
  $('payProductName').textContent = shopCleanName(shopState.plan.name || '套餐') + '（' + shopPeriodLabel(shopState.period) + '）';
  $('payPrice').textContent = shopPriceStr(a.base);
  $('payCoupon').textContent = '- ' + shopPriceStr(a.disc);
  $('payBalance').textContent = '- ' + shopPriceStr(a.bal);
  renderPayMethods();
  openModal('shopPayModal');
}

// checkout 提交给服务端的 method 值（用接口自带的原始 id，全空时兜底下标）
function shopMethodSubmitId(m, idx) {
  if (m.id != null && m.id !== '') return m.id;
  if (m.payment_id != null) return m.payment_id;
  if (m.uuid) return m.uuid;
  return idx;
}

function renderPayMethods() {
  const wrap = $('payMethods');
  wrap.replaceChildren();
  if (!shopState.methods.length) {
    wrap.innerHTML = '<p class="text-sm text-slate-400 py-3">暂无可用支付方式</p>';
  }
  // 选中态用数组下标（不依赖接口字段），只有选中项才渲染对勾图标
  shopState.methods.forEach((m, idx) => {
    const sel = shopState.methodId === idx;
    const sub = m.gateway || m.mark || m.payment || ''; // 网关副标题（如 EPay/BobPay）
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between py-3 border-t border-slate-100 hover:bg-slate-50 rounded-lg transition';
    row.innerHTML = `
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-9 h-9 rounded-lg bg-emerald-50 flex items-center justify-center flex-shrink-0">
          ${m.icon ? `<img src="${esc(String(m.icon))}" class="w-6 h-6 rounded" alt="">` : '<i class="fas fa-wallet text-emerald-600 text-sm"></i>'}
        </div>
        <div class="min-w-0">
          <p class="text-sm font-medium text-slate-800 truncate">${esc(m.name || '支付方式')}</p>
          ${sub ? `<p class="text-xs text-slate-400 truncate">${esc(sub)}</p>` : ''}
        </div>
      </div>
      ${sel ? '<i class="fas fa-check text-blue-600"></i>' : ''}`;
    const f = shopState;
    row.onclick = () => { if (!shopCurrent(f) || f.busy) return; f.methodId = idx; renderPayMethods(); };
    wrap.appendChild(row);
  });
  const a = shopPayAmounts();
  $('payFee').textContent = shopPriceStr(a.fee);
  $('payTotal').textContent = shopPriceStr(a.payable);
  $('shopPayBtn').textContent = '支付 ' + shopPriceStr(a.payable);
}

// Only the verified checkout {type,data} contract may supply an external URL.
function findPayUrl(v) {
  if (!v || ![0, 1].includes(v.type) || typeof v.data !== 'string') return null;
  try {
    const u = new URL(v.data);
    return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

// 支付：POST /api/v1/user/order/checkout 拿支付链接，浏览器打开完成付款
$('shopPayBtn').onclick = async () => {
  const f = shopState;
  if (!shopCurrent(f) || f.busy || !f.tradeNo) return;
  const method = f.methods[f.methodId];
  const input = Object.freeze({ trade_no: f.tradeNo, ...(method ? { method: method.id } : {}) });
  f.busy = true;
  $('shopPayBtn').disabled = true;
  try {
    await shopOwner(f);
    if (!shopCurrent(f)) return;
    const ledger = ledgerFor(f);
    let record = ledger.checkout.get(f.tradeNo);
    if (record && record.state !== 'rejected' && !(record.state === 'known-success' && record.url)) {
      await reconcileShop(f, f.tradeNo); return;
    }
    if (!record || record.state === 'rejected') {
      if ((!method || method.id == null) && !(f.order && f.order.total_amount === 0)) return showToast('请选择支付方式', 'error');
      record = beginShopAttempt(f, 'checkout', input, f.tradeNo);
      let d;
      try { d = await shopRequest(f, '/api/v1/user/order/checkout', input, true); }
      catch (e) {
        settleShopAttempt(record, e.orderOutcome === 'rejected' ? 'rejected' : 'uncertain');
        throw e;
      }
      if (d.type === -1 && d.data === true) {
        settleShopAttempt(record, 'known-success');
        if (shopCurrent(f)) await reconcileShop(f, f.tradeNo);
        return;
      }
      const url = findPayUrl(d);
      if (!url) throw new Error(SHOP_UNCERTAIN);
      settleShopAttempt(record, 'known-success', { url });
    }
    const url = record.url;
    await shopOwner(f);
    if (!shopCurrent(f)) return;
    const ok = await window.api.openExternal(url);
    if (!shopCurrent(f)) return;
    showToast(ok ? '已在浏览器打开支付页，完成付款后订单自动生效' : '打开支付页失败，请稍后重试');
    if (ok) closeModals();
  } catch (e) {
    if (shopCurrent(f)) showToast(t(SHOP_UNCERTAIN), 'error');
  } finally {
    if (shopCurrent(f)) { f.busy = false; $('shopPayBtn').disabled = false; }
  }
};

$('navShop').onclick = () => showShop();
$('shopBack').onclick = () => switchPage('home');

// 钱包余额（进入个人中心时刷新，展示在菜单行右侧）
async function updateWalletBalance() {
  try {
    const u = await panelApi('/api/v1/user/info', 'auto'); // 余额/用量读取，直连优先
    $('walletBalance').textContent = moneyStr(u.balance);
  } catch {}
}
// 站点网址：取面板后台配置的“站点网址”（app_url），管理员可随时修改；会话内缓存，失败回退 API 地址
let siteUrlCache = null;
async function getSiteUrl() {
  if (siteUrlCache) return siteUrlCache;
  try {
    // 5 秒超时：避免开着系统代理时请求挂起导致点击无响应（走主进程分发，同样享受代理故障转移）
    // guest 公开配置也使用 auto 双路。
    const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + '/api/v1/guest/comm/config', { headers: { Accept: 'application/json' }, timeout: 5000, route: 'auto' });
    const j = await res.json();
    const u = j && j.data && j.data.app_url;
    if (u) { siteUrlCache = String(u).replace(/\/+$/, ''); return siteUrlCache; }
  } catch {}
  return APP_CONFIG.API_URL.replace(/\/+$/, '');
}

document.querySelectorAll('.menu-row[data-action]').forEach(item => {
  item.onclick = async () => {
    if (item.dataset.action === 'orders') return showOrders(); // 客户端内直接调 API 展示
    if (item.dataset.action === 'account') return showAccount(); // 客户端内页面：仅修改密码入口
    if (item.dataset.action === 'wallet') { // 钱包：跳后台配置的站点网址（app_url 可后台修改）
      try {
        updateNsLoad('正在打开钱包…');
        const ok = await window.api.openExternal(await getSiteUrl() + '/#/user/wallet');
        updateNsLoad(ok ? '已在浏览器打开钱包' : '打开钱包失败（主进程返回 false）');
      } catch (e) {
        updateNsLoad('打开钱包异常：' + (e && e.message || e));
      }
      return;
    }
    if (item.dataset.action === 'website') { // 打开官网：优先云端下发的 HomePage（OSS 可随时改），再落面板后台配置的“站点网址”（app_url）
      try {
        updateNsLoad('正在打开…');
        const links = (window.api.cloudLinks && await window.api.cloudLinks()) || {};
        const ok = await window.api.openExternal(links.homePage || await getSiteUrl());
        updateNsLoad(ok ? '已在浏览器打开' : '打开失败（主进程返回 false）');
      } catch (e) {
        updateNsLoad('打开异常：' + (e && e.message || e));
      }
      return;
    }
    // Telegram 群：优先云端下发的 TelegramGroup（OSS 可随时改），再落硬编码兜底
    const links = (window.api.cloudLinks && await window.api.cloudLinks()) || {};
    const map = { group: links.telegramGroup || 'https://t.me/sdbpass' };
    const path = map[item.dataset.action];
    if (path !== undefined) {
      const url = path.startsWith('http') ? path : APP_CONFIG.API_URL.replace(/\/+$/, '') + path;
      updateNsLoad('正在打开…');
      window.api.openExternal(url).then(ok => {
        updateNsLoad(ok ? '已在浏览器打开' : '打开失败（主进程返回 false）');
      }).catch(e => updateNsLoad('打开异常：' + (e && e.message || e)));
    }
  };
});

// ═══════════════════════════════════
//  用户信息渲染与刷新（A：拉订阅时解析响应头；B：连接中每 15 分钟±抖动轮询接口）
// ═══════════════════════════════════
// 登录/手动刷新/定时轮询三处共用的 userInfo 写入（getSubscribe 接口返回结构一致）
function saveUserInfoFromApi(d) {
  if (!d) return;
  localStorage.setItem('userInfo', JSON.stringify({
    email: d.email, planName: d.plan?.name || '无套餐',
    transferEnable: d.transfer_enable, used: (d.u || 0) + (d.d || 0),
    u: d.u || 0, d: d.d || 0,
    expiredAt: d.expired_at, resetDay: d.reset_day
  }));
  renderUserInfo();
}
// 解析订阅响应头 subscription-userinfo：upload=..; download=..; total=..; expire=<秒时间戳>
function applySubUserinfo(header) {
  if (!header) return;
  const get = k => { const m = header.match(new RegExp(k + '\\s*=\\s*([0-9]+)', 'i')); return m ? parseInt(m[1]) : null; };
  const up = get('upload'), down = get('download'), total = get('total'), expire = get('expire');
  if (up == null && down == null) return;
  let u = {};
  try { u = JSON.parse(localStorage.getItem('userInfo') || '{}'); } catch { u = {}; }
  if (up != null) u.u = up;
  if (down != null) u.d = down;
  if (up != null && down != null) u.used = up + down;
  if (total != null && total > 0) u.transferEnable = total;
  if (expire != null && expire > 0) u.expiredAt = expire;
  localStorage.setItem('userInfo', JSON.stringify(u));
  renderUserInfo();
}
// 定时轮询用户信息（仅连接期间；15 分钟基准 + 随机抖动，防止大量客户端同一时刻齐射源站）
let userInfoTimer = null;
async function refreshUserInfoFromApi() {
  const token = await window.api.getToken();
  if (!token) return;
  if (document.hidden) return; // 窗口最小化/隐藏时跳过：流量数字无需后台实时
  try {
    // 流量轮询与订阅统一 auto，复用主进程短期可用路径缓存。
    const res = await panelFetch(APP_CONFIG.API_URL.replace(/\/+$/, '') + '/api/v1/user/getSubscribe', {
      headers: { Authorization: token, Accept: 'application/json' }, route: 'auto'
    });
    const j = await res.json();
    if (j.status === 'success' && j.data) saveUserInfoFromApi(j.data);
  } catch (e) { console.warn('[用户信息] 轮询失败（忽略）:', (e && e.message) || e); }
}
function scheduleUserInfoPoll(delay) {
  clearTimeout(userInfoTimer);
  userInfoTimer = setTimeout(() => {
    refreshUserInfoFromApi();
    // 15 分钟 + 0~2 分钟随机抖动（setTimeout 链，每次重新抽样，长期保持错峰）
    scheduleUserInfoPoll(15 * 60 * 1000 + Math.floor(Math.random() * 2 * 60 * 1000));
  }, delay);
}
function startUserInfoPolling() {
  if (userInfoTimer) return;
  // 连接成功后随机延迟 0~30 秒再首次刷新，避免连接高峰（如开机自启后集中连接）齐射源站
  scheduleUserInfoPoll(Math.floor(Math.random() * 30 * 1000));
}
function stopUserInfoPolling() { clearTimeout(userInfoTimer); userInfoTimer = null; }

function renderUserInfo() {
  const raw = localStorage.getItem('userInfo');
  if (!raw) return;
  try {
    const u = JSON.parse(raw);
    $('profileEmail').textContent = u.email || '--';
    $('profilePlan').textContent = u.planName || '无套餐';
    const totalB = u.transferEnable || 0;
    // 真实上/下行流量（旧缓存无 u/d 字段时回退按 used 估算拆分）
    const downB = (u.d != null) ? u.d : (u.used || 0) * 0.9;
    const upB = (u.u != null) ? u.u : (u.used || 0) * 0.1;
    const usedB = downB + upB;
    if (totalB > 0) {
      $('acUsage').textContent = fmtSize(usedB) + ' / ' + fmtSize(totalB);
      const usedPct = Math.min(100, usedB / totalB * 100);
      $('ucBar').style.width = Math.max(0, 100 - usedPct) + '%';
      $('ucPercent').textContent = usedPct.toFixed(1) + '%';
      if (u.resetDay != null) $('ucReset').textContent = u.resetDay + ' 天后重置';
      else if (u.expiredAt) $('ucReset').textContent = '剩余 ' + Math.max(0, Math.round((u.expiredAt * 1000 - Date.now()) / 86400000)) + ' 天';
      // 本期流量 = 上行 + 下行（已用量，与参考设计一致），而非总配额
      const tp = fmtSizeParts(usedB);
      $('tcTotal').textContent = tp[0];
      $('tcUnit').textContent = tp[1];
      // 右上角展示套餐到期时间（无限期/无数据时降级文案）
      $('tcDate').textContent = u.expiredAt
        ? new Date(u.expiredAt * 1000).toLocaleDateString('zh', { year: 'numeric', month: '2-digit', day: '2-digit' })
        : (u.resetDay != null ? '长期有效' : '永久');
      $('rsDown').textContent = fmtSize(downB);
      $('rsUp').textContent = fmtSize(upB);
      // 剩余流量 = 总配额 − 已用（原“当前限速”为写死文案，改为真实数据）
      $('rsLimit').textContent = totalB > 0 ? fmtSize(Math.max(0, totalB - usedB)) : '--';
    }
  } catch {}
}

// ═══════════════════════════════════
//  订阅刷新
// ═══════════════════════════════════
$('refreshSub').onclick = () => doRefreshSub();

// ═══════════════════════════════════
//  远程更新（OSS txt 直连：remote>local 弹窗；自动检查 0~10s 抖动 + 12h TTL，手动绕过）
// ═══════════════════════════════════
let updateInfo = null;
window.api.onUpdateProgress((pct, msg) => {
  const el = $('updNote'); if (!el) return;
  if (pct < 0) { el.textContent = '更新下载失败：' + msg; return; }
  el.textContent = pct >= 100 ? '下载完成，正在调起安装器…' : '正在下载更新包… ' + pct + '%';
});
function showUpdateDlg(r) {
  updateInfo = r;
  $('updTitle').textContent = '发现新版本 v' + r.remote;
  $('updLocal').textContent = 'v' + r.local;
  $('updRemote').textContent = 'v' + r.remote;
  $('updNote').textContent = '更新将在应用内下载并调起安装器完成。';
  $('updNowBtn').disabled = false;
  openModal('updateModal');
}
async function checkUpdate(force) {
  const r = await window.api.checkUpdate(force);
  if (r.hasUpdate) { $('updStatus').textContent = '发现新版本 v' + r.remote; showUpdateDlg(r); }
  else if (r.error) { $('updStatus').textContent = '检查更新失败'; if (force) showToast('检查更新失败：' + r.error, 'error'); }
  else if (!r.skipped) { $('updStatus').textContent = 'SDKDNS is up to date'; if (force) showToast('已是最新版本'); }
  return r;
}
$('checkUpdateBtn').onclick = async () => {
  $('checkUpdateBtn').disabled = true; $('checkUpdateBtn').textContent = '检查中...';
  try { await checkUpdate(true); } catch (e) { showToast('检查更新失败', 'error'); }
  $('checkUpdateBtn').disabled = false; $('checkUpdateBtn').textContent = '检查更新';
};
$('updClose').onclick = closeModals;
$('updLaterBtn').onclick = closeModals;
$('updNowBtn').onclick = async () => {
  if (!updateInfo || !updateInfo.url) return;
  $('updNowBtn').disabled = true;
  $('updNote').textContent = '准备下载更新包…';
  await window.api.startUpdate(updateInfo.url, updateInfo.sha256 || '');
  $('updNowBtn').disabled = false;
};
// 启动自动检查：0~10s 随机抖动削平开机齐射；TTL 内主进程直接跳过（12h → 一天最多提醒 2 次）
setTimeout(() => { checkUpdate(false).catch(() => {}); }, Math.floor(Math.random() * 10000));

// ═══════════════════════════════════
//  诊断信息（与安卓版同构：内存事件环 + 状态快照，点击时组装结构化文本复制反馈）
// ═══════════════════════════════════
const DLOG_MAX = 200;
const dlogRing = [];
function dlog(code, stage, outcome, kv) {
  try {
    let s = new Date().toISOString() + ' code=' + code + ' stage=' + stage + ' outcome=' + outcome;
    if (kv) for (const k in kv) s += ' ' + k + '=' + String(kv[k]).replace(/\s+/g, '_').slice(0, 120);
    dlogRing.push(s);
    if (dlogRing.length > DLOG_MAX) dlogRing.shift();
  } catch (e) {}
}
window.addEventListener('error', e => { try { dlog('js_error', 'runtime', 'caught', { msg: (e && e.message) || 'unknown' }); } catch (x) {} });
window.addEventListener('unhandledrejection', e => { try { const r = e && e.reason; dlog('js_error', 'runtime', 'rejection', { msg: String((r && (r.message || r)) || 'unknown') }); } catch (x) {} });

/* 诊断结论：按当前状态快照推故障域（短码 + 人读说明） */
async function diagConclusion() {
  if (!(await window.api.getToken())) return ['not_logged_in', '未登录或登录已过期'];
  if (!allNodes.length) return ['no_nodes', '节点列表为空：订阅未拉取或解析失败'];
  if (!coreRunning) return ['idle', '未连接（内核服务未运行）'];
  return ['ok', '未发现明显异常'];
}

$('copyDiagBtn').onclick = async () => {
  try {
    const di = await window.api.diagInfo();
    const concl = await diagConclusion();
    const L = [];
    L.push('SDKDNS Diagnostics v1');
    L.push('generated_at=' + new Date().toISOString());
    L.push('diagnosis=' + concl[0]);
    L.push('diagnosis_detail=' + concl[1]);
    L.push('app_version=' + di.version);
    L.push('platform=' + (di.platform || 'windows'));
    L.push('os=' + (di.osName || 'Windows_NT') + '_' + di.os + '_' + di.arch);
    L.push('electron=' + di.electron);
    L.push('chrome=' + di.chrome);
    L.push('core_service=' + di.service);
    // 提权安装/强杀失败的归类 + 本次运行弹过几次 UAC + 服务 wrapper 是否还在（1 在 0 不在 -1 读不到 na 非 Windows）。
    // 用户报「启动失败：需要管理员授权才能安装内核服务」时这一行就能定性：
    // cancelled=在 UAC 点了否 / script_missing=脚本被安全软件删 / policy_no_prompt=策略不弹窗 /
    // access_denied=权限被拒 / other=未归类（要 client.log）；wrapper_0 说明装好后又被删（对应 W4 那条断路）
    L.push('elev=' + (di.elevErr || 'none') + '_tries_' + (di.elevTries != null ? di.elevTries : '?') +
      '_wrapper_' + (di.svcWrapper != null ? di.svcWrapper : '?'));
    // controller=验明控制端口上应答的是不是本客户端的内核（ours/foreign/shell/down）+ 它报的代理条目数。
    // 只回状态与计数，不回任何节点名。用户报"节点全超时"时这一行就能定性：
    // foreign/shell ⇒ 问的不是自己的内核（全超时是假信息）；ours ⇒ 节点是真不通
    try {
      const cs = await window.api.controllerStatus(allNodes.filter(n => !n.isGroup && !n.isInfo).map(n => n.name));
      L.push('controller=' + ((cs && cs.state) || 'unknown') + '_' + ((cs && cs.count) || 0));
    } catch { L.push('controller=unknown'); }
    // 当前测速结果分布（同样只回计数）：unloaded>0 说明有节点名内核不认识；
    // slow 是 >DL_GREEN_MAX（界面显示黄点）的数量，用户报"卡"时用它区分"慢"和"不通"
    {
      const v = Object.values(nodeDelays);
      L.push('delay_stats=total_' + v.length +
        '_ms_' + v.filter(x => x > 0).length +
        '_slow_' + v.filter(x => x > DL_GREEN_MAX).length +
        '_timeout_' + v.filter(x => x === -1).length +
        '_unloaded_' + v.filter(x => x === -2).length +
        '_pending_' + v.filter(x => x == null).length);
    }
    L.push('mix_port=' + di.mixPort);
    L.push('app_uptime=' + di.appUptime);
    L.push('connection=' + (coreRunning ? 'connected' : 'disconnected'));
    L.push('tun_mode=' + isTunMode());
    if (coreRunning && startTime) L.push('uptime=' + Math.floor((Date.now() - startTime) / 1000));
    L.push('logged_in=' + !!(await window.api.getToken()));
    L.push('node_count=' + allNodes.filter(n => !n.isGroup && !n.isInfo).length);
    L.push('selected_node=' + ((selectedNode && selectedNode.name) || 'none').replace(/\s+/g, '_'));
    L.push('api_base=' + APP_CONFIG.API_URL);
    L.push('event_count=' + dlogRing.length);
    L.push('events:');
    for (const ev of dlogRing) L.push(ev);
    const ok = await window.api.clipboardWrite(L.join('\n'));
    if (ok) showToast('诊断信息已复制'); else showToast('复制失败', 'error');
  } catch (e) { showToast('复制失败', 'error'); }
};

// ═══════════════════════════════════
//  速度图 (Canvas)
// ═══════════════════════════════════
function initCanvas() {
  const cv = $('speedCanvas');
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  cvW = cv.clientWidth || 400; cvH = cv.clientHeight || 120;
  cv.width = cvW * dpr; cv.height = cvH * dpr;
  ctx2d = cv.getContext('2d');
  ctx2d.scale(dpr, dpr);
  drawGraph();
}

function drawGraph() {
  if (!ctx2d) return;
  const w = cvW, h = cvH;
  ctx2d.clearRect(0, 0, w, h);
  const maxV = Math.max(1024, ...speedHist.d, ...speedHist.u);
  // 纵轴刻度随量程动态更新
  const st = $('scaleTop'), sm = $('scaleMid');
  if (st) st.textContent = fmtScale(maxV);
  if (sm) sm.textContent = fmtScale(maxV / 2);
  ctx2d.strokeStyle = '#e2e8f0'; ctx2d.lineWidth = 1; ctx2d.setLineDash([]);
  [0.25, 0.5, 0.75].forEach(r => {
    const y = h * r;
    ctx2d.beginPath(); ctx2d.moveTo(0, y); ctx2d.lineTo(w, y); ctx2d.stroke();
  });
  drawArea(ctx2d, speedHist.d, w, h, maxV, '#3b82f6', 'rgba(59,130,246,0.08)');
  drawLine2(ctx2d, speedHist.u, w, h, maxV, '#10b981');
}

function drawArea(ctx, data, w, h, max, stroke, fill) {
  const path = new Path2D();
  for (let i = 0; i < data.length; i++) {
    const x = i / (data.length - 1) * w;
    const y = h - (data[i] / max) * (h - 10) - 2;
    i === 0 ? path.moveTo(x, y) : path.lineTo(x, y);
  }
  const fillPath = new Path2D(path);
  fillPath.lineTo(w, h); fillPath.lineTo(0, h); fillPath.closePath();
  ctx.fillStyle = fill; ctx.fill(fillPath);
  ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.stroke(path);
}

function drawLine2(ctx, data, w, h, max, color) {
  ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  for (let i = 0; i < data.length; i++) {
    const x = i / (data.length - 1) * w;
    const y = h - (data[i] / max) * (h - 10) - 2;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();
}

// ═══════════════════════════════════
//  实时流量 WebSocket
// ═══════════════════════════════════
let ws, wsRetryTimer;
// 控制器端口每装机随机（主进程 settings.json 持久化），不能再写死 9090
let ctrlWsBase = null;
async function ctrlWsUrl() {
  if (ctrlWsBase) return ctrlWsBase;
  let port = 9090; // 主进程没暴露该 IPC 时的兜底（老 preload / 异常）
  try { if (window.api.getCtrlPort) port = await window.api.getCtrlPort() || port; } catch {}
  ctrlWsBase = 'ws://127.0.0.1:' + port + '/traffic';
  return ctrlWsBase;
}
async function connectTraffic() {
  const epoch = attemptEpoch;
  const current = () => currentAttempt(epoch) && coreRunning;
  if (!current()) return;
  try {
    // 归属先行：控制端口被别的代理软件占用时，/traffic 推的是【别人客户端】的上下行速度，
    // 画进我们的曲线就是假数据——用户会拿它判断"我的节点跑不跑得动"，然后报障说节点限速。
    // shell（我们自己的空壳）不拦：那时曲线是 0，是真话
    if (window.api.controllerStatus) {
      let cs = null;
      try { cs = await window.api.controllerStatus(null); } catch { cs = null; }
      if (!current()) return;
      if (cs && cs.state === 'foreign') {
        dlog('traffic', 'ctrl', 'foreign', { count: cs.count });
        $('spDown').textContent = '-'; $('spUp').textContent = '-';
        return;
      }
    }
    const url = await ctrlWsUrl();
    if (!current()) return;
    stopTraffic();
    const socket = new WebSocket(url);
    ws = socket;
    socket.onmessage = e => {
      if (!current() || ws !== socket) return;
      try {
        const t = JSON.parse(e.data);
        speedHist.d.push(t.down); speedHist.d.shift();
        speedHist.u.push(t.up); speedHist.u.shift();
        $('spDown').textContent = fmtSpeed(t.down);
        $('spUp').textContent = fmtSpeed(t.up);
        drawGraph();
      } catch {}
    };
    socket.onclose = () => { if (current() && ws === socket) wsRetryTimer = setTimeout(() => { if (current()) connectTraffic(); }, 2000); };
    socket.onerror = () => { try { socket.close(); } catch {} };
  } catch {}
}
function stopTraffic() { if (ws) { ws.onclose = null; ws.close(); ws = null; } clearTimeout(wsRetryTimer); }

// ═══════════════════════════════════
//  计时器
// ═══════════════════════════════════
setInterval(() => {
  if (!coreRunning) return;
  const epoch = attemptEpoch;
  const current = () => currentAttempt(epoch) && coreRunning;
  const s = Math.floor((Date.now() - startTime) / 1000);
  const m = Math.floor(s / 60), hh = Math.floor(m / 60);
  $('mTime').textContent = hh > 0
    ? hh + ':' + pad(m % 60) + ':' + pad(s % 60)
    : pad(m) + ':' + pad(s % 60);
  // 内核内存占用（/memory 是流式端点，单次读取约需 2 秒，加重入锁避免查询堆叠）
  if (window.api.getMemory && !memBusy) {
    memBusy = true;
    window.api.getMemory()
      .then(mem => { if (current() && mem && mem.inuse != null) $('mMem').textContent = fmtSize(mem.inuse); })
      .catch(() => {})
      .finally(() => { memBusy = false; });
  }
  // 活跃连接数
  if (window.api.getConnections) {
    window.api.getConnections()
      .then(n => { if (current()) $('mConn').textContent = n; })
      .catch(() => {});
  }
  drawGraph();
}, 1000);

// ═══════════════════════════════════
//  工具函数
// ═══════════════════════════════════
function fmtSpeed(b) {
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB/s';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB/s';
  return b + ' B/s';
}
function fmtScale(b) {
  if (b >= 1e6) return (b / 1e6).toFixed(0) + 'M';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + 'K';
  return String(Math.round(b));
}
function fmtSizeParts(b) {
  if (b >= 1099511627776) return [(b / 1099511627776).toFixed(1), 'TiB'];
  if (b >= 1073741824) return [(b / 1073741824).toFixed(1), 'GiB'];
  if (b >= 1048576) return [(b / 1048576).toFixed(1), 'MiB'];
  if (b >= 1024) return [(b / 1024).toFixed(1), 'KiB'];
  return [String(Math.round(b)), 'B'];
}
function fmtSize(b) {
  const p = fmtSizeParts(b);
  return p[0] + ' ' + p[1];
}
function pad(n) { return String(n).padStart(2, '0'); }
function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

// ═══════════════════════════════════
//  进阶设置（移植自安卓版：链式转发 / 规则设定 / 规则资源）
//  数据经主进程 adv.json 持久化；配置在 fetch-subscribe 时注入（dialer-proxy / rule-providers / 自定义规则），重新连接后生效
// ═══════════════════════════════════
let advCfg = { chain: { on: false, active: '', list: [] }, rules: { rules: [], providers: [] } };
let advLoaded = false;
async function loadAdvCfg() {
  try { advCfg = (await window.api.getAdv()) || {}; } catch { advCfg = {}; }
  if (!advCfg.chain || !Array.isArray(advCfg.chain.list)) advCfg.chain = { on: false, active: '', list: [] };
  if (!advCfg.rules || !Array.isArray(advCfg.rules.rules)) advCfg.rules = { rules: [], providers: [] };
  if (!Array.isArray(advCfg.rules.providers)) advCfg.rules.providers = [];
  advLoaded = true;
}
function saveAdvCfg() { return window.api.setAdv(advCfg).catch(() => {}); }
// 与主进程 activeHop 同语义：on 且按 active 取（未命中取首个有效）
function advActiveHop() {
  const c = advCfg.chain;
  if (!c.on) return null;
  const valid = c.list.filter(h => h && String(h.server || '').trim() && (h.port | 0) > 0);
  if (!valid.length) return null;
  return valid.find(h => h.id === c.active) || valid[0];
}

// ── 进阶页（扩展页，仿 showShop：profile 基础态 + 高亮 navAdv）──
async function showAdv() {
  if (!advLoaded) await loadAdvCfg();
  try { resState = (await window.api.resInfo()) || {}; } catch {}
  switchPage('profile'); // 基础态：隐藏右侧面板
  Object.keys(pageMap).forEach(p => $(pageMap[p]).classList.add('hidden'));
  $('pageAdv').classList.remove('hidden');
  $('navProfile').classList.remove('bg-blue-50', 'text-blue-600');
  $('navProfile').classList.add('text-slate-400');
  $('navAdv').classList.add('bg-blue-50', 'text-blue-600');
  $('navAdv').classList.remove('text-slate-400');
  renderAdvSummary();
}
function renderAdvSummary() {
  const hop = advActiveHop();
  $('advChainSb').textContent = hop ? '已启用 · ' + (hop.name || hop.server + ':' + hop.port) : '经由你自己的落地代理出网';
  $('advRulesSb').textContent = advCfg.rules.rules.length + ' 规则 · ' + advCfg.rules.providers.length + ' 规则集';
  renderResSummary();
}
$('navAdv').onclick = () => showAdv();
$('advBack').onclick = () => switchPage('home');
$('advCardChain').onclick = () => openChainModal();
$('advCardRules').onclick = () => openRulesModal();
$('advCardRes').onclick = () => openResModal();

// ── 链式转发（落地跳 + 全节点 dialer-proxy；开关/列表/新增/快速汇入）──
let advChainType = 'ssh';
function advSwitchRender(on) {
  const btn = $('advChainSwitch');
  const knob = btn.querySelector('span');
  btn.classList.toggle('bg-blue-600', on);
  btn.classList.toggle('bg-slate-300', !on);
  knob.classList.toggle('translate-x-5', on);
}
function setAdvTab(tab) {
  $('advTabList').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (tab === 'list' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advTabAdd').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (tab === 'add' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advHopList').classList.toggle('hidden', tab !== 'list');
  $('advAddBox').classList.toggle('hidden', tab !== 'add');
}
// 落地代理列表图标（与安卓端 SVG_HOP_SERVER / SVG_HOP_TRASH 同款）
const SVG_HOP_SERVER = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/></svg>';
const SVG_HOP_TRASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>';
function renderHopList() {
  const c = advCfg.chain;
  $('advHopCount').textContent = c.list.length;
  const wrap = $('advHopList');
  wrap.replaceChildren();
  if (!c.list.length) {
    wrap.innerHTML = '<div class="text-center text-sm text-slate-400 py-4">还没有落地代理，切到「新增落地代理」添加一个</div>';
    return;
  }
  c.list.forEach(h => {
    const active = h.id === c.active; // 与安卓同语义：选中态只看 active，不随总开关
    const row = document.createElement('div');
    row.className = 'hop-item' + (active ? ' on' : '');
    row.innerHTML = `
      <span class="hop-radio"></span>
      <span class="hop-ic">${SVG_HOP_SERVER}</span>
      <span class="hop-main"><span class="hop-l1">${esc(h.server + ':' + h.port)}<b class="hop-badge">${esc(String(h.type || 'ssh').toUpperCase())}</b>${active ? '<b class="hop-use">使用中</b>' : ''}</span>${(h.name || h.user) ? '<span class="hop-l2">' + esc(h.name || h.user) + '</span>' : ''}</span>
      <span class="hop-del advHopDel" title="删除">${SVG_HOP_TRASH}</span>`;
    row.onclick = () => {
      if (c.active === h.id) return;
      c.active = h.id;
      saveAdvCfg(); renderHopList(); renderAdvSummary();
      showToast('已切换落地代理，重新连接后生效');
    };
    row.querySelector('.advHopDel').onclick = (e) => {
      e.stopPropagation();
      c.list = c.list.filter(x => x.id !== h.id);
      if (c.active === h.id) c.active = c.list.length ? c.list[0].id : '';
      saveAdvCfg(); renderHopList(); renderAdvSummary();
      showToast('已删除');
    };
    wrap.appendChild(row);
  });
  renderHopNode();
}
// 链路路径落地节点：有选中落地代理→绿色+服务器地址，否则琥珀色「落地」（与安卓 renderHopNode 同语义）
function renderHopNode() {
  const c = advCfg.chain;
  const h = c.list.find(x => x.id === c.active) || null;
  const node = $('advHopNode');
  node.classList.toggle('hop', !h);
  node.classList.toggle('green', !!h);
  $('advHopPill').textContent = h ? h.server : '落地';
}
function renderChainType() {
  [['ssh', 'advTypeSsh'], ['socks5', 'advTypeSocks5'], ['http', 'advTypeHttp']].forEach(([t, id]) => {
    $(id).className = 'flex-1 px-2 py-1 rounded-md text-xs font-medium ' + (advChainType === t ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  });
}
function setAdvChainType(t) {
  const p = $('advPort');
  const def = advChainType === 'ssh' ? '22' : '1080';
  if (!p.value || p.value === def) p.value = (t === 'ssh' ? '22' : '1080');
  advChainType = t;
  renderChainType();
}
function openChainModal() {
  advSwitchRender(!!advCfg.chain.on);
  ['advName', 'advServer', 'advUser', 'advPass', 'advQuick'].forEach(i => $(i).value = '');
  $('advPort').value = advChainType === 'ssh' ? '22' : '1080';
  renderChainType(); renderHopList(); setAdvTab('list');
  openModal('advChainModal');
}
$('advChainSwitch').onclick = () => {
  const c = advCfg.chain;
  c.on = !c.on;
  if (c.on && !c.list.length) { showToast('请先新增落地代理'); c.on = false; }
  saveAdvCfg(); advSwitchRender(c.on); renderAdvSummary();
  showToast(c.on ? '链式代理已开启，重新连接后生效' : '链式代理已关闭，重新连接后生效');
};
$('advTabList').onclick = () => setAdvTab('list');
$('advTabAdd').onclick = () => setAdvTab('add');
$('advTypeSsh').onclick = () => setAdvChainType('ssh');
$('advTypeSocks5').onclick = () => setAdvChainType('socks5');
$('advTypeHttp').onclick = () => setAdvChainType('http');
// 快速汇入：ssh/socks5/http://user:pass@host:port（与安卓同正则）
const ADV_QUICK_RE = /^(ssh|socks5|http):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:@/]+):(\d+)$/i;
$('advQuickBtn').onclick = () => {
  const m = $('advQuick').value.trim().match(ADV_QUICK_RE);
  if (!m) { showToast('格式不支持：ssh/socks5/http://user:pass@host:port', 'error'); return; }
  setAdvChainType(m[1].toLowerCase());
  $('advServer').value = m[4]; $('advPort').value = m[5];
  $('advUser').value = m[2] || ''; $('advPass').value = m[3] || '';
  $('advQuick').value = '';
};
$('advHopAdd').onclick = () => {
  const server = $('advServer').value.trim();
  const port = parseInt($('advPort').value);
  if (!server || !(port > 0)) { showToast('请填写服务器与端口', 'error'); return; }
  const c = advCfg.chain;
  const hop = { id: 'h' + Date.now().toString(36), name: $('advName').value.trim(), type: advChainType, server, port, user: $('advUser').value.trim(), pass: $('advPass').value };
  c.list.push(hop);
  if (!c.active) c.active = hop.id;
  saveAdvCfg();
  ['advName', 'advServer', 'advUser', 'advPass'].forEach(i => $(i).value = '');
  $('advPort').value = advChainType === 'ssh' ? '22' : '1080';
  renderHopList(); renderAdvSummary(); setAdvTab('list');
  const act = advActiveHop();
  $('advHopPill').textContent = act ? (act.name || act.server) : '落地';
  showToast('已新增落地代理，重新连接后生效');
};
$('advChainClose').onclick = closeModals;

// ── 规则设定（DOMAIN/DOMAIN-SUFFIX 自定义规则 + 已下载规则集列表；优先于 GEOIP/MATCH）──
let advRuleType = 'DOMAIN';
const ADV_POL_BADGE = { DIRECT: 'bg-green-50 text-green-600', PROXY: 'bg-blue-50 text-blue-600', REJECT: 'bg-red-50 text-red-500' };
function renderAdvRuleType() {
  $('advRTypeDomain').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advRuleType === 'DOMAIN' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advRTypeSuffix').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advRuleType === 'DOMAIN-SUFFIX' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
}
function advRuleRow(badge, main, sub, policy, onDel) {
  const row = document.createElement('div');
  row.className = 'border border-slate-200 rounded-xl px-3 py-2 flex items-center gap-2';
  row.innerHTML = `
    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-500 flex-shrink-0">${esc(badge)}</span>
    <span class="flex-1 min-w-0">
      <span class="block text-sm text-slate-700 truncate">${esc(main)}</span>
      ${sub ? '<span class="block text-xs text-slate-400 truncate">' + esc(sub) + '</span>' : ''}
    </span>
    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold flex-shrink-0 ${ADV_POL_BADGE[policy] || ADV_POL_BADGE.PROXY}">${esc(policy)}</span>
    <button class="advRuleDel w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-400 flex items-center justify-center flex-shrink-0" title="删除"><i class="fas fa-trash text-xs"></i></button>`;
  row.querySelector('.advRuleDel').onclick = onDel;
  return row;
}
function renderAdvRuleList() {
  const wrap = $('advRuleList');
  wrap.replaceChildren();
  const rules = advCfg.rules.rules;
  if (!rules.length) {
    wrap.innerHTML = '<div class="text-center text-sm text-slate-400 py-4">暂无规则，点击 + 新增路由规则</div>';
    return;
  }
  rules.forEach(r => wrap.appendChild(advRuleRow(r.type, r.value, '', r.policy, () => {
    advCfg.rules.rules = advCfg.rules.rules.filter(x => x.id !== r.id);
    saveAdvCfg(); renderAdvRuleList(); renderAdvSummary();
    showToast('已删除');
  })));
}
function renderAdvProvList() {
  const wrap = $('advProvList');
  wrap.replaceChildren();
  const provs = advCfg.rules.providers;
  if (!provs.length) {
    wrap.innerHTML = '<div class="text-center text-sm text-slate-400 py-4">暂无规则集，点击 + 新增规则集</div>';
    return;
  }
  provs.forEach(p => wrap.appendChild(advRuleRow('规则集', p.name || '(未命名)',
    (p.src === 'file' ? '本地 · ' : '远程 · ') + p.behavior + ' · ' + p.format + (p.src === 'file' ? ' · ' + p.file : ''),
    p.policy, () => {
      advCfg.rules.providers = advCfg.rules.providers.filter(x => x.id !== p.id);
      saveAdvCfg(); renderAdvProvList(); renderAdvSummary();
      showToast('已删除');
    })));
}
// 规则/规则集双标签（与安卓 setRulesTab 一致）
let advRulesTab = 'rule';
function setAdvRulesTab(t) {
  advRulesTab = t;
  $('advRulesTabRule').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (t === 'rule' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advRulesTabProv').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (t === 'prov' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advRuleWrap').classList.toggle('hidden', t !== 'rule');
  $('advProvWrap').classList.toggle('hidden', t !== 'prov');
}
function openRulesModal() {
  $('advRuleForm').classList.add('hidden');
  $('advProvForm').classList.add('hidden');
  $('advRValue').value = '';
  advRuleType = 'DOMAIN';
  renderAdvRuleType();
  $('advRPolicy').value = 'DIRECT';
  renderAdvRuleList(); renderAdvProvList();
  setAdvRulesTab(advRulesTab);
  openModal('advRulesModal');
}
$('advRulesTabRule').onclick = () => setAdvRulesTab('rule');
$('advRulesTabProv').onclick = () => setAdvRulesTab('prov');
$('advRuleFormToggle').onclick = () => {
  if (advRulesTab === 'rule') { $('advRuleForm').classList.toggle('hidden'); return; }
  const willShow = $('advProvForm').classList.contains('hidden');
  $('advProvForm').classList.toggle('hidden');
  if (willShow) { // 打开即重置（对齐安卓 openProvForm）
    advProvSrc = 'url'; advProvBehavior = 'domain'; advProvFormat = 'yaml'; advProvFile = '';
    ['advProvName', 'advProvUrl'].forEach(i => $(i).value = '');
    $('advProvInterval').value = '86400';
    $('advProvPolicy').value = 'DIRECT';
    $('advProvFileName').textContent = '未选择文件';
    renderAdvProvSrc(); renderAdvProvBehavior(); renderAdvProvFormat();
  }
};
$('advRTypeDomain').onclick = () => { advRuleType = 'DOMAIN'; renderAdvRuleType(); };
$('advRTypeSuffix').onclick = () => { advRuleType = 'DOMAIN-SUFFIX'; renderAdvRuleType(); };
$('advRuleSave').onclick = () => {
  const v = $('advRValue').value.trim();
  if (!v) { showToast('请填写规则值', 'error'); return; }
  advCfg.rules.rules.push({ id: 'r' + Date.now().toString(36), type: advRuleType, value: v, policy: $('advRPolicy').value });
  saveAdvCfg();
  $('advRValue').value = '';
  $('advRuleForm').classList.add('hidden');
  renderAdvRuleList(); renderAdvSummary();
  showToast('已新增规则，重新连接后生效');
};
$('advRulesClose').onclick = closeModals;

// ── 新建规则集表单（远程 URL / 本地文件，行为/格式/间隔/策略，对齐安卓 saveProv）──
let advProvSrc = 'url', advProvBehavior = 'domain', advProvFormat = 'yaml', advProvFile = '';
function renderAdvProvSrc() {
  $('advProvSrcUrl').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvSrc === 'url' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advProvSrcFile').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvSrc === 'file' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advProvUrlRow').classList.toggle('hidden', advProvSrc !== 'url');
  $('advProvFileRow').classList.toggle('hidden', advProvSrc !== 'file');
  $('advProvIntervalRow').classList.toggle('hidden', advProvSrc !== 'url');
  $('advProvFmtText').classList.toggle('hidden', advProvSrc !== 'url'); // 本地文件不支持 text
  if (advProvSrc === 'file' && advProvFormat === 'text') { advProvFormat = 'yaml'; renderAdvProvFormat(); }
}
function renderAdvProvBehavior() {
  $('advProvBehDomain').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvBehavior === 'domain' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advProvBehIpcidr').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvBehavior === 'ipcidr' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
}
function renderAdvProvFormat() {
  $('advProvFmtYaml').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvFormat === 'yaml' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advProvFmtText').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvFormat === 'text' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500') + (advProvSrc !== 'url' ? ' hidden' : '');
  $('advProvFmtMrs').className = 'px-2.5 py-1 rounded-md text-xs font-medium ' + (advProvFormat === 'mrs' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
}
$('advProvSrcUrl').onclick = () => { advProvSrc = 'url'; renderAdvProvSrc(); };
$('advProvSrcFile').onclick = () => { advProvSrc = 'file'; renderAdvProvSrc(); };
$('advProvBehDomain').onclick = () => { advProvBehavior = 'domain'; renderAdvProvBehavior(); };
$('advProvBehIpcidr').onclick = () => { advProvBehavior = 'ipcidr'; renderAdvProvBehavior(); };
$('advProvFmtYaml').onclick = () => { advProvFormat = 'yaml'; renderAdvProvFormat(); };
$('advProvFmtText').onclick = () => { advProvFormat = 'text'; renderAdvProvFormat(); };
$('advProvFmtMrs').onclick = () => { advProvFormat = 'mrs'; renderAdvProvFormat(); };
$('advProvPick').onclick = async () => {
  const r = await window.api.pickProvFile();
  if (r && r.ok) { advProvFile = r.file; $('advProvFileName').textContent = r.file; }
  else if (r && r.err) showToast('文件读取失败：' + r.err, 'error');
};
$('advProvSave').onclick = () => {
  const name = $('advProvName').value.trim();
  const url = $('advProvUrl').value.trim();
  if (advProvSrc === 'url' && !/^http/.test(url)) { showToast('请填写有效的 URL', 'error'); return; }
  if (advProvSrc === 'file' && !advProvFile) { showToast('请先选择本地文件', 'error'); return; }
  advCfg.rules.providers.push({
    id: 'p' + Date.now().toString(36), src: advProvSrc, name, url, file: advProvFile,
    behavior: advProvBehavior, format: advProvFormat,
    interval: parseInt($('advProvInterval').value) || 86400, policy: $('advProvPolicy').value
  });
  saveAdvCfg();
  ['advProvName', 'advProvUrl'].forEach(i => $(i).value = '');
  $('advProvInterval').value = '86400';
  advProvFile = ''; $('advProvFileName').textContent = '未选择文件';
  $('advProvForm').classList.add('hidden');
  renderAdvProvList(); renderAdvSummary();
  showToast('已新增规则集，重新连接后生效');
};

// ── 规则资源（MetaCubeX/meta-rules-dat 内置清单：mrs → RUNTIME\rules，geo 库 → RUNTIME）──
const RES_RAW = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/';
const RES_CDN = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/';
const RES_MIRROR = ['https://ghfast.top/', 'https://gh-proxy.com/'];
const RES_PROVS = [
  { file: 'geoip-cn.mrs', desc: '中国大陆 IP', path: 'geo/geoip/cn.mrs' },
  { file: 'geoip-private.mrs', desc: '私有网络 IP', path: 'geo/geoip/private.mrs' },
  { file: 'geoip-telegram.mrs', desc: 'Telegram IP', path: 'geo/geoip/telegram.mrs' },
  { file: 'geosite-cn.mrs', desc: '中国大陆站点', path: 'geo/geosite/cn.mrs' },
  { file: 'geosite-apple-cn.mrs', desc: 'Apple 中国站点', path: 'geo/geosite/apple-cn.mrs' },
  { file: 'geosite-gfw.mrs', desc: 'GFWList 站点', path: 'geo/geosite/gfw.mrs' },
  { file: 'geosite-ads-all.mrs', desc: '广告域名', path: 'geo/geosite/category-ads-all.mrs' }
];
const RES_DATS = [
  { file: 'country.mmdb', name: 'Country.mmdb', desc: 'GeoIP 资料库 (mmdb)' },
  { file: 'geoip.dat', name: 'GeoIP.dat', desc: 'GeoIP 数据文件' },
  { file: 'geosite.dat', name: 'GeoSite.dat', desc: 'GeoSite 数据文件' }
];
let resTab = 'prov', resState = {}, resBusy = {};
function resUrls(it) {
  if (it.path) return [RES_RAW + it.path, RES_CDN + it.path];
  const rel = 'github.com/MetaCubeX/meta-rules-dat/releases/download/latest/' + it.file;
  return RES_MIRROR.map(m => m + rel).concat(['https://' + rel]);
}
const resDest = it => it.path ? 'rules' : 'home';
const fmtResSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B';
const fmtResDate = ts => { const d = new Date(ts); return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
function renderResSummary() {
  const all = [...RES_PROVS, ...RES_DATS];
  const done = all.filter(it => resState[it.file]).length;
  $('advResSb').textContent = done ? '已下载 ' + done + ' / ' + all.length + ' 项' : '内置规则集一键下载';
}
function renderResList() {
  const mk = (items, wrap) => {
    wrap.replaceChildren();
    items.forEach(it => {
      const st = resState[it.file];
      const busy = !!resBusy[it.file];
      const row = document.createElement('div');
      row.className = 'border border-slate-200 rounded-xl px-3 py-2.5 flex items-center gap-3';
      row.innerHTML = `
        <span class="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0"><i class="fas fa-${it.path ? 'file-alt' : 'globe-asia'} text-xs"></i></span>
        <span class="flex-1 min-w-0">
          <span class="block text-sm font-medium text-slate-700 truncate">${esc(it.name || it.file)}</span>
          <span class="block text-xs text-slate-400">${esc(it.desc)}${st ? ' · ' + fmtResSize(st.size) + ' · ' + fmtResDate(st.ts) : ''}</span>
        </span>
        <button class="advResDl px-3 py-1.5 rounded-lg text-xs font-bold transition flex-shrink-0 ${st ? 'bg-slate-100 hover:bg-slate-200 text-slate-600' : 'bg-blue-600 hover:bg-blue-700 text-white'}">${busy ? '下载中…' : st ? '更新' : '下载'}</button>`;
      const btn = row.querySelector('.advResDl');
      btn.disabled = busy;
      btn.onclick = () => advResDownload(it);
      wrap.appendChild(row);
    });
  };
  mk(RES_PROVS, $('advResProvList'));
  mk(RES_DATS, $('advResDatList'));
  $('advResTabProv').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (resTab === 'prov' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advResTabDat').className = 'px-3 py-1 rounded-md text-xs font-medium ' + (resTab === 'dat' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
  $('advResProvList').classList.toggle('hidden', resTab !== 'prov');
  $('advResDatList').classList.toggle('hidden', resTab !== 'dat');
}
async function advResDownload(it) {
  if (resBusy[it.file]) return;
  resBusy[it.file] = true; renderResList();
  try {
    const r = await window.api.resFetch(it.file, JSON.stringify(resUrls(it)), resDest(it));
    if (r && r.ok) { resState[it.file] = { size: r.size, ts: r.ts }; showToast('已下载 ' + it.file); }
    else showToast(t((r && r.err) || '下载失败'), 'error');
  } catch { showToast('下载失败', 'error'); }
  resBusy[it.file] = false;
  renderResList(); renderResSummary();
}
async function openResModal() {
  try { resState = (await window.api.resInfo()) || {}; } catch {}
  renderResList();
  openModal('advResModal');
}
$('advResTabProv').onclick = () => { resTab = 'prov'; renderResList(); };
$('advResTabDat').onclick = () => { resTab = 'dat'; renderResList(); };
$('advResAll').onclick = async () => {
  for (const it of [...RES_PROVS, ...RES_DATS]) await advResDownload(it);
};
$('advResClose').onclick = closeModals;

// twemoji 异步加载，避免 CDN 不通时阻塞页面；加载成功后补渲染一次已出现的 emoji
// （原 index.html 内联脚本外置：CSP script-src 不含 unsafe-inline）
(function () {
  // font-awesome 异步 CSS：media=print 先加载不阻塞，加载完切回 all
  // （原 link 的 onload 内联属性被 CSP 拦截，改为 addEventListener 外置处理）
  var fa = document.querySelector('link[href*="font-awesome"]');
  if (fa) {
    if (fa.sheet) fa.media = 'all';
    else fa.addEventListener('load', function () { fa.media = 'all'; });
  }
  var s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/twemoji@14.0.2/dist/twemoji.min.js';
  s.crossOrigin = 'anonymous';
  s.onload = function () {
    ['nsFlag'].forEach(function (id) { var el = document.getElementById(id); if (el && window.twemoji) twemoji.parse(el, { base: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/', folder: 'svg', ext: '.svg' }); });
    var nl = document.getElementById('nodeModalList');
    if (nl && window.twemoji) parseEmoji(nl);
  };
  document.head.appendChild(s);
})();

// ═══════════════════════════════════
//  AI 助手（BYOK 流式对话；历史持久化可手动清理）
// ═══════════════════════════════════
let aiMessages = [];   // 当前会话 [{role,content}]，与持久化历史同源
let aiStreaming = false;
let aiModelsLoaded = false;
let aiChunkHandler = null, aiDoneHandler = null, aiErrHandler = null;
// 流式事件全局只注册一次，按当前会话的 handler 变量分发，避免每次发送累积监听器
window.api.onAiChunk(d => { if (aiChunkHandler) aiChunkHandler(d); });
window.api.onAiDone(() => { if (aiDoneHandler) aiDoneHandler(); });
window.api.onAiError(m => { if (aiErrHandler) aiErrHandler(m); });

function aiScrollBottom() { const el = $('aiMsgs'); if (el) el.scrollTop = el.scrollHeight; }
function aiAddBubble(role, text) {
  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.justifyContent = role === 'user' ? 'flex-end' : 'flex-start';
  const bub = document.createElement('div');
  bub.style.maxWidth = '80%';
  bub.style.padding = '10px 14px';
  bub.style.borderRadius = '14px';
  bub.style.fontSize = '13px';
  bub.style.lineHeight = '1.6';
  bub.style.whiteSpace = 'pre-wrap';
  bub.style.wordBreak = 'break-word';
  if (role === 'user') { bub.style.background = '#2563eb'; bub.style.color = '#fff'; }
  else { bub.style.background = '#f1f5f9'; bub.style.color = '#334155'; }
  bub.textContent = text;
  wrap.appendChild(bub);
  $('aiMsgList').appendChild(wrap);
  aiScrollBottom();
  return bub;
}
function aiRenderHistory() {
  $('aiMsgList').innerHTML = '';
  (aiMessages || []).forEach(m => aiAddBubble(m.role, m.content));
}
async function aiLoadModels() {
  const sel = $('aiModelSel');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '';
  const r = await window.api.aiModels();
  const list = (r && r.models) || [];
  if (list.length) {
    list.forEach(id => { const o = document.createElement('option'); o.value = id; o.textContent = id; sel.appendChild(o); });
    if (prev && list.includes(prev)) sel.value = prev;
  } else {
    const o = document.createElement('option'); o.value = ''; o.textContent = (r && r.error) ? '拉取失败·检查Key' : '未配置'; sel.appendChild(o);
  }
}
async function showAi() {
  switchPage('profile'); // 基础态：隐藏右侧面板
  Object.keys(pageMap).forEach(p => $(pageMap[p]).classList.add('hidden'));
  ['pageOrders', 'pageAccount', 'pageShop', 'pageAdv'].forEach(id => $(id).classList.add('hidden'));
  $('pageAi').classList.remove('hidden');
  $('navProfile').classList.remove('bg-blue-50', 'text-blue-600');
  $('navProfile').classList.add('text-slate-400');
  $('navAi').classList.add('bg-blue-50', 'text-blue-600');
  $('navAi').classList.remove('text-slate-400');
  if (!aiMessages.length) { aiMessages = (await window.api.aiGetHistory()) || []; aiRenderHistory(); }
  if (!aiModelsLoaded) { aiModelsLoaded = true; aiLoadModels(); }
}
async function aiSend() {
  if (aiStreaming) return;
  const input = $('aiInput');
  const text = input.value.trim();
  if (!text) return;
  const model = $('aiModelSel').value;
  if (!model) { showToast('未就绪：请先点右上角钥匙图标填写 API Key', 'error'); return; }
  input.value = '';
  aiMessages.push({ role: 'user', content: text });
  aiAddBubble('user', text);
  const bub = aiAddBubble('assistant', '');
  let acc = '';
  aiStreaming = true;
  $('aiSendBtn').classList.add('hidden');
  $('aiStopBtn').classList.remove('hidden');
  // 等待首字期间的“正在思考”动效，避免空白气泡让用户以为卡死；首个分块到达即清除
  let thinkN = 1;
  bub.textContent = '正在思考…';
  const thinkTimer = setInterval(() => { thinkN = thinkN % 3 + 1; bub.textContent = '正在思考' + '…'.repeat(thinkN); }, 400);
  const stopThink = () => clearInterval(thinkTimer);
  const end = (errMsg) => {
    aiStreaming = false;
    stopThink();
    aiChunkHandler = aiDoneHandler = aiErrHandler = null;
    $('aiSendBtn').classList.remove('hidden');
    $('aiStopBtn').classList.add('hidden');
    if (errMsg) bub.textContent = (acc ? acc + '\n' : '') + '⚠ ' + errMsg;
    else if (!acc) bub.textContent = '（模型未返回内容）';
    if (bub.textContent) aiMessages.push({ role: 'assistant', content: bub.textContent });
    window.api.aiSaveHistory(aiMessages);
  };
  aiChunkHandler = d => { stopThink(); acc += d; bub.textContent = acc; aiScrollBottom(); };
  aiDoneHandler = () => end(null);
  aiErrHandler = m => end(m);
  const r = await window.api.aiChat({ model, messages: aiMessages.slice(-20) });
  if (r && r.error && aiStreaming) end(r.error);
}
$('navAi').onclick = () => showAi();
$('aiBack').onclick = () => switchPage('home');
$('aiSendBtn').onclick = aiSend;
$('aiStopBtn').onclick = () => { window.api.aiStop(); };
$('aiInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSend(); } });
$('aiClearBtn').onclick = async () => {
  const ok = await askConfirm({ title: '清空历史', text: '清空全部 AI 会话历史？', okText: '清空', danger: true });
  if (!ok) return;
  aiMessages = [];
  $('aiMsgList').innerHTML = '';
  await window.api.aiClearHistory();
};
$('aiCfgBtn').onclick = async () => {
  const c = await window.api.aiGetCfg();
  $('aiKeyInput').value = (c && c.key) || '';
  $('aiBaseUrlInput').value = (c && c.baseUrl) || '';
  openModal('aiCfgModal');
};
$('aiCfgCancel').onclick = () => { closeModals(); };
$('aiCfgSave').onclick = async () => {
  await window.api.aiSetCfg({ key: $('aiKeyInput').value.trim(), baseUrl: $('aiBaseUrlInput').value.trim() });
  closeModals();
  aiModelsLoaded = true;
  aiLoadModels();
};

connectTraffic();
