const crypto = require('crypto');
const https = require('https');

function parseConf(text) {
  const out = { iface: {}, peer: {} };
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    if (!line) continue;
    const head = line.match(/^\[(\w+)\]$/);
    if (head) {
      section = head[1].toLowerCase() === 'peer' ? out.peer : head[1].toLowerCase() === 'interface' ? out.iface : null;
      continue;
    }
    const kv = line.match(/^(\w+)\s*=\s*(.+)$/);
    if (kv && section) section[kv[1].toLowerCase()] = kv[2].trim();
  }
  const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
  const endpoint = out.peer.endpoint || '';
  const at = endpoint.lastIndexOf(':');
  const host = endpoint.slice(0, at).replace(/^\[|\]$/g, '');
  const port = Number(endpoint.slice(at + 1));
  if (!out.iface.privatekey || !out.peer.publickey || !host || !port) {
    throw new Error('Arquivo WireGuard invalido');
  }
  return {
    privateKey: out.iface.privatekey,
    address: list(out.iface.address).map((a) => (a.includes('/') ? a : a.includes(':') ? `${a}/128` : `${a}/32`)),
    publicKey: out.peer.publickey,
    preSharedKey: out.peer.presharedkey || '',
    host,
    port,
    reserved: null,
    mtu: Number(out.iface.mtu) || 1280
  };
}

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  return { publicKey: pub.toString('base64'), privateKey: priv.toString('base64') };
}

function post(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(
      {
        host: 'api.cloudflareclient.com',
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'Content-Length': Buffer.byteLength(data),
          'User-Agent': 'okhttp/3.12.1',
          'CF-Client-Version': 'a-6.30-3596'
        },
        timeout: 15000
      },
      (res) => {
        let chunks = '';
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`WARP respondeu ${res.statusCode}`));
          try {
            resolve(JSON.parse(chunks));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('WARP sem resposta')));
    req.on('error', reject);
    req.end(data);
  });
}

async function registerWarp() {
  const keys = keyPair();
  const reply = await post('/v0a3596/reg', {
    key: keys.publicKey,
    install_id: '',
    fcm_token: '',
    tos: new Date().toISOString(),
    model: 'PC',
    serial_number: '',
    type: 'Android',
    locale: 'en_US'
  });
  const cfg = reply.config || (reply.result && reply.result.config);
  const peer = cfg.peers[0];
  const v4 = cfg.interface.addresses.v4;
  const v6 = cfg.interface.addresses.v6;
  const reserved = Array.from(Buffer.from(cfg.client_id, 'base64')).slice(0, 3);
  return {
    privateKey: keys.privateKey,
    address: [`${v4}/32`, `${v6}/128`],
    publicKey: peer.public_key,
    preSharedKey: '',
    host: '162.159.192.1',
    port: 2408,
    reserved,
    mtu: 1280
  };
}

module.exports = { parseConf, registerWarp };
