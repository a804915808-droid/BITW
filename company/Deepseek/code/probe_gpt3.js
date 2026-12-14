// Check: (a) direct TCP to the IPs the app complained about, (b) authoritative answer via DoH through the proxy.
const net = require('net');
const tls = require('tls');

const ips = [['108.160.167.167', 443], ['199.96.63.163', 443], ['108.160.163.112', 443], ['103.252.115.153', 443], ['31.13.94.23', 443]];

function tcp(host, port) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect({ host, port });
    s.setTimeout(6000);
    s.on('connect', () => { console.log(`${host.padEnd(18)} ${port} CONNECTED (${Date.now() - t0}ms)`); s.destroy(); resolve(); });
    s.on('timeout', () => { console.log(`${host.padEnd(18)} ${port} TIMEOUT`); s.destroy(); resolve(); });
    s.on('error', (e) => { console.log(`${host.padEnd(18)} ${port} ${e.code} (${Date.now() - t0}ms)`); resolve(); });
  });
}

function doh(name) {
  return new Promise((resolve) => {
    const s = net.connect(7890, '127.0.0.1', () => s.write('CONNECT cloudflare-dns.com:443 HTTP/1.1\r\nHost: cloudflare-dns.com:443\r\n\r\n'));
    let buf = '';
    s.setTimeout(20000, () => { console.log('DoH TIMEOUT'); s.destroy(); resolve(); });
    s.on('error', (e) => { console.log('DoH PROXY ERR', e.code); resolve(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      const t = tls.connect({ socket: s, servername: 'cloudflare-dns.com', ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET /dns-query?name=${name}&type=A HTTP/1.1\r\nHost: cloudflare-dns.com\r\nAccept: application/dns-json\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(20000, () => { console.log('DoH READ TIMEOUT'); t.destroy(); resolve(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => {
        const i = r.indexOf('\r\n\r\n');
        let body = r.slice(i + 4);
        if (/transfer-encoding: chunked/i.test(r.slice(0, i))) body = body.replace(/^[0-9a-f]+\r\n/gim, '');
        try {
          const j = JSON.parse(body);
          const ans = (j.Answer || []).filter((a) => a.type === 1).map((a) => a.data);
          console.log(`DoH ${name.padEnd(18)} -> ${ans.join(', ') || '(none)'}`);
        } catch { console.log(`DoH ${name.padEnd(18)} -> unparsed: ${body.slice(0, 120)}`); }
        resolve();
      });
    });
  });
}

(async () => {
  for (const [h, p] of ips) await tcp(h, p);
  for (const n of ['chatgpt.com', 'api.openai.com', 'auth.openai.com']) await doh(n);
})();
