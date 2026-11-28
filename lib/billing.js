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
    paidAt: i.paid_at, createdAt: i.created_at,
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
    let ids;
    if (b.residentId) ids = [Number(b.residentId)];
    else if (b.entrance) ids = q.all('SELECT id FROM residents WHERE deleted = 0 AND active = 1 AND entrance = ?', Number(b.entrance)).map((r) => r.id);
    else if (b.all) ids = q.all('SELECT id FROM residents WHERE deleted = 0 AND active = 1').map((r) => r.id);
    else throw err('Выберите, кому выставить счёт');
    if (!ids.length) throw err('Нет жителей для выставления счёта');
    const year = new Date().getFullYear();
    q.tx(() => {
      for (const rid of ids) {
        const id = Number(q.run('INSERT INTO invoices(resident_id, title, amount, period, due_date) VALUES (?, ?, ?, ?, ?)', rid, title, amount, period, due).lastInsertRowid);
        q.run('UPDATE invoices SET number = ? WHERE id = ?', `AR-${year}-${String(id).padStart(6, '0')}`, id);
      }
    });
    return { created: ids.length };
  }

  function list({ status, residentId, entrance, search } = {}) {
    const like = `%${String(search || '').trim().toLowerCase()}%`;
    return q.all(`${SELECT} WHERE (? IS NULL OR i.status = ?) AND (? IS NULL OR i.resident_id = ?) AND (? IS NULL OR r.entrance = ?)
      AND (? = '%%' OR lower(r.name) LIKE ? OR lower(i.title) LIKE ? OR ifnull(i.number,'') LIKE ? OR ifnull(r.apartment,'') LIKE ?)
      ORDER BY i.id DESC LIMIT 500`,
    status || null, status || null, residentId || null, residentId || null, entrance || null, entrance || null, like, like, like, like, like).map(view);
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

  return { issue, list, get, cancel, markPaid, summary, payments, startPayment, completePayment, paymentStatus, forResident };
};
