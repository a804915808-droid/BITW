const fs = require('fs');
const http = require('http');
const net = require('net');
const tls = require('tls');

const src = 'C:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\RqglcTl4A9Xx.backup.yaml';
let y = fs.readFileSync(src, 'utf8');
y = y.replace(/^mixed-port: \d+/m, 'mixed-port: 7900');
y = y.replace(/external-controller: '[^']*'/m, "external-controller: '127.0.0.1:9100'");
y = y.replace(/^log-level: .*/m, 'log-level: warning');
fs.writeFileSync('C:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\old_core.yaml', y, 'utf8');
console.log('old_core.yaml written', y.length);

const groups = [...y.matchAll(/^\s+- name: (.+)$/gm)].map((m) => m[1].trim());
console.log('groups/names sample:', groups.slice(0, 6).join(' | '));
