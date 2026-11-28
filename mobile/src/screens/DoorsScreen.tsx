import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { DoorRow } from '../components/DoorRow';
import type { RootStack } from '../nav';
import { useApp } from '../state';
import { Body, Display, Empty, ListGroup, Screen, SectionTitle } from '../ui';

export default function DoorsScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const { doors, refresh } = useApp();
  const [refreshing, setRefreshing] = useState(false);
  const entrances = doors.filter((d) => d.kind === 'entrance');
  const gates = doors.filter((d) => d.kind === 'gate');

  return (
    <Screen onRefresh={async () => { setRefreshing(true); await refresh().catch(() => {}); setRefreshing(false); }} refreshing={refreshing}>
      <Display>Двери</Display>
      <Body muted style={{ marginTop: 4 }}>Нажмите на замок, чтобы открыть. Нажмите на дверь — камера и история.</Body>
      {!doors.length ? <Empty icon="key-outline" title="Дверей пока нет" text="Обратитесь в управляющую компанию" /> : null}
      {entrances.length ? <SectionTitle>Мой подъезд</SectionTitle> : null}
      {entrances.length ? <ListGroup>{entrances.map((d) => <DoorRow key={d.id} door={d} onPress={() => nav.navigate('Door', { door: d })} />)}</ListGroup> : null}
      {gates.length ? <SectionTitle>Калитки</SectionTitle> : null}
      {gates.length ? <ListGroup>{gates.map((d) => <DoorRow key={d.id} door={d} onPress={() => nav.navigate('Door', { door: d })} />)}</ListGroup> : null}
    </Screen>
  );
}
