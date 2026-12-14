const https = require('https');
const tls = require('tls');
const dns = require('dns');

function doh(name, type = 'A') {
  return new Promise((resolve) => {
    https.get(`https://cloudflare-dns.com/dns-query?name=${name}&type=${type}`, { headers: { accept: 'application/dns-json' }, timeout: 12000 }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try { const j = JSON.parse(d); console.log('DoH', name, type, '->', (j.Answer || []).map((a) => a.data).join(', ') || '(none)'); }
        catch (e) { console.log('DoH parse fail', d.slice(0, 200)); }
        resolve();
      });
    }).on('error', (e) => { console.log('DoH err', name, e.code); resolve(); });
  });
}

function tlsToIP(ip, servername) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: ip, port: 443, servername, rejectUnauthorized: false, timeout: 10000 }, () => {
      console.log('TLS', ip, 'SNI', servername, '=> OK', s.getProtocol());
      s.end(); resolve();
    });
    s.on('timeout', () => { console.log('TLS', ip, 'SNI', servername, '=> TIMEOUT'); s.destroy(); resolve(); });
    s.on('error', (e) => { console.log('TLS', ip, 'SNI', servername, '=> ERR', e.code || e.message); resolve(); });
  });
}

function sysResolve(name) {
  return new Promise((r) => dns.resolve4(name, (e, a) => { console.log('system DNS', name, '->', e ? e.code : a.join(', ')); r(); }));
}

(async () => {
  await sysResolve('sdk1.dmitai.com');
  await doh('sdk1.dmitai.com');
  await doh('dmitai.com');
  await tlsToIP('103.135.251.202', 'www.baidu.com');
  await tlsToIP('103.135.251.202', 'sdk1.dmitai.com');
  await doh('www.baidu.com');
})();
