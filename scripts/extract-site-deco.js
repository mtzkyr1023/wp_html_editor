// 実際のサイトから「装飾」(VK Blocks など) の CSS だけを取り出して、index.html の
// <script type="text/css" id="siteDecoCss"> の中に入れる (ツールを1ファイルのまま使えるように)。
// プレビューをサイトと同じ見た目にするためのもの (WordPress に送る記事には含めない)。
//
// 使い方: node scripts/extract-site-deco.js [記事のURL]
//   例:   node scripts/extract-site-deco.js https://www.easyassets-eza.jp/tech_pg_040/
// サイトのデザイン (テーマ・プラグイン) を変えたときに実行し直す。
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const PAGE = process.argv[2] || 'https://www.easyassets-eza.jp/tech_pg_040/';
const INDEX = path.join(__dirname, '..', 'index.html');
const OPEN = '<script type="text/css" id="siteDecoCss">', CLOSE = '</script>';

// 装飾として使うクラス (index.html の SITE_DECO と合わせる)
const KEEP = [
  /\.alert(?![\w-])/, /\.alert-(info|success|warning|danger)\b/, /\.vk_alert/,
  /is-style-vk-group-/, /\.wp-block-group\b/,
  /vk_borderBox/,
  /is-style-vk-heading/,
  /\.wp-block-list\b/, /is-style-vk-[\w-]*-mark/,
  /\.vk_button\b/, /\.vk_button[-_]/, /\.btn(?![\w-])/, /\.btn-(primary|md|lg|sm)\b/,
  /vk_balloon/,
  /vk_faq/,
  /vk_flow/,
  /vk_highlighter|--vk-highlighter/,
  /is-style-vk-table/, /\.wp-block-table\b/,
];
const DROP = /scroll|cell-vertical|accordion|animation|editor-styles-wrapper|block-editor|\.components-|:hover|:focus|:active|\.is-selected/;

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'site-deco-extractor' } });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

// 最上位のルールと @media を順に読む (入れ子は @media / @supports の1段まで)
function* blocks(css) {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) return;
    const semi = css.indexOf(';', i);
    if (semi >= 0 && semi < open && css.slice(i, semi).trim().startsWith('@')) { i = semi + 1; continue; }
    let depth = 1, j = open + 1;
    while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
    yield { prelude: css.slice(i, open).trim(), body: css.slice(open + 1, j - 1) };
    i = j;
  }
}

function filter(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  for (const { prelude, body } of blocks(css)) {
    if (/^@(media|supports)\b/i.test(prelude)) {
      const inner = filter(body);
      // 1行にまとめる (後で同じ行を消すときに、} だけの行が消えて入れ子が壊れないように)
      if (inner.trim()) out += `${prelude}{${inner.replace(/\n/g, '')}}\n`;
    } else if (prelude.startsWith('@')) {
      continue; // @font-face / @keyframes などは使わない (アイコンは Font Awesome を別に読む)
    } else if (/^:root$/.test(prelude)) {
      // 色・余白などの変数 (VK・WordPress のもの)
      const vars = body.split(';').map(d => d.trim()).filter(d => /^--(vk|wp--preset--color|color-key)/.test(d));
      if (vars.length) out += `:root{${vars.join(';').replace(/\s*\n\s*/g, ' ')}}\n`;
    } else {
      const sels = prelude.split(/,(?![^(]*\))/).map(s => s.trim().replace(/\s*\n\s*/g, ' ')).filter(s => KEEP.some(re => re.test(s)) && !DROP.test(s));
      if (sels.length) out += `${sels.join(',')}{${body.trim().replace(/\s*\n\s*/g, ' ')}}\n`; // 1ルール1行
    }
  }
  return out;
}

(async () => {
  const html = await get(PAGE);
  const head = html.slice(0, html.indexOf('</head>'));
  const links = [...head.matchAll(/<link[^>]+rel=['"]stylesheet['"][^>]*>/g)]
    .map(m => (m[0].match(/href=['"]([^'"]+)/) || [])[1]).filter(Boolean);
  const inline = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]);
  let all = '';
  for (const u of links) {
    try { all += (await get(new URL(u.replace(/&amp;/g, '&'), PAGE).href)) + '\n'; } catch (e) { console.warn('skip', u, e.message); }
  }
  all += inline.join('\n'); // テーマの色 (キーカラー) などはページ内の <style> にある (後に読むので優先される)
  // 同じ CSS が「まとめたファイル」と個別のファイルの両方に入っているので、同じルールは最後の1つだけ残す
  const lines = filter(all).split('\n').filter(Boolean);
  const seen = new Set(), kept = [];
  for (let k = lines.length - 1; k >= 0; k--) if (!seen.has(lines[k])) { seen.add(lines[k]); kept.unshift(lines[k]); }
  const out = `/* ${PAGE} から取り出したサイトの装飾 CSS (${new Date().toISOString().slice(0, 10)}) - scripts/extract-site-deco.js で作成 */\n` + kept.join('\n') + '\n';
  if (/<\/script/i.test(out)) throw new Error('CSS の中に </script が含まれているため入れられません');
  let index = fs.readFileSync(INDEX, 'utf8');
  const s = index.indexOf(OPEN);
  if (s >= 0) {
    const e = index.indexOf(CLOSE, s);
    index = index.slice(0, s) + OPEN + '\n' + out + CLOSE + index.slice(e + CLOSE.length);
  } else {
    // 初回: ツール本体の <script> の前に置く (本体より先に読まれるように)
    const main = index.indexOf('<script>\n(() => {');
    if (main < 0) throw new Error('index.html の本体の <script> が見つかりません');
    index = index.slice(0, main) + OPEN + '\n' + out + CLOSE + '\n' + index.slice(main);
  }
  fs.writeFileSync(INDEX, index);
  console.log(`index.html に入れました: ${out.length} bytes (${links.length} stylesheets, ${inline.length} inline)`);
})().catch(e => { console.error(e); process.exit(1); });
