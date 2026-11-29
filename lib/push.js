// Push-уведомления «Звонят в домофон» в приложение жителей (Android и iPhone), без сторонних библиотек.
//
// data/push.json:
//   { "fcm":  { "serviceAccount": "firebase-service-account.json" },
//     "apns": { "keyFile": "AuthKey_XXXX.p8", "keyId": "XXXX", "teamId": "YYYY", "bundleId": "kg.amanat.residence", "production": true } }
// Android — через Firebase Cloud Messaging, iPhone — напрямую в Apple (APNs). Без push.json уведомления выключены.
//
// Звонок приходит как настоящий входящий: на iPhone — VoIP push (PushKit) → экран звонка iOS (CallKit),
// на Android — data-сообщение → полноэкранный звонок с мелодией. «call-end» — перестать звонить.
// Тот же ключ .p8 подходит и для VoIP push (тема bundleId + «.voip»).
//
// Сервер сам следит за звонками только тех подъездов, где есть жители с уведомлениями. Статус берётся из общего
// кэша на 5 с (тот же, что у открытых приложений), так что домофон не получает лишних запросов.
// Калитки не отслеживаются: по звонку в калитку не известно, в какую квартиру звонят.
const crypto = require('crypto');
const fs = require('fs');
const http2 = require('http2');
const path = require('path');

module.exports = function pushService({ dataDir, q, residents, loadDevices, callOf, log = console.log }) {
  const cfg = { fcm: null, apns: null };
  try {
    const pc = JSON.parse(fs.readFileSync(path.join(dataDir, 'push.json'), 'utf8'));
    if (pc.fcm?.serviceAccount) cfg.fcm = JSON.parse(fs.readFileSync(path.resolve(dataDir, pc.fcm.serviceAccount), 'utf8'));
    if (pc.apns?.keyFile) cfg.apns = { ...pc.apns, key: fs.readFileSync(path.resolve(dataDir, pc.apns.keyFile), 'utf8') };
    log('Push-уведомления:', [cfg.fcm && 'Android', cfg.apns && 'iPhone'].filter(Boolean).join(' и ') || 'выключены');
  } catch (e) { if (e.code !== 'ENOENT') log('push.json:', e.message); }
  const configured = () => !!(cfg.fcm || cfg.apns);

  // ---------- токены телефонов ----------
  function register(residentId, token, platform) {
    // один телефон — один житель: при входе другим аккаунтом токен переезжает
    q.run(`INSERT INTO push_tokens(token, resident_id, platform) VALUES (?, ?, ?)
           ON CONFLICT(token) DO UPDATE SET resident_id = excluded.resident_id, platform = excluded.platform, created_at = datetime('now')`,
    token, residentId, ['ios', 'ios-voip'].includes(platform) ? platform : 'android');
    // не больше 5 телефонов на жителя — старые убираем
    q.run(`DELETE FROM push_tokens WHERE resident_id = ? AND token NOT IN
           (SELECT token FROM push_tokens WHERE resident_id = ? ORDER BY created_at DESC LIMIT 5)`, residentId, residentId);
  }
  const unregister = (token) => q.run('DELETE FROM push_tokens WHERE token = ?', token);
  const forgetResident = (id) => q.run('DELETE FROM push_tokens WHERE resident_id = ?', id);

  // ---------- Android: Firebase Cloud Messaging (HTTP v1) ----------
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
    const sa = cfg.fcm;
    // звонок — только данные (без notification): приложение само показывает экран звонка, даже если закрыто
    const isCall = /^call/.test(data.type || '');
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await fcmAccessToken(sa)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: isCall
        ? { token: deviceToken, data: { ...data, title, body }, android: { priority: 'HIGH', ttl: '30s' } }
        : {
          token: deviceToken, data, notification: { title, body },
          android: { priority: 'HIGH', ttl: '30s', notification: { channel_id: 'calls', sound: 'default', visibility: 'PUBLIC' } },
        } }),
    });
    if (r.ok) return 'ok';
    return r.status === 404 ? 'gone' : `HTTP ${r.status}`;
  }

  // ---------- iPhone: Apple Push Notification service ----------
  let apnsJwt = { token: '', t: 0 };
  function sendApns(deviceToken, title, body, data, voip = false) {
    const a = cfg.apns;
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
        'apns-topic': voip ? `${a.bundleId}.voip` : a.bundleId, 'apns-push-type': voip ? 'voip' : 'alert', 'apns-priority': '10',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 30), 'content-type': 'application/json',
      });
      let status = 0, text = '';
      req.setEncoding('utf8');
      req.on('response', (h) => { status = h[':status']; });
      req.on('data', (c) => { text += c; });
      req.on('end', () => done(status === 200 ? 'ok' : status === 410 || /BadDeviceToken|Unregistered/.test(text) ? 'gone' : `HTTP ${status} ${text}`));
      req.on('error', (e) => done(e.message));
      req.setTimeout(10000, () => req.close());
      // данные — и в корне, и в «body»: приложение Expo на iPhone читает их оттуда (content.data)
      req.end(JSON.stringify(voip ? { aps: {}, ...data, title, body }
        : { aps: { alert: { title, body }, sound: 'default', 'interruption-level': 'time-sensitive' }, ...data, body: data }));
    });
  }

  async function notify(tokens, title, body, data) {
    const isCall = /^call/.test(data.type || '');
    for (const t of tokens) {
      // VoIP-токен — только для звонков; «перестать звонить» обычным уведомлением не шлём
      if (t.platform === 'ios-voip' ? !isCall : t.platform === 'ios' && data.type === 'call-end') continue;
      const sender = t.platform.startsWith('ios') ? cfg.apns && sendApns : cfg.fcm && sendFcm;
      if (!sender) continue;
      const result = await sender(t.token, title, body, data, t.platform === 'ios-voip').catch((e) => e.message);
      if (result === 'gone') unregister(t.token);
      else if (result !== 'ok') log(`push (${t.platform}):`, result);
    }
  }

  // ---------- уведомление о звонке ----------
  // Звонок адресный: его присылает SIP-сервер (lib/sip.js) только жителям набранной квартиры.
  // (Раньше уведомление шло всем жителям подъезда по опросу статуса домофона — это убрано:
  // так любой житель мог ответить на чужой звонок или сбросить его.)
  function notifyResidents(ids, title, body, data) {
    if (!configured() || !ids.length) return;
    const tokens = q.all(`SELECT token, platform FROM push_tokens WHERE resident_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    notify(tokens, title, body, data).catch((e) => log('push:', e.message));
  }

  return { configured, register, unregister, forgetResident, notifyResidents };
};
