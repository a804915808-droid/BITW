const https = require('https');

function get(host, path, headers = {}) {
  return new Promise((resolve) => {
    const req = https.get({ host, path, headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json', ...headers }, timeout: 12000, rejectUnauthorized: false }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        console.log('==', host + path, res.statusCode, res.headers['content-type'], 'len', d.length);
        console.log('   ', JSON.stringify(d.slice(0, 300)));
        resolve();
      });
    });
    req.on('timeout', () => { console.log('==', host, path, 'TIMEOUT'); req.destroy(); resolve(); });
    req.on('error', (e) => { console.log('==', host, path, 'ERR', e.code || e.message); resolve(); });
  });
}

(async () => {
  await get('grrrs.sdkdns1.com', '/api/v1/guest/comm/config');
  await get('grrrs.sdkdns1.com', '/api/v1/user/info');
  await get('meta.sdkdns.com', '/api/v1/guest/comm/config');
})();
