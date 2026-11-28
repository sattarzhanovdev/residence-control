// Админ-панель домофонов Hikvision.
// Браузер не может сам ходить на домофон (CORS + Digest-авторизация),
// поэтому этот сервер на Node.js работает прокси к ISAPI, а видео отдаёт через go2rtc.
//
// Локально (Windows): двойной клик по «Открыть панель.vbs» → http://localhost:8080
// На сервере (Docker): BIND_HOST=100.86.49.22, DATA_DIR=/data, TLS_DIR=/data/tls, GO2RTC_URL=http://127.0.0.1:1984

const http = require('http');
const https = require('https');
const http2 = require('http2');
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
// Публичный адрес приложения жителя — для ссылок-приглашений, когда админка открыта по другому адресу
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const DATA_FILE = path.join(DATA_DIR, 'devices.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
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
}
const publicView = (d) => ({
  id: d.id, name: d.name, ip: d.ip, port: d.port, protocol: d.protocol, rtspPort: d.rtspPort || 554,
  user: d.user, door: d.door, hasPassword: !!d.pass,
});

// ---------- видео через go2rtc ----------
// Конфиг пишем в JSON — это корректный YAML. Пароли домофонов попадают только в этот файл.
async function syncVideo() {
  if (!GO2RTC_URL) return;
  const streams = {};
  for (const d of loadDevices()) {
    const auth = `${encodeURIComponent(d.user)}:${encodeURIComponent(d.pass)}`;
    streams[d.id] = [
      `rtsp://${auth}@${d.ip}:${d.rtspPort || 554}/Streaming/Channels/101`,
      `isapi://${auth}@${d.ip}:${d.port}/`, // двусторонний звук (говорить в домофон)
    ];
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

function rawRequest(dev, method, uri, body, headers, timeout) {
  const lib = dev.protocol === 'https' ? https : http;
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (body) h['Content-Length'] = Buffer.byteLength(body);
    const req = lib.request({
      host: dev.ip, port: dev.port, path: uri, method, headers: h,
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
  setTimeout(() => { q.busy = false; pump(q); }, 60); // короткая пауза между запросами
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
  const run = () => isapiDirect(dev, method, uri, body, contentType, timeout);
  return opts.direct ? run() : enqueue(dev, run, opts.priority);
}

async function isapiDirect(dev, method, uri, body, contentType = 'application/xml', timeout) {
  const headers = body ? { 'Content-Type': contentType } : {};
  const first = await rawRequest(dev, method, uri, body, headers, timeout);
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
  return rawRequest(dev, method, uri, body, { ...headers, Authorization: auth }, timeout);
}

const SUB_STATUS = {
  badAuthorization: 'неверный логин или пароль домофона',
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
    employeeNo: String(employeeNo), name: String(b.name || '').slice(0, 32), userType: 'normal',
    Valid: { enable: true, beginTime: dt(b.begin, '2025-01-01T00:00:00'), endTime: dt(b.end, '2037-12-31T23:59:59'), timeType: 'local' },
    doorRight: '1', RightPlan: [{ doorNo: 1, planTemplateNo: '1' }],
  };
  if (b.room !== undefined && b.room !== '') u.roomNumber = Number(b.room);
  if (b.floor !== undefined && b.floor !== '') u.floorNumber = Number(b.floor);
  if (b.pin) u.password = String(b.pin);
  return { UserInfo: u };
}
function validateUser(b) {
  if (!String(b.name || '').trim()) return 'Укажите имя';
  if (b.room !== undefined && b.room !== '' && !(Number(b.room) >= 1 && Number(b.room) <= 9999)) return 'Квартира: 1–9999';
  if (b.floor !== undefined && b.floor !== '' && !(Number(b.floor) >= 0 && Number(b.floor) <= 999)) return 'Этаж: 0–999';
  if (b.pin && !/^\d{4,8}$/.test(b.pin)) return 'PIN-код: 4–8 цифр';
  return null;
}

async function getUser(dev, employeeNo) {
  const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/UserInfo/Search?format=json', {
    UserInfoSearchCond: { searchID: sid(), searchResultPosition: 0, maxResults: 1, EmployeeNoList: [{ employeeNo: String(employeeNo) }] },
  });
  return (d.UserInfoSearch?.UserInfo || []).find((u) => String(u.employeeNo) === String(employeeNo)) || null;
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
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, code, obj, extraHeaders) {
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(obj));
}

// Сессии живут 30 дней (как cookie). Хранятся в памяти: после перезапуска сервера нужно войти заново.
const SESSION_TTL = 30 * 864e5;
const sessions = new Map(); // токен -> время истечения
// Защита от перебора пароля: не больше 10 неудачных попыток за 15 минут с одного адреса.
const LOGIN_WINDOW = 15 * 60e3, LOGIN_MAX_FAILS = 10;
const loginFails = new Map(); // ip -> { n, until }
setInterval(() => {
  const now = Date.now();
  for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
  for (const [ip, f] of loginFails) if (f.until < now) loginFails.delete(ip);
}, 60e3).unref();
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
  const exp = sessions.get(sessionOf(req));
  return !!exp && exp > Date.now();
}
function newToken() {
  const t = crypto.randomBytes(24).toString('hex'); sessions.set(t, Date.now() + SESSION_TTL); return t;
}
function clientIp(req) {
  const direct = req.socket.remoteAddress || '';
  // доверяем X-Forwarded-For только от прокси на этой же машине; берём адрес, который дописал сам прокси (последний)
  if (TRUST_PROXY && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(direct) && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',').pop().trim();
  }
  return direct;
}
const loginBlocked = (ip) => { const f = loginFails.get(ip); return !!f && f.n >= LOGIN_MAX_FAILS && f.until > Date.now(); };
function loginFailed(ip) {
  const f = loginFails.get(ip);
  const cur = f && f.until > Date.now() ? f : { n: 0 };
  loginFails.set(ip, { n: cur.n + 1, until: Date.now() + LOGIN_WINDOW });
}
const TOO_MANY = { error: 'Слишком много попыток. Попробуйте через 15 минут.' };
const sessionCookie = (t) => ({ 'Set-Cookie': `panel_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` });

function validateDevice(b, partial) {
  const ipOk = /^[a-zA-Z0-9.\-:]+$/.test(String(b.ip || ''));
  if (!partial || b.ip !== undefined) if (!ipOk) return 'Укажите корректный IP или адрес';
  for (const k of ['port', 'rtspPort']) if (b[k] !== undefined && b[k] !== '' && !(Number(b[k]) > 0 && Number(b[k]) < 65536)) return 'Некорректный порт';
  if (b.door !== undefined && b.door !== '' && !(Number(b.door) >= 1 && Number(b.door) <= 16)) return 'Номер двери 1–16';
  if (b.protocol !== undefined && !['http', 'https'].includes(b.protocol)) return 'Протокол: http или https';
  if (b.user !== undefined && !String(b.user).trim()) return 'Укажите логин домофона';
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// один снимок раздаётся всем зрителям 2.5 секунды — сколько бы жителей ни смотрели, домофон получает один запрос
async function sendSnapshot(res, dev) {
  const r = await cached(`${dev.id}:snap`, 2500, () => isapi(dev, 'GET', '/ISAPI/Streaming/channels/101/picture'));
  if (r.status !== 200) return send(res, 502, { error: isapiError(r) });
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
  return res.end(r.body);
}
async function proxyWebrtc(req, res, dev) {
  if (!GO2RTC_URL) return send(res, 501, { error: 'Видеосервер не настроен — работает режим снимков' });
  const body = await readBody(req, 2e5);
  const r = await localRequest(`${GO2RTC_URL}/api/webrtc?src=${encodeURIComponent(dev.id)}`, 'POST', body, { 'Content-Type': 'application/json' });
  if (r.status !== 200) return send(res, 502, { error: 'Видео недоступно: ' + r.body.toString('utf8').slice(0, 200) });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(r.body);
}

async function deviceApi(req, res, dev, rest, url) {
  const M = req.method;
  let m;
  // после изменений (жители, карты, лица, время) сбрасываем кэш этого домофона
  if (M !== 'GET' && !['webrtc', 'open', 'door', 'call', 'capture-card'].includes(rest)) res.on('finish', () => invalidate(dev));

  // --- видео ---
  if (rest === 'snapshot' && M === 'GET') return sendSnapshot(res, dev);
  if (rest === 'webrtc' && M === 'POST') return proxyWebrtc(req, res, dev);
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
  if (rest === 'status' && M === 'GET') return send(res, 200, await cached(`${dev.id}:status`, 10000, () => deviceStatus(dev)));
  if (rest === 'info' && M === 'GET') return send(res, 200, await cached(`${dev.id}:info`, 30000, () => deviceInfo(dev)));
  if (rest === 'call' && M === 'GET') return send(res, 200, await cached(`${dev.id}:call`, 4000, () => callStatus(dev)));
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
      removeResidents((x) => x.deviceId === dev.id && x.employeeNo === emp);
      return send(res, 200, { ok: true });
    }
  }
  // доступ жителя к мобильному приложению
  if ((m = /^users\/(\d{1,32})\/app$/.exec(rest))) {
    const r = residents.find((x) => x.deviceId === dev.id && x.employeeNo === m[1]);
    if (M === 'GET') return send(res, 200, appState(r));
    if (M === 'POST') return send(res, 200, inviteResident(dev, m[1], await readJson(req)));
    if (M === 'DELETE') { removeResidents((x) => x === r); return send(res, 200, { ok: true }); }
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
    return send(res, 200, await cached(`${dev.id}:ev:${from}:${to}:${pg}`, 15000, () => listEvents(dev, from, to, pg)));
  }

  return send(res, 404, { error: 'Не найдено' });
}

// ---------- жители в мобильном приложении (/app) ----------
// Администратор приглашает жителя из карточки в «Жителях» → житель по коду задаёт телефон и пароль.
// Житель привязан к одному домофону (своему подъезду) и к своей записи на нём: видит и меняет только своё.
const RES_FILE = path.join(DATA_DIR, 'residents.json');
let residents = [];
try { residents = JSON.parse(fs.readFileSync(RES_FILE, 'utf8')); } catch {}
const saveResidents = () => fs.writeFileSync(RES_FILE, JSON.stringify(residents, null, 2), { encoding: 'utf8', mode: 0o600 });
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const RES_TTL = 365 * 864e5, INVITE_TTL = 7 * 864e5, MAX_CARDS = 5, MAX_RES_SESSIONS = 10;
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex')); // чтобы вход по чужому номеру шёл столько же времени

function phoneNorm(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return /^\d{11,15}$/.test(d) ? d : '';
}
function inviteCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // без похожих 0/O и 1/I
  return [...crypto.randomBytes(8)].map((x) => A[x % 32]).join('');
}
function residentToken(req) {
  if (req.headers['x-resident']) return req.headers['x-resident'];
  const m = /(?:^|;\s*)resident_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : '';
}
function residentOf(req) {
  const tok = residentToken(req);
  if (!tok) return null;
  const h = sha256(tok), now = Date.now();
  return residents.find((r) => (r.sessions || []).some((s) => s.h === h && s.exp > now)) || null;
}
function startResidentSession(r) {
  const t = crypto.randomBytes(24).toString('hex'), now = Date.now();
  r.sessions = [...(r.sessions || []).filter((s) => s.exp > now), { h: sha256(t), exp: now + RES_TTL }].slice(-MAX_RES_SESSIONS);
  saveResidents();
  return t;
}
const resCookie = (t) => ({ 'Set-Cookie': `resident_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${RES_TTL / 1000}` });
const appState = (r) => (!r ? { status: 'none' }
  : { status: r.passHash ? 'active' : 'invited', phone: r.phone || '', inviteExp: r.invite?.exp || 0 });
function inviteResident(dev, emp, b) {
  let r = residents.find((x) => x.deviceId === dev.id && x.employeeNo === emp);
  if (!r) {
    r = { id: crypto.randomUUID(), deviceId: dev.id, employeeNo: emp, phone: '', passHash: '', sessions: [], cardLabels: {}, log: [], created: Date.now() };
    residents.push(r);
  }
  r.name = String(b.name || '').slice(0, 32);
  const code = inviteCode();
  r.invite = { h: sha256(code), exp: Date.now() + INVITE_TTL };
  saveResidents();
  return { ...appState(r), code: `${code.slice(0, 4)}-${code.slice(4)}` };
}
function removeResidents(pred) {
  const before = residents.length;
  residents = residents.filter((x) => !pred(x));
  if (residents.length !== before) saveResidents();
}
function addLog(r, text) {
  r.log = [{ t: Date.now(), text }, ...(r.log || [])].slice(0, 50);
  saveResidents();
}
function isoLocal(d) {
  const p = (n) => String(n).padStart(2, '0'), o = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${o >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(o) / 60))}:${p(Math.abs(o) % 60)}`;
}
const PASS_EVENTS = new Set(['5:1', '5:2', '5:38', '5:75']);

// Приложение Android/iOS (Capacitor) открывает страницу со своего адреса — разрешаем ему ходить в API жителя.
// Вход там по заголовку X-Resident, без cookie, поэтому чужие сайты через это ничего не получат.
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost']);
function appCors(req, res) {
  const o = req.headers.origin;
  if (!o || !APP_ORIGINS.has(o)) return;
  res.setHeader('Access-Control-Allow-Origin', o);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Resident');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}

// ---------- push-уведомления о звонке ----------
// data/push.json: { "fcm": { "serviceAccount": "firebase-service-account.json" },
//                   "apns": { "keyFile": "AuthKey_XXXX.p8", "keyId": "XXXX", "teamId": "YYYY", "bundleId": "...", "production": true } }
// Android — через Firebase Cloud Messaging, iPhone — напрямую в Apple (APNs). Без push.json уведомления выключены.
const pushCfg = { fcm: null, apns: null };
try {
  const pc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'push.json'), 'utf8'));
  if (pc.fcm?.serviceAccount) pushCfg.fcm = JSON.parse(fs.readFileSync(path.resolve(DATA_DIR, pc.fcm.serviceAccount), 'utf8'));
  if (pc.apns?.keyFile) pushCfg.apns = { ...pc.apns, key: fs.readFileSync(path.resolve(DATA_DIR, pc.apns.keyFile), 'utf8') };
  console.log('Push-уведомления:', [pushCfg.fcm && 'Android', pushCfg.apns && 'iPhone'].filter(Boolean).join(' и ') || 'выключены');
} catch (e) { if (e.code !== 'ENOENT') console.log('push.json:', e.message); }

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
let fcmAuth = { token: '', exp: 0 };
async function fcmAccessToken(sa) {
  if (fcmAuth.exp > Date.now() + 60e3) return fcmAuth.token;
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud, iat: now, exp: now + 3600,
  })}`;
  const jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`;
  const r = await fetch(aud, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
  });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) throw new Error(`вход в Firebase не удался (HTTP ${r.status})`);
  fcmAuth = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  return fcmAuth.token;
}
async function sendFcm(deviceToken, title, body, data) {
  const sa = pushCfg.fcm;
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await fcmAccessToken(sa)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      token: deviceToken, data, notification: { title, body },
      android: { priority: 'HIGH', ttl: '30s', notification: { channel_id: 'calls', sound: 'default', visibility: 'PUBLIC' } },
    } }),
  });
  if (r.ok) return 'ok';
  return r.status === 404 ? 'gone' : `HTTP ${r.status}`;
}
let apnsJwt = { token: '', t: 0 };
function sendApns(deviceToken, title, body, data) {
  const a = pushCfg.apns;
  if (Date.now() - apnsJwt.t > 40 * 60e3) { // Apple принимает токен до часа
    const unsigned = `${b64url({ alg: 'ES256', kid: a.keyId })}.${b64url({ iss: a.teamId, iat: Math.floor(Date.now() / 1000) })}`;
    const sig = crypto.sign('SHA256', Buffer.from(unsigned), { key: a.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    apnsJwt = { token: `${unsigned}.${sig}`, t: Date.now() };
  }
  return new Promise((resolve) => {
    const client = http2.connect(a.production === false ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
    const done = (v) => { client.close(); resolve(v); };
    client.on('error', (e) => done(e.message));
    const req = client.request({
      ':method': 'POST', ':path': `/3/device/${deviceToken}`, authorization: `bearer ${apnsJwt.token}`,
      'apns-topic': a.bundleId, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + 30), 'content-type': 'application/json',
    });
    let status = 0, text = '';
    req.setEncoding('utf8');
    req.on('response', (h) => { status = h[':status']; });
    req.on('data', (c) => { text += c; });
    req.on('end', () => done(status === 200 ? 'ok' : status === 410 || /BadDeviceToken|Unregistered/.test(text) ? 'gone' : `HTTP ${status} ${text}`));
    req.on('error', (e) => done(e.message));
    req.setTimeout(10000, () => req.close());
    req.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default', 'interruption-level': 'time-sensitive' }, ...data }));
  });
}
async function notifyCall(dev, subs) {
  let changed = false;
  for (const r of subs) {
    for (const p of [...(r.push || [])]) {
      const sender = p.platform === 'ios' ? pushCfg.apns && sendApns : pushCfg.fcm && sendFcm;
      if (!sender) continue;
      const result = await sender(p.token, 'Звонят в домофон', dev.name, { type: 'call' }).catch((e) => e.message);
      if (result === 'gone') { r.push = r.push.filter((x) => x !== p); changed = true; }
      else if (result !== 'ok') console.log(`push (${p.platform}):`, result);
    }
  }
  if (changed) saveResidents();
}
// Сервер сам следит за звонками только тех домофонов, где есть жители с уведомлениями.
// Ответ берётся из того же кэша на 4 с, что и у открытых приложений, — домофон не получает лишних запросов.
const lastCall = new Map();
let watchingCalls = false;
async function watchCalls() {
  if (watchingCalls || (!pushCfg.fcm && !pushCfg.apns)) return;
  watchingCalls = true;
  try {
    for (const dev of loadDevices()) {
      const subs = residents.filter((r) => r.deviceId === dev.id && r.push?.length);
      if (!subs.length) { lastCall.delete(dev.id); continue; }
      let st;
      try { st = (await cached(`${dev.id}:call`, 4000, () => callStatus(dev))).status; } catch { continue; }
      const prev = lastCall.get(dev.id);
      lastCall.set(dev.id, st);
      if (st === 'ring' && prev !== 'ring') notifyCall(dev, subs).catch((e) => console.log('push:', e.message));
    }
  } finally { watchingCalls = false; }
}
setInterval(watchCalls, 3000).unref();

async function residentApi(req, res, p) {
  const M = req.method, ip = clientIp(req);
  if (p === '/api/r/activate' && M === 'POST') {
    const b = await readJson(req);
    if (loginBlocked(ip)) return send(res, 429, TOO_MANY);
    const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const r = code.length === 8 && residents.find((x) => x.invite && x.invite.h === sha256(code) && x.invite.exp > Date.now());
    if (!r) { loginFailed(ip); return send(res, 400, { error: 'Код не подходит или устарел. Попросите у администратора новое приглашение.' }); }
    const phone = phoneNorm(b.phone);
    if (!phone) return send(res, 400, { error: 'Укажите номер телефона полностью, например +7 700 123 45 67' });
    if (residents.some((x) => x !== r && x.phone === phone)) return send(res, 409, { error: 'Этот номер уже привязан к другому жителю' });
    if (String(b.password || '').length < 6) return send(res, 400, { error: 'Пароль — минимум 6 символов' });
    Object.assign(r, { phone, passHash: hashPassword(b.password), invite: null, sessions: [] });
    const t = startResidentSession(r);
    return send(res, 200, { token: t }, resCookie(t));
  }
  if (p === '/api/r/login' && M === 'POST') {
    const b = await readJson(req);
    if (loginBlocked(ip)) return send(res, 429, TOO_MANY);
    const phone = phoneNorm(b.phone);
    const r = phone && residents.find((x) => x.phone === phone && x.passHash);
    const ok = checkPassword(String(b.password || ''), r ? r.passHash : DUMMY_HASH);
    if (!r || !ok) { loginFailed(ip); return send(res, 401, { error: 'Неверный телефон или пароль' }); }
    const t = startResidentSession(r);
    return send(res, 200, { token: t }, resCookie(t));
  }
  if (p === '/api/r/logout' && M === 'POST') {
    const r = residentOf(req);
    if (r) { const h = sha256(residentToken(req)); r.sessions = r.sessions.filter((s) => s.h !== h); saveResidents(); }
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'resident_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }

  const r = residentOf(req);
  if (!r) return send(res, 401, { error: 'Нужен вход' });
  const dev = loadDevices().find((d) => d.id === r.deviceId);
  if (!dev) return send(res, 410, { error: 'Ваш подъезд отключён от приложения. Обратитесь к администратору.' });
  const emp = r.employeeNo, rest = p.slice('/api/r/'.length);
  let m;

  if (rest === 'me' && M === 'GET') {
    const me = await cached(`${dev.id}:me:${emp}`, 8000, async () => {
      const u = await getUser(dev, emp);
      if (!u) return null;
      const cards = u.numOfCard ? await listCards(dev, emp) : [];
      return {
        name: u.name || '', room: u.roomNumber ?? '', floor: u.floorNumber ?? '', end: u.Valid?.endTime || '',
        enabled: u.Valid?.enable !== false, face: !!u.numOfFace, hasPin: !!u.password, cards: cards.map((c) => c.cardNo),
      };
    });
    if (!me) return send(res, 410, { error: 'Ваш доступ удалён администратором.' });
    return send(res, 200, {
      ...me, cards: me.cards.map((no) => ({ cardNo: no, label: r.cardLabels?.[no] || '' })),
      entrance: dev.name, phone: r.phone, video: !!GO2RTC_URL, httpsPort: TLS_DIR ? HTTPS_PORT : 0, maxCards: MAX_CARDS,
    });
  }
  if (rest === 'open' && M === 'POST') {
    await doorControl(dev, dev.door || 1, 'open');
    addLog(r, 'Дверь открыта из приложения');
    return send(res, 200, { ok: true });
  }
  if (rest === 'snapshot' && M === 'GET') return sendSnapshot(res, dev);
  if (rest === 'webrtc' && M === 'POST') return proxyWebrtc(req, res, dev);
  if (rest === 'call' && M === 'GET') return send(res, 200, await cached(`${dev.id}:call`, 4000, () => callStatus(dev)));
  if (rest === 'call' && M === 'POST') {
    const b = await readJson(req);
    if (!['answer', 'hangUp'].includes(b.cmd)) return send(res, 400, { error: 'Неизвестная команда' });
    return send(res, 200, await callSignal(dev, b.cmd));
  }

  // --- чипы ---
  if (rest === 'capture-card' && M === 'POST') return send(res, 200, await captureCard(dev));
  if (rest === 'cards' && M === 'POST') {
    const b = await readJson(req);
    const no = String(b.cardNo || '').trim(), label = String(b.label || '').trim().slice(0, 40);
    if (!/^[0-9A-Za-z]{1,32}$/.test(no)) return send(res, 400, { error: 'Номер чипа: цифры и латиница, до 32 символов' });
    if ((await listCards(dev, emp)).length >= MAX_CARDS) return send(res, 400, { error: `Можно привязать не больше ${MAX_CARDS} чипов` });
    await isapiJson(dev, 'POST', '/ISAPI/AccessControl/CardInfo/Record?format=json',
      { CardInfo: { employeeNo: emp, cardNo: no, cardType: 'normalCard' } });
    r.cardLabels = { ...r.cardLabels, [no]: label };
    addLog(r, `Добавлен чип ${label ? `«${label}»` : no}`); invalidate(dev);
    return send(res, 201, { ok: true });
  }
  if ((m = /^cards\/([0-9A-Za-z]{1,32})$/.exec(rest)) && (M === 'PUT' || M === 'DELETE')) {
    const no = m[1];
    // удалить можно только свой чип — ISAPI удаляет карту по номеру у любого жителя
    if (!(await listCards(dev, emp)).some((c) => c.cardNo === no)) return send(res, 404, { error: 'Чип не найден' });
    if (M === 'PUT') {
      const b = await readJson(req);
      r.cardLabels = { ...r.cardLabels, [no]: String(b.label || '').trim().slice(0, 40) };
      saveResidents();
      return send(res, 200, { ok: true });
    }
    await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/CardInfo/Delete?format=json', { CardInfoDelCond: { CardNoList: [{ cardNo: no }] } });
    const label = r.cardLabels?.[no];
    if (r.cardLabels) delete r.cardLabels[no];
    addLog(r, `Удалён чип ${label ? `«${label}»` : no}`); invalidate(dev);
    return send(res, 200, { ok: true });
  }

  // --- Face ID и код ---
  if (rest === 'face' && M === 'PUT') {
    const jpeg = await readBody(req, 3e6);
    if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return send(res, 400, { error: 'Нужна фотография в формате JPEG' });
    await setFace(dev, emp, jpeg);
    addLog(r, 'Настроен Face ID'); invalidate(dev);
    return send(res, 200, { ok: true });
  }
  if (rest === 'face' && M === 'DELETE') {
    await isapiJson(dev, 'PUT', '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD', { FPID: [{ value: emp }] });
    addLog(r, 'Face ID отключён'); invalidate(dev);
    return send(res, 200, { ok: true });
  }
  if (rest === 'pin' && M === 'PUT') {
    const b = await readJson(req);
    const pin = String(b.pin || '');
    if (!/^\d{4,8}$/.test(pin)) return send(res, 400, { error: 'Код — от 4 до 8 цифр' });
    const u = await getUser(dev, emp);
    if (!u) return send(res, 410, { error: 'Ваш доступ удалён администратором.' });
    await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/UserInfo/Modify?format=json',
      { UserInfo: { employeeNo: emp, name: u.name, userType: u.userType || 'normal', Valid: u.Valid, password: pin } });
    addLog(r, 'Изменён код для входа'); invalidate(dev);
    return send(res, 200, { ok: true });
  }

  // --- история: свои проходы с домофона + действия в приложении ---
  // --- push-уведомления (приложение Android/iOS присылает токен телефона) ---
  if (rest === 'push' && (M === 'POST' || M === 'DELETE')) {
    const b = await readJson(req);
    const tok = String(b.token || '');
    if (!/^[\w:.-]{20,4096}$/.test(tok)) return send(res, 400, { error: 'Некорректный токен уведомлений' });
    // один телефон — один житель: при входе другим аккаунтом токен переезжает
    for (const x of residents) if (x.push) x.push = x.push.filter((t) => t.token !== tok);
    if (M === 'POST') r.push = [...(r.push || []), { token: tok, platform: b.platform === 'ios' ? 'ios' : 'android', t: Date.now() }].slice(-5);
    saveResidents();
    return send(res, 200, { ok: true, push: !!(pushCfg.fcm || pushCfg.apns) });
  }
  // --- удаление аккаунта (требование App Store и Google Play) ---
  if (rest === 'account' && M === 'DELETE') {
    const b = await readJson(req);
    if (b.face) {
      try {
        await isapiJson(dev, 'PUT', '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD', { FPID: [{ value: emp }] });
      } catch (e) {
        return send(res, 502, { error: `Не удалось удалить лицо с домофона (${e.message}). Аккаунт не удалён — попробуйте позже.` });
      }
    }
    removeResidents((x) => x === r); invalidate(dev);
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'resident_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }

  if (rest === 'history' && M === 'GET') {
    let device = [], deviceError = '';
    try {
      const now = Date.now();
      const ev = await cached(`${dev.id}:hist:${emp}`, 15000,
        () => listEvents(dev, isoLocal(new Date(now - 30 * 864e5)), isoLocal(new Date(now + 2 * 864e5)), 0, emp));
      device = ev.events.map((e) => {
        const label = e.cardNo && r.cardLabels?.[e.cardNo];
        return { t: Date.parse(e.time) || 0, text: e.text + (label ? ` «${label}»` : ''), ok: PASS_EVENTS.has(`${e.major}:${e.minor}`), source: 'device' };
      });
    } catch (e) { deviceError = e.message; }
    const app = (r.log || []).map((x) => ({ t: x.t, text: x.text, ok: true, source: 'app' }));
    const items = [...device, ...app].sort((a, b) => b.t - a.t).slice(0, 80);
    return send(res, 200, { items, deviceError });
  }

  return send(res, 404, { error: 'Не найдено' });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p.startsWith('/api/r/')) {
      appCors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      return await residentApi(req, res, p);
    }
    if (p.startsWith('/api/')) {
      if (p === '/api/login' && req.method === 'POST') {
        const b = await readJson(req);
        if (!cfg.adminPassword) return send(res, 200, { token: '' });
        const ip = clientIp(req);
        if (loginBlocked(ip)) return send(res, 429, TOO_MANY);
        if (!checkPassword(b.password, cfg.adminPassword)) {
          loginFailed(ip);
          return send(res, 401, { error: 'Неверный пароль' });
        }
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
          if (!dev.name) dev.name = dev.ip;
          dev.name = dev.name.slice(0, 80);
          for (const k of ['port', 'door', 'rtspPort']) if (b[k] !== undefined && b[k] !== '') dev[k] = Number(b[k]);
          if (b.pass) dev.pass = String(b.pass);
          saveDevices(devices); forget(dev);
          return send(res, 200, publicView(dev));
        }
        if (!m[2] && req.method === 'DELETE') {
          saveDevices(devices.filter((x) => x.id !== dev.id)); forget(dev);
          removeResidents((x) => x.deviceId === dev.id);
          return send(res, 200, { ok: true });
        }
        if (m[2]) return await deviceApi(req, res, dev, m[2], url);
      }
      return send(res, 404, { error: 'Не найдено' });
    }

    // статика
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
    if (p === '/app') { res.writeHead(301, { Location: '/app/' + url.search }); return res.end(); }
    let rel;
    try { rel = decodeURIComponent(p.endsWith('/') ? p + 'index.html' : p); } catch { res.writeHead(400); return res.end(); }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (e, data) => {
      if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof DeviceError) return send(res, 502, { ok: false, error: e.message });
    const msg = e.code === 'ECONNREFUSED' ? 'Соединение отклонено (неверный порт или протокол?)'
      : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'Домофон недоступен — нет связи с его сетью'
      : e.message;
    send(res, 502, { ok: false, online: false, error: msg });
  }
}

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
