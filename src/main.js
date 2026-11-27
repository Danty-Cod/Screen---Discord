const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const net = require('net');
const { execFile } = require('child_process');
const path = require('path');
const { parseConf, registerWarp } = require('./wireguard');
const { Tunnel } = require('./tunnel');
const apps = require('./apps');

const binDir = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin');
const dataDir = path.join(app.getPath('userData'), 'data');
const profilesFile = path.join(dataDir, 'profiles.json');
const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.join(__dirname, '..');
const baseDir = fs.existsSync(path.join(exeDir, '..', 'package.json')) ? path.join(exeDir, '..') : exeDir;
const logDir = path.join(baseDir, 'logs');
const confDir = path.join(baseDir, 'configs');
const logFile = path.join(logDir, `app-${new Date().toISOString().slice(0, 10)}.log`);
const tunnel = new Tunnel(binDir, dataDir, logDir);

function log(...parts) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`);
  } catch {}
}

function logged(name, fn) {
  return async (...args) => {
    try {
      const result = await fn(...args);
      log(name, 'ok');
      return result;
    } catch (e) {
      log(name, 'erro', e.message || String(e));
      throw e;
    }
  };
}
let state = { connected: false, app: null, profile: null };
let win;

function loadProfiles() {
  try {
    return JSON.parse(fs.readFileSync(profilesFile, 'utf8'));
  } catch {
    return [];
  }
}

function saveProfiles(list) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(profilesFile, JSON.stringify(list, null, 2));
}

function publicProfiles() {
  return loadProfiles().map((p) => ({ id: p.id, name: p.name, host: p.wg.host }));
}

function addProfile(name, wg, source) {
  const list = loadProfiles().filter((p) => p.name !== name);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  list.push({ id, name, wg, source: source || null });
  saveProfiles(list);
  return id;
}

function status() {
  return { ...state, connected: tunnel.running() && state.connected };
}

function create() {
  win = new BrowserWindow({
    width: 460,
    height: 640,
    resizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    title: 'Discord VPN',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

ipcMain.handle('init', () => ({ apps: apps.installed(), profiles: publicProfiles(), status: status() }));

ipcMain.handle('import', logged('import', async () => {
  const pick = await dialog.showOpenDialog(win, {
    title: 'Arquivos WireGuard (.conf)',
    filters: [{ name: 'WireGuard', extensions: ['conf'] }],
    properties: ['openFile', 'multiSelections']
  });
  const errors = [];
  for (const file of pick.filePaths) {
    try {
      addProfile(path.basename(file, path.extname(file)), parseConf(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      errors.push(`${path.basename(file)}: ${e.message}`);
    }
  }
  return { profiles: publicProfiles(), errors };
}));

ipcMain.handle('warp', logged('warp', async () => {
  const wg = await registerWarp();
  addProfile('Cloudflare WARP', wg);
  return publicProfiles();
}));

ipcMain.handle('remove', logged('remove', (_e, id) => {
  const gone = loadProfiles().find((p) => p.id === id);
  if (gone && gone.source) fs.rmSync(gone.source, { force: true });
  saveProfiles(loadProfiles().filter((p) => p.id !== id));
  return publicProfiles();
}));

function ping(host) {
  return new Promise((resolve) => {
    if (!net.isIP(host)) return resolve(Infinity);
    execFile('ping', ['-n', '2', '-w', '1500', host], { windowsHide: true }, (_err, stdout) => {
      const all = String(stdout).match(/(\d+)\s*ms/gi) || [];
      const values = all.map((v) => Number(v.replace(/\D/g, ''))).filter((v) => v > 0);
      resolve(values.length ? Math.min(...values) : Infinity);
    });
  });
}

const MAX_PING = 200;

function isWarp(profile) {
  return profile.name === 'Cloudflare WARP';
}

async function tryProfile(profile, target) {
  await tunnel.start(profile.wg, target.processes);
  let exit = await tunnel.exitInfo();
  if (exit.error && isWarp(profile)) {
    log('warp sem resposta, registrando de novo');
    profile.wg = await registerWarp();
    saveProfiles(loadProfiles().map((p) => (p.id === profile.id ? profile : p)));
    await tunnel.start(profile.wg, target.processes);
    exit = await tunnel.exitInfo();
  }
  if (exit.error) {
    await tunnel.stop();
    return { error: exit.error };
  }
  return exit;
}

async function candidates(profileId) {
  const all = loadProfiles();
  if (profileId !== 'auto') return all.filter((p) => p.id === profileId);
  const abroad = all.filter((p) => !isWarp(p));
  const timed = await Promise.all(abroad.map(async (p) => ({ p, ms: await ping(p.wg.host) })));
  timed.sort((a, b) => a.ms - b.ms);
  log('latencias', timed.map((t) => `${t.p.name}=${Number.isFinite(t.ms) ? t.ms : '-'}ms`).join(' '));
  return timed.filter((t) => t.ms <= MAX_PING).map((t) => t.p);
}

ipcMain.handle('connect', logged('connect', async (_e, appId) => {
  const profileId = 'auto';
  const target = apps.byId(appId);
  if (!target) throw new Error('Escolha o app');
  const list = await candidates(profileId);
  if (!list.length) throw new Error(`Nenhum servidor perto do Brasil (ping até ${MAX_PING} ms). Clique em Proton grátis e baixe uma config US-FREE ou MX-FREE.`);
  for (const profile of list) {
    const exit = await tryProfile(profile, target);
    if (exit.error) {
      log('falhou', profile.name, exit.error);
      continue;
    }
    if (profileId === 'auto' && exit.country === 'BR') {
      log('saida no brasil, pulando', profile.name);
      await tunnel.stop();
      continue;
    }
    log('saida', exit);
    state = { connected: true, app: appId, profile: profileId, used: profile.id, usedName: profile.name };
    log('conectado', target.name, profile.name, profile.wg.host);
    await apps.restart(appId);
    return status();
  }
  throw new Error('Nenhum servidor respondeu. Baixe outra config no Proton grátis.');
}));
ipcMain.handle('disconnect', logged('disconnect', async () => {
  const appId = state.app;
  await tunnel.stop();
  state = { connected: false, app: null, profile: null };
  if (appId) await apps.restart(appId);
  return status();
}));

ipcMain.handle('status', () => status());
let protonWin = null;
let protonApi = {};
const NEAR = ['US', 'MX', 'CA'];

function protonKey() {
  const own = loadProfiles().find((p) => p.source && !p.generated && p.wg.address.some((a) => a.startsWith('10.2.0.')));
  return own ? own.wg : null;
}

async function syncProtonServers() {
  if (!protonWin || protonWin.isDestroyed() || !protonApi.uid) return;
  const key = protonKey();
  if (!key) return log('proton servidores: baixe uma config primeiro');
  const script = `fetch('/api/vpn/v1/logicals', { headers: { 'x-pm-uid': ${JSON.stringify(protonApi.uid)}, 'x-pm-appversion': ${JSON.stringify(protonApi.ver)}, accept: 'application/vnd.protonmail.v1+json' }, credentials: 'include' }).then((r) => r.json())`;
  const data = await protonWin.webContents.executeJavaScript(script, true);
  const logicals = (data && data.LogicalServers) || [];
  const free = logicals.filter((l) => l.Tier === 0 && NEAR.includes(l.ExitCountry) && l.Status === 1);
  const kept = loadProfiles().filter((p) => !p.generated);
  const made = [];
  for (const l of free) {
    const s = (l.Servers || []).find((x) => x.Status === 1 && x.X25519PublicKey && x.EntryIP);
    if (!s) continue;
    made.push({
      id: `g${l.ID}`.replace(/[^\w]/g, '').slice(0, 24),
      name: l.Name,
      generated: true,
      wg: { ...key, publicKey: s.X25519PublicKey, host: s.EntryIP, port: 51820, preSharedKey: '', reserved: null }
    });
  }
  saveProfiles([...kept, ...made]);
  log('proton servidores', `${logicals.length} no total, ${made.length} gratis em ${NEAR.join('/')}`);
  if (win && !win.isDestroyed()) {
    win.webContents.send('profiles', publicProfiles());
    win.webContents.send('notice', made.length ? `${made.length} servidores grátis perto do Brasil prontos` : 'Nenhum servidor grátis perto do Brasil na lista do Proton');
  }
}

ipcMain.handle('proton', () => {
  if (protonWin && !protonWin.isDestroyed()) {
    protonWin.focus();
    return;
  }
  protonWin = new BrowserWindow({
    width: 1100,
    height: 800,
    parent: win,
    autoHideMenuBar: true,
    title: 'Proton VPN - baixe a config WireGuard',
    webPreferences: { partition: 'persist:proton', contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const ses = protonWin.webContents.session;
  if (!ses.__vpnHooked) {
    ses.__vpnHooked = true;
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://account.protonvpn.com/api/*'] }, (details, callback) => {
      const h = details.requestHeaders;
      const uid = h['x-pm-uid'] || h['X-Pm-Uid'];
      const ver = h['x-pm-appversion'] || h['X-Pm-Appversion'];
      if (uid && ver && (protonApi.uid !== uid || protonApi.ver !== ver)) {
        protonApi = { uid, ver };
        setTimeout(() => syncProtonServers().catch((e) => log('proton servidores erro', e.message)), 500);
      }
      callback({ requestHeaders: h });
    });
    ses.on('will-download', (_event, item) => {
      fs.mkdirSync(confDir, { recursive: true });
      const file = path.join(confDir, item.getFilename().replace(/[^\w.#-]+/g, '_') || `proton-${Date.now()}.conf`);
      item.setSavePath(file);
      item.once('done', (_e, result) => {
        if (result !== 'completed') return log('proton download', result);
        try {
          const name = path.basename(item.getFilename(), path.extname(item.getFilename())) || 'Proton';
          addProfile(name, parseConf(fs.readFileSync(file, 'utf8')), file);
          log('proton importado', name);
          if (win && !win.isDestroyed()) win.webContents.send('profiles', publicProfiles());
          syncProtonServers().catch((e) => log('proton servidores erro', e.message));
        } catch (e) {
          log('proton erro', e.message);
          if (win && !win.isDestroyed()) win.webContents.send('notice', `Proton: ${e.message}`);
        }
      });
    });
  }
  protonWin.webContents.setWindowOpenHandler(({ url }) => {
    protonWin.loadURL(url);
    return { action: 'deny' };
  });
  const downloads = 'https://account.protonvpn.com/downloads#wireguard-configuration';
  protonWin.webContents.on('did-navigate-in-page', (_e, url) => {
    if (/account\.protonvpn\.com\/?(u\/\d+\/?)?(dashboard)?\/?$/.test(url.split('#')[0])) protonWin.loadURL(downloads);
  });
  protonWin.webContents.on('did-navigate', (_e, url) => {
    if (/account\.protonvpn\.com\/?(u\/\d+\/?)?(dashboard)?\/?$/.test(url.split('#')[0])) protonWin.loadURL(downloads);
  });
  protonWin.loadURL(downloads);
  protonWin.on('closed', () => (protonWin = null));
});

ipcMain.handle('exit-info', async () => {
  const info = tunnel.running() ? await tunnel.exitInfo() : { error: 'desconectado' };
  log('saida', info);
  return info;
});

function scanConfigs() {
  fs.mkdirSync(confDir, { recursive: true });
  const known = new Set(loadProfiles().map((p) => p.source).filter(Boolean));
  let added = 0;
  for (const name of fs.readdirSync(confDir)) {
    if (!/\.conf$/i.test(name)) continue;
    const file = path.join(confDir, name);
    if (known.has(file)) continue;
    try {
      addProfile(path.basename(name, path.extname(name)), parseConf(fs.readFileSync(file, 'utf8')), file);
      added++;
      log('config importada', name);
    } catch (e) {
      log('config invalida', name, e.message);
    }
  }
  if (added && win && !win.isDestroyed()) win.webContents.send('profiles', publicProfiles());
}

function watchConfigs() {
  scanConfigs();
  let timer = null;
  fs.watch(confDir, () => {
    clearTimeout(timer);
    timer = setTimeout(scanConfigs, 800);
  });
}

app.whenReady().then(() => {
  log('inicio', app.getVersion(), binDir);
  create();
  win.webContents.once('did-finish-load', watchConfigs);
});

app.on('window-all-closed', async () => {
  const appId = state.app;
  await tunnel.stop();
  if (appId) await apps.restart(appId).catch(() => {});
  app.quit();
});
