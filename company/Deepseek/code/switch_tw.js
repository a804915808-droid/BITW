const http = require('http');
const net = require('net');
const tls = require('tls');

const API = 'http://127.0.0.1:9097';
const GROUP = 'SDK DNS';
const TARGET = '🇹🇼台湾-01 T 1.0x';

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

function req(host, path = '/') {
  return new Promise((resolve) => {
    const s = net.connect(7897, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    s.setTimeout(18000, () => { finish('timeout'); s.destroy(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) { finish('connect-fail'); s.destroy(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\nAccept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8\r\nAccept-Language: zh-CN,zh;q=0.9,en;q=0.8\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(18000, () => { finish('read-timeout'); t.destroy(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => { finish(r.split('\r\n')[0] || 'empty'); });
      t.on('error', (e) => finish('tls-' + (e.code || e.message)));
    });
    s.on('error', (e) => finish('sock-' + e.code));
  });
}

(async () => {
  await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name: TARGET });
  await new Promise((r) => setTimeout(r, 1500));
  const now = JSON.parse(await api('GET', '/proxies')).proxies[GROUP].now;
  console.log('active node:', now);
  for (const [h, p] of [['api.ip.sb', '/ip'], ['chatgpt.com', '/'], ['ab.chatgpt.com', '/'], ['auth.openai.com', '/'], ['api.openai.com', '/v1/models']]) {
    console.log(h.padEnd(20), '->', await req(h, p));
  }
})();
