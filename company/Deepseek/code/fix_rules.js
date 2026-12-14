const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const tls = require('tls');

const dir = path.join(process.env.APPDATA, 'io.github.clash-verge-rev.clash-verge-rev');
const runtime = path.join(dir, 'clash-verge.yaml');
const profile = path.join(dir, 'profiles', 'SdkNewLocal.yaml');

const RULES = [
  'DOMAIN-SUFFIX,chatgpt.com,SDK DNS',
  'DOMAIN-SUFFIX,chat.com,SDK DNS',
  'DOMAIN-SUFFIX,openai.com,SDK DNS',
  'DOMAIN-SUFFIX,oaistatic.com,SDK DNS',
  'DOMAIN-SUFFIX,oaiusercontent.com,SDK DNS',
  'DOMAIN-SUFFIX,sora.com,SDK DNS',
];

function patch(yaml) {
  if (yaml.includes('DOMAIN-SUFFIX,chatgpt.com,SDK DNS')) return yaml;
  const lines = yaml.split('\n');
  const idx = lines.findIndex((l) => /^rules:\s*$/.test(l));
  if (idx < 0) throw new Error('rules: not found');
  const ins = RULES.map((r) => '- ' + r);
  lines.splice(idx + 1, 0, ...ins);
  return lines.join('\n');
}

function apiPut(payloadYaml) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ payload: payloadYaml });
    const req = http.request('http://127.0.0.1:9097/configs?force=true', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(res.statusCode + ' ' + d.slice(0, 120)));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function test(host, p = '/') {
  return new Promise((resolve) => {
    const s = net.connect(7897, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    s.setTimeout(15000, () => { finish('timeout'); s.destroy(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) { finish('connect-fail'); s.destroy(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${p} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(15000, () => { finish('read-timeout'); t.destroy(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => finish(r.split('\r\n')[0] || 'empty'));
      t.on('error', (e) => finish('tls-' + (e.code || e.message)));
    });
    s.on('error', (e) => finish('sock-' + e.code));
  });
}

(async () => {
  const runtimeYaml = fs.readFileSync(runtime, 'utf8');
  const patched = patch(runtimeYaml);
  console.log('runtime patched:', patched !== runtimeYaml);
  const res = await apiPut(patched);
  console.log('reload:', res);
  await new Promise((r) => setTimeout(r, 1500));
  for (let i = 0; i < 3; i++) {
    console.log('chatgpt test', i + 1, '->', await test('chatgpt.com', '/'));
  }
  console.log('ab test ->', await test('ab.chatgpt.com', '/'));
  console.log('session api ->', await test('chatgpt.com', '/api/auth/session'));

  const profileYaml = fs.readFileSync(profile, 'utf8');
  const profilePatched = patch(profileYaml);
  if (profilePatched !== profileYaml) {
    fs.writeFileSync(profile, profilePatched, 'utf8');
    console.log('profile file patched and saved');
  } else {
    console.log('profile already contains rules');
  }
})();
