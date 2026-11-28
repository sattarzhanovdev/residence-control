// Адаптер МБанка. Пока договора нет, адаптер выключен (configured() === false).
// Контракт описан в docs/MBANK.md — его нужно сверить с документацией МБанка и поправить
// только этот файл: остальная система работает с провайдером через create() и вебхук.
//
// Переменные окружения:
//   MBANK_API_URL      — базовый адрес API МБанка
//   MBANK_MERCHANT_ID  — идентификатор мерчанта
//   MBANK_SECRET       — секрет для подписи запросов и проверки вебхуков (HMAC-SHA256)
const crypto = require('crypto');
const https = require('https');

const sign = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('hex');

function postJson(url, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({ host: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'POST', timeout: 15000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers } }, (res) => {
      let t = ''; res.on('data', (c) => (t += c));
      res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(t || '{}') }); } catch { reject(new Error(`МБанк: ответ не JSON (HTTP ${res.statusCode})`)); } });
    });
    req.on('timeout', () => req.destroy(new Error('МБанк не отвечает')));
    req.on('error', reject);
    req.end(body);
  });
}

// Статусы МБанка → наши (сверить с документацией)
const STATUS = { SUCCESS: 'succeeded', PAID: 'succeeded', COMPLETED: 'succeeded', FAILED: 'failed', DECLINED: 'failed', CANCELED: 'cancelled', CANCELLED: 'cancelled' };

module.exports = function mbankProvider({ publicUrl, env = process.env }) {
  const cfg = () => ({ url: env.MBANK_API_URL, merchant: env.MBANK_MERCHANT_ID, secret: env.MBANK_SECRET });
  return {
    title: 'МБанк',
    configured: () => { const c = cfg(); return !!(c.url && c.merchant && c.secret); },

    // Создать платёж в МБанке и вернуть ссылку/QR для оплаты
    async create({ paymentId, amount, description }) {
      const c = cfg();
      const body = JSON.stringify({
        merchant_id: c.merchant, order_id: paymentId, amount, currency: 'KGS', description,
        callback_url: `${publicUrl()}/api/pay/mbank/webhook`,
        return_url: `${publicUrl()}/pay/return/${paymentId}`,
      });
      const r = await postJson(`${c.url.replace(/\/$/, '')}/payments`, body, { 'X-Merchant-Id': c.merchant, 'X-Signature': sign(c.secret, body) });
      if (r.status >= 300 || !(r.data.payment_url || r.data.qr)) throw new Error(r.data.message || `HTTP ${r.status}`);
      return { type: r.data.payment_url ? 'redirect' : 'qr', url: r.data.payment_url, qr: r.data.qr, externalId: r.data.transaction_id };
    },

    // Проверить подпись вебхука и разобрать его: { paymentId, status, externalId }
    parseWebhook(rawBody, headers) {
      const c = cfg();
      const got = String(headers['x-signature'] || '');
      const want = sign(c.secret || '', rawBody);
      if (!c.secret || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
        throw Object.assign(new Error('Неверная подпись вебхука'), { status: 401 });
      }
      const d = JSON.parse(rawBody.toString('utf8'));
      const status = STATUS[String(d.status || '').toUpperCase()];
      if (!d.order_id || !status) throw Object.assign(new Error('Некорректный вебхук'), { status: 400 });
      return { paymentId: d.order_id, status, externalId: d.transaction_id, raw: d };
    },
  };
};
