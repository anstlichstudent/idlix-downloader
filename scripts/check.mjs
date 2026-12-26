import { readFileSync as read } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const json = path => JSON.parse(read(path,'utf8'));
const manifest = json('manifest.json');
assert.equal(manifest.manifest_version,3);
assert.equal(json('package.json').version,manifest.version);
assert.equal(json('package-lock.json').version,manifest.version);
assert.deepEqual(manifest.permissions,['storage','downloads','offscreen']);
assert.deepEqual(manifest.host_permissions,['https://*.idlixku.com/*']);
assert.deepEqual(manifest.content_scripts[0].matches,manifest.host_permissions);
const id = createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex')
  .slice(0,32).replace(/./g, d => String.fromCharCode(97+parseInt(d,16)));
assert.equal(id,'chnnjbdkbddoeokpjamhpdanhlbajhmg');
assert.equal(createHash('sha256').update(read('src/lib/mux.min.js')).digest('hex'),
  '94cc4bb58e26b96e9160bd9fd7fe0eeae171f0ffb80086e570f8991e1f210ffa');
for (const [size,file] of Object.entries(manifest.icons)) {
  const png=read(file);
  assert.equal(png.readUInt32BE(16), Number(size));
  assert.equal(png.readUInt32BE(20), Number(size));
}
for (const file of json('scripts/files.json')) {
  assert.ok(read(file).length, file);
  if (file.endsWith('.js')) execFileSync(process.execPath,['--check',file]);
}
console.log(`Manifest ${manifest.version}, ID, ikon, mux.js dan sintaks valid.`);
