import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { api, HistoryItem } from '../api';
import { doorSubtitle } from '../components/DoorRow';
import { BigOpenButton, useOpenDoor } from '../components/OpenButton';
import type { StackProps } from '../nav';
import { colors, fonts, radius } from '../theme';
import { Body, Button, ErrorText, Icon, ListGroup, ListRow, Screen, SectionTitle } from '../ui';

export default function DoorScreen({ route, navigation }: StackProps<'Door'>) {
  const { door } = route.params;
  const { state, error, open } = useOpenDoor(door.id);
  const [shot, setShot] = useState<string | null>(null);
  const [shotErr, setShotErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const loadShot = useCallback(async () => {
    setLoading(true); setShotErr(null);
    try { setShot(await api.snapshot(door.id)); } catch (e) { setShotErr((e as Error).message); } finally { setLoading(false); }
  }, [door.id]);

  useEffect(() => {
    loadShot();
    api.history().then((h) => setHistory(h.filter((x) => x.door === door.name).slice(0, 5))).catch(() => {});
  }, [loadShot, door.name, state === 'opened']); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Screen top={false}>
      {/* камера */}
      <View style={{ borderRadius: radius.surface, overflow: 'hidden', backgroundColor: colors.dusk, aspectRatio: 16 / 9 }}>
        {shot ? <Image source={{ uri: shot }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
        <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' } as object}>
          {loading ? <ActivityIndicator color="#fff" /> : null}
          {shotErr && !loading ? <Text style={{ color: '#dfe3e8', fontFamily: fonts.sans, fontSize: 14 }}>{shotErr}</Text> : null}
        </View>
        <View style={{ position: 'absolute', left: 12, top: 12, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 50, backgroundColor: 'rgba(31,31,41,0.55)' }}>
          <Icon name="videocam" size={14} color="#fff" />
          <Text style={{ color: '#fff', fontFamily: fonts.sansMedium, fontSize: 12 }}>Камера</Text>
        </View>
        <Pressable onPress={loadShot} hitSlop={8} style={{ position: 'absolute', right: 12, top: 12, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(31,31,41,0.55)', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="refresh" size={18} color="#fff" />
        </Pressable>
      </View>
      <Body muted style={{ fontSize: 12, marginTop: 6, textAlign: 'center' }}>Снимок обновляется не чаще раза в минуту</Body>
      <Button style={{ marginTop: 10 }} icon="videocam-outline" title="Видео и разговор" onPress={() => navigation.navigate('Live', { door })} />

      {/* открыть */}
      <View style={{ marginTop: 16 }}>
        <BigOpenButton state={state} onPress={open} />
        <ErrorText>{error}</ErrorText>
      </View>

      <SectionTitle>О двери</SectionTitle>
      <ListGroup>
        <ListRow icon={door.kind === 'gate' ? 'exit-outline' : 'business-outline'} title={door.name} subtitle={doorSubtitle(door)} />
        <ListRow icon="scan-outline" title="Ключи" subtitle="Face ID, чипы и код открывают эту дверь" onPress={() => navigation.navigate('Keys')} />
      </ListGroup>

      <SectionTitle>Мои открытия</SectionTitle>
      <ListGroup>
        {history.length ? history.map((h, i) => (
          <ListRow key={i} icon={h.ok ? 'checkmark-circle' : 'close-circle'} iconColor={h.ok ? colors.cerulean : colors.danger}
            title={h.ok ? 'Открыто' : 'Не открылась'}
            value={new Date(h.at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} />
        )) : <ListRow icon="time-outline" title="Пока не открывали" subtitle="Здесь появятся ваши открытия этой двери" />}
      </ListGroup>
    </Screen>
  );
}
