// HTML-страницы оплаты (демо и возврат из банка) в стиле Amanat Residence:
// тёплый «бумажный» фон, серифный заголовок, тонкие рамки, синяя обводка у действия.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `${Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} сом`;

const shell = (title, body) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  :root { --parchment:#fefffc; --paper:#fff; --linen:#f9faf7; --graphite:#2c2c2c; --charcoal:#444141; --ash:#646464;
    --mist:#dee2de; --twilight:#282834; --dusk:#1f1f29; --signal:#41a1cf; --cerulean:#0081c0; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:var(--parchment); color:var(--charcoal);
    font:400 16px/1.5 Inter, system-ui, sans-serif; letter-spacing:-0.01em; display:flex; align-items:center; justify-content:center; padding:24px 16px; }
  .card { width:100%; max-width:420px; background:var(--paper); border:1px solid var(--mist); border-radius:16px; padding:32px 28px;
    box-shadow: rgba(0,0,0,.08) 0 1px 1px, rgba(0,0,0,.08) 0 4px 5px; }
  .brand { font:500 13px/1.3 Inter; color:var(--ash); letter-spacing:.02em; text-transform:uppercase; margin-bottom:20px; }
  h1 { font:400 40px/1.1 Fraunces, Georgia, serif; letter-spacing:-0.02em; color:var(--graphite); margin:0 0 8px; font-variation-settings:"opsz" 96; }
  .sub { color:var(--ash); margin:0 0 24px; }
  .row { display:flex; justify-content:space-between; padding:12px 0; border-top:1px solid var(--mist); font-size:15px; }
  .row span:first-child { color:var(--ash); }
  .demo { margin:20px 0 0; padding:12px 14px; background:var(--linen); border:1px solid var(--mist); border-radius:8px; font-size:13px; color:var(--ash); }
  form { display:flex; flex-direction:column; gap:10px; margin-top:24px; }
  button { font:500 15px/1 Inter; letter-spacing:-0.01em; border-radius:8px; padding:14px 16px; cursor:pointer; background:transparent; }
  .pay { border:1px solid var(--dusk); background:var(--dusk); color:#fff; }
  .ghost { border:1px solid var(--twilight); color:var(--twilight); }
  .ok { color:var(--cerulean); }
</style></head><body><main class="card">${body}</main></body></html>`;

function demoPayPage(p, appName) {
  if (!p) return shell('Платёж не найден', `<div class="brand">${esc(appName)}</div><h1>Платёж не найден</h1>`);
  const head = `<div class="brand">${esc(appName)} · оплата</div>`;
  const details = `<div class="row"><span>Счёт</span><span>${esc(p.invoiceNumber)}</span></div>
    <div class="row"><span>Назначение</span><span>${esc(p.title)}</span></div>
    <div class="row"><span>К оплате</span><span><b>${money(p.amount)}</b></span></div>`;
  if (p.status === 'succeeded') {
    return shell('Оплачено', `${head}<h1 class="ok">Оплачено</h1><p class="sub">Спасибо! Счёт закрыт. Вернитесь в приложение.</p>${details}`);
  }
  if (p.status !== 'pending') {
    return shell('Оплата отменена', `${head}<h1>Оплата отменена</h1><p class="sub">Деньги не списаны. Можно оплатить снова из приложения.</p>${details}`);
  }
  return shell('Оплата счёта', `${head}<h1>${money(p.amount)}</h1><p class="sub">Подтвердите оплату счёта</p>${details}
    <form method="post">
      <button class="pay" name="result" value="success">Оплатить ${money(p.amount)}</button>
      <button class="ghost" name="result" value="cancel">Отменить</button>
    </form>
    <p class="demo">Демо-режим: деньги не списываются. После подключения МБанка здесь будет страница банка.</p>`);
}

function returnPage(p, appName) {
  const ok = p && p.status === 'succeeded';
  return shell(ok ? 'Оплачено' : 'Оплата', `<div class="brand">${esc(appName)}</div>
    <h1${ok ? ' class="ok"' : ''}>${ok ? 'Оплачено' : 'Проверяем оплату'}</h1>
    <p class="sub">${ok ? 'Спасибо! Вернитесь в приложение.' : 'Вернитесь в приложение — статус обновится автоматически.'}</p>`);
}

module.exports = { demoPayPage, returnPage };
