// Morango for Mac: the live site in its own window, with direct receipt printing through CUPS (raw ESC/POS)
const { app, BrowserWindow, ipcMain, shell, session, Menu } = require('electron');
const { execFileSync, execFile, spawn } = require('child_process');
const WIN = process.platform === 'win32';
const fs = require('fs'), path = require('path'), os = require('os');
const HOME = 'https://morango-ma.github.io/';
let win = null, printer = null;
const CFG = () => path.join(app.getPath('userData'), 'settings.json');
const cfgGet = () => { try { return JSON.parse(fs.readFileSync(CFG(), 'utf8')); } catch (_) { return {}; } };
const cfgSet = (k, v) => { const c = cfgGet(); c[k] = v; try { fs.writeFileSync(CFG(), JSON.stringify(c)); } catch (_) {} };

function create() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 820, minHeight: 600, title: 'Morango', backgroundColor: '#ffffff', autoHideMenuBar: WIN,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  if (cfgGet().fullscreen) win.setFullScreen(true);
  win.webContents.on('before-input-event', (ev, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { ev.preventDefault(); const on = !win.isFullScreen(); win.setFullScreen(on); cfgSet('fullscreen', on); }
  });
  win.on('close', () => { try { session.defaultSession.flushStorageData(); } catch (_) {} });
  win.loadURL(HOME);
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith(HOME)) return { action: 'allow' }; shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(HOME)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('did-fail-load', () => setTimeout(() => { try { win.loadURL(HOME); } catch (_) {} }, 5000));
}

// only one Morango at a time: a second copy would find the saved data locked and start empty (asking for the device code again)
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
// write the saved data (sign-in) to disk before closing
app.on('before-quit', () => { try { session.defaultSession.flushStorageData(); } catch (_) {} });

app.whenReady().then(async () => {
  try { await session.defaultSession.clearCache(); } catch (_) {} // always start on the latest version of the site
  try { await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }); } catch (_) {} // old offline copies never block an update (login is kept)
  const ok = ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'wakeLock'];
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(ok.includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ok.includes(perm));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'Affichage', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' }
  ]));
  create();
  if (WIN) setTimeout(wStart, 3000); // warm up the printer helper before the first sale
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) create(); });
});
app.on('will-quit', () => { try { W.p && W.p.kill(); } catch (_) {} });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

/* Windows: one PowerShell kept open for all receipts (the print helper is compiled once, not at every receipt) */
const W = { p: null, ready: false, buf: '', q: [], dead: 0 };
function psPath(name) { const r = path.join(process.resourcesPath || __dirname, name); return fs.existsSync(r) ? r : path.join(__dirname, name); }
function wStart() {
  if (W.p || W.dead > 3) return;
  try {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath('rawserver.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    W.p = p; W.ready = false; W.buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      W.buf += d; let i;
      while ((i = W.buf.indexOf('\n')) >= 0) {
        const line = W.buf.slice(0, i).trim(); W.buf = W.buf.slice(i + 1);
        if (!line.startsWith('@@')) continue;
        const r = line.slice(2);
        if (r === 'ready') { W.ready = true; wPump(); continue; }
        const job = W.q.shift(); if (job) { clearTimeout(job.t); job.done(r); }
        wPump();
      }
    });
    const gone = () => { W.p = null; W.ready = false; W.dead++; const L = W.q.splice(0); L.forEach(j => { clearTimeout(j.t); j.fallback(); }); };
    p.on('exit', gone); p.on('error', gone);
  } catch (_) { W.p = null; W.dead++; }
}
function wPump() { const j = W.q.find(x => !x.sent); if (!j || !W.ready || !W.p) return; j.sent = true; try { W.p.stdin.write(j.printer + '\t' + j.file + '\n'); } catch (_) { j.fallback(); } }
/* old way, one PowerShell per receipt: used only if the kept-open one is not working */
function rawOnce(printer, f, cb) {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath('rawprint.ps1'), printer, f], { windowsHide: true, timeout: 30000 }, (err, out, errOut) => {
    try { fs.unlinkSync(f); } catch (_) {}
    const r = String(out || '').trim();
    cb(r === 'ok' ? 'ok' : 'الطبع ما مشاش: ' + (r || String(errOut || (err && err.message) || '')).slice(0, 200));
  });
}
function rawWrite(b64) {
  return new Promise(res => {
    if (!printer) return res('الطابعة ما مربوطاش');
    const f = path.join(os.tmpdir(), 'morango-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.bin');
    try { fs.writeFileSync(f, Buffer.from(String(b64 || ''), 'base64')); } catch (x) { return res('error: ' + x.message); }
    if (!WIN) {
      execFile('/usr/bin/lp', ['-d', printer, '-o', 'raw', f], (err, out, errOut) => { try { fs.unlinkSync(f); } catch (_) {} res(err ? 'الطبع ما مشاش: ' + String(errOut || err.message).slice(0, 200) : 'ok'); });
      return;
    }
    wStart();
    if (!W.p) return rawOnce(printer, f, res);
    let finished = false; const done = r => { if (finished) return; finished = true; res(r === 'ok' ? 'ok' : 'الطبع ما مشاش: ' + r); };
    const job = { printer, file: f, sent: false, done, fallback: () => { if (finished) return; finished = true; rawOnce(printer, f, res); } };
    job.t = setTimeout(() => { const k = W.q.indexOf(job); if (k >= 0) W.q.splice(k, 1); try { W.p && W.p.kill(); } catch (_) {} job.fallback(); }, 20000);
    W.q.push(job); wPump();
  });
}
/* the page prints without waiting: the screen keeps working while the receipt goes out */
ipcMain.handle('mnA', async (e, cmd, a) => { try { if (cmd === 'write') return await rawWrite(a[0]); return 'unknown'; } catch (x) { return 'error: ' + x.message; } });

function printers() {
  try {
    return execFileSync('/usr/bin/lpstat', ['-p'], { encoding: 'utf8' }).split('\n')
      .map(l => { const m = l.match(/^printer\s+(\S+)/); return m && m[1]; }).filter(Boolean);
  } catch (e) { return []; }
}

ipcMain.on('mn', (e, cmd, a) => {
  try {
    if (cmd === 'version') { e.returnValue = 'desktop-3'; return; }
    if (cmd === 'fs') { const on = String(a[0]) === '1'; win.setFullScreen(on); cfgSet('fullscreen', on); e.returnValue = 'ok'; return; }
    if (cmd === 'isfs') { e.returnValue = win && win.isFullScreen() ? '1' : '0'; return; }
    if (cmd === 'list') {
      if (!WIN) { e.returnValue = JSON.stringify(printers().map(n => ({ id: 'cups:' + n, name: n.replace(/_/g, ' ') + ' (Mac)' }))); return; }
      win.webContents.getPrintersAsync().then(L => { e.returnValue = JSON.stringify(L.map(p => ({ id: 'win:' + p.name, name: (p.displayName || p.name) + ' (Windows)' }))); }).catch(() => { e.returnValue = '[]'; });
      return;
    }
    if (cmd === 'connect') {
      const n = String(a[0] || '').replace(/^(cups|win):/, '');
      if (WIN) { win.webContents.getPrintersAsync().then(L => { if (L.some(p => p.name === n)) { printer = n; e.returnValue = 'ok'; } else e.returnValue = 'الطابعة ما كايناش فويندوز. زيدها من Paramètres → Imprimantes'; }).catch(x => { e.returnValue = 'error: ' + x.message; }); return; }
      if (!printers().includes(n)) { e.returnValue = 'الطابعة ما كايناش فالماك. زيدها من Réglages Système → Imprimantes'; return; }
      printer = n; e.returnValue = 'ok'; return;
    }
    if (cmd === 'write') { rawWrite(a[0]).then(r => { e.returnValue = r; }); return; }
    if (cmd === 'printimg') {
      if (!printer) { e.returnValue = 'الطابعة ما مربوطاش'; return; }
      const [du, wmm, hmm] = a; const W = Math.max(40, +wmm || 72), H = Math.max(30, +hmm || 200);
      const pw = new BrowserWindow({ show: false, width: 600, height: 800, webPreferences: { offscreen: false } });
      const html = '<html><head><style>@page{size:' + W + 'mm ' + H + 'mm;margin:0}html,body{margin:0;padding:0}img{width:' + W + 'mm;display:block}</style></head><body><img src="' + du + '"></body></html>';
      pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => {
        pw.webContents.print({ silent: true, deviceName: printer, printBackground: true, margins: { marginType: 'none' }, pageSize: { width: Math.round(W * 1000), height: Math.round(H * 1000) } }, (ok, why) => {
          e.returnValue = ok ? 'ok' : 'الطبع ما مشاش: ' + (why || ''); try { pw.destroy(); } catch (_) {}
        });
      }).catch(x => { e.returnValue = 'error: ' + x.message; try { pw.destroy(); } catch (_) {} });
      return;
    }
    if (cmd === 'save') {
      const [name, , b64] = a;
      const dir = path.join(app.getPath('downloads'), 'Morango');
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, String(name || 'file').replace(/[\/\\:]/g, '_'));
      fs.writeFileSync(f, Buffer.from(String(b64 || ''), 'base64'));
      shell.showItemInFolder(f);
      e.returnValue = 'ok:' + f; return;
    }
    e.returnValue = 'unknown';
  } catch (x) { e.returnValue = 'error: ' + x.message; }
});
