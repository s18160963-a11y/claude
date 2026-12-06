// The Mac app wrapper: its own window and Dock icon around the local app.
const { app, BrowserWindow, shell, dialog } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
const PORT = 47615;

async function start() {
  const { createApp } = await import(path.join(__dirname, '..', 'server', 'app.js'));
  const { defaultSecrets } = await import(path.join(__dirname, '..', 'lib', 'secrets.js'));
  const social = process.env.APLYXA_SOCIAL || path.join(os.homedir(), 'Claude', 'aplyxa-social');
  const dataDir = path.join(social, 'posting-center', 'data');
  const server = createApp({
    dataDir,
    secrets: defaultSecrets(),
    port: PORT,
    watchDirs: [path.join(social, '2 Videos to post'), path.join(social, 'higgsfield')].filter((d) => fs.existsSync(d)),
    // Sign-in pages open in your normal browser (Chrome), where you are signed in to TikTok.
    openExternal: (url) => shell.openExternal(url),
  });
  try { await server.listen(); }
  catch (e) {
    dialog.showErrorBox('Aplyxa Posting Center', e.code === 'EADDRINUSE' ? `Another program on this Mac is using port ${PORT}, so the Posting Center cannot start. If the Posting Center is already open, use that window. Otherwise send Claude a screenshot of this message.` : `Could not start.\n\n${e.message}`);
    app.quit(); return;
  }

  win = new BrowserWindow({
    width: 1440, height: 960, minWidth: 980, minHeight: 700,
    title: 'Aplyxa Posting Center', backgroundColor: '#070708', titleBarStyle: 'hiddenInset',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Links to Instagram, TikTok and the docs open in the browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  win.loadURL(`http://127.0.0.1:${PORT}/#k=${server.key}`);
  win.webContents.executeJavaScript('window.pcOpenExternal = true').catch(() => {});
  app.on('before-quit', () => server.close());
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(start);
