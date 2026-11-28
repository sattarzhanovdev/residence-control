'use strict';
// Приложение жителя: дверь, камера и разговор, звонки, Face ID, чипы, код и история.
// Житель видит только свой подъезд — сервер сам ограничивает все запросы его домофоном и его записью.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
// В мобильном приложении (Capacitor) страница лежит внутри приложения, а API — на сервере из config.js
const API = String(window.APP_CONFIG?.apiBase || '').replace(/\/$/, '');
const Cap = window.Capacitor;
const NATIVE = !!Cap?.isNativePlatform?.();
const PLATFORM = NATIVE ? Cap.getPlatform() : 'web';
const plugin = (name) => (NATIVE ? Cap.Plugins?.[name] || null : null);

// Вибрация: на iPhone в браузере её нет, в приложении — системная «тактильная отдача»
function haptic(p) {
  const H = plugin('Haptics');
  if (H) {
    try {
      if (Array.isArray(p) && p[0] >= 300) H.vibrate({ duration: 700 });
      else if (Array.isArray(p)) H.notification({ type: 'SUCCESS' });
      else if (p >= 200) H.notification({ type: 'ERROR' });
      else H.impact({ style: p > 12 ? 'MEDIUM' : 'LIGHT' });
    } catch {}
    return;
  }
  try { navigator.vibrate?.(p); } catch {}
}
const isStandalone = () => NATIVE || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let token = LS.get('residentToken') || '';
let me = null;
try { me = JSON.parse(LS.get('residentMe') || 'null'); } catch {}
let tab = 'home';
let hist = [];

// ---------- сеть ----------
async function api(method, url, body, raw) {
  const opts = { method, headers: { 'X-Resident': token } };
  if (body instanceof Blob) { opts.headers['Content-Type'] = 'image/jpeg'; opts.body = body; }
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(`${API}/api/r/${url}`, opts); } catch { throw new Error('Нет связи с сервером. Проверьте интернет.'); }
  if (raw && r.ok) return r;
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && !/^(login|activate)$/.test(url)) { logoutLocal(); throw new Error('Войдите снова'); }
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
function fmtPhone(d) {
  d = String(d || '').replace(/\D/g, '');
  if (!d) return '';
  const p = [d.slice(0, 1), d.slice(1, 4), d.slice(4, 7), d.slice(7, 9), d.slice(9, 11)].filter(Boolean);
  return '+' + p.join(' ');
}
function phoneMask(input) {
  input.addEventListener('input', (e) => {
    if (e.inputType && e.inputType.startsWith('delete')) return; // не мешаем стирать
    let d = input.value.replace(/\D/g, '');
    if (d[0] === '8') d = '7' + d.slice(1);
    if (d && d[0] !== '7') d = '7' + d;
    input.value = fmtPhone(d.slice(0, 11));
  });
}
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function dayLabel(t) {
  const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
const initials = (name) => (String(name || '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '•').toUpperCase();
const maskNo = (no) => (String(no).length > 6 ? `•••• ${String(no).slice(-4)}` : String(no));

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
// внутри шторки можно менять шаги, не закрывая её
const sheetStep = (html, mount) => { $('#sheetBody').innerHTML = html; $('#sheet').scrollTop = 0; mount?.($('#sheetBody')); };
const sheetError = (msg) => { const p = $('#sheetBody .form-error'); if (p) p.textContent = msg; else toast(msg, 'bad'); };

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
function showAuth(mode) {
  stopLoops();
  $('#shell').hidden = true; $('#auth').hidden = false;
  setAuthMode(mode);
}
function setAuthMode(mode) {
  $('#loginForm').hidden = mode !== 'login';
  $('#activateForm').hidden = mode !== 'activate';
  $('#authSub').textContent = mode === 'activate' ? 'Подключение по приглашению' : 'Вход для жителей';
  $$('.form-error', $('#auth')).forEach((p) => (p.textContent = ''));
}
$$('[data-auth]').forEach((b) => (b.onclick = () => {
  if (b.dataset.auth === 'login' && token) return enterApp();
  setAuthMode(b.dataset.auth);
}));
$$('input[type=tel]').forEach(phoneMask);
$('#activateForm').elements.code.addEventListener('input', (e) => {
  const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  e.target.value = v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
});

async function authSubmit(form, url, check) {
  const f = form.elements, err = $('.form-error', form), btn = $('button[type=submit]', form);
  const body = Object.fromEntries(new FormData(form));
  const problem = check(body);
  if (problem) { err.textContent = problem; return; }
  btn.disabled = true; err.textContent = '';
  try {
    const d = await api('POST', url, body);
    token = d.token; LS.set('residentToken', token);
    form.reset(); f.password.blur();
    enterApp();
  } catch (e) { err.textContent = e.message; haptic(200); }
  btn.disabled = false;
}
$('#loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  authSubmit(e.target, 'login', (b) => (b.phone.replace(/\D/g, '').length < 11 ? 'Введите номер телефона полностью'
    : !b.password ? 'Введите пароль' : ''));
});
$('#activateForm').addEventListener('submit', (e) => {
  e.preventDefault();
  authSubmit(e.target, 'activate', (b) => (b.code.replace(/\W/g, '').length !== 8 ? 'Код состоит из 8 символов, например K7P2-9XQM'
    : b.phone.replace(/\D/g, '').length < 11 ? 'Введите номер телефона полностью'
      : b.password.length < 6 ? 'Пароль — минимум 6 символов' : ''));
});

function logoutLocal() {
  token = ''; me = null; hist = [];
  LS.del('residentToken'); LS.del('residentMe');
  closeViewer(); hideCall(); closeSheet();
  showAuth('login');
}

// ---------- основное ----------
function enterApp() {
  $('#auth').hidden = true; $('#shell').hidden = false;
  if (me) render();
  if (!/^#(home|keys|history)$/.test(location.hash)) history.replaceState(null, '', '#home');
  route();
  loadMe(); loadHistory();
  startLoops();
  $('#installBanner').hidden = isStandalone() || !!LS.get('installHidden');
  if (NATIVE) {
    setupPush(false).then((s) => { if (s === 'prompt' && !LS.get('pushAsked')) setTimeout(pushSheet, 1200); });
  }
}

function setOnline(on, msg) {
  const st = $('#homeStatus');
  $('.dot', st).className = 'dot ' + (on ? 'on' : 'off');
  $('span:last-child', st).textContent = on ? 'На связи' : 'Нет связи';
  $('#offline').hidden = on;
  if (!on) $('#offline').textContent = msg || 'Нет связи с домофоном — показываю последние данные';
}

async function loadMe() {
  try {
    me = await api('GET', 'me');
    LS.set('residentMe', JSON.stringify(me));
    setOnline(true); render();
  } catch (e) {
    if (e.status === 410) setOnline(false, e.message);
    else setOnline(false, me ? 'Нет связи с домофоном — показываю последние данные' : e.message);
  }
}

function render() {
  if (!me) return;
  $('#entrance').textContent = me.entrance;
  $('#viewerTitle').textContent = me.entrance;
  $('#callEntrance').textContent = me.entrance;
  $('#profileBtn').textContent = initials(me.name);
  const n = me.cards.length;
  const tf = $('#tileFace'); tf.textContent = me.face ? 'Включён' : 'Не настроен'; tf.classList.toggle('ok', me.face);
  const tc = $('#tileChips'); tc.textContent = n ? `${n} шт.` : 'Нет'; tc.classList.toggle('ok', n > 0);
  const tp = $('#tilePin'); tp.textContent = me.hasPin ? 'Задан' : 'Не задан'; tp.classList.toggle('ok', me.hasPin);

  // ключи
  $('#faceIc').classList.toggle('on', me.face);
  $('#faceTitle').textContent = me.face ? 'Face ID включён' : 'Face ID не настроен';
  $('#faceText').textContent = me.face ? 'Дверь откроется, когда домофон узнает ваше лицо.' : 'Подойдите к двери — она откроется сама, без ключа и телефона.';
  $('#faceSetup').textContent = me.face ? 'Переснять' : 'Настроить';
  $('#faceOff').hidden = !me.face;
  $('#chipsTitle').textContent = `Чипы и брелоки · ${n} из ${me.maxCards}`;
  $('#chipList').innerHTML = n ? me.cards.map((c) => `
    <li class="row tap" data-card="${esc(c.cardNo)}">
      <span class="row-ic"><svg><use href="#i-chip"/></svg></span>
      <div class="grow"><b>${esc(c.label || 'Чип')}</b><span>${esc(maskNo(c.cardNo))}</span></div>
      <svg class="chev"><use href="#i-chevron"/></svg>
    </li>`).join('') : '<li class="empty-row">Чипов пока нет</li>';
  $('#chipAdd').disabled = n >= me.maxCards;
  $('#pinText').textContent = me.hasPin ? 'Задан · нажмите, чтобы изменить' : 'Не задан';
  const forever = !me.end || me.end.startsWith('2037');
  $('#accessNote').textContent = [me.room !== '' && `Квартира ${me.room}`, me.floor !== '' && `этаж ${me.floor}`,
    !me.enabled ? 'доступ приостановлен администратором' : forever ? 'доступ бессрочный' : `доступ до ${new Date(me.end).toLocaleDateString('ru-RU')}`]
    .filter(Boolean).join(' · ');
}

// ---------- вкладки ----------
function route() {
  const t = location.hash.slice(1);
  tab = ['home', 'keys', 'history'].includes(t) ? t : 'home';
  for (const v of $$('.view')) v.hidden = v.id !== `view-${tab}`;
  for (const a of $$('#tabbar a')) a.classList.toggle('active', a.dataset.tab === tab);
  window.scrollTo(0, 0);
  if (tab === 'home') camTick();
  if (tab === 'history') loadHistory();
}
window.addEventListener('hashchange', () => { if (!$('#shell').hidden) route(); });
// вкладки переключаем через whenSettled — чтобы закрытие шторки не вернуло на прошлую вкладку
$$('#tabbar a').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  whenSettled(() => { location.hash = a.getAttribute('href'); });
}));

// ---------- камера на главной ----------
let camBusy = false;
async function camTick() {
  if (document.hidden || tab !== 'home' || $('#shell').hidden || viewerOn || callOn || camBusy) return;
  camBusy = true;
  try {
    const r = await api('GET', 'snapshot', null, true);
    setImg($('#camImg'), await r.blob());
    $('#camMsg').textContent = '';
  } catch { if (!$('#camImg').getAttribute('src')) $('#camMsg').textContent = 'Камера сейчас недоступна'; }
  camBusy = false;
}
$('#cam').onclick = () => openViewer();

// ---------- открыть дверь ----------
async function doOpen() {
  try {
    await api('POST', 'open');
    haptic([20, 40, 20]);
    setTimeout(loadHistory, 2500);
    return true;
  } catch (e) { haptic(250); toast(e.message, 'bad'); return false; }
}
const openBtn = $('#openBtn');
function setOpenState(s) {
  openBtn.classList.remove('busy', 'done', 'fail');
  if (s !== 'idle') openBtn.classList.add(s);
  $('.open-label', openBtn).textContent = { idle: 'Открыть дверь', busy: 'Открываю…', done: 'Открыто', fail: 'Не удалось' }[s];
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
let pc = null, mic = null, vgen = 0, talking = false, viewerOn = false, closeViewerFn = null;
const viewerState = (t) => { $('#viewerState').textContent = t; };

function openViewer(opts = {}) {
  if (viewerOn) { if (opts.talk && !talking) $('#talkBtn').click(); return; }
  viewerOn = true;
  $('#viewer').hidden = false; $('#viewerHint').hidden = true;
  talking = false;
  closeViewerFn = (fromPop) => {
    if (!viewerOn) return;
    viewerOn = false; stopStream(); talking = false;
    $('#viewer').hidden = true;
    if (!fromPop) popOverlay(closeViewerFn);
    camTick();
  };
  pushOverlay(closeViewerFn);
  if (opts.talk) { video.muted = false; if (!startTalkCheck()) return startStream(); talking = true; }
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
  const snapMode = !me?.video || video.hidden;
  $('#soundBtn').classList.toggle('on', !video.muted);
  $('#soundBtn use').setAttribute('href', video.muted ? '#i-mute' : '#i-sound');
  $('#talkBtn').classList.toggle('on', talking);
  $('#talkBtn').lastChild.textContent = talking ? 'Выключить' : 'Говорить';
  $('#soundBtn').disabled = $('#talkBtn').disabled = snapMode;
}
async function startStream() {
  stopStream();
  const my = vgen;
  if (!me?.video) { updateCtl(); return startSnaps(my); }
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
  const ans = await api('POST', 'webrtc', { type: 'offer', sdp: conn.localDescription.sdp });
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
  if (!me?.video) viewerState('Снимки каждую секунду');
  while (my === vgen && viewerOn) {
    try { const r = await api('GET', 'snapshot', null, true); if (my !== vgen) return; setImg(snap, await r.blob()); }
    catch (e) { viewerState(e.message); }
    await new Promise((r) => setTimeout(r, 1000));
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
  const url = me?.httpsPort ? `https://${location.hostname}:${me.httpsPort}/app/` : '';
  showHint(url ? `Чтобы говорить, откройте приложение по защищённому адресу: <a href="${esc(url)}">${esc(url)}</a>`
    : 'Чтобы говорить, приложение нужно открыть по защищённому адресу (https).');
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
  const ok = await doOpen();
  b.disabled = false;
  if (ok) { b.classList.add('done'); viewerState('Дверь открыта'); setTimeout(() => b.classList.remove('done'), 2500); }
};
$('#shotBtn').onclick = async () => {
  try {
    const blob = await (await api('GET', 'snapshot', null, true)).blob();
    const d = new Date(), name = `домофон-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.jpg`;
    const file = new File([blob], name, { type: 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }).catch(() => {}); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Снимок сохранён', 'ok');
  } catch (e) { toast(e.message, 'bad'); }
};

// ---------- входящий звонок ----------
let callOn = false, ignoreRing = false, callFx = null, closeCallFn = null;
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
    const ringing = r.status === 'ring';
    if (!ringing) ignoreRing = false;
    if (ringing && !callOn && !ignoreRing && !viewerOn) showCall();
    if (!ringing && callOn) hideCall();
  } catch {}
}
function showCall() {
  callOn = true; closeSheet();
  $('#call').hidden = false;
  $('#callOpen').classList.remove('done');
  $('#callOpen').lastChild.textContent = 'Открыть дверь';
  closeCallFn = (fromPop) => {
    if (!callOn) return;
    callOn = false; clearInterval(callFx); $('#call').hidden = true;
    if (!fromPop) popOverlay(closeCallFn);
  };
  pushOverlay(closeCallFn);
  const fx = async () => {
    haptic([400, 200, 400]); ringTone();
    try { const r = await api('GET', 'snapshot', null, true); if (callOn) setImg($('#callImg'), await r.blob()); } catch {}
  };
  fx(); callFx = setInterval(fx, 2000);
}
const hideCall = () => closeCallFn?.();
$('#callOpen').onclick = async (e) => {
  const b = e.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  const ok = await doOpen();
  b.disabled = false;
  if (ok) { b.classList.add('done'); b.lastChild.textContent = 'Дверь открыта'; ignoreRing = true; setTimeout(hideCall, 2000); }
};
$('#callAnswer').onclick = async () => {
  api('POST', 'call', { cmd: 'answer' }).catch(() => {});
  ignoreRing = true; hideCall();
  openViewer({ talk: true });
};
$('#callHangup').onclick = async () => {
  ignoreRing = true; hideCall();
  try { await api('POST', 'call', { cmd: 'hangUp' }); toast('Звонок сброшен'); } catch (e) { toast(e.message, 'bad'); }
};
$('#callLater').onclick = () => { ignoreRing = true; hideCall(); };

// ---------- история ----------
function histIcon(it) {
  const t = it.text.toLowerCase();
  const ic = /лиц|face/.test(t) ? 'i-face' : /карт|чип/.test(t) ? 'i-chip' : /pin|код/.test(t) ? 'i-pin' : 'i-door';
  const cls = /не распознан|неверн|без доступа|просроч|неизвестн/.test(t) ? 'bad' : it.ok ? 'ok' : 'neutral';
  return `<span class="row-ic ${cls}"><svg><use href="#${ic}"/></svg></span>`;
}
const histRow = (it) => `<li class="row">${histIcon(it)}<div class="grow"><b>${esc(it.text)}</b><span>${it.source === 'app' ? 'В приложении' : 'На домофоне'}</span></div><time>${hhmm(it.t)}</time></li>`;
function renderHistory(deviceError) {
  $('#recent').innerHTML = hist.length ? hist.slice(0, 3).map(histRow).join('') : '<li class="empty-row">Пока пусто — откройте дверь, и запись появится здесь</li>';
  const groups = [];
  for (const it of hist) {
    const label = dayLabel(it.t);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  $('#historyList').innerHTML = (deviceError ? `<p class="foot-note">Домофон не ответил — показаны только действия в приложении.</p>` : '') +
    (groups.length ? groups.map((g) => `<p class="day">${esc(g.label)}</p><ul class="list">${g.items.map(histRow).join('')}</ul>`).join('')
      : '<p class="empty-row">За 30 дней записей нет</p>');
}
async function loadHistory() {
  try { const r = await api('GET', 'history'); hist = r.items; renderHistory(r.deviceError); }
  catch (e) { if (!hist.length) $('#historyList').innerHTML = `<p class="empty-row">${esc(e.message)}</p>`; }
}

// ---------- чипы ----------
$('#chipAdd').onclick = () => openSheet(`
  <h2>Добавить чип</h2>
  <p class="lead">Чип или брелок будет открывать дверь вашего подъезда</p>
  <div class="stack">
    <button class="choice" data-k="tap"><span class="row-ic"><svg><use href="#i-chip"/></svg></span>
      <div class="grow"><b>Приложить к домофону</b><span>Вы у двери — поднесёте чип к считывателю</span></div><svg class="chev"><use href="#i-chevron"/></svg></button>
    <button class="choice" data-k="manual"><span class="row-ic"><svg><use href="#i-pin"/></svg></span>
      <div class="grow"><b>Ввести номер</b><span>Номер напечатан на карте или брелоке</span></div><svg class="chev"><use href="#i-chevron"/></svg></button>
  </div>`, (el) => {
  $('[data-k=tap]', el).onclick = captureStep;
  $('[data-k=manual]', el).onclick = manualStep;
});

function captureStep() {
  let left = 25, active = true;
  sheetStep(`
    <h2>Поднесите чип</h2>
    <p class="lead">Приложите чип или брелок к считывателю домофона и подержите секунду</p>
    <div class="reader"><div class="reader-ic"><svg><use href="#i-chip"/></svg></div></div>
    <p class="countdown" id="cd">Жду чип · ${left} с</p>
    <p class="form-error"></p>
    <div class="stack"><button class="btn plain block" data-cancel>Отмена</button></div>`, (el) => {
    $('[data-cancel]', el).onclick = () => { active = false; closeSheet(); };
  });
  const body = $('#sheetBody');
  const timer = setInterval(() => {
    const cd = $('#cd', body);
    if (!cd || $('#sheetBody') !== body || !sheetClose) return clearInterval(timer);
    left = Math.max(0, left - 1); cd.textContent = left ? `Жду чип · ${left} с` : 'Проверяю…';
  }, 1000);
  api('POST', 'capture-card').then((r) => {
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
      <label class="field"><span>Номер чипа</span><input name="no" inputmode="text" autocapitalize="characters" spellcheck="false" maxlength="32" placeholder="Например: 0012345678"></label>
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
    await api('POST', 'cards', { cardNo, label });
    haptic([20, 40, 20]); toast('Чип добавлен — можно пользоваться', 'ok');
    closeSheet(); loadMe(); setTimeout(loadHistory, 500);
  } catch (e) { sheetError(e.message); btn.disabled = false; }
}
$('#chipList').addEventListener('click', (e) => {
  const li = e.target.closest('[data-card]');
  if (!li) return;
  const c = me.cards.find((x) => x.cardNo === li.dataset.card);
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
      try { await api('PUT', `cards/${encodeURIComponent(c.cardNo)}`, { label: $('input', el).value.trim() }); toast('Сохранено', 'ok'); closeSheet(); loadMe(); }
      catch (err) { sheetError(err.message); b.disabled = false; }
    };
    let armed = false;
    $('[data-del]', el).onclick = async (ev) => {
      const b = ev.currentTarget;
      if (!armed) { armed = true; haptic(15); b.textContent = 'Нажмите ещё раз, чтобы удалить'; setTimeout(() => { armed = false; if (b.isConnected) b.textContent = 'Удалить чип'; }, 3000); return; }
      b.disabled = true;
      try { await api('DELETE', `cards/${encodeURIComponent(c.cardNo)}`); toast('Чип удалён — он больше не откроет дверь'); closeSheet(); loadMe(); }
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
    <p class="lead">Домофон узнает вас и откроет дверь сам</p>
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
      try { facePreview(await (await api('GET', 'snapshot', null, true)).blob()); }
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
  $('#faceActions').innerHTML = `<button class="btn primary block" data-up>Загрузить в домофон</button><button class="btn plain block" data-again>Переснять</button>`;
  $('[data-again]').onclick = () => { closeSheet(); faceSheet(); };
  $('[data-up]').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Загружаю…'; sheetError('');
    try {
      await api('PUT', 'face', jpeg);
      haptic([20, 40, 20]); toast('Face ID настроен', 'ok'); closeSheet(); loadMe(); setTimeout(loadHistory, 500);
    } catch (err) { sheetError(err.message); b.disabled = false; b.textContent = 'Загрузить в домофон'; }
  };
}
for (const id of ['#selfieInput', '#galleryInput']) {
  $(id).onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) facePreview(f); };
}
$('#faceSetup').onclick = faceSheet;
$('#faceOff').onclick = async () => {
  if (!(await confirmSheet('Отключить Face ID?', 'Домофон перестанет узнавать ваше лицо. Чипы и код продолжат работать.', 'Отключить', true))) return;
  try { await api('DELETE', 'face'); toast('Face ID отключён'); loadMe(); } catch (e) { toast(e.message, 'bad'); }
};

// ---------- код на домофоне ----------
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
    try { await api('PUT', 'pin', { pin }); haptic([20, 40, 20]); toast('Код сохранён', 'ok'); closeSheet(); loadMe(); }
    catch (err) { sheetError(err.message); b.disabled = false; }
  };
  setTimeout(() => $('[name=pin]', el).focus(), 300);
});

// ---------- профиль и установка ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => { $('#installBanner').hidden = true; LS.set('installHidden', '1'); });

function installSheet() {
  const how = installPrompt ? '<button class="btn primary block" data-install>Установить</button>'
    : isIOS ? `<ol class="steps"><li>Нажмите <b>«Поделиться»</b> внизу экрана Safari</li><li>Выберите <b>«На экран „Домой“»</b></li><li>Нажмите <b>«Добавить»</b></li></ol>`
      : `<ol class="steps"><li>Откройте меню браузера <b>⋮</b></li><li>Выберите <b>«Установить приложение»</b> или <b>«Добавить на главный экран»</b></li></ol>`;
  openSheet(`<h2>На главный экран</h2><p class="lead">Значок «Домофон» появится рядом с другими приложениями — дверь открывается в одно касание</p>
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
  openSheet(`
    <div class="profile-head"><div class="avatar">${esc(initials(me.name))}</div><h2>${esc(me.name || 'Житель')}</h2>
      <p class="muted">${esc([me.entrance, me.room !== '' && `кв. ${me.room}`].filter(Boolean).join(' · '))}</p></div>
    <ul class="list">
      <li class="row"><span class="row-ic neutral"><svg><use href="#i-phone"/></svg></span><div class="grow"><b>${esc(fmtPhone(me.phone))}</b><span>Телефон для входа</span></div></li>
      ${isStandalone() ? '' : '<li class="row tap" data-install><span class="row-ic"><svg><use href="#i-share"/></svg></span><div class="grow"><b>Установить на главный экран</b><span>Открывать как приложение</span></div><svg class="chev"><use href="#i-chevron"/></svg></li>'}
      ${NATIVE ? '<li class="row tap" data-push><span class="row-ic"><svg><use href="#i-phone"/></svg></span><div class="grow"><b>Уведомления о звонках</b><span id="pushState">Проверяю…</span></div><svg class="chev"><use href="#i-chevron"/></svg></li>' : ''}
    </ul>
    <p class="foot-note">Забыли пароль или сменили телефон — попросите администратора прислать новое приглашение.</p>
    <div class="stack" style="margin-top:20px">
      <button class="btn danger block" data-logout>Выйти</button>
      <button class="btn plain block danger-text" data-delete>Удалить аккаунт</button>
      <a class="btn plain block" href="${esc(API)}/privacy.html" target="_blank" rel="noopener">Политика конфиденциальности</a>
    </div>`, (el) => {
    const inst = $('[data-install]', el);
    if (inst) inst.onclick = () => { closeSheet(); setTimeout(installSheet, 50); };
    const push = $('[data-push]', el);
    if (push) {
      const show = (s) => { const p = $('#pushState'); if (p) p.textContent = { granted: 'Включены', denied: 'Выключены в настройках телефона', prompt: 'Нажмите, чтобы включить' }[s] || 'Недоступны'; };
      setupPush(false).then(show);
      push.onclick = async () => show(await setupPush(true));
    }
    $('[data-logout]', el).onclick = async () => {
      await forgetPush();
      await api('POST', 'logout').catch(() => {});
      logoutLocal();
    };
    $('[data-delete]', el).onclick = () => { closeSheet(); setTimeout(deleteAccountSheet, 50); };
  });
};

// Удаление аккаунта — обязательное требование App Store и Google Play
function deleteAccountSheet() {
  openSheet(`
    <h2>Удалить аккаунт?</h2>
    <p class="lead">Удалятся ваш телефон, пароль, названия чипов, история в приложении и уведомления. Войти снова можно будет только по новому приглашению.</p>
    <ul class="list">
      <li class="row"><label class="grow" style="flex-direction:row;align-items:center;gap:12px;display:flex">
        <input type="checkbox" data-face style="width:22px;height:22px;min-height:0;box-shadow:none"> <span style="color:var(--ink);white-space:normal">Также удалить моё лицо (Face ID) с домофона</span></label></li>
    </ul>
    <p class="hint" style="margin:10px 0 16px">Чипы и код на домофоне остаются: это ключи от подъезда, ими управляет администратор дома.</p>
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
      try {
        await forgetPush();
        await api('DELETE', 'account', { face: $('[data-face]', el).checked });
        toast('Аккаунт удалён');
        logoutLocal();
      } catch (err) { sheetError(err.message); b.disabled = false; }
    };
  });
}

// ---------- фоновые обновления: только пока приложение на экране ----------
let loops = [];
function startLoops() {
  stopLoops();
  loops = [setInterval(camTick, 3000), setInterval(pollCall, 4000)];
  camTick(); pollCall();
}
function stopLoops() { loops.forEach(clearInterval); loops = []; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('#shell').hidden) return;
  loadMe(); camTick(); pollCall();
  if (tab === 'history') loadHistory();
});

if (!NATIVE && 'serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
// в приложении на Android нет «поделиться файлом» из веб-вида — кнопку снимка там не показываем
if (NATIVE && !navigator.canShare) $('#shotBtn').hidden = true;

// ---------- push-уведомления о звонке (только в приложении Android/iOS) ----------
let pushToken = LS.get('pushToken') || '';
async function setupPush(ask) {
  const P = plugin('PushNotifications');
  if (!P) return 'unsupported';
  try {
    let st = await P.checkPermissions();
    if (st.receive.startsWith('prompt')) {
      if (!ask) return 'prompt';
      st = await P.requestPermissions();
    }
    if (st.receive !== 'granted') return 'denied';
    await P.register();
    return 'granted';
  } catch { return 'unsupported'; }
}
function pushSheet() {
  if (sheetClose || callOn || viewerOn) return;
  LS.set('pushAsked', '1');
  openSheet(`
    <h2>Узнавайте о звонке сразу</h2>
    <p class="lead">Когда позвонят в домофон, придёт уведомление со звуком — даже если приложение закрыто</p>
    <div class="stack">
      <button class="btn primary block" data-yes>Включить уведомления</button>
      <button class="btn plain block" data-no>Не сейчас</button>
    </div>`, (el) => {
    $('[data-yes]', el).onclick = async () => {
      closeSheet();
      const s = await setupPush(true);
      if (s === 'denied') toast('Уведомления выключены. Их можно включить в настройках телефона.');
    };
    $('[data-no]', el).onclick = closeSheet;
  });
}
if (NATIVE) {
  const P = plugin('PushNotifications');
  if (P) {
    P.addListener('registration', (t) => {
      pushToken = t.value; LS.set('pushToken', pushToken);
      if (token) api('POST', 'push', { token: pushToken, platform: PLATFORM }).catch(() => {});
    });
    const onCallPush = (n) => { if (n?.data?.type === 'call') { ignoreRing = false; pollCall(); } };
    P.addListener('pushNotificationReceived', onCallPush);
    P.addListener('pushNotificationActionPerformed', (a) => onCallPush(a.notification));
    // Android: отдельный канал для звонков — со звуком и поверх других приложений
    if (PLATFORM === 'android') {
      P.createChannel({ id: 'calls', name: 'Звонки в домофон', description: 'Когда звонят в домофон вашего подъезда',
        importance: 5, visibility: 1, sound: 'default', vibration: true }).catch(() => {});
    }
  }
}
async function forgetPush() {
  if (pushToken) await api('DELETE', 'push', { token: pushToken }).catch(() => {});
}

// ---------- старт ----------
const invite = /invite=([A-Za-z0-9-]+)/.exec(location.hash);
if (invite) {
  history.replaceState(null, '', location.pathname + '#home');
  showAuth('activate');
  const code = $('#activateForm').elements.code;
  code.value = invite[1]; code.dispatchEvent(new Event('input'));
  setTimeout(() => $('#activateForm').elements.phone.focus(), 300);
} else if (token) enterApp();
else showAuth('login');
