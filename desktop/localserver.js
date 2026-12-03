// 「このPCに保存」用の記事API。Docker 版と同じ api/server.js をアプリの中で動かす。
// 127.0.0.1 だけで待ち受け、アプリ本体からの合言葉 (token) がない要求は断る。
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

async function startLocalApi(api) {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    if (req.headers['x-app-token'] !== token) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    api.requestHandler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, token, server };
}

module.exports = { startLocalApi };
