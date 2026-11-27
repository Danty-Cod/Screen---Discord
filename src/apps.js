const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const local = process.env.LOCALAPPDATA || '';

const APPS = [
  { id: 'discord', name: 'Discord', folder: path.join(local, 'Discord'), exe: 'Discord.exe', processes: ['Discord.exe', 'Update.exe'] },
  { id: 'discordptb', name: 'Discord PTB', folder: path.join(local, 'DiscordPTB'), exe: 'DiscordPTB.exe', processes: ['DiscordPTB.exe', 'Update.exe'] },
  { id: 'discordcanary', name: 'Discord Canary', folder: path.join(local, 'DiscordCanary'), exe: 'DiscordCanary.exe', processes: ['DiscordCanary.exe', 'Update.exe'] }
];

function latestExe(app) {
  if (!fs.existsSync(app.folder)) return null;
  const versions = fs
    .readdirSync(app.folder)
    .filter((d) => /^app-[\d.]+$/.test(d))
    .sort((a, b) => {
      const pa = a.slice(4).split('.').map(Number);
      const pb = b.slice(4).split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
      }
      return 0;
    });
  for (let i = versions.length - 1; i >= 0; i--) {
    const exe = path.join(app.folder, versions[i], app.exe);
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function installed() {
  return APPS.map((a) => ({ id: a.id, name: a.name, installed: !!latestExe(a) }));
}

function byId(id) {
  return APPS.find((a) => a.id === id);
}

function kill(app) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/IM', app.exe, '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

async function restart(id) {
  const app = byId(id);
  const exe = app && latestExe(app);
  if (!exe) throw new Error('App nao encontrado');
  await kill(app);
  await new Promise((r) => setTimeout(r, 1500));
  spawn('explorer.exe', [exe], { detached: true, stdio: 'ignore' }).unref();
}

module.exports = { installed, byId, restart, kill };
