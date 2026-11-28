// Жители и их автоматическая запись на домофоны.
// Житель подъезда N записывается на все домофоны подъезда N и на все калитки.
// Запись идёт фоновой очередью: по одной операции за раз, недоступные домофоны — с повтором позже.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const EMP_PREFIX = '77';                 // наш диапазон номеров на домофонах
const BACKOFF = [15e3, 60e3, 5 * 60e3, 15 * 60e3, 60 * 60e3];

// Роль домофона: калитка (для всех жителей) или подъезд с номером
function deviceRole(d) {
  const kind = d.kind || (/калитк|ворот|gate/i.test(d.name) ? 'gate' : 'entrance');
  const entrance = kind === 'entrance' ? Number(d.entrance ?? (/(\d+)/.exec(d.name) || [])[1]) || null : null;
  return { kind, entrance };
}

function normalizePhone(p) {
  let s = String(p || '').replace(/\D/g, '');
  if (s.length === 10 && s.startsWith('0')) s = '996' + s.slice(1);
  if (s.length === 9) s = '996' + s;
  return /^996\d{9}$/.test(s) ? '+' + s : null;
}

// Домофон принимает имя до 32 БАЙТ (UTF-8), а русская буква — 2 байта.
// Обрезаем по байтам, не разрывая символы; полное имя остаётся в базе.
function deviceName(name) {
  let out = '';
  for (const ch of String(name).trim()) {
    if (Buffer.byteLength(out + ch, 'utf8') > 32) break;
    out += ch;
  }
  return out.trim();
}

const hashSecret = (secret, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(String(secret), salt, 32).toString('hex') });
const checkSecret = (secret, salt, hash) =>
  !!salt && !!hash && crypto.timingSafeEqual(Buffer.from(hash, 'hex'), crypto.scryptSync(String(secret), salt, 32));

module.exports = function residentsService({ q, loadDevices, isapiJson, setFace, DeviceError, dataDir, log = console.log }) {
  const facesDir = path.join(dataDir, 'faces');
  fs.mkdirSync(facesDir, { recursive: true });
  const facePath = (id) => path.join(facesDir, `${id}.jpg`);
  const err = (m) => Object.assign(new Error(m), { status: 400 });

  // ---------- проверка данных ----------
  function clean(b, partial) {
    const out = {};
    if (!partial || b.name !== undefined) {
      out.name = String(b.name || '').trim().slice(0, 32);
      if (!out.name) throw err('Укажите имя жителя');
    }
    if (!partial || b.entrance !== undefined) {
      out.entrance = Number(b.entrance);
      if (!(out.entrance >= 1 && out.entrance <= 99)) throw err('Укажите номер подъезда');
    }
    if (b.phone !== undefined) {
      if (String(b.phone).trim() === '') out.phone = null;
      else { out.phone = normalizePhone(b.phone); if (!out.phone) throw err('Телефон в формате +996 XXX XXX XXX'); }
    }
    if (b.apartment !== undefined) {
      out.apartment = String(b.apartment || '').trim().slice(0, 10) || null;
      if (out.apartment && !/^\d{1,4}$/.test(out.apartment)) throw err('Квартира: число до 9999');
    }
    if (b.floor !== undefined) {
      out.floor = b.floor === '' || b.floor === null ? null : Number(b.floor);
      if (out.floor !== null && !(out.floor >= 0 && out.floor <= 999)) throw err('Этаж: 0–999');
    }
    if (b.pin !== undefined) {
      out.pin = String(b.pin || '').trim() || null;
      if (out.pin && !/^\d{4,8}$/.test(out.pin)) throw err('PIN-код: 4–8 цифр');
    }
    for (const k of ['valid_from', 'valid_to']) {
      if (b[k] !== undefined) {
        const v = String(b[k] || '').trim();
        out[k] = v ? (/^\d{4}-\d\d-\d\d$/.test(v) ? v + (k === 'valid_to' ? 'T23:59:59' : 'T00:00:00') : v) : null;
        if (out[k] && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(out[k])) throw err('Неверная дата доступа');
      }
    }
    if (b.active !== undefined) out.active = b.active ? 1 : 0;
    return out;
  }

  // ---------- план: на каких домофонах должен быть житель ----------
  function targetsFor(r) {
    return loadDevices().filter((d) => {
      const role = deviceRole(d);
      return role.kind === 'gate' || role.entrance === r.entrance;
    }).map((d) => d.id);
  }

  function plan(id) {
    const r = q.get('SELECT * FROM residents WHERE id = ?', id);
    if (!r) return;
    const want = r.deleted ? [] : targetsFor(r);
    const have = q.all('SELECT device_id, op FROM sync_jobs WHERE resident_id = ?', id);
    for (const dId of want) {
      q.run(`INSERT INTO sync_jobs(resident_id, device_id, op, state, attempts, next_at) VALUES (?, ?, 'upsert', 'pending', 0, 0)
             ON CONFLICT(resident_id, device_id) DO UPDATE SET op='upsert', state='pending', attempts=0, next_at=0, last_error=NULL, updated_at=datetime('now')`, id, dId);
    }
    for (const h of have) {
      if (!want.includes(h.device_id)) {
        q.run(`UPDATE sync_jobs SET op='delete', state='pending', attempts=0, next_at=0, last_error=NULL, updated_at=datetime('now')
               WHERE resident_id = ? AND device_id = ?`, id, h.device_id);
      }
    }
    if (r.deleted && !have.length) hardDelete(id);
    kick();
  }

  function replanAll() {
    const ids = loadDevices().map((d) => d.id);
    // задания на удалённые из панели домофоны выполнить уже нельзя — убираем
    if (ids.length) q.run(`DELETE FROM sync_jobs WHERE device_id NOT IN (${ids.map(() => '?').join(',')})`, ...ids);
    else q.run('DELETE FROM sync_jobs');
    for (const r of q.all('SELECT id FROM residents')) plan(r.id);
  }

  function hardDelete(id) {
    try { fs.unlinkSync(facePath(id)); } catch {}
    q.run('DELETE FROM residents WHERE id = ?', id);
  }

  // ---------- операции на домофоне ----------
  function userInfo(r) {
    const u = {
      employeeNo: r.employee_no, name: deviceName(r.name), userType: 'normal',
      Valid: { enable: !!r.active, beginTime: r.valid_from || '2025-01-01T00:00:00', endTime: r.valid_to || '2037-12-31T23:59:59', timeType: 'local' },
      doorRight: '1', RightPlan: [{ doorNo: 1, planTemplateNo: '1' }],
    };
    if (r.apartment) u.roomNumber = Number(r.apartment);
    if (r.floor !== null && r.floor !== undefined) u.floorNumber = r.floor;
    if (r.pin) u.password = r.pin;
    return { UserInfo: u };
  }
  const sid = () => crypto.randomBytes(6).toString('hex');

  async function deviceFindUser(dev, emp) {
    const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/UserInfo/Search?format=json', {
      UserInfoSearchCond: { searchID: sid(), searchResultPosition: 0, maxResults: 1, EmployeeNoList: [{ employeeNo: emp }] },
    });
    return (d.UserInfoSearch?.UserInfo || [])[0] || null;
  }

  async function upsertOn(dev, r, job) {
    const existing = await deviceFindUser(dev, r.employee_no);
    // Запись с нашим номером есть, но мы её туда не писали — это чужой житель, не трогаем
    if (existing && !job.ever_ok && existing.name !== deviceName(r.name)) {
      throw Object.assign(new DeviceError(`На домофоне уже есть другой житель с номером ${r.employee_no}`), { conflict: true });
    }
    try {
      await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/UserInfo/SetUp?format=json', userInfo(r));
    } catch (e) {
      // старые прошивки без SetUp
      await isapiJson(dev, existing ? 'PUT' : 'POST', `/ISAPI/AccessControl/UserInfo/${existing ? 'Modify' : 'Record'}?format=json`, userInfo(r));
    }
    // карты: приводим набор на домофоне к набору в базе
    const want = q.all('SELECT card_no FROM cards WHERE resident_id = ?', r.id).map((c) => c.card_no);
    const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/CardInfo/Search?format=json', {
      CardInfoSearchCond: { searchID: sid(), searchResultPosition: 0, maxResults: 30, EmployeeNoList: [{ employeeNo: r.employee_no }] },
    });
    const have = (d.CardInfoSearch?.CardInfo || []).map((c) => c.cardNo);
    const extra = have.filter((c) => !want.includes(c));
    if (extra.length) {
      await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/CardInfo/Delete?format=json', { CardInfoDelCond: { CardNoList: extra.map((cardNo) => ({ cardNo })) } });
    }
    for (const cardNo of want.filter((c) => !have.includes(c))) {
      await isapiJson(dev, 'POST', '/ISAPI/AccessControl/CardInfo/Record?format=json',
        { CardInfo: { employeeNo: r.employee_no, cardNo, cardType: 'normalCard' } });
    }
    // лицо — только если изменилось
    if (r.face_ver !== job.synced_face_ver) {
      if (r.face_ver > 0) await setFace(dev, r.employee_no, fs.readFileSync(facePath(r.id)));
      else await deleteFaceOn(dev, r.employee_no).catch(() => {});
      q.run('UPDATE sync_jobs SET synced_face_ver = ? WHERE resident_id = ? AND device_id = ?', r.face_ver, r.id, dev.id);
    }
  }

  const deleteFaceOn = (dev, emp) => isapiJson(dev, 'PUT', '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD', { FPID: [{ value: emp }] });

  async function deleteOn(dev, r, job) {
    if (!job.ever_ok) return; // мы туда ничего не писали
    await deleteFaceOn(dev, r.employee_no).catch(() => {});
    await isapiJson(dev, 'PUT', '/ISAPI/AccessControl/UserInfo/Delete?format=json',
      { UserInfoDelCond: { EmployeeNoList: [{ employeeNo: r.employee_no }] } });
  }

  // ---------- фоновая очередь ----------
  let busy = false, timer = null;
  function kick() { clearTimeout(timer); timer = setTimeout(work, 500); }
  async function work() {
    if (busy) return;
    busy = true;
    try {
      const devices = new Map(loadDevices().map((d) => [d.id, d]));
      const jobs = q.all(`SELECT * FROM sync_jobs WHERE state IN ('pending','error') AND next_at <= ? ORDER BY next_at LIMIT 8`, Date.now());
      for (const job of jobs) {
        const dev = devices.get(job.device_id);
        const r = q.get('SELECT * FROM residents WHERE id = ?', job.resident_id);
        if (!dev || !r) { q.run('DELETE FROM sync_jobs WHERE resident_id = ? AND device_id = ?', job.resident_id, job.device_id); continue; }
        try {
          if (job.op === 'upsert') {
            await upsertOn(dev, r, job);
            q.run(`UPDATE sync_jobs SET state='ok', ever_ok=1, attempts=0, last_error=NULL, updated_at=datetime('now') WHERE resident_id=? AND device_id=? AND op='upsert'`, r.id, dev.id);
          } else {
            await deleteOn(dev, r, job);
            q.run('DELETE FROM sync_jobs WHERE resident_id = ? AND device_id = ?', r.id, dev.id);
            if (r.deleted && !q.get('SELECT 1 AS x FROM sync_jobs WHERE resident_id = ?', r.id)) hardDelete(r.id);
          }
        } catch (e) {
          const attempts = job.attempts + 1;
          const state = e.conflict ? 'conflict' : 'error';
          const next = e.conflict ? Number.MAX_SAFE_INTEGER : Date.now() + BACKOFF[Math.min(attempts - 1, BACKOFF.length - 1)];
          q.run(`UPDATE sync_jobs SET state=?, attempts=?, next_at=?, last_error=?, updated_at=datetime('now') WHERE resident_id=? AND device_id=?`,
            state, attempts, next, String(e.message).slice(0, 300), r.id, dev.id);
          log(`sync ${r.employee_no} → ${dev.ip}: ${e.message}`);
        }
        await new Promise((x) => setTimeout(x, 500)); // бережём домофоны
      }
    } finally {
      busy = false;
      const due = q.get(`SELECT MIN(next_at) AS n FROM sync_jobs WHERE state IN ('pending','error')`)?.n;
      if (due !== null && due !== undefined) { clearTimeout(timer); timer = setTimeout(work, Math.max(1000, Math.min(due - Date.now(), 60e3))); }
    }
  }

  // ---------- публичные операции ----------
  function syncSummary(id) {
    const rows = q.all('SELECT op, state FROM sync_jobs WHERE resident_id = ?', id);
    const s = { total: 0, ok: 0, pending: 0, error: 0, conflict: 0 };
    for (const r of rows) {
      if (r.op === 'delete') { s.pending++; continue; }
      s.total++; s[r.state]++;
    }
    return s;
  }
  const view = (r) => r && ({
    id: r.id, employeeNo: r.employee_no, name: r.name, phone: r.phone, entrance: r.entrance, apartment: r.apartment,
    floor: r.floor, hasPin: !!r.pin, validFrom: r.valid_from, validTo: r.valid_to, active: !!r.active, hasFace: r.face_ver > 0,
    appAccess: !!r.pass_hash, codeIssuedAt: r.code_issued_at, createdAt: r.created_at,
    cards: q.all('SELECT card_no FROM cards WHERE resident_id = ? ORDER BY created_at', r.id).map((c) => c.card_no),
    sync: syncSummary(r.id),
  });

  function list({ q: search = '', entrance } = {}) {
    const like = `%${String(search).trim().toLowerCase()}%`;
    const rows = q.all(`SELECT * FROM residents WHERE deleted = 0
      AND (? = '%%' OR lower(name) LIKE ? OR ifnull(phone,'') LIKE ? OR ifnull(apartment,'') LIKE ? OR employee_no LIKE ?)
      AND (? IS NULL OR entrance = ?)
      ORDER BY entrance, CAST(apartment AS INTEGER), name`, like, like, like, like, like, entrance ?? null, entrance ?? null);
    return rows.map(view);
  }

  function get(id) {
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0', id);
    if (!r) return null;
    const devices = new Map(loadDevices().map((d) => [d.id, d]));
    return {
      ...view(r),
      devices: q.all('SELECT * FROM sync_jobs WHERE resident_id = ?', id).map((j) => ({
        deviceId: j.device_id, name: devices.get(j.device_id)?.name || '—', op: j.op, state: j.state,
        error: j.last_error, attempts: j.attempts, updatedAt: j.updated_at,
      })),
    };
  }

  function create(b) {
    const data = clean(b);
    if (data.phone && q.get('SELECT id FROM residents WHERE phone = ? AND deleted = 0', data.phone)) throw err('Житель с таким телефоном уже есть');
    const id = q.tx(() => {
      const max = q.get(`SELECT MAX(CAST(substr(employee_no, 3) AS INTEGER)) AS m FROM residents`)?.m || 0;
      const emp = EMP_PREFIX + String(max + 1).padStart(6, '0');
      const cols = ['employee_no', ...Object.keys(data)];
      return q.run(`INSERT INTO residents(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, emp, ...Object.values(data)).lastInsertRowid;
    });
    plan(Number(id));
    return get(Number(id));
  }

  function update(id, b) {
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0', id);
    if (!r) throw Object.assign(new Error('Житель не найден'), { status: 404 });
    const data = clean(b, true);
    if (data.phone && q.get('SELECT id FROM residents WHERE phone = ? AND id != ? AND deleted = 0', data.phone, id)) throw err('Житель с таким телефоном уже есть');
    if (Object.keys(data).length) {
      q.run(`UPDATE residents SET ${Object.keys(data).map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...Object.values(data), id);
    }
    plan(id);
    return get(id);
  }

  function remove(id) {
    q.run(`UPDATE residents SET deleted = 1, active = 0, phone = NULL, updated_at = datetime('now') WHERE id = ?`, id);
    q.run('DELETE FROM app_sessions WHERE resident_id = ?', id);
    plan(id);
  }

  function addCard(id, cardNo) {
    const no = String(cardNo || '').trim();
    if (!/^[0-9A-Za-z]{1,32}$/.test(no)) throw err('Номер карты: цифры и латиница, до 32 символов');
    const other = q.get('SELECT resident_id FROM cards WHERE card_no = ?', no);
    if (other) throw err(other.resident_id === id ? 'Эта карта уже привязана' : 'Эта карта привязана к другому жителю');
    if (q.get('SELECT COUNT(*) AS n FROM cards WHERE resident_id = ?', id).n >= 5) throw err('Не больше 5 карт на жителя');
    q.run('INSERT INTO cards(card_no, resident_id) VALUES (?, ?)', no, id);
    plan(id);
    return get(id);
  }
  function removeCard(id, cardNo) {
    q.run('DELETE FROM cards WHERE resident_id = ? AND card_no = ?', id, String(cardNo));
    plan(id);
    return get(id);
  }
  function setFacePhoto(id, jpeg) {
    if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw err('Нужна фотография в формате JPEG');
    fs.writeFileSync(facePath(id), jpeg);
    q.run(`UPDATE residents SET face_ver = face_ver + 1, updated_at = datetime('now') WHERE id = ?`, id);
    plan(id);
    return get(id);
  }
  function removeFace(id) {
    try { fs.unlinkSync(facePath(id)); } catch {}
    q.run(`UPDATE residents SET face_ver = 0, updated_at = datetime('now') WHERE id = ?`, id);
    plan(id);
    return get(id);
  }
  const facePhoto = (id) => { try { return fs.readFileSync(facePath(id)); } catch { return null; } };

  // Код входа в приложение: показываем администратору один раз, храним только хэш
  function issueCode(id) {
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0', id);
    if (!r) throw Object.assign(new Error('Житель не найден'), { status: 404 });
    if (!r.phone) throw err('Сначала укажите телефон жителя — это его логин в приложении');
    const code = String(crypto.randomInt(100000, 1000000));
    const { salt, hash } = hashSecret(code);
    q.run(`UPDATE residents SET pass_hash = ?, pass_salt = ?, code_issued_at = datetime('now') WHERE id = ?`, hash, salt, id);
    q.run('DELETE FROM app_sessions WHERE resident_id = ?', id);
    return { phone: r.phone, code };
  }

  // QR-пропуск: каждый домофон жителя сам выпускает зашифрованный код (V002…) на его номер.
  // valid — минут (5…43200, т. е. до 30 дней), times — число проходов (1…1000).
  async function issueQr(id, { valid = 60, times = 10 } = {}) {
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0', id);
    if (!r) throw Object.assign(new Error('Житель не найден'), { status: 404 });
    if (!r.active) throw err('Доступ жителя закрыт');
    valid = Math.min(43200, Math.max(5, Number(valid) || 60));
    times = Math.min(1000, Math.max(1, Number(times) || 10));
    const devices = new Map(loadDevices().map((d) => [d.id, d]));
    const jobs = q.all(`SELECT device_id FROM sync_jobs WHERE resident_id = ? AND op = 'upsert' AND state = 'ok'`, id);
    if (!jobs.length) throw err('Житель ещё не записан ни на один домофон — дождитесь записи');
    const out = [];
    for (const j of jobs) {
      const dev = devices.get(j.device_id);
      if (!dev) continue;
      try {
        const d = await isapiJson(dev, 'POST', '/ISAPI/AccessControl/QRCodeInfo?format=json',
          { QRCodeInfoCond: { employeeNo: r.employee_no, valid, times } });
        const code = d.QRCodeInfo?.QRCodeString;
        out.push(code ? { deviceId: dev.id, name: dev.name, ...deviceRole(dev), code } : { deviceId: dev.id, name: dev.name, error: 'Домофон не вернул код' });
      } catch (e) { out.push({ deviceId: dev.id, name: dev.name, error: e.message }); }
    }
    return { validMinutes: valid, times, expiresAt: new Date(Date.now() + valid * 60e3).toISOString(), codes: out };
  }

  function resync(id) {
    q.run(`UPDATE sync_jobs SET state='pending', attempts=0, next_at=0, last_error=NULL WHERE resident_id = ? AND state != 'ok'`, id);
    q.run(`UPDATE sync_jobs SET state='pending', next_at=0 WHERE resident_id = ? AND state = 'ok' AND op = 'upsert'`, id);
    kick();
    return get(id);
  }

  function overview() {
    const j = q.get(`SELECT
      SUM(CASE WHEN state='ok' AND op='upsert' THEN 1 ELSE 0 END) AS ok,
      SUM(CASE WHEN state='pending' OR op='delete' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN state='error' THEN 1 ELSE 0 END) AS error,
      SUM(CASE WHEN state='conflict' THEN 1 ELSE 0 END) AS conflict FROM sync_jobs`);
    return {
      residents: q.get('SELECT COUNT(*) AS n FROM residents WHERE deleted = 0').n,
      withApp: q.get('SELECT COUNT(*) AS n FROM residents WHERE deleted = 0 AND pass_hash IS NOT NULL').n,
      sync: { ok: j.ok || 0, pending: j.pending || 0, error: j.error || 0, conflict: j.conflict || 0 },
    };
  }

  // Двери, доступные жителю: домофоны его подъезда и все калитки
  function doorsFor(residentId) {
    const r = q.get('SELECT * FROM residents WHERE id = ? AND deleted = 0 AND active = 1', residentId);
    if (!r) return [];
    return loadDevices().filter((d) => { const role = deviceRole(d); return role.kind === 'gate' || role.entrance === r.entrance; })
      .map((d) => ({ ...d, role: deviceRole(d) }));
  }

  // вход в приложение
  function verifyLogin(phone, secret) {
    const p = normalizePhone(phone);
    const r = p && q.get('SELECT * FROM residents WHERE phone = ? AND deleted = 0', p);
    if (!r || !r.active || !checkSecret(secret, r.pass_salt, r.pass_hash)) return null;
    return r;
  }
  function setPassword(id, password) {
    if (String(password || '').length < 6) throw err('Пароль — минимум 6 символов');
    const { salt, hash } = hashSecret(password);
    q.run(`UPDATE residents SET pass_hash = ?, pass_salt = ?, updated_at = datetime('now') WHERE id = ?`, hash, salt, id);
  }

  setTimeout(work, 3000);
  return {
    deviceRole, normalizePhone, list, get, create, update, remove, addCard, removeCard, setFacePhoto, removeFace, facePhoto,
    issueCode, issueQr, resync, replanAll, overview, doorsFor, verifyLogin, setPassword, raw: (id) => q.get('SELECT * FROM residents WHERE id = ?', id),
  };
};
