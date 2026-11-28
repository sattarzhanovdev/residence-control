import React, { useState } from 'react';
import { Text, View } from 'react-native';
import type { StackProps } from '../nav';
import { payInvoice } from '../pay';
import { useApp } from '../state';
import { colors, fonts, money } from '../theme';
import { Badge, Body, Button, ErrorText, IconCircle, ListGroup, ListRow, Screen } from '../ui';

export default function InvoiceScreen({ route, navigation }: StackProps<'Invoice'>) {
  const { invoice: inv } = route.params;
  const { refresh } = useApp();
  const [status, setStatus] = useState(inv.status);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function pay() {
    setBusy(true); setMsg(null);
    try {
      const r = await payInvoice(inv.id);
      if (r === 'paid') { setStatus('paid'); refresh().catch(() => {}); }
      else if (r === 'cancelled') setMsg('Оплата отменена, деньги не списаны');
      else setMsg('Ждём подтверждение банка — статус обновится позже');
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  }

  const paid = status === 'paid';
  return (
    <Screen top={false}>
      <View style={{ alignItems: 'center', paddingVertical: 20 }}>
        <IconCircle name={paid ? 'checkmark-done' : 'receipt-outline'} size={64} bg={paid ? colors.cerulean : colors.linen} color={paid ? '#fff' : colors.twilight} />
        <Text style={{ fontFamily: fonts.serif, fontSize: 44, lineHeight: 50, color: colors.graphite, letterSpacing: -0.9, marginTop: 14 }}>{money(inv.amount)}</Text>
        <Body muted style={{ textAlign: 'center', marginTop: 4 }}>{inv.title}</Body>
        <View style={{ marginTop: 10 }}>
          {paid ? <Badge title="Оплачен" tone="ok" /> : inv.overdue ? <Badge title="Просрочен" tone="bad" /> : <Badge title="Ожидает оплаты" />}
        </View>
      </View>

      <ListGroup>
        <ListRow icon="document-text-outline" title="Номер счёта" value={inv.number} />
        {inv.period ? <ListRow icon="calendar-outline" title="Период" value={inv.period} /> : null}
        {inv.dueDate ? <ListRow icon="hourglass-outline" title="Оплатить до" value={inv.dueDate} /> : null}
        <ListRow icon="create-outline" title="Выставлен" value={inv.createdAt.slice(0, 10)} />
      </ListGroup>

      <View style={{ marginTop: 22 }}>
        <ErrorText>{msg}</ErrorText>
        {paid ? (
          <Button title="Готово" variant="secondary" big icon="arrow-back" onPress={() => navigation.goBack()} />
        ) : (
          <>
            <Button title={`Оплатить ${money(inv.amount)}`} variant="fill" big icon="card-outline" onPress={pay} loading={busy} />
            <Body muted style={{ fontSize: 12, textAlign: 'center', marginTop: 10 }}>Откроется защищённая страница оплаты</Body>
          </>
        )}
      </View>
    </Screen>
  );
}
