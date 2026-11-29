'use strict';
// Разговор с гостем у домофона. Приложение открывает страницу после «Ответить»:
// 1) берём у панели SIP-учётку, 2) подключаемся к SIP-серверу по WebSocket, 3) говорим панели «готов» —
// сервер звонит нам, мы сразу принимаем, и он соединяет нас с домофоном (звук в обе стороны).
// Живое видео с камеры домофона — отдельно, через go2rtc (как в «Камере»): быстрее и работает и в тестовом звонке.
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.hash.slice(1));
const callId = params.get('call') || '';
const token = params.get('token') || '';
const doorName = params.get('door') || '';
history.replaceState(null, '', location.pathname); // токен не остаётся в адресе
const video = $('#video');
let camPc = null;
let ua = null, session = null, call = null, muted = false, started = 0, tick = null, ended = false, connected = false;
// что происходит со звонком — в журнал панели (если звонок не соединился, видно почему)
const diag = (m) => fetch(`/api/app/calls/${callId}/diag`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ msg: m }) }).catch(() => {});
// статус под названием двери; ошибки — отдельной заметкой под камерой
const msg = (t) => { $('#status').textContent = t; $('#status').classList.remove('live'); };
const note = (t) => { $('#note').textContent = t; $('#note').hidden = !t; };
if (doorName) $('#title').textContent = doorName;
const post = (m) => { try { window.ReactNativeWebView?.postMessage(JSON.stringify(m)); } catch {} };

async function api(method, path, body) {
  const r = await fetch(`/api/app/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) post({ type: 'unauthorized' });
  if (!r.ok) throw new Error(d.error || `Ошибка ${r.status}`);
  return d;
}

function end(text) {
  if (ended) return;
  ended = true;
  diag(`конец: ${text || "Звонок завершён"}${connected ? "" : " (не соединился)"}`);
  clearInterval(tick);
  stopCam();
  msg(connected ? 'Звонок завершён' : 'Не соединилось');
  if (!connected || (text && !/завершил/.test(text))) note(text || '');
  $('#badge').hidden = true;
  try { session && !session.isEnded() && session.terminate(); } catch {}
  try { ua && ua.stop(); } catch {}
  $('#mute').disabled = $('#end').disabled = true;
  // соединялись — закрываем экран сами; не соединились — оставляем текст ошибки на экране
  post({ type: 'ended', connected });
}

function startTimer() {
  started = Date.now();
  const show = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    $('#status').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    $('#status').classList.add('live');
  };
  show(); tick = setInterval(show, 1000);
}

// живое видео с камеры домофона (только картинка — звук идёт по звонку)
function stopCam() { if (camPc) { try { camPc.close(); } catch {} camPc = null; } }
async function startCam(tries = 0) {
  if (!call?.doorId || ended) return;
  stopCam();
  const conn = new RTCPeerConnection();
  camPc = conn;
  const cam = $('#cam');
  conn.addTransceiver('video', { direction: 'recvonly' });
  conn.ontrack = (e) => {
    cam.srcObject = new MediaStream([e.track]); cam.play().catch(() => {});
    e.track.onunmute = () => { cam.hidden = false; $('#snap').hidden = true; $('#badge').hidden = false; };
  };
  conn.onconnectionstatechange = () => {
    if (camPc !== conn || ended) return;
    if (conn.connectionState === 'connected') { cam.hidden = false; $('#snap').hidden = true; $('#badge').hidden = false; diag('видео с камеры: есть'); }
    if (conn.connectionState === 'failed' && tries < 3) setTimeout(() => startCam(tries + 1), 2000);
  };
  try {
    await conn.setLocalDescription(await conn.createOffer());
    await new Promise((r) => {
      if (conn.iceGatheringState === 'complete') return r();
      const t = setTimeout(r, 2500);
      conn.addEventListener('icegatheringstatechange', () => { if (conn.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
    });
    if (camPc !== conn) return;
    const r = await fetch(`/api/app/doors/${call.doorId}/webrtc`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'offer', sdp: conn.localDescription.sdp }),
    });
    const ans = await r.json();
    if (!r.ok) throw new Error(ans.error || r.status);
    if (camPc !== conn) return;
    await conn.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
  } catch (e) { diag(`видео с камеры: ${e.message}`); }
}

async function start() {
  if (!callId || !token) { msg(''); return note('Откройте звонок из приложения'); }
  diag(`страница открыта: secure=${window.isSecureContext} mediaDevices=${!!navigator.mediaDevices} webrtc=${typeof RTCPeerConnection} ua=${navigator.userAgent.slice(0, 90)}`);
  if (!window.isSecureContext || !navigator.mediaDevices) return end('Это приложение не даёт доступ к микрофону для звонка (mediaDevices недоступен)');
  let a;
  try { a = await api('POST', `calls/${callId}/answer`); } catch (e) { return end(e.message); }
  call = a.call;
  if (call.doorName) $('#title').textContent = call.test ? `Тест: ${call.doorName}` : call.doorName;
  // снимок, пока соединяемся (видео придёт по звонку)
  if (call.doorId) fetch(`/api/app/doors/${call.doorId}/snapshot`, { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && $('#cam').hidden) { $('#snap').src = URL.createObjectURL(b); $('#snap').hidden = false; } }).catch(() => {});
  startCam(); // видео — сразу, пока соединяется звук

  const socket = new JsSIP.WebSocketInterface(`wss://${location.host}${a.sip.wsPath}`);
  ua = new JsSIP.UA({
    sockets: [socket], uri: `sip:${a.sip.user}@${location.hostname}`, password: a.sip.password,
    register: true, session_timers: false, user_agent: 'Amanat Residence',
  });
  ua.on('connected', () => diag('SIP: WebSocket подключён'));
  ua.on('registered', () => { msg('Соединяю с домофоном…'); api('POST', `calls/${callId}/ready`).catch((e) => end(e.message)); });
  ua.on('registrationFailed', (e) => end(`Не удалось подключиться к серверу звонков (${e.cause})`));
  ua.on('disconnected', () => { if (!session) end('Нет связи с сервером звонков'); });
  ua.on('newRTCSession', (e) => {
    if (e.originator !== 'remote' || session) { try { e.session.terminate(); } catch {} return; }
    session = e.session;
    diag('входящий от сервера — принимаю');
    session.on('peerconnection', (p) => {
      p.peerconnection.addEventListener('track', (t) => {
        const stream = video.srcObject || new MediaStream();
        stream.addTrack(t.track);
        video.srcObject = stream; video.play().catch(() => {});
        if (t.track.kind === 'video') { $('#snap').hidden = true; $('#badge').hidden = false; }
      });
    });
    session.on('confirmed', () => { connected = true; diag('разговор начался'); msg(''); startTimer(); post({ type: 'connected' }); });
    session.on('ended', () => end('Гость завершил звонок'));
    session.on('failed', (f) => { diag(`сеанс не удался: ${f.cause}`); end(f.cause === 'User Denied Media Access' ? 'Нет доступа к микрофону — разрешите его в настройках телефона' : 'Звонок не состоялся: ' + f.cause); });
    // сервер звонит нам сразу после «готов» — принимаем без вопросов (житель уже нажал «Ответить»)
    session.answer({ mediaConstraints: { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false } });
  });
  ua.start();
}

$('#mute').onclick = () => {
  if (!session) return;
  muted = !muted;
  if (muted) session.mute({ audio: true }); else session.unmute({ audio: true });
  $('#mute').classList.toggle('on', muted);
  $('#mute use').setAttribute('href', muted ? '#i-mic-off' : '#i-mic');
  $('#mute .lbl').textContent = muted ? 'Включить' : 'Микрофон';
};
$('#open').onclick = async (e) => {
  const b = e.currentTarget;
  if (!call?.doorId) return;
  if (call.test) { note('Это тестовый звонок — дверь не открывается'); setTimeout(() => note(''), 2500); return; }
  b.disabled = true;
  try {
    await api('POST', `doors/${call.doorId}/open`);
    b.classList.add('done'); $('#open use').setAttribute('href', '#i-check'); note('Дверь открыта'); setTimeout(() => note(''), 2500); post({ type: 'opened' });
    setTimeout(() => { b.classList.remove('done'); $('#open use').setAttribute('href', '#i-unlock'); }, 2500);
  } catch (err) { note(err.message); }
  b.disabled = false;
};
$('#end').onclick = () => { api('POST', `calls/${callId}/hangup`).catch(() => {}); end('Вы завершили звонок'); };
// «Назад»: если разговор идёт — завершаем его; экран закрывает приложение
$('#back').onclick = () => {
  if (!ended) { api('POST', `calls/${callId}/hangup`).catch(() => {}); end('Вы завершили звонок'); }
  post({ type: 'close' });
  if (!window.ReactNativeWebView) history.length > 1 ? history.back() : (location.href = './');
};
window.addEventListener('pagehide', () => { if (!ended) { api('POST', `calls/${callId}/hangup`).catch(() => {}); end(); } });

start();
