const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');

const CHECK_PORT = 20880;

function buildConfig(profile, processes, logFile) {
  const peer = {
    address: profile.host,
    port: profile.port,
    public_key: profile.publicKey,
    allowed_ips: ['0.0.0.0/0', '::/0'],
    persistent_keepalive_interval: 25
  };
  if (profile.preSharedKey) peer.pre_shared_key = profile.preSharedKey;
  if (profile.reserved) peer.reserved = profile.reserved;
  return {
    log: { level: 'info', output: logFile, timestamp: true },
    endpoints: [
      {
        type: 'wireguard',
        tag: 'vpn',
        system: false,
        mtu: profile.mtu || 1280,
        address: profile.address,
        private_key: profile.privateKey,
        peers: [peer]
      }
    ],
    inbounds: [
      {
        type: 'tun',
        tag: 'tun',
        interface_name: 'DiscordVPN',
        address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
        auto_route: true,
        strict_route: false,
        route_exclude_address: net.isIP(profile.host) ? [net.isIPv6(profile.host) ? `${profile.host}/128` : `${profile.host}/32`] : [],
        stack: 'mixed'
      },
      { type: 'http', tag: 'check', listen: '127.0.0.1', listen_port: CHECK_PORT }
    ],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: {
      auto_detect_interface: true,
      find_process: true,
      rules: [
        { inbound: ['check'], outbound: 'vpn' },
        ...(profile.address.some((a) => a.includes(':')) ? [] : [{ process_name: processes, ip_version: 6, action: 'reject', method: 'default' }]),
        { process_name: processes, outbound: 'vpn' }
      ],
      final: 'direct'
    }
  };
}

class Tunnel {
  constructor(binDir, dataDir, logDir) {
    this.exe = path.join(binDir, 'sing-box.exe');
    this.dataDir = dataDir;
    this.logDir = logDir || dataDir;
    this.child = null;
    this.lastError = '';
  }

  running() {
    return !!this.child && this.child.exitCode === null;
  }

  check(configFile) {
    return new Promise((resolve) => {
      execFile(this.exe, ['check', '-c', configFile], { windowsHide: true }, (err, stdout, stderr) => {
        resolve(err ? (stderr || stdout || err.message).trim() : '');
      });
    });
  }

  async start(profile, processes) {
    await this.stop();
    fs.mkdirSync(this.dataDir, { recursive: true });
    const configFile = path.join(this.dataDir, 'config.json');
    fs.mkdirSync(this.logDir, { recursive: true });
    const logFile = path.join(this.logDir, 'sing-box.log');
    fs.writeFileSync(configFile, JSON.stringify(buildConfig(profile, processes, logFile), null, 2));
    const problem = await this.check(configFile);
    if (problem) throw new Error(problem);
    this.lastError = '';
    this.child = spawn(this.exe, ['run', '-c', configFile, '-D', this.dataDir], { windowsHide: true });
    this.child.stderr.on('data', (d) => (this.lastError = String(d).trim().split(/\r?\n/).pop()));
    this.child.on('exit', () => (this.child = null));
    await new Promise((r) => setTimeout(r, 1500));
    if (!this.running()) throw new Error(this.lastError || 'sing-box fechou ao iniciar');
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.running()) return resolve();
      const child = this.child;
      child.once('exit', () => resolve());
      child.kill();
      setTimeout(() => {
        if (child.exitCode === null) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => resolve());
      }, 3000);
    });
  }

  exitInfo() {
    return new Promise((resolve) => {
      const socket = net.connect(CHECK_PORT, '127.0.0.1');
      const fail = (e) => {
        socket.destroy();
        resolve({ error: e.message || String(e) });
      };
      socket.setTimeout(20000, () => fail(new Error('tempo esgotado')));
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.write('CONNECT www.cloudflare.com:443 HTTP/1.1\r\nHost: www.cloudflare.com:443\r\n\r\n');
        socket.once('data', (head) => {
          if (!/^HTTP\/1\.\d 200/.test(String(head))) return fail(new Error('proxy recusou'));
          const secure = tls.connect({ socket, servername: 'www.cloudflare.com' }, () => {
            secure.write('GET /cdn-cgi/trace HTTP/1.1\r\nHost: www.cloudflare.com\r\nUser-Agent: discord-vpn\r\nConnection: close\r\n\r\n');
          });
          let body = '';
          secure.on('data', (c) => (body += c));
          secure.on('error', fail);
          secure.on('end', () => {
            const fields = Object.fromEntries(
              body
                .split(/\r?\n/)
                .map((l) => l.match(/^(\w+)=(.*)$/))
                .filter(Boolean)
                .map((m) => [m[1], m[2]])
            );
            if (!fields.ip) return fail(new Error('sem resposta'));
            resolve({ ip: fields.ip, country: fields.loc, city: fields.colo, org: fields.warp === 'on' ? 'Cloudflare WARP' : '' });
          });
        });
      });
    });
  }
}

module.exports = { Tunnel, buildConfig };
