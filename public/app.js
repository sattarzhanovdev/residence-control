const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const formDlg = $('#formDlg'), form = $('#form'), userDlg = $('#userDlg'), userForm = $('#userForm'), setForm = $('#setForm');

let devices = [];
const status = {};          // id -> {state, text, model}
let token = sessionStorage.getItem('panelToken') || '';
let authInfo = {};
let currentId = null;
let page = 'overview';
const LS = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// ---------- общее ----------
async function api(method, url, body) {
  const r = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', 'X-Session': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && data.error === 'Нужен вход') { showLogin(); throw new Error('Нужен вход'); }
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
async function apiBlob(url) {
  const r = await fetch(url, { headers: { 'X-Session': token }, cache: 'no-store' });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `HTTP ${r.status}`); }
  return r.blob();
}
async function apiPutJpeg(url, blob) {
  const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', 'X-Session': token }, body: blob });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 3000);
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
function tzSuffix() {
  const o = -new Date().getTimezoneOffset();
  return `${o >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
}
const fmtTime = (s) => (s || '').replace('T', ' ').replace(/([+-]\d\d:\d\d|Z)$/, '');
async function busy(btn, text, fn) {
  const old = btn.innerHTML; btn.disabled = true; if (text) btn.textContent = text;
  try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
}
const dev = (id = currentId) => devices.find((d) => d.id === id);

// ---------- маршруты ----------
const PAGES = {
  overview: { title: () => 'Обзор', sub: () => 'Все домофоны, камеры и последние события' },
  video: { title: () => 'Видео', sub: () => dev()?.name, needDev: true },
  users: { title: () => 'Жители', sub: () => dev()?.name, needDev: true },
  events: { title: () => 'Журнал', sub: () => dev()?.name, needDev: true },
  device: { title: () => 'Устройство', sub: () => dev() && `${dev().name} · ${dev().ip}`, needDev: true },
  devices: { title: () => 'Домофоны', sub: () => 'Подключённые устройства и их статус' },
  settings: { title: () => 'Доступ', sub: () => 'Пароль и адреса панели' },
};
const DEV_PAGES = ['video', 'users', 'events', 'device'];
const href = (p, id = currentId) => (DEV_PAGES.includes(p) && id ? `#/${p}/${id}` : `#/${p}`);

function route() {
  let h = location.hash;
  const legacy = /^#\/d\/([\w-]+)(?:\/(\w+))?/.exec(h);
  if (legacy) h = `#/${legacy[2] || 'video'}/${legacy[1]}`;
  const m = /^#\/(\w+)(?:\/([\w-]+))?/.exec(h) || [];
  const p = PAGES[m[1]] ? m[1] : 'overview';
  if (m[2] && dev(m[2])) setCurrent(m[2]);
  showPage(p);
}
window.addEventListener('hashchange', route);

function setCurrent(id) {
  if (!dev(id)) return;
  const changed = currentId !== id;
  currentId = id; LS.set('currentDevice', id);
  $('#devSel').value = id;
  if (changed) { usersState.page = 0; usersState.q = ''; $('#userSearch').value = ''; evState.page = 0; }
}

function showPage(p) {
  if (page === 'video' && p !== 'video') stopVideo();
  if (page === 'overview' && p !== 'overview') stopCams();
  if (p !== 'device') clearInterval(clockT);
  page = p;
  const meta = PAGES[p];
  const noDev = !devices.length && p !== 'devices' && p !== 'settings';
  for (const s of $$('.page')) s.hidden = s.id !== (noDev ? 'page-empty' : `page-${p}`);
  $('#pageTitle').textContent = meta.title();
  $('#pageSub').textContent = noDev ? '' : meta.sub() || '';
  document.title = `${meta.title()} · Панель домофонов`;
  for (const b of $$('[data-for]')) b.hidden = noDev || b.dataset.for !== p;
  for (const a of $$('.nav a[data-route]')) {
    a.classList.toggle('active', a.dataset.route === p);
    a.href = href(a.dataset.route);
  }
  $('#ovAllEvents').href = href('events');
  $('#sidebar').classList.remove('open');
  if (noDev) return;
  if (p === 'overview') loadOverview();
  if (p === 'video') startVideo();
  if (p === 'users') loadUsers();
  if (p === 'events') loadEvents();
  if (p === 'device') loadInfo();
  if (p === 'devices') renderDevices();
  if (p === 'settings') loadSettings();
}

$('#devSel').onchange = (e) => {
  setCurrent(e.target.value);
  location.hash = href(DEV_PAGES.includes(page) ? page : 'video');
};
$('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
$('#scrim').onclick = () => $('#sidebar').classList.remove('open');

// ---------- домофоны ----------
function renderDevSelect() {
  $('#devSel').innerHTML = devices.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('') || '<option>—</option>';
  if (currentId) $('#devSel').value = currentId;
}

async function loadDevices() {
  devices = await api('GET', '/api/devices');
  if (!dev(currentId)) currentId = dev(LS.get('currentDevice'))?.id || devices[0]?.id || null;
  renderDevSelect();
}

function renderDevices() {
  const q = $('#search').value.trim().toLowerCase();
  const list = devices.filter((d) => !q || d.name.toLowerCase().includes(q) || d.ip.includes(q));
  $('#count').textContent = `${list.length} из ${devices.length}`;
  $('#grid').innerHTML = list.length ? list.map((d) => {
    const st = status[d.id] || {};
    return `
    <tr class="click" data-id="${d.id}">
      <td style="width:20px"><span class="dot ${st.state || ''}" title="${esc(st.text || 'Не проверялся')}"></span></td>
      <td><b>${esc(d.name)}</b><div class="sub">${esc(st.state === 'ok' ? 'На связи' : st.text || 'Не проверялся')}</div></td>
      <td>${esc(d.ip)}:${d.port}</td>
      <td>${esc(st.model || '—')}</td>
      <td>${d.door}</td>
      <td class="actions">
        <button class="btn primary sm" data-act="open">Открыть</button>
        <button class="btn sm" data-act="status">Проверить</button>
        <button class="btn sm" data-act="edit">Изменить</button>
        <button class="btn sm danger" data-act="del">Удалить</button>
      </td>
    </tr>`;
  }).join('') : '<tr class="empty-row"><td colspan="6">Ничего не найдено</td></tr>';
}

async function checkStatus(id) {
  status[id] = { ...status[id], state: '', text: 'Проверка…' };
  refreshStatusViews();
  try {
    const r = await api('GET', `/api/devices/${id}/status`);
    status[id] = r.ok
      ? { state: 'ok', text: [r.model, r.firmware && `ПО ${r.firmware}`].filter(Boolean).join(' · '), model: r.model }
      : { state: r.online ? 'warn' : 'bad', text: r.error };
  } catch (e) { status[id] = { state: 'bad', text: e.message }; }
  refreshStatusViews();
}
function refreshStatusViews() {
  if (page === 'devices') renderDevices();
  if (page === 'overview') { renderQuick(); renderOnlineKpi(); }
}

async function openDoor(id, door, btn) {
  const d = dev(id);
  if (!d) return;
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = 'Открываю…';
  try {
    await api('POST', `/api/devices/${id}/open`, door ? { door } : undefined);
    btn.classList.add('done'); btn.textContent = '✓ Открыто';
    toast(`${d.name}${door ? `, дверь ${door}` : ''}: открыто`, 'ok');
    setTimeout(() => { btn.classList.remove('done'); btn.textContent = old; btn.disabled = false; }, 2500);
    return;
  } catch (e) { toast(`${d.name}: ${e.message}`, 'bad'); }
  btn.textContent = old; btn.disabled = false;
}

let editingId = null;
function openForm(d) {
  editingId = d ? d.id : null;
  form.reset();
  $('#formTitle').textContent = d ? 'Изменить домофон' : 'Новый домофон';
  $('#formError').textContent = '';
  $('#passHint').hidden = !d;
  $('#passInput').required = !d;
  if (d) for (const k of ['name', 'ip', 'port', 'protocol', 'door', 'user', 'rtspPort']) form.elements[k].value = d[k] ?? '';
  formDlg.showModal();
}
$('#emptyAddBtn').onclick = () => openForm();
$$('[data-close-dlg]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(form));
  for (const k of ['port', 'rtspPort']) if (!body[k]) delete body[k];
  $('#saveBtn').disabled = true;
  try {
    const saved = editingId ? await api('PUT', `/api/devices/${editingId}`, body) : await api('POST', '/api/devices', body);
    formDlg.close();
    await loadDevices();
    if (!editingId) setCurrent(saved.id);
    toast(editingId ? 'Сохранено' : 'Домофон добавлен', 'ok');
    route();
    checkStatus(saved.id);
  } catch (err) { $('#formError').textContent = err.message; }
  $('#saveBtn').disabled = false;
});

$('#grid').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const id = tr.dataset.id, d = dev(id);
  const btn = e.target.closest('button[data-act]');
  if (!btn) { setCurrent(id); location.hash = href('video', id); return; }
  const act = btn.dataset.act;
  if (act === 'open') openDoor(id, 0, btn);
  if (act === 'status') checkStatus(id);
  if (act === 'edit') openForm(d);
  if (act === 'del' && confirm(`Удалить «${d.name}» из панели? На самом домофоне ничего не изменится.`)) {
    await api('DELETE', `/api/devices/${id}`); delete status[id];
    await loadDevices(); toast('Удалено'); route();
  }
});
$('#addBtn').onclick = () => openForm();
$('#refreshAll').onclick = () => devices.forEach((d) => checkStatus(d.id));
$('#search').oninput = renderDevices;
$('#editDevBtn').onclick = () => openForm(dev());
$$('[data-open-current]').forEach((b) => (b.onclick = () => openDoor(currentId, 0, b)));

// ---------- обзор ----------
let camsOn = false, camGen = 0;
function stopCams() { camsOn = false; camGen++; }

function renderOnlineKpi() {
  const known = devices.filter((d) => status[d.id]?.state && status[d.id].state !== '');
  const ok = devices.filter((d) => status[d.id]?.state === 'ok').length;
  $('#kOnline').textContent = `${ok}/${devices.length}`;
  const bad = devices.filter((d) => ['bad', 'warn'].includes(status[d.id]?.state));
  $('#kOnlineNote').textContent = bad.length ? `нет связи: ${bad.map((d) => d.name).join(', ')}` : known.length === devices.length ? 'все работают' : 'проверка…';
}
function renderQuick() {
  $('#quickList').innerHTML = devices.map((d) => {
    const st = status[d.id] || {};
    return `<li><span class="dot ${st.state || ''}"></span>
      <div class="q-name"><b>${esc(d.name)}</b><span>${esc(st.state === 'ok' ? 'На связи' : st.text || '…')}</span></div>
      <button class="btn primary sm" data-quick="${d.id}">Открыть</button></li>`;
  }).join('');
}
$('#quickList').addEventListener('click', (e) => { const b = e.target.closest('[data-quick]'); if (b) openDoor(b.dataset.quick, 0, b); });

let ovGen = 0;
async function loadOverview() {
  const my = ++ovGen;
  devices.forEach((d) => checkStatus(d.id)); // свежий статус при каждом открытии сводки
  renderOnlineKpi(); renderQuick();
  for (const k of ['#kUsers', '#kCards', '#kEvents']) $(k).textContent = '…';
  // камеры
  stopCams(); camsOn = true; const g = camGen;
  $('#cams').innerHTML = devices.map((d) => `<a class="cam" href="${href('video', d.id)}" data-cam="${d.id}"><img alt=""><em>Загрузка…</em><span>${esc(d.name)}</span></a>`).join('');
  (async () => {
    while (camsOn && g === camGen) {
      if (document.hidden) { await new Promise((r) => setTimeout(r, 2000)); continue; }
      // по очереди, а не все сразу — домофоны не любят пачки запросов
      for (const d of devices) {
        if (!camsOn || g !== camGen) break;
        const el = $(`[data-cam="${d.id}"]`); if (!el) continue;
        try {
          const b = await apiBlob(`/api/devices/${d.id}/snapshot`);
          if (g !== camGen) return;
          const img = el.querySelector('img'), old = img.src;
          img.src = URL.createObjectURL(b); if (old.startsWith('blob:')) URL.revokeObjectURL(old);
          el.querySelector('em').textContent = '';
        } catch { el.querySelector('em').textContent = 'Нет изображения'; }
      }
      await new Promise((r) => setTimeout(r, 10000));
    }
  })();
  // цифры и события
  const tz = tzSuffix(), today = localDate(new Date()), ahead = localDate(new Date(Date.now() + 2 * 864e5));
  let users = 0, cards = 0, faces = 0, evCount = 0, failed = 0;
  const all = [];
  await Promise.all(devices.map(async (d) => {
    try {
      const i = await api('GET', `/api/devices/${d.id}/info`);
      users += i.users || 0; cards += i.cards || 0; faces += i.usersWithFace || 0;
    } catch { failed++; }
    try {
      const r = await api('GET', `/api/devices/${d.id}/events?from=${encodeURIComponent(`${today}T00:00:00${tz}`)}&to=${encodeURIComponent(`${ahead}T23:59:59${tz}`)}&page=0`);
      evCount += r.total;
      r.events.forEach((e) => all.push({ ...e, dev: d }));
    } catch {}
  }));
  if (my !== ovGen) return; // уже запущена более свежая загрузка
  $('#kUsers').textContent = users; $('#kCards').textContent = cards;
  $('#kFaces').textContent = `лиц загружено: ${faces}`;
  $('#kEvents').textContent = evCount;
  $('#kEventsNote').textContent = failed ? 'часть домофонов не ответила' : 'проходы, открытия, тревоги';
  all.sort((a, b) => (a.time < b.time ? 1 : -1));
  $('#ovEvents').innerHTML = all.length ? all.slice(0, 10).map((e) => eventItem(e, e.dev, devices.length > 1)).join('')
    : '<li class="muted">Сегодня событий не было.</li>';
}
$('#ovRefresh').onclick = () => loadOverview();

// ---------- видео ----------
const video = $('#video'), snap = $('#snap');
let pc = null, mic = null, snapOn = false, gen = 0, talking = false, videoMode = 'webrtc';
const setMsg = (t) => { $('#videoMsg').textContent = t; };

function stopVideo() {
  gen++;
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (mic) { mic.getTracks().forEach((t) => t.stop()); mic = null; }
  snapOn = false;
  video.srcObject = null;
  $('#liveBadge').hidden = true;
}

async function startVideo() {
  stopVideo();
  const my = gen;
  updateVideoButtons();
  if (!authInfo.video || videoMode === 'snap') return startSnap(my);
  video.hidden = false; snap.hidden = true;
  try {
    await startWebRTC(my);
  } catch (e) {
    if (my !== gen) return;
    if (talking) { talking = false; updateVideoButtons(); toast(micError(e), 'bad'); return startVideo(); }
    toast('Видео не запустилось: ' + e.message + '. Показываю снимки.', 'bad');
    videoMode = 'snap'; updateVideoButtons(); startSnap(my);
  }
}

// Понятное объяснение, почему не удалось включить микрофон
function micError(e) {
  if (e.name === 'NotAllowedError' && /system/i.test(e.message)) {
    return 'Микрофон запрещён в Windows. Откройте «Параметры → Конфиденциальность и защита → Микрофон», ' +
      'включите «Доступ к микрофону» и «Разрешить классическим приложениям доступ к микрофону», затем перезапустите браузер.';
  }
  if (e.name === 'NotAllowedError') {
    return 'Браузер запретил микрофон для этой страницы. Нажмите на значок слева от адреса → «Микрофон» → «Разрешить» и обновите страницу.';
  }
  if (e.name === 'NotFoundError') return 'Микрофон не найден — подключите его и попробуйте снова.';
  if (e.name === 'NotReadableError') return 'Микрофон занят другой программой (Zoom, Teams и т. п.) — закройте её и попробуйте снова.';
  return 'Микрофон: ' + e.message;
}

async function startWebRTC(my) {
  setMsg(talking ? 'Подключение микрофона…' : 'Подключение к видео…');
  const id = currentId;
  const conn = new RTCPeerConnection();
  pc = conn;
  const stream = new MediaStream();
  conn.addTransceiver('video', { direction: 'recvonly' });
  if (talking) {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (my !== gen) { mic.getTracks().forEach((t) => t.stop()); return; }
    conn.addTransceiver(mic.getAudioTracks()[0], { direction: 'sendrecv' });
  } else {
    conn.addTransceiver('audio', { direction: 'recvonly' });
  }
  conn.ontrack = (e) => { stream.addTrack(e.track); video.srcObject = stream; video.play().catch(() => {}); };
  conn.onconnectionstatechange = () => {
    if (my !== gen) return;
    if (conn.connectionState === 'connected') { setMsg(''); $('#liveBadge').hidden = false; }
    if (conn.connectionState === 'failed' || conn.connectionState === 'disconnected') {
      $('#liveBadge').hidden = true;
      setMsg('Связь с видео потеряна. Переподключаюсь…');
      setTimeout(() => { if (my === gen) startVideo(); }, 2000);
    }
  };
  await conn.setLocalDescription(await conn.createOffer());
  await new Promise((r) => {
    if (conn.iceGatheringState === 'complete') return r();
    const t = setTimeout(r, 2500);
    conn.addEventListener('icegatheringstatechange', () => { if (conn.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
  });
  if (my !== gen) return;
  const ans = await api('POST', `/api/devices/${id}/webrtc`, { type: 'offer', sdp: conn.localDescription.sdp });
  if (my !== gen) return;
  await conn.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
  setTimeout(() => {
    if (my === gen && conn.connectionState !== 'connected') {
      toast('Видео не подключилось — показываю снимки', 'bad');
      videoMode = 'snap'; startVideo();
    }
  }, 15000);
}

async function startSnap(my) {
  video.hidden = true; snap.hidden = false; snapOn = true;
  setMsg('Загрузка снимка…');
  let fails = 0;
  while (snapOn && my === gen) {
    try {
      const b = await apiBlob(`/api/devices/${currentId}/snapshot`);
      if (my !== gen) return;
      const old = snap.src; snap.src = URL.createObjectURL(b);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
      setMsg(''); fails = 0;
    } catch (e) {
      if (++fails >= 3) setMsg('Нет изображения: ' + e.message);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function updateVideoButtons() {
  $('#modeBtn').textContent = videoMode === 'snap' ? 'Режим: снимки' : 'Режим: видео';
  $('#modeBtn').hidden = !authInfo.video;
  $('#talkBtn').classList.toggle('on', talking);
  $('#talkBtn').textContent = talking ? 'Говорю… выключить' : 'Говорить';
  $('#soundBtn').textContent = video.muted ? 'Звук выкл.' : 'Звук вкл.';
  $('#soundBtn').classList.toggle('on', !video.muted);
  $('#soundBtn').disabled = $('#talkBtn').disabled = videoMode === 'snap' || !authInfo.video;
}

$$('[data-open]').forEach((b) => (b.onclick = () => openDoor(currentId, Number(b.dataset.open), b)));
$('#soundBtn').onclick = () => { video.muted = !video.muted; video.play().catch(() => {}); updateVideoButtons(); };
$('#modeBtn').onclick = () => { videoMode = videoMode === 'snap' ? 'webrtc' : 'snap'; talking = false; startVideo(); };
$('#talkBtn').onclick = () => {
  if (!window.isSecureContext) {
    const h = $('#talkHint');
    const url = authInfo.httpsPort ? `https://${location.hostname}:${authInfo.httpsPort}${location.pathname}${location.hash}` : '';
    h.innerHTML = url
      ? `Чтобы говорить, браузеру нужен защищённый адрес. Откройте <a href="${esc(url)}">${esc(url)}</a> — при первом входе браузер предупредит о сертификате: «Дополнительно» → «Перейти на сайт».`
      : 'Чтобы говорить, откройте панель по защищённому адресу (https).';
    h.hidden = false;
    return;
  }
  talking = !talking;
  if (talking) video.muted = false;
  startVideo();
};
$('#shotBtn').onclick = async () => {
  try {
    const b = await apiBlob(`/api/devices/${currentId}/snapshot`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `домофон-${localDateTime(new Date()).replace(/:/g, '-')}.jpg`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast(e.message, 'bad'); }
};
$('#fsBtn').onclick = () => {
  const w = $('#videoWrap');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (w.requestFullscreen) w.requestFullscreen();
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
};

// ---------- звонки (все домофоны) ----------
let ringId = null;
const callFails = {};
async function pollCalls() {
  if (document.hidden) return; // свёрнутая вкладка домофоны не опрашивает
  let ringing = null, onCall = null;
  await Promise.all(devices.map(async (d) => {
    if ((callFails[d.id] || 0) >= 5) return;
    try {
      const r = await api('GET', `/api/devices/${d.id}/call`);
      callFails[d.id] = 0;
      if (r.status === 'ring' && !ringing) ringing = d.id;
      if (r.status === 'onCall' && !onCall) onCall = d.id;
    } catch { callFails[d.id] = (callFails[d.id] || 0) + 1; }
  }));
  const id = ringing || onCall;
  const banner = $('#callBanner');
  banner.hidden = !id;
  if (id) {
    $('#callTitle').textContent = ringing ? 'Звонят в домофон' : 'Идёт разговор';
    $('#callDev').textContent = dev(id)?.name || '';
    if (ringing && ringId !== ringing) beep();
  }
  ringId = ringing;
  banner.dataset.id = id || '';
}
function beep() {
  try {
    const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0.15, ctx.currentTime); o.start(); o.stop(ctx.currentTime + 0.4);
  } catch {}
}
$('#callOpen').onclick = (e) => openDoor($('#callBanner').dataset.id, 1, e.currentTarget);
$('#callHangup').onclick = async () => {
  try { await api('POST', `/api/devices/${$('#callBanner').dataset.id}/call`, { cmd: 'hangUp' }); toast('Звонок сброшен'); } catch (e) { toast(e.message, 'bad'); }
};
$('#callAnswer').onclick = async () => {
  const id = $('#callBanner').dataset.id;
  try { await api('POST', `/api/devices/${id}/call`, { cmd: 'answer' }); } catch {}
  setCurrent(id);
  talking = false;
  if (page !== 'video') location.hash = href('video', id);
  setTimeout(() => { if (!talking) $('#talkBtn').click(); }, 300);
};

// ---------- жители ----------
const usersState = { q: '', page: 0, total: 0, list: [] };
let editingUser = null;

async function loadUsers() {
  const body = $('#usersBody');
  body.innerHTML = '<tr class="empty-row"><td colspan="8">Загрузка…</td></tr>';
  try {
    const r = await api('GET', `/api/devices/${currentId}/users?q=${encodeURIComponent(usersState.q)}&page=${usersState.page}`);
    usersState.total = r.total; usersState.list = r.users;
    const until = (u) => (u.end && !u.end.startsWith('2037') ? `до ${u.end.slice(0, 10)}` : 'бессрочно');
    body.innerHTML = r.users.length ? r.users.map((u) => `
      <tr class="click" data-emp="${esc(u.employeeNo)}">
        <td><b>${esc(u.name || '—')}</b><div class="sub">№ ${esc(u.employeeNo)}</div></td>
        <td>${esc(u.room)}</td><td>${esc(u.floor)}</td>
        <td>${u.enabled === false ? '<span class="ev-bad">выключен</span>' : esc(until(u))}</td>
        <td>${u.cards || '—'}</td><td>${u.faces ? '✓' : '—'}</td><td>${u.hasPin ? '✓' : '—'}</td>
        <td class="actions"><button class="btn sm danger" data-del>Удалить</button></td>
      </tr>`).join('')
      : `<tr class="empty-row"><td colspan="8">${usersState.q ? 'Никого не найдено' : 'Жителей пока нет — нажмите «Добавить жителя»'}</td></tr>`;
    const pages = Math.max(1, Math.ceil(r.total / 30));
    $('#usersInfo').textContent = `Всего: ${r.total}` + (pages > 1 ? ` · стр. ${usersState.page + 1} из ${pages}` : '');
    $('#usersPrev').disabled = usersState.page === 0;
    $('#usersNext').disabled = usersState.page + 1 >= pages;
  } catch (e) {
    body.innerHTML = `<tr class="empty-row"><td colspan="8">${esc(e.message)}</td></tr>`;
  }
}
let searchT;
$('#userSearch').oninput = () => { clearTimeout(searchT); searchT = setTimeout(() => { usersState.q = $('#userSearch').value.trim(); usersState.page = 0; loadUsers(); }, 350); };
$('#usersPrev').onclick = () => { usersState.page--; loadUsers(); };
$('#usersNext').onclick = () => { usersState.page++; loadUsers(); };
$('#addUserBtn').onclick = () => openUser(null);
$('#usersBody').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-emp]'); if (!tr) return;
  const u = usersState.list.find((x) => x.employeeNo === tr.dataset.emp);
  if (e.target.closest('[data-del]')) {
    if (!confirm(`Удалить жителя «${u.name}»? Его карты и лицо тоже удалятся с домофона.`)) return;
    try {
      if (u.faces) await api('DELETE', `/api/devices/${currentId}/users/${u.employeeNo}/face`).catch(() => {});
      await api('DELETE', `/api/devices/${currentId}/users/${u.employeeNo}`);
      toast('Житель удалён'); loadUsers();
    } catch (err) { toast(err.message, 'bad'); }
    return;
  }
  openUser(u);
});

function openUser(u) {
  editingUser = u;
  userForm.reset();
  $('#userError').textContent = '';
  $('#userTitle').textContent = u ? u.name || 'Житель' : 'Новый житель';
  $('#pinHint').hidden = !u;
  $('#userExtra').hidden = !u;
  const f = userForm.elements;
  if (u) {
    f.name.value = u.name || ''; f.room.value = u.room ?? ''; f.floor.value = u.floor ?? '';
    f.begin.value = (u.begin || '').slice(0, 10); f.end.value = (u.end || '').slice(0, 10);
    loadCards(); updateFace(); loadApp();
  } else {
    f.begin.value = localDate(new Date());
  }
  userDlg.showModal();
}
userDlg.addEventListener('close', () => { if (page === 'users') loadUsers(); });

userForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(userForm));
  if (body.end) body.end += 'T23:59:59';
  try {
    await busy($('#userSave'), 'Сохраняю…', async () => {
      if (editingUser) {
        await api('PUT', `/api/devices/${currentId}/users/${editingUser.employeeNo}`, body);
        Object.assign(editingUser, { name: body.name, room: body.room, floor: body.floor });
        toast('Сохранено', 'ok');
      } else {
        const r = await api('POST', `/api/devices/${currentId}/users`, body);
        toast('Житель добавлен. Теперь можно привязать карту и лицо.', 'ok');
        openUser({ employeeNo: r.employeeNo, name: body.name, room: body.room, floor: body.floor, begin: body.begin, end: body.end, cards: 0, faces: 0 });
      }
    });
  } catch (err) { $('#userError').textContent = err.message; }
});

async function loadCards() {
  const ul = $('#cardList');
  ul.innerHTML = '<li class="none">Загрузка…</li>';
  try {
    const r = await api('GET', `/api/devices/${currentId}/users/${editingUser.employeeNo}/cards`);
    editingUser.cards = r.cards.length;
    ul.innerHTML = r.cards.length
      ? r.cards.map((c) => `<li>${esc(c.cardNo)} <button type="button" data-card="${esc(c.cardNo)}" title="Отвязать">✕</button></li>`).join('')
      : '<li class="none">Карт нет</li>';
  } catch (e) { ul.innerHTML = `<li class="none">${esc(e.message)}</li>`; }
}
$('#cardList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-card]'); if (!b) return;
  if (!confirm(`Отвязать карту ${b.dataset.card}?`)) return;
  try { await api('DELETE', `/api/devices/${currentId}/cards/${encodeURIComponent(b.dataset.card)}`); toast('Карта отвязана'); loadCards(); }
  catch (err) { toast(err.message, 'bad'); }
});
async function addCard(no) {
  await api('POST', `/api/devices/${currentId}/users/${editingUser.employeeNo}/cards`, { cardNo: no });
  toast(`Карта ${no} привязана`, 'ok'); $('#cardInput').value = ''; loadCards();
}
$('#cardAdd').onclick = async () => {
  const no = $('#cardInput').value.trim();
  if (!no) return $('#cardInput').focus();
  try { await addCard(no); } catch (e) { toast(e.message, 'bad'); }
};
$('#cardCapture').onclick = (e) => busy(e.currentTarget, 'Приложите карту к домофону…', async () => {
  try {
    const r = await api('POST', `/api/devices/${currentId}/capture-card`);
    $('#cardInput').value = r.cardNo;
    await addCard(r.cardNo);
  } catch (err) { toast(err.message, 'bad'); }
});

function updateFace() {
  $('#faceState').textContent = editingUser.faces ? '✓ Лицо загружено — житель может проходить по лицу.' : 'Лицо не загружено.';
  $('#faceDel').hidden = !editingUser.faces;
}
async function toJpeg(blob, max = 640) {
  const img = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
}
async function uploadFace(blob, btn) {
  await busy(btn, 'Загружаю…', async () => {
    try {
      await apiPutJpeg(`/api/devices/${currentId}/users/${editingUser.employeeNo}/face`, await toJpeg(blob));
      editingUser.faces = 1; updateFace(); toast('Лицо загружено', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
  });
}
$('#faceFile').onchange = (e) => { const f = e.target.files[0]; if (f) uploadFace(f, e.target.closest('label')); e.target.value = ''; };
$('#faceCam').onclick = async (e) => {
  const btn = e.currentTarget;
  try { const b = await apiBlob(`/api/devices/${currentId}/snapshot`); await uploadFace(b, btn); } catch (err) { toast(err.message, 'bad'); }
};
$('#faceDel').onclick = async () => {
  if (!confirm('Удалить лицо этого жителя с домофона?')) return;
  try { await api('DELETE', `/api/devices/${currentId}/users/${editingUser.employeeNo}/face`); editingUser.faces = 0; updateFace(); toast('Лицо удалено'); }
  catch (e) { toast(e.message, 'bad'); }
};

// --- доступ жителя к мобильному приложению ---
const fmtPhone = (p) => (p && p.length === 11 ? `+${p[0]} ${p.slice(1, 4)} ${p.slice(4, 7)} ${p.slice(7, 9)} ${p.slice(9)}` : p ? `+${p}` : '');
let inviteText = '';
function renderApp(s) {
  const until = s.inviteExp ? new Date(s.inviteExp).toLocaleDateString('ru-RU') : '';
  $('#appState').textContent = s.status === 'active' ? `✓ Пользуется приложением, телефон ${fmtPhone(s.phone)}.`
    : s.status === 'invited' ? `Приглашён, ещё не вошёл (код действует до ${until}).`
      : 'Житель ещё не приглашён. Он сможет сам открывать дверь, смотреть камеру, настроить Face ID и добавить свои чипы.';
  $('#appInvite').textContent = s.status === 'none' ? 'Пригласить в приложение' : 'Новое приглашение';
  $('#appRevoke').hidden = s.status === 'none';
  $('#appInviteBox').hidden = !s.code;
  if (s.code) {
    const link = `${authInfo.publicUrl || location.origin}/app/#invite=${s.code}`;
    $('#appCode').textContent = s.code; $('#appLink').textContent = link;
    inviteText = `Приложение домофона «${dev()?.name || ''}». Откройте ссылку на телефоне: ${link}\nКод приглашения: ${s.code}`;
  }
}
async function loadApp() {
  $('#appInviteBox').hidden = true; $('#appState').textContent = 'Загрузка…';
  try { renderApp(await api('GET', `/api/devices/${currentId}/users/${editingUser.employeeNo}/app`)); }
  catch (e) { $('#appState').textContent = e.message; }
}
$('#appInvite').onclick = async (e) => {
  const again = $('#appInvite').textContent !== 'Пригласить в приложение';
  if (again && !confirm('Создать новое приглашение? Старый код перестанет работать. Если житель уже пользуется приложением, он задаст пароль заново.')) return;
  let s;
  await busy(e.currentTarget, 'Создаю…', async () => {
    try { s = await api('POST', `/api/devices/${currentId}/users/${editingUser.employeeNo}/app`, { name: editingUser.name }); }
    catch (err) { toast(err.message, 'bad'); }
  });
  if (s) renderApp(s); // после busy — он возвращает кнопке старую подпись
};
$('#appRevoke').onclick = async () => {
  if (!confirm('Отключить жителю мобильное приложение? Карты, лицо и код на домофоне останутся.')) return;
  try { await api('DELETE', `/api/devices/${currentId}/users/${editingUser.employeeNo}/app`); toast('Доступ к приложению отключён'); loadApp(); }
  catch (e) { toast(e.message, 'bad'); }
};
$('#appCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(inviteText); toast('Скопировано', 'ok'); }
  catch { prompt('Скопируйте приглашение:', inviteText); }
};
$('#appShare').onclick = async () => {
  if (navigator.share) { try { await navigator.share({ text: inviteText }); } catch {} return; }
  $('#appCopy').click();
};

// ---------- журнал ----------
const evState = { page: 0, total: 0 };
const BAD_EVENTS = new Set(['5:3', '5:6', '5:7', '5:8', '5:9', '5:27', '5:28', '5:39', '5:76', '1:1028', '2:39']);
const OK_EVENTS = new Set(['5:1', '5:2', '5:38', '5:75', '3:1024']);
(function initDates() {
  $('#evFrom').value = localDate(new Date(Date.now() - 7 * 864e5)); $('#evTo').value = localDate(new Date());
})();
function eventItem(e, d, showDev) {
  const key = `${e.major}:${e.minor}`;
  const cls = BAD_EVENTS.has(key) ? 'ev-bad' : OK_EVENTS.has(key) ? 'ev-ok' : '';
  const who = [e.name, e.employeeNo && `№ ${e.employeeNo}`, e.cardNo && `карта ${e.cardNo}`,
    e.remote && `с ${e.remote}`, e.netUser && `(${e.netUser})`, e.door && `дверь ${e.door}`].filter(Boolean).join(' · ');
  const pic = e.picture ? `<img loading="lazy" src="/api/devices/${d.id}/pic?u=${encodeURIComponent(e.picture)}" alt="Снимок события" data-full>` : '';
  return `<li><span class="ev-time">${esc(fmtTime(e.time))}</span><div class="ev-main"><div class="${cls}">${esc(e.text)}</div><div class="ev-who">${esc(who)}</div></div>${showDev ? `<span class="ev-dev">${esc(d.name)}</span>` : ''}${pic}</li>`;
}
async function loadEvents() {
  const ul = $('#eventsList');
  ul.innerHTML = '<li class="muted">Загрузка…</li>';
  const tz = tzSuffix();
  // если выбран «по сегодня» — берём запас вперёд: часы домофона могут спешить
  const toDay = $('#evTo').value === localDate(new Date()) ? localDate(new Date(Date.now() + 2 * 864e5)) : $('#evTo').value;
  const from = `${$('#evFrom').value}T00:00:00${tz}`, to = `${toDay}T23:59:59${tz}`;
  try {
    const r = await api('GET', `/api/devices/${currentId}/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&page=${evState.page}`);
    evState.total = r.total;
    ul.innerHTML = r.events.length ? r.events.map((e) => eventItem(e, dev(), false)).join('') : '<li class="muted">За этот период событий нет.</li>';
    const pages = Math.max(1, Math.ceil(r.total / 30));
    $('#evInfo').textContent = `Событий: ${r.total}` + (pages > 1 ? ` · стр. ${evState.page + 1} из ${pages}` : '');
    $('#evNewer').disabled = evState.page === 0;
    $('#evOlder').disabled = evState.page + 1 >= pages;
  } catch (e) { ul.innerHTML = `<li class="ev-bad">${esc(e.message)}</li>`; }
}
$('#evLoad').onclick = () => { evState.page = 0; loadEvents(); };
$('#evNewer').onclick = () => { evState.page--; loadEvents(); };
$('#evOlder').onclick = () => { evState.page++; loadEvents(); };
document.addEventListener('click', (e) => { const img = e.target.closest('.events img[data-full]'); if (img) window.open(img.src, '_blank'); });

// ---------- устройство ----------
let clockT;
async function loadInfo() {
  const dl = $('#devInfo');
  dl.innerHTML = '<dt>Загрузка…</dt>';
  clearInterval(clockT);
  const tick = () => { $('#myTime').textContent = new Date().toLocaleString('ru-RU'); };
  tick(); clockT = setInterval(tick, 1000);
  try {
    const i = await api('GET', `/api/devices/${currentId}/info`);
    const rows = [['Модель', i.model], ['Тип', i.deviceType], ['Серийный номер', i.serial], ['Прошивка', `${i.firmware} ${i.firmwareDate || ''}`],
      ['MAC-адрес', i.mac], ['Адрес', `${dev().ip}:${dev().port}`], ['Жителей', i.users], ['С картой', i.usersWithCard], ['С лицом', i.usersWithFace], ['Карт', i.cards]];
    dl.innerHTML = rows.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    $('#devTime').textContent = i.time ? `${fmtTime(i.time)} (пояс ${i.timeZone})` : 'неизвестно';
  } catch (e) { dl.innerHTML = `<dt class="ev-bad">${esc(e.message)}</dt>`; }
}
$('#syncTimeBtn').onclick = (e) => busy(e.currentTarget, 'Синхронизирую…', async () => {
  try {
    await api('POST', `/api/devices/${currentId}/time`, { localTime: localDateTime(new Date()), tzOffset: new Date().getTimezoneOffset() });
    toast('Время на домофоне обновлено', 'ok'); loadInfo();
  } catch (err) { toast(err.message, 'bad'); }
});
const DOOR_CONFIRM = {
  alwaysOpen: 'Дверь останется открытой, пока вы не нажмёте «Закрыть / обычный режим». Продолжить?',
  alwaysClose: 'Дверь будет заблокирована: не откроется ни картой, ни кодом, пока вы не нажмёте «Закрыть / обычный режим». Продолжить?',
};
$$('[data-door-cmd]').forEach((b) => (b.onclick = () => {
  const cmd = b.dataset.doorCmd;
  if (DOOR_CONFIRM[cmd] && !confirm(DOOR_CONFIRM[cmd])) return;
  busy(b, '…', async () => {
    try { await api('POST', `/api/devices/${currentId}/door`, { door: Number($('#doorSel').value), cmd }); toast('Готово', 'ok'); }
    catch (e) { toast(e.message, 'bad'); }
  });
}));
$('#rebootBtn').onclick = (e) => {
  if (!confirm('Перезагрузить домофон? Около минуты он будет недоступен.')) return;
  busy(e.currentTarget, 'Перезагружаю…', async () => {
    try { await api('POST', `/api/devices/${currentId}/reboot`); toast('Домофон перезагружается', 'ok'); }
    catch (err) { toast(err.message, 'bad'); }
  });
};

// ---------- доступ к панели ----------
let settings = null;
async function loadSettings() {
  try { settings = await api('GET', '/api/settings'); } catch (e) { return toast(e.message, 'bad'); }
  setForm.reset();
  $('#setError').textContent = '';
  $('#passState').textContent = authInfo.setup ? 'Пароль ещё не задан. Придумайте пароль для входа в панель и нажмите «Сохранить».'
    : settings.hasPassword ? 'Пароль задан. Введите новый, чтобы сменить.' : 'Пароль не задан — панель открывается без пароля.';
  $('#clearPassRow').hidden = !settings.hasPassword || settings.managed;
  $('#remoteRow').hidden = $('#autostartRow').hidden = $('#shutdownBtn').hidden = settings.managed;
  setForm.elements.remote.checked = settings.remote;
  setForm.elements.autostart.checked = settings.autostart;
  if (authInfo.publicUrl) {
    // на VPS: админка открыта через Tailscale, приложение жителей — по публичному домену
    $('#addrList').innerHTML = `Админ-панель (только Tailscale): ${esc(location.origin)}<br>Приложение жителей: ${esc(authInfo.publicUrl)}/app/`;
    return;
  }
  const addrs = settings.addresses.map((a) => `http://${a}:${settings.port}`);
  if (authInfo.httpsPort) settings.addresses.forEach((a) => addrs.unshift(`https://${a}:${authInfo.httpsPort}`));
  $('#addrList').innerHTML = addrs.length ? addrs.map(esc).join('<br>') : '<span class="muted">Tailscale на этом компьютере не найден — подключите его.</span>';
}
setForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = setForm.elements;
  const body = settings.managed ? {} : { remote: f.remote.checked, autostart: f.autostart.checked };
  if (f.newPassword.value) body.newPassword = f.newPassword.value;
  if (f.clearPassword.checked) body.clearPassword = true;
  try {
    const r = await api('POST', '/api/settings', body);
    if (body.newPassword || body.clearPassword) { token = r.token || ''; sessionStorage.setItem('panelToken', token); }
    toast('Сохранено', 'ok');
    authInfo.required = !!(body.newPassword || (settings.hasPassword && !body.clearPassword));
    $('#logoutBtn').hidden = !authInfo.required;
    if (authInfo.setup) { authInfo.setup = false; setForm.elements.newPassword.required = false; }
    loadSettings();
  } catch (err) { $('#setError').textContent = err.message; }
});
$('#shutdownBtn').onclick = async () => {
  if (!confirm('Выключить панель? Снова запустить — двойным кликом по «Открыть панель».')) return;
  try { await api('POST', '/api/settings', { shutdown: true }); } catch {}
  document.body.innerHTML = '<div class="empty" style="margin:40px"><h2>Панель выключена</h2><p>Чтобы включить снова, дважды кликните «Открыть панель» в папке residence.</p></div>';
};

// ---------- вход / выход ----------
function showLogin() { if (!$('#loginDlg').open) $('#loginDlg').showModal(); }
$('#loginDlg').addEventListener('cancel', (e) => e.preventDefault());
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: e.target.password.value }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { $('#loginError').textContent = data.error || `Ошибка входа (HTTP ${r.status})`; return; }
  token = data.token; sessionStorage.setItem('panelToken', token);
  e.target.reset(); $('#loginError').textContent = '';
  $('#loginDlg').close(); init();
});
$('#logoutBtn').onclick = async () => {
  try { await api('POST', '/api/logout'); } catch {}
  token = ''; sessionStorage.removeItem('panelToken');
  stopVideo(); stopCams();
  showLogin();
};

let callTimer = null;
async function init() {
  authInfo = await fetch('/api/auth', { headers: { 'X-Session': token } }).then((r) => r.json());
  if (authInfo.required && !authInfo.ok) return showLogin();
  $('#logoutBtn').hidden = !authInfo.required;
  await loadDevices();
  devices.forEach((d) => checkStatus(d.id));
  if (authInfo.setup) {
    location.hash = '#/settings';
    setTimeout(() => {
      setForm.elements.newPassword.required = true;
      setForm.elements.newPassword.focus();
    }, 300);
  }
  route();
  clearInterval(callTimer);
  pollCalls(); callTimer = setInterval(pollCalls, 5000);
}
init();
