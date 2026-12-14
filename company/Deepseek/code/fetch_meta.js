const https = require('https');
https.get('https://meta.sdkdns.com/', { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: 15000, rejectUnauthorized: false }, (res) => {
  let d = '';
  res.on('data', (c) => (d += c));
  res.on('end', () => {
    const text = d.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    console.log('STATUS', res.statusCode, 'LEN', d.length);
    console.log('TEXT:', text.slice(0, 3000));
  });
}).on('error', (e) => console.log('ERR', e.code));
