// Маршруты: админ-панель (жители, счета) и API приложения жителей Amanat Residence + страницы оплаты.
const crypto = require('crypto');
const { demoPayPage, returnPage } = require('./paypages');

module.exports = function api({ q, residents, billing, providers, doorControl, snapshot, loadDevices, readBody, readJson, send, appName = 'Amanat Residence' }) {
  const fail = (res, e) => send(res, e.status || 500, { error: e.message });
  const deviceById = (id) => loadDevices().find((d) => d.id === id);

  // =====================================================================
  //  Админ-панель (вызывается только после проверки пароля панели)
  // =====================================================================
  async function admin(req, res, p, url) {
    const M = req.method;
    let m;
    try {
      if (p === '/api/dashboard' && M === 'GET') return send(res, 200, { ...residents.overview(), billing: billing.summary() }), true;

      if (p === '/api/entrances' && M === 'GET') {
        const devs = loadDevices().map((d) => ({ id: d.id, name: d.name, ...residents.deviceRole(d) }));
        const entrances = [...new Set(devs.filter((d) => d.kind === 'entrance' && d.entrance).map((d) => d.entrance))].sort((a, b) => a - b);
        return send(res, 200, { entrances, gates: devs.filter((d) => d.kind === 'gate'), devices: devs }), true;
      }

      // --- жители ---
      if (p === '/api/residents' && M === 'GET') {
        const e = url.searchParams.get('entrance');
        return send(res, 200, residents.list({ q: url.searchParams.get('q') || '', entrance: e ? Number(e) : undefined })), true;
      }
      if (p === '/api/residents' && M === 'POST') return send(res, 201, residents.create(await readJson(req))), true;
      if ((m = /^\/api\/residents\/(\d+)(?:\/(.+))?$/.exec(p))) {
        const id = Number(m[1]), rest = m[2] || '';
        if (!residents.get(id)) return send(res, 404, { error: 'Житель не найден' }), true;
        if (!rest && M === 'GET') return send(res, 200, residents.get(id)), true;
        if (!rest && M === 'PUT') return send(res, 200, residents.update(id, await readJson(req))), true;
        if (!rest && M === 'DELETE') { residents.remove(id); return send(res, 200, { ok: true }), true; }
        if (rest === 'code' && M === 'POST') return send(res, 200, residents.issueCode(id)), true;
        if (rest === 'resync' && M === 'POST') return send(res, 200, residents.resync(id)), true;
        if (rest === 'qr' && M === 'POST') {
          const b = await readJson(req);
          return send(res, 200, await residents.issueQr(id, { valid: b.validMinutes, times: b.times })), true;
        }
        if (rest === 'cards' && M === 'POST') return send(res, 200, residents.addCard(id, (await readJson(req)).cardNo)), true;
        let c;
        if ((c = /^cards\/([0-9A-Za-z]{1,32})$/.exec(rest)) && M === 'DELETE') return send(res, 200, residents.removeCard(id, c[1])), true;
        if (rest === 'face' && M === 'PUT') return send(res, 200, residents.setFacePhoto(id, await readBody(req, 3e6))), true;
        if (rest === 'face' && M === 'DELETE') return send(res, 200, residents.removeFace(id)), true;
        if (rest === 'face' && M === 'GET') {
          const jpeg = residents.facePhoto(id);
          if (!jpeg) return send(res, 404, { error: 'Нет фото' }), true;
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); res.end(jpeg); return true;
        }
      }

      // --- счета ---
      if (p === '/api/invoices' && M === 'GET') {
        const s = url.searchParams;
        return send(res, 200, billing.list({ status: s.get('status') || null, entrance: s.get('entrance') ? Number(s.get('entrance')) : null,
          residentId: s.get('resident') ? Number(s.get('resident')) : null, search: s.get('q') || '' })), true;
      }
      if (p === '/api/invoices' && M === 'POST') return send(res, 201, billing.issue(await readJson(req))), true;
      if ((m = /^\/api\/invoices\/(\d+)\/(cancel|paid)$/.exec(p)) && M === 'POST') {
        return send(res, 200, m[2] === 'cancel' ? billing.cancel(Number(m[1])) : billing.markPaid(Number(m[1]))), true;
      }
      if (p === '/api/payments' && M === 'GET') return send(res, 200, billing.payments()), true;
      if (p === '/api/billing/summary' && M === 'GET') return send(res, 200, billing.summary()), true;
    } catch (e) { fail(res, e); return true; }
    return false;
  }

  // =====================================================================
  //  Приложение жителей
  // =====================================================================
  const APP_TTL = 180 * 24 * 3600e3;
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const attempts = new Map(); // защита от подбора кода: 5 попыток за 15 минут
  const opens = new Map();    // не чаще одного открытия в 3 секунды на жителя

  function residentOf(req) {
    const t = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || '')?.[1];
    if (!t) return null;
    const s = q.get('SELECT resident_id, expires FROM app_sessions WHERE hash = ?', sha(t));
    if (!s || s.expires < Date.now()) return null;
    const r = residents.raw(s.resident_id);
    return r && !r.deleted && r.active ? r : null;
  }

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  const sendApp = (res, code, obj) => send(res, code, obj, cors);

  const profile = (r) => ({ id: r.id, name: r.name, phone: r.phone, entrance: r.entrance, apartment: r.apartment, floor: r.floor });

  async function app(req, res, p, url) {
    if (!p.startsWith('/api/app/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
    const M = req.method;
    let m;
    try {
      if (p === '/api/app/config' && M === 'GET') {
        return sendApp(res, 200, { name: appName, providers: Object.entries(providers)
          .filter(([, pr]) => !pr.configured || pr.configured()).map(([id, pr]) => ({ id, title: pr.title })) }), true;
      }
      if (p === '/api/app/login' && M === 'POST') {
        const b = await readJson(req);
        const key = `${String(b.phone || '').replace(/\D/g, '')}|${req.socket.remoteAddress}`;
        const now = Date.now();
        const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
        if (list.length >= 5) return sendApp(res, 429, { error: 'Слишком много попыток. Попробуйте через 15 минут' }), true;
        const r = residents.verifyLogin(b.phone, b.code || b.password);
        if (!r) { list.push(now); attempts.set(key, list); return sendApp(res, 401, { error: 'Неверный телефон или код' }), true; }
        attempts.delete(key);
        const token = crypto.randomBytes(32).toString('hex');
        q.run('INSERT INTO app_sessions(hash, resident_id, expires) VALUES (?, ?, ?)', sha(token), r.id, now + APP_TTL);
        return sendApp(res, 200, { token, resident: profile(r) }), true;
      }

      const r = residentOf(req);
      if (!r) return sendApp(res, 401, { error: 'Нужно войти заново' }), true;

      if (p === '/api/app/logout' && M === 'POST') {
        const t = /^Bearer\s+(\S+)/i.exec(req.headers.authorization)[1];
        q.run('DELETE FROM app_sessions WHERE hash = ?', sha(t));
        return sendApp(res, 200, { ok: true }), true;
      }
      if (p === '/api/app/me' && M === 'GET') {
        const inv = billing.forResident(r.id);
        const due = inv.filter((i) => i.status === 'unpaid');
        return sendApp(res, 200, { resident: profile(r), due: { count: due.length, amount: due.reduce((s, i) => s + i.amount, 0) } }), true;
      }
      if (p === '/api/app/password' && M === 'POST') {
        const b = await readJson(req);
        if (!residents.verifyLogin(r.phone, b.current)) return sendApp(res, 400, { error: 'Текущий пароль или код указан неверно' }), true;
        residents.setPassword(r.id, b.next);
        return sendApp(res, 200, { ok: true }), true;
      }

      // двери
      if (p === '/api/app/doors' && M === 'GET') {
        return sendApp(res, 200, residents.doorsFor(r.id).map((d) => ({
          id: d.id, name: d.name, kind: d.role.kind, entrance: d.role.entrance,
        })).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ru') : a.kind === 'entrance' ? -1 : 1))), true;
      }
      if ((m = /^\/api\/app\/doors\/([\w-]+)\/(open|snapshot)$/.exec(p))) {
        const door = residents.doorsFor(r.id).find((d) => d.id === m[1]);
        if (!door) return sendApp(res, 403, { error: 'Эта дверь вам недоступна' }), true;
        if (m[2] === 'open' && M === 'POST') {
          const last = opens.get(r.id) || 0;
          if (Date.now() - last < 3000) return sendApp(res, 429, { error: 'Подождите пару секунд' }), true;
          opens.set(r.id, Date.now());
          try {
            await doorControl(door, door.door || 1, 'open');
            q.run('INSERT INTO door_log(resident_id, device_id, ok) VALUES (?, ?, 1)', r.id, door.id);
            return sendApp(res, 200, { ok: true }), true;
          } catch (e) {
            q.run('INSERT INTO door_log(resident_id, device_id, ok, error) VALUES (?, ?, 0, ?)', r.id, door.id, String(e.message).slice(0, 200));
            return sendApp(res, 502, { error: 'Дверь не ответила. Попробуйте ещё раз' }), true;
          }
        }
        if (m[2] === 'snapshot' && M === 'GET') {
          const jpeg = await snapshot(door);
          if (!jpeg) return sendApp(res, 502, { error: 'Камера недоступна' }), true;
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', ...cors }); res.end(jpeg); return true;
        }
      }
      if (p === '/api/app/history' && M === 'GET') {
        const names = new Map(loadDevices().map((d) => [d.id, d.name]));
        return sendApp(res, 200, q.all('SELECT * FROM door_log WHERE resident_id = ? ORDER BY id DESC LIMIT 50', r.id)
          // время в базе — UTC; отдаём в ISO с «Z», телефон покажет местное
          .map((l) => ({ at: l.at.replace(' ', 'T') + 'Z', door: names.get(l.device_id) || 'Дверь', ok: !!l.ok }))), true;
      }

      // счета и оплата
      if (p === '/api/app/invoices' && M === 'GET') return sendApp(res, 200, billing.forResident(r.id)), true;
      if ((m = /^\/api\/app\/invoices\/(\d+)\/pay$/.exec(p)) && M === 'POST') {
        const b = await readJson(req);
        return sendApp(res, 200, await billing.startPayment(Number(m[1]), r.id, b.provider || 'demo')), true;
      }
      if ((m = /^\/api\/app\/payments\/([\w-]{36})$/.exec(p)) && M === 'GET') {
        const s = billing.paymentStatus(m[1], r.id);
        return s ? sendApp(res, 200, s) : sendApp(res, 404, { error: 'Платёж не найден' }), true;
      }
      return sendApp(res, 404, { error: 'Не найдено' }), true;
    } catch (e) { sendApp(res, e.status || 500, { error: e.message }); return true; }
  }

  // =====================================================================
  //  Страницы оплаты и вебхуки (открываются жителю в браузере)
  // =====================================================================
  async function pay(req, res, p) {
    let m;
    if ((m = /^\/pay\/demo\/([\w-]{36})$/.exec(p))) {
      const s = billing.paymentStatus(m[1]);
      if (!s || s.provider !== 'demo') { res.writeHead(404); res.end('Платёж не найден'); return true; }
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readBody(req, 1e4)).toString('utf8'));
        if (s.status === 'pending') billing.completePayment(m[1], form.get('result') === 'success' ? 'succeeded' : 'cancelled');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(demoPayPage(billing.paymentStatus(m[1]), appName));
      return true;
    }
    if ((m = /^\/pay\/return\/([\w-]{36})$/.exec(p))) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(returnPage(billing.paymentStatus(m[1]), appName));
      return true;
    }
    if (p === '/api/pay/mbank/webhook' && req.method === 'POST') {
      try {
        const raw = await readBody(req, 1e5);
        const w = providers.mbank.parseWebhook(raw, req.headers);
        billing.completePayment(w.paymentId, w.status, { externalId: w.externalId, raw: w.raw });
        send(res, 200, { ok: true });
      } catch (e) { send(res, e.status || 500, { error: e.message }); }
      return true;
    }
    return false;
  }

  return { admin, app, pay };
};
