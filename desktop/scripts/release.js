// ビルドしたインストーラーを、社内サーバーで配る場所 (../releases/desktop/) にコピーする。
//   - WP-Editor-Setup-<版>.exe と latest.yml … 自動更新用
//   - WP-Editor-Setup.exe                    … ダウンロード用 (いつも最新版を指す)
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const { version } = require('../package.json');
const dist = path.join(__dirname, '..', 'dist');
const out = path.join(__dirname, '..', '..', 'releases', 'desktop');
const exe = `WP-Editor-Setup-${version}.exe`;

fs.mkdirSync(out, { recursive: true });
for (const f of [exe, `${exe}.blockmap`, 'latest.yml']) {
  fs.copyFileSync(path.join(dist, f), path.join(out, f));
  console.log('copied', f);
}
fs.copyFileSync(path.join(dist, exe), path.join(out, 'WP-Editor-Setup.exe'));
console.log('copied WP-Editor-Setup.exe');

// 古い版は2つだけ残す
const old = fs.readdirSync(out)
  .filter((f) => /^WP-Editor-Setup-[\d.]+\.exe$/.test(f) && f !== exe)
  .sort((a, b) => fs.statSync(path.join(out, b)).mtimeMs - fs.statSync(path.join(out, a)).mtimeMs)
  .slice(2);
for (const f of old) {
  for (const x of [f, `${f}.blockmap`]) fs.rmSync(path.join(out, x), { force: true });
  console.log('removed old', f);
}
console.log(`\n配布先: ${out}`);
