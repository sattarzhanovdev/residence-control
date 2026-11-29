// Счета жителям и платежи по ним.
// Провайдеры оплаты подключаются одинаково (см. lib/payments/*): сейчас demo, позже mbank.
const crypto = require('crypto');

const toTyiyn = (som) => {
  const n = Number(String(som).replace(',', '.').replace(/\s/g, ''));
  if (!(n > 0 && n < 10_000_000)) throw Object.assign(new Error('Сумма должна быть больше нуля'), { status: 400 });
  return Math.round(n * 100);
};

module.exports = function billingService({ q, providers, log = console.log }) {
  const err = (m, status = 400) => Object.assign(new Error(m), { status });

  const view = (i) => i && ({
    id: i.id, number: i.number, residentId: i.resident_id, residentName: i.name, entrance: i.entrance, apartment: i.apartment,
    title: i.title, amount: i.amount / 100, period: i.period, dueDate: i.due_date, status: i.status,
    overdue: i.status === 'unpaid' && !!i.due_date && i.due_date < new Date().toISOString().slice(0, 10),
    paidAt: i.paid_at, createdAt: i.created_at, batchId: i.batch_id,
  });
  const SELECT = `SELECT i.*, r.name, r.entrance, r.apartment FROM invoices i JOIN residents r ON r.id = i.resident_id`;

  // Выставить счёт: одному жителю, всему подъезду или всем
  function issue(b) {
    const title = String(b.title || '').trim().slice(0, 120);
    if (!title) throw err('Укажите назначение счёта');
    const amount = toTyiyn(b.amount);
    const period = String(b.period || '').trim().slice(0, 20) || null;
    const due = String(b.dueDate || '').trim() || null;
    if (due && !/^\d{4}-\d\d-\d\d$/.test(due)) throw err('Неверная дата оплаты');
    let ids, target;
    if (b.residentId) { ids = [Number(b.residentId)]; target = 'resident'; }
    else if (b.entrance) target = 'entrance', ids = q.all('SELECT id FROM residents WHERE deleted = 0 AND active = 1 AND entrance = ?', Number(b.entrance)).map((r) => r.id);
    else if (b.all) target = 'all', ids = q.all('SELECT id FROM residents WHERE deleted = 0 AND active = 1').map((r) => r.id);
    else throw err('Выберите, кому выставить счёт');
    if (!ids.length) throw err('Нет жителей для выставления счёта');
    const year = new Date().getFullYear();
    let batchId;
    q.tx(() => {
      batchId = Number(q.run('INSERT INTO invoice_batches(title, amount, period, due_date, target, entrance) VALUES (?, ?, ?, ?, ?, ?)',
        title, amount, period, due, target, target === 'entrance' ? Number(b.entrance) : null).lastInsertRowid);
      for (const rid of ids) {
        const id = Number(q.run('INSERT INTO invoices(resident_id, title, amount, period, due_date, batch_id) VALUES (?, ?, ?, ?, ?, ?)', rid, title, amount, period, due, batchId).lastInsertRowid);
        q.run('UPDATE invoices SET number = ? WHERE id = ?', `AR-${year}-${String(id).padStart(6, '0')}`, id);
      }
    });
    return { created: ids.length, batchId };
  }

  // Даты в базе — UTC; группируем и фильтруем по местному времени (Бишкек, UTC+6)
  const TZ = `'${process.env.BILLING_TZ || '+6 hours'}'`;
  const LD = (col) => `date(${col}, ${TZ})`;
  const isDate = (d) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d);

  function list({ status, residentId, entrance, search, from, to } = {}) {
    const like = `%${String(search || '').trim().toLowerCase()}%`;
    const where = [], args = [];
    if (status === 'overdue') where.push(`i.status = 'unpaid' AND i.due_date IS NOT NULL AND i.due_date < date('now')`);
    else if (status) { where.push('i.status = ?'); args.push(status); }
    if (residentId) { where.push('i.resident_id = ?'); args.push(residentId); }
    if (entrance) { where.push('r.entrance = ?'); args.push(entrance); }
    if (isDate(from)) { where.push(`${LD('i.created_at')} >= ?`); args.push(from); }
    if (isDate(to)) { where.push(`${LD('i.created_at')} <= ?`); args.push(to); }
    if (like !== '%%') {
      where.push(`(lower(r.name) LIKE ? OR lower(i.title) LIKE ? OR ifnull(i.number,'') LIKE ? OR ifnull(r.apartment,'') LIKE ?)`);
      args.push(like, like, like, like);
    }
    return q.all(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.id DESC LIMIT 1000`, ...args).map(view);
  }

  // Статистика за период: начисления (по дате выставления) и поступления (по дате оплаты)
  function stats({ from, to, entrance } = {}) {
    const ent = entrance ? Number(entrance) : null;
    if (!isDate(from)) {
      const first = q.get(`SELECT min(${LD('created_at')}) AS d FROM invoices`);
      from = first?.d || new Date().toISOString().slice(0, 10);
    }
    if (!isDate(to)) to = q.get(`SELECT ${LD("'now'")} AS d`).d;
    if (from > to) [from, to] = [to, from];
    const days = (Date.parse(to) - Date.parse(from)) / 864e5 + 1;
    const gran = days > 62 ? 'month' : 'day';
    const B = (col) => (gran === 'month' ? `substr(${LD(col)}, 1, 7)` : LD(col));
    const R = `AND (? IS NULL OR r.entrance = ?)`;
    const inIssued = `i.status != 'cancelled' AND ${LD('i.created_at')} BETWEEN ? AND ? ${R}`;
    const inPaid = `i.status = 'paid' AND ${LD('i.paid_at')} BETWEEN ? AND ? ${R}`;
    const a = [from, to, ent, ent];
    const J = 'FROM invoices i JOIN residents r ON r.id = i.resident_id';
    const som = (v) => (v || 0) / 100;

    const issued = q.get(`SELECT COUNT(*) n, SUM(i.amount) sum, SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paidN ${J} WHERE ${inIssued}`, ...a);
    const received = q.get(`SELECT COUNT(*) n, SUM(i.amount) sum, AVG(julianday(i.paid_at) - julianday(i.created_at)) days ${J} WHERE ${inPaid}`, ...a);
    const cancelled = q.get(`SELECT COUNT(*) n ${J} WHERE i.status = 'cancelled' AND ${LD('i.created_at')} BETWEEN ? AND ? ${R}`, ...a);
    const debt = q.get(`SELECT COUNT(*) n, SUM(i.amount) sum,
      SUM(CASE WHEN i.due_date IS NOT NULL AND i.due_date < date('now') THEN 1 ELSE 0 END) overdueN,
      SUM(CASE WHEN i.due_date IS NOT NULL AND i.due_date < date('now') THEN i.amount ELSE 0 END) overdue,
      COUNT(DISTINCT i.resident_id) debtors ${J} WHERE i.status = 'unpaid' ${R}`, ent, ent);

    const issuedSeries = q.all(`SELECT ${B('i.created_at')} k, SUM(i.amount) sum, SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid, COUNT(*) n
      ${J} WHERE ${inIssued} GROUP BY k ORDER BY k`, ...a);
    const paidSeries = q.all(`SELECT ${B('i.paid_at')} k, SUM(i.amount) sum, COUNT(*) n ${J} WHERE ${inPaid} GROUP BY k ORDER BY k`, ...a);
    const byEntrance = q.all(`SELECT r.entrance e, COUNT(*) n, SUM(i.amount) sum, SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid
      ${J} WHERE ${inIssued} GROUP BY r.entrance ORDER BY r.entrance`, ...a);
    const byProvider = q.all(`SELECT ifnull((SELECT p.provider FROM payments p WHERE p.invoice_id = i.id AND p.status = 'succeeded' LIMIT 1), 'manual') prov,
      COUNT(*) n, SUM(i.amount) sum ${J} WHERE ${inPaid} GROUP BY prov ORDER BY sum DESC`, ...a);
    const topDebtors = q.all(`SELECT r.id, r.name, r.entrance, r.apartment, COUNT(*) n, SUM(i.amount) sum, MIN(i.due_date) since
      ${J} WHERE i.status = 'unpaid' ${R} GROUP BY r.id ORDER BY sum DESC LIMIT 5`, ent, ent);

    return {
      from, to, granularity: gran,
      issued: { count: issued.n || 0, amount: som(issued.sum), paidAmount: som(issued.paid), paidCount: issued.paidN || 0 },
      received: { count: received.n || 0, amount: som(received.sum), avgDays: received.days == null ? null : Math.round(received.days * 10) / 10 },
      cancelled: cancelled.n || 0,
      debt: { count: debt.n || 0, amount: som(debt.sum), overdueCount: debt.overdueN || 0, overdueAmount: som(debt.overdue), debtors: debt.debtors || 0 },
      issuedSeries: issuedSeries.map((x) => ({ key: x.k, amount: som(x.sum), paid: som(x.paid), count: x.n })),
      paidSeries: paidSeries.map((x) => ({ key: x.k, amount: som(x.sum), count: x.n })),
      byEntrance: byEntrance.map((x) => ({ entrance: x.e, count: x.n, amount: som(x.sum), paid: som(x.paid) })),
      byProvider: byProvider.map((x) => ({ provider: x.prov, count: x.n, amount: som(x.sum) })),
      topDebtors: topDebtors.map((x) => ({ id: x.id, name: x.name, entrance: x.entrance, apartment: x.apartment, count: x.n, amount: som(x.sum), since: x.since })),
    };
  }

  // ---------- выставления (пачки счетов) ----------
  const AGG = `COUNT(i.id) n,
    SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paidN,
    SUM(CASE WHEN i.status='unpaid' THEN 1 ELSE 0 END) unpaidN,
    SUM(CASE WHEN i.status='cancelled' THEN 1 ELSE 0 END) cancelledN,
    SUM(CASE WHEN i.status='unpaid' AND i.due_date IS NOT NULL AND i.due_date < date('now') THEN 1 ELSE 0 END) overdueN,
    SUM(CASE WHEN i.status!='cancelled' THEN i.amount ELSE 0 END) total,
    SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid,
    MAX(i.paid_at) lastPaid`;
  const aggView = (x) => ({
    count: x.n || 0, paidCount: x.paidN || 0, unpaidCount: x.unpaidN || 0, cancelledCount: x.cancelledN || 0, overdueCount: x.overdueN || 0,
    total: (x.total || 0) / 100, paid: (x.paid || 0) / 100, debt: ((x.total || 0) - (x.paid || 0)) / 100, lastPaidAt: x.lastPaid || null,
  });
  const batchView = (b) => ({
    id: b.id, title: b.title, amount: b.amount / 100, period: b.period, dueDate: b.due_date, createdAt: b.created_at,
    target: b.target, entrance: b.entrance,
    targetLabel: b.target === 'all' ? 'Всем жителям' : b.target === 'entrance' ? `Подъезд ${b.entrance}`
      : b.target === 'resident' ? (b.rname || 'Житель') : `Жителей: ${b.n}`,
    ...aggView(b),
  });

  function batches({ from, to, entrance, search, status } = {}) {
    const where = [], args = [];
    if (isDate(from)) { where.push(`${LD('b.created_at')} >= ?`); args.push(from); }
    if (isDate(to)) { where.push(`${LD('b.created_at')} <= ?`); args.push(to); }
    if (entrance) { where.push('r.entrance = ?'); args.push(Number(entrance)); }
    let list = q.all(`SELECT b.*, ${AGG}, MIN(r.name) rname FROM invoice_batches b JOIN invoices i ON i.batch_id = b.id JOIN residents r ON r.id = i.resident_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY b.id ORDER BY b.created_at DESC, b.id DESC LIMIT 500`, ...args).map(batchView);
    // поиск — в JS: SQLite не умеет переводить кириллицу в нижний регистр
    const s = String(search || '').trim().toLowerCase();
    if (s) list = list.filter((b) => `${b.title} ${b.period || ''} ${b.targetLabel}`.toLowerCase().includes(s));
    if (status === 'open') list = list.filter((b) => b.unpaidCount > 0);
    if (status === 'overdue') list = list.filter((b) => b.overdueCount > 0);
    if (status === 'done') list = list.filter((b) => b.unpaidCount === 0);
    return list;
  }

  const PROVIDER = `(SELECT p.provider FROM payments p WHERE p.invoice_id = i.id AND p.status = 'succeeded' ORDER BY p.created_at DESC LIMIT 1)`;
  function batch(id) {
    const b = q.get(`SELECT b.*, ${AGG}, MIN(r.name) rname FROM invoice_batches b JOIN invoices i ON i.batch_id = b.id
      JOIN residents r ON r.id = i.resident_id WHERE b.id = ? GROUP BY b.id`, id);
    if (!b) throw err('Выставление не найдено', 404);
    const J = 'FROM invoices i JOIN residents r ON r.id = i.resident_id WHERE i.batch_id = ?';
    const byEntrance = q.all(`SELECT r.entrance e, ${AGG} ${J} GROUP BY r.entrance ORDER BY r.entrance`, id)
      .map((x) => ({ entrance: x.e, ...aggView(x) }));
    const byProvider = q.all(`SELECT ifnull(${PROVIDER}, 'manual') prov, COUNT(*) n, SUM(i.amount) sum ${J} AND i.status = 'paid' GROUP BY prov ORDER BY sum DESC`, id)
      .map((x) => ({ provider: x.prov, count: x.n, amount: x.sum / 100 }));
    const byDay = q.all(`SELECT ${LD('i.paid_at')} d, COUNT(*) n, SUM(i.amount) sum ${J} AND i.status = 'paid' GROUP BY d ORDER BY d`, id)
      .map((x) => ({ date: x.d, count: x.n, amount: x.sum / 100 }));
    const invoices = q.all(`SELECT i.*, r.name, r.entrance, r.apartment, r.phone, ${PROVIDER} provider ${J}
      ORDER BY (i.status = 'unpaid') DESC, r.entrance, CAST(r.apartment AS INTEGER), r.name`, id)
      .map((i) => ({ ...view(i), phone: i.phone, provider: i.provider || (i.status === 'paid' ? 'manual' : null) }));
    const paidDays = invoices.filter((i) => i.paidAt).map((i) => (Date.parse(i.paidAt + 'Z') - Date.parse(i.createdAt + 'Z')) / 864e5);
    return {
      ...batchView(b), today: q.get(`SELECT ${LD("'now'")} AS d`).d, issuedDate: q.get(`SELECT ${LD('?')} AS d`, b.created_at).d,
      avgDays: paidDays.length ? Math.round((paidDays.reduce((a, x) => a + x, 0) / paidDays.length) * 10) / 10 : null,
      byEntrance, byProvider, byDay, invoices,
    };
  }

  // Отменить все неоплаченные счета выставления
  function cancelBatch(id) {
    const ids = q.all(`SELECT id FROM invoices WHERE batch_id = ? AND status = 'unpaid'`, id).map((x) => x.id);
    q.tx(() => ids.forEach((iid) => {
      q.run(`UPDATE invoices SET status = 'cancelled' WHERE id = ?`, iid);
      q.run(`UPDATE payments SET status = 'cancelled', updated_at = datetime('now') WHERE invoice_id = ? AND status = 'pending'`, iid);
    }));
    return { cancelled: ids.length };
  }

  const get = (id) => view(q.get(`${SELECT} WHERE i.id = ?`, id));

  function cancel(id) {
    const i = q.get('SELECT * FROM invoices WHERE id = ?', id);
    if (!i) throw err('Счёт не найден', 404);
    if (i.status === 'paid') throw err('Оплаченный счёт отменить нельзя');
    q.run(`UPDATE invoices SET status = 'cancelled' WHERE id = ?`, id);
    q.run(`UPDATE payments SET status = 'cancelled', updated_at = datetime('now') WHERE invoice_id = ? AND status = 'pending'`, id);
    return get(id);
  }

  // Отметить оплату вручную (наличные, перевод) — из админ-панели
  function markPaid(id) {
    const i = q.get('SELECT * FROM invoices WHERE id = ?', id);
    if (!i) throw err('Счёт не найден', 404);
    if (i.status !== 'unpaid') throw err('Счёт уже закрыт');
    const pid = crypto.randomUUID();
    q.run(`INSERT INTO payments(id, invoice_id, provider, status, amount) VALUES (?, ?, 'manual', 'succeeded', ?)`, pid, id, i.amount);
    q.run(`UPDATE invoices SET status = 'paid', paid_at = datetime('now') WHERE id = ?`, id);
    return get(id);
  }

  function summary() {
    const s = q.get(`SELECT
      SUM(CASE WHEN status='unpaid' THEN amount ELSE 0 END) AS unpaid,
      SUM(CASE WHEN status='unpaid' THEN 1 ELSE 0 END) AS unpaidCount,
      SUM(CASE WHEN status='unpaid' AND due_date IS NOT NULL AND due_date < date('now') THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN status='paid' AND paid_at >= date('now','start of month') THEN amount ELSE 0 END) AS paidMonth
      FROM invoices`);
    return { unpaid: (s.unpaid || 0) / 100, unpaidCount: s.unpaidCount || 0, overdue: s.overdue || 0, paidMonth: (s.paidMonth || 0) / 100 };
  }

  const payments = (limit = 200) => q.all(`SELECT p.*, i.number, i.title, r.name FROM payments p
    JOIN invoices i ON i.id = p.invoice_id JOIN residents r ON r.id = i.resident_id ORDER BY p.created_at DESC LIMIT ?`, limit)
    .map((p) => ({ id: p.id, invoiceNumber: p.number, title: p.title, residentName: p.name, provider: p.provider,
      status: p.status, amount: p.amount / 100, createdAt: p.created_at }));

  // ---------- оплата жителем ----------
  async function startPayment(invoiceId, residentId, providerName) {
    const i = q.get('SELECT * FROM invoices WHERE id = ? AND resident_id = ?', invoiceId, residentId);
    if (!i) throw err('Счёт не найден', 404);
    if (i.status !== 'unpaid') throw err('Этот счёт уже закрыт');
    const provider = providers[providerName];
    if (!provider) throw err('Способ оплаты недоступен');
    if (provider.configured && !provider.configured()) throw err(`${provider.title} пока не подключён`);
    const id = crypto.randomUUID();
    q.run(`INSERT INTO payments(id, invoice_id, provider, status, amount) VALUES (?, ?, ?, 'pending', ?)`, id, invoiceId, providerName, i.amount);
    try {
      const r = q.get('SELECT * FROM residents WHERE id = ?', residentId);
      const action = await provider.create({ paymentId: id, amount: i.amount, description: `${i.number}: ${i.title}`, invoice: i, resident: r });
      if (action.externalId) q.run('UPDATE payments SET external_id = ? WHERE id = ?', action.externalId, id);
      return { paymentId: id, action };
    } catch (e) {
      q.run(`UPDATE payments SET status = 'failed', raw = ?, updated_at = datetime('now') WHERE id = ?`, String(e.message), id);
      throw err('Не удалось начать оплату: ' + e.message, 502);
    }
  }

  // Итог платежа от провайдера (демо-страница или вебхук банка). Повторный вызов безопасен.
  function completePayment(paymentId, status, { externalId, raw } = {}) {
    const p = q.get('SELECT * FROM payments WHERE id = ?', paymentId);
    if (!p) throw err('Платёж не найден', 404);
    if (p.status !== 'pending') return paymentStatus(paymentId);
    q.tx(() => {
      q.run(`UPDATE payments SET status = ?, external_id = COALESCE(?, external_id), raw = ?, updated_at = datetime('now') WHERE id = ?`,
        status, externalId || null, raw ? JSON.stringify(raw).slice(0, 4000) : null, paymentId);
      if (status === 'succeeded') q.run(`UPDATE invoices SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status = 'unpaid'`, p.invoice_id);
    });
    log(`payment ${paymentId} (${p.provider}) → ${status}`);
    return paymentStatus(paymentId);
  }

  function paymentStatus(paymentId, residentId) {
    const p = q.get(`SELECT p.*, i.resident_id, i.number, i.title FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = ?`, paymentId);
    if (!p || (residentId && p.resident_id !== residentId)) return null;
    return { id: p.id, status: p.status, provider: p.provider, amount: p.amount / 100, invoiceId: p.invoice_id, invoiceNumber: p.number, title: p.title };
  }

  const forResident = (rid) => q.all(`${SELECT} WHERE i.resident_id = ? AND i.status != 'cancelled' ORDER BY (i.status = 'unpaid') DESC, i.id DESC LIMIT 100`, rid).map(view);

  return { issue, list, stats, batches, batch, cancelBatch, get, cancel, markPaid, summary, payments, startPayment, completePayment, paymentStatus, forResident };
};
