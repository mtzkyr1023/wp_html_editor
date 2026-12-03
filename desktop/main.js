// WP記事エディター (デスクトップ版) の本体
//
// しくみ:
//   - 画面は Web 版と同じ index.html を、app://editor/ という専用アドレスで表示する
//     (アドレスが毎回同じなので、書きかけの自動保存が起動をまたいで残る)
//   - CodeMirror などの部品はアプリに同梱し、インターネットがなくても動く
//   - 記事の保存先 (/api/...) は設定で切り替える
//       このPC   … アプリ内で api/server.js を動かし、ドキュメントフォルダに保存
//       社内サーバー … 社内サーバーの /api/ にそのまま中継
//   - WordPress との通信は、ブラウザの接続制限 (CORS) を受けないようにしている
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');
const { startLocalApi } = require('./localserver');

const APP_ORIGIN = 'app://editor';
const RES_DIR = app.isPackaged ? path.join(process.resourcesPath, 'app') : path.join(__dirname, '..');
const INDEX_PATH = path.join(RES_DIR, 'index.html');
const CM_DIR = path.dirname(require.resolve('codemirror/package.json'));
const CM_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/';
const api = require(path.join(RES_DIR, 'api', 'server.js'));

app.setAppUserModelId('local.internal.wp-html-editor');
// 設定の置き場所を変えたいとき (動作確認用・USBメモリで持ち歩く場合など)
if (process.env.WPE_PROFILE_DIR) app.setPath('userData', process.env.WPE_PROFILE_DIR);
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

let win = null;
let cfg = null;
let localApi = null;
let dirty = false;      // 画面側に未保存の変更があるか
let quitting = false;   // 更新のための終了など、確認なしで閉じるとき
let pendingFile = findHtmlArg(process.argv);

// ---------- 1つだけ起動する (2つ目は前のウィンドウに渡す) ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const f = findHtmlArg(argv);
    if (f) openFileInWindow(f);
  });
}

function findHtmlArg(argv) {
  return argv.slice(1).find((a) => /\.html?$/i.test(a) && fs.existsSync(a)) || null;
}

// ---------- app:// で画面・部品・API を返す ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

async function handleApp(request) {
  const url = new URL(request.url);
  const p = decodeURIComponent(url.pathname);

  if (p === '/' || p === '/index.html') {
    // CDN の CodeMirror を、同梱したものに差し替えて返す
    const html = (await fs.promises.readFile(INDEX_PATH, 'utf8')).split(CM_CDN).join('/vendor/codemirror/');
    return new Response(html, { headers: { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' } });
  }

  if (p.startsWith('/vendor/codemirror/')) {
    // codemirror.min.js → lib/codemirror.js, mode/xml/xml.min.js → mode/xml/xml.js
    let rel = p.slice('/vendor/codemirror/'.length).replace(/\.min\.(js|css)$/, '.$1');
    if (/^codemirror\.(js|css)$/.test(rel)) rel = 'lib/' + rel;
    const file = path.resolve(CM_DIR, rel);
    if (!file.startsWith(CM_DIR + path.sep)) return new Response('forbidden', { status: 403 });
    try {
      return new Response(await fs.promises.readFile(file), { headers: { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' } });
    } catch (e) { return new Response('not found', { status: 404 }); }
  }

  if (p.startsWith('/api/')) return handleApi(request, url);
  return new Response('not found', { status: 404 });
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

async function handleApi(request, url) {
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : Buffer.from(await request.arrayBuffer());
  const headers = { 'Content-Type': request.headers.get('content-type') || 'application/json' };
  const remote = cfg.mode === 'server';
  const base = remote ? cfg.serverUrl.replace(/\/+$/, '') : localApi.url;
  if (!remote) headers['x-app-token'] = localApi.token;
  try {
    const res = await fetch(base + url.pathname + url.search, {
      method: request.method, headers, body, signal: AbortSignal.timeout(remote ? 15000 : 60000),
    });
    return new Response(await res.arrayBuffer(), {
      status: res.status,
      headers: { 'Content-Type': res.headers.get('content-type') || 'application/json; charset=utf-8' },
    });
  } catch (e) {
    return jsonResponse(502, {
      error: remote
        ? `社内サーバー (${cfg.serverUrl}) に接続できません。\nネットワークを確認するか、保存先を「このPC」に切り替えてください。`
        : `保存処理でエラーが発生しました: ${e.message}`,
    });
  }
}

// ---------- WordPress との通信をブラウザの接続制限 (CORS) から外す ----------
// 画面から WordPress へのデータ通信 (fetch/XHR) だけを対象に、許可の返事を付け足す。
function setupWebRequest(ses) {
  const isExternalXhr = (d) => d.resourceType === 'xhr' && /^https?:/.test(d.url);
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    if (!isExternalXhr(d)) return cb({});
    const h = { ...d.requestHeaders };
    delete h.Origin; delete h.origin; // サーバー側の拒否設定に引っかからないよう、アプリからの通信として送る
    cb({ requestHeaders: h });
  });
  ses.webRequest.onHeadersReceived((d, cb) => {
    if (!isExternalXhr(d)) return cb({});
    const h = {};
    for (const [k, v] of Object.entries(d.responseHeaders || {})) if (!/^access-control-/i.test(k)) h[k] = v;
    h['Access-Control-Allow-Origin'] = [APP_ORIGIN];
    h['Access-Control-Allow-Headers'] = ['Authorization, Content-Type, Content-Disposition'];
    h['Access-Control-Allow-Methods'] = ['GET, POST, PUT, DELETE, OPTIONS'];
    h['Access-Control-Expose-Headers'] = ['Link, X-WP-Total, X-WP-TotalPages'];
    const r = { responseHeaders: h };
    if (d.method === 'OPTIONS') r.statusLine = 'HTTP/1.1 204 No Content';
    cb(r);
  });
}

// ---------- ウィンドウ ----------
function createWindow() {
  const st = cfg.window || {};
  win = new BrowserWindow({
    width: st.width || 1400, height: st.height || 900, x: st.x, y: st.y,
    minWidth: 900, minHeight: 600,
    title: 'WP記事エディター',
    icon: path.join(__dirname, 'build', 'icon.png'),
    show: false,
    backgroundColor: '#f3f4f6',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  if (st.maximized) win.maximize();
  win.loadURL(APP_ORIGIN + '/');
  win.once('ready-to-show', () => win.show());

  // リンクは既定のブラウザで開く。アプリの画面は別のページに移動させない
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(APP_ORIGIN)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  win.webContents.on('did-finish-load', () => {
    if (pendingFile) { openFileInWindow(pendingFile); pendingFile = null; }
  });

  // 確認の画面はアプリを止めない形 (非同期) で出す。いったん閉じるのを止め、「閉じる」なら閉じ直す
  let asking = false;
  let closeOk = false;
  win.on('close', (e) => {
    saveWindowState();
    if (quitting || closeOk || !dirty) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    dialog.showMessageBox(win, {
      type: 'warning', buttons: ['閉じる', 'キャンセル'], defaultId: 1, cancelId: 1,
      title: 'WP記事エディター', message: '保存していない変更があります。閉じますか？',
      detail: '書きかけの内容はこのPCに自動で残るので、次に起動したときに続きから書けます。',
    }).then(({ response }) => {
      asking = false;
      if (response === 0) { closeOk = true; win.close(); }
    });
  });
  win.on('closed', () => { win = null; });
  // 位置・大きさは動かしたときにも覚える (閉じ方によっては close が来ないため)
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(saveWindowState, 800); };
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => win.on(ev, later));
}

function saveWindowState() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const b = win.getNormalBounds();
  cfg.window = { ...b, maximized: win.isMaximized() };
  config.save(cfg);
}

// ---------- PC の HTML ファイル ----------
function addRecent(p) {
  cfg.recent = [p, ...cfg.recent.filter((r) => r !== p)].slice(0, 10);
  cfg.lastDir = path.dirname(p);
  config.save(cfg);
  app.addRecentDocument(p);
  buildMenu();
}

async function readHtmlFile(p) {
  const text = await fs.promises.readFile(p, 'utf8');
  addRecent(p);
  return { name: path.basename(p), path: p, text };
}

async function openFileInWindow(p) {
  try {
    win.webContents.send('file:opened', await readHtmlFile(p));
  } catch (e) {
    dialog.showErrorBox('ファイルを開けません', `${p}\n\n${e.message}`);
    cfg.recent = cfg.recent.filter((r) => r !== p);
    config.save(cfg);
    buildMenu();
  }
}

// ---------- 画面とのやりとり ----------
function publicConfig() {
  return { mode: cfg.mode, serverUrl: cfg.serverUrl, dataDir: cfg.dataDir, version: app.getVersion(), packaged: app.isPackaged };
}

function setupIpc() {
  ipcMain.on('cfg:get', (e) => { e.returnValue = publicConfig(); });
  ipcMain.handle('cfg:set', async (_e, c) => {
    if (c.mode === 'local' || c.mode === 'server') cfg.mode = c.mode;
    if (typeof c.serverUrl === 'string' && /^https?:\/\/[^\s]+$/.test(c.serverUrl.trim())) cfg.serverUrl = c.serverUrl.trim().replace(/\/+$/, '');
    config.save(cfg);
    return publicConfig();
  });
  ipcMain.handle('cfg:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '記事を保存するフォルダを選ぶ', defaultPath: cfg.dataDir, properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return publicConfig();
    cfg.dataDir = r.filePaths[0];
    await api.init(cfg.dataDir);
    config.save(cfg);
    return publicConfig();
  });
  ipcMain.handle('cfg:openFolder', async () => { await fs.promises.mkdir(cfg.dataDir, { recursive: true }); return shell.openPath(cfg.dataDir); });
  ipcMain.handle('cfg:testServer', async (_e, url) => {
    try {
      const res = await fetch(String(url).replace(/\/+$/, '') + '/api/health', { signal: AbortSignal.timeout(5000) });
      const d = await res.json();
      return { ok: !!d.ok };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.on('secret:get', (e, key) => { e.returnValue = config.getSecret(String(key)); });
  ipcMain.on('secret:set', (e, key, value) => {
    try { config.setSecret(String(key), value); e.returnValue = true; }
    catch (err) { e.returnValue = false; }
  });

  ipcMain.handle('file:open', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'HTMLファイルを開く', defaultPath: cfg.lastDir,
      filters: [{ name: 'HTMLファイル', extensions: ['html', 'htm'] }, { name: 'すべてのファイル', extensions: ['*'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return readHtmlFile(r.filePaths[0]);
  });
  ipcMain.handle('file:save', async (_e, html, name) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'HTMLファイルに保存', defaultPath: path.join(cfg.lastDir, String(name || 'article.html')),
      filters: [{ name: 'HTMLファイル', extensions: ['html'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, String(html), 'utf8');
    addRecent(r.filePath);
    return { name: path.basename(r.filePath), path: r.filePath };
  });

  ipcMain.on('dirty', (_e, d) => { dirty = !!d; });
  ipcMain.handle('update:check', () => checkForUpdates(true));
}

// ---------- メニュー ----------
function buildMenu() {
  const send = (cmd) => () => win && win.webContents.send('menu', cmd);
  const recent = cfg.recent.length
    ? cfg.recent.map((p) => ({ label: p, click: () => openFileInWindow(p) }))
      .concat([{ type: 'separator' }, { label: '一覧をクリア', click: () => { cfg.recent = []; config.save(cfg); app.clearRecentDocuments(); buildMenu(); } }])
    : [{ label: '(なし)', enabled: false }];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'ファイル(&F)',
      submenu: [
        { label: '新しい記事', click: send('new') },
        { label: 'HTMLファイルを開く…', accelerator: 'CmdOrCtrl+O', registerAccelerator: false, click: send('open') },
        { label: '最近使ったファイル', submenu: recent },
        { label: 'HTMLファイルに保存…', click: send('saveFile') },
        { type: 'separator' },
        { label: '保存先の設定…', click: send('storage') },
        { label: '保存先のフォルダを開く', click: () => shell.openPath(cfg.dataDir) },
        { type: 'separator' },
        { label: '終了', role: 'quit' },
      ],
    },
    {
      label: '編集(&E)',
      submenu: [
        { label: '元に戻す', role: 'undo' }, { label: 'やり直し', role: 'redo' }, { type: 'separator' },
        { label: '切り取り', role: 'cut' }, { label: 'コピー', role: 'copy' }, { label: '貼り付け', role: 'paste' },
        { label: 'すべて選択', role: 'selectAll' },
      ],
    },
    {
      label: '表示(&V)',
      submenu: [
        { label: '拡大', role: 'zoomIn' }, { label: '縮小', role: 'zoomOut' }, { label: '標準の大きさ', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全画面表示', role: 'togglefullscreen' },
        { label: '再読み込み', role: 'reload' },
        { label: '開発者ツール', role: 'toggleDevTools' },
      ],
    },
    {
      label: 'ヘルプ(&H)',
      submenu: [
        { label: '更新を確認', click: () => checkForUpdates(true) },
        {
          label: 'バージョン情報',
          click: () => dialog.showMessageBox(win, {
            title: 'バージョン情報', message: `WP記事エディター ${app.getVersion()}`,
            detail: `保存先: ${cfg.mode === 'server' ? `社内サーバー (${cfg.serverUrl})` : `このPC (${cfg.dataDir})`}`,
          }),
        },
      ],
    },
  ]));
}

// ---------- 自動更新 (社内サーバーの /desktop/ から) ----------
let updater = null;
function setupUpdater() {
  if (!app.isPackaged) return; // 開発中は確認しない
  const { autoUpdater } = require('electron-updater');
  updater = autoUpdater;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', async (info) => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['今すぐ再起動して更新', 'あとで'], defaultId: 0, cancelId: 1,
      title: '更新があります', message: `新しいバージョン ${info.version} の準備ができました。`,
      detail: '「あとで」を選んだ場合は、次にアプリを終了したときに更新されます。\n書きかけの内容は自動保存されています。',
    });
    if (response === 0) { quitting = true; updater.quitAndInstall(); }
  });
  checkForUpdates(false);
}

async function checkForUpdates(manual) {
  if (!updater) {
    if (manual) dialog.showMessageBox(win, { message: '開発中の版では更新を確認できません。' });
    return;
  }
  updater.setFeedURL({ provider: 'generic', url: cfg.serverUrl.replace(/\/+$/, '') + '/desktop/' });
  try {
    const r = await updater.checkForUpdates();
    const newer = r && r.updateInfo && r.updateInfo.version !== app.getVersion();
    if (manual) {
      dialog.showMessageBox(win, {
        message: newer ? `新しいバージョン ${r.updateInfo.version} をダウンロードしています。準備ができたらお知らせします。` : `最新のバージョン (${app.getVersion()}) です。`,
      });
    }
  } catch (e) {
    // オフラインのときは何もしない (手動のときだけ知らせる)
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: '更新を確認できませんでした。', detail: `社内サーバー (${cfg.serverUrl}) に接続できるか確認してください。` });
  }
}

// ---------- 起動 ----------
app.whenReady().then(async () => {
  cfg = config.load();
  await config.loadSecrets();
  await api.init(cfg.dataDir);
  localApi = await startLocalApi(api);
  protocol.handle('app', handleApp);
  setupWebRequest(session.defaultSession);
  setupIpc();
  buildMenu();
  createWindow();
  setupUpdater();
});

// 終了前に、裏で書き込み中のパスワードの保存を待つ
let flushed = false;
app.on('before-quit', (e) => {
  saveWindowState();
  if (flushed || quitting) return; // 更新のための終了は止めない
  e.preventDefault();
  flushed = true;
  config.flushSecrets().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
