const fs = require('fs');
const path = require('path');
const p = path.join(process.env.APPDATA, 'io.github.clash-verge-rev.clash-verge-rev', 'profiles.yaml');
let s = fs.readFileSync(p, 'utf8');
const i = s.indexOf('- uid: SdkNewLocal');
if (i < 0) { console.log('profile block not found'); process.exit(0); }
const before = s.slice(0, i);
const block = s.slice(i);
const replaced = block.replace(/now: .*香港-01.*/u, 'now: 🇹🇼台湾-01 T 1.0x');
if (replaced === block) { console.log('no HK selection inside block (already changed?)'); }
s = before + replaced;
fs.writeFileSync(p, s, 'utf8');
const tail = s.slice(s.indexOf('- uid: SdkNewLocal'));
console.log(tail.split('\n').slice(0, 10).join('\n'));
