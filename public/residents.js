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

  $('#resResync').onclick = async () => { try { current = await api('POST', `/api/residents/${current.id}/resync`); renderExtra(); toast('Записываю заново'); } catch (e) { toast(e.message, 'bad'); } };

  // ---------- счета ----------
  const STATUS = { unpaid: ['К оплате', 'wait'], paid: ['Оплачен', 'ok'], cancelled: ['Отменён', ''] };
  async function loadBilling() {
    await loadLayout().catch(() => {});
    api('GET', '/api/billing/summary').then((s) => {
      $('#bUnpaid').textContent = money(s.unpaid); $('#bUnpaidNote').textContent = `сом · счетов: ${s.unpaidCount}`;
      $('#bOverdue').textContent = s.overdue; $('#bPaid').textContent = money(s.paidMonth);
    }).catch(() => {});
    const qs = new URLSearchParams({ q: $('#invSearch').value.trim(), status: $('#invStatus').value });
    if ($('#invEntrance').value) qs.set('entrance', $('#invEntrance').value);
    const body = $('#invBody');
    try {
      const list = await api('GET', `/api/invoices?${qs}`);
      body.innerHTML = list.length ? list.map((i) => `
        <tr data-id="${i.id}">
          <td><b>${esc(i.number)}</b><div class="sub">${esc(i.period || i.createdAt.slice(0, 10))}</div></td>
          <td>${esc(i.residentName)}<div class="sub">подъезд ${i.entrance}${i.apartment ? `, кв. ${esc(i.apartment)}` : ''}</div></td>
          <td>${esc(i.title)}</td>
          <td><b>${money(i.amount)}</b> сом</td>
          <td>${i.dueDate ? `<span class="${i.overdue ? 'ev-bad' : ''}">${esc(i.dueDate)}</span>` : '—'}</td>
          <td><span class="badge ${i.overdue ? 'bad' : STATUS[i.status][1]}">${i.overdue ? 'Просрочен' : STATUS[i.status][0]}</span></td>
          <td class="actions">${i.status === 'unpaid' ? '<button class="btn sm" data-act="paid" title="Отметить оплату наличными или переводом">Оплачен</button><button class="btn sm danger" data-act="cancel" title="Отменить счёт">✕</button>' : ''}</td>
        </tr>`).join('') : '<tr class="empty-row"><td colspan="7">Счетов нет</td></tr>';
    } catch (e) { body.innerHTML = `<tr class="empty-row"><td colspan="7">${esc(e.message)}</td></tr>`; }
  }
  let invT;
  $('#invSearch').oninput = () => { clearTimeout(invT); invT = setTimeout(loadBilling, 300); };
  $('#invStatus').onchange = loadBilling;
  $('#invEntrance').onchange = loadBilling;
  $('#invBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const id = b.closest('tr').dataset.id;
    const msg = b.dataset.act === 'paid' ? 'Отметить счёт оплаченным (наличные или перевод)?' : 'Отменить счёт? Житель перестанет его видеть.';
    if (!confirm(msg)) return;
    try { await api('POST', `/api/invoices/${id}/${b.dataset.act}`); toast('Готово', 'ok'); loadBilling(); } catch (err) { toast(err.message, 'bad'); }
  });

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
        invDlg.close(); toast(`Выставлено счетов: ${r.created}`, 'ok'); loadBilling();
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

  Object.assign(window.pageLoaders, { residents: loadResidents, billing: loadBilling });
})();
