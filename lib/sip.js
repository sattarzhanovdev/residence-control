// Звонки с домофонов в приложение жителей — вместо Unitify.
//
// Домофон регистрируется на нашем SIP-сервере (Asterisk на VPS) и при наборе квартиры звонит на номер квартиры.
// Asterisk передаёт звонок сюда (ARI, приложение «amanat»). Мы находим жителей этой квартиры в реестре,
// присылаем им push, а когда житель отвечает в приложении — соединяем домофон с его телефоном (звук и видео).
//
// Учётные записи SIP пишем сами в generated/*.conf (общая папка с Asterisk) и перечитываем через AMI.
// Секреты — в data/sip.json. Без переменной SIP_CONF_DIR модуль выключен.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const RING_TIMEOUT = 60e3;  // сколько ждём ответа жителя
const ANSWER_WAIT = 25e3;   // сколько ждём, пока приложение после «Ответить» подключится к SIP
const TEST_TALK = 45e3;     // тестовый разговор — не дольше 45 секунд
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
// go2rtc пересылает RTSP домофонов локально — отсюда берём звук с микрофона домофона
const RTSP_LOCAL = (process.env.GO2RTC_RTSP || 'rtsp://127.0.0.1:8554').replace(/\/$/, '');

module.exports = function sipService({ dataDir, q, residents, loadDevices, push, log = console.log }) {
  const CONF_DIR = process.env.SIP_CONF_DIR || '';
  const ARI = (process.env.ARI_URL || 'http://127.0.0.1:8088').replace(/\/$/, '');
  const AMI_PORT = Number(process.env.AMI_PORT) || 5038;
  const PUBLIC_IP = process.env.SIP_PUBLIC_IP || '';
  const WS_PATH = process.env.SIP_WS_PATH || '/sip';
  const enabled = !!CONF_DIR;
  const calls = new Map(); // callId -> звонок

  // ---------- секреты и учётные записи ----------
  const SECRETS = path.join(dataDir, 'sip.json');
  const rnd = (n = 18) => crypto.randomBytes(n).toString('base64url');
  let sec = {};
  try { sec = JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch {}
  sec.ari ||= rnd(); sec.ami ||= rnd(); sec.doors ||= {}; sec.residents ||= {};
  const saveSecrets = () => fs.writeFileSync(SECRETS, JSON.stringify(sec, null, 2), { mode: 0o600 });

  // имя SIP-учётки домофона: подъезд N → door7, калитки → gate1, gate2…
  function doorAccounts() {
    const out = [];
    let gates = 0;
    const used = new Set();
    for (const d of loadDevices()) {
      const role = residents.deviceRole(d);
      let user = role.kind === 'gate' ? `gate${++gates}` : `door${role.entrance || 'x'}`;
      for (let i = 2; used.has(user); i++) user = `${user.replace(/-\d+$/, '')}-${i}`;
      used.add(user);
      // домофон Hikvision принимает пароль SIP не длиннее 16 символов
      if (!sec.doors[d.id] || sec.doors[d.id].length > 16) sec.doors[d.id] = rnd(12);
      out.push({ device: d, role, user, password: sec.doors[d.id] });
    }
    return out;
  }
  function residentAccount(r) {
    sec.residents[r.id] ||= rnd();
    return { user: `res${r.id}`, password: sec.residents[r.id] };
  }

  function render() {
    const doors = doorAccounts();
    const doorConf = doors.map((a) => `
; ${a.device.name} (${a.device.ip})
[${a.user}]
type=endpoint
context=from-door
transport=transport-udp
disallow=all
allow=ulaw,alaw,h264
auth=${a.user}-auth
aors=${a.user}
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes
dtmf_mode=rfc4733
[${a.user}-auth]
type=auth
auth_type=userpass
username=${a.user}
password=${a.password}
[${a.user}]
type=aor
max_contacts=1
remove_existing=yes
qualify_frequency=30
`).join('');
    const list = q.all('SELECT * FROM residents WHERE deleted = 0 AND active = 1 AND pass_hash IS NOT NULL');
    const resConf = list.map((r) => {
      const a = residentAccount(r);
      return `
[${a.user}]
type=endpoint
context=from-app
transport=transport-ws
webrtc=yes
disallow=all
allow=ulaw,alaw,h264
auth=${a.user}-auth
aors=${a.user}
[${a.user}-auth]
type=auth
auth_type=userpass
username=${a.user}
password=${a.password}
[${a.user}]
type=aor
max_contacts=3
remove_existing=yes
`;
    }).join('');
    saveSecrets();
    return {
      'pjsip_doors.conf': `; создано панелью — не редактировать вручную\n${doorConf}`,
      'pjsip_residents.conf': `; создано панелью — не редактировать вручную\n${resConf}`,
      'external_address.conf': PUBLIC_IP ? `external_media_address=${PUBLIC_IP}\nexternal_signaling_address=${PUBLIC_IP}\n` : '',
      'ari_users.conf': `[panel]\ntype=user\nread_only=no\npassword=${sec.ari}\n`,
      'manager_users.conf': `[panel]\nsecret=${sec.ami}\ndeny=0.0.0.0/0.0.0.0\npermit=127.0.0.1/255.255.255.255\nread=system,call\nwrite=system,command,call,originate\n`,
    };
  }

  // перечитываем в Asterisk только то, что изменилось: перезагрузка ARI рвёт связь панели с Asterisk
  const RELOAD = {
    'pjsip_doors.conf': 'module reload res_pjsip.so', 'pjsip_residents.conf': 'module reload res_pjsip.so',
    'external_address.conf': 'module reload res_pjsip.so', 'ari_users.conf': 'module reload res_ari.so', 'manager_users.conf': 'manager reload',
  };
  const written = {};
  async function syncConfig() {
    if (!enabled) return;
    const files = render();
    fs.mkdirSync(CONF_DIR, { recursive: true });
    const reload = new Set();
    for (const [name, text] of Object.entries(files)) {
      if (written[name] === undefined) {
        // после перезапуска панели: сравниваем с тем, что уже лежит на диске
        try { written[name] = fs.readFileSync(path.join(CONF_DIR, name), 'utf8'); } catch { written[name] = null; }
      }
      if (written[name] === text) continue;
      fs.writeFileSync(path.join(CONF_DIR, name), text, { mode: 0o600 });
      written[name] = text;
      reload.add(RELOAD[name]);
    }
    if (reload.size) await ami([...reload]).catch((e) => log('sip: перечитать не удалось:', e.message));
  }

  // AMI: короткое соединение — войти, выполнить команды, выйти
  function ami(commands) {
    return new Promise((resolve, reject) => {
      const sock = net.connect(AMI_PORT, '127.0.0.1');
      let buf = '';
      const t = setTimeout(() => { sock.destroy(); reject(new Error('AMI не отвечает')); }, 5000);
      sock.on('error', (e) => { clearTimeout(t); reject(e); });
      sock.on('data', (c) => { buf += c; });
      sock.on('connect', () => {
        let out = `Action: Login\r\nUsername: panel\r\nSecret: ${sec.ami}\r\n\r\n`;
        for (const c of commands) out += `Action: Command\r\nCommand: ${c}\r\n\r\n`;
        out += 'Action: Logoff\r\n\r\n';
        sock.write(out);
      });
      sock.on('close', () => {
        clearTimeout(t);
        if (/Authentication failed/.test(buf)) reject(new Error('AMI: неверный пароль')); else resolve(buf);
      });
    });
  }

  // ---------- ARI ----------
  const auth = () => 'Basic ' + Buffer.from(`panel:${sec.ari}`).toString('base64');
  async function ari(method, p, query) {
    const qs = query ? '?' + new URLSearchParams(query).toString() : ''; // массив [[k, v], …] — для повторяющихся ключей
    const r = await fetch(`${ARI}/ari${p}${qs}`, { method, headers: { Authorization: auth() } });
    const text = await r.text();
    if (!r.ok && r.status !== 404) throw new Error(`ARI ${method} ${p}: ${r.status} ${text.slice(0, 120)}`);
    try { return text ? JSON.parse(text) : {}; } catch { return {}; }
  }
  const hangup = (chId) => (chId ? ari('DELETE', `/channels/${chId}`).catch(() => {}) : Promise.resolve());

  let ws = null, wsBackoff = 1000, connected = false;
  function connect() {
    if (!enabled) return;
    try {
      ws = new WebSocket(`${ARI.replace(/^http/, 'ws')}/ari/events?app=amanat&api_key=${encodeURIComponent(`panel:${sec.ari}`)}`);
    } catch (e) { log('sip: ARI', e.message); return setTimeout(connect, wsBackoff); }
    ws.onopen = () => { connected = true; wsBackoff = 1000; log('SIP: подключено к Asterisk'); };
    ws.onmessage = (m) => { let e; try { e = JSON.parse(m.data); } catch { return; } onEvent(e).catch((err) => log('sip:', err.message)); };
    ws.onclose = () => {
      if (connected) log('SIP: связь с Asterisk потеряна, переподключаюсь…');
      connected = false;
      setTimeout(connect, wsBackoff); wsBackoff = Math.min(wsBackoff * 2, 30e3);
    };
    ws.onerror = () => {};
  }

  // номер квартиры из набранного: только цифры, без ведущих нулей; если не нашли — последние 1–4 цифры
  function findApartment(entrance, dialed) {
    const digits = String(dialed || '').replace(/\D/g, '').replace(/^0+/, '');
    const inEntrance = (apt) => q.all(`SELECT * FROM residents WHERE deleted = 0 AND active = 1 AND apartment = ?
      ${entrance ? 'AND entrance = ?' : ''}`, ...(entrance ? [apt, entrance] : [apt]));
    for (const len of [digits.length, 4, 3, 2, 1]) {
      if (!len || len > digits.length) continue;
      const apt = digits.slice(-len).replace(/^0+/, '');
      if (!apt) continue;
      const list = inEntrance(apt);
      if (list.length) return { apartment: apt, list };
    }
    return { apartment: digits, list: [] };
  }

  async function onEvent(e) {
    if (e.type === 'StasisStart') {
      const [kind, a1, a2] = e.args || [];
      if (kind === 'door') return incoming(e.channel, a1, a2 || e.channel.caller?.name || '');
      if (kind === 'answer') return residentJoined(e.channel, a1);
    }
    if (e.type === 'StasisEnd' || e.type === 'ChannelDestroyed') {
      for (const c of calls.values()) {
        if (c.door === e.channel.id) return finish(c, 'гость повесил трубку');
        if (c.legs.has(e.channel.id)) {
          c.legs.delete(e.channel.id);
          if (c.state === 'connected' && c.answeredLeg === e.channel.id) return finish(c, 'житель завершил разговор');
        }
      }
    }
  }

  // звонок с домофона
  async function incoming(ch, dialed, endpoint) {
    const acc = doorAccounts().find((a) => a.user === endpoint);
    const entrance = acc?.role.kind === 'entrance' ? acc.role.entrance : null;
    const { apartment, list } = findApartment(entrance, dialed);
    log(`SIP: звонок ${acc ? acc.device.name : endpoint || '?'} → «${dialed}» (кв. ${apartment || '?'}): жителей ${list.length}`);
    if (!list.length) { await hangup(ch.id); return; }
    const id = crypto.randomUUID();
    const call = {
      id, door: ch.id, deviceId: acc?.device.id || null, doorName: acc?.device.name || 'Домофон', apartment, dialed,
      residents: new Set(list.map((r) => r.id)), state: 'ringing', started: Date.now(), legs: new Set(),
      answering: null, answeredLeg: null, bridge: null,
    };
    calls.set(id, call);
    await ari('POST', `/channels/${ch.id}/ring`).catch(() => {});
    call.timer = setTimeout(() => finish(call, 'никто не ответил'), RING_TIMEOUT);
    ringPhones(call, [...call.residents], 'Звонят в домофон', `${call.doorName} · кв. ${apartment}`);
  }

  // житель нажал «Ответить» и приложение подключилось к SIP — звоним ему (приложение примет вызов само)
  async function dialResident(call, residentId) {
    const a = residentAccount({ id: residentId });
    const leg = await ari('POST', '/channels', {
      endpoint: `PJSIP/${a.user}`, app: 'amanat', appArgs: `answer,${call.id}`, timeout: '20',
      callerId: `"${call.doorName}" <${call.apartment}>`,
    });
    if (leg.id) call.legs.add(leg.id);
  }

  async function residentJoined(ch, callId) {
    const call = calls.get(callId);
    if (!call || call.state !== 'answering') { await hangup(ch.id); return; }
    call.state = 'connected'; call.answeredLeg = ch.id;
    clearTimeout(call.timer);
    if (call.test) {
      // тестовый звонок: житель слышит живой звук с микрофона своего домофона (тот же RTSP, что и видео);
      // дверь не открывается, сам домофон не звонит
      const bridge = await ari('POST', '/bridges', { type: 'mixing', name: `call-${call.id}` });
      call.bridge = bridge.id;
      await ari('POST', `/bridges/${bridge.id}/addChannel`, { channel: ch.id });
      const live = await doorAudio(call).catch((e) => { log('sip: звук домофона:', e.message); return false; });
      if (!live) await beeps(call);
      call.timer = setTimeout(() => finish(call, 'тест окончен'), TEST_TALK);
      log(`SIP: тестовый звонок жителю ${call.answering} соединён (${live ? 'звук домофона' : 'сигнал'})`);
      return;
    }
    await ari('POST', `/channels/${call.door}/answer`);
    const bridge = await ari('POST', '/bridges', { type: 'mixing', name: `call-${call.id}` });
    call.bridge = bridge.id;
    await ari('POST', `/bridges/${bridge.id}/addChannel`, { channel: `${call.door},${ch.id}` });
    // видео в разговоре — с камеры домофона
    await ari('POST', `/bridges/${bridge.id}/videoSource/${call.door}`).catch(() => {});
    // разговор не дольше 5 минут — бережём домофон
    call.timer = setTimeout(() => finish(call, 'лимит разговора'), 5 * 60e3);
    log(`SIP: кв. ${call.apartment} — житель ${call.answering} ответил`);
    stopRinging(call, [...call.residents].filter((r) => r !== call.answering)); // у остальных в квартире — перестать звонить
  }

  // запасной вариант, если звук с домофона не идёт: несколько коротких «бипов»
  const beeps = (call) => call.bridge && call.state === 'connected'
    ? ari('POST', `/bridges/${call.bridge}/play`, [['media', 'sound:beep'], ['media', 'sound:beep'], ['media', 'sound:beep']]).catch((e) => log('sip:', e.message))
    : Promise.resolve();

  // Звук с микрофона домофона в разговор: ffmpeg читает звук из RTSP (через go2rtc) и шлёт RTP
  // в канал externalMedia Asterisk, а тот — в мост к жителю. Только звук, видео житель и так видит в приложении.
  async function doorAudio(call) {
    if (!call.deviceId) return false;
    const port = 20000 + 2 * crypto.randomInt(0, 2000); // наш локальный порт RTP (Asterisk шлёт сюда и ждёт отсюда)
    const em = await ari('POST', '/channels/externalMedia', {
      app: 'amanat', external_host: `127.0.0.1:${port}`, format: 'ulaw', encapsulation: 'rtp', transport: 'udp',
    });
    const astPort = Number(em.channelvars?.UNICASTRTP_LOCAL_PORT);
    if (!em.id || !astPort) { await hangup(em.id); return false; }
    call.legs.add(em.id);
    await ari('POST', `/bridges/${call.bridge}/addChannel`, { channel: em.id });
    const ff = spawn(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-rtsp_transport', 'tcp',
      '-i', `${RTSP_LOCAL}/${call.deviceId}?audio`,
      '-vn', '-ac', '1', '-ar', '8000', '-c:a', 'pcm_mulaw', '-f', 'rtp',
      `rtp://127.0.0.1:${astPort}?localrtpport=${port}`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    call.ffmpeg = ff;
    let err = '';
    ff.stderr.on('data', (d) => { err = (err + d).slice(-300); });
    ff.on('error', (e) => log('sip: ffmpeg:', e.message));
    ff.on('exit', () => {
      call.ffmpeg = null;
      if (call.state !== 'connected') return;
      log('sip: звук домофона прервался', err.trim());
      beeps(call);
    });
    return true;
  }

  // телефоны жителей звонят как при обычном звонке (push); call-end — перестать звонить
  function ringPhones(call, ids, title, body) {
    if (!push || !ids.length) return;
    push.notifyResidents(ids, title, body, {
      type: 'call', callId: call.id, doorId: call.deviceId || '', doorName: call.doorName, test: call.test ? '1' : '0',
    });
  }
  function stopRinging(call, ids) {
    if (push && ids.length) push.notifyResidents(ids, 'Звонок завершён', call.doorName, { type: 'call-end', callId: call.id });
  }

  async function finish(call, why) {
    if (call.state === 'ended') return;
    call.state = 'ended';
    clearTimeout(call.timer); clearTimeout(call.answerTimer);
    log(`SIP: ${call.test ? 'тестовый ' : ''}звонок в кв. ${call.apartment} завершён: ${why}`);
    if (call.ffmpeg) call.ffmpeg.kill('SIGTERM');
    await hangup(call.door);
    for (const l of call.legs) await hangup(l);
    if (call.bridge) await ari('DELETE', `/bridges/${call.bridge}`).catch(() => {});
    stopRinging(call, [...call.residents]);
    setTimeout(() => calls.delete(call.id), 60e3); // ещё минуту отдаём «звонок завершён» приложениям
  }

  // ---------- для API приложения ----------
  const forResident = (rid) => [...calls.values()].find((c) => c.residents.has(rid) && c.state !== 'ended') || null;
  const view = (c) => c && { id: c.id, doorId: c.deviceId, doorName: c.doorName, apartment: c.apartment, state: c.state, since: c.started, test: !!c.test };

  // Тестовый звонок: житель сам проверяет, что звонки доходят до телефона. Всё как у настоящего звонка
  // (push, экран звонка, SIP, звук), звук — живой с микрофона домофона, но сам домофон не звонит и дверь не открывается.
  async function testCall(rid) {
    if (forResident(rid)) return { error: 'Уже идёт звонок — дождитесь, пока он закончится', status: 409 };
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0', rid);
    if (!r) return { error: 'Житель не найден', status: 404 };
    const doors = residents.doorsFor(rid);
    const door = doors.find((d) => d.role.kind === 'entrance') || doors[0];
    const id = crypto.randomUUID();
    const call = {
      id, test: true, door: null, deviceId: door?.id || null, doorName: door?.name || 'Домофон', apartment: r.apartment || '', dialed: '',
      residents: new Set([rid]), state: 'ringing', started: Date.now(), legs: new Set(), answering: null, answeredLeg: null, bridge: null,
    };
    calls.set(id, call);
    call.timer = setTimeout(() => finish(call, 'никто не ответил'), RING_TIMEOUT);
    log(`SIP: тестовый звонок жителю ${rid} (${call.doorName})`);
    ringPhones(call, [rid], 'Тестовый звонок', `${call.doorName} · проверка звонков`);
    return { call: view(call) };
  }

  return {
    enabled,
    wsPath: WS_PATH,
    syncConfig,
    start() {
      if (!enabled) return;
      syncConfig().catch((e) => log('sip:', e.message));
      setInterval(() => syncConfig().catch((e) => log('sip:', e.message)), 30e3).unref();
      setTimeout(connect, 2000);
    },
    current: (rid) => view(forResident(rid)),
    testCall,
    get: (id) => calls.get(id),
    // житель нажал «Ответить»: выдаём учётку SIP для страницы звонка (сначала убедимся, что Asterisk её знает)
    async answer(rid, callId) {
      const c = calls.get(callId);
      log(`SIP: житель ${rid} отвечает на звонок ${String(callId).slice(0, 8)} (${c ? c.state : 'нет такого'})`);
      if (!c || !c.residents.has(rid)) return { error: 'Звонок не найден', status: 404 };
      if (c.state === 'ended') return { error: 'Звонок уже завершён', status: 410 };
      if (c.state !== 'ringing' && c.answering !== rid) return { error: 'На звонок уже ответили', status: 409 };
      c.state = 'answering'; c.answering = rid;
      clearTimeout(c.answerTimer);
      // приложение не подключилось — снова «звоним» остальным
      c.answerTimer = setTimeout(() => { if (c.state === 'answering') { c.state = 'ringing'; c.answering = null; } }, ANSWER_WAIT);
      await syncConfig().catch(() => {});
      const a = residentAccount({ id: rid });
      return { call: view(c), sip: { wsPath: WS_PATH, user: a.user, password: a.password } };
    },
    // страница звонка зарегистрировалась в SIP — соединяем
    async ready(rid, callId) {
      const c = calls.get(callId);
      log(`SIP: житель ${rid} подключился к SIP, звонок ${String(callId).slice(0, 8)} (${c ? c.state : 'нет такого'})`);
      if (!c || c.answering !== rid || c.state !== 'answering') return { error: 'Звонок уже завершён или принят другим', status: 409 };
      await dialResident(c, rid);
      return { ok: true };
    },
    // страница разговора сообщает, что у неё происходит (для разбора, если звонок не соединился)
    diag(rid, callId, body = {}) {
      log(`SIP: житель ${rid}, звонок ${String(callId).slice(0, 8)}: ${String(body.msg || '').slice(0, 300)}`);
      return { ok: true };
    },
    // opened — житель открыл дверь с экрана звонка, не разговаривая: звонок больше не нужен никому в квартире
    async hangup(rid, callId, body = {}) {
      const c = calls.get(callId);
      if (!c || !c.residents.has(rid)) return { error: 'Звонок не найден', status: 404 };
      if (body.opened) await finish(c, 'житель открыл дверь');
      // отклонить может только тот, кто разговаривает (или единственный житель); остальные просто закрывают экран
      else if (c.answering === rid || c.residents.size === 1) await finish(c, 'житель отклонил');
      return { ok: true };
    },
  };
};
