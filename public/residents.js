// Разделы «Жители» (общий реестр) и «Счета». Общие помощники ($, api, toast, esc, busy, toJpeg…) — из app.js.
(() => {
  const resDlg = $('#resDlg'), resForm = $('#resForm'), invDlg = $('#invDlg'), invForm = $('#invForm');
  Object.assign(window, { resDlg, invDlg });
  const money = (n) => Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  let layout = { entrances: [], gates: [] };
  let residentsList = [];
  let current = null; // открытый житель

  async function loadLayout() {
    layout = await api('GET', '/api/entrances');
    const opts = layout.entrances.map((e) => `<option value="${e}">Подъезд ${e}</option>`).join('');
    for (const sel of ['#resEntrance', '#invEntrance']) {
      const keep = $(sel).value;
      $(sel).innerHTML = '<option value="">Все подъезды</option>' + opts;
      $(sel).value = keep;
    }
    $('#resEntranceSel').innerHTML = opts || '<option value="">Сначала укажите подъезды у домофонов</option>';
    $('#invEntranceSel').innerHTML = opts;
  }

  // ---------- жители ----------
  const syncBadge = (s) => {
    if (!s.total) return '<span class="badge">нет домофонов</span>';
    if (s.error || s.conflict) return `<span class="badge bad">ошибка ${s.error + s.conflict} из ${s.total}</span>`;
    if (s.pending) return `<span class="badge wait">записывается ${s.ok}/${s.total}</span>`;
    return `<span class="badge ok">${s.ok}/${s.total}</span>`;
  };

  async function loadResidents() {
    await loadLayout().catch(() => {});
    const qs = new URLSearchParams({ q: $('#resSearch').value.trim() });
    if ($('#resEntrance').value) qs.set('entrance', $('#resEntrance').value);
    const body = $('#resBody');
    try {
      residentsList = await api('GET', `/api/residents?${qs}`);
      $('#resInfo').textContent = `Всего: ${residentsList.length}`;
      body.innerHTML = residentsList.length ? residentsList.map((r) => `
        <tr class="click" data-id="${r.id}">
          <td><b>${esc(r.name)}</b>${r.active ? '' : ' <span class="badge bad">доступ закрыт</span>'}<div class="sub">№ ${esc(r.employeeNo)}</div></td>
          <td>${r.entrance}</td>
          <td>${esc(r.apartment || '—')}</td>
          <td>${esc(r.phone || '—')}</td>
          <td>${[r.cards.length && `карт: ${r.cards.length}`, r.hasFace && 'лицо', r.hasPin && 'PIN'].filter(Boolean).join(' · ') || '—'}</td>
          <td>${r.appAccess ? '<span class="badge ok">есть вход</span>' : '<span class="badge">нет</span>'}</td>
          <td>${syncBadge(r.sync)}</td>
        </tr>`).join('')
        : `<tr class="empty-row"><td colspan="7">${$('#resSearch').value ? 'Никого не найдено' : 'Пока нет жителей — нажмите «Добавить жителя»'}</td></tr>`;
    } catch (e) { body.innerHTML = `<tr class="empty-row"><td colspan="7">${esc(e.message)}</td></tr>`; }
  }
  let resT;
  $('#resSearch').oninput = () => { clearTimeout(resT); resT = setTimeout(loadResidents, 300); };
  $('#resEntrance').onchange = loadResidents;
  $('#resBody').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) openResident(Number(tr.dataset.id)); });
  $('#resAddBtn').onclick = () => openResident(null);

  function whereText(entrance) {
    const n = layout.devices?.filter((d) => d.kind === 'entrance' && d.entrance === Number(entrance)).length || 0;
    const g = layout.gates.length;
    return entrance ? `Будет записан на ${n} домофон(а) подъезда ${entrance} и ${g} калитк${g === 1 ? 'у' : 'и'}.` : '';
  }
  $('#resEntranceSel').onchange = () => { $('#resWhere').textContent = whereText($('#resEntranceSel').value); };

  async function openResident(id) {
    await loadLayout().catch(() => {});
    resForm.reset();
    $('#resError').textContent = '';
    const f = resForm.elements;
    current = id ? await api('GET', `/api/residents/${id}`).catch((e) => { toast(e.message, 'bad'); return null; }) : null;
    if (id && !current) return;
    $('#resEyebrow').textContent = current ? `Житель № ${current.employeeNo}` : 'Новый житель';
    $('#resTitle').textContent = current ? current.name : 'Новый житель';
    $('#resDelete').hidden = $('#resExtra').hidden = !current;
    $('#resClearPinRow').hidden = true;
    if (current) {
      f.name.value = current.name; f.entrance.value = current.entrance; f.apartment.value = current.apartment || '';
      f.floor.value = current.floor ?? ''; f.phone.value = current.phone || ''; f.active.checked = current.active;
      f.valid_from.value = (current.validFrom || '').slice(0, 10); f.valid_to.value = (current.validTo || '').slice(0, 10);
      f.pin.placeholder = current.hasPin ? 'задан — введите новый, чтобы сменить' : '4–8 цифр';
      $('#resClearPinRow').hidden = !current.hasPin;
      renderExtra();
    }
    $('#resWhere').textContent = whereText(f.entrance.value);
    resDlg.showModal();
  }
  window.openResident = openResident;

  function renderExtra() {
    const r = current;
    $('#resAppState').textContent = r.appAccess
      ? `Вход открыт${r.codeIssuedAt ? ` · код выдан ${r.codeIssuedAt.slice(0, 16).replace('T', ' ')}` : ''}. Логин — ${r.phone}.`
      : r.phone ? 'Входа пока нет. Выдайте код — житель войдёт по телефону и коду.' : 'Укажите телефон жителя — это его логин в приложении.';
    $('#resCode').disabled = !r.phone;
    $('#resCards').innerHTML = r.cards.length
      ? r.cards.map((c) => `<li>${esc(c)} <button type="button" data-card="${esc(c)}" title="Отвязать">✕</button></li>`).join('')
      : '<li class="none">Карт нет</li>';
    $('#resFaceState').textContent = r.hasFace ? 'Фото загружено и записывается на домофоны.' : 'Фото не загружено.';
    $('#resFaceDel').hidden = !r.hasFace;
    const img = $('#resFaceImg');
    img.hidden = !r.hasFace;
    if (r.hasFace) apiBlob(`/api/residents/${r.id}/face`).then((b) => { img.src = URL.createObjectURL(b); }).catch(() => { img.hidden = true; });
    const label = { ok: 'записан', pending: 'в очереди', error: 'ошибка', conflict: 'чужая запись с этим номером' };
    $('#resSync').innerHTML = r.devices.length ? r.devices.map((d) => `
      <li><span class="dot ${d.state === 'ok' ? 'ok' : d.state === 'pending' ? 'warn' : 'bad'}"></span>
        <b>${esc(d.name)}</b><span>${d.op === 'delete' ? 'удаляется' : label[d.state] || d.state}</span>
        ${d.error ? `<em>${esc(d.error)}</em>` : ''}</li>`).join('') : '<li class="muted">Нет подходящих домофонов</li>';
  }

  async function refreshCurrent() { current = await api('GET', `/api/residents/${current.id}`); renderExtra(); }

  resForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(resForm));
    b.active = resForm.elements.active.checked;
    const clearPin = resForm.elements.clearPin.checked;
    delete b.clearPin;
    if (clearPin) b.pin = '';               // явно стираем PIN
    else if (current && !b.pin) delete b.pin; // пустое поле — не менять
    try {
      await busy($('#resSave'), 'Сохраняю…', async () => {
        if (current) {
          current = await api('PUT', `/api/residents/${current.id}`, b); renderExtra();
          resForm.elements.clearPin.checked = false; resForm.elements.pin.value = '';
          $('#resClearPinRow').hidden = !current.hasPin;
          resForm.elements.pin.placeholder = current.hasPin ? 'задан — введите новый, чтобы сменить' : '4–8 цифр';
          toast('Сохранено, записываю на домофоны', 'ok');
        }
        else { const r = await api('POST', '/api/residents', b); toast('Житель добавлен, записываю на домофоны', 'ok'); await openResident(r.id); }
      });
    } catch (err) { $('#resError').textContent = err.message; }
  });
  $('#resDelete').onclick = async () => {
    if (!confirm(`Удалить жителя «${current.name}»? Он будет стёрт со всех домофонов, вход в приложение закроется.`)) return;
    try { await api('DELETE', `/api/residents/${current.id}`); resDlg.close(); toast('Житель удалён, стираю с домофонов'); }
    catch (e) { toast(e.message, 'bad'); }
  };
  resDlg.addEventListener('close', () => { if (page === 'residents') loadResidents(); });

  $('#resCode').onclick = (e) => busy(e.currentTarget, 'Выдаю…', async () => {
    if (current.appAccess && !confirm('Выдать новый код? Старый код и пароль перестанут работать, житель выйдет из приложения.')) return;
    try {
      const r = await api('POST', `/api/residents/${current.id}/code`);
      $('#codeValue').textContent = r.code.replace(/(\d{3})(\d{3})/, '$1 $2');
      $('#codeNote').textContent = `Логин: ${r.phone}`;
      $('#codeDlg').showModal();
      await refreshCurrent();
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#resCardAdd').onclick = async () => {
    const no = $('#resCardInput').value.trim(); if (!no) return $('#resCardInput').focus();
    try { current = await api('POST', `/api/residents/${current.id}/cards`, { cardNo: no }); $('#resCardInput').value = ''; renderExtra(); toast('Карта добавлена', 'ok'); }
    catch (e) { toast(e.message, 'bad'); }
  };
  $('#resCards').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-card]'); if (!b) return;
    if (!confirm(`Отвязать карту ${b.dataset.card}?`)) return;
    try { current = await api('DELETE', `/api/residents/${current.id}/cards/${encodeURIComponent(b.dataset.card)}`); renderExtra(); }
    catch (err) { toast(err.message, 'bad'); }
  });
  $('#resFaceFile').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try { current = await apiPutJpeg(`/api/residents/${current.id}/face`, await toJpeg(file)); renderExtra(); toast('Фото загружено', 'ok'); }
    catch (err) { toast(err.message, 'bad'); }
  };
  $('#resFaceDel').onclick = async () => {
    if (!confirm('Удалить фото лица? Оно сотрётся и с домофонов.')) return;
    try { current = await api('DELETE', `/api/residents/${current.id}/face`); renderExtra(); } catch (e) { toast(e.message, 'bad'); }
  };
  // ---------- QR-пропуск ----------
  let qrList = [], qrIdx = 0, qrInfo = null;
  function showQr() {
    const c = qrList[qrIdx];
    $('#qrEyebrow').textContent = `QR-пропуск · ${current.name}`;
    $('#qrDoor').textContent = c.name;
    if (c.code && window.qrcode) {
      const q = qrcode(0, 'M'); q.addData(c.code); q.make();
      $('#qrBox').innerHTML = q.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
    } else {
      $('#qrBox').innerHTML = `<p class="ev-bad">${esc(c.error || 'Не удалось нарисовать код')}</p>`;
    }
    const until = new Date(qrInfo.expiresAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    $('#qrNote').textContent = c.code ? `Действует до ${until} · проходов: ${qrInfo.times}` : '';
    $('#qrPos').textContent = `${qrIdx + 1} из ${qrList.length}`;
    $('#qrPrev').disabled = qrIdx === 0; $('#qrNext').disabled = qrIdx === qrList.length - 1;
  }
  $('#qrPrev').onclick = () => { qrIdx--; showQr(); };
  $('#qrNext').onclick = () => { qrIdx++; showQr(); };
  $('#resQr').onclick = (e) => busy(e.currentTarget, 'Выпускаю…', async () => {
    try {
      qrInfo = await api('POST', `/api/residents/${current.id}/qr`, { validMinutes: Number($('#qrValid').value), times: Number($('#qrTimes').value) });
      qrList = qrInfo.codes; qrIdx = 0;
      if (!qrList.length) return toast('Нет домофонов для QR', 'bad');
      showQr(); $('#qrDlg').showModal();
    } catch (err) { toast(err.message, 'bad'); }
  });

  $('#resTestCall').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await api('POST', `/api/residents/${current.id}/test-call`); toast('Звоню жителю — пусть ответит в приложении', 'ok'); }
    catch (err) { toast(err.message, 'bad'); }
    setTimeout(() => { b.disabled = false; }, 3000);
  };
  $('#resResync').onclick = async () => { try { current = await api('POST', `/api/residents/${current.id}/resync`); renderExtra(); toast('Записываю заново'); } catch (e) { toast(e.message, 'bad'); } };

  // ---------- счета ----------
  const STATUS = { unpaid: ['К оплате', 'wait'], paid: ['Оплачен', 'ok'], cancelled: ['Отменён', ''] };
  const PROV = { demo: 'Демо', mbank: 'МБанк', manual: 'Вручную' };
  const MON = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MONF = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const human = (s) => { const [y, m, d] = s.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
  const short = (n) => (n >= 1e6 ? `${money(Math.round(n / 1e5) / 10)} млн` : n >= 1e4 ? `${money(Math.round(n / 100) / 10)} тыс` : money(n));
  let period = localStorage.getItem('billing.period') || '12m';
  let invList = [];

  function periodRange() {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth(), today = ymd(now);
    switch (period) {
      case 'month': return { from: ymd(new Date(y, m, 1)), to: today };
      case 'prev': return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) };
      case '3m': return { from: ymd(new Date(y, m - 2, 1)), to: today };
      case '12m': return { from: ymd(new Date(y, m - 11, 1)), to: today };
      case 'year': return { from: ymd(new Date(y, 0, 1)), to: today };
      case 'custom': return { from: $('#bFrom').value || null, to: $('#bTo').value || null };
      default: return { from: null, to: null };
    }
  }
  function filterQs() {
    const qs = new URLSearchParams(), r = periodRange();
    if (r.from) qs.set('from', r.from);
    if (r.to) qs.set('to', r.to);
    if ($('#invEntrance').value) qs.set('entrance', $('#invEntrance').value);
    return qs;
  }

  // Все корзины периода (дни или месяцы), чтобы пустые тоже были на графике
  function buckets(from, to, gran) {
    const out = [];
    const [fy, fm, fd] = from.split('-').map(Number), [ty, tm, td] = to.split('-').map(Number);
    if (gran === 'month') {
      for (let d = new Date(fy, fm - 1, 1); d <= new Date(ty, tm - 1, 1); d.setMonth(d.getMonth() + 1)) {
        out.push({ key: ymd(d).slice(0, 7), label: MON[d.getMonth()], full: `${MONF[d.getMonth()]} ${d.getFullYear()}`, first: d.getMonth() === 0 });
      }
    } else {
      for (let d = new Date(fy, fm - 1, fd); d <= new Date(ty, tm - 1, td); d.setDate(d.getDate() + 1)) {
        out.push({ key: ymd(d), label: String(d.getDate()), full: `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`, first: d.getDate() === 1 });
      }
    }
    return out;
  }

  function niceMax(v) {
    if (!(v > 0)) return { max: 100, step: 25 };
    const raw = v / 4, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
    return { max: Math.ceil(v / step) * step, step };
  }

  // Столбчатый график (с накоплением). rows: [{label, full, first, values:[…]}], series: [{name, color}]
  function barChart(el, rows, series, { total, goal, empty = 'За период ничего нет' } = {}) {
    el.innerHTML = '';
    if (!rows.some((r) => r.values.some((v) => v > 0))) { el.innerHTML = `<div class="empty">${empty}</div>`; return; }
    const W = Math.max(el.clientWidth, 280), H = 240, L = 48, R = 4, T = 8, B = 24;
    const sums = rows.map((r) => r.values.reduce((a, b) => a + b, 0));
    const { max, step } = niceMax(Math.max(...sums, goal || 0));
    const pw = W - L - R, ph = H - T - B, slot = pw / rows.length;
    const bw = Math.max(2, Math.min(36, slot * 0.62));
    const y = (v) => T + ph - (v / max) * ph;
    const every = Math.ceil(rows.length / Math.floor(pw / 38));
    let g = '<g class="grid">';
    for (let v = 0; v <= max + 1e-9; v += step) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
    g += '</g>';
    if (goal) g += `<line x1="${L}" x2="${W - R}" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--charcoal)" stroke-dasharray="4 4"/><text x="${W - R}" y="${y(goal) - 6}" text-anchor="end" class="goal">нужно собрать ${short(goal)}</text>`;
    let cols = '';
    rows.forEach((r, i) => {
      const cx = L + slot * i + slot / 2, x = cx - bw / 2;
      let base = 0, segs = '';
      const nz = r.values.map((v, k) => [v, k]).filter(([v]) => v > 0);
      nz.forEach(([v, k], j) => {
        const y0 = y(base), y1 = y(base + v), gap = j > 0 ? 1 : 0; // 2px-зазор между сегментами
        const top = y1, bot = y0 - gap, h = Math.max(0, bot - top);
        const rr = j === nz.length - 1 ? Math.min(4, bw / 2, h) : 0;
        segs += `<path fill="${series[k].color}" d="M${x},${bot}V${top + rr}q0,-${rr} ${rr},-${rr}H${x + bw - rr}q${rr},0 ${rr},${rr}V${bot}Z"/>`;
        base += v;
      });
      const lbl = i % every === 0 ? `<text x="${cx}" y="${H - 6}" text-anchor="middle"${r.first ? ' font-weight="600"' : ''}>${esc(r.label)}</text>` : '';
      cols += `<g class="col" data-i="${i}"><rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}"/>${segs}<g class="axis">${lbl}</g></g>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">${g}<line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="var(--fog)"/>${cols}</svg><div class="tip" hidden></div>`;
    const tip = el.querySelector('.tip');
    el.querySelectorAll('.col').forEach((c) => {
      c.onmouseenter = () => {
        const i = Number(c.dataset.i), r = rows[i];
        tip.innerHTML = `<b>${esc(r.full)}</b>` + series.map((s, k) => `<div><i style="background:${s.color}"></i>${s.name}: ${money(r.values[k])} сом</div>`).join('')
          + (total ? `<div class="muted">${total(r)}</div>` : '');
        tip.hidden = false;
        tip.style.left = `${Math.min(Math.max(L + slot * i + slot / 2, 90), W - 90)}px`;
        tip.style.top = `${y(sums[i])}px`;
      };
      c.onmouseleave = () => { tip.hidden = true; };
    });
  }

  // Горизонтальные полосы: items [{label, right, parts:[{v,color}]}]
  function hbars(el, items, max, empty = 'Нет данных') {
    el.innerHTML = items.length ? items.map((it) => `<div><div class="hbar-top"><span>${esc(it.label)}</span><span>${it.right}</span></div>
      <div class="hbar-track">${it.parts.filter((p) => p.v > 0).map((p) => `<i style="width:${(p.v / (max || 1)) * 100}%;background:${p.color}" title="${esc(p.title || '')}"></i>`).join('')}</div></div>`).join('')
      : `<div class="empty">${empty}</div>`;
  }

  let lastStats = null;
  function renderCharts() {
    const s = lastStats; if (!s) return;
    const css = getComputedStyle(document.documentElement);
    const cPaid = css.getPropertyValue('--c-paid').trim(), cDue = css.getPropertyValue('--c-due').trim();
    const bs = buckets(s.from, s.to, s.granularity);
    const iss = new Map(s.issuedSeries.map((x) => [x.key, x])), pd = new Map(s.paidSeries.map((x) => [x.key, x]));
    barChart($('#bChartIssued'), bs.map((b) => { const x = iss.get(b.key); return { ...b, x, values: [x?.paid || 0, x ? x.amount - x.paid : 0] }; }),
      [{ name: 'Оплачено', color: cPaid }, { name: 'Не оплачено', color: cDue }],
      { total: (r) => r.x ? `Всего ${money(r.x.amount)} сом · счетов: ${r.x.count}` : 'Счетов нет' });
    barChart($('#bChartPaid'), bs.map((b) => { const x = pd.get(b.key); return { ...b, x, values: [x?.amount || 0] }; }),
      [{ name: 'Поступило', color: cPaid }], { total: (r) => `Оплат: ${r.x?.count || 0}` });
    const maxE = Math.max(0, ...s.byEntrance.map((e) => e.amount));
    hbars($('#bChartEnt'), s.byEntrance.map((e) => ({
      label: `Подъезд ${e.entrance}`, right: `${e.amount ? Math.round((e.paid / e.amount) * 100) : 0}% · ${short(e.amount)} сом`,
      parts: [{ v: e.paid, color: cPaid, title: `Оплачено ${money(e.paid)} сом` }, { v: e.amount - e.paid, color: cDue, title: `Не оплачено ${money(e.amount - e.paid)} сом` }],
    })), maxE);
    const maxP = Math.max(0, ...s.byProvider.map((p) => p.amount));
    hbars($('#bChartProv'), s.byProvider.map((p) => ({ label: PROV[p.provider] || p.provider, right: `${money(p.amount)} сом · ${p.count}`, parts: [{ v: p.amount, color: cPaid }] })), maxP);
  }
  // Перерисовка при изменении ширины (и когда скрытая страница впервые становится видимой)
  const redrawOnResize = (el, fn) => {
    let t, lastW = 0;
    new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      if (!w || w === lastW) return;
      lastW = w; clearTimeout(t); t = setTimeout(fn, 100);
    }).observe(el);
  };
  redrawOnResize($('#bChartIssued'), renderCharts);

  async function loadStats() {
    const s = await api('GET', `/api/billing/stats?${filterQs()}`);
    lastStats = s;
    $('#bRangeLabel').textContent = `${human(s.from)} — ${human(s.to)}`;
    $('#bChartSub').textContent = s.granularity === 'month' ? 'по месяцам выставления' : 'по дням выставления';
    $('#bIssued').textContent = short(s.issued.amount); $('#bIssuedNote').textContent = `сом · счетов: ${s.issued.count}${s.cancelled ? ` · отменено: ${s.cancelled}` : ''}`;
    $('#bReceived').textContent = short(s.received.amount);
    $('#bReceivedNote').textContent = `сом · оплат: ${s.received.count}${s.received.avgDays != null ? ` · в среднем за ${money(s.received.avgDays)} дн.` : ''}`;
    const rate = s.issued.amount ? Math.round((s.issued.paidAmount / s.issued.amount) * 100) : null;
    $('#bRate').textContent = rate == null ? '—' : `${rate}%`;
    $('#bRateNote').textContent = s.issued.count ? `оплачено ${s.issued.paidCount} из ${s.issued.count} счетов периода` : 'счетов за период нет';
    $('#bRateBar').style.width = `${rate || 0}%`;
    $('#bDebt').textContent = short(s.debt.amount);
    $('#bDebtNote').textContent = s.debt.count ? `сом · должников: ${s.debt.debtors} · просрочено ${s.debt.overdueCount} на ${short(s.debt.overdueAmount)}` : 'долгов нет';
    $('#bDebtors').innerHTML = s.topDebtors.length ? s.topDebtors.map((d) => `<li><div>${esc(d.name)}<div class="sub">подъезд ${d.entrance}${d.apartment ? `, кв. ${esc(d.apartment)}` : ''} · счетов: ${d.count}</div></div><b>${money(d.amount)} сом</b></li>`).join('')
      : '<li class="muted">Должников нет</li>';
    renderCharts();
  }

  const fmtPeriod = (p) => { const m = /^(\d{4})-(\d\d)$/.exec(p || ''); return m ? `${MONF[Number(m[2]) - 1]} ${m[1]}` : (p || ''); };
  const localDate = (utc) => (utc ? ymd(new Date(utc.replace(' ', 'T') + 'Z')) : '');
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const batchBadge = (b) => (b.unpaidCount === 0 ? (b.paidCount ? ['Собрано', 'ok'] : ['Отменено', ''])
    : b.overdueCount ? [`Просрочено: ${b.overdueCount}`, 'bad'] : ['Идёт сбор', 'wait']);
  const STATUS_OPTS = {
    batches: [['', 'Все'], ['open', 'Идёт сбор'], ['overdue', 'Есть просрочка'], ['done', 'Собраны полностью']],
    invoices: [['', 'Все статусы'], ['unpaid', 'К оплате'], ['overdue', 'Просроченные'], ['paid', 'Оплаченные'], ['cancelled', 'Отменённые']],
  };
  let view = localStorage.getItem('billing.view') || 'batches';
  let batchList = [];
  function syncViewUi() {
    document.querySelectorAll('#bView button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
    $('#batchTable').hidden = view !== 'batches';
    $('#invTable').hidden = view !== 'invoices';
    const sel = $('#invStatus'), keep = sel.dataset.view === view ? sel.value : '';
    sel.innerHTML = STATUS_OPTS[view].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    sel.value = keep; sel.dataset.view = view;
    $('#invSearch').placeholder = view === 'batches' ? 'Назначение, период, кому' : 'Житель, квартира, назначение, номер счёта';
  }

  async function loadBatches() {
    const qs = filterQs();
    if ($('#invSearch').value.trim()) qs.set('q', $('#invSearch').value.trim());
    if ($('#invStatus').value) qs.set('status', $('#invStatus').value);
    const body = $('#batchBody');
    try {
      batchList = await api('GET', `/api/invoice-batches?${qs}`);
      const paid = batchList.reduce((a, b) => a + b.paid, 0), total = batchList.reduce((a, b) => a + b.total, 0);
      $('#invInfo').textContent = batchList.length ? `${batchList.length} выставл. · собрано ${money(paid)} из ${money(total)} сом` : '';
      body.innerHTML = batchList.length ? batchList.map((b) => {
        const [bt, bc] = batchBadge(b), live = b.count - b.cancelledCount, p = pct(b.paidCount, live);
        return `<tr class="click" data-batch="${b.id}">
          <td><b>${esc(b.title)}</b><div class="sub">${esc(fmtPeriod(b.period))}</div></td>
          <td>${esc(b.targetLabel)}<div class="sub">счетов: ${b.count}</div></td>
          <td>${esc(human(localDate(b.createdAt)))}</td>
          <td>${b.dueDate ? `<span class="${b.overdueCount ? 'ev-bad' : ''}">${esc(human(b.dueDate))}</span>` : '—'}</td>
          <td><b>${money(b.amount)}</b> сом</td>
          <td class="prog"><div class="prog-top"><span>${b.paidCount} из ${live}</span><span>${p}%</span></div><span class="meter"><i style="width:${p}%"></i></span></td>
          <td><b>${money(b.paid)}</b><div class="sub">из ${money(b.total)} сом</div></td>
          <td class="actions"><span class="badge ${bc}">${bt}</span></td>
        </tr>`;
      }).join('') : '<tr class="empty-row"><td colspan="8">За период счета не выставлялись</td></tr>';
    } catch (e) { body.innerHTML = `<tr class="empty-row"><td colspan="8">${esc(e.message)}</td></tr>`; }
  }
  $('#batchBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-batch]'); if (tr) location.hash = `#/invoice/${tr.dataset.batch}`;
  });

  const loadList = () => (view === 'batches' ? loadBatches() : loadInvoices());
  $('#bView').onclick = (e) => {
    const b = e.target.closest('button[data-v]'); if (!b || b.dataset.v === view) return;
    view = b.dataset.v; localStorage.setItem('billing.view', view); syncViewUi(); loadList();
  };

  async function loadInvoices() {
    const qs = filterQs();
    if ($('#invSearch').value.trim()) qs.set('q', $('#invSearch').value.trim());
    if ($('#invStatus').value) qs.set('status', $('#invStatus').value);
    const body = $('#invBody');
    try {
      invList = await api('GET', `/api/invoices?${qs}`);
      const sum = invList.reduce((a, i) => a + i.amount, 0);
      $('#invInfo').textContent = invList.length ? `${invList.length}${invList.length >= 1000 ? '+' : ''} · ${money(sum)} сом` : '';
      body.innerHTML = invList.length ? invList.map((i) => `
        <tr data-id="${i.id}">
          <td><b>${esc(i.number)}</b><div class="sub">${esc(fmtPeriod(i.period))} · выставлен ${esc(i.createdAt.slice(0, 10))}</div></td>
          <td>${esc(i.residentName)}<div class="sub">подъезд ${i.entrance}${i.apartment ? `, кв. ${esc(i.apartment)}` : ''}</div></td>
          <td>${esc(i.title)}</td>
          <td><b>${money(i.amount)}</b> сом</td>
          <td>${i.dueDate ? `<span class="${i.overdue ? 'ev-bad' : ''}">${esc(i.dueDate)}</span>` : '—'}${i.paidAt ? `<div class="sub">оплачен ${esc(i.paidAt.slice(0, 10))}</div>` : ''}</td>
          <td><span class="badge ${i.overdue ? 'bad' : STATUS[i.status][1]}">${i.overdue ? 'Просрочен' : STATUS[i.status][0]}</span></td>
          <td class="actions">${i.status === 'unpaid' ? '<button class="btn sm" data-act="paid" title="Отметить оплату наличными или переводом">Оплачен</button><button class="btn sm danger" data-act="cancel" title="Отменить счёт">✕</button>' : ''}</td>
        </tr>`).join('') : '<tr class="empty-row"><td colspan="7">Счетов за период нет</td></tr>';
    } catch (e) { body.innerHTML = `<tr class="empty-row"><td colspan="7">${esc(e.message)}</td></tr>`; }
  }

  function syncPeriodUi() {
    document.querySelectorAll('#bPeriod button').forEach((b) => b.classList.toggle('on', b.dataset.p === period));
    $('#bRange').hidden = period !== 'custom';
  }
  async function loadBilling() {
    await loadLayout().catch(() => {});
    syncPeriodUi();
    if (period === 'custom' && !$('#bFrom').value) {
      const r = (() => { const p = period; period = 'month'; const x = periodRange(); period = p; return x; })();
      $('#bFrom').value = r.from; $('#bTo').value = r.to;
    }
    syncViewUi();
    await Promise.all([loadStats().catch((e) => toast(e.message, 'bad')), loadList()]);
  }

  $('#bPeriod').onclick = (e) => {
    const b = e.target.closest('button[data-p]'); if (!b) return;
    period = b.dataset.p; localStorage.setItem('billing.period', period); loadBilling();
  };
  $('#bFrom').onchange = $('#bTo').onchange = () => { if ($('#bFrom').value && $('#bTo').value) loadBilling(); };
  let invT;
  $('#invSearch').oninput = () => { clearTimeout(invT); invT = setTimeout(loadList, 300); };
  $('#invStatus').onchange = loadList;
  $('#invEntrance').onchange = loadBilling;
  // CSV для Excel: точка с запятой, BOM — чтобы кириллица открылась без настроек
  function downloadCsv(name, head, rows) {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const num = (n) => String(n).replace('.', ',');
  $('#invCsv').onclick = () => {
    const r = periodRange(), suffix = `${r.from || 'всё'}_${r.to || ''}.csv`;
    if (view === 'batches') {
      if (!batchList.length) return toast('Нет счетов для выгрузки', 'bad');
      return downloadCsv(`выставленные_счета_${suffix}`, ['Назначение', 'Период', 'Кому', 'Выставлен', 'Срок оплаты', 'Сумма счёта, сом', 'Счетов', 'Оплатили', 'Не оплатили', 'Собрано, сом', 'Нужно собрать, сом', 'Долг, сом'],
        batchList.map((b) => [b.title, b.period, b.targetLabel, localDate(b.createdAt), b.dueDate, num(b.amount), b.count, b.paidCount, b.unpaidCount, num(b.paid), num(b.total), num(b.debt)]));
    }
    if (!invList.length) return toast('Нет счетов для выгрузки', 'bad');
    downloadCsv(`счета_${suffix}`, ['Номер', 'Житель', 'Подъезд', 'Квартира', 'Назначение', 'Период', 'Сумма, сом', 'Срок оплаты', 'Статус', 'Выставлен', 'Оплачен'],
      invList.map((i) => [i.number, i.residentName, i.entrance, i.apartment, i.title, i.period, num(i.amount), i.dueDate,
        i.overdue ? 'Просрочен' : STATUS[i.status][0], localDate(i.createdAt), localDate(i.paidAt)]));
  };
  $('#invBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const id = b.closest('tr').dataset.id;
    const msg = b.dataset.act === 'paid' ? 'Отметить счёт оплаченным (наличные или перевод)?' : 'Отменить счёт? Житель перестанет его видеть.';
    if (!confirm(msg)) return;
    try { await api('POST', `/api/invoices/${id}/${b.dataset.act}`); toast('Готово', 'ok'); loadBilling(); } catch (err) { toast(err.message, 'bad'); }
  });

  // ---------- одно выставление: вся статистика ----------
  let ib = null, ibFilter = '';
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const plural = (n, one, few, many) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? one : m >= 2 && m <= 4 && (h < 12 || h > 14) ? few : many; };

  function renderIbChart() {
    if (!ib) return;
    const cPaid = getComputedStyle(document.documentElement).getPropertyValue('--c-paid').trim();
    const lastPay = ib.byDay.length ? ib.byDay[ib.byDay.length - 1].date : ib.issuedDate;
    let end = ib.unpaidCount ? ib.today : lastPay;
    if (ib.dueDate && ib.dueDate > end && ib.dueDate <= ib.today) end = ib.dueDate;
    if (end < ib.issuedDate) end = ib.issuedDate;
    const day = new Map(ib.byDay.map((d) => [d.date, d]));
    let acc = 0;
    const rows = buckets(ib.issuedDate, end, 'day').map((b) => {
      const d = day.get(b.key); acc += d ? d.amount : 0;
      return { ...b, d, values: [acc], due: b.key === ib.dueDate };
    });
    rows.forEach((r) => { if (r.due) r.label = 'срок'; });
    barChart($('#ibChart'), rows, [{ name: 'Собрано', color: cPaid }], {
      goal: ib.total, empty: 'Пока никто не оплатил',
      total: (r) => (r.d ? `В этот день: ${money(r.d.amount)} сом · ${r.d.count} ${plural(r.d.count, 'оплата', 'оплаты', 'оплат')}` : 'В этот день оплат не было') + (r.due ? ' · срок оплаты' : ''),
    });
  }
  redrawOnResize($('#ibChart'), renderIbChart);

  function renderIbTable() {
    const s = $('#ibSearch').value.trim().toLowerCase();
    const list = ib.invoices.filter((i) => (!ibFilter || i.status === ibFilter)
      && (!s || `${i.residentName} ${i.apartment || ''} ${i.phone || ''} ${i.number}`.toLowerCase().includes(s)));
    $('#ibInfo').textContent = `${list.length} ${plural(list.length, 'житель', 'жителя', 'жителей')} · ${money(list.reduce((a, i) => a + i.amount, 0))} сом`;
    $('#ibBody').innerHTML = list.length ? list.map((i) => `
      <tr data-id="${i.id}">
        <td><b>${esc(i.residentName)}</b><div class="sub">подъезд ${i.entrance}</div></td>
        <td>${esc(i.apartment || '—')}</td>
        <td>${i.phone ? `<a href="tel:${esc(i.phone)}">${esc(i.phone)}</a>` : '—'}</td>
        <td>${esc(i.number)}</td>
        <td><b>${money(i.amount)}</b> сом</td>
        <td><span class="badge ${i.overdue ? 'bad' : STATUS[i.status][1]}">${i.overdue ? 'Просрочен' : STATUS[i.status][0]}</span></td>
        <td>${i.paidAt ? `${esc(human(localDate(i.paidAt)))}<div class="sub">${PROV[i.provider] || esc(i.provider || '')} · через ${Math.max(0, daysBetween(localDate(i.createdAt), localDate(i.paidAt)))} дн.</div>` : '—'}</td>
        <td class="actions">${i.status === 'unpaid' ? '<button class="btn sm" data-act="paid" title="Отметить оплату наличными или переводом">Оплачен</button><button class="btn sm danger" data-act="cancel" title="Отменить счёт этому жителю">✕</button>' : ''}</td>
      </tr>`).join('') : '<tr class="empty-row"><td colspan="8">Никого нет</td></tr>';
  }

  async function loadInvoicePage() {
    const id = (/^#\/invoice\/(\d+)/.exec(location.hash) || [])[1];
    if (!id) { location.hash = '#/billing'; return; }
    try { ib = await api('GET', `/api/invoice-batches/${id}`); } catch (e) { toast(e.message, 'bad'); location.hash = '#/billing'; return; }
    const cPaid = getComputedStyle(document.documentElement).getPropertyValue('--c-paid').trim();
    const cDue = getComputedStyle(document.documentElement).getPropertyValue('--c-due').trim();
    const live = ib.count - ib.cancelledCount, p = pct(ib.paid, ib.total);
    $('#pageTitle').textContent = ib.title;
    $('#pageSub').textContent = [ib.period && fmtPeriod(ib.period), `выставлен ${human(ib.issuedDate)}`].filter(Boolean).join(' · ');
    document.title = `${ib.title} · Amanat Residence`;
    $('#ibTarget').textContent = ib.targetLabel;
    $('#ibMeta').textContent = `${money(ib.amount)} сом с жителя · ${ib.count} ${plural(ib.count, 'счёт', 'счёта', 'счетов')}${ib.cancelledCount ? ` · отменено: ${ib.cancelledCount}` : ''}`;
    const [bt, bc] = batchBadge(ib); $('#ibBadge').textContent = bt; $('#ibBadge').className = `badge big ${bc}`;
    $('#ibPaid').textContent = short(ib.paid);
    $('#ibPaidNote').textContent = `из ${money(ib.total)} сом · ${p}%`;
    $('#ibBar').style.width = `${p}%`;
    $('#ibPaidN').textContent = `${ib.paidCount} из ${live}`;
    $('#ibPaidNNote').textContent = ib.paidCount ? `в среднем за ${money(ib.avgDays)} дн. · последняя ${human(localDate(ib.lastPaidAt))}` : 'оплат пока нет';
    $('#ibDebt').textContent = String(ib.unpaidCount);
    $('#ibDebtNote').textContent = ib.unpaidCount ? `${money(ib.debt)} сом долга${ib.overdueCount ? ` · просрочено ${ib.overdueCount}` : ''}` : 'все оплатили';
    if (ib.dueDate) {
      const left = daysBetween(ib.today, ib.dueDate);
      $('#ibDue').textContent = human(ib.dueDate).replace(/ \d{4}$/, '');
      $('#ibDueNote').innerHTML = !ib.unpaidCount ? 'собрано полностью' : left > 0 ? `осталось ${left} ${plural(left, 'день', 'дня', 'дней')}`
        : left === 0 ? 'сегодня последний день' : `<span class="ev-bad">просрочено на ${-left} ${plural(-left, 'день', 'дня', 'дней')}</span>`;
    } else { $('#ibDue').textContent = '—'; $('#ibDueNote').textContent = 'срок не указан'; }
    hbars($('#ibEnt'), ib.byEntrance.map((e) => ({
      label: `Подъезд ${e.entrance}`, right: `${e.paidCount} из ${e.count - e.cancelledCount} · ${pct(e.paid, e.total)}%`,
      parts: [{ v: e.paid, color: cPaid, title: `Собрано ${money(e.paid)} сом` }, { v: e.debt, color: cDue, title: `Долг ${money(e.debt)} сом` }],
    })), Math.max(0, ...ib.byEntrance.map((e) => e.total)));
    hbars($('#ibProv'), ib.byProvider.map((x) => ({ label: PROV[x.provider] || x.provider, right: `${money(x.amount)} сом · ${x.count}`, parts: [{ v: x.amount, color: cPaid }] })),
      Math.max(0, ...ib.byProvider.map((x) => x.amount)), 'Оплат пока нет');
    $('#ibCancel').hidden = !ib.unpaidCount;
    renderIbChart();
    renderIbTable();
  }
  $('#ibFilter').onclick = (e) => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    ibFilter = b.dataset.f;
    document.querySelectorAll('#ibFilter button').forEach((x) => x.classList.toggle('on', x === b));
    renderIbTable();
  };
  $('#ibSearch').oninput = () => ib && renderIbTable();
  $('#ibBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const id = b.closest('tr').dataset.id;
    const msg = b.dataset.act === 'paid' ? 'Отметить счёт оплаченным (наличные или перевод)?' : 'Отменить счёт этому жителю? Он перестанет его видеть.';
    if (!confirm(msg)) return;
    try { await api('POST', `/api/invoices/${id}/${b.dataset.act}`); toast('Готово', 'ok'); loadInvoicePage(); } catch (err) { toast(err.message, 'bad'); }
  });
  $('#ibCancel').onclick = async () => {
    if (!ib || !confirm(`Отменить ${ib.unpaidCount} ${plural(ib.unpaidCount, 'неоплаченный счёт', 'неоплаченных счёта', 'неоплаченных счетов')}? Оплаченные останутся.`)) return;
    try { const r = await api('POST', `/api/invoice-batches/${ib.id}/cancel`); toast(`Отменено: ${r.cancelled}`, 'ok'); loadInvoicePage(); } catch (e) { toast(e.message, 'bad'); }
  };
  $('#ibCsv').onclick = () => {
    if (!ib) return;
    downloadCsv(`${ib.title}_${ib.period || ib.issuedDate}.csv`.replace(/[\\/:*?"<>|]/g, '_'),
      ['Житель', 'Подъезд', 'Квартира', 'Телефон', 'Номер счёта', 'Сумма, сом', 'Статус', 'Оплачен', 'Способ'],
      ib.invoices.map((i) => [i.residentName, i.entrance, i.apartment, i.phone, i.number, num(i.amount), i.overdue ? 'Просрочен' : STATUS[i.status][0],
        localDate(i.paidAt), i.provider ? PROV[i.provider] || i.provider : '']));
  };

  function updateInvTarget() {
    const t = $('#invTarget').value;
    $('#invEntranceRow').hidden = t !== 'entrance';
    $('#invResidentRow').hidden = t !== 'resident';
    const n = t === 'all' ? residentsList.filter((r) => r.active).length
      : t === 'entrance' ? residentsList.filter((r) => r.active && r.entrance === Number($('#invEntranceSel').value)).length : 1;
    $('#invCount').textContent = `Будет выставлено счетов: ${n}`;
  }
  $('#invTarget').onchange = updateInvTarget;
  $('#invEntranceSel').onchange = updateInvTarget;
  $('#invAddBtn').onclick = async () => {
    await loadLayout().catch(() => {});
    residentsList = await api('GET', '/api/residents').catch(() => []);
    invForm.reset();
    $('#invError').textContent = '';
    $('#invResidentSel').innerHTML = residentsList.map((r) => `<option value="${r.id}">${esc(r.name)} — подъезд ${r.entrance}${r.apartment ? `, кв. ${esc(r.apartment)}` : ''}</option>`).join('');
    const d = new Date();
    invForm.elements.period.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    updateInvTarget();
    invDlg.showModal();
  };
  invForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(invForm));
    const body = { title: f.title, amount: f.amount, period: f.period, dueDate: f.dueDate };
    if (f.target === 'all') body.all = true;
    if (f.target === 'entrance') body.entrance = f.entrance;
    if (f.target === 'resident') body.residentId = f.residentId;
    try {
      await busy($('#invSave'), 'Выставляю…', async () => {
        const r = await api('POST', '/api/invoices', body);
        invDlg.close(); toast(`Выставлено счетов: ${r.created}`, 'ok');
        if (r.batchId) location.hash = `#/invoice/${r.batchId}`; else loadBilling();
      });
    } catch (err) { $('#invError').textContent = err.message; }
  });
  $('#payListBtn').onclick = async () => {
    const st = { succeeded: ['оплачен', 'ok'], pending: ['ожидает', 'wait'], failed: ['ошибка', 'bad'], cancelled: ['отменён', ''] };
    const prov = { demo: 'Демо', mbank: 'МБанк', manual: 'Вручную' };
    try {
      const list = await api('GET', '/api/payments');
      $('#payBody').innerHTML = list.length ? list.map((p) => `<tr><td>${esc(p.createdAt.slice(0, 16))}</td><td>${esc(p.residentName)}</td>
        <td>${esc(p.invoiceNumber)}</td><td>${money(p.amount)} сом</td><td>${prov[p.provider] || esc(p.provider)}</td>
        <td><span class="badge ${st[p.status]?.[1] || ''}">${st[p.status]?.[0] || esc(p.status)}</span></td></tr>`).join('')
        : '<tr class="empty-row"><td colspan="6">Платежей пока нет</td></tr>';
      $('#payDlg').showModal();
    } catch (e) { toast(e.message, 'bad'); }
  };

  Object.assign(window.pageLoaders, { residents: loadResidents, billing: loadBilling, invoice: loadInvoicePage });
})();
