// 画面 (index.html) から使える、デスクトップ版だけの機能 (window.desktop)
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  // 保存先などの設定
  getConfig: () => ipcRenderer.sendSync('cfg:get'),
  setConfig: (c) => ipcRenderer.invoke('cfg:set', c),
  chooseFolder: () => ipcRenderer.invoke('cfg:chooseFolder'),
  openFolder: () => ipcRenderer.invoke('cfg:openFolder'),
  testServer: (url) => ipcRenderer.invoke('cfg:testServer', url),
  // パスワードなど (Windows の暗号化機能で保存)
  secretGet: (key) => ipcRenderer.sendSync('secret:get', key),
  secretSet: (key, value) => ipcRenderer.sendSync('secret:set', key, value),
  // PC の HTML ファイル
  openHtml: () => ipcRenderer.invoke('file:open'),
  saveHtml: (html, name) => ipcRenderer.invoke('file:save', html, name),
  onOpenFile: (cb) => ipcRenderer.on('file:opened', (_e, f) => cb(f)),
  // 未保存の変更があるか (閉じるときの確認用)
  setDirty: (dirty) => ipcRenderer.send('dirty', !!dirty),
  // メニューからの操作
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
});
