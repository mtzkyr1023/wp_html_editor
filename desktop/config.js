// デスクトップ版の設定と、パスワードなどの秘密情報の保存
//   設定:     %APPDATA%\WP記事エディター\config.json
//   秘密情報: %APPDATA%\WP記事エディター\secrets.json (Windows の DPAPI で暗号化。ほかのユーザーやPCでは読めない)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const DEFAULT_SERVER = 'http://192.168.11.27:8080';

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const secFile = () => path.join(app.getPath('userData'), 'secrets.json');

function defaults() {
  return {
    mode: 'local',                 // local: このPCに保存 / server: 社内サーバーに保存
    serverUrl: DEFAULT_SERVER,
    dataDir: process.env.WPE_PROFILE_DIR
      ? path.join(process.env.WPE_PROFILE_DIR, 'data')
      : path.join(app.getPath('documents'), 'WP記事エディター'),
    recent: [],                    // 最近使ったHTMLファイル
    lastDir: app.getPath('documents'),
    window: null,                  // 前回のウィンドウ位置・大きさ
  };
}

function load() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; }
  catch (e) { return defaults(); }
}

function save(cfg) {
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  const tmp = cfgFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, cfgFile());
}

// ---------- 秘密情報 ----------
// 起動時に復号してメモリに持ち、画面からはすぐに読めるようにする。書き込みは裏で暗号化して保存する。
let secrets = {};
let cryptoOk = false;
let writing = Promise.resolve();

async function loadSecrets() {
  cryptoOk = await safeStorage.isAsyncEncryptionAvailable();
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(secFile(), 'utf8')); } catch (e) {}
  for (const [k, v] of Object.entries(raw)) {
    try { secrets[k] = (await safeStorage.decryptStringAsync(Buffer.from(v, 'base64'))).result; }
    catch (e) { /* 別のユーザー・PCで作られたものは読めない */ }
  }
}

function getSecret(key) { return secrets[key] ?? null; }

function setSecret(key, value) {
  if (value != null && !cryptoOk) throw new Error('このPCでは暗号化が使えないため、パスワードを保存できません');
  if (value == null) delete secrets[key]; else secrets[key] = String(value);
  const snapshot = { ...secrets };
  writing = writing.then(async () => {
    const out = {};
    for (const [k, v] of Object.entries(snapshot)) out[k] = (await safeStorage.encryptStringAsync(v)).toString('base64');
    fs.mkdirSync(path.dirname(secFile()), { recursive: true });
    fs.writeFileSync(secFile(), JSON.stringify(out), 'utf8');
  }).catch((e) => console.error('secrets write failed', e));
}

const flushSecrets = () => writing;

module.exports = { load, save, loadSecrets, getSecret, setSecret, flushSecrets, DEFAULT_SERVER };
