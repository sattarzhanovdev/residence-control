// Админ-панель домофонов Hikvision.
// Браузер не может сам ходить на домофон (CORS + Digest-авторизация),
// поэтому этот сервер на Node.js работает прокси к ISAPI, а видео отдаёт через go2rtc.
//
// Локально (Windows): двойной клик по «Открыть панель.vbs» → http://localhost:8080
// На VPS (Docker): см. deploy/vps — панель на 127.0.0.1, наружу через Caddy только приложение жителей.
// Нужен Node.js 22.5+ (встроенная SQLite).

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 8443;
const BIND_HOST = process.env.BIND_HOST || '';
const MANAGED = !!BIND_HOST;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const TLS_DIR = process.env.TLS_DIR || '';
const GO2RTC_URL = process.env.GO2RTC_URL || '';
const GO2RTC_CONFIG = process.env.GO2RTC_CONFIG || path.join(DATA_DIR, 'go2rtc.yaml');
const GO2RTC_WEBRTC = process.env.GO2RTC_WEBRTC || (BIND_HOST ? `${BIND_HOST}:8555` : '');
// На VPS go2rtc слушает все адреса (:8555), а телефонам сообщает свой публичный IP (stun:8555 — узнать через STUN)
const GO2RTC_WEBRTC_LISTEN = process.env.GO2RTC_WEBRTC_LISTEN || GO2RTC_WEBRTC;
// За обратным прокси (Caddy на VPS) реальный адрес клиента — в X-Forwarded-For
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const DATA_FILE = path.join(DATA_DIR, 'devices.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
// API приложения жителей — отдельный порт: наружу (через VPS) выставляется только он, админка остаётся закрытой
const APP_PORT = Number(process.env.APP_PORT) || 8090;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, ''); // адрес для жителей, например https://app.amanat-residence.kg
const STARTUP_FILE = path.join(process.env.APPDATA || os.homedir(),
  'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'intercom-panel.vbs');

// ---------- настройки панели (config.json) ----------
const cfg = { remote: false, adminPassword: '' };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))); } catch {}
if (cfg.remote && !cfg.adminPassword) cfg.remote = false;
const saveCfg = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });

// Пароль панели храним как scrypt-хэш: «scrypt:<соль>:<хэш>». Старый пароль открытым текстом
// при запуске переводится в хэш. Сброс пароля — по-прежнему очистить adminPassword в config.json.
function hashPassword(pass) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(String(pass), salt, 32).toString('hex')}`;
}
function checkPassword(pass, stored) {
  if (typeof pass !== 'string' || !stored) return false;
  let a, b;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hash] = stored.split(':');
    a = crypto.scryptSync(pass, Buffer.from(salt, 'hex'), 32); b = Buffer.from(hash, 'hex');
  } else {
    a = crypto.createHash('sha256').update(pass).digest(); b = crypto.createHash('sha256').update(stored).digest();
  }
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
if (cfg.adminPassword && !String(cfg.adminPassword).startsWith('scrypt:')) {
  cfg.adminPassword = hashPassword(cfg.adminPassword);
  try { saveCfg(); } catch (e) { console.log('Не удалось сохранить config.json:', e.message); }
}
const hostOf = () => BIND_HOST || (cfg.remote ? '0.0.0.0' : '127.0.0.1');

function tailscaleAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address)) out.push(a.address);
    }
  }
  return out;
}

function setAutostart(on) {
  if (!on) { try { fs.unlinkSync(STARTUP_FILE); } catch {} return; }
  const vbs = 'Set sh = CreateObject("WScript.Shell")\r\n' +
    `sh.CurrentDirectory = "${__dirname}"\r\n` +
    `sh.Run """${process.execPath}"" ""${path.join(__dirname, 'server.js')}""", 0, False\r\n`;
  fs.writeFileSync(STARTUP_FILE, Buffer.from('\ufeff' + vbs, 'utf16le'));
}

// ---------- хранилище домофонов ----------
function loadDevices() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return []; }
}
function saveDevices(list) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2), { encoding: 'utf8', mode: 0o600 });
  syncVideo().catch((e) => console.log('go2rtc:', e.message));
  // состав домофонов или их роли поменялись — пересчитать, где должны быть жители
  if (typeof residents !== 'undefined') residents.replanAll();
  // и SIP-учётки домофонов (звонки) — сразу, а не через 30 секунд
  if (typeof sip !== 'undefined') sip.syncConfig().catch(() => {});
}
const publicView = (d) => {
  const role = roleOf(d);
  return {
    id: d.id, name: d.name, ip: d.ip, port: d.port, protocol: d.protocol, rtspPort: d.rtspPort || 554,
    user: d.user, door: d.door, hasPassword: !!d.pass, kind: role.kind, entrance: role.entrance,
  };
};
// Роль домофона: «подъезд N» или «калитка» (калитки открываются всем жителям)
function roleOf(d) {
  const kind = d.kind || (/калитк|ворот|gate/i.test(d.name || '') ? 'gate' : 'entrance');
  const entrance = kind === 'entrance' ? Number(d.entrance ?? (/(\d+)/.exec(d.name || '') || [])[1]) || null : null;
  return { kind, entrance };
}

// ---------- видео через go2rtc ----------
// Конфиг пишем в JSON — это корректный YAML. Пароли домофонов попадают только в этот файл.
async function syncVideo() {
  if (!GO2RTC_URL) return;
  const streams = {};
  for (const d of loadDevices()) {
    const auth = `${encodeURIComponent(d.user)}:${encodeURIComponent(d.pass)}`;
    const rtsp = `rtsp://${auth}@${d.ip}:${d.rtspPort || 554}/Streaming/Channels/101`;
    // Просмотр — только RTSP. Канал разговора (ISAPI TwoWayAudio) для вызывной панели равносилен
    // началу разговора и совпадал с перезагрузками домофонов, поэтому он — в отдельном потоке
    // и открывается только по кнопке «Говорить».
    streams[d.id] = [rtsp];
    streams[`${d.id}_talk`] = [rtsp, `isapi://${auth}@${d.ip}:${d.port}/`];
  }
  const conf = {
    api: { listen: new URL(GO2RTC_URL).host },
    rtsp: { listen: '127.0.0.1:8554' },
    webrtc: GO2RTC_WEBRTC ? { listen: GO2RTC_WEBRTC_LISTEN, candidates: [GO2RTC_WEBRTC] } : {},
    streams,
  };
  const text = JSON.stringify(conf, null, 2);
  let old = '';
  try { old = fs.readFileSync(GO2RTC_CONFIG, 'utf8'); } catch {}
  if (old === text) return;
  fs.writeFileSync(GO2RTC_CONFIG, text, { mode: 0o600 });
  await localRequest(GO2RTC_URL + '/api/restart', 'POST').catch(() => {});
}

function localRequest(url, method, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('Видеосервер не отвечает')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// ---------- ISAPI с Digest-авторизацией ----------
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// Одно постоянное соединение на домофон: не открываем новое TCP-подключение на каждый запрос
const agents = new Map();
function agentFor(dev) {
  const key = `${dev.protocol}://${dev.ip}:${dev.port}`;
  if (!agents.has(key)) {
    const Agent = dev.protocol === 'https' ? https.Agent : http.Agent;
    agents.set(key, new Agent({ keepAlive: true, keepAliveMsecs: 10000, maxSockets: 1, maxFreeSockets: 1, timeout: 30000, rejectUnauthorized: false }));
  }
  return agents.get(key);
}

function rawRequest(dev, method, uri, body, headers, timeout, direct) {
  const lib = dev.protocol === 'https' ? https : http;
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (body) h['Content-Length'] = Buffer.byteLength(body);
    const req = lib.request({
      host: dev.ip, port: dev.port, path: uri, method, headers: h,
      // долгие запросы (считывание карты, загрузка лица) — отдельным соединением, чтобы не занимать общее
      agent: direct ? undefined : agentFor(dev),
      rejectUnauthorized: false, timeout: timeout || 8000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('Таймаут: домофон не отвечает (проверьте связь и IP)')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function parseDigest(header) {
  const out = {};
  header.replace(/^Digest\s+/i, '').replace(/(\w+)=("([^"]*)"|([^,]*))/g, (_, k, __, q, v) => {
    out[k.toLowerCase()] = (q !== undefined ? q : v).trim();
  });
  return out;
}

// ---------- бережная работа с домофонами ----------
// Встроенный веб-сервер Hikvision перезагружается, если на него разом сыплются десятки подключений
// (а к тем же домофонам ещё ходит Unitify). Поэтому: к одному домофону — строго по одному запросу,
// открытие двери — вне очереди, частые ответы — из кэша на несколько секунд.
const queues = new Map();
const MAX_QUEUE = 25;
function enqueue(dev, fn, priority) {
  const key = `${dev.ip}:${dev.port}`;
  let q = queues.get(key);
  if (!q) { q = { busy: false, list: [] }; queues.set(key, q); }
  if (!priority && q.list.length >= MAX_QUEUE) return Promise.reject(new DeviceError('Домофон занят обработкой запросов, попробуйте через пару секунд'));
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject };
    if (priority) q.list.unshift(job); else q.list.push(job);
    pump(q);
  });
}
async function pump(q) {
  if (q.busy) return;
  const job = q.list.shift();
  if (!job) return;
  q.busy = true;
  try { job.resolve(await job.fn()); } catch (e) { job.reject(e); }
  setTimeout(() => { q.busy = false; pump(q); }, 300); // пауза между запросами к одному домофону
}

const cache = new Map(), inflight = new Map();
function cached(key, ttl, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ttl) return c.err ? Promise.reject(c.err) : Promise.resolve(c.v);
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().then(
    (v) => { cache.set(key, { t: Date.now(), v }); inflight.delete(key); return v; },
    (e) => { cache.set(key, { t: Date.now(), err: e }); inflight.delete(key); throw e; },
  );
  inflight.set(key, p);
  return p;
}
function invalidate(dev) {
  for (const k of cache.keys()) if (k.startsWith(dev.id + ':') && !k.endsWith(':snap')) cache.delete(k);
}
// полностью забыть кэш домофона (после изменения подключения или удаления)
function forget(dev) {
  for (const k of cache.keys()) if (k.startsWith(dev.id + ':')) cache.delete(k);
}

function isapi(dev, method, uri, body, contentType = 'application/xml', timeout, opts = {}) {
  // журнал каждого обращения к домофону — чтобы видеть, что именно на него нагружает
  console.log(`${new Date().toISOString().slice(11, 19)} ${dev.ip} ${method} ${uri.split('?')[0]}`);
  const run = () => isapiDirect(dev, method, uri, body, contentType, timeout, opts.direct);
  return opts.direct ? run() : enqueue(dev, run, opts.priority);
}

async function isapiDirect(dev, method, uri, body, contentType = 'application/xml', timeout, direct) {
  const headers = body ? { 'Content-Type': contentType } : {};
  const first = await rawRequest(dev, method, uri, body, headers, timeout, direct);
  if (first.status !== 401) return first;
  const wa = [].concat(first.headers['www-authenticate'] || []).join(', ');
  let auth;
  if (/digest/i.test(wa)) {
    const p = parseDigest(wa.slice(wa.toLowerCase().indexOf('digest')));
    const nc = '00000001';
    const cnonce = crypto.randomBytes(8).toString('hex');
    const qop = p.qop ? p.qop.split(',')[0].trim() : '';
    const ha1 = md5(`${dev.user}:${p.realm}:${dev.pass}`);
    const ha2 = md5(`${method}:${uri}`);
    const response = qop
      ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
      : md5(`${ha1}:${p.nonce}:${ha2}`);
    auth = `Digest username="${dev.user}", realm="${p.realm}", nonce="${p.nonce}", uri="${uri}", ` +
      `response="${response}"` + (p.opaque !== undefined ? `, opaque="${p.opaque}"` : '') +
      (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : '') + ', algorithm=MD5';
  } else {
    auth = 'Basic ' + Buffer.from(`${dev.user}:${dev.pass}`).toString('base64');
  }
  return rawRequest(dev, method, uri, body, { ...headers, Authorization: auth }, timeout, direct);
}

const SUB_STATUS = {
  badAuthorization: 'неверный логин или пароль домофона',
  nameIsOverlong: 'слишком длинное имя (домофон принимает до 32 байт)',
  userPasswordAlreadyExist: 'такой PIN-код уже есть у другого жителя на этом домофоне — укажите другой',
  passwordAlreadyExist: 'такой PIN-код уже есть у другого жителя на этом домофоне — укажите другой',
  employeeNoAlreadyExist: 'житель с таким номером уже есть',
  cardNoAlreadyExist: 'такая карта уже привязана',
  cardAlreadyExist: 'такая карта уже привязана',
  employeeNoNotExist: 'житель не найден',
  cardNoNotExist: 'карта не найдена',
  userNotExist: 'житель не найден',
  faceLibNotExist: 'библиотека лиц не найдена',
  pictureSizeExceed: 'фото слишком большое',
  noFace: 'на фото не найдено лицо',
  pictureModelingFailed: 'на фото не удалось распознать лицо — нужно чёткое фото анфас, лицо крупно',
  modelingFailed: 'на фото не удалось распознать лицо — нужно чёткое фото анфас, лицо крупно',
  faceQualityTooLow: 'низкое качество фото лица',
  invalidContent: 'некорректные данные',
  notSupport: 'устройство не поддерживает эту функцию',
  methodNotAllowed: 'устройство не поддерживает эту функцию',
  deviceBusy: 'устройство занято, попробуйте ещё раз',
  operationTimeout: 'истекло время ожидания',
};

class DeviceError extends Error {}

function isapiError(r) {
  if (r.status === 401) return 'Неверный логин или пароль домофона';
  if (r.status === 403) return 'Доступ запрещён (нет прав или вход временно заблокирован)';
  const t = r.body.toString('utf8');
  let sub = (/<subStatusCode>([^<]*)</.exec(t) || [])[1];
  let st = (/<statusString>([^<]*)</.exec(t) || [])[1];
  let msg = (/"errorMsg"\s*:\s*"([^"]*)"/.exec(t) || [])[1];
  if (!sub) sub = (/"subStatusCode"\s*:\s*"([^"]*)"/.exec(t) || [])[1];
  if (!st) st = (/"statusString"\s*:\s*"([^"]*)"/.exec(t) || [])[1];
  if (sub && SUB_STATUS[sub]) return 'Домофон: ' + SUB_STATUS[sub];
  return `Ошибка домофона (HTTP ${r.status})` + (st ? `: ${st}` : '') + (sub ? ` / ${sub}` : '') + (msg ? ` — ${msg}` : '');
}

async function isapiJson(dev, method, uri, obj) {
  const r = await isapi(dev, method, uri, obj ? JSON.stringify(obj) : undefined, 'application/json');
  if (r.status < 200 || r.status >= 300) throw new DeviceError(isapiError(r));
  const t = r.body.toString('utf8');
  let data = {};
  try { data = t ? JSON.parse(t) : {}; } catch { return { raw: t }; }
  if (data.statusCode && data.statusCode !== 1 && data.subStatusCode && data.subStatusCode !== 'ok') {
    throw new DeviceError(isapiError({ status: r.status, body: r.body }));
  }
  return data;
}

async function isapiXml(dev, method, uri, xml, opts) {
  const r = await isapi(dev, method, uri, xml, 'application/xml', undefined, opts);
  if (r.status < 200 || r.status >= 300) throw new DeviceError(isapiError(r));
  return r.body.toString('utf8');
}
const xmlTag = (xml, t) => (new RegExp(`<${t}>([^<]*)</${t}>`).exec(xml) || [])[1] || '';

// ---------- функции домофона ----------
const DOOR_CMDS = ['open', 'close', 'alwaysOpen', 'alwaysClose', 'visitorCallLadder', 'householdCallLadder'];
async function doorControl(dev, door, cmd) {
  const body = '<?xml version="1.0" encoding="UTF-8"?>' +
    `<RemoteControlDoor version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema"><cmd>${cmd}</cmd></RemoteControlDoor>`;
  await isapiXml(dev, 'PUT', `/ISAPI/AccessControl/RemoteControl/door/${door}`, body, { priority: true });
  return { ok: true };
}

async function deviceStatus(dev) {
  const r = await isapi(dev, 'GET', '/ISAPI/System/deviceInfo');
  if (r.status !== 200) return { online: r.status !== 0, ok: false, error: isapiError(r) };
  const x = r.body.toString('utf8');
  return { online: true, ok: true, model: xmlTag(x, 'model'), serial: xmlTag(x, 'serialNumber'), firmware: xmlTag(x, 'firmwareVersion'), deviceName: xmlTag(x, 'deviceName') };
}

async function deviceInfo(dev) {
  const x = await isapiXml(dev, 'GET', '/ISAPI/System/deviceInfo');
  const t = await isapiXml(dev, 'GET', '/ISAPI/System/time').catch(() => '');
  const users = await isapiJson(dev, 'GET', '/ISAPI/AccessControl/UserInfo/Count?format=json').catch(() => ({}));
  const cards = await isapiJson(dev, 'GET', '/ISAPI/AccessControl/CardInfo/Count?format=json').catch(() => ({}));
  return {
    model: xmlTag(x, 'model'), serial: xmlTag(x, 'serialNumber'), firmware: xmlTag(x, 'firmwareVersion'),
    firmwareDate: xmlTag(x, 'firmwareReleasedDate'), mac: xmlTag(x, 'macAddress'), deviceName: xmlTag(x, 'deviceName'),
    deviceType: xmlTag(x, 'subDeviceType') || xmlTag(x, 'deviceType'),
    time: xmlTag(t, 'localTime'), timeZone: xmlTag(t, 'timeZone'), timeMode: xmlTag(t, 'timeMode'),
    users: users.UserInfoCount?.userNumber, usersWithCard: users.UserInfoCount?.bindCardUserNumber,
    usersWithFace: users.UserInfoCount?.bindFaceUserNumber, cards: cards.CardInfoCount?.cardNumber,
  };
}

async function setTime(dev, localTime, tzMinutes) {
  // tzMinutes — getTimezoneOffset() браузера: для UTC+6 это -360 → у Hikvision "CST-6:00:00"
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(localTime)) throw new DeviceError('Некорректное время');
  const m = Math.abs(Number(tzMinutes) || 0);
  const tz = `CST${Number(tzMinutes) >= 0 ? '+' : '-'}${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:00`;
  const body = '<?xml version="1.0" encoding="UTF-8"?><Time version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">' +
    `<timeMode>manual</timeMode><localTime>${localTime}</localTime><timeZone>${tz}</timeZone></Time>`;
  await isapiXml(dev, 'PUT', '/ISAPI/System/time', body);
  return { ok: true };
}

async function callStatus(dev) {
  const d = await isapiJson(dev, 'GET', '/ISAPI/VideoIntercom/callStatus?format=json');
  return { status: d.CallStatus?.status || 'unknown' };
}
async function callSignal(dev, cmdType) {
  await isapiJson(dev, 'PUT', '/ISAPI/VideoIntercom/callSignal?format=json', { CallSignal: { cmdType } });
  return { ok: true };
}

// --- жители ---
const sid = () => crypto.randomBytes(8).toString('hex');
const empOk = (e) => /^\d{1,32}$/.test(String(e));
const dt = (s, def) => (/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?$/.test(s || '') ? (s.length === 10 ? s + 'T00:00:00' : s.length === 16 ? s + ':00' : s) : def);

async function listUsers(dev, q, page) {
  const cond = { searchID: sid(), searchResultPosition: page * 30, maxResults: 30 };
  if (q) cond.fuzzySearch = String(q).slice(0, 32);
  const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/UserInfo/Search?format=json', { UserInfoSearchCond: cond });
  const s = d.UserInfoSearch || {};
  return {
    total: s.totalMatches || 0,
    users: (s.UserInfo || []).map((u) => ({
      employeeNo: u.employeeNo, name: u.name, room: u.roomNumber ?? '', floor: u.floorNumber ?? '',
      begin: u.Valid?.beginTime, end: u.Valid?.endTime, enabled: u.Valid?.enable,
      cards: u.numOfCard || 0, faces: u.numOfFace || 0, hasPin: !!u.password,
    })),
  };
}

function userBody(b, employeeNo) {
  const u = {
    employeeNo: String(employeeNo), name: nameForDevice(b.name), userType: 'normal',
    Valid: { enable: true, beginTime: dt(b.begin, '2025-01-01T00:00:00'), endTime: dt(b.end, '2037-12-31T23:59:59'), timeType: 'local' },
    doorRight: '1', RightPlan: [{ doorNo: 1, planTemplateNo: '1' }],
  };
  if (b.room !== undefined && b.room !== '') u.roomNumber = Number(b.room);
  if (b.floor !== undefined && b.floor !== '') u.floorNumber = Number(b.floor);
  if (b.pin) u.password = String(b.pin);
  return { UserInfo: u };
}
// Домофон принимает имя до 32 байт UTF-8 (русская буква — 2 байта): обрезаем, не разрывая символы
function nameForDevice(name) {
  let out = '';
  for (const ch of String(name || '').trim()) {
    if (Buffer.byteLength(out + ch, 'utf8') > 32) break;
    out += ch;
  }
  return out.trim();
}

function validateUser(b) {
  if (!String(b.name || '').trim()) return 'Укажите имя';
  if (b.room !== undefined && b.room !== '' && !(Number(b.room) >= 1 && Number(b.room) <= 9999)) return 'Квартира: 1–9999';
  if (b.floor !== undefined && b.floor !== '' && !(Number(b.floor) >= 0 && Number(b.floor) <= 999)) return 'Этаж: 0–999';
  if (b.pin && !/^\d{4,8}$/.test(b.pin)) return 'PIN-код: 4–8 цифр';
  return null;
}

async function listCards(dev, employeeNo) {
  const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/CardInfo/Search?format=json', {
    CardInfoSearchCond: { searchID: sid(), searchResultPosition: 0, maxResults: 30, EmployeeNoList: [{ employeeNo: String(employeeNo) }] },
  });
  return (d.CardInfoSearch?.CardInfo || []).map((c) => ({ cardNo: c.cardNo, type: c.cardType }));
}

async function captureCard(dev) {
  // Ждём, пока к считывателю домофона приложат карту
  const r = await isapi(dev, 'GET', '/ISAPI/AccessControl/CaptureCardInfo?format=json', undefined, undefined, 25000, { direct: true });
  if (r.status !== 200) throw new DeviceError(isapiError(r));
  const t = r.body.toString('utf8');
  const no = (/"cardNo"\s*:\s*"([^"]+)"/.exec(t) || /<cardNo>([^<]+)</.exec(t) || [])[1];
  if (!no) throw new DeviceError('Карта не считана — приложите карту к домофону и попробуйте снова');
  return { cardNo: no };
}

async function setFace(dev, employeeNo, jpeg) {
  const boundary = '----panel' + sid();
  const meta = JSON.stringify({ faceLibType: 'blackFD', FDID: '1', FPID: String(employeeNo) });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="FaceDataRecord"\r\nContent-Type: application/json\r\n\r\n${meta}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="img"; filename="face.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    jpeg, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const r = await isapi(dev, 'PUT', '/ISAPI/Intelligent/FDLib/FDSetUp?format=json', body, `multipart/form-data; boundary=${boundary}`, 20000, { direct: true });
  const t = r.body.toString('utf8');
  if (r.status < 200 || r.status >= 300 || (/"statusCode"\s*:\s*(\d+)/.exec(t) || [])[1] > 1) throw new DeviceError(isapiError(r));
  return { ok: true };
}

// --- журнал событий ---
const EVENT_NAMES = {
  '5:1': 'Проход по карте', '5:2': 'Проход по карте и PIN', '5:3': 'Неверный PIN к карте', '5:6': 'Карта без доступа',
  '5:7': 'Карта вне расписания', '5:8': 'Карта просрочена', '5:9': 'Неизвестная карта',
  '5:21': 'Замок открыт', '5:22': 'Замок закрыт', '5:23': 'Нажата кнопка выхода', '5:24': 'Кнопка выхода отпущена',
  '5:25': 'Дверь открылась', '5:26': 'Дверь закрылась', '5:27': 'Дверь открыта силой', '5:28': 'Дверь долго открыта',
  '5:38': 'Проход по отпечатку', '5:39': 'Отпечаток не распознан', '5:75': 'Проход по лицу', '5:76': 'Лицо не распознано',
  '3:1024': 'Дверь открыта удалённо (панель/приложение)', '3:1025': 'Дверь закрыта удалённо',
  '3:1026': 'Удалённо: дверь «всегда открыта»', '3:1027': 'Удалённо: дверь «всегда закрыта»',
  '3:80': 'Вход в настройки на устройстве', '3:90': 'Удалённый вход в систему', '3:123': 'Удалённое изменение настроек',
  '3:126': 'Удалённая перезагрузка', '1:1028': 'Тревога: взлом корпуса', '2:39': 'Нет сети',
};
async function listEvents(dev, from, to, page, employeeNo) {
  const cond = (pos, max) => ({
    AcsEventCond: {
      searchID: sid(), searchResultPosition: pos, maxResults: max, major: 0, minor: 0, startTime: from, endTime: to,
      ...(employeeNo ? { employeeNoString: String(employeeNo) } : {}),
    },
  });
  // Домофон отдаёт события от старых к новым — сначала узнаём общее количество, потом берём «хвост»
  const first = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/AcsEvent?format=json', cond(0, 1));
  const total = first.AcsEvent?.totalMatches || 0;
  const end = total - page * 30;
  if (end <= 0) return { total, events: [] };
  const start = Math.max(0, end - 30);
  const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/AcsEvent?format=json', cond(start, end - start));
  const list = (d.AcsEvent?.InfoList || []).map((e) => ({
    time: e.time, major: e.major, minor: e.minor,
    text: EVENT_NAMES[`${e.major}:${e.minor}`] || `Событие ${e.major}/${e.minor}`,
    name: e.name || '', employeeNo: e.employeeNoString || '', cardNo: e.cardNo || '', door: e.doorNo || '',
    remote: e.remoteHostAddr || '', netUser: e.netUser || '', picture: e.pictureURL || '',
  })).reverse();
  return { total, events: list };
}

// ---------- HTTP ----------
// Сессии входа хранятся на диске (только хэши токенов), чтобы после обновления панели не входить заново
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const sessionStore = new Map(); // hash -> expiresAt
try {
  for (const [h, exp] of Object.entries(JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')))) if (exp > Date.now()) sessionStore.set(h, exp);
} catch {}
const saveSessions = () => {
  try { fs.writeFileSync(SESSIONS_FILE, JSON.stringify(Object.fromEntries(sessionStore)), { mode: 0o600 }); } catch {}
};
const sessions = {
  has: (t) => { const exp = t && sessionStore.get(hashToken(t)); return !!exp && exp > Date.now(); },
  add: (t) => { sessionStore.set(hashToken(t), Date.now() + SESSION_TTL); saveSessions(); },
  delete: (t) => { sessionStore.delete(hashToken(t)); saveSessions(); },
  clear: () => { sessionStore.clear(); saveSessions(); },
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // шрифты админки — с Google Fonts; скрипты — только свои (библиотека QR лежит в public/vendor)
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, code, obj, extraHeaders) {
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(obj));
}

// Адрес клиента: за Caddy на этой же машине — из X-Forwarded-For (последний — тот, что дописал сам прокси)
function clientIp(req) {
  const direct = req.socket.remoteAddress || '';
  if (TRUST_PROXY && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(direct) && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',').pop().trim();
  }
  return direct;
}
// Защита от перебора пароля панели: не больше 10 ошибок за 15 минут с одного адреса
const LOGIN_WINDOW = 15 * 60e3, LOGIN_MAX_FAILS = 10;
const loginFails = new Map(); // ip -> { n, until }
setInterval(() => { const now = Date.now(); for (const [ip, f] of loginFails) if (f.until < now) loginFails.delete(ip); }, 60e3).unref();
const loginBlocked = (ip) => { const f = loginFails.get(ip); return !!f && f.n >= LOGIN_MAX_FAILS && f.until > Date.now(); };
function loginFailed(ip) {
  const f = loginFails.get(ip);
  const cur = f && f.until > Date.now() ? f : { n: 0 };
  loginFails.set(ip, { n: cur.n + 1, until: Date.now() + LOGIN_WINDOW });
}
function readBody(req, limit = 1e5) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('Слишком большой запрос')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const b = await readBody(req);
  try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { throw new Error('Некорректный JSON'); }
}
function sessionOf(req) {
  if (req.headers['x-session']) return req.headers['x-session'];
  const m = /(?:^|;\s*)panel_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : '';
}
function authorized(req) {
  if (!cfg.adminPassword) return true;
  return sessions.has(sessionOf(req));
}
function newToken() {
  const t = crypto.randomBytes(24).toString('hex'); sessions.add(t); return t;
}
const sessionCookie = (t) => ({ 'Set-Cookie': `panel_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` });

function validateDevice(b, partial) {
  const ipOk = /^[a-zA-Z0-9.\-:]+$/.test(String(b.ip || ''));
  if (!partial || b.ip !== undefined) if (!ipOk) return 'Укажите корректный IP или адрес';
  for (const k of ['port', 'rtspPort']) if (b[k] !== undefined && b[k] !== '' && !(Number(b[k]) > 0 && Number(b[k]) < 65536)) return 'Некорректный порт';
  if (b.door !== undefined && b.door !== '' && !(Number(b.door) >= 1 && Number(b.door) <= 16)) return 'Номер двери 1–16';
  if (b.protocol !== undefined && !['http', 'https'].includes(b.protocol)) return 'Протокол: http или https';
  if (b.user !== undefined && !String(b.user).trim()) return 'Укажите логин домофона';
  if (b.kind !== undefined && !['entrance', 'gate'].includes(b.kind)) return 'Тип: подъезд или калитка';
  if (b.kind === 'entrance' && !(Number(b.entrance) >= 1 && Number(b.entrance) <= 99)) return 'Укажите номер подъезда';
  return null;
}
function applyRole(dev, b) {
  if (b.kind !== undefined) {
    dev.kind = b.kind;
    dev.entrance = b.kind === 'entrance' ? Number(b.entrance) : null;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// Снимок камеры — не чаще раза в минуту на домофон: частые снимки совпадали с перезагрузками домофонов
const snapshotOf = (dev) => cached(`${dev.id}:snap`, 60000, () => isapi(dev, 'GET', '/ISAPI/Streaming/channels/101/picture'));
// Живое видео через go2rtc. talk — поток с каналом разговора (открывается только по кнопке «Говорить»)
async function webrtcAnswer(dev, offer, talk) {
  if (!GO2RTC_URL) throw Object.assign(new Error('Видеосервер не настроен — работает режим снимков'), { status: 501 });
  const src = talk ? `${dev.id}_talk` : dev.id;
  const r = await localRequest(`${GO2RTC_URL}/api/webrtc?src=${encodeURIComponent(src)}`, 'POST', offer, { 'Content-Type': 'application/json' });
  if (r.status !== 200) throw Object.assign(new Error('Видео недоступно: ' + r.body.toString('utf8').slice(0, 200)), { status: 502 });
  return r.body;
}

// Раздача файлов из public/ (админка и приложение жителя)
function serveStatic(req, res, p) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
  if (p === '/app') { res.writeHead(301, { Location: '/app/' }); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(p.endsWith('/') ? p + 'index.html' : p); } catch { res.writeHead(400); return res.end(); }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (e, data) => {
    if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

async function deviceApi(req, res, dev, rest, url) {
  const M = req.method;
  let m;
  // после изменений (жители, карты, лица, время) сбрасываем кэш этого домофона
  if (M !== 'GET' && !['webrtc', 'open', 'door', 'call', 'capture-card'].includes(rest)) res.on('finish', () => invalidate(dev));

  // --- видео ---
  if (rest === 'snapshot' && M === 'GET') {
    const r = await snapshotOf(dev);
    if (r.status !== 200) return send(res, 502, { error: isapiError(r) });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    return res.end(r.body);
  }
  if (rest === 'webrtc' && M === 'POST') {
    try {
      const answer = await webrtcAnswer(dev, await readBody(req, 2e5), url.searchParams.get('talk') === '1');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(answer);
    } catch (e) { return send(res, e.status || 502, { error: e.message }); }
  }
  if (rest === 'pic' && M === 'GET') {
    // картинка события: разрешаем только адреса этого же домофона
    let u;
    try { u = new URL(url.searchParams.get('u') || ''); } catch { return send(res, 400, { error: 'Некорректная ссылка' }); }
    if (u.hostname !== dev.ip) return send(res, 400, { error: 'Чужой адрес' });
    const r = await isapi(dev, 'GET', u.pathname + u.search);
    if (r.status !== 200) return send(res, 502, { error: isapiError(r) });
    res.writeHead(200, { 'Content-Type': r.headers['content-type'] || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    return res.end(r.body);
  }

  // --- двери, звонки, устройство ---
  if (rest === 'open' && M === 'POST') {
    const b = await readJson(req);
    const door = Number(b.door) || dev.door || 1;
    return send(res, 200, await doorControl(dev, door, 'open'));
  }
  if (rest === 'door' && M === 'POST') {
    const b = await readJson(req);
    if (!DOOR_CMDS.includes(b.cmd)) return send(res, 400, { error: 'Неизвестная команда' });
    return send(res, 200, await doorControl(dev, Number(b.door) || 1, b.cmd));
  }
  if (rest === 'status' && M === 'GET') return send(res, 200, await cached(`${dev.id}:status`, 60000, () => deviceStatus(dev)));
  if (rest === 'info' && M === 'GET') return send(res, 200, await cached(`${dev.id}:info`, 300000, () => deviceInfo(dev)));
  if (rest === 'call' && M === 'GET') return send(res, 200, await cached(`${dev.id}:call`, 5000, () => callStatus(dev)));
  if (rest === 'call' && M === 'POST') {
    const b = await readJson(req);
    if (!['answer', 'hangUp', 'reject', 'cancel'].includes(b.cmd)) return send(res, 400, { error: 'Неизвестная команда' });
    return send(res, 200, await callSignal(dev, b.cmd));
  }
  if (rest === 'time' && M === 'POST') {
    const b = await readJson(req);
    return send(res, 200, await setTime(dev, String(b.localTime || ''), b.tzOffset));
  }
  if (rest === 'reboot' && M === 'POST') {
    await isapiXml(dev, 'PUT', '/ISAPI/System/reboot');
    return send(res, 200, { ok: true });
  }

  // --- жители ---
  if (rest === 'users' && M === 'GET') {
    return send(res, 200, await listUsers(dev, url.searchParams.get('q') || '', Math.max(0, Number(url.searchParams.get('page')) || 0)));
  }
  if (rest === 'users' && M === 'POST') {
    const b = await readJson(req);
    const err = validateUser(b); if (err) return send(res, 400, { error: err });
    const emp = b.employeeNo ? String(b.employeeNo) : String(Date.now()).slice(-9);
    if (!empOk(emp)) return send(res, 400, { error: 'Номер жителя — только цифры' });
    await isapiJson(dev, 'POST', '/ISAPI/AccessControl/UserInfo/Record?format=json', userBody(b, emp));
    return send(res, 201, { ok: true, employeeNo: emp });
  }
  if ((m = /^users\/(\d{1,32})$/.exec(rest))) {
    const emp = m[1];
    if (M === 'PUT') {
      const b = await readJson(req);
      const err = validateUser(b); if (err) return send(res, 400, { error: err });
      await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/UserInfo/Modify?format=json', userBody(b, emp));
      return send(res, 200, { ok: true });
    }
    if (M === 'DELETE') {
      await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/UserInfo/Delete?format=json',
        { UserInfoDelCond: { EmployeeNoList: [{ employeeNo: emp }] } });
      return send(res, 200, { ok: true });
    }
  }
  if ((m = /^users\/(\d{1,32})\/cards$/.exec(rest))) {
    if (M === 'GET') return send(res, 200, { cards: await listCards(dev, m[1]) });
    if (M === 'POST') {
      const b = await readJson(req);
      const no = String(b.cardNo || '').trim();
      if (!/^[0-9A-Za-z]{1,32}$/.test(no)) return send(res, 400, { error: 'Номер карты: цифры/латиница, до 32 символов' });
      await isapiJson(dev, 'POST', '/ISAPI/AccessControl/CardInfo/Record?format=json',
        { CardInfo: { employeeNo: m[1], cardNo: no, cardType: 'normalCard' } });
      return send(res, 201, { ok: true });
    }
  }
  if ((m = /^cards\/([0-9A-Za-z]{1,32})$/.exec(rest)) && M === 'DELETE') {
    await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/CardInfo/Delete?format=json',
      { CardInfoDelCond: { CardNoList: [{ cardNo: m[1] }] } });
    return send(res, 200, { ok: true });
  }
  if (rest === 'capture-card' && M === 'POST') return send(res, 200, await captureCard(dev));
  if ((m = /^users\/(\d{1,32})\/face$/.exec(rest))) {
    if (M === 'PUT') {
      const jpeg = await readBody(req, 3e6);
      if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return send(res, 400, { error: 'Нужна фотография в формате JPEG' });
      return send(res, 200, await setFace(dev, m[1], jpeg));
    }
    if (M === 'DELETE') {
      await isapiJson(dev, 'PUT', '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD',
        { FPID: [{ value: m[1] }] });
      return send(res, 200, { ok: true });
    }
  }

  // --- журнал ---
  if (rest === 'events' && M === 'GET') {
    const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d([+-]\d\d:\d\d|Z)?$/;
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!iso.test(from || '') || !iso.test(to || '')) return send(res, 400, { error: 'Некорректный период' });
    const pg = Math.max(0, Number(url.searchParams.get('page')) || 0);
    return send(res, 200, await cached(`${dev.id}:ev:${from}:${to}:${pg}`, 60000, () => listEvents(dev, from, to, pg)));
  }

  return send(res, 404, { error: 'Не найдено' });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // приложение жителей и страницы оплаты доступны и здесь (для проверки из сети Tailscale)
    if (p.startsWith('/api/app/')) return void (await routes.app(req, res, p, url));
    if (p.startsWith('/pay/') || p.startsWith('/api/pay/')) { if (await routes.pay(req, res, p)) return; }
    if (p.startsWith('/api/')) {
      if (p === '/api/login' && req.method === 'POST') {
        const b = await readJson(req);
        if (!cfg.adminPassword) return send(res, 200, { token: '' });
        const ip = clientIp(req);
        if (loginBlocked(ip)) return send(res, 429, { error: 'Слишком много попыток. Попробуйте через 15 минут.' });
        if (!checkPassword(b.password, cfg.adminPassword)) { loginFailed(ip); return send(res, 401, { error: 'Неверный пароль' }); }
        loginFails.delete(ip);
        const t = newToken();
        return send(res, 200, { token: t }, sessionCookie(t));
      }
      if (p === '/api/logout' && req.method === 'POST') {
        sessions.delete(sessionOf(req));
        return send(res, 200, { ok: true }, { 'Set-Cookie': 'panel_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }
      if (p === '/api/auth') {
        return send(res, 200, {
          required: !!cfg.adminPassword, ok: authorized(req), setup: MANAGED && !cfg.adminPassword,
          video: !!GO2RTC_URL, httpsPort: TLS_DIR ? HTTPS_PORT : 0, publicUrl: PUBLIC_URL,
        });
      }
      if (!authorized(req)) return send(res, 401, { error: 'Нужен вход' });

      if (p === '/api/settings' && req.method === 'GET') {
        return send(res, 200, {
          remote: cfg.remote, hasPassword: !!cfg.adminPassword, managed: MANAGED,
          autostart: !MANAGED && fs.existsSync(STARTUP_FILE), port: PORT,
          addresses: MANAGED ? [BIND_HOST] : tailscaleAddresses(),
        });
      }
      if (p === '/api/settings' && req.method === 'POST') {
        const b = await readJson(req);
        if (MANAGED) { delete b.remote; delete b.autostart; delete b.shutdown; }
        if (b.shutdown) { send(res, 200, { ok: true }); return setTimeout(() => process.exit(0), 300); }
        let pass = cfg.adminPassword;
        if (b.newPassword) {
          if (String(b.newPassword).length < 6) return send(res, 400, { error: 'Пароль — минимум 6 символов' });
          pass = hashPassword(b.newPassword);
        }
        if (b.clearPassword) pass = '';
        if (MANAGED && !pass) return send(res, 400, { error: 'На сервере панель должна быть с паролем' });
        const remote = b.remote !== undefined ? !!b.remote : cfg.remote;
        if (remote && !pass) return send(res, 400, { error: 'Чтобы открыть доступ с других устройств, сначала задайте пароль панели' });
        if (b.autostart !== undefined) {
          try { setAutostart(!!b.autostart); } catch (e) { return send(res, 500, { error: 'Не удалось настроить автозапуск: ' + e.message }); }
        }
        const passChanged = pass !== cfg.adminPassword;
        const remoteChanged = remote !== cfg.remote;
        cfg.adminPassword = pass; cfg.remote = remote; saveCfg();
        let token = '';
        if (passChanged) { sessions.clear(); if (pass) token = newToken(); }
        if (remoteChanged) res.on('finish', () => setTimeout(relisten, 200));
        return send(res, 200, { ok: true, token }, token ? sessionCookie(token) : undefined);
      }

      // жители, счета, платежи
      if (await routes.admin(req, res, p, url)) return;

      const devices = loadDevices();
      if (p === '/api/devices' && req.method === 'GET') return send(res, 200, devices.map(publicView));
      if (p === '/api/devices' && req.method === 'POST') {
        const b = await readJson(req);
        const err = validateDevice(b); if (err) return send(res, 400, { error: err });
        const d = {
          id: crypto.randomUUID(), name: String(b.name || b.ip).slice(0, 80), ip: String(b.ip).trim(),
          port: Number(b.port) || (b.protocol === 'https' ? 443 : 80), protocol: b.protocol === 'https' ? 'https' : 'http',
          rtspPort: Number(b.rtspPort) || 554,
          user: String(b.user || 'admin'), pass: String(b.pass || ''), door: Number(b.door) || 1,
        };
        applyRole(d, b);
        devices.push(d); saveDevices(devices);
        return send(res, 201, publicView(d));
      }
      const m = /^\/api\/devices\/([\w-]+)(?:\/(.+))?$/.exec(p);
      if (m) {
        const dev = devices.find((x) => x.id === m[1]);
        if (!dev) return send(res, 404, { error: 'Домофон не найден' });
        if (!m[2] && req.method === 'PUT') {
          const b = await readJson(req);
          const err = validateDevice(b, true); if (err) return send(res, 400, { error: err });
          for (const k of ['name', 'ip', 'user', 'protocol']) if (b[k] !== undefined) dev[k] = String(b[k]).trim();
          dev.name = (dev.name || dev.ip).slice(0, 80);
          for (const k of ['port', 'door', 'rtspPort']) if (b[k] !== undefined && b[k] !== '') dev[k] = Number(b[k]);
          if (b.pass) dev.pass = String(b.pass);
          applyRole(dev, b);
          saveDevices(devices); forget(dev);
          return send(res, 200, publicView(dev));
        }
        if (!m[2] && req.method === 'DELETE') {
          saveDevices(devices.filter((x) => x.id !== dev.id)); forget(dev);
          return send(res, 200, { ok: true });
        }
        if (m[2]) return await deviceApi(req, res, dev, m[2], url);
      }
      return send(res, 404, { error: 'Не найдено' });
    }

    return serveStatic(req, res, p);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof DeviceError) return send(res, 502, { ok: false, error: e.message });
    const msg = e.code === 'ECONNREFUSED' ? 'Соединение отклонено (неверный порт или протокол?)'
      : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'Домофон недоступен — нет связи с его сетью'
      : e.message;
    send(res, 502, { ok: false, online: false, error: msg });
  }
}

// ---------- жители, счета, платежи, приложение ----------
const { openDb, helpers } = require('./lib/db');
const q = helpers(openDb(DATA_DIR));
const residents = require('./lib/residents')({ q, loadDevices, isapiJson, setFace, DeviceError, dataDir: DATA_DIR });
const publicUrl = () => PUBLIC_URL || `http://${BIND_HOST || 'localhost'}:${APP_PORT}`;
const providers = {
  demo: require('./lib/payments/demo')({ publicUrl }),
  mbank: require('./lib/payments/mbank')({ publicUrl }),
};
const billing = require('./lib/billing')({ q, providers });
const push = require('./lib/push')({ dataDir: DATA_DIR, q, residents, loadDevices });
// звонки с домофонов в приложение — через наш SIP-сервер (Asterisk), адресно в квартиру
const sip = require('./lib/sip')({ dataDir: DATA_DIR, q, residents, loadDevices, push });
sip.start();
const routes = require('./lib/api')({
  q, residents, billing, providers, doorControl, loadDevices, readBody, readJson, send, clientIp, push, sip,
  // снимок для приложения — тот же бережный кэш: не чаще раза в минуту на домофон
  snapshot: (dev) => snapshotOf(dev).then((r) => (r.status === 200 ? r.body : null)).catch(() => null),
  webrtc: webrtcAnswer,
  captureCard,
  // проходы жителя за 30 дней с домофона — не чаще раза в минуту на пару «домофон — житель»
  passes: (dev, emp) => {
    const now = Date.now();
    return cached(`${dev.id}:passes:${emp}`, 60000,
      () => listEvents(dev, isoLocal(new Date(now - 30 * 864e5)), isoLocal(new Date(now + 2 * 864e5)), 0, emp));
  },
  video: () => !!GO2RTC_URL,
});
function isoLocal(d) {
  const p = (n) => String(n).padStart(2, '0'), o = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${o >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(o) / 60))}:${p(Math.abs(o) % 60)}`;
}

// Отдельный сервер только для приложения жителей: никаких маршрутов админки.
// На VPS наружу (через Caddy) выставляется только он: API, оплата, веб-приложение /app и политика конфиденциальности.
const appServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/health') return send(res, 200, { ok: true });
    if (await routes.app(req, res, p, url)) return;
    if (await routes.pay(req, res, p)) return;
    if (p === '/' ) { res.writeHead(302, { Location: '/app/' }); return res.end(); }
    if (p === '/app' || p.startsWith('/app/') || p === '/privacy.html') return serveStatic(req, res, p);
    send(res, 404, { error: 'Не найдено' });
  } catch (e) { if (!res.headersSent) send(res, 500, { error: e.message }); }
});
appServer.on('error', (e) => console.log('Сервер приложения не запущен:', e.message));
appServer.listen(APP_PORT, BIND_HOST || '127.0.0.1', () => console.log(`Приложение жителей: http://${BIND_HOST || 'localhost'}:${APP_PORT}`));

const server = http.createServer(handler);

function listen() {
  server.listen(PORT, hostOf(), () => {
    console.log(`Панель домофонов: http://${BIND_HOST || 'localhost'}:${PORT}` + (cfg.remote ? ' (открыта для других устройств)' : ''));
  });
}
function relisten() {
  server.close(() => listen());
  server.closeAllConnections();
}
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log('Панель уже запущена.'); process.exit(0); }
  throw e;
});
listen();

// HTTPS — нужен браузеру, чтобы дать доступ к микрофону (кнопка «Говорить»)
if (TLS_DIR) {
  try {
    const tls = { key: fs.readFileSync(path.join(TLS_DIR, 'key.pem')), cert: fs.readFileSync(path.join(TLS_DIR, 'cert.pem')) };
    https.createServer(tls, handler).listen(HTTPS_PORT, hostOf(), () => console.log(`HTTPS: https://${BIND_HOST}:${HTTPS_PORT}`));
  } catch (e) { console.log('HTTPS не запущен:', e.message); }
}

syncVideo().catch((e) => console.log('go2rtc:', e.message));

// Docker (docker stop) шлёт SIGTERM — завершаемся сразу, а не через 10 секунд по таймауту
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
