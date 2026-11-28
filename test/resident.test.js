// Тесты приложения жителя: приглашение → активация → вход, изоляция от админ-API и других подъездов.
// Домофон в тестах «недоступен» (127.0.0.1:1 — соединение сразу отклоняется), поэтому проверяем логику сервера.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 20000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-res-'));
let proc, admin, devA, devB;

async function req(method, url, body, headers = {}) {
  const r = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, redirect: 'manual',
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}
const A = () => ({ 'X-Session': admin });

before(async () => {
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ adminPassword: 'admin-pass' }));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, BIND_HOST: '', GO2RTC_URL: '',
      TRUST_PROXY: '1', PUBLIC_URL: 'https://domofon.example.kz/' }, stdio: 'pipe',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/auth'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  admin = (await req('POST', '/api/login', { password: 'admin-pass' })).json.token;
  devA = (await req('POST', '/api/devices', { name: 'Подъезд 1', ip: '127.0.0.1', port: 1, pass: 'x' }, A())).json;
  devB = (await req('POST', '/api/devices', { name: 'Подъезд 2', ip: '127.0.0.1', port: 1, pass: 'x' }, A())).json;
});
after(() => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

let code, resToken;
test('админ приглашает жителя — получает код XXXX-XXXX', async () => {
  assert.strictEqual((await req('GET', `/api/devices/${devA.id}/users/101/app`, null, A())).json.status, 'none');
  const r = await req('POST', `/api/devices/${devA.id}/users/101/app`, { name: 'Иван' }, A());
  assert.strictEqual(r.status, 200);
  assert.match(r.json.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.strictEqual(r.json.status, 'invited');
  code = r.json.code;
  // код хранится только в виде хэша
  const saved = fs.readFileSync(path.join(dataDir, 'residents.json'), 'utf8');
  assert.ok(!saved.includes(code.replace('-', '')));
});

test('без приглашения и с неверным кодом не войти', async () => {
  assert.strictEqual((await req('POST', '/api/r/activate', { code: 'AAAA-BBBB', phone: '+7 700 111 22 33', password: 'secret1' })).status, 400);
  assert.strictEqual((await req('GET', '/api/r/me')).status, 401);
});

test('активация: проверка телефона и пароля, затем вход', async () => {
  assert.strictEqual((await req('POST', '/api/r/activate', { code, phone: '12', password: 'secret1' })).status, 400);
  assert.strictEqual((await req('POST', '/api/r/activate', { code, phone: '87001112233', password: '123' })).status, 400);
  const r = await req('POST', '/api/r/activate', { code: code.toLowerCase(), phone: '8 (700) 111-22-33', password: 'secret1' });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /resident_session=.*HttpOnly/);
  resToken = r.json.token;
  // код одноразовый
  assert.strictEqual((await req('POST', '/api/r/activate', { code, phone: '+77005556677', password: 'secret1' })).status, 400);
  // вход по телефону в любом формате
  assert.strictEqual((await req('POST', '/api/r/login', { phone: '+7 700 111 22 33', password: 'wrong1' })).status, 401);
  const l = await req('POST', '/api/r/login', { phone: '7001112233', password: 'secret1' });
  assert.strictEqual(l.status, 200);
  const st = (await req('GET', `/api/devices/${devA.id}/users/101/app`, null, A())).json;
  assert.deepStrictEqual([st.status, st.phone], ['active', '77001112233']);
});

test('житель не имеет доступа к админ-API', async () => {
  const h = { 'X-Resident': resToken };
  assert.strictEqual((await req('GET', '/api/devices', null, h)).status, 401);
  assert.strictEqual((await req('POST', `/api/devices/${devB.id}/open`, {}, h)).status, 401);
  // и наоборот: админский токен не даёт входа в приложение жителя
  assert.strictEqual((await req('GET', '/api/r/me', null, { 'X-Resident': admin })).status, 401);
});

test('житель ходит только к своему домофону; ошибки домофона — понятным текстом', async () => {
  const r = await req('GET', '/api/r/me', null, { 'X-Resident': resToken });
  assert.strictEqual(r.status, 502);
  assert.match(r.json.error, /Соединение отклонено/);
  const pin = await req('PUT', '/api/r/pin', { pin: '12' }, { 'X-Resident': resToken });
  assert.deepStrictEqual([pin.status, pin.json.error], [400, 'Код — от 4 до 8 цифр']);
  const card = await req('POST', '/api/r/cards', { cardNo: 'bad no!' }, { 'X-Resident': resToken });
  assert.strictEqual(card.status, 400);
});

test('мобильное приложение: CORS только для приложения, push-токены, без cookie', async () => {
  const pre = await fetch(BASE + '/api/r/me', { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Headers': 'x-resident' } });
  assert.strictEqual(pre.status, 204);
  assert.strictEqual(pre.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  assert.match(pre.headers.get('access-control-allow-headers'), /X-Resident/);
  const evil = await fetch(BASE + '/api/r/me', { headers: { Origin: 'https://evil.example' } });
  assert.strictEqual(evil.headers.get('access-control-allow-origin'), null);
  // админ-API приложению не открыт
  const adm = await fetch(BASE + '/api/devices', { headers: { Origin: 'https://localhost' } });
  assert.strictEqual(adm.headers.get('access-control-allow-origin'), null);

  const h = { 'X-Resident': resToken };
  assert.strictEqual((await req('POST', '/api/r/push', { token: 'short' }, h)).status, 400);
  const tok = 'f'.repeat(64);
  assert.strictEqual((await req('POST', '/api/r/push', { token: tok, platform: 'ios' }, h)).status, 200);
  let saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'residents.json'), 'utf8'));
  assert.deepStrictEqual(saved.find((r) => r.employeeNo === '101').push.map((p) => [p.token, p.platform]), [[tok, 'ios']]);
  assert.strictEqual((await req('DELETE', '/api/r/push', { token: tok }, h)).status, 200);
  saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'residents.json'), 'utf8'));
  assert.strictEqual(saved.find((r) => r.employeeNo === '101').push.length, 0);
});

test('страница политики конфиденциальности доступна без входа', async () => {
  const r = await req('GET', '/privacy.html');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Как удалить аккаунт/);
});

test('тот же телефон нельзя привязать второму жителю', async () => {
  const c2 = (await req('POST', `/api/devices/${devB.id}/users/202/app`, { name: 'Пётр' }, A())).json.code;
  const r = await req('POST', '/api/r/activate', { code: c2, phone: '+77001112233', password: 'secret2' });
  assert.strictEqual(r.status, 409);
});

test('новое приглашение и отключение доступа завершают сессии', async () => {
  const again = (await req('POST', `/api/devices/${devA.id}/users/101/app`, { name: 'Иван' }, A())).json;
  assert.strictEqual(again.status, 'active'); // пока житель не активирует новый код, старый пароль работает
  await req('DELETE', `/api/devices/${devA.id}/users/101/app`, null, A());
  assert.strictEqual((await req('GET', '/api/r/history', null, { 'X-Resident': resToken })).status, 401);
  assert.strictEqual((await req('POST', '/api/r/login', { phone: '+77001112233', password: 'secret1' })).status, 401);
});

test('житель может удалить свой аккаунт сам', async () => {
  const c = (await req('POST', `/api/devices/${devA.id}/users/303/app`, { name: 'Ольга' }, A())).json.code;
  const t = (await req('POST', '/api/r/activate', { code: c, phone: '+77009998877', password: 'secret3' })).json.token;
  // если просит удалить и лицо, а домофон недоступен — аккаунт не удаляется, житель видит причину
  const fail = await req('DELETE', '/api/r/account', { face: true }, { 'X-Resident': t });
  assert.strictEqual(fail.status, 502);
  assert.match(fail.json.error, /Аккаунт не удалён/);
  const ok = await req('DELETE', '/api/r/account', { face: false }, { 'X-Resident': t });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await req('GET', '/api/r/me', null, { 'X-Resident': t })).status, 401);
  assert.strictEqual((await req('GET', `/api/devices/${devA.id}/users/303/app`, null, A())).json.status, 'none');
});

test('удаление домофона удаляет его жителей', async () => {
  await req('DELETE', `/api/devices/${devB.id}`, null, A());
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'residents.json'), 'utf8'));
  assert.ok(!saved.some((r) => r.deviceId === devB.id));
});

test('VPS за прокси: публичный адрес для приглашений, защита от перебора — по адресу клиента', async () => {
  assert.strictEqual((await req('GET', '/api/auth')).json.publicUrl, 'https://domofon.example.kz');
  // 10 ошибок с одного адреса блокируют только его, а не всех жителей за прокси
  let last;
  for (let i = 0; i < 11; i++) last = await req('POST', '/api/r/login', { phone: '+77000000001', password: 'nope00' }, { 'X-Forwarded-For': '203.0.113.7' });
  assert.strictEqual(last.status, 429);
  assert.strictEqual((await req('POST', '/api/r/login', { phone: '+77000000001', password: 'nope00' }, { 'X-Forwarded-For': '203.0.113.8' })).status, 401);
  // подделать адрес, дописав свой в начало заголовка, нельзя: берётся адрес, который поставил прокси (последний)
  assert.strictEqual((await req('POST', '/api/r/login', { phone: '+77000000001', password: 'nope00' }, { 'X-Forwarded-For': '1.2.3.4, 203.0.113.7' })).status, 429);
});

test('страница приложения, манифест и значки отдаются', async () => {
  assert.strictEqual((await req('GET', '/app')).status, 301);
  const page = await req('GET', '/app/');
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /manifest\.webmanifest/);
  assert.doesNotMatch(page.text, /\sonclick=/);
  const man = await req('GET', '/app/manifest.webmanifest');
  assert.match(man.headers.get('content-type'), /manifest\+json/);
  assert.strictEqual(man.json.start_url, '/app/#home');
  for (const ic of man.json.icons) assert.strictEqual((await req('GET', '/app/' + ic.src)).status, 200);
  assert.strictEqual((await req('GET', '/app/sw.js')).status, 200);
});
