// Маршруты: админ-панель (жители, счета) и API приложения жителей Amanat Residence + страницы оплаты.
const crypto = require('crypto');
const { demoPayPage, returnPage } = require('./paypages');

module.exports = function api({
  q, residents, billing, providers, doorControl, snapshot, loadDevices, readBody, readJson, send, appName = 'Amanat Residence',
  clientIp = (req) => req.socket.remoteAddress, push = null, webrtc = null, sip = null,
  captureCard = null, passes = null, video = () => false,
}) {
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
        // тестовый звонок на телефон жителя (из карточки жителя): проверить, что звонки до него доходят
        if (rest === 'test-call' && M === 'POST') {
          if (!sip?.enabled) return send(res, 501, { error: 'Звонки не настроены' }), true;
          const out = await sip.testCall(id);
          return send(res, out.status || 200, out.error ? { error: out.error } : out), true;
        }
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
          residentId: s.get('resident') ? Number(s.get('resident')) : null, search: s.get('q') || '', from: s.get('from'), to: s.get('to') })), true;
      }
      if (p === '/api/invoices' && M === 'POST') return send(res, 201, billing.issue(await readJson(req))), true;
      if ((m = /^\/api\/invoices\/(\d+)\/(cancel|paid)$/.exec(p)) && M === 'POST') {
        return send(res, 200, m[2] === 'cancel' ? billing.cancel(Number(m[1])) : billing.markPaid(Number(m[1]))), true;
      }
      if (p === '/api/payments' && M === 'GET') return send(res, 200, billing.payments()), true;
      if (p === '/api/billing/summary' && M === 'GET') return send(res, 200, billing.summary()), true;
      if (p === '/api/invoice-batches' && M === 'GET') {
        const s = url.searchParams;
        return send(res, 200, billing.batches({ from: s.get('from'), to: s.get('to'), entrance: s.get('entrance'), search: s.get('q'), status: s.get('status') })), true;
      }
      if ((m = /^\/api\/invoice-batches\/(\d+)$/.exec(p)) && M === 'GET') return send(res, 200, billing.batch(Number(m[1]))), true;
      if ((m = /^\/api\/invoice-batches\/(\d+)\/cancel$/.exec(p)) && M === 'POST') return send(res, 200, billing.cancelBatch(Number(m[1]))), true;
      if (p === '/api/billing/stats' && M === 'GET') {
        const s = url.searchParams;
        return send(res, 200, billing.stats({ from: s.get('from'), to: s.get('to'), entrance: s.get('entrance') })), true;
      }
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
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'X-Device-Error',
  };
  const sendApp = (res, code, obj) => send(res, code, obj, cors);

  const profile = (r) => ({ id: r.id, name: r.name, phone: r.phone, entrance: r.entrance, apartment: r.apartment, floor: r.floor });
  const MAX_CARDS = 5;
  // ключи жителя: Face ID, чипы (с названиями), код на панели, срок доступа и запись на домофоны
  const keys = (r) => {
    const v = residents.get(r.id);
    return {
      face: v.hasFace, hasPin: v.hasPin, validTo: v.validTo, active: v.active, maxCards: MAX_CARDS, sync: v.sync,
      cards: q.all('SELECT card_no, label FROM cards WHERE resident_id = ? ORDER BY created_at', r.id)
        .map((c) => ({ cardNo: c.card_no, label: c.label || '' })),
    };
  };
  const logAction = (r, action, deviceId = null) => q.run('INSERT INTO door_log(resident_id, device_id, ok, action) VALUES (?, ?, 1, ?)', r.id, deviceId, action);
  const ACTION_TEXT = { open: 'Дверь открыта из приложения', face: 'Настроен Face ID', 'face-off': 'Face ID отключён',
    'card+': 'Добавлен чип', 'card-': 'Удалён чип', pin: 'Изменён код для входа' };
  const PASS_EVENTS = new Set(['5:1', '5:2', '5:38', '5:75']);
  // проблемы с проходом, которые стоит показать жителю
  const BAD_EVENTS = new Set(['5:3', '5:6', '5:7', '5:8', '5:9', '5:39', '5:76']);

  async function app(req, res, p, url) {
    if (!p.startsWith('/api/app/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
    const M = req.method;
    let m;
    try {
      if (p === '/api/app/config' && M === 'GET') {
        return sendApp(res, 200, { name: appName, providers: Object.entries(providers)
          .filter(([, pr]) => !pr.configured || pr.configured()).map(([id, pr]) => ({ id, title: pr.title })),
        features: { video: !!webrtc && video(), push: !!push && push.configured(), calls: !!sip?.enabled, maxCards: MAX_CARDS } }), true;
      }
      if (p === '/api/app/login' && M === 'POST') {
        const b = await readJson(req);
        const key = `${String(b.phone || '').replace(/\D/g, '')}|${clientIp(req)}`;
        const now = Date.now();
        const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
        if (list.length >= 5) return sendApp(res, 429, { error: 'Слишком много попыток. Попробуйте через 15 минут' }), true;
        const r = residents.verifyLogin(b.phone, b.code || b.password);
        if (!r) { list.push(now); attempts.set(key, list); return sendApp(res, 401, { error: 'Неверный телефон или код' }), true; }
        attempts.delete(key);
        const token = crypto.randomBytes(32).toString('hex');
        q.run('INSERT INTO app_sessions(hash, resident_id, expires) VALUES (?, ?, ?)', sha(token), r.id, now + APP_TTL);
        // SIP-учётка жителя для звонков — сразу после входа
        if (sip?.enabled) sip.syncConfig().catch(() => {});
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
        return sendApp(res, 200, { resident: profile(r), due: { count: due.length, amount: due.reduce((s, i) => s + i.amount, 0) }, keys: keys(r) }), true;
      }

      // --- push-уведомления о звонке (приложение Android/iOS присылает токен телефона) ---
      if (p === '/api/app/push' && (M === 'POST' || M === 'DELETE')) {
        const b = await readJson(req);
        const tok = String(b.token || '');
        if (!/^[\w:.-]{20,4096}$/.test(tok)) return sendApp(res, 400, { error: 'Некорректный токен уведомлений' }), true;
        if (!push) return sendApp(res, 501, { error: 'Уведомления не настроены' }), true;
        if (M === 'POST') push.register(r.id, tok, b.platform); else push.unregister(tok);
        return sendApp(res, 200, { ok: true, push: push.configured() }), true;
      }

      // --- удаление аккаунта (требование App Store и Google Play) ---
      // Удаляется доступ к приложению и всё, что житель завёл в нём сам. Ключи от подъезда (чипы, код, запись
      // на домофонах) — это доступ в дом, им управляет администратор; лицо житель может удалить сразу.
      if (p === '/api/app/account' && M === 'DELETE') {
        const b = await readJson(req);
        if (b.face) residents.removeFace(r.id);
        q.tx(() => {
          q.run('UPDATE residents SET pass_hash = NULL, pass_salt = NULL, code_issued_at = NULL, updated_at = datetime(\'now\') WHERE id = ?', r.id);
          q.run('DELETE FROM app_sessions WHERE resident_id = ?', r.id);
          q.run('DELETE FROM door_log WHERE resident_id = ?', r.id);
          q.run('UPDATE cards SET label = NULL WHERE resident_id = ?', r.id);
        });
        if (push) push.forgetResident(r.id);
        return sendApp(res, 200, { ok: true }), true;
      }

      // --- ключи: чипы, Face ID, код на панели ---
      if (p === '/api/app/cards' && M === 'POST') {
        const b = await readJson(req);
        const no = String(b.cardNo || '').trim();
        residents.addCard(r.id, no);
        q.run('UPDATE cards SET label = ? WHERE card_no = ? AND resident_id = ?', String(b.label || '').trim().slice(0, 40) || null, no, r.id);
        logAction(r, 'card+');
        return sendApp(res, 201, keys(r)), true;
      }
      if ((m = /^\/api\/app\/cards\/([0-9A-Za-z]{1,32})$/.exec(p)) && (M === 'PUT' || M === 'DELETE')) {
        // только свои чипы
        if (!q.get('SELECT 1 AS x FROM cards WHERE card_no = ? AND resident_id = ?', m[1], r.id)) return sendApp(res, 404, { error: 'Чип не найден' }), true;
        if (M === 'PUT') {
          const b = await readJson(req);
          q.run('UPDATE cards SET label = ? WHERE card_no = ? AND resident_id = ?', String(b.label || '').trim().slice(0, 40) || null, m[1], r.id);
        } else {
          residents.removeCard(r.id, m[1]);
          logAction(r, 'card-');
        }
        return sendApp(res, 200, keys(r)), true;
      }
      if (p === '/api/app/face' && M === 'PUT') {
        residents.setFacePhoto(r.id, await readBody(req, 3e6));
        logAction(r, 'face');
        return sendApp(res, 200, keys(r)), true;
      }
      if (p === '/api/app/face' && M === 'DELETE') {
        residents.removeFace(r.id);
        logAction(r, 'face-off');
        return sendApp(res, 200, keys(r)), true;
      }
      if (p === '/api/app/pin' && M === 'PUT') {
        const b = await readJson(req);
        if (!/^\d{4,8}$/.test(String(b.pin || ''))) return sendApp(res, 400, { error: 'Код — от 4 до 8 цифр' }), true;
        residents.update(r.id, { pin: String(b.pin) });
        logAction(r, 'pin');
        return sendApp(res, 200, keys(r)), true;
      }

      // --- звонок в квартиру жителя (адресный: через наш SIP-сервер, lib/sip.js) ---
      if (p === '/api/app/call' && M === 'GET') {
        const c = sip?.enabled ? sip.current(r.id) : null;
        return sendApp(res, 200, {
          call: c,
          ringing: c && (c.state === 'ringing' || c.state === 'answering') ? { id: c.doorId, name: c.doorName, callId: c.id, test: c.test } : null,
          onCall: c && c.state === 'connected' ? { id: c.doorId, name: c.doorName, callId: c.id, test: c.test } : null,
        }), true;
      }
      if (p === '/api/app/call/test' && M === 'POST') {
        if (!sip?.enabled) return sendApp(res, 501, { error: 'Звонки не настроены' }), true;
        const out = await sip.testCall(r.id);
        return sendApp(res, out.status || 200, out.error ? { error: out.error } : out), true;
      }
      if ((m = /^\/api\/app\/calls\/([\w-]{36})\/(answer|ready|hangup|diag)$/.exec(p)) && M === 'POST') {
        if (!sip?.enabled) return sendApp(res, 501, { error: 'Звонки не настроены' }), true;
        const out = await sip[m[2]](r.id, m[1], ['hangup', 'diag'].includes(m[2]) ? await readJson(req) : undefined);
        return sendApp(res, out.status || 200, out.error ? { error: out.error } : out), true;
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
      if ((m = /^\/api\/app\/doors\/([\w-]+)\/(open|snapshot|webrtc|capture-card)$/.exec(p))) {
        const door = residents.doorsFor(r.id).find((d) => d.id === m[1]);
        if (!door) return sendApp(res, 403, { error: 'Эта дверь вам недоступна' }), true;
        if (m[2] === 'webrtc' && M === 'POST') {
          if (!webrtc) return sendApp(res, 501, { error: 'Видео не настроено' }), true;
          // разговор — отдельный поток: канал TwoWayAudio открываем только по кнопке «Говорить»
          const answer = await webrtc(door, await readBody(req, 2e5), url.searchParams.get('talk') === '1');
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors }); res.end(answer); return true;
        }
        if (m[2] === 'capture-card' && M === 'POST') {
          // житель стоит у двери и прикладывает чип к считывателю
          if (!captureCard) return sendApp(res, 501, { error: 'Не поддерживается' }), true;
          return sendApp(res, 200, await captureCard(door)), true;
        }
        if (m[2] === 'open' && M === 'POST') {
          const last = opens.get(r.id) || 0;
          if (Date.now() - last < 3000) return sendApp(res, 429, { error: 'Подождите пару секунд' }), true;
          opens.set(r.id, Date.now());
          try {
            await doorControl(door, door.door || 1, 'open');
            q.run("INSERT INTO door_log(resident_id, device_id, ok, action) VALUES (?, ?, 1, 'open')", r.id, door.id);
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
        // действия в приложении (время в базе — UTC; отдаём ISO с «Z», телефон покажет местное)
        const items = q.all('SELECT * FROM door_log WHERE resident_id = ? ORDER BY id DESC LIMIT 50', r.id).map((l) => {
          const action = l.action || 'open';
          const text = l.ok ? ACTION_TEXT[action] || ACTION_TEXT.open : 'Дверь не открылась';
          return { at: l.at.replace(' ', 'T') + 'Z', door: names.get(l.device_id) || 'Приложение', ok: !!l.ok, text, source: 'app' };
        });
        // проходы по лицу, чипу и коду — с домофонов жителя (бережно: кэш на минуту)
        let deviceError = '';
        if (passes) {
          const labels = new Map(q.all('SELECT card_no, label FROM cards WHERE resident_id = ?', r.id).map((c) => [c.card_no, c.label]));
          for (const d of residents.doorsFor(r.id)) {
            try {
              const ev = await passes(d, r.employee_no);
              for (const e of ev.events) {
                const key = `${e.major}:${e.minor}`;
                if (!PASS_EVENTS.has(key) && !BAD_EVENTS.has(key)) continue;
                const label = e.cardNo && labels.get(e.cardNo);
                items.push({ at: new Date(e.time).toISOString(), door: d.name, ok: PASS_EVENTS.has(key),
                  text: e.text + (label ? ` «${label}»` : ''), source: 'device' });
              }
            } catch (e) { deviceError = e.message; }
          }
        }
        items.sort((a, b) => (a.at < b.at ? 1 : -1));
        res.setHeader('X-Device-Error', encodeURIComponent(deviceError));
        return sendApp(res, 200, items.slice(0, 80)), true;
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
