'use strict';
// Веб-приложение жителя Amanat Residence: двери (свой подъезд и калитки), камера и разговор, звонок,
// Face ID, чипы, код, счета и история. Работает с тем же API, что и приложение из App Store / Google Play
// (/api/app/*). Сервер сам ограничивает жителя его дверьми и его записью в реестре.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
// адрес API: пустой — тот же сервер, что отдал страницу (см. config.js)
const API = String(window.APP_CONFIG?.apiBase || '').replace(/\/$/, '');
const haptic = (p) => { try { navigator.vibrate?.(p); } catch {} };
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let token = LS.get('amanat.token') || '';
let me = null;            // { resident, due, keys }
let features = { video: false, push: false, maxCards: 5 };
let doors = [];           // [{ id, name, kind, entrance }]
let doorId = LS.get('amanat.door') || '';
let tab = 'home';
let hist = [];
try { me = JSON.parse(LS.get('amanat.me') || 'null'); doors = JSON.parse(LS.get('amanat.doors') || '[]'); } catch {}
const door = () => doors.find((d) => d.id === doorId) || doors[0] || null;
const mainDoor = () => doors.find((d) => d.kind === 'entrance') || doors[0] || null;

// ---------- сеть ----------
async function api(method, url, body, raw) {
  const opts = { method, headers: token ? { Authorization: `Bearer ${token}` } : {} };
  if (body instanceof Blob) { opts.headers['Content-Type'] = 'image/jpeg'; opts.body = body; }
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(`${API}/api/app/${url}`, opts); } catch { throw new Error('Нет связи с сервером. Проверьте интернет.'); }
  if (raw && r.ok) return r;
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== 'login') { logoutLocal(); throw new Error('Войдите снова'); }
  if (!r.ok) { const e = new Error(d.error || `Ошибка ${r.status}`); e.status = r.status; throw e; }
  return d;
}
function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 5000 : 2600);
}
function setImg(img, blob) {
  const old = img.src;
  img.src = URL.createObjectURL(blob);
  if (old.startsWith('blob:')) img.addEventListener('load', () => URL.revokeObjectURL(old), { once: true });
}

// ---------- форматирование ----------
// Телефон Кыргызстана: +996 XXX XXX XXX
function fmtPhone(d) {
  d = String(d || '').replace(/\D/g, '');
  if (!d) return '';
  const p = [d.slice(0, 3), d.slice(3, 6), d.slice(6, 9), d.slice(9, 12)].filter(Boolean);
  return '+' + p.join(' ');
}
function phoneMask(input) {
  input.addEventListener('input', (e) => {
    if (e.inputType && e.inputType.startsWith('delete')) return; // не мешаем стирать
    let d = input.value.replace(/\D/g, '');
    if (d.startsWith('0')) d = d.slice(1);                         // 0700… → 700…
    if (d && !d.startsWith('996')) d = '996' + d;
    input.value = fmtPhone(d.slice(0, 12));
  });
}
// суммы API отдаёт уже в сомах (в базе — в тыйынах, переводит сервер)
const money = (som) => `${Number(som).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} сом`;
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateRu = (t, withYear) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) });
function dayLabel(t) {
  const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  return dateRu(t, d.getFullYear() !== today.getFullYear());
}
const initials = (name) => (String(name || '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '•').toUpperCase();
const maskNo = (no) => (String(no).length > 6 ? `•••• ${String(no).slice(-4)}` : String(no));
const doorIcon = (d) => (d.kind === 'gate' ? 'i-gate' : 'i-door');

// ---------- оверлеи: шторка, видео, звонок. Кнопка «Назад» на Android закрывает верхний ----------
const overlays = [];
let skipPop = 0, afterPop = [];
// history.back() срабатывает не сразу — новые шаги истории ждут, пока он завершится, иначе их «съест»
const whenSettled = (fn) => (skipPop ? afterPop.push(fn) : fn());
function pushOverlay(close) {
  overlays.push(close); document.body.classList.add('locked');
  whenSettled(() => history.pushState({ overlay: overlays.length }, ''));
}
function popOverlay(close) {
  const i = overlays.lastIndexOf(close);
  if (i < 0) return;
  overlays.splice(i, 1);
  skipPop++; history.back();
  if (!overlays.length) document.body.classList.remove('locked');
}
window.addEventListener('popstate', () => {
  if (skipPop) {
    if (--skipPop === 0) { const q = afterPop; afterPop = []; q.forEach((fn) => fn()); }
    return;
  }
  const close = overlays.pop();
  if (!overlays.length) document.body.classList.remove('locked');
  if (close) close(true);
});

// ---------- нижняя шторка ----------
let sheetClose = null;
function openSheet(html, mount, onClose) {
  if (sheetClose) closeSheet();
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = $('#sheetScrim').hidden = false;
  $('#sheet').scrollTop = 0;
  const close = (fromPop) => {
    if (sheetClose !== close) return;
    sheetClose = null;
    onClose?.();
    $('#sheet').hidden = $('#sheetScrim').hidden = true;
    $('#sheetBody').innerHTML = '';
    if (!fromPop) popOverlay(close);
  };
  sheetClose = close;
  pushOverlay(close);
  mount?.($('#sheetBody'));
}
const closeSheet = () => sheetClose?.();
$('#sheetScrim').onclick = closeSheet;
const sheetStep = (html, mount) => { $('#sheetBody').innerHTML = html; $('#sheet').scrollTop = 0; mount?.($('#sheetBody')); };
const sheetError = (msg) => { const p = $('#sheetBody .form-error'); if (p) p.textContent = msg; else if (msg) toast(msg, 'bad'); };

function confirmSheet(title, text, okText, danger) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    openSheet(`<h2>${esc(title)}</h2><p class="lead">${esc(text)}</p>
      <div class="stack"><button class="btn block ${danger ? 'danger' : 'primary'}" data-ok>${esc(okText)}</button>
      <button class="btn plain block" data-cancel>Отмена</button></div>`, (el) => {
      $('[data-ok]', el).onclick = () => { finish(true); closeSheet(); };
      $('[data-cancel]', el).onclick = () => { finish(false); closeSheet(); };
    }, () => finish(false));
  });
}

// ---------- вход ----------
function showAuth() {
  stopLoops();
  $('#shell').hidden = true; $('#auth').hidden = false;
  $('.form-error', $('#loginForm')).textContent = '';
}
$$('input[type=tel]').forEach(phoneMask);
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, err = $('.form-error', form), btn = $('button[type=submit]', form);
  const phone = form.elements.phone.value, code = form.elements.code.value;
  if (phone.replace(/\D/g, '').length !== 12) { err.textContent = 'Введите номер полностью: +996 и 9 цифр'; return; }
  if (!code) { err.textContent = 'Введите код или пароль'; return; }
  btn.disabled = true; err.textContent = '';
  try {
    const d = await api('POST', 'login', { phone, code });
    token = d.token; LS.set('amanat.token', token);
    form.reset();
    // вошёл по 6-значному коду из УК — предложим задать свой пароль
    const firstTime = /^\d{6}$/.test(code);
    enterApp();
    if (firstTime) setTimeout(() => passwordSheet(code, true), 900);
  } catch (ex) { err.textContent = ex.message; haptic(200); }
  btn.disabled = false;
});

function logoutLocal() {
  token = ''; me = null; hist = []; doors = [];
  ['amanat.token', 'amanat.me', 'amanat.doors'].forEach(LS.del);
  closeViewer(); hideCall(); closeSheet();
  showAuth();
}

// ---------- основное ----------
function enterApp() {
  $('#auth').hidden = true; $('#shell').hidden = false;
  if (me) render();
  if (!/^#(home|keys|bills|history)$/.test(location.hash)) history.replaceState(null, '', '#home');
  route();
  loadAll();
  startLoops();
  $('#installBanner').hidden = isStandalone() || !!LS.get('installHidden');
}
async function loadAll() {
  api('GET', 'config').then((c) => { features = c.features || features; updateCtl(); }).catch(() => {});
  await Promise.all([loadMe(), loadDoors()]);
  loadHistory();
  if (tab === 'bills') loadBills();
}

function setOnline(on, msg) {
  const st = $('#homeStatus');
  $('.dot', st).className = 'dot ' + (on ? 'on' : 'off');
  $('span:last-child', st).textContent = on ? 'На связи' : 'Нет связи';
  $('#offline').hidden = on;
  if (!on) $('#offline').textContent = msg || 'Нет связи с сервером — показываю последние данные';
}
async function loadMe() {
  try {
    me = await api('GET', 'me');
    LS.set('amanat.me', JSON.stringify(me));
    setOnline(true); render();
  } catch (e) { if (token) setOnline(false, e.message); }
}
async function loadDoors() {
  try {
    doors = await api('GET', 'doors');
    LS.set('amanat.doors', JSON.stringify(doors));
    if (!doors.some((d) => d.id === doorId)) doorId = mainDoor()?.id || '';
    renderDoors();
  } catch {}
}

function render() {
  if (!me) return;
  const r = me.resident, k = me.keys || { cards: [], maxCards: 5 };
  $('#profileBtn').textContent = initials(r.name);
  // счета
  const due = me.due || { count: 0, amount: 0 };
  $('#dueBanner').hidden = !due.count;
  $('#dueTitle').textContent = `К оплате ${money(due.amount)}`;
  $('#dueText').textContent = due.count === 1 ? '1 счёт — нажмите, чтобы оплатить' : `${due.count} счёта — нажмите, чтобы оплатить`;
  $('#billsBadge').hidden = !due.count; $('#billsBadge').textContent = due.count;
  // плитки
  const n = k.cards.length;
  const tf = $('#tileFace'); tf.textContent = k.face ? 'Включён' : 'Не настроен'; tf.classList.toggle('ok', !!k.face);
  const tc = $('#tileChips'); tc.textContent = n ? `${n} шт.` : 'Нет'; tc.classList.toggle('ok', n > 0);
  const tp = $('#tilePin'); tp.textContent = k.hasPin ? 'Задан' : 'Не задан'; tp.classList.toggle('ok', !!k.hasPin);
  // ключи
  const syncing = k.sync && (k.sync.pending || k.sync.error);
  $('#faceIc').classList.toggle('on', !!k.face);
  $('#faceTitle').textContent = k.face ? 'Face ID включён' : 'Face ID не настроен';
  $('#faceText').textContent = k.face
    ? (syncing ? 'Фото записывается на домофоны вашего подъезда и калитки…' : 'Двери вашего подъезда и калитки откроются, когда домофон узнает ваше лицо.')
    : 'Подойдите к двери — она откроется сама, без ключа и телефона.';
  $('#faceSetup').textContent = k.face ? 'Переснять' : 'Настроить';
  $('#faceOff').hidden = !k.face;
  $('#chipsTitle').textContent = `Чипы и брелоки · ${n} из ${k.maxCards}`;
  $('#chipList').innerHTML = n ? k.cards.map((c) => `
    <li class="row tap" data-card="${esc(c.cardNo)}">
      <span class="row-ic"><svg><use href="#i-chip"/></svg></span>
      <div class="grow"><b>${esc(c.label || 'Чип')}</b><span>${esc(maskNo(c.cardNo))}</span></div>
      <svg class="chev"><use href="#i-chevron"/></svg>
    </li>`).join('') : '<li class="empty-row">Чипов пока нет</li>';
  $('#chipAdd').disabled = n >= k.maxCards;
  $('#pinText').textContent = k.hasPin ? 'Задан · нажмите, чтобы изменить' : 'Не задан';
  const forever = !k.validTo || k.validTo.startsWith('2037');
  $('#accessNote').textContent = [`Подъезд ${r.entrance}`, r.apartment && `квартира ${r.apartment}`, r.floor !== null && r.floor !== undefined && `этаж ${r.floor}`,
    k.active === false ? 'доступ приостановлен управляющей компанией' : forever ? 'доступ бессрочный' : `доступ до ${dateRu(k.validTo, true)}`,
    syncing ? 'изменения записываются на домофоны' : ''].filter(Boolean).join(' · ');
  renderDoors();
}

function renderDoors() {
  const d = door();
  $('#entrance').textContent = d ? d.name : me ? `Подъезд ${me.resident.entrance}` : 'Amanat';
  $('#viewerTitle').textContent = d?.name || '';
  $('#doorTabs').hidden = doors.length < 2;
  $('#doorTabs').innerHTML = doors.map((x) => `<button class="door-chip ${x.id === d?.id ? 'on' : ''}" data-door="${esc(x.id)}">
    <svg><use href="#${doorIcon(x)}"/></svg>${esc(x.name)}</button>`).join('');
}
$('#doorTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-door]');
  if (!b || b.dataset.door === doorId) return;
  doorId = b.dataset.door; LS.set('amanat.door', doorId);
  haptic(8); renderDoors();
  $('#camImg').removeAttribute('src'); $('#camMsg').textContent = 'Загрузка камеры…';
  camTick(true);
});

// ---------- вкладки ----------
function route() {
  const t = location.hash.slice(1);
  tab = ['home', 'keys', 'bills', 'history'].includes(t) ? t : 'home';
  for (const v of $$('.view')) v.hidden = v.id !== `view-${tab}`;
  for (const a of $$('#tabbar a')) a.classList.toggle('active', a.dataset.tab === tab);
  window.scrollTo(0, 0);
  if (tab === 'home') camTick();
  if (tab === 'history') loadHistory();
  if (tab === 'bills') loadBills();
}
window.addEventListener('hashchange', () => { if (!$('#shell').hidden) route(); });
// вкладки переключаем через whenSettled — чтобы закрытие шторки не вернуло на прошлую вкладку
$$('#tabbar a').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  whenSettled(() => { location.hash = a.getAttribute('href'); });
}));

// ---------- камера на главной ----------
// Сервер отдаёт снимок не чаще раза в минуту на домофон (бережём домофоны), живое видео — по нажатию
let camBusy = false, camAt = 0;
async function camTick(force) {
  const d = door();
  if (!d || document.hidden || tab !== 'home' || $('#shell').hidden || viewerOn || callOn || camBusy) return;
  if (!force && Date.now() - camAt < 30e3) return;
  camBusy = true;
  try {
    const r = await api('GET', `doors/${d.id}/snapshot`, null, true);
    if (d.id !== door()?.id) return;
    setImg($('#camImg'), await r.blob());
    $('#camMsg').textContent = ''; camAt = Date.now();
  } catch { if (!$('#camImg').getAttribute('src')) $('#camMsg').textContent = 'Камера сейчас недоступна'; }
  finally { camBusy = false; }
}
$('#cam').onclick = () => openViewer();

// ---------- открыть дверь ----------
async function doOpen(d = door()) {
  if (!d) { toast('Нет доступных дверей', 'bad'); return false; }
  try {
    await api('POST', `doors/${d.id}/open`);
    haptic([20, 40, 20]);
    setTimeout(loadHistory, 2500);
    return true;
  } catch (e) { haptic(250); toast(e.message, 'bad'); return false; }
}
const openBtn = $('#openBtn');
function setOpenState(s) {
  openBtn.classList.remove('busy', 'done', 'fail');
  if (s !== 'idle') openBtn.classList.add(s);
  $('.open-label', openBtn).textContent = { idle: door()?.kind === 'gate' ? 'Открыть калитку' : 'Открыть дверь', busy: 'Открываю…', done: 'Открыто', fail: 'Не удалось' }[s];
  $('.open-ic use', openBtn).setAttribute('href', s === 'done' ? '#i-check' : '#i-lock');
}
openBtn.onclick = async () => {
  if (openBtn.classList.contains('busy')) return;
  haptic(8); setOpenState('busy');
  const ok = await doOpen();
  setOpenState(ok ? 'done' : 'fail');
  setTimeout(() => setOpenState('idle'), ok ? 3000 : 900);
};

// ---------- видео и разговор ----------
const video = $('#video'), snap = $('#snap');
let pc = null, mic = null, vgen = 0, talking = false, viewerOn = false, closeViewerFn = null, viewDoor = null;
const viewerState = (t) => { $('#viewerState').textContent = t; };

function openViewer(opts = {}) {
  if (viewerOn) { if (opts.talk && !talking) $('#talkBtn').click(); return; }
  viewDoor = (opts.doorId && doors.find((d) => d.id === opts.doorId)) || door();
  if (!viewDoor) return;
  viewerOn = true;
  $('#viewerTitle').textContent = viewDoor.name;
  $('#viewer').hidden = false; $('#viewerHint').hidden = true;
  talking = false;
  closeViewerFn = (fromPop) => {
    if (!viewerOn) return;
    viewerOn = false; stopStream(); talking = false;
    $('#viewer').hidden = true;
    if (!fromPop) popOverlay(closeViewerFn);
    camTick(true);
  };
  pushOverlay(closeViewerFn);
  if (opts.talk) { video.muted = false; if (startTalkCheck()) talking = true; }
  startStream();
}
const closeViewer = () => closeViewerFn?.();
$('#viewerClose').onclick = closeViewer;

function stopStream() {
  vgen++;
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (mic) { mic.getTracks().forEach((t) => t.stop()); mic = null; }
  video.srcObject = null;
  $('#viewerLive').hidden = true;
}
function updateCtl() {
  const snapMode = !features.video || video.hidden;
  $('#soundBtn').classList.toggle('on', !video.muted);
  $('#soundBtn use').setAttribute('href', video.muted ? '#i-mute' : '#i-sound');
  $('#talkBtn').classList.toggle('on', talking);
  $('#talkBtn').lastChild.textContent = talking ? 'Выключить' : 'Говорить';
  $('#soundBtn').disabled = $('#talkBtn').disabled = snapMode;
}
async function startStream() {
  stopStream();
  const my = vgen;
  if (!features.video) { video.hidden = true; updateCtl(); return startSnaps(my); }
  video.hidden = false; snap.hidden = true; updateCtl();
  viewerState(talking ? 'Включаю микрофон…' : 'Подключение…');
  try { await startWebRTC(my); }
  catch (e) {
    if (my !== vgen) return;
    if (talking) { talking = false; showHint(micError(e)); return startStream(); }
    viewerState('Видео недоступно — показываю снимки');
    video.hidden = true; updateCtl(); startSnaps(my);
  }
}
// Живое видео — 5 минут, потом пауза: долгие трансляции нагружают домофон
const VIDEO_LIMIT = 5 * 60e3;
async function startWebRTC(my) {
  const conn = new RTCPeerConnection();
  pc = conn;
  const stream = new MediaStream();
  conn.addTransceiver('video', { direction: 'recvonly' });
  if (talking) {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (my !== vgen) { mic.getTracks().forEach((t) => t.stop()); return; }
    conn.addTransceiver(mic.getAudioTracks()[0], { direction: 'sendrecv' });
  } else conn.addTransceiver('audio', { direction: 'recvonly' });
  conn.ontrack = (e) => { stream.addTrack(e.track); video.srcObject = stream; video.play().catch(() => {}); };
  conn.onconnectionstatechange = () => {
    if (my !== vgen) return;
    if (conn.connectionState === 'connected') {
      $('#viewerLive').hidden = false;
      viewerState(talking ? 'Микрофон включён — вас слышат у двери' : 'Видео в реальном времени');
      setTimeout(() => {
        if (my === vgen && viewerOn) { stopStream(); viewerState('Трансляция на паузе — нажмите «Говорить» или закройте и откройте снова'); }
      }, VIDEO_LIMIT);
    }
    if (conn.connectionState === 'failed' || conn.connectionState === 'disconnected') {
      $('#viewerLive').hidden = true; viewerState('Связь прервалась, переподключаюсь…');
      setTimeout(() => { if (my === vgen) startStream(); }, 2000);
    }
  };
  await conn.setLocalDescription(await conn.createOffer());
  await new Promise((r) => {
    if (conn.iceGatheringState === 'complete') return r();
    const t = setTimeout(r, 2500);
    conn.addEventListener('icegatheringstatechange', () => { if (conn.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
  });
  if (my !== vgen) return;
  // разговор — отдельный поток: канал разговора на домофоне открывается только по кнопке «Говорить»
  const ans = await api('POST', `doors/${viewDoor.id}/webrtc${talking ? '?talk=1' : ''}`, { type: 'offer', sdp: conn.localDescription.sdp });
  if (my !== vgen) return;
  await conn.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
  setTimeout(() => {
    if (my === vgen && conn.connectionState !== 'connected') {
      viewerState('Видео не подключилось — показываю снимки');
      stopStream(); video.hidden = true; updateCtl(); startSnaps(vgen);
    }
  }, 15000);
}
async function startSnaps(my) {
  video.hidden = true; snap.hidden = false;
  viewerState('Снимок с камеры (обновляется раз в минуту)');
  while (my === vgen && viewerOn) {
    try { const r = await api('GET', `doors/${viewDoor.id}/snapshot`, null, true); if (my !== vgen) return; setImg(snap, await r.blob()); }
    catch (e) { viewerState(e.message); }
    await new Promise((r) => setTimeout(r, 20000));
  }
}
function showHint(html) { $('#viewerHint').innerHTML = html; $('#viewerHint').hidden = false; }
function micError(e) {
  if (e.name === 'NotAllowedError' && /system/i.test(e.message)) return 'Микрофон запрещён в настройках телефона. Разрешите браузеру доступ к микрофону и попробуйте снова.';
  if (e.name === 'NotAllowedError') return 'Нет доступа к микрофону. Разрешите его для этого сайта и нажмите «Говорить» ещё раз.';
  if (e.name === 'NotFoundError') return 'Микрофон не найден.';
  if (e.name === 'NotReadableError') return 'Микрофон занят другим приложением (звонок, запись) — закройте его и попробуйте снова.';
  return 'Микрофон: ' + esc(e.message);
}
// говорить можно только по защищённому адресу (https) — иначе браузер не даст микрофон
function startTalkCheck() {
  if (window.isSecureContext && navigator.mediaDevices) return true;
  showHint('Чтобы говорить, откройте приложение по защищённому адресу (https).');
  return false;
}
$('#soundBtn').onclick = () => { video.muted = !video.muted; video.play().catch(() => {}); updateCtl(); };
$('#talkBtn').onclick = () => {
  if (!talking && !startTalkCheck()) return;
  $('#viewerHint').hidden = true;
  talking = !talking;
  if (talking) video.muted = false;
  haptic(10); startStream();
};
$('#viewerOpen').onclick = async (e) => {
  const b = e.currentTarget;
  if (b.disabled) return;
  b.disabled = true; haptic(8);
  const ok = await doOpen(viewDoor);
  b.disabled = false;
  if (ok) { b.classList.add('done'); viewerState('Дверь открыта'); setTimeout(() => b.classList.remove('done'), 2500); }
};
$('#shotBtn').onclick = async () => {
  try {
    const blob = await (await api('GET', `doors/${viewDoor.id}/snapshot`, null, true)).blob();
    const d = new Date(), name = `amanat-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.jpg`;
    const file = new File([blob], name, { type: 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }).catch(() => {}); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Снимок сохранён', 'ok');
  } catch (e) { toast(e.message, 'bad'); }
};

// ---------- входящий звонок (домофон своего подъезда) ----------
let callOn = false, ignoreRing = false, callFx = null, closeCallFn = null, callDoor = null;
let actx = null; // звук можно включить только после касания экрана
document.addEventListener('pointerdown', () => {
  try { if (!actx) actx = new AudioContext(); else if (actx.state === 'suspended') actx.resume(); } catch {}
}, { passive: true });
function ringTone() {
  if (!actx || actx.state !== 'running') return;
  const t = actx.currentTime;
  for (const [f, s] of [[880, 0], [660, 0.18], [880, 0.6], [660, 0.78]]) {
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = f; o.connect(g); g.connect(actx.destination);
    g.gain.setValueAtTime(0.12, t + s); g.gain.exponentialRampToValueAtTime(0.001, t + s + 0.16);
    o.start(t + s); o.stop(t + s + 0.17);
  }
}
async function pollCall() {
  if (document.hidden || $('#shell').hidden) return;
  try {
    const r = await api('GET', 'call');
    if (!r.ringing) ignoreRing = false;
    if (r.ringing && !callOn && !ignoreRing && !viewerOn) showCall(r.ringing);
    if (!r.ringing && callOn) hideCall();
  } catch {}
}
function showCall(d) {
  callOn = true; callDoor = d; closeSheet();
  $('#call').hidden = false;
  $('#callEntrance').textContent = d.name;
  $('#callImg').removeAttribute('src');
  $('#callOpen').classList.remove('done');
  $('#callOpen').lastChild.textContent = 'Открыть дверь';
  closeCallFn = (fromPop) => {
    if (!callOn) return;
    callOn = false; clearInterval(callFx); $('#call').hidden = true;
    if (!fromPop) popOverlay(closeCallFn);
  };
  pushOverlay(closeCallFn);
  api('GET', `doors/${d.id}/snapshot`, null, true).then(async (r) => { if (callOn) setImg($('#callImg'), await r.blob()); }).catch(() => {});
  const fx = () => { haptic([400, 200, 400]); ringTone(); };
  fx(); callFx = setInterval(fx, 2000);
}
const hideCall = () => closeCallFn?.();
$('#callOpen').onclick = async (e) => {
  const b = e.currentTarget;
  if (b.disabled || !callDoor) return;
  if (callDoor.test) { toast('Это тестовый звонок — дверь не открывается'); return; }
  b.disabled = true;
  const ok = await doOpen(doors.find((d) => d.id === callDoor.id) || callDoor);
  b.disabled = false;
  if (ok) {
    b.classList.add('done'); b.lastChild.textContent = 'Дверь открыта'; ignoreRing = true;
    // открыли, не разговаривая — звонок завершится у всех в квартире
    api('POST', `calls/${callDoor.callId}/hangup`, { opened: true }).catch(() => {});
    setTimeout(hideCall, 2000);
  }
};
// ответить: страница разговора соединится с домофоном через наш SIP-сервер (звонок адресный, в квартиру)
$('#callAnswer').onclick = () => {
  const c = callDoor;
  ignoreRing = true; hideCall();
  if (c?.callId) location.href = `${API}/app/call.html#call=${encodeURIComponent(c.callId)}&token=${token}`;
};
$('#callHangup').onclick = async () => {
  ignoreRing = true; hideCall();
  try { await api('POST', `calls/${callDoor?.callId}/hangup`); toast('Звонок отклонён'); } catch (e) { toast(e.message, 'bad'); }
};
$('#callLater').onclick = () => { ignoreRing = true; hideCall(); };

// ---------- история ----------
function histIcon(it) {
  const t = it.text.toLowerCase();
  const ic = /лиц|face/.test(t) ? 'i-face' : /карт|чип/.test(t) ? 'i-chip' : /pin|код/.test(t) ? 'i-pin' : 'i-door';
  const cls = !it.ok ? 'bad' : it.source === 'app' && !/откры/.test(t) ? 'neutral' : 'ok';
  return `<span class="row-ic ${cls}"><svg><use href="#${ic}"/></svg></span>`;
}
const histRow = (it) => `<li class="row">${histIcon(it)}<div class="grow"><b>${esc(it.text)}</b><span>${esc(it.door)}${it.source === 'app' ? ' · в приложении' : ''}</span></div><time>${hhmm(it.at)}</time></li>`;
function renderHistory(deviceError) {
  $('#recent').innerHTML = hist.length ? hist.slice(0, 3).map(histRow).join('') : '<li class="empty-row">Пока пусто — откройте дверь, и запись появится здесь</li>';
  const groups = [];
  for (const it of hist) {
    const label = dayLabel(it.at);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  $('#historyList').innerHTML = (deviceError ? '<p class="foot-note">Часть домофонов не ответила — проходы с них появятся позже.</p>' : '') +
    (groups.length ? groups.map((g) => `<p class="day">${esc(g.label)}</p><ul class="list">${g.items.map(histRow).join('')}</ul>`).join('')
      : '<p class="empty-row">За 30 дней записей нет</p>');
}
async function loadHistory() {
  try {
    const r = await api('GET', 'history', null, true);
    hist = await r.json();
    renderHistory(decodeURIComponent(r.headers.get('X-Device-Error') || ''));
  } catch (e) { if (!hist.length) $('#historyList').innerHTML = `<p class="empty-row">${esc(e.message)}</p>`; }
}

// ---------- счета ----------
let invoices = [], providers = [];
const invRow = (i) => `
  <li class="row ${i.status === 'unpaid' ? 'tap' : ''}" data-inv="${i.id}">
    <span class="row-ic ${i.status === 'paid' ? 'ok' : i.overdue ? 'bad' : ''}"><svg><use href="#i-bill"/></svg></span>
    <div class="grow"><b>${esc(i.title)}</b>
      <span class="${i.overdue && i.status === 'unpaid' ? 'overdue' : ''}">${esc([i.period, i.status === 'paid' && i.paidAt ? `оплачен ${dateRu(i.paidAt)}`
        : i.dueDate ? `${i.overdue ? 'просрочен, срок был' : 'оплатить до'} ${dateRu(i.dueDate)}` : '', i.status === 'cancelled' ? 'отменён' : ''].filter(Boolean).join(' · '))}</span></div>
    <span class="amount">${money(i.amount)}</span>
  </li>`;
async function loadBills() {
  try {
    [invoices, { providers }] = await Promise.all([api('GET', 'invoices'), api('GET', 'config')]);
    const unpaid = invoices.filter((i) => i.status === 'unpaid'), paid = invoices.filter((i) => i.status !== 'unpaid');
    const sum = unpaid.reduce((s, i) => s + i.amount, 0);
    $('#billsTotal').innerHTML = unpaid.length
      ? `<span class="muted">К оплате</span><span class="sum">${money(sum)}</span><span class="muted">${unpaid.length} ${unpaid.length === 1 ? 'счёт' : 'счёта'}</span>`
      : '<span class="muted">Всё оплачено</span><span class="sum">0 сом</span><span class="muted">Новые счета появятся здесь</span>';
    $('#unpaidTitle').hidden = !unpaid.length; $('#unpaidList').innerHTML = unpaid.map(invRow).join('');
    $('#paidTitle').hidden = !paid.length; $('#paidList').innerHTML = paid.map(invRow).join('');
  } catch (e) { $('#billsTotal').innerHTML = `<span class="muted">${esc(e.message)}</span>`; }
}
$('#unpaidList').addEventListener('click', (e) => {
  const li = e.target.closest('[data-inv]');
  const inv = li && invoices.find((i) => String(i.id) === li.dataset.inv);
  if (inv) paySheet(inv);
});
function paySheet(inv) {
  openSheet(`
    <h2>${esc(inv.title)}</h2>
    <p class="lead">${esc([inv.number && `Счёт № ${inv.number}`, inv.period].filter(Boolean).join(' · '))}</p>
    <div class="card total-card" style="margin:0 0 16px"><span class="muted">Сумма</span><span class="sum">${money(inv.amount)}</span></div>
    <p class="form-error"></p>
    <div class="stack">
      ${(providers.length ? providers : [{ id: 'demo', title: 'Оплатить' }]).map((p) => `<button class="btn primary block" data-pay="${esc(p.id)}">${esc(p.title)}</button>`).join('')}
      <button class="btn plain block" data-cancel>Отмена</button>
    </div>`, (el) => {
    $('[data-cancel]', el).onclick = closeSheet;
    $$('[data-pay]', el).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api('POST', `invoices/${inv.id}/pay`, { provider: b.dataset.pay });
        if (r.action?.url) {
          LS.set('amanat.payment', r.paymentId);
          location.href = r.action.url;      // страница оплаты банка; после оплаты вернёт сюда
        } else sheetError('Банк не вернул ссылку на оплату');
      } catch (e) { sheetError(e.message); b.disabled = false; }
    }));
  });
}
// вернулись со страницы оплаты — проверим, прошёл ли платёж
async function checkPayment() {
  const id = LS.get('amanat.payment');
  if (!id || !token) return;
  LS.del('amanat.payment');
  try {
    const s = await api('GET', `payments/${id}`);
    if (s.status === 'succeeded') { toast('Оплата прошла — спасибо!', 'ok'); haptic([20, 40, 20]); }
    else if (s.status === 'pending') toast('Платёж обрабатывается — статус обновится в течение пары минут');
    else toast('Оплата не прошла', 'bad');
    loadMe(); if (tab === 'bills') loadBills();
  } catch {}
}

// ---------- чипы ----------
$('#chipAdd').onclick = () => openSheet(`
  <h2>Добавить чип</h2>
  <p class="lead">Чип будет открывать двери вашего подъезда и калитки</p>
  <div class="stack">
    <button class="choice" data-k="tap"><span class="row-ic"><svg><use href="#i-chip"/></svg></span>
      <div class="grow"><b>Приложить к домофону</b><span>Вы у двери подъезда — поднесёте чип к считывателю</span></div><svg class="chev"><use href="#i-chevron"/></svg></button>
    <button class="choice" data-k="manual"><span class="row-ic"><svg><use href="#i-pin"/></svg></span>
      <div class="grow"><b>Ввести номер</b><span>Номер напечатан на карте или брелоке</span></div><svg class="chev"><use href="#i-chevron"/></svg></button>
  </div>`, (el) => {
  $('[data-k=tap]', el).onclick = captureStep;
  $('[data-k=manual]', el).onclick = manualStep;
});

function captureStep() {
  const d = mainDoor();
  if (!d) return sheetError('Нет домофона подъезда');
  let left = 25, active = true;
  sheetStep(`
    <h2>Поднесите чип</h2>
    <p class="lead">Приложите чип к считывателю домофона «${esc(d.name)}» и подержите секунду</p>
    <div class="reader"><div class="reader-ic"><svg><use href="#i-chip"/></svg></div></div>
    <p class="countdown" id="cd">Жду чип · ${left} с</p>
    <p class="form-error"></p>
    <div class="stack"><button class="btn plain block" data-cancel>Отмена</button></div>`, (el) => {
    $('[data-cancel]', el).onclick = () => { active = false; closeSheet(); };
  });
  const timer = setInterval(() => {
    const cd = $('#cd');
    if (!cd || !sheetClose) return clearInterval(timer);
    left = Math.max(0, left - 1); cd.textContent = left ? `Жду чип · ${left} с` : 'Проверяю…';
  }, 1000);
  api('POST', `doors/${d.id}/capture-card`).then((r) => {
    clearInterval(timer);
    if (!active || !sheetClose || !$('#cd')) return;
    haptic([20, 40, 20]);
    nameStep(r.cardNo, true);
  }, (e) => {
    clearInterval(timer);
    if (!active || !sheetClose || !$('#cd')) return;
    sheetStep(`<h2>Чип не считан</h2><p class="lead">${esc(e.message)}</p>
      <div class="stack"><button class="btn primary block" data-retry>Попробовать снова</button>
      <button class="btn plain block" data-cancel>Отмена</button></div>`, (el) => {
      $('[data-retry]', el).onclick = captureStep;
      $('[data-cancel]', el).onclick = closeSheet;
    });
  });
}
const SUGGEST = ['Ключи', 'Брелок', 'Карта', 'Запасной', 'Для гостей'];
function nameStep(cardNo, captured) {
  sheetStep(`
    <h2>${captured ? 'Чип считан' : 'Новый чип'}</h2>
    <p class="lead">№ ${esc(cardNo)}</p>
    <div class="stack">
      <label class="field"><span>Название</span><input name="label" maxlength="40" placeholder="Например: Брелок на ключах"></label>
      <div class="suggest">${SUGGEST.map((s) => `<button type="button">${esc(s)}</button>`).join('')}</div>
      <p class="form-error"></p>
      <button class="btn primary block" data-save>Сохранить</button>
    </div>`, (el) => {
    const inp = $('input', el);
    $$('.suggest button', el).forEach((b) => (b.onclick = () => { inp.value = b.textContent; }));
    $('[data-save]', el).onclick = (e) => saveChip(cardNo, inp.value.trim(), e.currentTarget);
  });
}
function manualStep() {
  sheetStep(`
    <h2>Ввести номер</h2>
    <p class="lead">Перепишите номер с карты или брелока</p>
    <div class="stack">
      <label class="field"><span>Номер чипа</span><input name="no" autocapitalize="characters" spellcheck="false" maxlength="32" placeholder="Например: 0012345678"></label>
      <label class="field"><span>Название</span><input name="label" maxlength="40" placeholder="Например: Брелок на ключах"></label>
      <p class="form-error"></p>
      <button class="btn primary block" data-save>Сохранить</button>
    </div>`, (el) => {
    $('[data-save]', el).onclick = (e) => {
      const no = $('[name=no]', el).value.replace(/\s/g, '');
      if (!/^[0-9A-Za-z]{1,32}$/.test(no)) return sheetError('Номер: только цифры и латинские буквы');
      saveChip(no, $('[name=label]', el).value.trim(), e.currentTarget);
    };
    setTimeout(() => $('[name=no]', el).focus(), 300);
  });
}
async function saveChip(cardNo, label, btn) {
  btn.disabled = true;
  try {
    me.keys = await api('POST', 'cards', { cardNo, label });
    haptic([20, 40, 20]); toast('Чип добавлен — записываю на домофоны подъезда и калитки', 'ok');
    closeSheet(); render(); setTimeout(loadHistory, 500);
  } catch (e) { sheetError(e.message); btn.disabled = false; }
}
$('#chipList').addEventListener('click', (e) => {
  const li = e.target.closest('[data-card]');
  const c = li && me?.keys?.cards.find((x) => x.cardNo === li.dataset.card);
  if (!c) return;
  openSheet(`
    <h2>${esc(c.label || 'Чип')}</h2>
    <p class="lead">№ ${esc(c.cardNo)}</p>
    <div class="stack">
      <label class="field"><span>Название</span><input name="label" maxlength="40" value="${esc(c.label)}" placeholder="Например: Брелок на ключах"></label>
      <p class="form-error"></p>
      <button class="btn primary block" data-save>Сохранить название</button>
      <button class="btn danger block" data-del>Удалить чип</button>
    </div>`, (el) => {
    $('[data-save]', el).onclick = async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { me.keys = await api('PUT', `cards/${encodeURIComponent(c.cardNo)}`, { label: $('input', el).value.trim() }); toast('Сохранено', 'ok'); closeSheet(); render(); }
      catch (err) { sheetError(err.message); b.disabled = false; }
    };
    let armed = false;
    $('[data-del]', el).onclick = async (ev) => {
      const b = ev.currentTarget;
      if (!armed) { armed = true; haptic(15); b.textContent = 'Нажмите ещё раз, чтобы удалить'; setTimeout(() => { armed = false; if (b.isConnected) b.textContent = 'Удалить чип'; }, 3000); return; }
      b.disabled = true;
      try { me.keys = await api('DELETE', `cards/${encodeURIComponent(c.cardNo)}`); toast('Чип удалён — он больше не откроет двери'); closeSheet(); render(); }
      catch (err) { sheetError(err.message); b.disabled = false; }
    };
  });
});

// ---------- Face ID ----------
async function toJpeg(blob, max = 800) {
  const img = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
}
const TIPS = ['Лицо анфас и крупно, как на паспорт', 'Хороший свет, без очков, маски и головного убора', 'В кадре только вы'];
function faceSheet() {
  openSheet(`
    <h2>Face ID</h2>
    <p class="lead">Домофоны вашего подъезда и калитки узнают вас и откроют дверь сами</p>
    <div class="face-guide"><div class="oval" id="faceOval"><svg><use href="#i-face"/></svg></div></div>
    <ul class="tips">${TIPS.map((t) => `<li><svg><use href="#i-check"/></svg>${esc(t)}</li>`).join('')}</ul>
    <p class="form-error"></p>
    <div class="stack" id="faceActions">
      <button class="btn primary block" data-selfie><svg><use href="#i-camera"/></svg>Сделать селфи</button>
      <button class="btn tinted block" data-gallery>Выбрать фото</button>
      <button class="btn plain block" data-door>Снять камерой домофона</button>
    </div>`, (el) => {
    $('[data-selfie]', el).onclick = () => $('#selfieInput').click();
    $('[data-gallery]', el).onclick = () => $('#galleryInput').click();
    $('[data-door]', el).onclick = async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Встаньте перед домофоном…';
      await new Promise((r) => setTimeout(r, 1500));
      try { facePreview(await (await api('GET', `doors/${mainDoor().id}/snapshot`, null, true)).blob()); }
      catch (err) { sheetError(err.message); b.disabled = false; b.textContent = 'Снять камерой домофона'; }
    };
  });
}
async function facePreview(file) {
  if (!sheetClose || !$('#faceOval')) return;
  let jpeg;
  try { jpeg = await toJpeg(file); } catch { return sheetError('Не получилось открыть фото, попробуйте другое'); }
  const oval = $('#faceOval');
  oval.innerHTML = '<img alt="Ваше фото">';
  setImg($('img', oval), jpeg);
  $('#faceActions').innerHTML = '<button class="btn primary block" data-up>Загрузить</button><button class="btn plain block" data-again>Переснять</button>';
  $('[data-again]').onclick = () => { closeSheet(); setTimeout(faceSheet, 50); };
  $('[data-up]').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Загружаю…'; sheetError('');
    try {
      me.keys = await api('PUT', 'face', jpeg);
      haptic([20, 40, 20]); toast('Face ID настроен — фото записывается на домофоны', 'ok'); closeSheet(); render(); setTimeout(loadHistory, 500);
    } catch (err) { sheetError(err.message); b.disabled = false; b.textContent = 'Загрузить'; }
  };
}
for (const id of ['#selfieInput', '#galleryInput']) {
  $(id).onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) facePreview(f); };
}
$('#faceSetup').onclick = faceSheet;
$('#faceOff').onclick = async () => {
  if (!(await confirmSheet('Отключить Face ID?', 'Домофоны перестанут узнавать ваше лицо. Чипы и код продолжат работать.', 'Отключить', true))) return;
  try { me.keys = await api('DELETE', 'face'); toast('Face ID отключён'); render(); } catch (e) { toast(e.message, 'bad'); }
};

// ---------- код на панели домофона ----------
$('#pinRow').onclick = () => openSheet(`
  <h2>Код для входа</h2>
  <p class="lead">Наберите его на домофоне, чтобы открыть дверь без ключа</p>
  <div class="stack">
    <label class="field"><span>Новый код</span><input name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" placeholder="от 4 до 8 цифр"></label>
    <label class="field"><span>Повторите код</span><input name="pin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
    <p class="hint">Не используйте простые коды вроде 1234 или год рождения.</p>
    <p class="form-error"></p>
    <button class="btn primary block" data-save>Сохранить код</button>
  </div>`, (el) => {
  $$('input', el).forEach((i) => i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, ''); }));
  $('[data-save]', el).onclick = async (e) => {
    const pin = $('[name=pin]', el).value, pin2 = $('[name=pin2]', el).value;
    if (!/^\d{4,8}$/.test(pin)) return sheetError('Код — от 4 до 8 цифр');
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) return sheetError('Слишком простой код — его легко угадать');
    if (pin !== pin2) return sheetError('Коды не совпадают');
    const b = e.currentTarget; b.disabled = true;
    try { me.keys = await api('PUT', 'pin', { pin }); haptic([20, 40, 20]); toast('Код сохранён — записываю на домофоны', 'ok'); closeSheet(); render(); }
    catch (err) { sheetError(err.message); b.disabled = false; }
  };
  setTimeout(() => $('[name=pin]', el).focus(), 300);
});

// ---------- пароль приложения ----------
function passwordSheet(current = '', first = false) {
  openSheet(`
    <h2>${first ? 'Придумайте пароль' : 'Сменить пароль'}</h2>
    <p class="lead">${first ? 'Вы вошли по коду из управляющей компании. Задайте свой пароль — дальше входите по телефону и паролю.' : 'Пароль для входа в приложение'}</p>
    <div class="stack">
      ${current ? '' : '<label class="field"><span>Текущий пароль или код</span><input name="current" type="password" autocomplete="current-password"></label>'}
      <label class="field"><span>Новый пароль</span><input name="next" type="password" autocomplete="new-password" placeholder="минимум 6 символов"></label>
      <p class="form-error"></p>
      <button class="btn primary block" data-save>Сохранить</button>
      ${first ? '<button class="btn plain block" data-skip>Позже</button>' : ''}
    </div>`, (el) => {
    const skip = $('[data-skip]', el);
    if (skip) skip.onclick = closeSheet;
    $('[data-save]', el).onclick = async (e) => {
      const next = $('[name=next]', el).value, cur = current || $('[name=current]', el).value;
      if (next.length < 6) return sheetError('Пароль — минимум 6 символов');
      const b = e.currentTarget; b.disabled = true;
      try { await api('POST', 'password', { current: cur, next }); toast('Пароль сохранён', 'ok'); closeSheet(); }
      catch (err) { sheetError(err.message); b.disabled = false; }
    };
  });
}

// ---------- профиль и установка ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => { $('#installBanner').hidden = true; LS.set('installHidden', '1'); });

function installSheet() {
  const how = installPrompt ? '<button class="btn primary block" data-install>Установить</button>'
    : isIOS ? '<ol class="steps"><li>Нажмите <b>«Поделиться»</b> внизу экрана Safari</li><li>Выберите <b>«На экран „Домой“»</b></li><li>Нажмите <b>«Добавить»</b></li></ol>'
      : '<ol class="steps"><li>Откройте меню браузера <b>⋮</b></li><li>Выберите <b>«Установить приложение»</b> или <b>«Добавить на главный экран»</b></li></ol>';
  openSheet(`<h2>На главный экран</h2><p class="lead">Значок Amanat появится рядом с другими приложениями — дверь открывается в одно касание</p>
    <div class="stack">${how}<button class="btn plain block" data-close>Готово</button></div>`, (el) => {
    $('[data-close]', el).onclick = closeSheet;
    const b = $('[data-install]', el);
    if (b) b.onclick = async () => { installPrompt.prompt(); await installPrompt.userChoice.catch(() => {}); installPrompt = null; closeSheet(); };
  });
}
$('#installBanner').onclick = (e) => { if (!e.target.closest('#installClose')) installSheet(); };
$('#installClose').onclick = () => { $('#installBanner').hidden = true; LS.set('installHidden', '1'); };

$('#profileBtn').onclick = () => {
  if (!me) return;
  const r = me.resident;
  openSheet(`
    <div class="profile-head"><div class="avatar">${esc(initials(r.name))}</div><h2>${esc(r.name || 'Житель')}</h2>
      <p class="muted">${esc([`Подъезд ${r.entrance}`, r.apartment && `кв. ${r.apartment}`].filter(Boolean).join(' · '))}</p></div>
    <ul class="list">
      <li class="row"><span class="row-ic neutral"><svg><use href="#i-phone"/></svg></span><div class="grow"><b>${esc(fmtPhone(r.phone))}</b><span>Телефон для входа</span></div></li>
      <li class="row tap" data-pass><span class="row-ic"><svg><use href="#i-lock"/></svg></span><div class="grow"><b>Сменить пароль</b><span>Пароль для входа в приложение</span></div><svg class="chev"><use href="#i-chevron"/></svg></li>
      ${isStandalone() ? '' : '<li class="row tap" data-install><span class="row-ic"><svg><use href="#i-share"/></svg></span><div class="grow"><b>Установить на главный экран</b><span>Открывать как приложение</span></div><svg class="chev"><use href="#i-chevron"/></svg></li>'}
    </ul>
    <p class="foot-note">Забыли пароль или сменили телефон — попросите управляющую компанию выдать новый код входа.</p>
    <div class="stack" style="margin-top:20px">
      <button class="btn danger block" data-logout>Выйти</button>
      <button class="btn plain block danger-text" data-delete>Удалить аккаунт</button>
      <a class="btn plain block" href="${esc(API)}/privacy.html" target="_blank" rel="noopener">Политика конфиденциальности</a>
    </div>`, (el) => {
    $('[data-pass]', el).onclick = () => { closeSheet(); setTimeout(() => passwordSheet(), 50); };
    const inst = $('[data-install]', el);
    if (inst) inst.onclick = () => { closeSheet(); setTimeout(installSheet, 50); };
    $('[data-logout]', el).onclick = async () => { await api('POST', 'logout').catch(() => {}); logoutLocal(); };
    $('[data-delete]', el).onclick = () => { closeSheet(); setTimeout(deleteAccountSheet, 50); };
  });
};

// Удаление аккаунта — обязательное требование App Store и Google Play
function deleteAccountSheet() {
  openSheet(`
    <h2>Удалить аккаунт?</h2>
    <p class="lead">Удалятся вход в приложение, пароль, названия чипов и история в приложении. Войти снова можно будет только по новому коду из управляющей компании.</p>
    <ul class="list">
      <li class="row"><label class="grow" style="flex-direction:row;align-items:center;gap:12px;display:flex">
        <input type="checkbox" data-face style="width:22px;height:22px;min-height:0;box-shadow:none"> <span style="color:var(--ink);white-space:normal">Также удалить моё лицо (Face ID) с домофонов</span></label></li>
    </ul>
    <p class="hint" style="margin:10px 0 16px">Чипы и код на домофоне остаются: это ключи от подъезда, ими управляет управляющая компания.</p>
    <p class="form-error"></p>
    <div class="stack">
      <button class="btn danger block" data-del>Удалить аккаунт</button>
      <button class="btn plain block" data-cancel>Отмена</button>
    </div>`, (el) => {
    $('[data-cancel]', el).onclick = closeSheet;
    let armed = false;
    $('[data-del]', el).onclick = async (e) => {
      const b = e.currentTarget;
      if (!armed) { armed = true; haptic(15); b.textContent = 'Нажмите ещё раз — удалить навсегда'; return; }
      b.disabled = true;
      try { await api('DELETE', 'account', { face: $('[data-face]', el).checked }); toast('Аккаунт удалён'); logoutLocal(); }
      catch (err) { sheetError(err.message); b.disabled = false; }
    };
  });
}

// ---------- фоновые обновления: только пока приложение на экране ----------
let loops = [];
function startLoops() {
  stopLoops();
  loops = [setInterval(camTick, 10e3), setInterval(pollCall, 5000)];
  camTick(true); pollCall();
}
function stopLoops() { loops.forEach(clearInterval); loops = []; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('#shell').hidden) return;
  loadMe(); camTick(); pollCall(); checkPayment();
  if (tab === 'history') loadHistory();
  if (tab === 'bills') loadBills();
});

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- старт ----------
if (token) { enterApp(); checkPayment(); } else showAuth();
