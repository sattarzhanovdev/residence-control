import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { api, Invoice } from '../api';
import type { RootStack } from '../nav';
import { useApp } from '../state';
import { colors, fonts, money } from '../theme';
import { Card, Display, Empty, ErrorText, Eyebrow, IconCircle, ListGroup, ListRow, Screen, Segmented } from '../ui';

export default function BillsScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const { refresh } = useApp();
  const [list, setList] = useState<Invoice[] | null>(null);
  const [tab, setTab] = useState<'unpaid' | 'paid'>('unpaid');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try { setList(await api.invoices()); refresh().catch(() => {}); } catch (e) { setError((e as Error).message); }
  }, [refresh]);
  useFocusEffect(useCallback(() => { load(); }, [load])); // обновляем при каждом заходе на вкладку

  const unpaid = (list || []).filter((i) => i.status === 'unpaid');
  const paid = (list || []).filter((i) => i.status === 'paid');
  const total = unpaid.reduce((s, i) => s + i.amount, 0);
  const shown = tab === 'unpaid' ? unpaid : paid;

  return (
    <Screen onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} refreshing={refreshing}>
      <Display>Счета</Display>

      <Card style={{ marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <IconCircle name={unpaid.length ? 'wallet-outline' : 'checkmark-done-outline'} size={48} />
        <View style={{ flex: 1 }}>
          <Eyebrow style={{ marginBottom: 2 }}>{unpaid.length ? 'К оплате' : 'Задолженности нет'}</Eyebrow>
          <Text style={{ fontFamily: fonts.serif, fontSize: 30, lineHeight: 36, color: colors.graphite, letterSpacing: -0.6 }}>
            {unpaid.length ? money(total) : 'Всё оплачено'}
          </Text>
        </View>
      </Card>

      <View style={{ marginTop: 18, marginBottom: 14 }}>
        <Segmented value={tab} onChange={setTab} options={[
          { id: 'unpaid', title: `К оплате${unpaid.length ? ` · ${unpaid.length}` : ''}` },
          { id: 'paid', title: 'Оплаченные' },
        ]} />
      </View>

      <ErrorText>{error}</ErrorText>
      {list && !shown.length ? (
        <Empty icon={tab === 'unpaid' ? 'happy-outline' : 'receipt-outline'} title={tab === 'unpaid' ? 'Нет счетов к оплате' : 'Оплаченных счетов нет'}
          text={tab === 'unpaid' ? 'Когда управляющая компания выставит счёт, он появится здесь' : undefined} />
      ) : null}
      {shown.length ? (
        <ListGroup>
          {shown.map((i) => (
            <ListRow key={i.id}
              icon={i.status === 'paid' ? 'checkmark-circle' : i.overdue ? 'alert-circle' : 'receipt-outline'}
              iconColor={i.status === 'paid' ? colors.cerulean : i.overdue ? colors.danger : colors.twilight}
              title={i.title}
              subtitle={i.status === 'paid' ? `Оплачен ${i.paidAt?.slice(0, 10) || ''}` : i.overdue ? `Просрочен · до ${i.dueDate}` : i.dueDate ? `Оплатить до ${i.dueDate}` : i.number}
              value={money(i.amount)}
              onPress={() => nav.navigate('Invoice', { invoice: i })} />
          ))}
        </ListGroup>
      ) : null}
    </Screen>
  );
}
