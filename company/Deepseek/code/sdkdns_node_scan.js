const http = require('http');
const net = require('net');
const tls = require('tls');

const API = 'http://127.0.0.1:46682';
const GROUP = 'SDK DNS';
const PORT = 7890;

function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, { method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(d));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function probe(host, path = '/') {
  return new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    s.setTimeout(12000, () => { finish('timeout'); s.destroy(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) { finish('connect-fail'); s.destroy(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(12000, () => { finish('read-timeout'); t.destroy(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => {
        const status = r.split('\r\n')[0];
        const i = r.indexOf('\r\n\r\n');
        const body = r.slice(i + 4);
        const blocked = /you have been blocked|Unable to access/i.test(body);
        finish(status + (blocked ? ' [BLOCKED]' : ''));
      });
      t.on('error', (e) => finish('tls-' + (e.code || e.message)));
    });
    s.on('error', (e) => finish('sock-' + e.code));
  });
}

(async () => {
  const proxies = JSON.parse(await api('GET', '/proxies')).proxies;
  const group = proxies[GROUP];
  console.log('current:', group.now);
  const all = group.all.filter((n) => /日本|美国|新加坡|韩国/.test(n) && !/以下|注意|剩余|套餐|官网|邮件/.test(n));
  console.log('testing:', all.join(' | '));
  const results = [];
  for (const name of all) {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name });
    await new Promise((r) => setTimeout(r, 1200));
    const ab = await probe('ab.chatgpt.com', '/');
    const cg = await probe('chatgpt.com', '/');
    results.push({ name, ab, cg });
    console.log(name.padEnd(26), '| ab:', ab.padEnd(26), '| chatgpt:', cg);
  }
  const good = results.find((r) => /^HTTP\/1\.1 200/.test(r.ab) && /^HTTP\/1\.1 200/.test(r.cg));
  const partial = results.find((r) => !/BLOCKED/.test(r.ab));
  const pick = good || partial;
  if (pick) {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name: pick.name });
    console.log('PICKED:', pick.name, '| ab:', pick.ab, '| chatgpt:', pick.cg);
  } else {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name: group.now });
    console.log('none good, restored', group.now);
  }
})();
