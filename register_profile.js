const fs = require('fs');
const path = require('path');
const appdata = process.env.APPDATA;
const dir = path.join(appdata, 'io.github.clash-verge-rev.clash-verge-rev');
const profilesYaml = path.join(dir, 'profiles.yaml');
const uid = 'SdkNewLocal';

// 1. copy subscription yaml into profiles dir
const yaml = fs.readFileSync('sdkdns_sub.yaml', 'utf8');
fs.writeFileSync(path.join(dir, 'profiles', uid + '.yaml'), yaml, 'utf8');
console.log('wrote profile file', uid + '.yaml', yaml.length);

// 2. append entry if absent
let p = fs.readFileSync(profilesYaml, 'utf8');
if (p.includes('uid: ' + uid)) {
  console.log('profile entry already present');
} else {
  if (!p.endsWith('\n')) p += '\n';
  p += `- uid: ${uid}\n  type: local\n  name: SDK DNS 新订阅\n  file: ${uid}.yaml\n  desc: ''\n  updated: ${Math.floor(Date.now() / 1000)}\n`;
  fs.writeFileSync(profilesYaml, p, 'utf8');
  console.log('appended profile entry');
}

// 3. desktop copy for manual import
const desk = path.join('C:\\Users\\Administrator\\Desktop', 'SDK DNS 新订阅.yaml');
try {
  fs.writeFileSync(desk, yaml, 'utf8');
  console.log('desktop copy:', desk);
} catch (e) {
  console.log('desktop copy failed:', e.message);
}
console.log('--- tail of profiles.yaml ---');
console.log(fs.readFileSync(profilesYaml, 'utf8').split('\n').slice(-8).join('\n'));
