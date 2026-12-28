// Usage: node tools/encrypt-data.js <outDirForSecrets>
// Encrypts data/*.js into data.enc and writes the Firebase import file OUTSIDE the repo.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const out = path.resolve(process.argv[2] || '');
if (!process.argv[2] || out.startsWith(process.cwd())) throw new Error('give an output folder outside the repo');
const files = ['voters-east', 'voters-west', ...Array.from({ length: 14 }, (_, i) => `photos-w${i + 1}`)];
const src = files.map(f => fs.readFileSync(`data/${f}.js`, 'utf8')).join('\n');
const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
const c = crypto.createCipheriv('aes-256-gcm', key, iv);
const body = Buffer.concat([c.update(zlib.gzipSync(src, { level: 9 })), c.final(), c.getAuthTag()]);
fs.writeFileSync('data.enc', Buffer.concat([iv, body]));
fs.writeFileSync(`${out}/import-secrets.json`, JSON.stringify({ dataKey: key.toString('base64') }));
console.log('data.enc bytes', iv.length + body.length);
