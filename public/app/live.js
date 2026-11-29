'use strict';
// Живое видео и разговор для приложения Amanat Residence (внутри WebView приложения).
// Параметры — в части адреса после «#»: door, token, talk=1 (сразу включить микрофон, например при ответе на звонок).
// Видео — не дольше 5 минут; канал разговора на домофоне открывается только когда житель говорит.
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.hash.slice(1));
const doorId = params.get('door') || '';
const token = params.get('token') || '';
history.replaceState(null, '', location.pathname); // токен не остаётся в адресе
const video = $('#video'), snap = $('#snap');
let pc = null, mic = null, gen = 0, talking = params.get('talk') === '1';
const msg = (t) => { $('#msg').textContent = t; };
const post = (m) => { try { window.ReactNativeWebView?.postMessage(JSON.stringify(m)); } catch {} };

async function api(method, path, body) {
  const r = await fetch(`/api/app/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { post({ type: 'unauthorized' }); throw new Error('Войдите снова'); }
  return r;
}

function stop() {
  gen++;
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (mic) { mic.getTracks().forEach((t) => t.stop()); mic = null; }
  video.srcObject = null;
  $('#live').hidden = true;
}
function ui() {
  $('#talk').classList.toggle('on', talking);
  $('#talk .lbl').textContent = talking ? 'Выключить' : 'Говорить';
  $('#talk use').setAttribute('href', talking ? '#i-mic-off' : '#i-mic');
  $('#sound').classList.toggle('on', !video.muted);
  $('#sound use').setAttribute('href', video.muted ? '#i-mute' : '#i-sound');
}
async function start() {
  stop();
  const my = gen;
  video.hidden = false; snap.hidden = true; ui();
  msg(talking ? 'Включаю микрофон…' : 'Подключение…');
  try {
    const conn = new RTCPeerConnection();
    pc = conn;
    const stream = new MediaStream();
    conn.addTransceiver('video', { direction: 'recvonly' });
    if (talking) {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (my !== gen) { mic.getTracks().forEach((t) => t.stop()); return; }
      conn.addTransceiver(mic.getAudioTracks()[0], { direction: 'sendrecv' });
      video.muted = false;
    } else conn.addTransceiver('audio', { direction: 'recvonly' });
    conn.ontrack = (e) => { stream.addTrack(e.track); video.srcObject = stream; video.play().catch(() => {}); };
    conn.onconnectionstatechange = () => {
      if (my !== gen) return;
      if (conn.connectionState === 'connected') {
        $('#live').hidden = false; msg(talking ? 'Микрофон включён — вас слышат у двери' : '');
        setTimeout(() => { if (my === gen) { stop(); msg('Трансляция на паузе — нажмите «Говорить» или откройте камеру снова'); } }, 5 * 60e3);
      }
      if (conn.connectionState === 'failed') { msg('Связь прервалась, переподключаюсь…'); setTimeout(() => { if (my === gen) start(); }, 2000); }
    };
    await conn.setLocalDescription(await conn.createOffer());
    await new Promise((r) => {
      if (conn.iceGatheringState === 'complete') return r();
      const t = setTimeout(r, 2500);
      conn.addEventListener('icegatheringstatechange', () => { if (conn.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
    });
    if (my !== gen) return;
    const r = await api('POST', `doors/${doorId}/webrtc${talking ? '?talk=1' : ''}`, { type: 'offer', sdp: conn.localDescription.sdp });
    const ans = await r.json();
    if (!r.ok) throw new Error(ans.error || 'Видео недоступно');
    if (my !== gen) return;
    await conn.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
    setTimeout(() => { if (my === gen && conn.connectionState !== 'connected') snaps(my); }, 15000);
  } catch (e) {
    if (my !== gen) return;
    if (talking) {
      talking = false;
      $('#hint').textContent = e.name === 'NotAllowedError' ? 'Нет доступа к микрофону — разрешите его приложению в настройках телефона.' : `Микрофон: ${e.message}`;
      $('#hint').hidden = false;
      return start();
    }
    snaps(my);
  }
}
async function snaps(my) {
  stop(); my = gen;
  video.hidden = true; snap.hidden = false; ui();
  msg('Живое видео недоступно — показываю снимок (обновляется раз в минуту)');
  while (my === gen) {
    try {
      const r = await api('GET', `doors/${doorId}/snapshot`);
      if (r.ok) { const old = snap.src; snap.src = URL.createObjectURL(await r.blob()); if (old.startsWith('blob:')) URL.revokeObjectURL(old); }
    } catch {}
    await new Promise((r) => setTimeout(r, 30000));
  }
}

$('#sound').onclick = () => { video.muted = !video.muted; video.play().catch(() => {}); ui(); };
$('#talk').onclick = () => { $('#hint').hidden = true; talking = !talking; start(); };
$('#open').onclick = async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    const r = await api('POST', `doors/${doorId}/open`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Дверь не открылась');
    b.classList.add('done'); $('#open use').setAttribute('href', '#i-check'); msg('Дверь открыта'); post({ type: 'opened' });
    setTimeout(() => { b.classList.remove('done'); $('#open use').setAttribute('href', '#i-unlock'); }, 2500);
  } catch (err) { msg(err.message); }
  b.disabled = false;
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else start(); });

if (!doorId || !token) msg('Откройте камеру из приложения');
else start();
