// Дымовые тесты сервера: запускаем server.js на свободном порту с временной папкой данных.
// Домофоны не нужны — проверяем вход, пароль, статику, валидацию и заголовки безопасности.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 18000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-test-'));
let proc;

async function req(method, url, body, headers = {}) {
  const r = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}

before(async () => {
  // старый пароль открытым текстом — сервер должен перевести его в хэш
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ remote: false, adminPassword: 'secret123' }));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), APP_PORT: String(PORT + 1), DATA_DIR: dataDir, BIND_HOST: '', GO2RTC_URL: '' },
    stdio: 'pipe',
  });
  for (let i = 0; i < 80; i++) {
    try { await fetch(BASE + '/api/auth'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('сервер не запустился');
});
// ждём, пока сервер закроет базу SQLite, — иначе Windows не даст удалить папку
after(async () => { proc.kill(); await new Promise((r) => proc.once('exit', r)); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('пароль из config.json переведён в хэш', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  assert.match(cfg.adminPassword, /^scrypt:[0-9a-f]+:[0-9a-f]+$/);
});

test('без входа API закрыт', async () => {
  const auth = await req('GET', '/api/auth');
  assert.deepStrictEqual([auth.json.required, auth.json.ok], [true, false]);
  assert.strictEqual((await req('GET', '/api/devices')).status, 401);
});

let token;
test('вход: неверный и верный пароль', async () => {
  assert.strictEqual((await req('POST', '/api/login', { password: 'wrong' })).status, 401);
  const ok = await req('POST', '/api/login', { password: 'secret123' });
  assert.strictEqual(ok.status, 200);
  assert.match(ok.json.token, /^[0-9a-f]{48}$/);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  token = ok.json.token;
  assert.strictEqual((await req('GET', '/api/devices', null, { 'X-Session': token })).status, 200);
});

test('домофоны: валидация и CRUD без пароля в ответе', async () => {
  const h = { 'X-Session': token };
  assert.strictEqual((await req('POST', '/api/devices', { ip: 'bad ip!' }, h)).status, 400);
  assert.strictEqual((await req('POST', '/api/devices', { ip: '10.0.0.5', protocol: 'ftp' }, h)).status, 400);
  const add = await req('POST', '/api/devices', { name: 'Тест', ip: '10.0.0.5', pass: 'p' }, h);
  assert.strictEqual(add.status, 201);
  assert.strictEqual(add.json.pass, undefined);
  assert.strictEqual(add.json.hasPassword, true);
  const upd = await req('PUT', `/api/devices/${add.json.id}`, { name: 'Новое', door: 2 }, h);
  assert.deepStrictEqual([upd.json.name, upd.json.door], ['Новое', 2]);
  assert.strictEqual((await req('DELETE', `/api/devices/${add.json.id}`, null, h)).status, 200);
  assert.deepStrictEqual((await req('GET', '/api/devices', null, h)).json, []);
});

test('статика: страница, заголовки безопасности, защита от выхода из папки', async () => {
  const page = await req('GET', '/');
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /<html lang="ru">/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
  assert.doesNotMatch(page.text, /\sonclick=/, 'встроенные обработчики сломаются из-за CSP');
  assert.notStrictEqual((await req('GET', '/%2e%2e/server.js')).status, 200);
  assert.notStrictEqual((await req('GET', '/..%2fserver.js')).status, 200);
  assert.strictEqual((await req('POST', '/index.html')).status, 405);
});

test('смена пароля: минимум 6 символов, старые сессии сбрасываются', async () => {
  const h = { 'X-Session': token };
  assert.strictEqual((await req('POST', '/api/settings', { newPassword: '123' }, h)).status, 400);
  const r = await req('POST', '/api/settings', { newPassword: 'newpass1' }, h);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await req('GET', '/api/devices', null, h)).status, 401);
  assert.strictEqual((await req('GET', '/api/devices', null, { 'X-Session': r.json.token })).status, 200);
});

test('защита от перебора пароля', async () => {
  let last;
  for (let i = 0; i < 11; i++) last = await req('POST', '/api/login', { password: 'nope' });
  assert.strictEqual(last.status, 429);
  // даже верный пароль временно не принимается
  assert.strictEqual((await req('POST', '/api/login', { password: 'newpass1' })).status, 429);
});
