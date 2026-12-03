// 記事アーカイブ用の小さなAPIサーバー (外部ライブラリなし)
// 記事は <DATA_DIR>/articles/<id>.json に1件1ファイルで保存する。
// 削除した記事は <DATA_DIR>/trash/ に移すだけなので、ファイルを戻せば復元できる。
//
// 使い方は2通り:
//   - 単体で起動 (Docker の api コンテナ): node server.js
//   - デスクトップ版から読み込み: const api = require('./server'); await api.init(dir); api.requestHandler(req, res)
'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

let DATA_DIR = process.env.DATA_DIR || '/data';
let ARTICLES = path.join(DATA_DIR, 'articles');
let TRASH = path.join(DATA_DIR, 'trash');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 30 * 1024 * 1024; // 仮置き画像入りの記事も保存できるよう大きめ
const STATUSES = ['draft', 'review', 'published'];

const ID_RE = /^[a-z0-9]{12}$/;
const newId = () => crypto.randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(12, '0').slice(0, 12);
const fileOf = (id) => path.join(ARTICLES, id + '.json');

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('記事が大きすぎます (30MBまで)'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(Object.assign(new Error('JSONの形式が正しくありません'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

async function readArticle(id) {
  try { return JSON.parse(await fs.readFile(fileOf(id), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// 書きかけのファイルが残らないよう、一時ファイルに書いてから置き換える
async function writeArticle(a) {
  const tmp = fileOf(a.id) + '.' + process.pid + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(a, null, 2), 'utf8');
  await fs.rename(tmp, fileOf(a.id));
}

const plainText = (html) => String(html || '')
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

// サムネイル (アイキャッチ画像)。url は本番用、small は一覧表示用の小さな画像
function cleanThumb(t) {
  if (!t || typeof t !== 'object' || typeof t.url !== 'string') return null;
  const url = t.url;
  if (!/^(https?:\/\/|data:image\/)/.test(url) || url.length > 5 * 1024 * 1024) return null;
  return {
    url,
    mediaId: Number.isInteger(t.mediaId) ? t.mediaId : null,
    small: typeof t.small === 'string' && /^data:image\//.test(t.small) && t.small.length < 200 * 1024 ? t.small : null,
  };
}

// WordPress に下書き送信した投稿 (同じ投稿を更新するために覚えておく)
function cleanWpPost(p) {
  if (!p || typeof p !== 'object' || !Number.isInteger(p.id)) return null;
  return { site: String(p.site || '').slice(0, 300), id: p.id, link: String(p.link || '').slice(0, 500) };
}

function cleanTags(t) {
  if (!Array.isArray(t)) return [];
  const out = [];
  for (const v of t) {
    const s = String(v == null ? '' : v).trim().slice(0, 100);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 50);
}

function cleanByline(b) {
  if (!b || typeof b !== 'object') return null;
  const name = String(b.name == null ? '' : b.name).trim().slice(0, 100);
  const job = String(b.job == null ? '' : b.job).trim().slice(0, 100);
  return name || job ? { name, job } : null;
}

function clean(input, prev) {
  const str = (v, max) => String(v == null ? '' : v).slice(0, max);
  const html = str(input.html, MAX_BODY);
  return {
    title: str(input.title, 300).trim() || '(無題)',
    slug: 'slug' in input ? str(input.slug, 200).trim() : (prev ? prev.slug || '' : ''), // パーマリンク
    tags: 'tags' in input ? cleanTags(input.tags) : (prev ? prev.tags || [] : []),     // タグ (名前)
    byline: 'byline' in input ? cleanByline(input.byline) : (prev ? prev.byline || null : null), // 作者と職業
    html,
    status: STATUSES.includes(input.status) ? input.status : (prev ? prev.status : 'draft'),
    author: prev ? prev.author : (str(input.author, 100).trim() || '名無し'),
    updatedBy: str(input.author, 100).trim() || (prev ? prev.updatedBy : '名無し'),
    chars: plainText(html).replace(/\s/g, '').length,
    thumbnail: 'thumbnail' in input ? cleanThumb(input.thumbnail) : (prev ? prev.thumbnail || null : null),
    wpPost: 'wpPost' in input ? cleanWpPost(input.wpPost) : (prev ? prev.wpPost || null : null),
  };
}

// 一覧に出す小さなサムネイル (仮置き画像の大きなデータは一覧に載せない)
function thumbOf(a) {
  const t = a.thumbnail;
  if (!t) return null;
  return t.small || (/^https?:\/\//.test(t.url) ? t.url : null);
}

const summary = (a) => ({
  id: a.id, title: a.title, status: a.status, author: a.author, updatedBy: a.updatedBy,
  createdAt: a.createdAt, updatedAt: a.updatedAt, chars: a.chars, thumb: thumbOf(a),
  wpPostId: a.wpPost ? a.wpPost.id : null,
});

async function listArticles(q, status) {
  const files = (await fs.readdir(ARTICLES)).filter((f) => f.endsWith('.json'));
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const f of files) {
    let a;
    try { a = JSON.parse(await fs.readFile(path.join(ARTICLES, f), 'utf8')); } catch (e) { continue; }
    if (status && a.status !== status) continue;
    if (words.length) {
      const hay = (a.title + ' ' + a.author + ' ' + a.updatedBy + ' ' + plainText(a.html)).toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    out.push(summary(a));
  }
  return out.sort((x, y) => (y.updatedAt > x.updatedAt ? 1 : -1));
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const m = url.pathname.match(/^\/api\/articles(?:\/([^/]+))?\/?$/);
  if (url.pathname === '/api/health') return send(res, 200, { ok: true });
  if (!m) return send(res, 404, { error: '見つかりません' });
  const id = m[1];
  if (id && !ID_RE.test(id)) return send(res, 404, { error: '記事が見つかりません' });

  if (!id && req.method === 'GET') {
    return send(res, 200, await listArticles(url.searchParams.get('q'), url.searchParams.get('status')));
  }
  if (!id && req.method === 'POST') {
    const body = await readBody(req);
    const now = new Date().toISOString();
    const a = { id: newId(), ...clean(body), createdAt: now, updatedAt: now };
    await writeArticle(a);
    return send(res, 201, a);
  }
  if (id && req.method === 'GET') {
    const a = await readArticle(id);
    return a ? send(res, 200, a) : send(res, 404, { error: '記事が見つかりません' });
  }
  if (id && req.method === 'PUT') {
    const body = await readBody(req);
    const prev = await readArticle(id);
    if (!prev) return send(res, 404, { error: 'この記事はサーバーから削除されています' });
    // 他の人が先に更新していたら上書きしない (force で上書き)
    if (!body.force && body.baseUpdatedAt && body.baseUpdatedAt !== prev.updatedAt) {
      return send(res, 409, { error: '他の人が先に更新しました', current: summary(prev) });
    }
    const a = { ...prev, ...clean(body, prev), id, updatedAt: new Date().toISOString() };
    await writeArticle(a);
    return send(res, 200, a);
  }
  if (id && req.method === 'DELETE') {
    try { await fs.rename(fileOf(id), path.join(TRASH, `${id}-${Date.now()}.json`)); }
    catch (e) { if (e.code === 'ENOENT') return send(res, 404, { error: '記事が見つかりません' }); throw e; }
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: 'この操作はできません' });
}

// 保存先フォルダを決めて、必要なフォルダを作る
async function init(dataDir) {
  DATA_DIR = dataDir || DATA_DIR;
  ARTICLES = path.join(DATA_DIR, 'articles');
  TRASH = path.join(DATA_DIR, 'trash');
  await fs.mkdir(ARTICLES, { recursive: true });
  await fs.mkdir(TRASH, { recursive: true });
}

function requestHandler(req, res) {
  handle(req, res).catch((e) => {
    console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'サーバーでエラーが発生しました' });
  });
}

module.exports = { init, requestHandler };

if (require.main === module) {
  (async () => {
    await init(DATA_DIR);
    http.createServer(requestHandler)
      .listen(PORT, () => console.log(`article api listening on ${PORT}, data: ${DATA_DIR}`));
  })();
}
