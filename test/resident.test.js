// Тесты приложения жителей (API /api/app): реестр жителей → код входа → двери своего подъезда и калитки,
// ключи (чипы, лицо, код), push-токены, удаление аккаунта, отдельный порт без админки.
// Домофоны в тестах «недоступны» (127.0.0.1:1 — соединение сразу отклоняется): проверяем логику сервера.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 20000 + Math.floor(Math.random() * 2000);
const APP_PORT = PORT + 1;
const ADMIN = `http://127.0.0.1:${PORT}`, APP = `http://127.0.0.1:${APP_PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-res-'));
let proc, admin, dev1, dev2, gate, ivan, petr;

async function req(base, method, url, body, headers = {}) {
  const r = await fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, redirect: 'manual',
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}
const A = (m, u, b) => req(ADMIN, m, u, b, { 'X-Session': admin });
const R = (tok, m, u, b, h = {}) => req(APP, m, u, b, { Authorization: `Bearer ${tok}`, ...h });
async function loginAs(residentId) {
  const { code, phone } = (await A('POST', `/api/residents/${residentId}/code`)).json;
  return (await req(APP, 'POST', '/api/app/login', { phone, code })).json.token;
}

before(async () => {
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ adminPassword: 'admin-pass' }));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), APP_PORT: String(APP_PORT), DATA_DIR: dataDir, BIND_HOST: '', GO2RTC_URL: '',
      TRUST_PROXY: '1', PUBLIC_URL: 'https://app.example.kg/', SIP_CONF_DIR: path.join(dataDir, 'sip'), AMI_PORT: '1', ARI_URL: 'http://127.0.0.1:1' }, stdio: 'pipe',
  });
  for (let i = 0; i < 80; i++) {
    try { await fetch(APP + '/health'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  admin = (await req(ADMIN, 'POST', '/api/login', { password: 'admin-pass' })).json.token;
  const add = async (b) => (await A('POST', '/api/devices', { ip: '127.0.0.1', port: 1, pass: 'x', ...b })).json;
  dev1 = await add({ name: 'Подъезд 1', kind: 'entrance', entrance: 1 });
  dev2 = await add({ name: 'Подъезд 2', kind: 'entrance', entrance: 2 });
  gate = await add({ name: 'Калитка у парковки', kind: 'gate' });
  ivan = (await A('POST', '/api/residents', { name: 'Иван Иванов', entrance: 1, apartment: '12', phone: '0700 111 222' })).json;
  petr = (await A('POST', '/api/residents', { name: 'Пётр Петров', entrance: 2, apartment: '40', phone: '+996 700 333 444' })).json;
});
// ждём, пока сервер закроет базу SQLite, — иначе Windows не даст удалить папку
after(async () => { proc.kill(); await new Promise((r) => proc.once('exit', r)); fs.rmSync(dataDir, { recursive: true, force: true }); });

let tIvan, tPetr;
test('вход по коду из УК: телефон +996, код одноразовый в базе только хэшем', async () => {
  assert.strictEqual(ivan.phone, '+996700111222');
  const { code } = (await A('POST', `/api/residents/${ivan.id}/code`)).json;
  assert.match(code, /^\d{6}$/);
  assert.strictEqual((await req(APP, 'POST', '/api/app/login', { phone: '+996700111222', code: '000000' })).status, 401);
  const ok = await req(APP, 'POST', '/api/app/login', { phone: '0700111222', code });
  assert.strictEqual(ok.status, 200);
  assert.match(ok.json.token, /^[a-f0-9]{64}$/);
  tIvan = ok.json.token;
  tPetr = await loginAs(petr.id);
  assert.strictEqual((await R('bad'.padEnd(64, 'a'), 'GET', '/api/app/me')).status, 401);
});

test('житель видит только двери своего подъезда и калитки', async () => {
  const doors = (await R(tIvan, 'GET', '/api/app/doors')).json;
  assert.deepStrictEqual(doors.map((d) => d.name).sort(), ['Калитка у парковки', 'Подъезд 1']);
  assert.strictEqual((await R(tIvan, 'POST', `/api/app/doors/${dev2.id}/open`)).status, 403);
  assert.strictEqual((await R(tIvan, 'POST', `/api/app/doors/${dev2.id}/webrtc`, { type: 'offer', sdp: 'x' })).status, 403);
  assert.strictEqual((await R(tIvan, 'POST', `/api/app/doors/${dev2.id}/capture-card`)).status, 403);
  // своя дверь: домофон недоступен — понятная ошибка, а не падение
  assert.strictEqual((await R(tIvan, 'POST', `/api/app/doors/${dev1.id}/open`)).status, 502);
  const call = (await R(tIvan, 'GET', '/api/app/call')).json;
  assert.deepStrictEqual(call, { call: null, ringing: null, onCall: null }); // без SIP-сервера звонков нет (неадресные убраны)
});

test('ключи: чипы с названиями, только свои; код и фото проверяются', async () => {
  let k = (await R(tIvan, 'POST', '/api/app/cards', { cardNo: '0012345678', label: 'Брелок' })).json;
  assert.deepStrictEqual(k.cards, [{ cardNo: '0012345678', label: 'Брелок' }]);
  assert.strictEqual((await R(tPetr, 'POST', '/api/app/cards', { cardNo: '0012345678' })).status, 400); // чужая карта
  assert.strictEqual((await R(tPetr, 'DELETE', '/api/app/cards/0012345678')).status, 404);              // чужой чип не удалить
  k = (await R(tIvan, 'PUT', '/api/app/cards/0012345678', { label: 'Ключи от дома' })).json;
  assert.strictEqual(k.cards[0].label, 'Ключи от дома');
  for (let i = 1; i <= 4; i++) await R(tIvan, 'POST', '/api/app/cards', { cardNo: `99${i}` });
  assert.strictEqual((await R(tIvan, 'POST', '/api/app/cards', { cardNo: '996' })).status, 400);          // не больше 5
  assert.strictEqual((await R(tIvan, 'DELETE', '/api/app/cards/991')).status, 200);
  assert.strictEqual((await R(tIvan, 'PUT', '/api/app/pin', { pin: '12' })).status, 400);
  assert.strictEqual((await R(tIvan, 'PUT', '/api/app/pin', { pin: '482915' })).json.hasPin, true);
  const notJpeg = await fetch(APP + '/api/app/face', { method: 'PUT', headers: { Authorization: `Bearer ${tIvan}`, 'Content-Type': 'image/jpeg' }, body: 'hello' });
  assert.strictEqual(notJpeg.status, 400);
  const me = (await R(tIvan, 'GET', '/api/app/me')).json;
  assert.strictEqual(me.keys.cards.length, 4);
  assert.strictEqual(me.resident.entrance, 1);
});

test('история: действия в приложении и неудачная попытка открыть', async () => {
  const h = await R(tIvan, 'GET', '/api/app/history');
  assert.ok(Array.isArray(h.json));
  const texts = h.json.map((x) => x.text);
  assert.ok(texts.includes('Добавлен чип') && texts.includes('Изменён код для входа') && texts.includes('Дверь не открылась'));
  assert.ok(h.json.every((x) => x.at && 'door' in x && 'ok' in x)); // формат, который ждёт приложение Expo
});

test('push-токены и настройки приложения', async () => {
  const cfg = (await req(APP, 'GET', '/api/app/config')).json;
  assert.deepStrictEqual(Object.keys(cfg.features).sort(), ['calls', 'maxCards', 'push', 'video']);
  assert.strictEqual((await R(tIvan, 'POST', '/api/app/push', { token: 'short' })).status, 400);
  assert.strictEqual((await R(tIvan, 'POST', '/api/app/push', { token: 'a'.repeat(64), platform: 'ios' })).status, 200);
  // токен переезжает к тому, кто вошёл на этом телефоне последним
  assert.strictEqual((await R(tPetr, 'POST', '/api/app/push', { token: 'a'.repeat(64), platform: 'ios' })).status, 200);
  assert.strictEqual((await R(tPetr, 'DELETE', '/api/app/push', { token: 'a'.repeat(64) })).status, 200);
});

test('звонки через SIP: учётки домофонов и жителей с приложением, чужой звонок не принять', async () => {
  // панель пишет учётки раз в 30 с и при ответе — ждём первую запись
  const dir = path.join(dataDir, 'sip');
  for (let i = 0; i < 50 && !(fs.existsSync(path.join(dir, 'pjsip_doors.conf')) && fs.readFileSync(path.join(dir, 'pjsip_doors.conf'), 'utf8').includes('[gate1]')); i++) await new Promise((r) => setTimeout(r, 100));
  const doors = fs.readFileSync(path.join(dir, 'pjsip_doors.conf'), 'utf8');
  for (const u of ['door1', 'door2', 'gate1']) assert.ok(doors.includes(`[${u}]`), `нет учётки ${u}`);
  assert.match(doors, /context=from-door/);
  const res = fs.readFileSync(path.join(dir, 'pjsip_residents.conf'), 'utf8');
  assert.ok(res.includes(`[res${ivan.id}]`), 'нет учётки жителя с приложением');
  assert.match(res, /webrtc=yes/);
  const cfg = (await req(APP, 'GET', '/api/app/config')).json;
  assert.strictEqual(cfg.features.calls, true);
  const fake = '00000000-0000-4000-8000-000000000000';
  assert.strictEqual((await R(tIvan, 'POST', `/api/app/calls/${fake}/answer`)).status, 404);
});

test('порт приложения: нет админки, есть /app, политика и CORS для приложения', async () => {
  assert.strictEqual((await req(APP, 'GET', '/api/devices')).status, 404);
  assert.strictEqual((await req(APP, 'GET', '/api/residents')).status, 404);
  assert.strictEqual((await req(APP, 'GET', '/')).status, 302);
  const page = await req(APP, 'GET', '/app/');
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /Amanat Residence/);
  assert.doesNotMatch(page.text, /\son[a-z]+=/);
  assert.strictEqual((await req(APP, 'GET', '/privacy.html')).status, 200);
  assert.strictEqual((await req(APP, 'GET', '/app/../server.js')).status, 404);
  const pre = await fetch(APP + '/api/app/me', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8081' } });
  assert.strictEqual(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-methods'), /DELETE/);
  assert.strictEqual((await req(ADMIN, 'GET', '/api/auth')).json.publicUrl, 'https://app.example.kg');
});

test('удаление аккаунта: вход и данные приложения удалены, доступ в подъезд остаётся', async () => {
  const del = await R(tPetr, 'DELETE', '/api/app/account', { face: false });
  assert.strictEqual(del.status, 200);
  assert.strictEqual((await R(tPetr, 'GET', '/api/app/me')).status, 401);
  const p = (await A('GET', `/api/residents/${petr.id}`)).json;
  assert.strictEqual(p.appAccess, false);
  assert.strictEqual(p.name, 'Пётр Петров'); // житель остался в реестре — ключами управляет УК
});

test('защита от подбора кода — по адресу каждого жителя за прокси', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await req(APP, 'POST', '/api/app/login', { phone: '+996700111222', code: '111111' }, { 'X-Forwarded-For': '203.0.113.7' });
  assert.strictEqual(last.status, 429);
  const other = await req(APP, 'POST', '/api/app/login', { phone: '+996700111222', code: '111111' }, { 'X-Forwarded-For': '203.0.113.8' });
  assert.strictEqual(other.status, 401);
});
