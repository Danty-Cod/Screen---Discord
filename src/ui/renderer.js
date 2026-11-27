const $ = (id) => document.getElementById(id);
let usedName = '';
let connected = false;
let busy = false;

function message(text) {
  $('msg').textContent = text || '';
}

function setBadge(kind, text) {
  $('badge').className = `badge ${kind}`;
  $('badge').textContent = text;
}

function renderProfiles(raw) {
  const ul = $('profiles');
  ul.innerHTML = '';
  const abroad = raw.filter((p) => p.name !== 'Cloudflare WARP').length;
  const li = document.createElement('li');
  li.className = 'sel';
  const left = document.createElement('div');
  const name = document.createElement('div');
  name.textContent = 'Automático';
  const host = document.createElement('small');
  host.textContent = abroad ? `mais perto do Brasil entre ${abroad} servidor(es)` : 'baixe uma config no Proton grátis';
  left.append(name, host);
  li.append(left);
  ul.appendChild(li);
}
function renderState(s) {
  connected = s.connected;
  usedName = s.usedName || '';
  $('toggle').textContent = connected ? 'Desconectar' : 'Conectar';
  $('toggle').classList.toggle('on', connected);
  $('app').disabled = connected;
  setBadge(connected ? 'on' : 'off', connected ? 'Conectado' : 'Desligado');
  if (!connected) {
    $('ip').textContent = '-';
    $('where').textContent = '-';
    $('org').textContent = '-';
  }
}

async function refreshExit(tries = 3) {
  if (!connected) return;
  $('ip').textContent = $('ip').textContent === '-' ? 'verificando...' : $('ip').textContent;
  const info = await window.vpn.exitInfo();
  if (info.error) {
    if (tries > 1) return setTimeout(() => refreshExit(tries - 1), 4000);
    $('ip').textContent = 'sem resposta';
    return;
  }
  $('ip').textContent = info.ip || '-';
  $('where').textContent = [info.city, info.country].filter(Boolean).join(', ') || '-';
  $('org').textContent = usedName || info.org || '-';
}

async function run(label, work) {
  if (busy) return;
  busy = true;
  $('toggle').disabled = true;
  setBadge('busy', label);
  message('');
  try {
    await work();
  } catch (e) {
    message(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    renderState(await window.vpn.status());
  } finally {
    busy = false;
    $('toggle').disabled = false;
  }
}

$('toggle').onclick = () =>
  run(connected ? 'Desligando' : 'Conectando', async () => {
    if (connected) {
      renderState(await window.vpn.disconnect());
    } else {
      renderState(await window.vpn.connect($('app').value));
      setTimeout(refreshExit, 1500);
    }
  });

$('proton').onclick = () => {
  message('Entre ou crie a conta free, escolha Windows + servidor Free e clique em Create/Download. A região entra sozinha aqui.');
  window.vpn.proton();
};

window.vpn.onProfiles((list) => {
  renderProfiles(list);
  message('Região do Proton adicionada');
});
window.vpn.onNotice((text) => message(text));

$('import').onclick = async () => {
  const r = await window.vpn.importConf();
  renderProfiles(r.profiles);
  message(r.errors.join('\n'));
};

(async () => {
  const s = await window.vpn.init();
  const select = $('app');
  for (const a of s.apps) {
    const o = document.createElement('option');
    o.value = a.id;
    o.textContent = a.installed ? a.name : `${a.name} (não instalado)`;
    o.disabled = !a.installed;
    select.appendChild(o);
  }
  const first = s.apps.find((a) => a.installed);
  if (first) select.value = first.id;
  renderProfiles(s.profiles);
  renderState(s.status);
  if (s.status.app) select.value = s.status.app;
  setInterval(async () => {
    const st = await window.vpn.status();
    if (st.connected !== connected && !busy) renderState(st);
  }, 3000);
  setInterval(refreshExit, 30000);
})();
