const https = require('https');
https.get({ host: 'grrrs.sdkdns1.com', path: '/', timeout: 15000, rejectUnauthorized: false, headers: { 'user-agent': 'Mozilla/5.0' } }, (r) => {
  let d = '';
  r.on('data', (c) => (d += c));
  r.on('end', () => {
    console.log('STATUS', r.statusCode, 'LEN', d.length);
    const text = d.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    console.log('TEXT:', text.slice(0, 1500));
    const urls = [...new Set(d.match(/https?:\/\/[a-zA-Z0-9._\-]+[^\s"'<>)]*/g) || [])];
    console.log('URLS:', urls.slice(0, 20).join('\n'));
  });
}).on('error', (e) => console.log('ERR', e.code));
